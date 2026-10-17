import React from 'react';
import LedgerIcon from './LedgerIcon';
import { DASH, isMissing } from '../../utils/format';

function formatValue(value, suffix) {
  const n = Math.abs(Number(value));
  const formatted = Number.isInteger(n) ? String(n) : n.toFixed(n >= 10 ? 1 : 2);
  return `${formatted}${suffix || ''}`;
}

export default function DeltaPill({ value, inverse = false, suffix = '', size = 'md' }) {
  const isSmall = size === 'sm';
  const baseStyle = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: isSmall ? '1px 6px' : '2px 8px',
    borderRadius: 0,
    fontSize: isSmall ? 'var(--fs-6)' : 'var(--fs-5)',
    fontWeight: 600,
    lineHeight: isSmall ? '18px' : '20px',
    whiteSpace: 'nowrap',
  };

  // 缺失不是持平（2026-10-17）：没有对比值就写「—」，真 0 才是「持平」
  if (isMissing(value)) {
    return <span style={{ ...baseStyle, background: 'var(--hover)', color: 'var(--faint)' }}>{DASH}</span>;
  }
  const n = Number(value);
  if (!n) {
    return (
      <span style={{ ...baseStyle, background: 'var(--hover)', color: 'var(--faint)' }}>
        {/* 图标比字小 3px 左右，跟着胶囊字号走（手机档字号随令牌放大，图标同步） */}
        <LedgerIcon name="minus" style={{ fontSize: isSmall ? 'calc(1em - 2.5px)' : 'calc(1em - 3px)' }} /> 持平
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
