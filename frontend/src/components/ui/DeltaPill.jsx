import React from 'react';
import LedgerIcon from './LedgerIcon';

function formatValue(value, suffix) {
  const n = Math.abs(Number(value || 0));
  const formatted = Number.isInteger(n) ? String(n) : n.toFixed(n >= 10 ? 1 : 2);
  return `${formatted}${suffix || ''}`;
}

export default function DeltaPill({ value, inverse = false, suffix = '', size = 'md' }) {
  const n = Number(value || 0);
  const isSmall = size === 'sm';
  const baseStyle = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: isSmall ? '1px 6px' : '2px 8px',
    borderRadius: 0,
    fontSize: isSmall ? 11.5 : 13,
    fontWeight: 600,
    lineHeight: isSmall ? '18px' : '20px',
    whiteSpace: 'nowrap',
  };

  if (!n) {
    return (
      <span style={{ ...baseStyle, background: 'var(--bg-subtle)', color: 'var(--text-3)' }}>
        <LedgerIcon name="minus" style={{ fontSize: isSmall ? 9 : 10 }} /> 持平
      </span>
    );
  }

  // 箭头表达数值方向；颜色表达业务好坏。成本类传 inverse 后，增长是风险绿。
  const up = n > 0;
  const favorable = inverse ? !up : up;
  const color = favorable ? 'var(--up)' : 'var(--down)';
  const bg = favorable ? 'var(--upWash)' : 'var(--downWash)';

  return (
    <span style={{ ...baseStyle, background: bg, color }}>
      <LedgerIcon name={up ? 'arrowUp' : 'arrowDown'} size={isSmall ? 9 : 10} />
      {formatValue(n, suffix)}
    </span>
  );
}
