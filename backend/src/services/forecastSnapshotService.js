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
// v7(2026-09-03, 二期 S-1/S-3)：本季收官公式重写。
//               旧式 closeQ = w·(a/q) + (1−w)·t 在 q≥0.1 时代数上恒等于 a + (1−q)·t，
//               实际流速被消掉；新式 closeQ = a + (1−qObs)·[λ·pace + (1−λ)·t]，
//               pace=a/qObs 真正参与，qObs 是「实际值最后一次变化」那天的进度（未录入的日子算未知不算零）。
//               同时零实际不再兜底成目标（insufficient_data）。同一份数据的 p50/gap/prob 全部变化 → 必须 bump。
// 【铁律】只要改动会让同一份数据算出不同的 p50/gap/prob，就必须在这里 bump 并补一行「什么时候因为什么」。
// 守卫：test/forecastGolden.test.js 用固定输入算输出哈希，公式变了没 bump 会直接失败。
// 2026-09-03 复审（v7 尚未发布，仍记 v7）：去掉观测点 14 天冻结上限（上限后逐日衰减比旧式更陡）；零实际按今日进度给剩余节奏。
// v8(2026-09-04)：收官公式加两道流速护栏（只改公式不改口径，仍在 gen2）。
//               5% 观测地板挡不住「季初集中录入后长期不更新」：Q3 实际 1806、as_of=7/3 → qObs 压到 5%，
//               pace=36120（16 倍目标），λ=0.167 仍把 closeQ 顶到 9279（目标 4.2 倍）。
//               现在 pace 夹到 ≤3×本季目标，且观测进度 <15% 时 λ=0 只按目标节奏。同一份数据 p50/gap/prob 变 → bump。
// v9(2026-09-20)：修正CPS周期匹配、历史年度终态、完整年度回测/校准资格。
// canonical聚合主体未改变；不回填或重写旧快照，同周期核心收官金样本不变。
// v10(2026-10-12)：先验 + 经验区间（dashboardForecastService 头注释「v10」）。
//               ①季初先验 = 上季实际×收缩环比（w=0，回放选出），零实际按先验持有、标「待录入」，不再逐日衰减；
//               ②下季度与「新季首日的本季度」同一公式（切换无断崖），<3 个环比对不复利；
//               ③全年 σ 只累加未来季度，累计型正向指标 YTD≥目标 →「已锁定」；
//               ④区间/概率改用离线回放残差（forecast_backtest_runs），季末补录窗内上季按流速补齐；
//               ⑤CPS GMV 卡不再被日流速模型覆盖（业务拍板：手工 KPI 为准）；⑥公司 GMV = 两部门预测之和。
//               聚合口径（公司 GMV = 拓展组 + 运营组）不变，仍在 gen2；但趋势告警只认**同一版本**的快照（见告警服务）。
// v11(2026-10-17 H5)：跨年先验。Q1 的「上季」= 上年 Q4，补录未完（1 月上旬、上年 Q4 最后录入早于 12/31、
//               季末 10 天内）时走与本年同一套季末补录外推，不再直接拿上年 Q4 原始实际当 Q1 先验锚点；
//               同时修正公司 GMV 合成时 basis.backfill 展开错对象（v10 恒为 quarter=undefined、projected=0、
//               补录季 σ 未计入）。只影响「Q1 开头 10 天」与「每季结束后 10 天的公司级 GMV 区间」，其余数字不变；聚合口径不变，仍在 gen2。
const MODEL_VERSION = 'v11';

/**
 * 「口径可比世代」：回测/对比只要求**聚合口径**一致，不要求公式版本相同。
 * 公式改了（v6→v7）预测值当然会变，但它与「最终实际」仍然可比 —— 那正是回测要衡量的东西；
 * 真正不可比的是**口径**变了（如公司级 GMV 的成员部门换了），此时 actual 本身换了定义。
 * 只按「最新版本」过滤会把 8/19–9/2 的 v5 样本在 9/2 bump 到 v6 的当天全部踢掉（M-3 实录）。
 *  gen1: v1–v4  学习会员等业务线并入公司级 GMV 的老口径
 *  gen2: v5–v8  部门白名单 [1,2]（拓展组 + 私域组）口径。v6 是对 v1.82.1 漏 bump 的补记，
 *               v5 的样本其实已经是这个口径；v7 / v8 只改公式不改口径。
 * 告警 7 日对比与周报环比（forecastAlertService / forecastDigestService）也按这张表判可比，
 * 不再要求版本严格相等——否则每次 bump 后趋势告警失明一周、下个周一周报整版「不可比」。
 */
const VERSION_GENERATIONS = [
  ['v1', 'v2', 'v3', 'v4'],
  ['v5', 'v6', 'v7', 'v8', 'v9', 'v10', 'v11'],
];
function comparableVersions(version) {
  const gen = VERSION_GENERATIONS.find((g) => g.includes(version));
  return gen ? [...gen] : (version ? [version] : []);
}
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
  try {
    return await ForecastSnapshot.create(row);
  } catch (e) {
    // 先查后插的窗口里另一路已写入同一唯一键（18:30 定时与录入后 90 秒重拍撞车）：
    // 退化成原地更新，别让一整轮快照因为撞键中断（2026-09-23 v1.101.0）。
    if (e && e.name === 'SequelizeUniqueConstraintError') {
      const again = await ForecastSnapshot.findOne({ where });
      if (again) { await again.update(row); return again; }
    }
    throw e;
  }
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
    // 数据修订护栏（S-4）：这两列让「预测变了」与「历史数据被改了」区分得开。
    // 8/26 运营组 Q1/Q2 GMV 由 12.19/9.59 改成 125/840（目标同改）→ 次日全年 P50 8525→10378(+21.7%)，
    // 周报按「较上周 +19.2%」当成业务改善印了出去。那不是预测下的判断，是录入口径的修订。
    actual_completed_sum: num(ind.basis?.completed_actual_sum),
    current_target: num(ind.basis?.current_target),
    horizons_json: JSON.stringify({ basis: ind.basis, horizons: ind.horizons }),
    model_version: MODEL_VERSION,
  };
}

/**
 * 执行一次快照（date 默认今天）。返回 {date, saved, errors}。
 * 各 scope 相互独立，单个失败不影响其余。
 *
 * 单次执行（2026-09-23 v1.101.0）：18:30 定时任务、录入后 90 秒防抖重拍、管理员手动重拍
 * 可能同时进来。同一天已有一轮在跑时，后来者直接等这一轮的结果，不再并行算一遍 ——
 * 并行两轮既浪费（每轮要把公司级 + 逐部门预测全算一遍），又会在唯一键上互相撞车。
 */
const snapshotInFlight = new Map();
function takeDailySnapshots(date) {
  const key = date || todayString();
  if (snapshotInFlight.has(key)) return snapshotInFlight.get(key);
  const run = takeDailySnapshotsOnce(date).finally(() => snapshotInFlight.delete(key));
  snapshotInFlight.set(key, run);
  return run;
}

async function takeDailySnapshotsOnce(date) {
  const today = todayString();
  const day = date || today;
  // This service reads current KPI values, not historical input revisions.
  // Never label today's model output as a historical (or future) observation.
  if (day !== today) {
    const error = new Error('仅支持生成今日预测快照；历史回放需要当时的输入版本，不能用当前数据回填');
    error.status = 400;
    throw error;
  }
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
  // horizon_as_of = 快照日：跨季/跨年时最新数据日可能还在上一期间，不能让 horizons 按数据日
  // 生成后把上一季/上一年的 p50 记到今天的 snapshot_date 名下（审计 R4 P1-7）。
  try {
    const cf = await cpsForecastService.getForecast({ horizon_as_of: day });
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

/**
 * 趋势对比的基准快照（2026-10 P1-8）：模型版本一变，新旧两份快照之差就是「模型差」不是业务变化
 * （9/4 v8 上线当天 7 条假「下修」告警）。规则：
 *   · 7 日前那份与今天同版本 → 照常用它；
 *   · 版本不同 → 改用「今天这个版本最早的一份快照」作基准（窗口缩短，从切换日起算）；
 *   · 今天就是新版本的第一份（切换当天）→ 没有可比基准，返回 versionChanged，调用方不报趋势。
 * @returns {Promise<{prev: object|null, rebased: boolean, versionChanged: boolean}>}
 */
async function findTrendBase({ scope_type, scope_id, indicator, compareDate, day, model_version }) {
  const prev = await findSnapshotAtOrBefore({ scope_type, scope_id, indicator, date: compareDate });
  if (!prev || !model_version || !prev.model_version || prev.model_version === model_version) {
    return { prev, rebased: false, versionChanged: false };
  }
  const first = await ForecastSnapshot.findOne({
    where: { scope_type, scope_id, indicator, model_version, snapshot_date: { [Op.gt]: compareDate, [Op.lt]: day } },
    order: [['snapshot_date', 'ASC']],
  });
  if (first) return { prev: first, rebased: true, versionChanged: false };
  return { prev, rebased: false, versionChanged: true };
}

async function hasSnapshotForDate(date) {
  const row = await ForecastSnapshot.findOne({ where: { snapshot_date: date }, attributes: ['id'], raw: true });
  return !!row;
}

/* ------------------------------------------------------------------
 * 录入后重拍当日快照（M-7）
 * ------------------------------------------------------------------
 * 原来快照只在每日 09:30 拍一次，而 audit_logs 显示录入集中在 09–11 点：
 * 快照正好落在录入高峰的中间，拍到的是「今天录了一半」的状态；
 * 周一 09:00 的周报又拿这种半截数据去比上周的半截数据。
 * 现在：KPI 写入后 debounce 重拍当日快照（saveRow 幂等，重复跑只是原地更新）。
 * 只重拍、不评估告警 —— 告警仍由 cron 一天一次统一评估，免得每次编辑都刷一批通知。
 * FORECAST_SNAPSHOT_ON_WRITE=false 可关闭；测试环境默认不启用（避免测试进程挂着定时器）。
 * ---------------------------------------------------------------- */
const REBUILD_DEBOUNCE_MS = Number(process.env.FORECAST_SNAPSHOT_DEBOUNCE_MS || 90 * 1000);
let rebuildTimer = null;

function snapshotOnWriteEnabled() {
  if (String(process.env.FORECAST_SNAPSHOT_ON_WRITE).toLowerCase() === 'false') return false;
  if (String(process.env.FORECAST_SNAPSHOT_ON_WRITE).toLowerCase() === 'true') return true;
  return process.env.NODE_ENV !== 'test';
}

function scheduleSnapshotRebuild(reason = 'kpi_write') {
  if (!snapshotOnWriteEnabled()) return false;
  if (rebuildTimer) clearTimeout(rebuildTimer);          // 连续录入合并成一次
  rebuildTimer = setTimeout(async () => {
    rebuildTimer = null;
    try {
      const r = await takeDailySnapshots(todayString());
      console.log(`[预测快照] 录入后重拍（${reason}）：${r.date} ${r.saved} 行`);
    } catch (e) {
      console.error('[预测快照] 录入后重拍失败(不影响录入):', e.message);
    }
  }, REBUILD_DEBOUNCE_MS);
  if (typeof rebuildTimer.unref === 'function') rebuildTimer.unref();  // 不拖住进程退出
  return true;
}

module.exports = {
  takeDailySnapshots,
  findSnapshotAtOrBefore,
  findTrendBase,
  hasSnapshotForDate,
  scheduleSnapshotRebuild,
  comparableVersions,
  MODEL_VERSION,
  CPS_INDICATOR,
  _internal: { indicatorToRow, saveRow, VERSION_GENERATIONS, snapshotOnWriteEnabled, snapshotInFlight },
};
