import React, { useState } from 'react';
import { Button, Popconfirm, Select, Tooltip } from 'antd';
import LedgerIcon from './LedgerIcon';

/**
 * 商机面板（项目详情 · 商机页签）—— 商机雷达一期
 * ------------------------------------------------------------------
 * 展示一项重点工作的商机台账：每条固定五段（类型 / 一句话 / 依据 / 建议第一步 / 置信），
 * 采纳生成行动项、忽略必填原因。数据全部来自后端，这里不做任何推断。
 */
export const OPP_TYPE_LABEL = {
  partner: '合作方线索', channel: '渠道机会', budget: '预算与招标', policy: '政策与平台规则',
  rival: '竞品动作', internal: '内部延展', direction: '方向验证',
};
export const OPP_SOURCE_LABEL = { web: '联网检索', compass: '商机罗盘', internal: '延展机会', intel: 'CPS 情报台账' };
export const OPP_STATUS_LABEL = { new: '新', seen: '已看', adopted: '已采纳', ignored: '已忽略' };
const CONF_LABEL = { low: '低', medium: '中', high: '高' };
const isHttp = (u) => /^https?:\/\//i.test(String(u || ''));
const dateOf = (v) => (v ? String(v).slice(5, 10).replace('-', '/') : '');

export function OpportunityCard({ row, canAdopt, ignoreReasons, busy, onAdopt, onIgnore }) {
  const [reason, setReason] = useState(undefined);
  const pending = row.status === 'new' || row.status === 'seen';
  const related = row.RelatedProject || null;
  return (
    <div className={`opp-card opp-${row.status}`}>
      <div className="opp-head">
        <span className={`opp-type opp-type-${row.opportunity_type}`}>{OPP_TYPE_LABEL[row.opportunity_type] || row.opportunity_type}</span>
        <span className="opp-title">{row.title}</span>
        <span className="opp-conf" title={`置信 ${CONF_LABEL[row.confidence] || ''}`}>
          {[1, 2, 3].map((i) => <i key={i} className={i <= ({ low: 1, medium: 2, high: 3 }[row.confidence] || 2) ? 'on' : ''} />)}
          {CONF_LABEL[row.confidence] || ''}
        </span>
        <span className={`opp-status opp-status-${row.status}`}>{OPP_STATUS_LABEL[row.status] || row.status}</span>
      </div>
      {(row.evidence_quote || row.summary || related) && (
        <div className="opp-evidence">
          {row.evidence_quote && <span>依据 <q>{row.evidence_quote}</q></span>}
          {!row.evidence_quote && row.summary && <span>{row.summary}</span>}
          {row.evidence_quote && row.summary && <span className="opp-summary">{row.summary}</span>}
          {isHttp(row.source_url) && (
            <a href={row.source_url} target="_blank" rel="noopener noreferrer">{row.source_title || row.source_url}</a>
          )}
          {related && <span className="opp-rel">关联项目：{related.name}{related.owner_name ? `（${related.owner_name}）` : ''}</span>}
        </div>
      )}
      {row.action && <div className="opp-action"><b>建议第一步</b>{row.action}</div>}
      <div className="opp-foot">
        <span>来源 {OPP_SOURCE_LABEL[row.source_type] || row.source_type}</span>
        <span>·</span>
        <span className="num">{dateOf(row.found_at)}</span>
        {row.status === 'adopted' && row.adopted_action_item_id && <span>· 已生成行动项 #{row.adopted_action_item_id}</span>}
        {row.status === 'ignored' && row.ignore_reason && <span>· 忽略原因：{row.ignore_reason}</span>}
        <span className="opp-sp" />
        {pending && (
          <span className="opp-ops">
            {canAdopt ? (
              <Popconfirm
                title={`生成行动项：${(row.action && row.action.length >= 4 ? row.action : row.title).slice(0, 40)}${(row.action || row.title).length > 40 ? '…' : ''}`}
                description="负责人默认为项目负责人，到期一周内；可在「风险与行动」里改。"
                okText="生成" cancelText="取消" onConfirm={() => onAdopt(row)} disabled={busy}
              >
                <Button size="small" type="primary" loading={busy} className="ui-control">采纳 → 生成行动项</Button>
              </Popconfirm>
            ) : (
              <Tooltip title="需要 action_item.create 权限"><Button size="small" disabled className="ui-control">采纳</Button></Tooltip>
            )}
            <Select size="small" placeholder="忽略原因…" value={reason} onChange={setReason} style={{ width: 118 }} className="ui-field"
              options={(ignoreReasons || []).map((r) => ({ value: r, label: r }))} />
            <Button size="small" disabled={!reason || busy} onClick={() => onIgnore(row, reason)} className="ui-control">忽略</Button>
          </span>
        )}
      </div>
    </div>
  );
}

export default function OpportunityPanel({ rows = [], loading, searching, statusInfo, lastRun, canSearch, canAdopt, busyId, onSearch, onAdopt, onIgnore }) {
  const pending = rows.filter((r) => r.status === 'new' || r.status === 'seen');
  const count = (k) => rows.filter((r) => r.source_type === k).length;
  const webOff = statusInfo && statusInfo.web_search && !statusInfo.web_search.configured;
  const never = !loading && rows.length === 0 && !lastRun;
  return (
    <div className="opp-panel">
      {webOff && (
        <div className="opp-note">
          联网检索未配置（后端 .env 的 <b>SEARCH_API_PROVIDER</b> / <b>SEARCH_API_KEY</b>），当前只用商机罗盘、延展机会、CPS 情报三个内部来源。
        </div>
      )}
      {loading && <div className="pd-ra-empty">读取中…</div>}
      {never && (
        <div className="pd-ra-empty" style={{ textAlign: 'left' }}>
          这项工作还没搜过商机。「搜商机」会合并联网检索（按项目名称、类型与目标）、商机罗盘最近一次方向验证、
          系统内的延展机会与 CPS 情报；每条结果都带可点回原文的依据，没有依据的不会出现。
          <div style={{ marginTop: 10 }}>
            {canSearch && <Button type="primary" icon={<LedgerIcon name="search" />} loading={searching} onClick={onSearch} className="ui-control">搜商机</Button>}
          </div>
        </div>
      )}
      {!loading && (rows.length > 0 || lastRun) && (
        <>
          <div className="opp-sum">
            <span>共 <b className="num">{rows.length}</b> 条 · 待处理 <b className="num">{pending.length}</b></span>
            <span>·</span>
            <span>联网 {count('web')} / 罗盘 {count('compass')} / 延展 {count('internal')} / 情报 {count('intel')}</span>
            <span className="opp-sp" />
            {canSearch && <Button size="small" icon={<LedgerIcon name="refresh" />} loading={searching} onClick={onSearch} className="ui-control">{rows.length ? '重新搜索' : '搜商机'}</Button>}
          </div>
          {lastRun && (
            <div className="opp-note">
              本次新增 <b className="num">{lastRun.created}</b> 条，重复 <b className="num">{lastRun.skipped}</b> 条，无依据丢弃 <b className="num">{lastRun.dropped}</b> 条
              {typeof lastRun.remaining === 'number' ? ` · 今日还可搜 ${lastRun.remaining} 次` : ''}
              {lastRun.errors && lastRun.errors.length > 0 && <span className="opp-err"> · 部分来源失败：{lastRun.errors.join('；')}</span>}
            </div>
          )}
          {rows.map((r) => (
            <OpportunityCard key={r.id} row={r} canAdopt={canAdopt} ignoreReasons={statusInfo?.ignore_reasons} busy={busyId === r.id} onAdopt={onAdopt} onIgnore={onIgnore} />
          ))}
          {rows.length > 0 && <div className="opp-hint">外部网页只作为材料进入提炼，不会触发任何自动操作；采纳与忽略都进审计流水。</div>}
        </>
      )}
    </div>
  );
}
