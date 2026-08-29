const { readWorkbook, sheetToJson } = require('../utils/safeExcel');
const { sequelize, Kpi, Project, Performance, MonthlyTask, Achievement, Department } = require('../models');
const { success, error } = require('../utils/response');
const { logAudit } = require('../services/auditLogService');
const fs = require('fs');

function getOperator(req) {
  return { id: req.user?.id, name: req.user?.name || req.user?.username || '' };
}

/**
 * Excel 导入数据
 * POST /api/import/excel
 * 支持从现有"部门追踪总表.xlsx"一键导入
 */
async function importExcel(req, res) {
  try {
    if (!req.file) {
      return error(res, '请上传 Excel 文件');
    }

    const workbook = await readWorkbook(req.file.path);
    const sheetNames = workbook.SheetNames;

    // 辅助函数：宽松的 sheet 名称匹配
    function matchSheet(sheetLower, keywords) {
      return keywords.some(k => {
        const kk = k.toLowerCase();
        // 单字母关键词（A/B/C/D/E 表）必须前缀锚定：只有 sheet 名以该字母开头且后接边界(表/-/_/空格/数字/结尾)才算，
        // 否则 'Data' 含 'a'、'Sheet1' 含 'e' 会被误判成核心指标/季度成果导入。
        if (kk.length === 1) {
          return new RegExp(`^${kk}([-_ 表]|\\d|$)`).test(sheetLower);
        }
        return sheetLower.includes(kk);
      });
    }
    function matchHeader(headersLower, keywords) {
      return keywords.some(k => headersLower.some(h => h.includes(k.toLowerCase())));
    }

    const operator = getOperator(req);

    // 获取部门映射（受 deptFilter 约束，防止跨部门导入）
    const scopeDeptId = req.deptFilter || null;
    const whereOpt = scopeDeptId ? { where: { id: scopeDeptId } } : {};
    const departments = await Department.findAll(whereOpt);
    const deptMap = {};
    departments.forEach(d => { deptMap[d.name] = d.id; });

    // 逐 sheet 独立事务：每个 sheet 成功/失败互不影响
    // 避免单 sheet 异常导致全部回滚，适合生产环境大数据量分批导入
    const results = { sheets: [], errors: [], skipped: [] };

    for (const sheetName of sheetNames) {
      const worksheet = workbook.Sheets[sheetName];
      const jsonData = sheetToJson(worksheet, { header: 1 });

      if (jsonData.length < 2) continue;

      const headers = jsonData[0];
      const rows = jsonData.slice(1);

      // KPI 审计日志必须在事务提交后才落库：logAudit 走独立连接、不参与本 sheet 的事务，
      // 若 sheet 回滚而日志已写，kpiHistoryService 回放会把一次并未发生的修改当成真实变更。
      const kpiAudits = [];

      try {
        await sequelize.transaction(async (t) => {
          const sheetLower = sheetName.toLowerCase();
          const headersLower = headers.map(h => String(h).toLowerCase());

          if (matchSheet(sheetLower, ['核心指标','a','kpi','指标']) || matchHeader(headersLower, ['指标名','指标','indicator','gmv'])) {
            await importKpis(rows, headers, deptMap, results, t, kpiAudits);
          } else if (matchSheet(sheetLower, ['重点工作','b','项目','project']) || matchHeader(headersLower, ['项目类型','项目名称','项目'])) {
            await importProjects(rows, headers, deptMap, results, t);
          } else if (matchSheet(sheetLower, ['业绩','c','业绩追踪','performance']) || matchHeader(headersLower, ['业务类型','业务线','业绩'])) {
            await importPerformances(rows, headers, deptMap, results, t);
          } else if (matchSheet(sheetLower, ['月度','d','月度工作','monthly']) || matchHeader(headersLower, ['工作类别','月度','month'])) {
            await importMonthlyTasks(rows, headers, deptMap, results, t);
          } else if (matchSheet(sheetLower, ['成果','e','季度成果','achievement']) || matchHeader(headersLower, ['成果类型','成果','achievement'])) {
            await importAchievements(rows, headers, deptMap, results, t);
          } else {
            results.skipped.push({ sheet: sheetName, reason: '未识别到对应模块' });
          }
        });
        results.sheets.push({ sheet: sheetName, status: 'success' });
        for (const a of kpiAudits) {
          await logAudit('kpis', a.id, a.action, operator, a.oldValues, a.newValues);
        }
      } catch (sheetErr) {
        results.errors.push({ sheet: sheetName, error: sheetErr.message });
      }
    }

    success(res, results, '导入完成');
  } catch (err) {
    console.error('导入 Excel 失败:', err);
    error(res, '导入失败: ' + err.message, 1, 500);
  } finally {
    if (req.file?.path) {
      fs.unlink(req.file.path, () => {});
    }
  }
}

/**
 * 导入 A 表：核心指标
 *
 * auditQueue：本 sheet 的 KPI 变更记录，由调用方在事务提交后统一写 audit_logs。
 * KPI 表只存季度累计单值，周报的「本周/上周/本月新增」全靠 audit_logs 回放还原
 * （见 services/kpiHistoryService.js），批量导入若不留痕，历史时点会被整体抬高、增量被抹平。
 */
async function importKpis(rows, headers, deptMap, results, transaction, auditQueue = []) {
  let count = 0;
  let updated = 0;
  for (const row of rows) {
    if (!row[0]) continue;
    const deptName = row[0];
    const deptId = deptMap[deptName];
    if (!deptId) continue;

    const quarter = row[1] || 'Q1';
    const year = parseInt(row[2]) || new Date().getFullYear();
    const indicatorName = row[3] || '';
    const payload = {
      target: parseFloat(row[4]) || 0,
      actual: parseFloat(row[5]) || 0,
      unit: row[6] || '万元',
    };

    // 去重(upsert)：同 (dept_id, quarter, year, indicator_name) 已存在则更新，
    // 否则重复导入同一文件会把所有 KPI 行翻倍。配套 migration 加了唯一部分索引兜底。
    const existing = await Kpi.findOne({
      where: { dept_id: deptId, quarter, year, indicator_name: indicatorName },
      transaction,
    });
    if (existing) {
      const oldValues = existing.toJSON();
      await existing.update(payload, { transaction });
      auditQueue.push({ id: existing.id, action: 'update', oldValues, newValues: existing.toJSON() });
      updated++;
    } else {
      const created = await Kpi.create({ dept_id: deptId, quarter, year, indicator_name: indicatorName, ...payload }, { transaction });
      auditQueue.push({ id: created.id, action: 'create', oldValues: null, newValues: created.toJSON() });
      count++;
    }
  }
  results.sheets.push({ name: '核心指标', imported: count, updated });
}

/**
 * 导入 B 表：重点工作
 */
async function importProjects(rows, headers, deptMap, results, transaction) {
  let count = 0;
  for (const row of rows) {
    if (!row[0]) continue;
    const deptName = row[0];
    const deptId = deptMap[deptName];
    if (!deptId) continue;

    await Project.create({
      dept_id: deptId,
      type: row[1] || '',
      name: row[2] || '',
      owner_name: row[3] || '',
      goal: row[4] || '',
      weekly_progress: row[5] || '',
      progress_pct: parseInt(row[6]) || 0,
      status: ['未启动', '进行中', '合作中', '阻塞中', '风险', '完成'].includes(row[7]) ? row[7] : '未启动',
      risk_desc: row[8] || '',
      due_date: row[9] || null,
      quarter: row[10] || 'Q1'
    }, { transaction });
    count++;
  }
  results.sheets.push({ name: '重点工作', imported: count });
}

/**
 * 导入 C 表：业务线业绩
 */
async function importPerformances(rows, headers, deptMap, results, transaction) {
  let count = 0;
  for (const row of rows) {
    if (!row[0]) continue;
    const deptName = row[0];
    const deptId = deptMap[deptName];
    if (!deptId) continue;

    await Performance.create({
      dept_id: deptId,
      business_type: row[1] || '',
      indicator: row[2] || '',
      unit: row[3] || '万元',
      q1_target: parseFloat(row[4]) || 0,
      q1_actual: parseFloat(row[5]) || 0,
      q2_target: parseFloat(row[6]) || 0,
      q2_actual: parseFloat(row[7]) || 0,
      q3_target: parseFloat(row[8]) || 0,
      q3_actual: parseFloat(row[9]) || 0,
      q4_target: parseFloat(row[10]) || 0,
      q4_actual: parseFloat(row[11]) || 0
    }, { transaction });
    count++;
  }
  results.sheets.push({ name: '业务线业绩', imported: count });
}

/**
 * 导入 D 表：月度工作
 */
async function importMonthlyTasks(rows, headers, deptMap, results, transaction) {
  let count = 0;
  for (const row of rows) {
    if (!row[0]) continue;
    const deptName = row[0];
    const deptId = deptMap[deptName];
    if (!deptId) continue;

    await MonthlyTask.create({
      dept_id: deptId,
      month: row[1] || '',
      owner_name: row[2] || '',
      category: row[3] || '',
      task: row[4] || '',
      goal: row[5] || '',
      actual_result: row[6] || '',
      output: row[7] || '',
      completion_rate: parseInt(row[8]) || 0,
      status: ['未启动', '进行中', '风险', '完成'].includes(row[9]) ? row[9] : '未启动',
      highlights: row[10] || '',
      next_month_plan: row[11] || '',
      quarter: row[12] || 'Q1'
    }, { transaction });
    count++;
  }
  results.sheets.push({ name: '月度工作', imported: count });
}

/**
 * 导入 E 表：季度成果
 */
async function importAchievements(rows, headers, deptMap, results, transaction) {
  let count = 0;
  for (const row of rows) {
    if (!row[0]) continue;
    const deptName = row[0];
    const deptId = deptMap[deptName];
    if (!deptId) continue;

    await Achievement.create({
      dept_id: deptId,
      quarter: row[1] || 'Q1',
      owner_name: row[2] || '',
      achievement_type: row[3] || '',
      project_name: row[4] || '',
      description: row[5] || '',
      quantified_result: row[6] || '',
      business_value: row[7] || '',
      reusable_content: row[8] || '',
      include_next_quarter: row[9] === true || row[9] === '是',
      archive_owner: row[10] || '',
      completed_at: row[11] || null,
      priority: ['高', '中', '低'].includes(row[12]) ? row[12] : '中'
    }, { transaction });
    count++;
  }
  results.sheets.push({ name: '季度成果', imported: count });
}

module.exports = { importExcel };
