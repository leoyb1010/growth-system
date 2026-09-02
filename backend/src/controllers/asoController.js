const { Op } = require('sequelize');
const { sequelize, AsoProduct, AsoKeyword, AsoDailyKeywordMetric, AsoSnapshot, AsoCampaign, AsoCampaignKeyword, AsoMetadataVersion, AsoProductBaselineMetric } = require('../models');
const { success, error } = require('../utils/response');
const asoCalc = require('../services/asoCalcService');
const asoDashboardService = require('../services/asoDashboardService');
const asoImportService = require('../services/asoImportService');

function parseIds(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map(Number).filter(Boolean);
  return String(value).split(',').map(Number).filter(Boolean);
}

function todayString() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
}

/**
 * 字段白名单（2026-09-02 审计，低危）。
 * 计划 / 元数据版本 / 基础指标三处原本是 `{ ...req.body }` 整体透传给 create/update/upsert：
 * 客户端可以顺手带上 id、created_by、created_at、updated_at —— 改写作者、伪造建档时间，
 * upsert 甚至能靠自带 id 覆盖任意一行。口径与 kpiController / monthlyTaskController 的
 * allowedFields 写法一致：只认列出来的业务列，归属列一律由服务端按登录态填。
 */
function pickFields(source, allowedFields) {
  const out = {};
  if (!source || typeof source !== 'object') return out;
  allowedFields.forEach((f) => { if (source[f] !== undefined) out[f] = source[f]; });
  return out;
}

// 投放计划：product_id/campaign_month/name 是唯一索引三元组，允许改；created_by/updated_by 由服务端填
const CAMPAIGN_FIELDS = [
  'product_id', 'campaign_month', 'name', 'total_plan_volume', 'total_plan_cost',
  'objective', 'strategy', 'status', 'owner_name',
];
// 元数据版本
const METADATA_VERSION_FIELDS = [
  'product_id', 'version_date', 'locale', 'before_keywords', 'after_keywords',
  'change_type', 'expected_effect', 'actual_effect', 'status',
];
// 产品基础指标（upsert 的唯一键是 stat_date + product_id，两者都在白名单里；source 单独兜底）
const BASELINE_METRIC_FIELDS = [
  'stat_date', 'product_id', 'keyword_coverage', 'effective_keyword_coverage',
  'effective_t3_keywords', 'effective_t10_keywords', 'overall_rank', 'category_rank',
  'rating', 'rating_count', 'source', 'remark',
];

// ==================== Dashboard ====================
async function getDashboard(req, res) {
  try {
    const data = await asoDashboardService.getDashboard(req.query);
    return success(res, data);
  } catch (err) {
    console.error('ASO dashboard error:', err);
    return error(res, '获取ASO看板失败');
  }
}

// ==================== Daily Metrics ====================
async function getDailyMetrics(req, res) {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 20, 1), 200);
    const where = { deleted_at: null };

    if (req.query.start_date && req.query.end_date) {
      where.stat_date = { [Op.between]: [req.query.start_date, req.query.end_date] };
    } else if (req.query.stat_date) {
      where.stat_date = req.query.stat_date;
    }
    const prodIds = parseIds(req.query.product_ids);
    const keywordIds = parseIds(req.query.keyword_ids);
    if (prodIds.length) where.product_id = { [Op.in]: prodIds };
    if (keywordIds.length) where.keyword_id = { [Op.in]: keywordIds };
    if (req.query.source) where.source = req.query.source;

    const result = await AsoDailyKeywordMetric.findAndCountAll({
      where,
      include: [
        { model: AsoProduct, as: 'product', attributes: ['id', 'name', 'code'] },
        { model: AsoKeyword, as: 'keyword', attributes: ['id', 'keyword', 'keyword_type', 'keyword_group'] },
      ],
      order: [['stat_date', 'DESC'], ['product_id', 'ASC'], ['keyword_id', 'ASC']],
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    const rows = result.rows.map(row => asoCalc.attachDerivedFields(row.toJSON()));
    return success(res, { rows, total: result.count, page, pageSize });
  } catch (err) {
    console.error('ASO getDailyMetrics error:', err);
    return error(res, '获取ASO日报明细失败');
  }
}

async function upsertDailyMetric(req, res) {
  const payload = req.body || {};
  if (!payload.stat_date) return error(res, '缺少 stat_date', 400, 400);
  if (!payload.product_id) return error(res, '缺少 product_id', 400, 400);
  if (!payload.keyword_id) return error(res, '缺少 keyword_id', 400, 400);
  // 移除 stat_date 不能晚于今天的限制（系统调整 3.0）
  // if (String(payload.stat_date) > todayString()) return error(res, 'stat_date 不能晚于今天', 400, 400);

  const product = await AsoProduct.findByPk(payload.product_id);
  if (!product) return error(res, '产品不存在', 404, 404);

  const sanitized = asoCalc.sanitizeDailyMetricInput(payload);
  const derived = asoCalc.buildDerivedDailyFields(sanitized);

  const where = { stat_date: payload.stat_date, product_id: payload.product_id, keyword_id: payload.keyword_id };
  const t = await sequelize.transaction();
  let row;
  try {
    row = await AsoDailyKeywordMetric.findOne({ where, transaction: t });
    if (row) {
      await AsoSnapshot.create({
        record_type: 'aso_daily_keyword_metric',
        record_id: row.id,
        version: row.version,
        payload_json: JSON.stringify(row.toJSON()),
        changed_by: req.user?.id,
        changed_by_name: req.user?.name || req.user?.username,
        change_reason: payload.change_reason || 'manual_update',
      }, { transaction: t });
      await row.update({
        ...sanitized, ...derived,
        source: payload.source || 'manual',
        status: payload.status || 'confirmed',
        uploader_id: req.user?.id,
        uploader_name: req.user?.name || req.user?.username,
        version: row.version + 1,
        remark: payload.remark,
      }, { transaction: t });
    } else {
      row = await AsoDailyKeywordMetric.create({
        ...where, ...sanitized, ...derived,
        source: payload.source || 'manual',
        status: payload.status || 'confirmed',
        uploader_id: req.user?.id,
        uploader_name: req.user?.name || req.user?.username,
        version: 1,
        remark: payload.remark,
      }, { transaction: t });
    }
    await t.commit();
    return success(res, asoCalc.attachDerivedFields(row.toJSON()));
  } catch (err) {
    await t.rollback();
    console.error('ASO upsertDailyMetric error:', err);
    return error(res, '保存ASO日报数据失败');
  }
}

/**
 * PUT /aso/daily-metrics/:id
 *
 * 2026-09-02 审计 M-7（与 cpsController.updateMetric 同一个毛病，同一种修法）：
 * 快照 create 与 row.update 原先各走各的连接、UPDATE 的 where 只有主键、version 只在 JS 里 +1。
 * 两人并发编辑同一行 → 后写方整行覆盖先写方（双方都提示成功），并在 aso_snapshots 里
 * 留下两条同 version 的孤儿快照。现在整段进事务 + version 乐观锁，冲突回 409。
 */
async function updateDailyMetric(req, res) {
  const t = await sequelize.transaction();
  try {
    const row = await AsoDailyKeywordMetric.findByPk(req.params.id, { transaction: t });
    if (!row) {
      await t.rollback();
      return error(res, '数据不存在', 404, 404);
    }

    const payload = req.body || {};
    const sanitized = asoCalc.sanitizeDailyMetricInput(payload);
    const derived = asoCalc.buildDerivedDailyFields(sanitized);
    const baseVersion = row.version;

    await AsoSnapshot.create({
      record_type: 'aso_daily_keyword_metric',
      record_id: row.id,
      version: baseVersion,
      payload_json: JSON.stringify(row.toJSON()),
      changed_by: req.user?.id,
      changed_by_name: req.user?.name || req.user?.username,
      change_reason: payload.change_reason || 'manual_update',
    }, { transaction: t });

    const [affected] = await AsoDailyKeywordMetric.update(
      {
        ...sanitized, ...derived,
        version: baseVersion + 1,
        remark: payload.remark,
        uploader_id: req.user?.id,
        uploader_name: req.user?.name || req.user?.username,
      },
      { where: { id: row.id, version: baseVersion }, transaction: t, individualHooks: false },
    );
    if (affected === 0) {
      await t.rollback();   // 回滚同时撤掉上面那条快照，不留孤儿
      return error(res, '这条 ASO 日报已被他人修改，请刷新页面后重试', 409, 409);
    }

    await row.reload({ transaction: t });
    await t.commit();
    return success(res, asoCalc.attachDerivedFields(row.toJSON()));
  } catch (err) {
    if (!t.finished) await t.rollback();
    console.error('ASO updateDailyMetric error:', err);
    return error(res, '更新ASO日报数据失败');
  }
}

async function deleteDailyMetric(req, res) {
  try {
    const row = await AsoDailyKeywordMetric.findByPk(req.params.id);
    if (!row) return error(res, '数据不存在', 404, 404);
    await row.destroy();
    return success(res, true);
  } catch (err) { console.error('ASO deleteDailyMetric error:', err); return error(res, '删除失败'); }
}

async function getMetricSnapshots(req, res) {
  try {
    const rows = await AsoSnapshot.findAll({
      where: { record_type: 'aso_daily_keyword_metric', record_id: req.params.id },
      order: [['created_at', 'DESC']],
    });
    return success(res, rows);
  } catch (err) { console.error('ASO getMetricSnapshots error:', err); return error(res, '获取快照失败'); }
}

// ==================== Import / Export ====================
async function previewDailyMetricsImport(req, res) {
  try {
    if (!req.file) return error(res, '请上传Excel文件', 400, 400);
    try {
      const result = await asoImportService.previewDailyMetrics(req.file.path, {
        stat_date: req.body.stat_date,
        default_product_id: req.body.default_product_id || null,
      });
      return success(res, result, '预检完成，尚未写入数据');
    } finally {
      const fs = require('fs');
      fs.unlink(req.file.path, () => {});
    }
  } catch (err) {
    console.error('ASO import preview error:', err);
    return error(res, '导入预检失败');
  }
}

async function importDailyMetrics(req, res) {
  try {
    if (!req.file) return error(res, '请上传Excel文件', 400, 400);
    try {
      const result = await asoImportService.importDailyMetrics(req.file.path, {
        stat_date: req.body.stat_date,
        uploader_id: req.user?.id,
        uploader_name: req.user?.name || req.user?.username,
        file_name: req.file.originalname,
        default_product_id: req.body.default_product_id || null,
      });
      return success(res, result);
    } finally {
      const fs = require('fs');
      fs.unlink(req.file.path, () => {});
    }
  } catch (err) {
    console.error('ASO import error:', err);
    // importErrors 是 asoImportService 显式抛出的业务校验错误（预检后数据变化等），文案面向用户可回传；
    // 其余（ExcelJS 解析/fs/数据库）不回传内部细节。
    if (err.importErrors) return error(res, err.message || '导入失败');
    return error(res, '导入失败');
  }
}

async function exportDailyMetrics(req, res) {
  try {
    const where = { deleted_at: null };
    if (req.query.start_date && req.query.end_date) {
      where.stat_date = { [Op.between]: [req.query.start_date, req.query.end_date] };
    }
    const rows = await AsoDailyKeywordMetric.findAll({
      where,
      include: [
        { model: AsoProduct, as: 'product', attributes: ['name'] },
        { model: AsoKeyword, as: 'keyword', attributes: ['keyword', 'keyword_type'] },
      ],
      order: [['stat_date', 'DESC']],
      raw: false,
    });

    // Simple CSV export
    // 安全：CSV注入防护 — 对以 =, +, -, @ 开头的单元格添加单引号前缀
    function sanitizeCsvCell(value) {
      const str = String(value ?? '');
      if (/^[=+\-@]/.test(str)) return `'${str}`;
      return str;
    }
    const headers = ['日期', '产品', '关键词', '类型', '搜索指数', '流行度', '初始排名', '昨日排名', '当前排名', '排名变化', '今日量级', '消耗金额', '状态'];
    const lines = [headers.join(',')];
    for (const row of rows) {
      const r = row.toJSON();
      lines.push([
        r.stat_date, r.product?.name || '', r.keyword?.keyword || '', r.keyword?.keyword_type || '',
        r.search_index || '', r.popularity || '', r.initial_rank || '', r.yesterday_rank || '',
        r.current_rank || '', r.rank_delta || '', r.today_volume, r.cost_amount, r.keyword_status || '',
      ].map(v => `"${sanitizeCsvCell(v).replace(/"/g, '""')}"`).join(','));
    }
    const csv = '﻿' + lines.join('\n');
    res.setHeader('Content-Disposition', `attachment; filename="aso_metrics_${Date.now()}.csv"`);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    return res.send(csv);
  } catch (err) { console.error('ASO exportDailyMetrics error:', err); return error(res, '导出失败'); }
}

// ==================== Campaigns ====================
async function getCampaigns(req, res) {
  try {
    const where = {};
    const prodIds = parseIds(req.query.product_ids);
    if (prodIds.length) where.product_id = { [Op.in]: prodIds };
    if (req.query.campaign_month) where.campaign_month = req.query.campaign_month;

    const rows = await AsoCampaign.findAll({
      where,
      include: [{ model: AsoProduct, as: 'product', attributes: ['id', 'name', 'code'] }],
      order: [['campaign_month', 'DESC']],
    });
    return success(res, rows);
  } catch (err) { console.error('ASO getCampaigns error:', err); return error(res, '获取计划失败'); }
}

async function createCampaign(req, res) {
  try {
    const payload = req.body || {};
    if (!payload.product_id) return error(res, '缺少 product_id', 400, 400);
    if (!payload.campaign_month) return error(res, '缺少 campaign_month', 400, 400);
    if (!payload.name) return error(res, '缺少计划名称', 400, 400);

    const row = await AsoCampaign.create({
      // 白名单：整体透传时客户端可自带 id/created_by/created_at 篡改归属与建档时间
      ...pickFields(payload, CAMPAIGN_FIELDS),
      created_by: req.user?.id,
      updated_by: req.user?.id,
    });
    return success(res, row, '创建成功');
  } catch (err) { console.error('ASO createCampaign error:', err); return error(res, '创建计划失败'); }
}

async function updateCampaign(req, res) {
  try {
    const row = await AsoCampaign.findByPk(req.params.id);
    if (!row) return error(res, '计划不存在', 404, 404);
    await row.update({ ...pickFields(req.body, CAMPAIGN_FIELDS), updated_by: req.user?.id });
    return success(res, row);
  } catch (err) { console.error('ASO updateCampaign error:', err); return error(res, '更新计划失败'); }
}

async function deleteCampaign(req, res) {
  try {
    const row = await AsoCampaign.findByPk(req.params.id);
    if (!row) return error(res, '计划不存在', 404, 404);
    await row.destroy();
    return success(res, true);
  } catch (err) { console.error('ASO deleteCampaign error:', err); return error(res, '删除计划失败'); }
}

// ==================== Metadata Versions ====================
async function getMetadataVersions(req, res) {
  try {
    const where = {};
    const prodIds = parseIds(req.query.product_ids);
    if (prodIds.length) where.product_id = { [Op.in]: prodIds };

    const rows = await AsoMetadataVersion.findAll({
      where,
      include: [{ model: AsoProduct, as: 'product', attributes: ['id', 'name', 'code'] }],
      order: [['version_date', 'DESC']],
    });
    return success(res, rows);
  } catch (err) { console.error('ASO getMetadataVersions error:', err); return error(res, '获取元数据版本失败'); }
}

async function createMetadataVersion(req, res) {
  try {
    const payload = req.body || {};
    if (!payload.product_id) return error(res, '缺少 product_id', 400, 400);
    if (!payload.version_date) return error(res, '缺少 version_date', 400, 400);
    if (!payload.locale) return error(res, '缺少 locale', 400, 400);

    const row = await AsoMetadataVersion.create({
      ...pickFields(payload, METADATA_VERSION_FIELDS),   // 同上：禁止客户端自带 id/归属列
      created_by: req.user?.id,
      updated_by: req.user?.id,
    });
    return success(res, row, '创建成功');
  } catch (err) { console.error('ASO createMetadataVersion error:', err); return error(res, '创建元数据版本失败'); }
}

async function updateMetadataVersion(req, res) {
  try {
    const row = await AsoMetadataVersion.findByPk(req.params.id);
    if (!row) return error(res, '元数据版本不存在', 404, 404);
    await row.update({ ...pickFields(req.body, METADATA_VERSION_FIELDS), updated_by: req.user?.id });
    return success(res, row);
  } catch (err) { console.error('ASO updateMetadataVersion error:', err); return error(res, '更新元数据版本失败'); }
}

// ==================== Baseline Metrics ====================
async function getBaselineMetrics(req, res) {
  try {
    const where = {};
    const prodIds = parseIds(req.query.product_ids);
    if (prodIds.length) where.product_id = { [Op.in]: prodIds };
    if (req.query.start_date && req.query.end_date) {
      where.stat_date = { [Op.between]: [req.query.start_date, req.query.end_date] };
    }

    const rows = await AsoProductBaselineMetric.findAll({
      where,
      include: [{ model: AsoProduct, as: 'product', attributes: ['id', 'name', 'code'] }],
      order: [['stat_date', 'DESC']],
    });
    return success(res, rows);
  } catch (err) { console.error('ASO getBaselineMetrics error:', err); return error(res, '获取基础指标失败'); }
}

async function upsertBaselineMetric(req, res) {
  const payload = req.body || {};
  if (!payload.stat_date) return error(res, '缺少 stat_date', 400, 400);
  if (!payload.product_id) return error(res, '缺少 product_id', 400, 400);

  try {
    // 白名单尤其重要：upsert 认主键，客户端自带一个 id 就能覆盖任意一行基础指标
    const [row] = await AsoProductBaselineMetric.upsert({
      ...pickFields(payload, BASELINE_METRIC_FIELDS),
      source: payload.source || 'manual',
    });
    return success(res, row);
  } catch (err) { console.error('ASO upsertBaselineMetric error:', err); return error(res, '保存基础指标失败'); }
}

async function importBaselineMetrics(req, res) {
  try {
    if (!req.file) return error(res, '请上传Excel文件', 400, 400);
    try {
      const result = await asoImportService.importBaselineMetrics(req.file.path, {
        default_product_id: req.body.default_product_id || null,
      });
      return success(res, result);
    } finally {
      const fs = require('fs');
      fs.unlink(req.file.path, () => {});
    }
  } catch (err) {
    console.error('ASO importBaselineMetrics error:', err);
    return error(res, '导入失败');
  }
}

module.exports = {
  getDashboard,
  getDailyMetrics, upsertDailyMetric, updateDailyMetric, deleteDailyMetric,
  getMetricSnapshots, previewDailyMetricsImport, importDailyMetrics, exportDailyMetrics,
  getCampaigns, createCampaign, updateCampaign, deleteCampaign,
  getMetadataVersions, createMetadataVersion, updateMetadataVersion,
  getBaselineMetrics, upsertBaselineMetric, importBaselineMetrics,
};
