import React, { useEffect, useState } from 'react';
import { Input, Select } from 'antd';
import PanelModal from './PanelModal';
import { api } from '../../hooks/useAuth';
import { OPP_TYPE_LABEL, OPP_SOURCE_LABEL, OPP_STATUS_LABEL } from './OpportunityPanel';

/**
 * 跨项目商机台账（重点工作页头部「商机」按钮）—— 商机雷达一期
 * 行只对项目所属数据范围可见（后端收窄），点行跳到该项目详情的商机页签。
 */
const dateOf = (v) => (v ? String(v).slice(5, 10).replace('-', '/') : '');
const CONF_LABEL = { low: '低', medium: '中', high: '高' };

export default function OpportunityLedgerModal({ open, onClose, onOpenProject }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState('new,seen');
  const [type, setType] = useState('');
  const [q, setQ] = useState('');

  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setLoading(true); setError(null);
    const params = { status, limit: 200 };
    if (type) params.type = type;
    if (q.trim()) params.q = q.trim();
    api.get('/opportunities', { params })
      .then((r) => { if (!alive) return; if (r.code === 0) setRows(r.data || []); else setError(r.message || '读取失败'); })
      .catch((e) => { if (alive) setError(e?.message || '读取失败'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open, status, type, q]);

  return (
    <PanelModal open={open} onClose={onClose} title="商机台账" subtitle="跨项目 · 只看你有权限的项目 · 点行进入该项目的商机页签" width={920}>
      <div className="opp-filters">
        <Select size="small" value={type} onChange={setType} style={{ width: 140 }} className="ui-field"
          options={[{ value: '', label: '类型：全部' }, ...Object.entries(OPP_TYPE_LABEL).map(([v, l]) => ({ value: v, label: l }))]} />
        <Select size="small" value={status} onChange={setStatus} style={{ width: 130 }} className="ui-field"
          options={[{ value: 'new,seen', label: '待处理' }, { value: 'adopted', label: '已采纳' }, { value: 'ignored', label: '已忽略' }, { value: 'new,seen,adopted,ignored', label: '全部' }]} />
        <Input.Search size="small" allowClear placeholder="搜标题 / 依据 / 合作方" onSearch={setQ} style={{ width: 240, marginLeft: 'auto' }} className="ui-field" />
      </div>
      <div className="opp-ledger">
        <div className="opp-lhead"><span>类型</span><span>商机 / 依据</span><span>项目</span><span>来源</span><span>置信</span><span>状态</span></div>
        {loading && <div className="pd-ra-empty">读取中…</div>}
        {!loading && error && <div className="pd-ra-empty" style={{ color: 'var(--down)' }}>{error}</div>}
        {!loading && !error && rows.length === 0 && <div className="pd-ra-empty">没有符合条件的商机。到某项重点工作的详情里点「搜商机」试试。</div>}
        {!loading && !error && rows.map((r) => (
          <button type="button" className="opp-lrow" key={r.id} onClick={() => onOpenProject && onOpenProject(r.Project || { id: r.project_id })}>
            <span><span className={`opp-type opp-type-${r.opportunity_type}`}>{OPP_TYPE_LABEL[r.opportunity_type] || r.opportunity_type}</span></span>
            <span className="opp-lt">
              <b>{r.title}</b>
              {(r.evidence_quote || r.summary) && <small>{String(r.evidence_quote || r.summary).slice(0, 70)}{String(r.evidence_quote || r.summary).length > 70 ? '…' : ''}</small>}
            </span>
            <span className="opp-lp">{r.Project?.name || `#${r.project_id}`}<small>{r.Project?.owner_name || ''}</small></span>
            <span className="opp-lp">{OPP_SOURCE_LABEL[r.source_type] || r.source_type}<small className="num">{dateOf(r.found_at)}</small></span>
            <span>{CONF_LABEL[r.confidence] || ''}</span>
            <span><span className={`opp-status opp-status-${r.status}`}>{OPP_STATUS_LABEL[r.status] || r.status}</span></span>
          </button>
        ))}
      </div>
    </PanelModal>
  );
}
