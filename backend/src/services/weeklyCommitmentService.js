/**
 * 周报「承诺→兑现」（2026-10 主动能力 P2-11）
 * ------------------------------------------------------------------
 * 上周周报里写下的「下周重点工作」就是承诺；本周这些项目有没有新进展就是兑现。
 * 规则对照（不靠模型判断）：本周进展清单里出现该项目 = 有兑现；进度/状态变化作为证据。
 * 同时取公司口径全年 GMV 预测（P50 / 缺口 / 达成概率）喂给结论提示词，只引用给定值。
 * 仅公司视角生成（部门视角由周报控制器剔除）。
 */
const { projectProgressText } = require('../utils/projectManagement');
const { WeeklyReport } = require('../models');

function parseContent(v) {
  if (!v) return null;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch (e) { return null; }
}

/** 纯函数：上周承诺 × 本周进展 → 对照表 */
function buildCommitmentReview(lastContent, projectProgress = []) {
  const promised = Array.isArray(lastContent?.next_week_key_work) ? lastContent.next_week_key_work : [];
  if (!promised.length) return null;
  const nowById = new Map((projectProgress || []).map((p) => [Number(p.id), p]));
  const items = promised.slice(0, 20).map((p) => {
    const cur = nowById.get(Number(p.id));
    const continuous = p.management_mode === 'continuous' || cur?.management_mode === 'continuous';
    return {
      management_mode: continuous ? 'continuous' : 'delivery',
      evidence_basis: '本周有进展记录不等于承诺已完成，需核对具体动作',
      progress_from_text: p.project_progress_text || (continuous && p.management_mode !== 'continuous' ? '历史口径，未记录周期目标' : projectProgressText(p)),
      progress_to_text: cur ? (cur.project_progress_text || projectProgressText(cur)) : null,
      project_id: Number(p.id) || null,
      name: p.name,
      dept_name: p.dept_name || '',
      promised: String(p.next_week_focus || '').slice(0, 160),
      delivered: !!cur,
      progress_from: continuous ? null : (p.progress_pct ?? null),
      progress_to: continuous ? null : (cur ? (cur.progress_pct ?? null) : null),
      status_to: cur ? (cur.status || null) : null,
    };
  });
  return { total: items.length, fulfilled: items.filter((i) => i.delivered).length, items };
}

function round(v) { return v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)); }

/** 公司口径全年 GMV 预测摘要（失败返回 null，不影响周报） */
async function forecastBrief() {
  try {
    const fc = await require('./dashboardForecastService').getForecast({});
    const gmv = (fc?.indicators || []).find((i) => i.name === 'GMV');
    const fy = gmv?.achievement?.full_year;
    if (!gmv || !fy) return null;
    return {
      p50: round(gmv.horizons?.find((h) => h.key === 'full_year')?.p50),
      target: round(fy.target),
      gap: round(fy.gap),
      prob_pct: round(fy.prob_pct),
    };
  } catch (e) {
    return null;
  }
}

/**
 * @param {{weekStartStr:string, lastWeekStart:string, projectProgress:Array}} p
 * @returns {Promise<{forecast, lastConclusion, commitmentReview}>}
 */
async function buildForWeek({ lastWeekStart, projectProgress }) {
  const last = await WeeklyReport.findOne({ where: { week_start: lastWeekStart }, attributes: ['id', 'content_json'] });
  const lastContent = parseContent(last?.content_json);
  return {
    forecast: await forecastBrief(),
    lastConclusion: lastContent?.week_conclusion || null,
    commitmentReview: buildCommitmentReview(lastContent, projectProgress),
  };
}

module.exports = { buildForWeek, buildCommitmentReview, forecastBrief };
