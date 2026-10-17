const { readWorkbook, sheetToJson } = require('../utils/safeExcel');
const { sequelize, Kpi, Project, Performance, MonthlyTask, Achievement, Department } = require('../models');
const { writeTx } = require('../utils/writeTx'); // 写事务统一 IMMEDIATE（M3）
const { todayString } = require('../utils/businessDate');
const { success, error } = require('../utils/response');
const { logAudit } = require('../services/auditLogService');
const { isArchived } = require('../services/archiveCheckService');
const fs = require('fs');

function getOperator(req) {
  return { id: req.user?.id, name: req.user?.name || req.user?.username || '' };
}

/**
 * KPI 批量导入后登记「录入后重拍快照」（2026-09-04 L6，与 kpiController.touchForecastSnapshot 同款）。
 * 单条录入的四个入口都会 debounce 重拍当日预测快照，Excel 导入这条量最大的写入路径此前漏了：
 * 一次导入几十行 KPI，预测页与 7 日对比要等到 18:30 的 cron 才看得到。
 * 只登记 debounce 定时器、不评估告警；失败只记日志——导入已经成功，重拍失败不能反过来把导入判成失败。
 */
function touchForecastSnapshot(reason) {
  try { require('../services/forecastSnapshotService').scheduleSnapshotRebuild(reason); }
  catch (e) { console.error('预测快照重拍登记失败(不影响导入):', e.message); }
}

/**
 * ============================ 导入校验（2026-09-02 审计 M-8）============================
 * Excel 导入此前是「后门」：
 *   · 归档锁：controller 的 create/update 路径查 checkArchived，导入完全不查 ——
 *     把一份含已归档季度的表拖进来，封了账的 Q1 数据当场被批量覆盖/新增。
 *   · 数值边界：kpiController.checkNumericBounds 拦得住负目标/离谱年份，导入直接 parseFloat 落库 ——
 *     负 target 会让完成率、时间进度对照、主控台 HeroBand 一起算出反向的荒谬值。
 * 现在两道校验都补上，并且**逐行**报错（第几行、哪个部门、哪一季、为什么），
 * 而不是整个 sheet 抛一句「导入失败」让人自己去 Excel 里找。
 */
const YEAR_MIN = 2020;
const YEAR_MAX = 2100;
const QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4'];

// rowNo：给用户看的行号 = 数据行下标 + 2（1 是表头，Excel 从 1 开始数）
function rowLabel(index) { return index + 2; }

function pushRowError(results, sheetLabel, index, message) {
  results.rowErrors.push({ sheet: sheetLabel, row: rowLabel(index), message });
}

/** 非负数字校验：空值放行（按 0 处理），负数/非数字拒绝。返回中文错误或 null。 */
function checkNonNegative(value, fieldLabel) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return `${fieldLabel}必须是数字（填的是「${value}」）`;
  if (n < 0) return `${fieldLabel}不能为负数（填的是 ${n}）`;
  return null;
}

/** 年份校验：与 kpiController.checkNumericBounds 同一档 [2020, 2100]。 */
function checkYear(year) {
  if (!Number.isInteger(year) || year < YEAR_MIN || year > YEAR_MAX) {
    return `年份必须在 ${YEAR_MIN}–${YEAR_MAX} 之间（填的是 ${year}）`;
  }
  return null;
}

/** 季度校验：非 Q1~Q4 一律拒绝，不再静默兜底成 Q1（兜底会把数据默默塞进错的季度）。 */
function checkQuarter(quarter) {
  return QUARTERS.includes(quarter) ? null : `季度必须是 Q1/Q2/Q3/Q4（填的是「${quarter}」）`;
}

/**
 * 归档判定缓存：一次导入里同一个 (module, quarter, year) 会被问几百次，
 * 每次都打一趟 quarter_archives 是纯浪费。缓存只活在单次导入内。
 */
function makeArchiveGuard() {
  const cache = new Map();
  return async function guard(moduleName, quarter, year) {
    const key = `${moduleName}|${quarter}|${year}`;
    if (!cache.has(key)) cache.set(key, await isArchived(moduleName, quarter, year));
    return cache.get(key);
  };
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
    // rowErrors：逐行的中文拒绝理由（归档 / 负数 / 年份 / 季度非法），前端按行号回显（审计 M-8）
    const results = { sheets: [], errors: [], skipped: [], rowErrors: [] };
    // 归档判定在整份文件内共享缓存
    const archiveGuard = makeArchiveGuard();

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
        await writeTx(async (t) => {
          const sheetLower = sheetName.toLowerCase();
          const headersLower = headers.map(h => String(h).toLowerCase());

          if (matchSheet(sheetLower, ['核心指标','a','kpi','指标']) || matchHeader(headersLower, ['指标名','指标','indicator','gmv'])) {
            await importKpis(rows, headers, deptMap, results, t, kpiAudits, archiveGuard);
          } else if (matchSheet(sheetLower, ['重点工作','b','项目','project']) || matchHeader(headersLower, ['项目类型','项目名称','项目'])) {
            await importProjects(rows, headers, deptMap, results, t, archiveGuard);
          } else if (matchSheet(sheetLower, ['业绩','c','业绩追踪','performance']) || matchHeader(headersLower, ['业务类型','业务线','业绩'])) {
            await importPerformances(rows, headers, deptMap, results, t);
          } else if (matchSheet(sheetLower, ['月度','d','月度工作','monthly']) || matchHeader(headersLower, ['工作类别','月度','month'])) {
            await importMonthlyTasks(rows, headers, deptMap, results, t, archiveGuard);
          } else if (matchSheet(sheetLower, ['成果','e','季度成果','achievement']) || matchHeader(headersLower, ['成果类型','成果','achievement'])) {
            await importAchievements(rows, headers, deptMap, results, t, archiveGuard);
          } else {
            results.skipped.push({ sheet: sheetName, reason: '未识别到对应模块' });
          }
        });
        results.sheets.push({ sheet: sheetName, status: 'success' });
        for (const a of kpiAudits) {
          await logAudit('kpis', a.id, a.action, operator, a.oldValues, a.newValues);
        }
        // 事务已提交、KPI 真的落了表才登记重拍（回滚的 sheet 不重拍：kpiAudits 只在提交路径上有内容）
        if (kpiAudits.length) touchForecastSnapshot('kpi_import');
      } catch (sheetErr) {
        results.errors.push({ sheet: sheetName, error: sheetErr.message });
      }
    }

    // 有行被拒时要在 message 里说清楚，否则用户只看到「导入完成」，
    // 却不知道归档季度那几十行根本没进去（审计 M-8）
    const msg = results.rowErrors.length
      ? `导入完成，${results.rowErrors.length} 行未导入（详见错误明细）`
      : '导入完成';
    success(res, results, msg);
  } catch (err) {
    console.error('导入 Excel 失败:', err);
    // 体积/行数闸门的拒绝理由是写给用户看的（怎么拆、怎么改），其余一律不外泄内部错误
    if (err && err.userFacing) error(res, err.message, 1, 400);
    else error(res, '导入失败', 1, 500);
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
async function importKpis(rows, headers, deptMap, results, transaction, auditQueue = [], archiveGuard = null) {
  let count = 0;
  let updated = 0;
  let rejected = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row[0]) continue;
    const deptName = row[0];
    const deptId = deptMap[deptName];
    if (!deptId) {
      // 以前这里是静默 continue：导入完提示「成功」，人却发现少了半张表。
      pushRowError(results, '核心指标', i, `部门「${deptName}」不存在或不在你的数据范围内，本行已跳过`);
      rejected++;
      continue;
    }

    const quarter = row[1] || 'Q1';
    const year = parseInt(row[2]) || new Date().getFullYear();
    const indicatorName = row[3] || '';

    // —— 逐行校验（审计 M-8）：季度/年份/负数，任一不过就跳过这一行并给出中文理由 ——
    const rowErr = checkQuarter(quarter) || checkYear(year)
      || checkNonNegative(row[4], '目标值') || checkNonNegative(row[5], '完成值');
    if (rowErr) {
      pushRowError(results, '核心指标', i, `${deptName} ${quarter} 「${indicatorName}」：${rowErr}`);
      rejected++;
      continue;
    }
    // 归档锁：封了账的季度不接受任何写入，包括批量导入
    if (archiveGuard && await archiveGuard('kpis', quarter, year)) {
      pushRowError(results, '核心指标', i, `${year} ${quarter} 已归档，不可导入（${deptName}「${indicatorName}」）`);
      rejected++;
      continue;
    }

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
  results.sheets.push({ name: '核心指标', imported: count, updated, rejected });
}

/** 重点工作表里的「年份」列（模板没有；有人自己加了就用它）。找不到返回 -1。 */
function findYearColumn(headers) {
  if (!Array.isArray(headers)) return -1;
  return headers.findIndex((h) => /^(年份|年度|year)$/i.test(String(h == null ? '' : h).trim()));
}

/**
 * 重点工作落库年份（2026-10 L10）：
 *  - Excel 有年份列且该行填了 → 用它（后面照常 checkYear）；
 *  - 否则按季度推算：业务日期在 1–3 月（Q1）却导入 Q4 → 是上一年的 Q4（年初补录上年四季度）；
 *  - 其余按当年。不做更激进的推断（Q1 导 Q2/Q3 多半是提前规划，仍记当年）。
 */
function projectImportYear(quarter, row, yearCol, today = todayString()) {
  if (yearCol >= 0 && row && row[yearCol] !== undefined && row[yearCol] !== null && String(row[yearCol]).trim() !== '') {
    return { year: Number.parseInt(String(row[yearCol]).trim(), 10), source: 'column' };
  }
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  if (m <= 3 && quarter === 'Q4') return { year: y - 1, source: 'inferred_prev_year' };
  return { year: y, source: 'current' };
}

/**
 * 导入 B 表：重点工作
 */
async function importProjects(rows, headers, deptMap, results, transaction, archiveGuard = null) {
  let count = 0;
  let rejected = 0;
  const yearCol = findYearColumn(headers);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row[0]) continue;
    const deptName = row[0];
    const deptId = deptMap[deptName];
    if (!deptId) {
      pushRowError(results, '重点工作', i, `部门「${deptName}」不存在或不在你的数据范围内，本行已跳过`);
      rejected++;
      continue;
    }

    const quarter = row[10] || 'Q1';
    const projectName = row[2] || '';
    // 逐行校验（审计 M-8）：季度合法 + 进度 0~100 + 年份（L10：年份列优先，否则由季度推算）
    const progressRaw = row[6];
    const { year: currentYear } = projectImportYear(quarter, row, yearCol);
    let rowErr = checkQuarter(quarter) || checkYear(currentYear);
    if (!rowErr && progressRaw !== undefined && progressRaw !== null && progressRaw !== '') {
      const pct = Number(progressRaw);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) rowErr = `进度必须在 0–100 之间（填的是「${progressRaw}」）`;
    }
    if (rowErr) {
      pushRowError(results, '重点工作', i, `${deptName}「${projectName}」：${rowErr}`);
      rejected++;
      continue;
    }
    if (archiveGuard && await archiveGuard('projects', quarter, currentYear)) {
      pushRowError(results, '重点工作', i, `${currentYear} ${quarter} 已归档，不可导入（${deptName}「${projectName}」）`);
      rejected++;
      continue;
    }

    await Project.create({
      dept_id: deptId,
      type: row[1] || '',
      name: projectName,
      owner_name: row[3] || '',
      goal: row[4] || '',
      weekly_progress: row[5] || '',
      progress_pct: parseInt(row[6]) || 0,
      status: ['未启动', '进行中', '合作中', '阻塞中', '风险', '完成'].includes(row[7]) ? row[7] : '未启动',
      risk_desc: row[8] || '',
      due_date: row[9] || null,
      quarter,
      // 归档检查按 currentYear 判，落库也必须写同一个年份；此前不传 year 走模型默认值，
      // 检查一个年份、写另一个年份（2026-09-11 审计）。currentYear 是本行的落库年份（L10）
      year: currentYear
    }, { transaction });
    count++;
  }
  results.sheets.push({ name: '重点工作', imported: count, rejected });
}

/**
 * 导入 C 表：业务线业绩
 */
async function importPerformances(rows, headers, deptMap, results, transaction) {
  let count = 0;
  let rejected = 0;
  // 说明：performances 已被摘出可归档清单（archiveCheckService.MODULE_MAP 有注释：
  // 它是 q1~q4 宽表，没有季度维度可锁），所以这里只做数值边界，不做归档判定。
  const Q_LABELS = ['Q1 目标', 'Q1 完成', 'Q2 目标', 'Q2 完成', 'Q3 目标', 'Q3 完成', 'Q4 目标', 'Q4 完成'];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row[0]) continue;
    const deptName = row[0];
    const deptId = deptMap[deptName];
    if (!deptId) {
      pushRowError(results, '业务线业绩', i, `部门「${deptName}」不存在或不在你的数据范围内，本行已跳过`);
      rejected++;
      continue;
    }

    // 逐行校验（审计 M-8）：八个季度数字一律不许为负，负目标会让完成率与预警状态整体反向
    let rowErr = null;
    for (let c = 0; c < Q_LABELS.length && !rowErr; c++) {
      rowErr = checkNonNegative(row[4 + c], Q_LABELS[c]);
    }
    if (rowErr) {
      pushRowError(results, '业务线业绩', i, `${deptName}「${row[2] || ''}」：${rowErr}`);
      rejected++;
      continue;
    }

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
  results.sheets.push({ name: '业务线业绩', imported: count, rejected });
}

/**
 * 导入 D 表：月度工作
 */
async function importMonthlyTasks(rows, headers, deptMap, results, transaction, archiveGuard = null) {
  let count = 0;
  let rejected = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row[0]) continue;
    const deptName = row[0];
    const deptId = deptMap[deptName];
    if (!deptId) {
      pushRowError(results, '月度工作', i, `部门「${deptName}」不存在或不在你的数据范围内，本行已跳过`);
      rejected++;
      continue;
    }

    const month = row[1] || '';
    const quarter = row[12] || 'Q1';
    const taskName = row[4] || '';
    // 年份口径与模型 beforeValidate 一致：从 month(2026-04) 前四位取
    const parsedYear = parseInt(String(month).slice(0, 4), 10);
    const year = Number.isFinite(parsedYear) ? parsedYear : new Date().getFullYear();

    // 逐行校验（审计 M-8）：季度 / 年份 / 完成度 0~100
    const completionRaw = row[8];
    let rowErr = checkQuarter(quarter) || checkYear(year);
    if (!rowErr && completionRaw !== undefined && completionRaw !== null && completionRaw !== '') {
      const pct = Number(completionRaw);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) rowErr = `完成度必须在 0–100 之间（填的是「${completionRaw}」）`;
    }
    if (rowErr) {
      pushRowError(results, '月度工作', i, `${deptName}「${taskName}」：${rowErr}`);
      rejected++;
      continue;
    }
    if (archiveGuard && await archiveGuard('monthly_tasks', quarter, year)) {
      pushRowError(results, '月度工作', i, `${year} ${quarter} 已归档，不可导入（${deptName}「${taskName}」）`);
      rejected++;
      continue;
    }

    await MonthlyTask.create({
      dept_id: deptId,
      month,
      owner_name: row[2] || '',
      category: row[3] || '',
      task: taskName,
      goal: row[5] || '',
      actual_result: row[6] || '',
      output: row[7] || '',
      completion_rate: parseInt(row[8]) || 0,
      status: ['未启动', '进行中', '风险', '完成'].includes(row[9]) ? row[9] : '未启动',
      highlights: row[10] || '',
      next_month_plan: row[11] || '',
      quarter
    }, { transaction });
    count++;
  }
  results.sheets.push({ name: '月度工作', imported: count, rejected });
}

/**
 * 导入 E 表：季度成果
 */
async function importAchievements(rows, headers, deptMap, results, transaction, archiveGuard = null) {
  let count = 0;
  let rejected = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row[0]) continue;
    const deptName = row[0];
    const deptId = deptMap[deptName];
    if (!deptId) {
      pushRowError(results, '季度成果', i, `部门「${deptName}」不存在或不在你的数据范围内，本行已跳过`);
      rejected++;
      continue;
    }

    const quarter = row[1] || 'Q1';
    const projName = row[4] || '';
    // 年份口径与模型 beforeValidate / achievementController.achievementYear 一致：completed_at 优先
    const completedAt = row[11] || null;
    const completedDate = completedAt ? new Date(completedAt) : null;
    const year = (completedDate && !Number.isNaN(completedDate.getTime()))
      ? completedDate.getFullYear() : new Date().getFullYear();

    const rowErr = checkQuarter(quarter) || checkYear(year);
    if (rowErr) {
      pushRowError(results, '季度成果', i, `${deptName}「${projName}」：${rowErr}`);
      rejected++;
      continue;
    }
    if (archiveGuard && await archiveGuard('achievements', quarter, year)) {
      pushRowError(results, '季度成果', i, `${year} ${quarter} 已归档，不可导入（${deptName}「${projName}」）`);
      rejected++;
      continue;
    }

    await Achievement.create({
      dept_id: deptId,
      quarter,
      year,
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
  results.sheets.push({ name: '季度成果', imported: count, rejected });
}

module.exports = {
  importExcel,
  // 导出给单测锁死逐行校验与归档守卫（审计 M-8）
  _internal: { checkNonNegative, checkYear, checkQuarter, makeArchiveGuard, importKpis, importProjects, rowLabel, projectImportYear, findYearColumn },
};
