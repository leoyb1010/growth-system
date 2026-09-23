import React, { useMemo, useState } from 'react';
import { notifyFetchError } from '../utils/constants';
import { Button, Tag, Tooltip, message, Spin } from 'antd';

import { api } from '../hooks/useAuth';
import PanelCard from './ui/PanelCard';
import LedgerIcon from './ui/LedgerIcon';

const fmtWan = (v) => {
  const n = Number(v) || 0;
  return Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1)}亿` : `${Math.round(n)}万`;
};

/** 达标路径面板:反解"要达标需要什么"。仅显示有全年目标且存在缺口的指标 */
export function PathToTargetPanel({ indicators }) {
  const rows = useMemo(
    () => (indicators || []).filter((i) => i.path_to_target && Number(i.path_to_target.gap) > 0),
    [indicators]
  );
  if (!rows.length) return null;
  return (
    <PanelCard
      title={<span><LedgerIcon name="target" style={{ color: 'var(--graphite)', marginRight: 6 }} />达标路径 · 要达标需要什么</span>}
      subtitle="按当前预测反解:全年目标 − 预计收官 = 缺口,以及补上缺口所需的力度"
      style={{ marginBottom: 12 }}
     className="surface-card ui-card">
      {rows.map((ind) => {
        const p = ind.path_to_target;
        return (
          <div key={ind.name} className="surface-card-secondary" style={{ padding: '12px 16px', marginBottom: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 'var(--fs-4)', fontWeight: 700 }}>{ind.name}</span>
              <Tag color="var(--down)">全年缺口 {fmtWan(p.gap)}</Tag>
              <span style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>目标 {fmtWan(p.year_target)} / 预计 {fmtWan(p.projected_total)}</span>
            </div>
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 5, fontSize: 'var(--fs-4)' }}>
              {p.required_qoq_pct != null && (
                <div>
                  📈 剩余季度环比需达 <b style={{ color: 'var(--up)' }}>{p.required_qoq_pct}%</b>
                  <span style={{ color: 'var(--faint)' }}>(当前外推 {p.applied_qoq_pct}%)</span>
                  {p.needed_quarters?.length > 0 && (
                    <span style={{ color: 'var(--dim)', marginLeft: 8 }}>
                      即 {p.needed_quarters.map((q) => `${q.quarter} ${fmtWan(q.value)}`).join('、')}
                    </span>
                  )}
                </div>
              )}
              {p.required_qoq_pct == null && p.feasible === null && p.model !== 'cps_daily' && (
                <div style={{ color: 'var(--up)' }}>⚠️ 所需环比超出可行区间(-99%~900%),按现有节奏无法追平,建议上会讨论目标口径</div>
              )}
              {p.required_current_quarter != null && (
                <div>🎯 已是 Q4:本季还需完成 <b>{fmtWan(p.required_current_quarter)}</b></div>
              )}
              {p.required_daily_uplift > 0 && (
                <div>💰 折合日均增量 <b>¥{Math.round(p.required_daily_uplift).toLocaleString()}</b>/日(剩余 {p.days_left} 天)</div>
              )}
              {p.cps_daily_uplift_ref > 0 && (
                <div>💡 若全压 CPS:需日均增量 ¥{Math.round(p.cps_daily_uplift_ref).toLocaleString()}/日(剩余 {p.days_left} 天,参考值)</div>
              )}
              {Array.isArray(p.line_contributions) && p.line_contributions.length > 0 && (
                <div style={{ color: 'var(--dim)' }}>
                  🧩 按业务线占比分摊:{p.line_contributions.map((l) => `${l.name} 补 ${fmtWan(l.needed_extra)}(${l.share_pct}%)`).join('、')}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </PanelCard>
  );
}

/** AI 诊断卡:结论+归因+行动建议,行动可一键生成行动项 */
export function AiDiagnosisCard({ factors }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [materializing, setMaterializing] = useState(false);

  const run = async () => {
    setLoading(true);
    try {
      const res = await api.post('/ai/forecast-diagnosis', { factors });
      if (res.code === 0) setData(res.data);
      else message.error(res.message || 'AI 诊断失败');
    } catch (err) {
      // 拦截器 reject 的是响应体本身（{code,message}），不是 axios error，故读 err.code
      message.error(Number(err?.code) === 403 ? '当前账号无 AI 使用权限' : (err?.message || 'AI 诊断失败'));
    }
    setLoading(false);
  };

  const materialize = async () => {
    if (!data?.actions?.length) return;
    setMaterializing(true);
    try {
      const res = await api.post('/ai/materialize-actions', {
        actions: data.actions.map((a) => ({ title: a.title, description: a.description, priority: a.priority })),
        source_type: 'forecast_diagnosis',
      });
      if (res.code === 0) message.success(res.message || '已生成待确认行动项');
      else message.error(res.message || '生成失败');
    } catch (err) { notifyFetchError(err, '生成失败'); }
    setMaterializing(false);
  };

  return (
    <PanelCard
      title={<span><LedgerIcon name="agent" style={{ color: 'var(--graphite)', marginRight: 6 }} />AI 经营诊断</span>}
      subtitle="结论 → 归因 → 可落地行动;AI 不可用时自动回退规则诊断"
      extra={<Button size="small" type="primary" ghost icon={<LedgerIcon name="bulb" />} loading={loading} onClick={run} className="ui-control">{data ? '重新诊断' : '开始诊断'}</Button>}
      style={{ marginBottom: 12 }}
     className="surface-card ui-card">
      {loading && !data ? <div style={{ textAlign: 'center', padding: 24 }}><Spin /></div>
        : !data ? <div className="fc-ai-empty">还没诊断过：点右上角「开始诊断」，AI 会结合预测、告警与达标路径给出结论、归因和可落地的行动。</div>
          : (
            <Spin spinning={loading}>
              <div style={{ fontSize: 'var(--fs-4)', lineHeight: 1.8, color: 'var(--ink)', fontWeight: 600 }}>{data.conclusion}</div>
              {data.causes?.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <div style={{ fontSize: 'var(--fs-5)', fontWeight: 700, color: 'var(--dim)', marginBottom: 4 }}>归因</div>
                  {data.causes.map((c, i) => <div key={i} style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', padding: '2px 0' }}>· {c}</div>)}
                </div>
              )}
              {data.actions?.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <span style={{ fontSize: 'var(--fs-5)', fontWeight: 700, color: 'var(--dim)' }}>行动建议</span>
                    <Button size="small" icon={<LedgerIcon name="checkCircle" />} loading={materializing} onClick={materialize} className="ui-control">一键生成行动项</Button>
                  </div>
                  {data.actions.map((a, i) => (
                    <div key={i} style={{ padding: '6px 10px', background: 'var(--sunk)', borderRadius: 0, marginBottom: 6 }}>
                      <div style={{ fontSize: 'var(--fs-4)', fontWeight: 600 }}>
                        <Tag color={a.priority === 'high' ? 'var(--down)' : a.priority === 'medium' ? 'var(--downSoft)' : 'var(--mute)'} style={{ marginRight: 6 }}>{a.priority}</Tag>
                        {a.title}
                      </div>
                      {a.description && <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginTop: 2 }}>{a.description}</div>}
                    </div>
                  ))}
                </div>
              )}
              <div style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)', marginTop: 6 }}>
                来源:{data.generated_by === 'ai' ? 'AI 生成(已结合实时预测数据)' : '规则诊断(AI 暂不可用)'}{data.cached ? ' · 5 分钟缓存' : ''}
              </div>
            </Spin>
          )}
    </PanelCard>
  );
}

/** 指标卡上的模型标注:CPS 日模型/季节因子/构成校验/回测 MAPE */
export function ModelBadges({ ind }) {
  const b = ind?.basis || {};
  const cc = b.composition_check;
  return (
    <>
      {b.applied_model === 'cps_daily' && (
        <Tooltip title={`该指标用 CPS 日流速模型换算(数据截至 ${b.cps_as_of || '?'}),精度高于季度环比外推`}>
          <Tag style={{ marginLeft: 6 }}>日流速模型</Tag>
        </Tooltip>
      )}
      {b.season_source === 'prev_year_actual' && (
        <Tooltip title={`季节系数由上年同季实际自动推导:${Object.entries(b.season_ratios || {}).map(([q, v]) => `${q}×${v}`).join(' ')}`}>
          <Tag style={{ marginLeft: 6 }}>季节校准</Tag>
        </Tooltip>
      )}
      {cc && (
        <Tooltip title={cc.diverged ? b.composition_note : `构成法(${cc.components.join('+')})合计 ${cc.composed_p50} 万 vs 汇总法 ${cc.direct_p50} 万,分歧 ${cc.divergence_pct}%`}>
          <Tag color={cc.diverged ? 'var(--down)' : 'var(--up)'} style={{ marginLeft: 6 }}>
            构成校验{cc.diverged ? ` 分歧${cc.divergence_pct}%` : '一致'}
          </Tag>
        </Tooltip>
      )}
      {b.backtest?.mape_pct != null && (
        <Tooltip title={`历史预测回测:平均绝对百分比误差 ${b.backtest.mape_pct}%(${b.backtest.samples} 个快照样本),已用于校准预测区间宽度`}>
          <Tag style={{ marginLeft: 6 }}>MAPE {b.backtest.mape_pct}%</Tag>
        </Tooltip>
      )}
    </>
  );
}
