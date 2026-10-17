import React from 'react';
import LedgerIcon from './ui/LedgerIcon';

/**
 * 统一空态 / 错误态（2026-10 全站收口：antd <Empty>、dl-empty、各页手写空态并到这里）
 * ------------------------------------------------------------------
 * 一个空态说三件事：现在是什么（title）→ 为什么 / 下一步怎么办（reason）→ 能直接做的动作（extra）。
 * 「没有数据」与「没加载出来」必须分开：加载失败用 variant="error"，别让失败看起来像空。
 * 加载中不归这里管：首屏无数据出骨架（PageSkeleton），已有数据只出局部 Spin。
 *
 *   <EmptyState variant="data" title="本季还没有指标" reason="点右上角「新增指标」补上本季目标与实际。" extra={<Button/>} />
 *   compact：表格 / 列表 / 弹层里的小空态（图标更小、留白更少）；boxed：独立成块时带发丝线外框（替代旧 .dl-empty）。
 */
const ICONS = {
  projects: 'project',
  report: 'report',
  data: 'kpi',
  search: 'search',
  inbox: 'inbox',
  image: 'image',
  error: 'alert',
};

export default function EmptyState({
  variant = 'report', title = '当前没有内容', reason, description, extra, children, compact = false, boxed = false,
  className = '', style, id,
}) {
  const cls = ['es', compact ? 'es-sm' : '', boxed ? 'es-boxed' : '', variant === 'error' ? 'es-error' : '', className].filter(Boolean).join(' ');
  const action = extra || children;
  return (
    <div role={variant === 'error' ? 'alert' : 'status'} className={cls} style={style} id={id}>
      <span className="es-icon" aria-hidden="true">
        <LedgerIcon name={ICONS[variant] || 'report'} size={compact ? 18 : 22} />
      </span>
      <div className="es-title">{title}</div>
      {(reason || description) && <div className="es-reason">{reason || description}</div>}
      {action && <div className="es-extra">{action}</div>}
    </div>
  );
}
