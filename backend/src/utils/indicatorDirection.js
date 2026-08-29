/**
 * 指标方向唯一出处（2026-08-29 审计 DT-N4）。
 * lower_better = 越低越好（客诉率等）：这类指标的 completion_rate（actual/target）
 * 语义是反的——健康的 2%/5% 算出 40% 会被当「落后」推进严重预警，
 * 恶化的 15%/5% 算出 300% 反而显示「超前」。
 * 判定（预警/状态/着色）一律先过 effectiveRate 折算；展示的原始完成率不动。
 */
const INDICATOR_DIRECTIONS = { '客诉率': 'lower_better' };

function directionOf(name) {
  return INDICATOR_DIRECTIONS[String(name || '')] || 'higher_better';
}

/**
 * 方向感知的「有效完成率」：higher_better 原样返回；
 * lower_better 折算为 target/actual（>100 即达标，单调方向正确），
 * actual<=0（坏事件零发生）视为满分，统一封顶 200 防极端值撑爆判定。
 */
function effectiveRate(name, actual, target, rawRate) {
  if (directionOf(name) !== 'lower_better') return rawRate;
  const a = Number(actual);
  const t = Number(target);
  if (!(t > 0)) return rawRate;
  if (!(a > 0)) return 200;
  return Math.min(200, Math.round((t / a) * 100));
}

module.exports = { INDICATOR_DIRECTIONS, directionOf, effectiveRate };
