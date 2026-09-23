import React from 'react';
import { Tag } from 'antd';
import DeltaPill from './DeltaPill';

export default function MiniMetric({ label, value, suffix, delta, deltaSuffix, color = 'var(--ink)', alert = false }) {
  return (
    <div style={{
      minHeight: 72,
      padding: '10px 12px',
      borderRadius: 0,
      background: alert ? 'var(--downWash)' : 'var(--sunk)',
      border: `1px solid ${alert ? 'var(--down)' : 'var(--line)'}`,
    }}>
      <div style={{ fontSize: 'var(--fs-6)', color: 'var(--dim)', marginBottom: 4, whiteSpace: 'nowrap' }}>{label}</div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 4, minWidth: 0 }}>
        <span style={{ fontSize: 'var(--fs-3)', fontWeight: 700, color: alert ? 'var(--down)' : color, lineHeight: 1.15 }}>
          {value}
        </span>
        {suffix ? <span style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)' }}>{suffix}</span> : null}
      </div>
      <div style={{ marginTop: 6 }}>
        {alert ? <Tag color="var(--down)" style={{ margin: 0, fontSize: 'var(--fs-6)' }}>需关注</Tag> : delta !== undefined ? <DeltaPill value={delta} suffix={deltaSuffix} size="sm" /> : null}
      </div>
    </div>
  );
}
