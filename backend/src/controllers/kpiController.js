const { markScoped } = require('../utils/scopeWhere');
const { sequelize, Kpi, Department } = require('../models');
const { writeTx } = require('../utils/writeTx'); // 写事务统一 IMMEDIATE（M3）
const { success, error } = require('../utils/response');
const { Op } = require('sequelize');
const { logAudit } = require('../services/auditLogService');
// isArchived 是不带响应副作用的版本，事务里要先 rollback 再回错，不能用 checkArchived 直接写响应
const { checkArchived, isArchived } = require('../services/archiveCheckService');
const { getQuarterTimeProgress, getYearTimeProgress, getProgressLabel, getProgressColorKey } = require('../utils/timeProgress');
const { effectiveRate } = require('../utils/indicatorDirection');
const { recomputeDeptGmvRollup, isDerivedGmvRow, summarizeQuarterGmvRows } = require('../utils/gmvComposition');
const { getKpiWeeklyDeltas } = require('../services/kpiHistoryService');
const moment = require('moment');

function byDept(req, id) {
  return markScoped(req.deptFilter ? { id, dept_id: req.deptFilter } : { id });
}

function getOperator(req) {
  return { id: req.user.id, name: req.user.name || req.user.username };
}

// 构成指标写入后重算相关季度的派生 GMV 汇总行；失败只记日志不影响主流程。
async function syncGmvRollup(quarter, year) {
  try { await recomputeDeptGmvRollup(Kpi, { quarter, year: year || new Date().getFullYear() }); }
  catch (e) { console.error('GMV 汇总行重算失败:', e.message); }
}

/**
 * KPI 写入后重拍当日预测快照（2026-09-03 二期 M-7）。
 * ------------------------------------------------------------------
 * 快照原本一天只在 09:30 拍一次，而录入集中在 09–11 点：快照落在录入高峰中间，
 * 存下来的是「今天录了一半」的中间态，7 日对比与周报都在拿半截数据比半截数据。
 * 这里只登记一个 debounce 定时器（默认 90s，连续录入合并成一次），真正的重拍在
 * forecastSnapshotService 里做，saveRow 幂等、重复跑只是原地更新同一行。
 * 不评估告警：告警仍由每日 18:30 的 cron 统一评估，否则改一个数就刷一批通知。
 * 失败只记日志——录入本身已经成功，重拍失败不能反过来把录入判成失败。
 */
function touchForecastSnapshot(reason) {
  try { require('../services/forecastSnapshotService').scheduleSnapshotRebuild(reason); }
  catch (e) { console.error('预测快照重拍登记失败(不影响录入):', e.message); }
}

/**
 * 获取 KPI 列表
 * GET /api/kpis?quarter=Q1&year=2026
 */
async function getKpis(req, res) {
  try {
    const { quarter, year } = req.query;
    const where = {};

    if (quarter) where.quarter = quarter;
    if (year) where.year = parseInt(year);
    if (req.deptFilter) where.dept_id = req.deptFilter;

    const kpis = await Kpi.findAll({
      where: markScoped(where),
      include: [{ model: Department, attributes: ['id', 'name'] }],
      order: [['dept_id', 'ASC'], ['indicator_name', 'ASC']]
    });

    // 后端硬计算完成率 + 时间进度对比
    const now = new Date();
    const currentYear = now.getFullYear();
    const result = kpis.map(kpi => {
      const data = kpi.toJSON();
      data.completion_rate = data.target > 0 
        ? parseFloat(((data.actual / data.target) * 100).toFixed(2))
        : 0;
      // 根据季度或年份计算时间进度
      const tp = data.quarter
        ? getQuarterTimeProgress(data.quarter, data.year || currentYear, now)
        : getYearTimeProgress(data.year || currentYear, now);
      data.time_progress = tp;
      // 反向指标（客诉率等）状态/着色按方向折算后的有效完成率判定，
      // completion_rate 保持原始值供展示（审计 DT-N4）
      const judgedRate = effectiveRate(data.indicator_name, data.actual, data.target, data.completion_rate);
      data.progress_label = getProgressLabel(judgedRate, tp);
      data.progress_status = getProgressColorKey(judgedRate, tp);
      return data;
    });

    success(res, result);
  } catch (err) {
    console.error('获取 KPI 失败:', err);
    error(res, '获取 KPI 失败', 1, 500);
  }
}

/**
 * 指标页四季度「部门 GMV」汇总。
 * GET /api/kpis/quarter-gmv-summary?year=2026
 *
 * 只返回聚合值，避免前端拿全部 KPI 行自行拼口径；数据范围仍由 applyDataScope('kpi') 注入。
 */
async function getQuarterGmvSummary(req, res) {
  try {
    const year = Number(req.query.year || new Date().getFullYear());
    const boundErr = checkNumericBounds({ year });
    if (boundErr) return error(res, boundErr, 400, 400);

    const where = { year };
    if (req.deptFilter) where.dept_id = req.deptFilter;
    const rows = await Kpi.findAll({
      where: markScoped(where),
      attributes: ['quarter', 'dept_id', 'indicator_name', 'target', 'actual'],
      raw: true,
    });
    return success(res, summarizeQuarterGmvRows(rows, { companyView: !req.deptFilter }));
  } catch (err) {
    console.error('获取季度部门 GMV 汇总失败:', err);
    return error(res, '获取季度部门 GMV 汇总失败', 1, 500);
  }
}

/**
 * 创建 KPI
 * POST /api/kpis
 */
/**
 * 目标/完成值/年份的数值边界。
 * ---------------------------------------------------------------------------
 * 负目标值会让完成率、时间进度对照、主控台 HeroBand 的聚合口径一并算出荒谬值
 * （target=-99999.5 时 actual/target 是负完成率，条形图直接反向）。
 * 前端 InputNumber 没有 min、服务端也没有符号校验，直接调接口能存进去。
 * 年份同理：1800 这种值查得出空结果，却没有任何提示说"年份不合理"。
 */
const YEAR_MIN = 2020;
const YEAR_MAX = 2100;
function checkNumericBounds(payload) {
  for (const f of ['target', 'actual']) {
    const v = payload[f];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'number' && typeof v !== 'string') return `${f === 'target' ? '目标值' : '完成值'}必须是数字`;
    const n = Number(v);
    if (!Number.isFinite(n)) return `${f === 'target' ? '目标值' : '完成值'}必须是数字`;
    if (n < 0) return `${f === 'target' ? '目标值' : '完成值'}不能为负数（填的是 ${n}）`;
  }
  if (payload.year !== undefined && payload.year !== null && payload.year !== '') {
    if (typeof payload.year !== 'number' && typeof payload.year !== 'string') return '年份必须是数字';
    const y = Number(payload.year);
    if (!Number.isInteger(y) || y < YEAR_MIN || y > YEAR_MAX) {
      return `年份必须在 ${YEAR_MIN}–${YEAR_MAX} 之间（填的是 ${payload.year}）`;
    }
  }
  return null;
}

async function createKpi(req, res) {
  try {
    const { dept_id, quarter, year, indicator_name, target, actual, unit } = req.body;

    if (!dept_id || !quarter || !indicator_name) {
      return error(res, '部门、季度和指标名不能为空');
    }
    const boundErr = checkNumericBounds(req.body);
    if (boundErr) return error(res, boundErr);

    // 部门权限校验
    if (req.deptFilter && req.deptFilter !== parseInt(dept_id)) {
      return error(res, '无权为其他部门创建数据', 403, 403);
    }

    // year 默认用「当前年」，不能硬编码 2026（否则 2027 起漏传 year 的创建会静默落入 2026）
    const effectiveYear = year || new Date().getFullYear();

    // 归档锁（2026-09-02 审计 M-8）：此前只有 update/delete 查归档，create 完全不查。
    // 归档的语义是「这个季度封账了」，能往里新增一行就等于没封——季度总计照样会变，
    // 而复盘/周报/预测都以为这季不会再动了。
    const createBlocked = await checkArchived('kpis', quarter, effectiveYear, error, res);
    if (createBlocked) return;

    // 去重：同 部门+季度+年+指标 已存在则禁止重复创建（防止重复录入导致目标总计虚高、完成度错乱）
    const dup = await Kpi.findOne({ where: markScoped({ dept_id, quarter, year: effectiveYear, indicator_name }) });
    if (dup) {
      return error(res, `该部门 ${quarter} 的「${indicator_name}」指标已存在（目标 ${dup.target}），请直接编辑该指标，不要重复创建`);
    }

    const kpi = await Kpi.create({
      dept_id,
      quarter,
      year: effectiveYear,
      indicator_name,
      target: target || 0,
      actual: actual || 0,
      unit: unit || '万元'
    });

    await logAudit('kpis', kpi.id, 'create', getOperator(req), null, kpi.toJSON());
    // 新增的是构成指标 → 重算派生 GMV 汇总；新增的是 GMV 行本身 → 不触发(尊重管理员手工值)
    if (!isDerivedGmvRow(dept_id, indicator_name)) await syncGmvRollup(quarter, effectiveYear);
    touchForecastSnapshot('kpi_create');

    success(res, kpi, 'KPI 创建成功');
  } catch (err) {
    console.error('创建 KPI 失败:', err);
    error(res, '创建 KPI 失败', 1, 500);
  }
}

function normalizeAnnualRows(payload = {}) {
  const allowed = new Set(['Q1', 'Q2', 'Q3', 'Q4']);
  const rows = Array.isArray(payload.quarters) ? payload.quarters : [];
  const out = [];
  for (const row of rows) {
    if (!allowed.has(row?.quarter)) throw new Error(`季度无效：${row?.quarter || '空'}`);
    if (row.target === undefined || row.target === null || row.target === '') continue;
    for (const field of ['target', 'actual']) {
      const value = row[field];
      if (value !== undefined && value !== null && value !== '' && typeof value !== 'number' && typeof value !== 'string') {
        throw new Error(`${row.quarter} ${field === 'target' ? '目标值' : '完成值'}必须是非负数字`);
      }
    }
    const target = Number(row.target);
    const actual = row.actual === undefined || row.actual === null || row.actual === '' ? 0 : Number(row.actual);
    if (!Number.isFinite(target) || target < 0) throw new Error(`${row.quarter} 目标值必须是非负数字`);
    if (!Number.isFinite(actual) || actual < 0) throw new Error(`${row.quarter} 完成值必须是非负数字`);
    out.push({ quarter: row.quarter, target, actual });
  }
  if (!out.length) throw new Error('请至少填写一个季度的目标值');
  return out;
}

/** POST /api/kpis/annual —— 年度指标批量创建，四季全有或全无。 */
async function createAnnualKpis(req, res) {
  let t;
  try { t = await writeTx(); } catch (err) { console.error('开启事务失败:', err.message); return error(res, '数据库繁忙，请稍后重试', 503, 503); }
  try {
    const { dept_id, year, indicator_name, unit } = req.body || {};
    if (!dept_id || !indicator_name) {
      await t.rollback();
      return error(res, '部门和指标名不能为空', 400, 400);
    }
    const boundErr = checkNumericBounds({ year });
    if (boundErr) {
      await t.rollback();
      return error(res, boundErr, 400, 400);
    }
    if (req.deptFilter && req.deptFilter !== Number(dept_id)) {
      await t.rollback();
      return error(res, '无权为其他部门创建数据', 403, 403);
    }

    let rows;
    try { rows = normalizeAnnualRows(req.body); }
    catch (validationError) {
      await t.rollback();
      return error(res, validationError.message, 400, 400);
    }

    const effectiveYear = Number(year || new Date().getFullYear());
    const quarters = rows.map((row) => row.quarter);

    // 归档锁（审计 M-8）：年度批量同样要逐季度查，只要有一个季度封了账就整批拒绝
    // （四季全有或全无是这个接口的既定语义，不能只写没归档的那几季）。
    for (const q of quarters) {
      const archived = await isArchived('kpis', q, effectiveYear);
      if (archived) {
        await t.rollback();
        return error(res, `${effectiveYear} ${q} 数据已归档，不可新增指标`, 400, 400);
      }
    }

    const duplicate = await Kpi.findOne({
      where: markScoped({ dept_id, year: effectiveYear, indicator_name, quarter: { [Op.in]: quarters } }),
      transaction: t,
    });
    if (duplicate) {
      await t.rollback();
      return error(res, `${duplicate.quarter} 的「${indicator_name}」已存在，请先编辑或取消该季度`, 409, 409);
    }

    const created = [];
    for (const row of rows) {
      const kpi = await Kpi.create({
        dept_id: Number(dept_id), year: effectiveYear, indicator_name,
        quarter: row.quarter, target: row.target, actual: row.actual, unit: unit || '万元',
      }, { transaction: t });
      created.push(kpi);
    }
    await t.commit();

    for (const kpi of created) {
      await logAudit('kpis', kpi.id, 'create', getOperator(req), null, kpi.toJSON());
      if (!isDerivedGmvRow(kpi.dept_id, kpi.indicator_name)) await syncGmvRollup(kpi.quarter, kpi.year);
    }
    touchForecastSnapshot('kpi_annual_create');
    return success(res, {
      created: created.map((kpi) => ({ id: kpi.id, quarter: kpi.quarter })),
      count: created.length,
    }, `已创建 ${created.length} 个季度指标`);
  } catch (err) {
    if (!t.finished) await t.rollback();
    console.error('年度指标批量创建失败:', err);
    return error(res, '年度指标创建失败，未写入任何季度', 1, 500);
  }
}

/**
 * 更新 KPI
 * PUT /api/kpis/:id
 */
async function updateKpi(req, res) {
  try {
    const { id } = req.params;
    let kpi = await Kpi.findOne({ where: byDept(req, id), include: [Department] });

    if (!kpi) {
      return error(res, 'KPI 不存在');
    }

    if (req.deptFilter && req.deptFilter !== kpi.dept_id) {
      return error(res, '无权修改其他部门数据', 403, 403);
    }

    const isBlocked = await checkArchived('kpis', kpi.quarter, kpi.year, error, res);
    if (isBlocked) return;

    // 字段白名单
    const allowedFields = ['dept_id', 'quarter', 'year', 'indicator_name', 'target', 'actual', 'unit'];
    const updateData = {};
    allowedFields.forEach(f => { if (req.body[f] !== undefined) updateData[f] = req.body[f]; });

    const boundErr = checkNumericBounds(updateData);
    if (boundErr) return error(res, boundErr);

    // 校验新 dept_id 是否在权限范围内（防止跨部门转移）
    if (updateData.dept_id !== undefined && req.deptFilter && parseInt(updateData.dept_id) !== req.deptFilter) {
      return error(res, '无权将数据转移到其他部门', 403, 403);
    }

    const editingDerivedGmv = isDerivedGmvRow(kpi.dept_id, kpi.indicator_name);
    const oldValues = kpi.toJSON();

    // 乐观锁：KPI 是多人同时编辑的表（周会前尤其集中），裸 update 会让后写方
    // 静默覆盖先写方，双方都以为自己保存成功了。口径与 projectController 的实现一致。
    // updated_at 由前端把读到的值原样回传；缺它就拒绝，避免"忘了传等于关掉锁"。
    const providedUpdatedAt = req.body.updated_at;
    if (!providedUpdatedAt) {
      return error(res, '缺少 updated_at 参数，无法验证数据版本', 400, 400);
    }
    const [affectedRows] = await Kpi.update(updateData, {
      where: { id: kpi.id, updated_at: providedUpdatedAt },
      individualHooks: false,
    });
    if (affectedRows === 0) {
      return error(res, '这条指标已被他人修改，请刷新页面后重试', 409, 409);
    }
    kpi = await Kpi.findOne({ where: byDept(req, id), include: [Department] });
    await logAudit('kpis', kpi.id, 'update', getOperator(req), oldValues, kpi.toJSON());
    // 编辑的是构成指标 → 重算派生 GMV 汇总；管理员直接编辑 GMV 行 → 保留其手工值(不自我覆盖)
    if (!editingDerivedGmv) await syncGmvRollup(kpi.quarter, kpi.year);
    touchForecastSnapshot('kpi_update');
    success(res, kpi, 'KPI 更新成功');
  } catch (err) {
    console.error('更新 KPI 失败:', err);
    error(res, '更新 KPI 失败', 1, 500);
  }
}

/**
 * 删除 KPI
 * DELETE /api/kpis/:id
 */
async function deleteKpi(req, res) {
  try {
    const { id } = req.params;
    const kpi = await Kpi.findOne({ where: byDept(req, id) });

    if (!kpi) {
      return error(res, 'KPI 不存在');
    }

    if (req.deptFilter && req.deptFilter !== kpi.dept_id) {
      return error(res, '无权删除其他部门数据', 403, 403);
    }

    const isBlocked = await checkArchived('kpis', kpi.quarter, kpi.year, error, res);
    if (isBlocked) return;

    const oldValues = kpi.toJSON();
    const { quarter: delQuarter, year: delYear, dept_id: delDept, indicator_name: delInd } = kpi;
    await kpi.destroy();
    await logAudit('kpis', id, 'delete', getOperator(req), oldValues, null);
    // 删除的是构成指标 → 重算派生 GMV 汇总；删除的是 GMV 行本身 → 不重建(尊重管理员操作)
    if (!isDerivedGmvRow(delDept, delInd)) await syncGmvRollup(delQuarter, delYear);
    touchForecastSnapshot('kpi_delete');
    success(res, null, 'KPI 删除成功');
  } catch (err) {
    console.error('删除 KPI 失败:', err);
    error(res, '删除 KPI 失败', 1, 500);
  }
}

/**
 * 获取当前季度首页数据
 * GET /api/kpis/dashboard
 */
async function getDashboardKpis(req, res) {
  try {
    const now = new Date();
    const month = now.getMonth() + 1;
    const currentQuarter = month <= 3 ? 'Q1' : month <= 6 ? 'Q2' : month <= 9 ? 'Q3' : 'Q4';
    const currentYear = now.getFullYear();

    // V4: 数据范围过滤
    const deptFilter = req.deptFilter ? { dept_id: req.deptFilter } : {};

    const kpis = await Kpi.findAll({
      where: markScoped({ quarter: currentQuarter, year: currentYear, ...deptFilter }),
      include: [{ model: Department, attributes: ['id', 'name'] }]
    });

    const result = kpis.map(kpi => {
      const data = kpi.toJSON();
      data.completion_rate = data.target > 0
        ? parseFloat(((data.actual / data.target) * 100).toFixed(2))
        : 0;
      const tp = getQuarterTimeProgress(currentQuarter, currentYear);
      data.time_progress = tp;
      // 反向指标（客诉率等）状态/着色按方向折算后的有效完成率判定，
      // completion_rate 保持原始值供展示（审计 DT-N4）
      const judgedRate = effectiveRate(data.indicator_name, data.actual, data.target, data.completion_rate);
      data.progress_label = getProgressLabel(judgedRate, tp);
      data.progress_status = getProgressColorKey(judgedRate, tp);
      return data;
    });

    success(res, {
      quarter: currentQuarter,
      year: currentYear,
      kpis: result
    });
  } catch (err) {
    console.error('获取仪表盘 KPI 失败:', err);
    error(res, '获取仪表盘数据失败', 1, 500);
  }
}


/**
 * 指标本周环比（只读）
 * GET /api/kpis/weekly-delta?quarter=Q3&year=2026
 * ------------------------------------------------------------------
 * 「较上周」取自 audit_logs 回放出的两个时点差值，而不是周报快照——
 * 周报是"当时怎么写的"，会被事后编辑；日志是流水，回放得到的是当时的真值。
 * 任一端不可判定时该指标不给环比（返回 null），不编造。
 */
async function getWeeklyDelta(req, res) {
  try {
    const weekStart = moment().startOf('isoWeek').format('YYYY-MM-DD');
    const weekEnd = moment().endOf('isoWeek').format('YYYY-MM-DD');
    const filter = {};
    if (req.query.year) filter.year = parseInt(req.query.year, 10);
    if (req.query.quarter) filter.quarter = req.query.quarter;
    // 部门角色只给本部门指标的增量：本文件其余接口都消费 deptFilter，
    // 此前唯独这里全量透出全公司 KPI 增量（2026-08-29 审计 AC-N2）
    if (req.deptFilter) filter.dept_id = req.deptFilter;

    const map = await getKpiWeeklyDeltas(weekStart, weekEnd, filter);
    const out = {};
    for (const [id, v] of map) out[id] = v.delta;
    success(res, { week_start: weekStart, week_end: weekEnd, deltas: out });
  } catch (err) {
    console.error('获取指标周环比失败:', err);
    error(res, '获取指标周环比失败', 1, 500);
  }
}

module.exports = {
  getWeeklyDelta, getKpis, getQuarterGmvSummary, createKpi, createAnnualKpis, updateKpi, deleteKpi, getDashboardKpis,
  _internal: { checkNumericBounds, normalizeAnnualRows } };
