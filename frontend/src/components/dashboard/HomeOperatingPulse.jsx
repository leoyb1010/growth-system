import React, { useEffect, useRef, useState } from 'react';
import { Button } from 'antd';
import dayjs from 'dayjs';
import BriefBar from '../ui/BriefBar';
import { api } from '../../hooks/useAuth';
import { numberText, projectDetailHref, yuanToWan } from './homeData';

const STATE_LABEL = {
  attention: '今日经营脉冲',
  stale: '数据待补录 · 结论仅供参考',
  degraded: '部分主动信号读取异常',
  clear: '今日经营节奏平稳',
};

const PRIORITY_LABEL = {
  critical: '高优',
  P0: 'P0',
  high: '关注',
  P1: 'P1',
  medium: '提醒',
};

function isValidPulse(data) {
  return Boolean(data && data.sections && Array.isArray(data.items) && data.freshness);
}

function actionHref(item) {
  if (item.source_type !== 'project' || !item.goal_period || item.management_mode === 'delivery') return item.action_url;
  return projectDetailHref({ id: item.source_id }, { ...item.goal_period, mode: 'quarter' });
}

export default function HomeOperatingPulse({
  refreshKey = 0,
  onNavigate,
  onQuickUpdateProject,
  quickUpdateLoading = false,
  onAskAi,
  canUseAi = false,
}) {
  const [pulse, setPulse] = useState(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [suppressFocusReturn, setSuppressFocusReturn] = useState(false);
  const triggerRef = useRef(null);

  const requestSeq = useRef(0);
  const load = async (forceRefresh = false) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const res = await api.get(
        forceRefresh ? '/dashboard/proactive-pulse?refresh=1' : '/dashboard/proactive-pulse',
      );
      if (seq !== requestSeq.current) return;
      if (res?.code === 0 && isValidPulse(res.data)) {
        setPulse(res.data);
      }
    } catch (e) {
      /* 不阻断首页主体，保持静默降级 */
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    load(refreshKey > 0);
    return () => { requestSeq.current += 1; };
    // 仅挂载与显式刷新时读取，不随首页季度/年度切换重复请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  if (!pulse) return null;

  const { sections, freshness, items, overall_state: overallState, stale_warnings: staleWarnings = [] } = pulse;
  const proj = sections.projects || {};
  const fc = sections.forecast_alerts || {};
  const cpsWr = sections.cps_war_room || {};
  const wi = sections.weekly_insights || {};
  const dig = sections.personal_digest || {};

  const chips = [];
  if (proj.status === 'ok' && proj.risk_count > 0) {
    chips.push({ key: 'risk', label: `风险/需关注 ${proj.risk_count}`, tone: 'down', to: '/projects?lens=risk' });
  }
  if (proj.status === 'ok' && proj.stale_count > 0) {
    chips.push({ key: 'stale', label: `超3天未更 ${proj.stale_count}`, tone: 'downSoft', to: '/today' });
  }
  if (fc.status === 'ok' && fc.open_count > 0) {
    chips.push({ key: 'fc', label: `预测告警 ${fc.open_count}`, tone: 'down', to: '/forecast' });
  }
  if (cpsWr.status === 'ok' && ((cpsWr.p0_count || 0) + (cpsWr.p1_count || 0)) > 0) {
    chips.push({ key: 'cps', label: `CPS 作战室 ${(cpsWr.p0_count || 0) + (cpsWr.p1_count || 0)}`, tone: 'down', to: '/cps?tab=warroom' });
  }
  if (wi.status === 'ok' && wi.draft_count > 0) {
    chips.push({ key: 'wi', label: `周度洞察待确认 ${wi.draft_count}`, tone: 'neutral', to: '/insights' });
  }

  const cpsFresh = freshness.cps;
  const asoFresh = freshness.aso;
  const sysHealth = freshness.system_health;
  const anyError = [proj, fc, cpsWr, wi, dig, cpsFresh, asoFresh]
    .some((s) => s && s.status === 'error');

  const askContext = [
    `今日经营脉冲（${pulse.today}）`,
    chips.length ? chips.map((c) => c.label).join('、') : STATE_LABEL[overallState] || '平稳',
    cpsWr.headline ? `CPS 简报：${cpsWr.headline}` : null,
    staleWarnings.length ? `数据新鲜度提示：${staleWarnings.join('；')}` : null,
  ].filter(Boolean).join('；');

  const stale = overallState === 'stale' || staleWarnings.length > 0;
  const degraded = anyError || overallState === 'degraded';
  const status = degraded ? '部分信号异常' : stale ? '数据待补录'
    : overallState === 'clear' ? '今日平稳' : '查看简报';
  const freshDates = [['CPS', cpsFresh], ['ASO', asoFresh]]
    .filter(([, src]) => src?.status === 'ok' && src.latest_date)
    .map(([name, src]) => `${name} ${src.latest_date.slice(5)}`);
  const notes = items.length && (stale || degraded) ? [status, ...freshDates] : freshDates;
  const summary = notes.length ? (
    <>
      {notes[0]}
      {notes.length > 1 && <span className="mh-pulse-extra"> · {notes.slice(1).join(' · ')}</span>}
    </>
  ) : null;
  const navigate = (href) => {
    setOpen(false);
    onNavigate?.(href);
  };

  return (
    <section className="mh-pulse" aria-label="今日经营脉冲" data-testid="home-operating-pulse">
      <BriefBar
        icon="ticker"
        label={`经营脉冲 · ${items.length ? `${items.length} 项待看` : status}`}
        summary={summary}
        title="今日经营脉冲"
        open={open}
        onOpenChange={(next) => { if (next) setSuppressFocusReturn(false); setOpen(next); }}
        focusTriggerAfterClose={!suppressFocusReturn}
        triggerRef={triggerRef}
        actions={(
          <>
            {canUseAi && onAskAi && (
              <button type="button" className="ask-btn" onClick={() => onAskAi(askContext)}>
                问 AI
              </button>
            )}
            <Button size="small" type="text" className="ui-control" loading={loading} onClick={() => load(true)}>
              刷新
            </Button>
          </>
        )}
      >
        <div className="mh-pulse-left">
          {overallState !== 'attention' && (
            <strong>{STATE_LABEL[degraded ? 'degraded' : stale ? 'stale' : overallState]}</strong>
          )}
          {chips.length > 0 && (
            <div className="mh-pulse-chips">
              {chips.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  className={`mh-pulse-chip tone-${c.tone}`}
                  onClick={() => navigate(c.to)}
                >
                  {c.label}
                </button>
              ))}
            </div>
          )}
          {anyError && (
            <span className="mh-pulse-warn">部分信号读取失败，请刷新核对</span>
          )}
          {staleWarnings.length > 0 && (
            <span className="mh-pulse-warn" data-testid="pulse-stale-warning">
              {staleWarnings.join(' · ')}（无预警不代表无异常）
            </span>
          )}
        </div>
        {/* 数据新鲜度与系统自检微行 */}
        <div className="mh-pulse-meta">
          {cpsFresh && cpsFresh.status !== 'forbidden' && (
            <span className={cpsFresh.stale ? 'mh-meta-stale' : ''}>
              CPS 数据：{cpsFresh.status === 'error'
                ? '读取失败'
                : cpsFresh.latest_date
                  ? `${cpsFresh.latest_date.slice(5)}${cpsFresh.lag_days > 0 ? `（滞后 ${cpsFresh.lag_days} 天）` : ' · 已同步'}`
                  : '暂无记录'}
            </span>
          )}
          {asoFresh && asoFresh.status !== 'forbidden' && (
            <span className={asoFresh.stale ? 'mh-meta-stale' : ''}>
              ASO 数据：{asoFresh.status === 'error'
                ? '读取失败'
                : asoFresh.latest_date
                  ? `${asoFresh.latest_date.slice(5)}${asoFresh.lag_days > 0 ? `（滞后 ${asoFresh.lag_days} 天）` : ' · 已同步'}`
                  : '暂无记录'}
            </span>
          )}
          {freshness.data_as_of && (
            <span>业务留痕：{dayjs(freshness.data_as_of).format('MM-DD HH:mm')}</span>
          )}
          {sysHealth && sysHealth.status === 'ok' && (
            <span className="mh-meta-sys">
              系统自检：任务7日失败 {sysHealth.scheduled_runs?.failed_7d ?? '—'}
              {sysHealth.backup?.age_hours != null ? ` · 备份 ${sysHealth.backup.age_hours}h 前` : ''}
              {sysHealth.llm_7d ? ` · AI兜底 ${sysHealth.llm_7d.fallback_count}/${sysHealth.llm_7d.total}` : ''}
            </span>
          )}
        </div>
        <div className="mh-pulse-drawer">
          {(cpsWr.headline || dig.summary) && (
            <div className="mh-pulse-headlines">
              {cpsWr.headline && (
                <div>
                  <b>CPS 作战室（{cpsWr.brief_date}）：</b>
                  <span>{cpsWr.headline}</span>
                </div>
              )}
              {dig.summary && (
                <div>
                  <b>今日个人摘要：</b>
                  <span>{dig.summary}</span>
                </div>
              )}
            </div>
          )}
          {items.length > 0 && (
            <div className="mh-pulse-list">
              {items.map((item) => (
                <div className="mh-pulse-item" key={item.id}>
                  <span className={`mh-pulse-prio prio-${item.priority}`}>
                    {PRIORITY_LABEL[item.priority] || '关注'}
                  </span>
                  <div className="mh-pulse-item-main">
                    <div className="mh-pulse-item-title">
                      <strong>{item.title}</strong>
                      {item.owner_name && <em>{item.owner_name}</em>}
                      {item.impact_amount != null && (
                        <em className={item.impact_amount < 0 ? 'tone-down' : 'tone-up'}>
                          影响 {item.impact_amount > 0 ? '+' : ''}{numberText(yuanToWan(item.impact_amount))} 万
                        </em>
                      )}
                    </div>
                    {item.summary && <div className="mh-pulse-item-desc">{item.summary}</div>}
                  </div>
                  <div className="mh-pulse-item-act">
                    {item.source_type === 'project' && item.can_quick_update && onQuickUpdateProject ? (
                      <Button
                        size="small"
                        type="primary"
                        className="ui-control"
                        loading={quickUpdateLoading}
                        disabled={loading || quickUpdateLoading}
                        onClick={() => {
                          setSuppressFocusReturn(true);
                          triggerRef.current?.focus();
                          setOpen(false);
                          onQuickUpdateProject(item.source_id);
                        }}
                      >
                        快速更新
                      </Button>
                    ) : null}
                    <Button
                      size="small"
                      className="ui-control"
                      onClick={() => navigate(actionHref(item))}
                    >
                      {item.action_label || '查看'}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </BriefBar>
    </section>
  );
}
