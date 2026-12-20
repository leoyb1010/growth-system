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
 * 表头归一（只用于列名匹配，不改原始值）：去掉零宽字符/引号/星号/括号注释/冒号/空白/百分号。
 */
function normalizeHeaderLabel(value) {
  return String(value == null ? '' : value)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[`'"*]/g, '')
    .replace(/[（(【\[].*?[）)】\]]/g, '')
    .replace(/[：:\s%]/g, '')
    .toLowerCase();
}

function hasHeaderRow(headers) {
  return Array.isArray(headers) && headers.some((h) => String(h == null ? '' : h).trim() !== '');
}

/**
 * 按表头找列下标：先精确、再包含；找不到回落到旧模板固定列位。
 * 导出件与旧模板列序不同（导出「核心指标」在「完成值」与「单位」之间多了一列「完成率(%)」，
 * 「重点工作」在「建立季度」后多了管理模式/本期目标结果/运营状态），
 * 只有跟着表头走才不会把完成率写进 unit（审计 R4 P0-2）。
 */
function columnIndex(headers, aliases, fallback) {
  const list = (Array.isArray(headers) ? headers : []).map(normalizeHeaderLabel);
  const wanted = aliases.map(normalizeHeaderLabel).filter(Boolean);
  for (const w of wanted) {
    const idx = list.indexOf(w);
    if (idx >= 0) return idx;
  }
  for (const w of wanted) {
    if (w.length < 2) continue;
    const idx = list.findIndex((h) => h && h.includes(w));
    if (idx >= 0) return idx;
  }
  return fallback;
}

/**
 * 解析一份表的列映射。
 *  - 无表头（单测/老调用只给数据行）→ 一律用旧模板的固定列位 fallback；
 *  - 有表头 → 按表头名匹配，必填列缺失直接抛出让该 sheet 失败（不再错位硬读）。
 */
function resolveColumns(headers, spec, sheetLabel) {
  const strict = hasHeaderRow(headers);
  const cols = {};
  const missing = [];
  for (const [key, def] of Object.entries(spec)) {
    const idx = columnIndex(headers, def.aliases, strict ? -1 : def.fallback);
    if (idx >= 0) { cols[key] = idx; continue; }
    if (strict && !def.optional) missing.push(def.label);
    cols[key] = def.optional ? -1 : def.fallback;
  }
  if (strict && missing.length) {
    throw new Error(`工作表「${sheetLabel}」表头缺少列：${missing.join('、')}（请使用系统导出文件或标准模板）`);
  }
  return cols;
}

function cellOf(row, idx) {
  if (idx < 0 || !row) return undefined;
  return row[idx];
}

function textOf(row, idx) {
  const v = cellOf(row, idx);
  if (v === undefined || v === null) return '';
  return String(v).trim();
}

/** 规范成 'YYYY-MM-DD'：接受 Date 对象与常见日期串，非法返回 null。 */
function normalizeDateOnly(value) {
  if (value === undefined || value === null || value === '') return null;
  let y; let m; let d;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    y = value.getFullYear(); m = value.getMonth() + 1; d = value.getDate();
  } else {
    const s = String(value).trim();
    const hit = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (hit) {
      y = Number(hit[1]); m = Number(hit[2]); d = Number(hit[3]);
    } else {
      const parsed = new Date(s);
      if (Number.isNaN(parsed.getTime())) return null;
      y = parsed.getFullYear(); m = parsed.getMonth() + 1; d = parsed.getDate();
    }
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** 管理模式列（导出件写成「持续运营 / 一次性交付」）→ 模型枚举；空 → null；无法识别 → 'invalid'。 */
function parseManagementMode(raw) {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (['持续运营', 'continuous'].includes(s)) return 'continuous';
  if (['一次性交付', 'delivery'].includes(s)) return 'delivery';
  return 'invalid';
}

function matchSheetName(sheetLower, keywords) {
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

function matchHeaderName(headersLower, keywords) {
  return keywords.some(k => headersLower.some(h => h.includes(k.toLowerCase())));
}

/**
 * 路由到导入模块。
 * 先按 sheet 名认（老模板 A/B/C/D/E、导出件中文名都唯一）；sheet 名识别不出或多义时
 * 再按表头认，且必须「特征列优先」：季度成果的「项目/工作名称」含「项目」、业务线业绩的
 * 「指标」含「指标」，按旧顺序会把它们分别喂给重点项目/核心指标导入后被逐行拒绝
 * 却仍记 success（审计 R4 P0-2）。
 */
function detectImportModule(sheetName, headers) {
  const sheetLower = String(sheetName || '').toLowerCase();
  const hits = [];
  if (matchSheetName(sheetLower, ['核心指标', 'a', 'kpi', '指标'])) hits.push('kpis');
  if (matchSheetName(sheetLower, ['重点工作', 'b', '项目', 'project'])) hits.push('projects');
  if (matchSheetName(sheetLower, ['业绩', 'c', '业绩追踪', 'performance'])) hits.push('performances');
  if (matchSheetName(sheetLower, ['月度', 'd', '月度工作', 'monthly'])) hits.push('monthly-tasks');
  if (matchSheetName(sheetLower, ['成果', 'e', '季度成果', 'achievement'])) hits.push('achievements');
  if (hits.length === 1) return hits[0];
  const headersLower = (Array.isArray(headers) ? headers : []).map(h => String(h == null ? '' : h).toLowerCase());
  if (matchHeaderName(headersLower, ['成果类型', '纳入下季计划', '沉淀负责人', 'achievement'])) return 'achievements';
  if (matchHeaderName(headersLower, ['业务类型', '业务线', '业绩', 'q1目标', 'q1 目标', 'performance'])) return 'performances';
  if (matchHeaderName(headersLower, ['工作类别', '工作事项', '月度', 'monthly'])) return 'monthly-tasks';
  if (matchHeaderName(headersLower, ['项目类型', '项目名称'])) return 'projects';
  if (matchHeaderName(headersLower, ['指标名', '指标', 'indicator', 'gmv'])) return 'kpis';
  return null;
}

// —— 各模块列映射（aliases 决定表头匹配，fallback 是无表头时的旧模板固定列位）——
const KPI_COLUMNS = {
  dept: { aliases: ['部门', '部门名称'], fallback: 0, label: '部门' },
  quarter: { aliases: ['季度'], fallback: 1, label: '季度' },
  year: { aliases: ['年份', '年度', 'year'], fallback: 2, label: '年份' },
  indicator: { aliases: ['指标名', '指标名称', '指标', 'indicator'], fallback: 3, label: '指标名' },
  target: { aliases: ['目标值', '目标', 'target'], fallback: 4, label: '目标值' },
  actual: { aliases: ['完成值', '实际值', '实际完成值', 'actual'], fallback: 5, label: '完成值' },
  unit: { aliases: ['单位', 'unit'], fallback: 6, label: '单位', optional: true },
};

const PROJECT_COLUMNS = {
  dept: { aliases: ['部门', '部门名称'], fallback: 0, label: '部门' },
  type: { aliases: ['项目类型', '类型'], fallback: 1, label: '项目类型' },
  name: { aliases: ['项目名称', '项目名', 'name'], fallback: 2, label: '项目名称' },
  owner_name: { aliases: ['负责人', '负责人姓名'], fallback: 3, label: '负责人' },
  goal: { aliases: ['工作目标', '目标'], fallback: 4, label: '工作目标' },
  weekly_progress: { aliases: ['本周进展', '进展'], fallback: 5, label: '本周进展' },
  progress_pct: { aliases: ['进度', '项目进度', '完成进度'], fallback: 6, label: '进度' },
  status: { aliases: ['状态', '项目状态'], fallback: 7, label: '状态' },
  risk_desc: { aliases: ['风险与问题', '风险'], fallback: 8, label: '风险与问题' },
  due_date: { aliases: ['历史预计完成时间/交付截止', '预计完成时间', '交付截止', '截止'], fallback: 9, label: '预计完成时间' },
  quarter: { aliases: ['建立季度', '季度', 'quarter'], fallback: 10, label: '季度' },
  management_mode: { aliases: ['管理模式'], fallback: -1, label: '管理模式', optional: true },
};

const PERFORMANCE_COLUMNS = {
  dept: { aliases: ['部门', '部门名称'], fallback: 0, label: '部门' },
  business_type: { aliases: ['业务类型', '业务线'], fallback: 1, label: '业务类型' },
  indicator: { aliases: ['指标'], fallback: 2, label: '指标' },
  unit: { aliases: ['单位'], fallback: 3, label: '单位', optional: true },
  q1_target: { aliases: ['q1目标'], fallback: 4, label: 'Q1目标' },
  q1_actual: { aliases: ['q1完成', 'q1实际'], fallback: 5, label: 'Q1完成' },
  q2_target: { aliases: ['q2目标'], fallback: 6, label: 'Q2目标' },
  q2_actual: { aliases: ['q2完成', 'q2实际'], fallback: 7, label: 'Q2完成' },
  q3_target: { aliases: ['q3目标'], fallback: 8, label: 'Q3目标' },
  q3_actual: { aliases: ['q3完成', 'q3实际'], fallback: 9, label: 'Q3完成' },
  q4_target: { aliases: ['q4目标'], fallback: 10, label: 'Q4目标' },
  q4_actual: { aliases: ['q4完成', 'q4实际'], fallback: 11, label: 'Q4完成' },
};

const MONTHLY_COLUMNS = {
  dept: { aliases: ['部门', '部门名称'], fallback: 0, label: '部门' },
  month: { aliases: ['月份', 'month'], fallback: 1, label: '月份' },
  owner_name: { aliases: ['负责人'], fallback: 2, label: '负责人' },
  category: { aliases: ['工作类别', '类别', 'category'], fallback: 3, label: '工作类别' },
  task: { aliases: ['工作事项', '事项', 'task'], fallback: 4, label: '工作事项' },
  goal: { aliases: ['工作目标', '目标'], fallback: 5, label: '工作目标' },
  actual_result: { aliases: ['实际完成情况', '实际结果'], fallback: 6, label: '实际完成情况' },
  output: { aliases: ['成果/产出', '成果产出', '产出'], fallback: 7, label: '成果/产出' },
  completion_rate: { aliases: ['完成度', '完成率'], fallback: 8, label: '完成度' },
  status: { aliases: ['状态'], fallback: 9, label: '状态' },
  highlights: { aliases: ['亮点与问题', '亮点'], fallback: 10, label: '亮点与问题' },
  next_month_plan: { aliases: ['下月跟进', '下月计划'], fallback: 11, label: '下月跟进' },
  quarter: { aliases: ['季度'], fallback: 12, label: '季度' },
};

const ACHIEVEMENT_COLUMNS = {
  dept: { aliases: ['部门', '部门名称'], fallback: 0, label: '部门' },
  quarter: { aliases: ['季度'], fallback: 1, label: '季度' },
  owner_name: { aliases: ['负责人'], fallback: 2, label: '负责人' },
  achievement_type: { aliases: ['成果类型'], fallback: 3, label: '成果类型' },
  project_name: { aliases: ['项目/工作名称', '项目名称', '工作名称'], fallback: 4, label: '项目/工作名称' },
  description: { aliases: ['成果描述', '描述'], fallback: 5, label: '成果描述' },
  quantified_result: { aliases: ['量化结果'], fallback: 6, label: '量化结果' },
  business_value: { aliases: ['业务价值'], fallback: 7, label: '业务价值' },
  reusable_content: { aliases: ['沉淀/可复用内容', '可复用内容'], fallback: 8, label: '沉淀/可复用内容' },
  include_next_quarter: { aliases: ['纳入下季计划', '纳入下季度'], fallback: 9, label: '纳入下季计划' },
  archive_owner: { aliases: ['沉淀负责人'], fallback: 10, label: '沉淀负责人' },
  completed_at: { aliases: ['完成时间', '完成日期'], fallback: 11, label: '完成时间' },
  priority: { aliases: ['优先级'], fallback: 12, label: '优先级' },
  year: { aliases: ['年份', '年度', 'year'], fallback: -1, label: '年份', optional: true },
};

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

      const moduleKey = detectImportModule(sheetName, headers);
      if (!moduleKey) {
        results.skipped.push({ sheet: sheetName, reason: '未识别到对应模块' });
        continue;
      }

      // KPI 审计日志必须在事务提交后才落库：logAudit 走独立连接、不参与本 sheet 的事务，
      // 若 sheet 回滚而日志已写，kpiHistoryService 回放会把一次并未发生的修改当成真实变更。
      const kpiAudits = [];
      let summary = null;

      try {
        await writeTx(async (t) => {
          if (moduleKey === 'kpis') {
            summary = await importKpis(rows, headers, deptMap, results, t, kpiAudits, archiveGuard);
          } else if (moduleKey === 'projects') {
            summary = await importProjects(rows, headers, deptMap, results, t, archiveGuard);
          } else if (moduleKey === 'performances') {
            summary = await importPerformances(rows, headers, deptMap, results, t);
          } else if (moduleKey === 'monthly-tasks') {
            summary = await importMonthlyTasks(rows, headers, deptMap, results, t, archiveGuard);
          } else if (moduleKey === 'achievements') {
            summary = await importAchievements(rows, headers, deptMap, results, t, archiveGuard);
          }
        });
        // 状态按实际写入/拒绝数给出：整表被拒记 failed、部分被拒记 partial，不再一律 success
        // （审计 R4 P0-2：业务线业绩/季度成果整表被拒却报 success）。
        const rejectedRows = Number(summary?.rejected) || 0;
        const writtenRows = (Number(summary?.imported) || 0) + (Number(summary?.updated) || 0);
        const status = rejectedRows === 0 ? 'success' : (writtenRows > 0 ? 'partial' : 'failed');
        results.sheets.push({
          sheet: sheetName,
          status,
          imported: Number(summary?.imported) || 0,
          updated: Number(summary?.updated) || 0,
          rejected: rejectedRows,
        });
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
      : (results.errors.length ? '导入完成，部分工作表未导入（详见错误明细）' : '导入完成');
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
  const cols = resolveColumns(headers, KPI_COLUMNS, '核心指标');
  let count = 0;
  let updated = 0;
  let rejected = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const deptName = textOf(row, cols.dept);
    if (!deptName) continue;
    const deptId = deptMap[deptName];
    if (!deptId) {
      // 以前这里是静默 continue：导入完提示「成功」，人却发现少了半张表。
      pushRowError(results, '核心指标', i, `部门「${deptName}」不存在或不在你的数据范围内，本行已跳过`);
      rejected++;
      continue;
    }

    const quarter = textOf(row, cols.quarter) || 'Q1';
    const year = parseInt(cellOf(row, cols.year), 10) || new Date().getFullYear();
    const indicatorName = textOf(row, cols.indicator);

    // —— 逐行校验（审计 M-8）：季度/年份/负数，任一不过就跳过这一行并给出中文理由 ——
    const rowErr = (indicatorName ? null : '缺少指标名')
      || checkQuarter(quarter) || checkYear(year)
      || checkNonNegative(cellOf(row, cols.target), '目标值') || checkNonNegative(cellOf(row, cols.actual), '完成值');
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
      target: parseFloat(cellOf(row, cols.target)) || 0,
      actual: parseFloat(cellOf(row, cols.actual)) || 0,
    };
    // 单位列按表头定位（导出件里它排在第 8 列，第 7 列是完成率）；表头没有该列时更新保留原值、新建用默认
    const unitRaw = textOf(row, cols.unit);

    // 去重(upsert)：同 (dept_id, quarter, year, indicator_name) 已存在则更新，
    // 否则重复导入同一文件会把所有 KPI 行翻倍。配套 migration 加了唯一部分索引兜底。
    const existing = await Kpi.findOne({
      where: { dept_id: deptId, quarter, year, indicator_name: indicatorName },
      transaction,
    });
    if (unitRaw) payload.unit = unitRaw;
    if (existing) {
      const oldValues = existing.toJSON();
      await existing.update(payload, { transaction });
      auditQueue.push({ id: existing.id, action: 'update', oldValues, newValues: existing.toJSON() });
      updated++;
    } else {
      const created = await Kpi.create({
        dept_id: deptId, quarter, year, indicator_name: indicatorName,
        ...payload, unit: payload.unit || '万元',
      }, { transaction });
      auditQueue.push({ id: created.id, action: 'create', oldValues: null, newValues: created.toJSON() });
      count++;
    }
  }
  const summary = { name: '核心指标', imported: count, updated, rejected };
  results.sheets.push(summary);
  return summary;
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
  const cols = resolveColumns(headers, PROJECT_COLUMNS, '重点工作');
  let count = 0;
  let updated = 0;
  let rejected = 0;
  const yearCol = findYearColumn(headers);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const deptName = textOf(row, cols.dept);
    if (!deptName) continue;
    const deptId = deptMap[deptName];
    if (!deptId) {
      pushRowError(results, '重点工作', i, `部门「${deptName}」不存在或不在你的数据范围内，本行已跳过`);
      rejected++;
      continue;
    }

    const quarter = textOf(row, cols.quarter) || 'Q1';
    const projectName = textOf(row, cols.name);
    // 逐行校验（审计 M-8）：季度合法 + 进度 0~100 + 年份（L10：年份列优先，否则由季度推算）
    const progressRaw = cellOf(row, cols.progress_pct);
    const { year: currentYear } = projectImportYear(quarter, row, yearCol);
    const dueRaw = cellOf(row, cols.due_date);
    const dueDate = normalizeDateOnly(dueRaw);
    const modeRaw = cellOf(row, cols.management_mode);
    const managementMode = parseManagementMode(modeRaw);
    let rowErr = (projectName ? null : '缺少项目名称')
      || checkQuarter(quarter) || checkYear(currentYear);
    if (!rowErr && progressRaw !== undefined && progressRaw !== null && progressRaw !== '') {
      const pct = Number(progressRaw);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) rowErr = `进度必须在 0–100 之间（填的是「${progressRaw}」）`;
    }
    if (!rowErr && dueRaw !== undefined && dueRaw !== null && String(dueRaw).trim() !== '' && !dueDate) {
      rowErr = `预计完成时间不是有效日期（填的是「${String(dueRaw).slice(0, 20)}」）`;
    }
    if (!rowErr && managementMode === 'invalid') {
      rowErr = `管理模式无法识别（填的是「${String(modeRaw).slice(0, 20)}」），应为「持续运营」或「一次性交付」`;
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

    const payload = {
      type: textOf(row, cols.type),
      owner_name: textOf(row, cols.owner_name),
      goal: textOf(row, cols.goal),
      weekly_progress: textOf(row, cols.weekly_progress),
      progress_pct: parseInt(progressRaw, 10) || 0,
      status: ['未启动', '进行中', '合作中', '阻塞中', '风险', '完成'].includes(textOf(row, cols.status)) ? textOf(row, cols.status) : '未启动',
      risk_desc: textOf(row, cols.risk_desc),
      due_date: dueDate,
    };
    if (managementMode) payload.management_mode = managementMode;

    // 幂等（审计 R4 P0-2）：按导出件可见的自然键 (部门, 项目名称, 建立季度, 年份) 找回已有行并更新，
    // 重复导入同一份导出文件不再每次多插一行。
    const existing = await Project.findOne({
      where: { dept_id: deptId, name: projectName, quarter, year: currentYear },
      order: [['id', 'ASC']],
      transaction,
    });
    if (existing) {
      await existing.update(payload, { transaction });
      updated++;
    } else {
      await Project.create({
        dept_id: deptId,
        name: projectName,
        quarter,
        // 归档检查按 currentYear 判，落库也必须写同一个年份；此前不传 year 走模型默认值，
        // 检查一个年份、写另一个年份（2026-09-11 审计）。currentYear 是本行的落库年份（L10）
        year: currentYear,
        management_mode: managementMode || 'continuous',
        ...payload,
      }, { transaction });
      count++;
    }
  }
  const summary = { name: '重点工作', imported: count, updated, rejected };
  results.sheets.push(summary);
  return summary;
}

/**
 * 导入 C 表：业务线业绩
 */
async function importPerformances(rows, headers, deptMap, results, transaction) {
  const cols = resolveColumns(headers, PERFORMANCE_COLUMNS, '业务线业绩');
  let count = 0;
  let updated = 0;
  let rejected = 0;
  // 说明：performances 已被摘出可归档清单（archiveCheckService.MODULE_MAP 有注释：
  // 它是 q1~q4 宽表，没有季度维度可锁），所以这里只做数值边界，不做归档判定。
  const Q_KEYS = ['q1_target', 'q1_actual', 'q2_target', 'q2_actual', 'q3_target', 'q3_actual', 'q4_target', 'q4_actual'];
  const Q_LABELS = ['Q1 目标', 'Q1 完成', 'Q2 目标', 'Q2 完成', 'Q3 目标', 'Q3 完成', 'Q4 目标', 'Q4 完成'];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const deptName = textOf(row, cols.dept);
    if (!deptName) continue;
    const deptId = deptMap[deptName];
    if (!deptId) {
      pushRowError(results, '业务线业绩', i, `部门「${deptName}」不存在或不在你的数据范围内，本行已跳过`);
      rejected++;
      continue;
    }

    const businessType = textOf(row, cols.business_type);
    const indicator = textOf(row, cols.indicator);
    // 逐行校验（审计 M-8）：八个季度数字一律不许为负，负目标会让完成率与预警状态整体反向
    let rowErr = (businessType ? null : '缺少业务类型') || (indicator ? null : '缺少指标');
    for (let c = 0; c < Q_KEYS.length && !rowErr; c++) {
      rowErr = checkNonNegative(cellOf(row, cols[Q_KEYS[c]]), Q_LABELS[c]);
    }
    if (rowErr) {
      pushRowError(results, '业务线业绩', i, `${deptName}「${indicator}」：${rowErr}`);
      rejected++;
      continue;
    }

    const payload = {
      business_type: businessType,
      indicator,
    };
    const unitRaw = textOf(row, cols.unit);
    if (unitRaw) payload.unit = unitRaw;
    Q_KEYS.forEach((key) => { payload[key] = parseFloat(cellOf(row, cols[key])) || 0; });

    // 幂等（审计 R4 P0-2）：业务线业绩是 (部门, 业务类型, 指标) 唯一的一张宽表，
    // 重复导入同一份导出文件时更新原行而不是再插一行。
    const existing = await Performance.findOne({
      where: { dept_id: deptId, business_type: businessType, indicator },
      order: [['id', 'ASC']],
      transaction,
    });
    if (existing) {
      await existing.update(payload, { transaction });
      updated++;
    } else {
      await Performance.create({ dept_id: deptId, unit: '万元', ...payload }, { transaction });
      count++;
    }
  }
  const summary = { name: '业务线业绩', imported: count, updated, rejected };
  results.sheets.push(summary);
  return summary;
}

/**
 * 导入 D 表：月度工作
 */
async function importMonthlyTasks(rows, headers, deptMap, results, transaction, archiveGuard = null) {
  const cols = resolveColumns(headers, MONTHLY_COLUMNS, '月度工作');
  let count = 0;
  let updated = 0;
  let rejected = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const deptName = textOf(row, cols.dept);
    if (!deptName) continue;
    const deptId = deptMap[deptName];
    if (!deptId) {
      pushRowError(results, '月度工作', i, `部门「${deptName}」不存在或不在你的数据范围内，本行已跳过`);
      rejected++;
      continue;
    }

    const month = textOf(row, cols.month);
    const quarter = textOf(row, cols.quarter) || 'Q1';
    const taskName = textOf(row, cols.task);
    const ownerName = textOf(row, cols.owner_name);
    const category = textOf(row, cols.category);
    // 年份口径与模型 beforeValidate 一致：从 month(2026-04) 前四位取
    const parsedYear = parseInt(String(month).slice(0, 4), 10);
    const year = Number.isFinite(parsedYear) ? parsedYear : new Date().getFullYear();

    // 逐行校验（审计 M-8）：季度 / 年份 / 完成度 0~100；月份与必填列也在这里拦住，
    // 避免落库时被模型约束整表回滚（审计 R4 P0-2 类型校验）。
    const completionRaw = cellOf(row, cols.completion_rate);
    let rowErr = (/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? null : `月份格式应为 YYYY-MM（填的是「${month}」）`)
      || (taskName ? null : '缺少工作事项')
      || (ownerName ? null : '缺少负责人')
      || (category ? null : '缺少工作类别')
      || checkQuarter(quarter) || checkYear(year);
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

    const payload = {
      category,
      goal: textOf(row, cols.goal),
      actual_result: textOf(row, cols.actual_result),
      output: textOf(row, cols.output),
      completion_rate: parseInt(completionRaw, 10) || 0,
      status: ['未启动', '进行中', '风险', '完成'].includes(textOf(row, cols.status)) ? textOf(row, cols.status) : '未启动',
      highlights: textOf(row, cols.highlights),
      next_month_plan: textOf(row, cols.next_month_plan),
      quarter,
    };
    // 幂等（审计 R4 P0-2）：同 (部门, 月份, 工作事项, 负责人) 视为同一条，回导更新不新增。
    const existing = await MonthlyTask.findOne({
      where: { dept_id: deptId, month, task: taskName, owner_name: ownerName },
      order: [['id', 'ASC']],
      transaction,
    });
    if (existing) {
      await existing.update(payload, { transaction });
      updated++;
    } else {
      await MonthlyTask.create({
        dept_id: deptId,
        month,
        owner_name: ownerName,
        task: taskName,
        ...payload,
      }, { transaction });
      count++;
    }
  }
  const summary = { name: '月度工作', imported: count, updated, rejected };
  results.sheets.push(summary);
  return summary;
}

/**
 * 导入 E 表：季度成果
 */
async function importAchievements(rows, headers, deptMap, results, transaction, archiveGuard = null) {
  const cols = resolveColumns(headers, ACHIEVEMENT_COLUMNS, '季度成果');
  let count = 0;
  let updated = 0;
  let rejected = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const deptName = textOf(row, cols.dept);
    if (!deptName) continue;
    const deptId = deptMap[deptName];
    if (!deptId) {
      pushRowError(results, '季度成果', i, `部门「${deptName}」不存在或不在你的数据范围内，本行已跳过`);
      rejected++;
      continue;
    }

    const quarter = textOf(row, cols.quarter) || 'Q1';
    const projName = textOf(row, cols.project_name);
    const ownerName = textOf(row, cols.owner_name);
    const achievementType = textOf(row, cols.achievement_type);
    // 年份口径与模型 beforeValidate / achievementController.achievementYear 一致：completed_at 优先。
    // 按 'YYYY-MM-DD' 直接取年份，避免 new Date('2026-12-01') 在不同时区落到前一天/前一年。
    // 导出件末尾带「年份」列时以该列为准（completed_at 为空的历史成果也能还原原年份）。
    const completedRaw = cellOf(row, cols.completed_at);
    const completedAt = normalizeDateOnly(completedRaw);
    const rawYearCell = cellOf(row, cols.year);
    const hasYearCell = rawYearCell !== undefined && rawYearCell !== null && String(rawYearCell).trim() !== '';
    const year = hasYearCell
      ? Number.parseInt(String(rawYearCell).trim(), 10)
      : (completedAt ? Number(completedAt.slice(0, 4)) : new Date().getFullYear());
    const includeRaw = cellOf(row, cols.include_next_quarter);

    const rowErr = (projName ? null : '缺少项目/工作名称')
      || (ownerName ? null : '缺少负责人')
      || (achievementType ? null : '缺少成果类型')
      || (completedRaw !== undefined && completedRaw !== null && String(completedRaw).trim() !== '' && !completedAt
        ? `完成时间不是有效日期（填的是「${String(completedRaw).slice(0, 20)}」）` : null)
      || checkQuarter(quarter) || checkYear(year);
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

    const payload = {
      description: textOf(row, cols.description),
      quantified_result: textOf(row, cols.quantified_result),
      business_value: textOf(row, cols.business_value),
      reusable_content: textOf(row, cols.reusable_content),
      include_next_quarter: includeRaw === true || ['是', 'true', 'TRUE', '1', 'yes'].includes(String(includeRaw ?? '').trim()),
      archive_owner: textOf(row, cols.archive_owner),
      completed_at: completedAt,
      priority: ['高', '中', '低'].includes(textOf(row, cols.priority)) ? textOf(row, cols.priority) : '中',
    };
    // 幂等（审计 R4 P0-2）：同 (部门, 季度, 年份, 成果类型, 项目/工作名称, 负责人) 视为同一条成果。
    const existing = await Achievement.findOne({
      where: { dept_id: deptId, quarter, year, achievement_type: achievementType, project_name: projName, owner_name: ownerName },
      order: [['id', 'ASC']],
      transaction,
    });
    if (existing) {
      await existing.update(payload, { transaction });
      updated++;
    } else {
      await Achievement.create({
        dept_id: deptId,
        quarter,
        year,
        owner_name: ownerName,
        achievement_type: achievementType,
        project_name: projName,
        ...payload,
      }, { transaction });
      count++;
    }
  }
  const summary = { name: '季度成果', imported: count, updated, rejected };
  results.sheets.push(summary);
  return summary;
}

module.exports = {
  importExcel,
  // 导出给单测锁死逐行校验与归档守卫（审计 M-8）
  _internal: {
    checkNonNegative, checkYear, checkQuarter, makeArchiveGuard, importKpis, importProjects, rowLabel,
    projectImportYear, findYearColumn,
    // 审计 R4 P0-2：表头驱动的模块路由/列映射与值规范化
    detectImportModule, resolveColumns, columnIndex, normalizeHeaderLabel, normalizeDateOnly, parseManagementMode,
  },
};
