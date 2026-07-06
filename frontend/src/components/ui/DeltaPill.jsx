import React from 'react';
import { ArrowDownOutlined, ArrowUpOutlined, MinusOutlined } from '@ant-design/icons';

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
    borderRadius: 999,
    fontSize: isSmall ? 11 : 12,
    fontWeight: 600,
    lineHeight: isSmall ? '18px' : '20px',
    whiteSpace: 'nowrap',
  };

  if (!n) {
    return (
      <span style={{ ...baseStyle, background: 'var(--bg-subtle)', color: 'var(--text-3)' }}>
        <MinusOutlined style={{ fontSize: isSmall ? 9 : 10 }} /> 持平
      </span>
    );
  }

  // 红涨绿跌（中国惯例）：按方向着色——上涨=红、下跌=绿，与好坏无关（inverse 仅保留兼容，不再影响颜色）
  const up = n > 0;
  const color = up ? 'var(--color-error)' : 'var(--color-success)';
  const bg = up ? 'var(--color-error-light)' : 'var(--color-success-light)';
  const Icon = up ? ArrowUpOutlined : ArrowDownOutlined;

  return (
    <span style={{ ...baseStyle, background: bg, color }}>
      <Icon style={{ fontSize: isSmall ? 9 : 10 }} />
      {formatValue(n, suffix)}
    </span>
  );
}
