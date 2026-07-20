const { Kpi, Department } = require('../models');
const { success, error } = require('../utils/response');
const { Op } = require('sequelize');
const { logAudit } = require('../services/auditLogService');
const { checkArchived } = require('../services/archiveCheckService');
const { getQuarterTimeProgress, getYearTimeProgress, getProgressLabel, getProgressColorKey } = require('../utils/timeProgress');
const { recomputeDeptGmvRollup, isDerivedGmvRow } = require('../utils/gmvComposition');

function getOperator(req) {
  return { id: req.user.id, name: req.user.name || req.user.username };
}

// 构成指标写入后重算相关季度的派生 GMV 汇总行；失败只记日志不影响主流程。
async function syncGmvRollup(quarter, year) {
  try { await recomputeDeptGmvRollup(Kpi, { quarter, year: year || new Date().getFullYear() }); }
  catch (e) { console.error('GMV 汇总行重算失败:', e.message); }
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
      where,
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
      data.progress_label = getProgressLabel(data.completion_rate, tp);
      data.progress_status = getProgressColorKey(data.completion_rate, tp);
      return data;
    });

    success(res, result);
  } catch (err) {
    console.error('获取 KPI 失败:', err);
    error(res, '获取 KPI 失败', 1, 500);
  }
}

/**
 * 创建 KPI
 * POST /api/kpis
 */
async function createKpi(req, res) {
  try {
    const { dept_id, quarter, year, indicator_name, target, actual, unit } = req.body;

    if (!dept_id || !quarter || !indicator_name) {
      return error(res, '部门、季度和指标名不能为空');
    }

    // 部门权限校验
    if (req.deptFilter && req.deptFilter !== parseInt(dept_id)) {
      return error(res, '无权为其他部门创建数据', 403, 403);
    }

    // year 默认用「当前年」，不能硬编码 2026（否则 2027 起漏传 year 的创建会静默落入 2026）
    const effectiveYear = year || new Date().getFullYear();
    // GMV 汇总行由系统按构成派生，禁止手工新增（应编辑其构成指标：CPS GMV/学习会员GMV/私域GMV/B端兜底价GMV/其他新形态GMV）
    if (isDerivedGmvRow(dept_id, indicator_name)) {
      return error(res, '该部门的 GMV 为系统按构成自动汇总，无需手工创建；请编辑其构成指标行');
    }
    // 去重：同 部门+季度+年+指标 已存在则禁止重复创建（防止重复录入导致目标总计虚高、完成度错乱）
    const dup = await Kpi.findOne({ where: { dept_id, quarter, year: effectiveYear, indicator_name } });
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
    await syncGmvRollup(quarter, effectiveYear); // 新构成行 → 重算派生 GMV 汇总

    success(res, kpi, 'KPI 创建成功');
  } catch (err) {
    console.error('创建 KPI 失败:', err);
    error(res, '创建 KPI 失败', 1, 500);
  }
}

/**
 * 更新 KPI
 * PUT /api/kpis/:id
 */
async function updateKpi(req, res) {
  try {
    const { id } = req.params;
    const kpi = await Kpi.findByPk(id, { include: [Department] });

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

    // 校验新 dept_id 是否在权限范围内（防止跨部门转移）
    if (updateData.dept_id !== undefined && req.deptFilter && parseInt(updateData.dept_id) !== req.deptFilter) {
      return error(res, '无权将数据转移到其他部门', 403, 403);
    }

    // 禁止直接编辑派生 GMV 汇总行（会被下次重算覆盖，避免用户困惑）
    if (isDerivedGmvRow(kpi.dept_id, kpi.indicator_name) && (updateData.target !== undefined || updateData.actual !== undefined)) {
      return error(res, '该 GMV 为系统按构成自动汇总，无法直接编辑；请编辑其构成指标行（如 CPS GMV / 学习会员GMV / 私域GMV / B端兜底价GMV / 其他新形态GMV）');
    }
    const oldValues = kpi.toJSON();
    await kpi.update(updateData);
    await logAudit('kpis', kpi.id, 'update', getOperator(req), oldValues, kpi.toJSON());
    await syncGmvRollup(kpi.quarter, kpi.year); // 构成行变更 → 重算派生 GMV 汇总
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
    const kpi = await Kpi.findByPk(id);

    if (!kpi) {
      return error(res, 'KPI 不存在');
    }

    if (req.deptFilter && req.deptFilter !== kpi.dept_id) {
      return error(res, '无权删除其他部门数据', 403, 403);
    }

    const isBlocked = await checkArchived('kpis', kpi.quarter, kpi.year, error, res);
    if (isBlocked) return;

    const oldValues = kpi.toJSON();
    const { quarter: delQuarter, year: delYear } = kpi;
    await kpi.destroy();
    await logAudit('kpis', id, 'delete', getOperator(req), oldValues, null);
    await syncGmvRollup(delQuarter, delYear); // 删除构成行 → 重算派生 GMV 汇总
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
      where: { quarter: currentQuarter, year: currentYear, ...deptFilter },
      include: [{ model: Department, attributes: ['id', 'name'] }]
    });

    const result = kpis.map(kpi => {
      const data = kpi.toJSON();
      data.completion_rate = data.target > 0
        ? parseFloat(((data.actual / data.target) * 100).toFixed(2))
        : 0;
      const tp = getQuarterTimeProgress(currentQuarter, currentYear);
      data.time_progress = tp;
      data.progress_label = getProgressLabel(data.completion_rate, tp);
      data.progress_status = getProgressColorKey(data.completion_rate, tp);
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

module.exports = { getKpis, createKpi, updateKpi, deleteKpi, getDashboardKpis };
