const { xlsx } = require('../utils/safeExcel');
const { Kpi, Project, Performance, MonthlyTask, Achievement, Department } = require('../models');
const { success, error } = require('../utils/response');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getYearTimeProgress, getWarningStatus } = require('../utils/timeProgress');
const { buildScopeWhere } = require('../utils/scopeWhere');
const { inProjectPeriod } = require('../utils/projectPeriod');
const { withProjectCycles } = require('../services/projectCycleService');

// 导出模块 → 真实资源类型。
// 路由挂的是 applyDataScope('export')，'export' 只是别名（一个入口对五张表），
// 直接用 req.deptFilter 会让 self 范围的成员把整个部门同事的数据导出去，
// 与列表接口（/api/projects 等只给本人）口径不一致。这里按模块换成具体资源，
// 再走单一事实源 buildScopeWhere，保证导出与列表两个出口收窄完全一致。
const MODULE_RESOURCE = {
  kpis: 'kpi',
  projects: 'project',
  performances: 'performance',
  'monthly-tasks': 'monthly_task',
  achievements: 'achievement',
};

/**
 * 导出指定模块数据为 Excel
 * GET /api/export/:module?quarter=Q1
 */
async function exportModule(req, res) {
  try {
    const { module } = req.params;
    const { quarter, year, dept_id } = req.query;

    const resourceType = MODULE_RESOURCE[module];
    if (!resourceType) return error(res, '未知的导出模块');

    const where = {};
    // This legacy wide table contains Q1–Q4 columns, not a year dimension.
    // Reject an unsupported filter instead of exporting other years as if filtered.
    if (module === 'performances' && year) return error(res, '业务线业绩表暂无年份维度，请不带年份导出四季度完整记录', 400, 400);
    if (quarter && module !== 'projects' && module !== 'performances') where.quarter = quarter;
    if (!['projects', 'performances'].includes(module) && (quarter || year)) where.year = Number(year || new Date().getFullYear());
    if (module === 'projects' && !quarter && year) where.year = Number(year);
    if (dept_id && req.deptFilter && parseInt(dept_id) !== req.deptFilter) {
      return error(res, '无权导出其他部门数据', 403, 403);
    }
    if (dept_id) where.dept_id = parseInt(dept_id);

    // 数据范围过滤：范围收窄条件最后覆盖，query 参数不得放大可见范围
    const scope = req.dataScope || {};
    let scopeWhere;
    try {
      scopeWhere = buildScopeWhere(resourceType, {
        type: scope.type || req.access?.dataScopeType,
        value: scope.value !== undefined ? scope.value : req.access?.dataScopeValue,
        deptId: scope.deptId !== undefined ? scope.deptId : req.access?.deptId,
        userId: scope.userId !== undefined ? scope.userId : req.access?.userId,
        // owner_name 过渡兼容列：与列表接口一样按姓名兜底匹配，否则老数据在导出里会缺行
        userName: req.user?.name || req.user?.username,
      });
    } catch (err) {
      return error(res, err.message || '数据范围配置异常，请联系管理员', 403, 403);
    }
    Object.assign(where, scopeWhere);

    let data = [];
    let sheetName = '';
    let headers = [];

    switch (module) {
      case 'kpis':
        sheetName = '核心指标';
        headers = ['部门', '季度', '年份', '指标名', '目标值', '完成值', '完成率(%)', '单位'];
        const kpis = await Kpi.findAll({
          where,
          include: [{ model: Department, attributes: ['name'] }]
        });
        data = kpis.map(k => [
          k.Department?.name || '',
          k.quarter,
          k.year,
          k.indicator_name,
          k.target,
          k.actual,
          k.target > 0 ? ((k.actual / k.target) * 100).toFixed(2) : 0,
          k.unit
        ]);
        break;

      case 'projects':
        sheetName = '重点工作';
        // 末尾附「年份」：导入端按年份+建立季度去重/落库，导出不带年份会让跨年项目回导时落进当年、
        // 与已有行配不上去重键（审计 R4 P0-2）。旧版不带年份列的导出件仍按季度推算年份回导。
        headers = ['部门', '项目类型', '项目名称', '负责人', '工作目标', '本周进展', '历史进度%（运营不作判断）/交付进度%', '状态', '风险与问题', '历史预计完成时间/交付截止', '建立季度', '管理模式', '本期目标结果', '运营状态', '年份'];
        const projects = await Project.findAll({
          where: quarter ? inProjectPeriod(where, quarter, year) : where,
          include: [{ model: Department, attributes: ['name'] }]
        });
        data = (await withProjectCycles(projects, { quarter, year })).map(p => [
          p.Department?.name || '',
          p.type,
          p.name,
          p.owner_name,
          p.goal,
          p.weekly_progress,
          p.progress_pct,
          p.status,
          p.risk_desc,
          p.due_date,
          p.quarter,
          p.management_mode === 'continuous' ? '持续运营' : '一次性交付',
          p.project_progress_text,
          p.operating_status,
          p.year,
        ]);
        break;

      case 'performances':
        sheetName = '业务线业绩';
        headers = ['部门', '业务类型', '指标', '单位', 'Q1目标', 'Q1完成', 'Q2目标', 'Q2完成', 'Q3目标', 'Q3完成', 'Q4目标', 'Q4完成', '累计目标', '累计完成', '差额', '预警状态'];
        const performances = await Performance.findAll({
          where,
          include: [{ model: Department, attributes: ['name'] }]
        });
        data = performances.map(p => {
          const totalTarget = parseFloat(p.q1_target) + parseFloat(p.q2_target) + parseFloat(p.q3_target) + parseFloat(p.q4_target);
          const totalActual = parseFloat(p.q1_actual) + parseFloat(p.q2_actual) + parseFloat(p.q3_actual) + parseFloat(p.q4_actual);
          const rate = totalTarget > 0 ? (totalActual / totalTarget) * 100 : 0;
          const status = totalTarget > 0 ? getWarningStatus(rate, getYearTimeProgress(new Date().getFullYear())) : '正常';
          return [
            p.Department?.name || '',
            p.business_type,
            p.indicator,
            p.unit,
            p.q1_target, p.q1_actual,
            p.q2_target, p.q2_actual,
            p.q3_target, p.q3_actual,
            p.q4_target, p.q4_actual,
            totalTarget.toFixed(2),
            totalActual.toFixed(2),
            (totalTarget - totalActual).toFixed(2),
            status
          ];
        });
        break;

      case 'monthly-tasks':
        sheetName = '月度工作';
        headers = ['部门', '月份', '负责人', '工作类别', '工作事项', '工作目标', '实际完成情况', '成果/产出', '完成度', '状态', '亮点与问题', '下月跟进', '季度'];
        const tasks = await MonthlyTask.findAll({
          where,
          include: [{ model: Department, attributes: ['name'] }]
        });
        data = tasks.map(t => [
          t.Department?.name || '',
          t.month,
          t.owner_name,
          t.category,
          t.task,
          t.goal,
          t.actual_result,
          t.output,
          t.completion_rate,
          t.status,
          t.highlights,
          t.next_month_plan,
          t.quarter
        ]);
        break;

      case 'achievements':
        sheetName = '季度成果';
        // 末尾附「年份」：completed_at 为空的历史成果导入时推不出原年份，带上即可无损回导/去重
        headers = ['部门', '季度', '负责人', '成果类型', '项目/工作名称', '成果描述', '量化结果', '业务价值', '沉淀/可复用内容', '纳入下季计划', '沉淀负责人', '完成时间', '优先级', '年份'];
        const achievements = await Achievement.findAll({
          where,
          include: [{ model: Department, attributes: ['name'] }]
        });
        data = achievements.map(a => [
          a.Department?.name || '',
          a.quarter,
          a.owner_name,
          a.achievement_type,
          a.project_name,
          a.description,
          a.quantified_result,
          a.business_value,
          a.reusable_content,
          a.include_next_quarter ? '是' : '否',
          a.archive_owner,
          a.completed_at,
          a.priority,
          a.year,
        ]);
        break;

      default:
        // MODULE_RESOURCE 已在入口挡掉未知模块，这里只是兜底
        return error(res, '未知的导出模块');
    }

    // 创建工作簿
    const wb = xlsx.utils.book_new();
    const ws = xlsx.utils.aoa_to_sheet([headers, ...data]);
    xlsx.utils.book_append_sheet(wb, ws, sheetName);

    const exportDir = path.join(__dirname, '../../uploads/exports');
    if (!fs.existsSync(exportDir)) {
      fs.mkdirSync(exportDir, { recursive: true });
    }

    // 文件名 = 模块__u<导出人id>__<32位随机>.xlsx
    // 随机串保证不可枚举，用户段供 fileRoutes 下载时二次校验归属：
    // 只有 export.data 权限而不校验归属，等于谁都能下别人导的整表。
    const ownerId = Number(req.access?.userId || req.user?.id);
    if (!Number.isInteger(ownerId) || ownerId <= 0) {
      // 落不下归属就别落盘：文件名里没有合法用户段，下载侧无从校验归属
      return error(res, '无法确定导出归属，请重新登录后重试', 403, 403);
    }
    const fileName = `${module}__u${ownerId}__${crypto.randomBytes(16).toString('hex')}.xlsx`;
    const filePath = path.join(exportDir, fileName);
    await xlsx.writeFile(wb, filePath);

    success(res, {
      download_url: `/api/files/exports/${fileName}`,
      file_name: fileName,
      record_count: data.length
    }, '导出成功');
  } catch (err) {
    console.error('导出失败:', err);
    error(res, '导出失败', 1, 500);
  }
}

module.exports = { exportModule };
