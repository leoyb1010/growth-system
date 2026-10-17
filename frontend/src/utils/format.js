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
 *   5.（2026-10-17 统一，D6）已是「万」的 KPI 值走 fmtWan，≥1 万万进「亿」；元金额要进亿用 fmtYuan(v, { yi: true })；
 *      明细表里列头已给单位的金额走 fmtAmount；不出现 ¥、不用 emoji。cpsFormat.js / 各页本地 fmt 已并进来。
 *   6. 展示层不许写 Number(x || 0)（ESLint 拦）：要展示就用这里的函数；纯算术（求和、宽度、比较）用 num0()。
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

/** 取整 + 千分位。原 QuarterBars / BulletTable / KpiTable / QuarterCards 各一份；unit 紧跟数字（「1,234万元」），缺失不带单位 */
export function fmtInt(value, { unit = '' } = {}) {
  if (isMissing(value)) return DASH;
  const s = Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 0 });
  // -0.4 这类取整后是「-0」，显示成 0（2026-10-17 审计）
  return `${s === '-0' ? '0' : s}${unit || ''}`;
}

/** 算术用：缺失当 0（求和、条宽、比较）。**不要**拿它的结果直接展示 —— 展示缺失要写「—」 */
export function num0(value) {
  return isMissing(value) ? 0 : Number(value);
}

/** 金额（元）→ 一律按亿写「1.23 亿元」/「—」 */
export function fmtYi(value, { digits = 2 } = {}) {
  if (isMissing(value)) return DASH;
  return `${(Number(value) / 1e8).toFixed(digits)} 亿元`;
}

/** 金额（元）→「12.3 万元」/「1,234 元」/「—」；yi: true 时 ≥1 亿写「1.23 亿元」 */
export function fmtYuan(value, { digits = 1, yi = false } = {}) {
  if (isMissing(value)) return DASH;
  const n = Number(value);
  if (yi && Math.abs(n) >= 1e8) return fmtYi(n);
  if (Math.abs(n) >= 10000) return `${(n / 10000).toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })} 万元`;
  return `${groupInt(n)} 元`;
}

/**
 * 已是「万」的值（KPI 口径，如 GMV 万元）→「1,234 万」/ ≥1 万万写「1.2 亿」/「—」。
 * unit 跟在「万 / 亿」后面（如 unit: '元' →「1,234 万元」）；不做元→万换算，元金额走 fmtYuan。
 */
export function fmtWan(value, { digits = 0, unit = '' } = {}) {
  if (isMissing(value)) return DASH;
  const n = Number(value);
  if (Math.abs(n) >= 10000) return `${(n / 10000).toFixed(1)} 亿${unit}`;
  return `${n.toLocaleString('zh-CN', { maximumFractionDigits: digits })} 万${unit}`;
}

/** 明细表金额（列头已给单位）→ 千分位数字「1,234.5」/「—」；fixed: true 时固定小数位「1,234.50」 */
export function fmtAmount(value, { digits = 2, fixed = false } = {}) {
  if (isMissing(value)) return DASH;
  return Number(value).toLocaleString('zh-CN', { maximumFractionDigits: digits, minimumFractionDigits: fixed ? digits : 0 });
}

/** 带符号的金额差 →「+12.3 万元」/「-500 元」/「0 元」/「—」 */
export function fmtSignedYuan(value, opts) {
  if (isMissing(value)) return DASH;
  const n = Number(value);
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  return `${sign}${fmtYuan(Math.abs(n), opts)}`;
}

/** 计数 →「3.8 万」/「1,234」/「—」；unit 给了就紧跟（「1,234 笔」/「3.8 万笔」），缺失不带单位 */
export function fmtCount(value, { digits = 1, unit = '' } = {}) {
  if (isMissing(value)) return DASH;
  const n = Number(value);
  if (Math.abs(n) >= 10000) return `${(n / 10000).toFixed(digits)} 万${unit}`;
  const body = Number.isInteger(n) ? groupInt(n) : n.toFixed(1);
  return unit ? `${body} ${unit}` : body;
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

/** 已是百分数的值（如 12.3 表示 12.3%）→「12.3%」/「—」；trim: true 时去掉末尾的 0（12.0 →「12%」） */
export function fmtPct(value, digits = 1, { trim = false } = {}) {
  if (isMissing(value)) return DASH;
  const fixed = Number(value).toFixed(digits);
  return `${trim ? String(Number(fixed)) : fixed}%`;
}

/** 带符号的百分数（已乘 100）→「+12.3%」/「-3.0%」/「0.0%」/「—」 */
export function fmtSignedPct(value, digits = 1) {
  if (isMissing(value)) return DASH;
  const fixed = Number(value).toFixed(digits);
  if (Number(fixed) === 0) return `${(0).toFixed(digits)}%`;   // -0.04 不写成「-0.0%」
  return `${Number(fixed) > 0 ? '+' : ''}${fixed}%`;
}
