/**
 * 预测快照：每日把"驾驶舱经营预测(公司级+逐部门) + CPS 预测"的关键结论落库留痕。
 * 用途：①7 日对比触发主动告警 ②前端"较上周"趋势 ③（二期）预测准确率回测。
 * 幂等：唯一键 (snapshot_date, scope_type, scope_id, indicator)，重跑原地更新。
 */
const { Op } = require('sequelize');
const { ForecastSnapshot, Department } = require('../models');
const dashboardForecastService = require('./dashboardForecastService');
const cpsForecastService = require('./cpsForecastService');
const { todayString } = require('../utils/businessDate');

// v3(1.39.0):GMV 总计口径改为 拓展组+运营组(学习会员移出公司级'GMV'聚合)。
// v2(1.37.0):季节因子/CPS 日模型覆盖/方向感知概率。
// 版本号变更让告警的 7 日对比自动跳过跨版本快照,防止把口径切换误报成"预测下修"。
// v5(2026-08-18)：目标未覆盖全年的指标不再给全年达成概率/缺口（此前 CPS GMV 拿 1 季目标比 4 季预测得出 +7489/100%）；
//               CPS 下季度投影改用日模型，与全年口径一致
// v6(2026-09-02, 第七轮审计 M-1 补记)：v1.82.1(2610946, 2026-08-23)把 utils/gmvComposition.js 的
//               部门 GMV 总计成员由「排除列表」改成显式白名单 [1,2]（拓展组 + 私域组），
//               dashboardForecastService 的 aggregateRows(companyView) 直接消费它，
//               公司级 GMV 的 p50 / gap / 达成概率随之改口径 —— 那次改动漏了 bump，
//               导致 forecastAlertService / forecastDigestService 的 model_version 护栏失明，
//               跨口径的 7 日对比会印出纯属口径切换的假「预测下修 / 缺口扩大」。
//               补 bump 到 v6：v5 及更早的历史快照与 v6 不再互相比较（护栏本来的语义）。
// 【铁律】只要改动会让同一份数据算出不同的 p50/gap/prob，就必须在这里 bump 并补一行「什么时候因为什么」。
const MODEL_VERSION = 'v6';
// CPS 快照的指标名（快照/告警/前端共用，勿随意改，改了历史对比会断档）
const CPS_INDICATOR = 'CPS实收';

function num(v) { return v == null ? null : Number(v); }

// 幂等落一行（方言安全：不依赖各库 upsert 行为差异）
async function saveRow(row) {
  const where = {
    snapshot_date: row.snapshot_date,
    scope_type: row.scope_type,
    scope_id: row.scope_id,
    indicator: row.indicator,
  };
  const existing = await ForecastSnapshot.findOne({ where });
  if (existing) { await existing.update(row); return existing; }
  return ForecastSnapshot.create(row);
}

// 把 dashboardForecastService 的单个 indicator 投影转成快照行
function indicatorToRow(ind, { date, scopeType, scopeId, year }) {
  const hQ = (ind.horizons || []).find((h) => h.key === 'current_quarter') || {};
  const hY = (ind.horizons || []).find((h) => h.key === 'full_year') || {};
  return {
    snapshot_date: date,
    scope_type: scopeType,
    scope_id: scopeId,
    indicator: ind.name,
    unit: ind.unit || null,
    year,
    p50_quarter: num(hQ.p50),
    p50_year: num(hY.p50),
    prob_quarter: num(ind.achievement?.current_quarter?.prob_pct),
    prob_year: num(ind.achievement?.full_year?.prob_pct),
    gap_year: num(ind.achievement?.full_year?.gap),
    confidence: hY.confidence || null,
    horizons_json: JSON.stringify({ basis: ind.basis, horizons: ind.horizons }),
    model_version: MODEL_VERSION,
  };
}

/**
 * 执行一次快照（date 默认今天）。返回 {date, saved, errors}。
 * 各 scope 相互独立，单个失败不影响其余。
 */
async function takeDailySnapshots(date) {
  const day = date || todayString();
  const year = Number(day.slice(0, 4));
  const result = { date: day, saved: 0, errors: [] };

  // 1) 公司级
  try {
    const fc = await dashboardForecastService.getForecast({ year });
    for (const ind of fc.indicators || []) {
      await saveRow(indicatorToRow(ind, { date: day, scopeType: 'company', scopeId: 0, year }));
      result.saved++;
    }
  } catch (e) {
    result.errors.push(`company: ${e.message}`);
  }

  // 2) 逐部门（部门用户的"较上周"与部门级告警来源）
  let depts = [];
  try { depts = await Department.findAll({ attributes: ['id', 'name'], raw: true }); } catch (e) { /* 忽略 */ }
  for (const d of depts) {
    try {
      const fc = await dashboardForecastService.getForecast({ year, deptFilter: d.id });
      for (const ind of fc.indicators || []) {
        await saveRow(indicatorToRow(ind, { date: day, scopeType: 'dept', scopeId: d.id, year }));
        result.saved++;
      }
    } catch (e) {
      result.errors.push(`dept ${d.id}: ${e.message}`);
    }
  }

  // 3) CPS 全量口径（日流速模型；model 存进 horizons_json 供续费流速对比告警）
  try {
    const cf = await cpsForecastService.getForecast({});
    if (!cf.insufficient_data) {
      const hQ = (cf.horizons || []).find((h) => h.key === 'current_quarter') || {};
      const hY = (cf.horizons || []).find((h) => h.key === 'full_year') || {};
      await saveRow({
        snapshot_date: day,
        scope_type: 'cps',
        scope_id: 0,
        indicator: CPS_INDICATOR,
        unit: '元',
        year,
        p50_quarter: num(hQ.baseline?.p50),
        p50_year: num(hY.baseline?.p50),
        prob_quarter: null,
        prob_year: null,
        gap_year: null,
        confidence: hY.confidence || null,
        horizons_json: JSON.stringify({ as_of: cf.as_of, data_days: cf.data_days, model: cf.model, horizons: cf.horizons }),
        model_version: MODEL_VERSION,
      });
      result.saved++;
    }
  } catch (e) {
    result.errors.push(`cps: ${e.message}`);
  }

  console.log(`[预测快照] ${day} 落库 ${result.saved} 行${result.errors.length ? '，错误: ' + result.errors.join('; ') : ''}`);
  return result;
}

/**
 * 取某 scope+indicator 在 refDate 当日（或之前最近一次）的快照，用于"7 日前对比"。
 */
async function findSnapshotAtOrBefore({ scope_type, scope_id, indicator, date }) {
  return ForecastSnapshot.findOne({
    where: { scope_type, scope_id, indicator, snapshot_date: { [Op.lte]: date } },
    order: [['snapshot_date', 'DESC']],
  });
}

async function hasSnapshotForDate(date) {
  const row = await ForecastSnapshot.findOne({ where: { snapshot_date: date }, attributes: ['id'], raw: true });
  return !!row;
}

module.exports = {
  takeDailySnapshots,
  findSnapshotAtOrBefore,
  hasSnapshotForDate,
  CPS_INDICATOR,
  _internal: { indicatorToRow, saveRow },
};
