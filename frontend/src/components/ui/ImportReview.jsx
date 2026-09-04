import React from 'react';

/**
 * 导入复核（设计方案 §4.10）
 * ------------------------------------------------------------------
 * 四格：成功 / 跳过 / 失败 / 自动新建；下方逐行列出拒绝原因。
 * 此前拒绝原因只用 message.warning 弹三条、几秒就消失，用户根本记不住哪几行错了；
 * 现在原样列出来（后端最多回 20 条），可以对着 Excel 一行行改。
 * result 形状：{ success, skip, errors:[string], created_channels:[], created_products:[], price_notes:[string], total }
 */
export default function ImportReview({ result, onClose }) {
  if (!result) return null;
  const created = (result.created_channels?.length || 0) + (result.created_products?.length || 0);
  const failed = result.errors?.length || 0;
  const skipped = Math.max(0, (result.skip || 0) - failed);   // skip 含 errors，扣掉后才是"静默跳过"

  const cells = [
    { k: '成功写入', v: result.success || 0, tone: result.success > 0 ? 'up' : 'graphite' },
    { k: '跳过', v: skipped, tone: skipped > 0 ? 'downSoft' : 'graphite', hint: '空行 / 无维度' },
    { k: '失败', v: failed, tone: failed > 0 ? 'down' : 'graphite', hint: '有拒绝原因' },
    { k: '自动新建', v: created, tone: 'graphite', hint: '渠道 / 产品字典' },
  ];

  return (
    <div className="ir">
      <div className="ir-head">
        <span>导入复核 · 共 {result.total ?? '—'} 行</span>
        {onClose && <button type="button" className="ir-close" onClick={onClose}>收起</button>}
      </div>
      <div className="ir-cells">
        {cells.map((c) => (
          <div className="ir-cell" key={c.k}>
            <span className="ir-k">{c.k}</span>
            <b className="ir-v" style={{ color: `var(--${c.tone})` }}>{c.v}</b>
            {c.hint && <em>{c.hint}</em>}
          </div>
        ))}
      </div>
      {failed > 0 && (
        <div className="ir-errors">
          <div className="ir-errors-title">逐行拒绝原因（最多显示 20 条）</div>
          {result.errors.map((e, i) => <div className="ir-err" key={i}>{e}</div>)}
        </div>
      )}
      {created > 0 && (
        <div className="ir-created">
          自动新建：
          {(result.created_channels || []).map((c) => { const n = c?.name ?? c; return <span key={`c-${n}`}>渠道「{n}」</span>; })}
          {(result.created_products || []).map((p) => { const n = p?.name ?? p; return <span key={`p-${n}`}>产品「{n}」</span>; })}
        </div>
      )}
      {(result.price_notes || []).length > 0 && (
        <div className="ir-errors">
          <div className="ir-errors-title">单价提醒（已写入，但字典缺价）</div>
          {result.price_notes.map((e, i) => <div className="ir-err" key={`pn-${i}`} style={{ color: 'var(--downSoftText)' }}>{e}</div>)}
        </div>
      )}
      {result.success > 0 && failed === 0 && (
        <div className="ir-ok">全部行已写入，无拒绝。</div>
      )}
    </div>
  );
}
