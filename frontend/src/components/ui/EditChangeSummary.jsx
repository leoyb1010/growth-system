import React from 'react';

// Read-only explanation of the existing form. Never calculates or writes replacement business values.
export function editChanges(before, after, fields) {
  return fields.filter(({key, numeric}) => numeric
    ? Number(before?.[key] ?? 0) !== Number(after?.[key] ?? 0)
    : String(before?.[key] ?? '') !== String(after?.[key] ?? ''));
}
export default function EditChangeSummary({ before, after, fields }) {
  const changes = editChanges(before, after, fields);
  const monetary = changes.some(f => f.affectsAmount);
  return (
    <aside className="ui-edit-summary" aria-label="本次修改摘要" aria-live="polite">
      <h3>本次修改</h3>
      <strong>{changes.length} <small>项</small></strong>
      <p>{changes.length ? changes.map(f => f.label).join('、') : '尚未修改'}</p>
      <hr />
      <p>原始实际金额</p>
      <strong>{before?.actual_amount == null ? '—' : Number(before.actual_amount).toLocaleString('zh-CN', {minimumFractionDigits:2,maximumFractionDigits:2})} <small>元</small></strong>
      <p>{monetary ? '数量或单价已变更，保存时按现有规则更新金额。' : '保持不变 · 本次不重算'}</p>
      <hr />
      <p>保存时核对最新数据，避免覆盖他人修改。</p>
    </aside>
  );
}
