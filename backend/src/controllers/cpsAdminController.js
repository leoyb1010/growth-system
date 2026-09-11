const { Op } = require('sequelize');
const { CpsChannel, CpsProduct, CpsAlertRule } = require('../models');
const { success, error } = require('../utils/response');
const { uniqueCode, isUniqueConstraintError } = require('../utils/cpsCode');
const { scopeFilters } = require('../utils/cpsAccess');

/**
 * 预警规则是内部配置：规则里有 notify_emails（内部同事邮箱）与阈值口径（threshold_value /
 * min_base_value），渠道账号一律不给读写，与 cpsResearchController 的 denyChannel 同款。
 * 判定必须看范围类型本身而不是有没有 channel 值：cps_channel_viewer 不在
 * validateCpsUserPayload 的强制绑定校验范围内，用「有没有绑定渠道」判会失败敞开。
 */
function isChannelAccount(req) {
  const a = req.access || {};
  return a.cpsDataScopeType === 'cps_channel' || a.dataScopeType === 'cps_channel' || a.cpsCountOnly === true;
}

function denyChannel(req, res) {
  if (!isChannelAccount(req)) return false;
  error(res, '预警规则为内部配置，渠道账号无权访问', 403, 403);
  return true;
}

async function getChannels(req, res) {
  try {
    const where = {};
    const scoped = scopeFilters(req);
    if (scoped.channel_ids) where.id = { [Op.in]: scoped.channel_ids.split(',').map(Number) };
    const rows = await CpsChannel.findAll({ where, order: [['id', 'ASC']] });
    return success(res, rows);
  } catch (err) {
    console.error('CPS admin getChannels error:', err);
    // scopeError 是 cpsAccess 显式抛出的数据范围业务错误（中文用户文案），可回传；其余不回传内部细节
    return error(res, err.scopeError ? err.message : '获取渠道失败');
  }
}

async function createChannel(req, res) {
  try {
    const { code: inputCode, name, contact_name, contact_info, commission_rate } = req.body || {};
    if (!name || !String(name).trim()) return error(res, '渠道名称必填', 400, 400);

    const finalCode = await uniqueCode(inputCode || name, 'ch', async (c) => !!(await CpsChannel.findOne({ where: { code: c } })));
    const ch = await CpsChannel.create({
      code: finalCode,
      name: String(name).trim(),
      contact_name,
      contact_info,
      commission_rate: commission_rate !== undefined && commission_rate !== null && commission_rate !== ''
        ? Number(commission_rate) : null,
      status: 'active',
    });

    return success(res, ch, '创建成功');
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return error(res, '渠道编码已存在，请换一个编码或留空自动生成', 400, 400);
    }
    console.error('CPS admin createChannel error:', err);
    return error(res, '创建渠道失败');
  }
}

async function updateChannel(req, res) {
  try {
    const ch = await CpsChannel.findByPk(req.params.id);
    if (!ch) return error(res, '渠道不存在', 404, 404);
    const { name, contact_name, contact_info, commission_rate, status } = req.body || {};
    await ch.update({
      name: name || ch.name,
      contact_name: contact_name !== undefined ? contact_name : ch.contact_name,
      contact_info: contact_info !== undefined ? contact_info : ch.contact_info,
      commission_rate: commission_rate === undefined
        ? ch.commission_rate
        : (commission_rate === null || commission_rate === '' ? null : Number(commission_rate)),
      status: status || ch.status,
    });
    return success(res, ch);
  } catch (err) { console.error('CPS admin updateChannel error:', err); return error(res, '更新渠道失败'); }
}

async function getProducts(req, res) {
  try {
    const where = {};
    const scoped = scopeFilters(req);
    if (scoped.product_ids) where.id = { [Op.in]: scoped.product_ids.split(',').map(Number) };
    const rows = await CpsProduct.findAll({ where, order: [['id', 'ASC']] });
    // 只读观察者（cps_channel_viewer）在 metrics 上被抹掉的单价，不能从字典接口原样给出（2026-09-11 审计）
    const countOnly = !!(req.dataScope?.countOnly || req.access?.cpsCountOnly);
    if (countOnly) {
      return success(res, rows.map((p) => {
        const o = p.toJSON();
        delete o.unit_price;
        return o;
      }));
    }
    return success(res, rows);
  } catch (err) {
    console.error('CPS admin getProducts error:', err);
    return error(res, err.scopeError ? err.message : '获取产品失败');
  }
}

async function createProduct(req, res) {
  try {
    const { code: inputCode, name, product_type, unit_price } = req.body || {};
    if (!name || !String(name).trim()) return error(res, '产品名称必填', 400, 400);

    const finalCode = await uniqueCode(inputCode || name, 'pr', async (c) => !!(await CpsProduct.findOne({ where: { code: c } })));
    const p = await CpsProduct.create({
      code: finalCode,
      name: String(name).trim(),
      product_type,
      unit_price: unit_price !== undefined && unit_price !== null && unit_price !== '' ? Number(unit_price) : 0,
      status: 'active',
    });

    return success(res, p, '创建成功');
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return error(res, '产品编码已存在，请换一个编码或留空自动生成', 400, 400);
    }
    console.error('CPS admin createProduct error:', err);
    return error(res, '创建产品失败');
  }
}

async function updateProduct(req, res) {
  try {
    const p = await CpsProduct.findByPk(req.params.id);
    if (!p) return error(res, '产品不存在', 404, 404);
    const { name, product_type, unit_price, status } = req.body || {};
    await p.update({ name: name || p.name, product_type: product_type !== undefined ? product_type : p.product_type, unit_price: unit_price !== undefined ? Number(unit_price) : p.unit_price, status: status || p.status });
    return success(res, p);
  } catch (err) { console.error('CPS admin updateProduct error:', err); return error(res, '更新产品失败'); }
}

async function getAlertRules(req, res) {
  try {
    if (denyChannel(req, res)) return;
    const rows = await CpsAlertRule.findAll({ order: [['id', 'ASC']] });
    return success(res, rows);
  } catch (err) { console.error('CPS admin getAlertRules error:', err); return error(res, '获取预警规则失败'); }
}

async function upsertAlertRule(req, res) {
  try {
    if (denyChannel(req, res)) return;
    const { id, code, name, level, metric, operator, threshold_value, min_base_value, scope_type, enabled, notify_enabled, notify_emails } = req.body || {};
    if (!code || !name || !metric) return error(res, 'code/name/metric必填', 400, 400);
    let rule;
    if (id) {
      rule = await CpsAlertRule.findByPk(id);
      if (!rule) return error(res, '规则不存在', 404, 404);
      await rule.update({ code, name, level, metric, operator, threshold_value: Number(threshold_value) || 0, min_base_value: min_base_value !== undefined ? Number(min_base_value) : rule.min_base_value, scope_type, enabled: enabled !== undefined ? enabled : rule.enabled, notify_enabled: notify_enabled !== undefined ? notify_enabled : rule.notify_enabled, notify_emails });
    } else {
      rule = await CpsAlertRule.create({ code, name, level: level || 'warning', metric, operator: operator || '>=', threshold_value: Number(threshold_value) || 0, min_base_value: min_base_value ? Number(min_base_value) : null, scope_type: scope_type || 'global', enabled: enabled !== undefined ? enabled : true, notify_enabled: !!notify_enabled, notify_emails: notify_emails || null });
    }
    return success(res, rule, id ? '更新成功' : '创建成功');
  } catch (err) { console.error('CPS admin upsertAlertRule error:', err); return error(res, '保存预警规则失败'); }
}

async function deleteAlertRule(req, res) {
  try {
    if (denyChannel(req, res)) return;
    const rule = await CpsAlertRule.findByPk(req.params.id);
    if (!rule) return error(res, '规则不存在', 404, 404);
    await rule.destroy();
    return success(res, true, '已删除');
  } catch (err) { console.error('CPS admin deleteAlertRule error:', err); return error(res, '删除规则失败'); }
}

module.exports = { getChannels, createChannel, updateChannel, getProducts, createProduct, updateProduct, getAlertRules, upsertAlertRule, deleteAlertRule };
