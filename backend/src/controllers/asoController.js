const { Op } = require('sequelize');
const { sequelize, AsoProduct, AsoKeyword, AsoDailyKeywordMetric, AsoSnapshot, AsoCampaign, AsoCampaignKeyword, AsoMetadataVersion, AsoProductBaselineMetric } = require('../models');
const { writeTx } = require('../utils/writeTx'); // 写事务统一 IMMEDIATE（M3）
const { success, error } = require('../utils/response');
const asoCalc = require('../services/asoCalcService');
const asoDashboardService = require('../services/asoDashboardService');
const asoImportService = require('../services/asoImportService');
const asoAnalysisService = require('../services/asoAnalysisService');
const { logAudit } = require('../services/auditLogService');
// 面向客户端的错误文案收敛：中文业务提示原样回传，英文技术串（列名、堆栈、路径）只进日志
const { clientErrorMessage } = require('../utils/clientError');

function parseIds(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map(Number).filter(Boolean);
  return String(value).split(',').map(Number).filter(Boolean);
}

/**
 * 正整数守卫（口径与 cpsResearchController.toPositiveInt 一致）：
 * NaN / 负数 / 0 / 小数一律回 null。2026-09-02 审计 M-6 的原型故障是
 * `Number('abc')` = NaN 直接进 where，SQLite 抛 `no such column: NaN`、用户看到 500。
 */
function toPositiveInt(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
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
  // Web「新增」显式请求只创建；省略此标记仍保留原有 upsert API 语义。
  const createOnly = payload.create_only === true;
  const duplicateMessage = '该日期、产品和关键词已有日报，本次没有覆盖数据；请取消新增并核对已有记录后编辑';
  if (!payload.stat_date) return error(res, '缺少 stat_date', 400, 400);
  if (!payload.product_id) return error(res, '缺少 product_id', 400, 400);
  if (!payload.keyword_id) return error(res, '缺少 keyword_id', 400, 400);
  // 移除 stat_date 不能晚于今天的限制（系统调整 3.0）
  // if (String(payload.stat_date) > todayString()) return error(res, 'stat_date 不能晚于今天', 400, 400);

  const product = await AsoProduct.findByPk(payload.product_id);
  if (!product) return error(res, '产品不存在', 404, 404);
  const keyword = await AsoKeyword.findOne({ where: { id: payload.keyword_id, product_id: product.id } });
  if (!keyword) return error(res, '关键词不存在或不属于所选产品，请重新选择关键词', 400, 400);

  const sanitized = asoCalc.sanitizeDailyMetricInput(payload);
  const derived = asoCalc.buildDerivedDailyFields(sanitized);

  const where = { stat_date: payload.stat_date, product_id: payload.product_id, keyword_id: payload.keyword_id };
  let t;
  try { t = await writeTx(); } catch (err) { console.error('开启事务失败:', err.message); return error(res, '数据库繁忙，请稍后重试', 503, 503); }
  let row;
  try {
    row = await AsoDailyKeywordMetric.findOne({ where, transaction: t });
    if (row) {
      if (createOnly) {
        await t.rollback();
        return error(res, duplicateMessage, 409, 409);
      }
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
    if (!t.finished) await t.rollback();
    // 查后写之间的并发插入由数据库复合唯一索引兜底，不能退回覆盖。
    if (createOnly && err.name === 'SequelizeUniqueConstraintError') return error(res, duplicateMessage, 409, 409);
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
  let t;
  try { t = await writeTx(); } catch (err) { console.error('开启事务失败:', err.message); return error(res, '数据库繁忙，请稍后重试', 503, 503); }
  try {
    const row = await AsoDailyKeywordMetric.findByPk(req.params.id, { transaction: t });
    if (!row) {
      await t.rollback();
      return error(res, '数据不存在', 404, 404);
    }

    const payload = req.body || {};
    // 必须比较用户打开表单时的版本，读取时的数据库版本挡不住旧表单覆盖。
    const baseVersion = Number(payload.version);
    if (!Number.isInteger(baseVersion) || baseVersion < 1) {
      await t.rollback();
      return error(res, '缺少有效 version，请重新打开编辑表单', 400, 400);
    }
    if (baseVersion !== row.version) {
      await t.rollback();
      return error(res, '这条 ASO 日报已被他人修改；本次输入尚未保存，请刷新后重新打开表单核对', 409, 409);
    }
    for (const key of ['stat_date', 'product_id', 'keyword_id']) {
      if (payload[key] !== undefined && String(payload[key]) !== String(row[key])) {
        await t.rollback();
        return error(res, '编辑不支持变更日期、产品或关键词，请核对原始记录', 400, 400);
      }
    }
    const sanitized = asoCalc.sanitizeDailyMetricInput(payload);
    const derived = asoCalc.buildDerivedDailyFields(sanitized);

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

function getOperator(req) {
  return { id: req.user?.id, name: req.user?.name || req.user?.username };
}

async function deleteDailyMetric(req, res) {
  try {
    // 主键守卫：`Number('abc')` = NaN 进 where 会被拼成 `id = NaN`（SQLite: no such column: NaN）→ 500
    const id = toPositiveInt(req.params.id);
    if (!id) return error(res, 'id 必须是正整数', 400, 400);
    const row = await AsoDailyKeywordMetric.findByPk(id);
    if (!row) return error(res, '数据不存在', 404, 404);
    const oldValues = row.toJSON();
    await row.destroy();   // 模型 paranoid:true → 软删（只写 deleted_at），数据可追可恢复
    await logAudit('aso_daily_keyword_metrics', id, 'delete', getOperator(req), oldValues, null);
    return success(res, true);
  } catch (err) { console.error('ASO deleteDailyMetric error:', err); return error(res, clientErrorMessage(err, '删除失败')); }
}

// 单次批量删除上限。上限存在的意义不是"性能"，是防止误操作：
// 前端全选 + 无过滤条件时一次能勾出几千行，一次事务删光后只能靠 deleted_at 逐条捞回来。
const MAX_BATCH_DELETE = 500;

/**
 * POST /aso/daily-metrics/batch-delete   body: { ids: number[] }
 *
 * 与单条删除同口径：paranoid 软删（写 deleted_at，不 force），每条写一行审计。
 * 整批放同一个事务：删一半失败时不能留下"删了 30 条、剩下 20 条还在"的中间态，
 * 用户看到的报错和实际数据必须一致。
 */
async function batchDeleteDailyMetrics(req, res) {
  const raw = req.body?.ids;
  if (!Array.isArray(raw) || raw.length === 0) return error(res, '请先选择要删除的日报明细', 400, 400);
  if (raw.length > MAX_BATCH_DELETE) {
    return error(res, `一次最多删除 ${MAX_BATCH_DELETE} 条，请分批操作`, 400, 400);
  }

  // 先守卫再去重：NaN / 负数 / 0 / 小数 / '3; DROP...' 一律剔除，绝不进 where
  const ids = [...new Set(raw.map(toPositiveInt).filter(id => id !== null))];
  if (!ids.length) return error(res, 'ids 必须是正整数数组', 400, 400);

  let t;
  try { t = await writeTx(); } catch (err) { console.error('开启事务失败:', err.message); return error(res, '数据库繁忙，请稍后重试', 503, 503); }
  try {
    // 先查再删：一是拿到删除前的整行内容写审计，二是能回真实删除条数（传进来的 id 可能已被别人删过）
    const rows = await AsoDailyKeywordMetric.findAll({ where: { id: { [Op.in]: ids } }, transaction: t });
    if (!rows.length) {
      await t.rollback();
      return error(res, '所选数据不存在或已被删除', 404, 404);
    }
    const foundIds = rows.map(row => row.id);
    const deleted = await AsoDailyKeywordMetric.destroy({ where: { id: { [Op.in]: foundIds } }, transaction: t });
    await t.commit();

    // 审计放在 commit 之后：logAudit 内部自吞异常（失败会累计告警），
    // 不能因为审计表写不进去就把已经确认删除的业务操作回滚掉
    const operator = getOperator(req);
    for (const row of rows) {
      await logAudit('aso_daily_keyword_metrics', row.id, 'delete', operator, row.toJSON(), null);
    }

    return success(res, { deleted }, `已删除 ${deleted} 条`);
  } catch (err) {
    if (!t.finished) await t.rollback();
    console.error('ASO batchDeleteDailyMetrics error:', err);
    return error(res, clientErrorMessage(err, '批量删除失败'));
  }
}

// ==================== 关键词优化分析 / 覆盖分析 ====================

/**
 * 分析类接口的统一出口：
 * service 抛的参数错带 status（400/404）且文案是中文，可以原样回给用户；
 * 其余（数据库、驱动、编码问题）只进日志，回固定中文文案 —— 不把 err.message 原文漏出去。
 */
function handleAnalysisError(res, err, fallback, tag) {
  if (err && err.status) return error(res, err.message, err.status, err.status);
  console.error(`${tag} error:`, err);
  return error(res, clientErrorMessage(err, fallback));
}

async function getKeywordAnalysis(req, res) {
  try {
    return success(res, await asoAnalysisService.getKeywordAnalysis(req.query));
  } catch (err) {
    return handleAnalysisError(res, err, '获取关键词优化分析失败', 'ASO getKeywordAnalysis');
  }
}

async function getKeywordRankHistory(req, res) {
  try {
    return success(res, await asoAnalysisService.getKeywordRankHistory(req.query));
  } catch (err) {
    return handleAnalysisError(res, err, '获取关键词排名历史失败', 'ASO getKeywordRankHistory');
  }
}

async function getCoverageAnalysis(req, res) {
  try {
    return success(res, await asoAnalysisService.getCoverageAnalysis(req.query));
  } catch (err) {
    return handleAnalysisError(res, err, '获取关键词覆盖分析失败', 'ASO getCoverageAnalysis');
  }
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
    return error(res, err && err.userFacing ? err.message : '导入预检失败');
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
    if (err.importErrors || err.userFacing) return error(res, err.message || '导入失败');
    return error(res, '导入失败');
  }
}

async function exportDailyMetrics(req, res) {
  try {
    const where = { deleted_at: null };
    if (req.query.start_date && req.query.end_date) {
      where.stat_date = { [Op.between]: [req.query.start_date, req.query.end_date] };
    }
    const prodIds = parseIds(req.query.product_ids || req.query.product_id);
    if (prodIds.length) where.product_id = { [Op.in]: prodIds };
    if (req.query.keyword_id) where.keyword_id = Number(req.query.keyword_id);
    if (req.query.source) where.source = String(req.query.source);
    const kwWhere = {};
    if (req.query.keyword_type) kwWhere.keyword_type = String(req.query.keyword_type);
    const rows = await AsoDailyKeywordMetric.findAll({
      where,
      include: [
        { model: AsoProduct, as: 'product', attributes: ['name'] },
        { model: AsoKeyword, as: 'keyword', attributes: ['keyword', 'keyword_type'], ...(Object.keys(kwWhere).length ? { where: kwWhere } : {}) },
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
        r.current_rank ?? '', r.rank_delta ?? '', r.today_volume, r.cost_amount, r.keyword_status || '',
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
    return error(res, err && err.userFacing ? err.message : '导入失败');
  }
}

module.exports = {
  getDashboard,
  getDailyMetrics, upsertDailyMetric, updateDailyMetric, deleteDailyMetric, batchDeleteDailyMetrics,
  getKeywordAnalysis, getKeywordRankHistory, getCoverageAnalysis,
  getMetricSnapshots, previewDailyMetricsImport, importDailyMetrics, exportDailyMetrics,
  getCampaigns, createCampaign, updateCampaign, deleteCampaign,
  getMetadataVersions, createMetadataVersion, updateMetadataVersion,
  getBaselineMetrics, upsertBaselineMetric, importBaselineMetrics,
  _internal: { toPositiveInt, MAX_BATCH_DELETE },
};
