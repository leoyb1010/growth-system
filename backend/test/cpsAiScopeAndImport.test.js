/**
 * CPS AI 三层收窄 + 渠道导入建字典权限（2026-09-02 第七轮审计 M-9 / M-10）
 * ------------------------------------------------------------------
 * M-9：CPS AI 三入口此前只套渠道层，产品白名单没用、forecast 未脱敏。
 * M-10：auto_create_dim 默认 true，渠道账号一次导入就能建字典行、还能用 Excel 列改单价。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const cpsAi = require('../src/ai/controllers/cpsAiController').__private;
const cpsImport = require('../src/services/cpsImportService').__private;

function channelReq(body, productIds = []) {
  return {
    body,
    access: { role: 'cps_channel_user', dataScopeType: 'cps_channel', cpsDataScopeType: 'cps_channel', cpsProductIds: productIds },
    dataScope: { type: 'cps_channel', value: 3, productIds, where: { channel_id: 3 } },
  };
}

// ==================== M-9 ====================

test('M-9 渠道层：客户端传入的 channel_ids 被强制覆盖为自己的渠道', () => {
  const { filters } = cpsAi.resolveCpsScope(channelReq({ channel_ids: '1,2,9' }));
  assert.equal(filters.channel_ids, '3');
});

test('M-9 产品白名单层：不传 product_ids 时自动收窄到白名单', () => {
  const { filters, scopeTag } = cpsAi.resolveCpsScope(channelReq({}, [20, 21]));
  assert.equal(filters.product_ids, '20,21');
  // 白名单必须进缓存 key，否则同渠道不同白名单的两个账号会互相命中缓存
  assert.match(scopeTag, /p:20\.21/);
});

test('M-9 产品白名单层：越界的 product_ids 直接拒绝，而不是静默裁剪', () => {
  assert.throws(
    () => cpsAi.resolveCpsScope(channelReq({ product_ids: '20,99' }, [20, 21])),
    (err) => err.scopeError === true && /未授权产品/.test(err.message)
  );
  // 白名单内的子集照常放行
  const { filters } = cpsAi.resolveCpsScope(channelReq({ product_ids: '21' }, [20, 21]));
  assert.equal(filters.product_ids, '21');
});

test('M-9 情景模拟的 target_product_ids 走同一道白名单', () => {
  const { allowedProductIds } = cpsAi.resolveCpsScope(channelReq({}, [20, 21]));
  assert.throws(
    () => cpsAi.assertScenarioProductsInScope({ target_product_ids: [21, 33] }, allowedProductIds),
    (err) => err.scopeError === true && /情景模拟/.test(err.message)
  );
  assert.doesNotThrow(() => cpsAi.assertScenarioProductsInScope({ target_product_ids: [21] }, allowedProductIds));
});

test('M-9 出口脱敏：只读观察者拿不到金额，非敏感可见者拿不到成本', () => {
  const viewerReq = {
    body: {},
    access: { role: 'cps_channel_viewer', username: 'guben_viewer', cpsDataScopeType: 'cps_channel', cpsCountOnly: true },
    dataScope: { type: 'cps_channel', value: 3, countOnly: true, productIds: [], where: { channel_id: 3 } },
  };
  const payload = {
    headline: '预测解读',
    forecast: { horizons: [{ label: '本季度', baseline: { p50: 1234567 }, actual_amount: 999, actual_count: 12 }], model: { spend_amount: 5 } },
  };
  const masked = cpsAi.maskCpsAiResponse(viewerReq, payload);
  assert.equal(masked.forecast.horizons[0].actual_amount, undefined, '只读观察者不该看到金额');
  assert.equal(masked.forecast.horizons[0].actual_count, 12, '订单数照常返回');

  const opsReq = {
    body: {},
    access: { role: 'cps_ops', username: 'someone', dataScopeType: 'all' },
    dataScope: { type: 'all', productIds: [] },
  };
  const opsMasked = cpsAi.maskCpsAiResponse(opsReq, { model: { spend_amount: 5, actual_amount: 100 } });
  assert.equal(opsMasked.model.spend_amount, null, '成本字段只对管理员/指定负责人可见');
  assert.equal(opsMasked.model.actual_amount, 100);
});

// ==================== M-10 ====================

test('M-10 渠道侧导入不得自动建字典（失败关闭），管理员侧不受影响', () => {
  // cpsController 对渠道范围账号强制 source='channel_excel_import'
  assert.equal(cpsImport.callerCanManageDim({ source: 'channel_excel_import' }), false);
  assert.equal(cpsImport.callerCanManageDim({ source: 'admin_excel_import' }), true);

  // 显式传入权限时以它为准（控制器补传后即走这一路）
  assert.equal(cpsImport.callerCanManageDim({ can_admin_dim: false, source: 'admin_excel_import' }), false);
  assert.equal(cpsImport.callerCanManageDim({ caller_permissions: ['cps.read', 'cps.channel_upload'] }), false);
  assert.equal(cpsImport.callerCanManageDim({ caller_permissions: ['cps.read', 'cps.admin'] }), true);
});
