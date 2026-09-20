// 阈值与业务规则不变；有底纹的严重风险行使用深浅主题皆可读的强调文字令牌。
export function refundRateToken(value) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return 'faint';
  const pct = Number(value) * 100;
  return pct >= 25 ? 'down-900' : pct >= 15 ? 'downSoftText' : 'ink';
}
