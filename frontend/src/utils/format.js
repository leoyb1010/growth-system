/**
 * 数字格式化的唯一出处（2026-09-23 v1.101.0）
 * ------------------------------------------------------------------
 * 此前金额 / 计数 / 百分比在各页各写一份，外发周报里出过这些错：
 *   · 「¥12.3 万元」—— fmtMoney 自带「万元」，调用处又在前面拼 ¥；
 *   · 缺失值被 `x || 0` 写成 0、比率写成「0.00%」—— 与「未知 ≠ 0」的口径冲突（9/20 审计）；
 *   · 签约笔数走了金额格式化，38,260 单写成「3.8 万元单」。
 * 规则：
 *   1. 缺失（null / undefined / '' / 非有限数）一律显示「—」；0 是合法值，照常显示；
 *   2. 金额只写「万元」或「元」，不加 ¥；≥1 万写「X.X 万元」；
 *   3. 计数 ≥1 万写「X.X 万」，否则千分位整数；单位（单 / 笔 / 个）由调用处紧跟其后；
 *   4. 比率（0–1 的小数）与百分数（已乘 100）分开两个函数，别再混用。
 */
export const DASH = '—';

export function isMissing(value) {
  if (value === null || value === undefined || value === '') return true;
  if (typeof value === 'boolean') return true;
  return !Number.isFinite(Number(value));
}

const groupInt = (n) => Math.round(n).toLocaleString('zh-CN');

/** 看板主数字（值已是展示单位，如万元）：≥100 取整，否则最多 1 位小数；千分位。原 MetricBand / CockpitBand / HeroBand 各一份 */
export function fmtNum(value) {
  if (isMissing(value)) return DASH;
  const n = Number(value);
  return n.toLocaleString('zh-CN', { maximumFractionDigits: Math.abs(n) >= 100 ? 0 : 1 });
}

/** 取整 + 千分位。原 QuarterBars / BulletTable / KpiTable / QuarterCards 各一份 */
export function fmtInt(value) {
  if (isMissing(value)) return DASH;
  return Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 0 });
}

/** 金额（元）→「12.3 万元」/「1,234 元」/「—」 */
export function fmtYuan(value, { digits = 1 } = {}) {
  if (isMissing(value)) return DASH;
  const n = Number(value);
  if (Math.abs(n) >= 10000) return `${(n / 10000).toFixed(digits)} 万元`;
  return `${groupInt(n)} 元`;
}

/** 带符号的金额差 →「+12.3 万元」/「-500 元」/「0 元」/「—」 */
export function fmtSignedYuan(value, opts) {
  if (isMissing(value)) return DASH;
  const n = Number(value);
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  return `${sign}${fmtYuan(Math.abs(n), opts)}`;
}

/** 计数 →「3.8 万」/「1,234」/「—」（单位由调用处追加） */
export function fmtCount(value, { digits = 1 } = {}) {
  if (isMissing(value)) return DASH;
  const n = Number(value);
  if (Math.abs(n) >= 10000) return `${(n / 10000).toFixed(digits)} 万`;
  return Number.isInteger(n) ? groupInt(n) : n.toFixed(1);
}

/** 带符号的计数差 →「+12」/「-3」/「0」/「—」 */
export function fmtSignedCount(value) {
  if (isMissing(value)) return DASH;
  const n = Number(value);
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  return `${sign}${fmtCount(Math.abs(n))}`;
}

/** 比率（0–1 小数）→「12.34%」/「—」 */
export function fmtRatioPct(value, digits = 2) {
  if (isMissing(value)) return DASH;
  return `${(Number(value) * 100).toFixed(digits)}%`;
}

/** 已是百分数的值（如 12.3 表示 12.3%）→「12.3%」/「—」 */
export function fmtPct(value, digits = 1) {
  if (isMissing(value)) return DASH;
  return `${Number(value).toFixed(digits)}%`;
}
