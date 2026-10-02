import { DASH, isMissing } from './format';

export function fmtMoney(value, opts = {}) {
  if (isMissing(value)) return DASH;
  const { shortenWan = false, decimals = 2 } = opts;
  const n = Number(value);
  if (shortenWan && Math.abs(n) >= 10000) return `${(n / 10000).toFixed(1)}万`;
  return n.toFixed(decimals);
}

export function fmtRate(value, decimals = 2) {
  if (isMissing(value)) return DASH;
  return `${(Number(value) * 100).toFixed(decimals)}%`;
}

export function fmtCount(value) {
  if (isMissing(value)) return DASH;
  return Number(value).toLocaleString('zh-CN');
}
