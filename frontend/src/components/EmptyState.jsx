import React from 'react';
import LedgerIcon from './ui/LedgerIcon';

// 统一空态/错误插画组件。集中一处控制插画风格，保证全站空态一致克制(去 AI 感)。
// 用法：<EmptyState variant="projects" description="暂无项目数据" extra={<Button/>} />
const ICONS = {
  projects: 'project',
  report: 'report',
  error: 'alert',
};

export default function EmptyState({ variant = 'report', title = '当前没有内容', reason, description, extra, style }) {
  return (
    <div
      role="status"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '32px 16px',
        textAlign: 'center',
        ...style,
      }}
    >
      <span style={{ width: 40, height: 40, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: 'var(--surface1)', borderLeft: '3px solid var(--accent)', color: 'var(--accent)' }}>
        <LedgerIcon name={ICONS[variant] || 'report'} size={22} />
      </span>
      <div style={{ marginTop: 12, color: 'var(--ink)', fontSize: 'var(--fs-3)', fontWeight: 600 }}>{title}</div>
      {(reason || description) && (
        <div style={{ marginTop: 6, color: 'var(--dim)', fontSize: 'var(--fs-4)', lineHeight: 1.6, maxWidth: 560 }}>{reason || description}</div>
      )}
      {extra && <div style={{ marginTop: 16 }}>{extra}</div>}
    </div>
  );
}
