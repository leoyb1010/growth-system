import React, { useCallback, useEffect, useState } from 'react';
import { fmtPct } from '../utils/format';
import { Button, Checkbox, Segmented, Tooltip, message } from 'antd';
import { api, useAuth } from '../hooks/useAuth';
import { getCanonicalRole } from '../permissions/ability';
import { notifyFetchError } from '../utils/constants';
import PageHeader from '../components/ui/PageHeader';
import PanelModal from '../components/ui/PanelModal';
import PageSkeleton from '../components/ui/PageSkeleton';
import LedgerIcon from '../components/ui/LedgerIcon';
import NotificationEffectiveness from '../components/insights/NotificationEffectiveness';
import '../styles/insights.css';
import EmptyState from '../components/EmptyState';

/**
 * 闭环（2026-10 主动能力）
 * ------------------------------------------------------------------
 * 一页回答「系统提醒了、建议了，之后有没有人做、做了有没有用」：
 *   洞察 → 行动项 → 完成 → 指标变化（四格链）
 *   待确认的周度洞察（管理员确认后才分发给负责人）
 *   各类提醒的已读 / 反馈 / 采纳率
 *   近期由洞察转出的行动项
 * 管理员看全量；部门经理看本部门（后端按数据范围收窄）。
 */

const WINDOWS = [{ label: '近 7 天', value: 7 }, { label: '近 30 天', value: 30 }, { label: '近 90 天', value: 90 }];
const STATUS_LABEL = { pending: '待办', in_progress: '进行中', done: '已完成', cancelled: '已取消' };
const INSIGHT_STATUS = { pending: '待确认', distributed: '已分发', dismissed: '已驳回' };
const LEVEL_LABEL = { company: '公司', department: '部门', channel: '渠道', project: '项目' };

// 后端已保留 1 位小数：去掉末尾 0（12.0 →「12%」），缺失「—」
const pctText = (v) => fmtPct(v, 1, { trim: true });

function RateCell({ value, count, total, label }) {
  return (
    <Tooltip title={total ? `${count} / ${total}` : '没有送达，无从统计'}>
      <span className="dl-pct lp-rate" data-label={label}>{pctText(value)}</span>
    </Tooltip>
  );
}

function InsightDetail({ insight, picked, onTogglePick }) {
  if (!insight) return null;
  const pending = insight.status === 'pending';
  return (
    <div className="lp-detail">
      <div className="lp-headline">{insight.headline || '—'}</div>
      <div className="section-title">归因链</div>
      <ol className="lp-chain">
        {(insight.attribution_chain || []).map((c, i) => (
          <li key={i}>
            <span className="lp-chain-lvl" title={c.subject || ''}>
              {LEVEL_LABEL[c.level] || c.level}{c.subject && c.subject !== (LEVEL_LABEL[c.level] || c.level) ? ` · ${c.subject}` : ''}
            </span>
            <span className="lp-chain-txt">{c.finding}</span>
            {c.evidence ? <span className="lp-chain-ev">{c.evidence}</span> : null}
          </li>
        ))}
      </ol>
      <div className="section-title">建议行动{pending ? <span className="section-title-sub">勾选要分发的行动</span> : null}</div>
      <div className="lp-actions">
        {(insight.actions || []).map((a, i) => (
          <div className="lp-action" key={i}>
            {pending ? (
              <Checkbox checked={picked.includes(i)} onChange={() => onTogglePick(i)} />
            ) : <span className="lp-action-idx">{i + 1}</span>}
            <div className="lp-action-body">
              <div className="lp-action-title">{a.title}</div>
              <div className="lp-action-sub">
                {a.owner_name || '负责人待定'}{a.due_date ? ` · ${a.due_date.slice(5)}` : ''}{a.why ? ` · ${a.why}` : ''}
              </div>
            </div>
          </div>
        ))}
      </div>
      {insight.last_week_followup ? <div className="lp-followup">上周跟进：{insight.last_week_followup}</div> : null}
    </div>
  );
}

function InsightsPage() {
  const { user } = useAuth();
  const isAdmin = getCanonicalRole(user?.role) === 'super_admin';
  const [days, setDays] = useState(30);
  const [loop, setLoop] = useState(null);
  const [stats, setStats] = useState(null);
  const [weekly, setWeekly] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [openInsight, setOpenInsight] = useState(null);
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (win) => {
    setLoading(true);
    try {
      const [l, s, w] = await Promise.all([
        api.get('/insights/loop', { params: { days: win } }),
        api.get('/insights/reminder-stats', { params: { days: Math.min(win, 30) } }),
        isAdmin ? api.get('/insights/weekly') : Promise.resolve({ code: 0, data: [] }),
      ]);
      if (l.code === 0) setLoop(l.data);
      if (s.code === 0) setStats(s.data);
      if (w.code === 0) setWeekly(w.data || []);
      setLoadError(null);
    } catch (err) {
      setLoadError(notifyFetchError(err, '闭环数据没能加载'));
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => { load(days); }, [days, load]);

  const openDetail = (ins) => {
    setOpenInsight(ins);
    setPicked((ins.actions || []).map((_, i) => i));
  };
  const togglePick = (i) => setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : [...p, i].sort()));

  const runWeekly = async () => {
    setBusy(true);
    try {
      const res = await api.post('/insights/weekly/run', {});
      if (res.code === 0) { message.success('本周洞察草稿已生成'); await load(days); openDetail(res.data); }
    } catch (err) { notifyFetchError(err, '生成失败'); } finally { setBusy(false); }
  };
  const confirmInsight = async () => {
    if (!openInsight) return;
    if (!picked.length) { message.warning('至少勾选一条行动'); return; }
    setBusy(true);
    try {
      const res = await api.post(`/insights/weekly/${openInsight.id}/confirm`, { action_indexes: picked });
      if (res.code === 0) { message.success(res.message || '已分发'); setOpenInsight(null); await load(days); }
    } catch (err) { notifyFetchError(err, '分发失败'); } finally { setBusy(false); }
  };
  const dismissInsight = async () => {
    if (!openInsight) return;
    setBusy(true);
    try {
      const res = await api.post(`/insights/weekly/${openInsight.id}/dismiss`, {});
      if (res.code === 0) { message.success('已驳回'); setOpenInsight(null); await load(days); }
    } catch (err) { notifyFetchError(err, '驳回失败'); } finally { setBusy(false); }
  };

  if (loading && !loop) return <PageSkeleton variant="list" />;

  const stages = loop?.stages || [];
  const items = loop?.items || [];
  const rows = stats?.rows || [];
  const pendingCount = weekly.filter((w) => w.status === 'pending').length;

  return (
    <div className={['app-page', 'ui-page-insights'].join(' ')}>
      <PageHeader
        help="insights"
        title="闭环"
        subtitle="洞察 → 行动 → 完成 → 指标变化"
        extra={[
          <Segmented key="win" options={WINDOWS} value={days} onChange={(v) => setDays(Number(v))} className="ui-control" />,
          <Button key="refresh" onClick={() => load(days)} loading={loading} className="ui-control">刷新</Button>,
        ]}
      />

      {loadError && (
        <div className="alert-strip" style={{ marginBottom: 12 }}>
          闭环数据没能加载出来：{loadError}。
          <button type="button" className="link-btn" onClick={() => load(days)} style={{ marginLeft: 8 }}>重试</button>
        </div>
      )}

      <div className="stat-strip l1 lp-chainbar">
        {stages.map((s, i) => {
          const prev = i > 0 ? stages[i - 1].value : null;
          const conv = prev ? Math.round((s.value / prev) * 100) : null;
          return (
            <div className="stat-cell" key={s.key}>
              <span className="stat-label">{s.label}</span>
              <span className="stat-n" style={{ color: s.value ? 'var(--ink)' : 'var(--faint)' }}>{loadError ? '—' : s.value}</span>
              {conv != null ? (
                <Tooltip title={`上一环 ${prev} → 本环 ${s.value}`}>
                  <span className="stat-hint">转化 {conv}%</span>
                </Tooltip>
              ) : s.detail ? (
                <Tooltip title={`体检 ${s.detail.health_check} · 商机 ${s.detail.opportunity} · 周度洞察 ${s.detail.weekly_insight}`}>
                  <span className="stat-hint">来源构成</span>
                </Tooltip>
              ) : null}
            </div>
          );
        })}
      </div>

      {isAdmin && (
        <>
          <div className="section-title lp-sec">
            待确认洞察
            <span className="section-title-sub">{pendingCount ? `${pendingCount} 份待确认` : '每周五 18:45 自动生成'}</span>
            <Button size="small" className="ui-control lp-sec-btn" icon={<LedgerIcon name="bulb" />} loading={busy && !openInsight} onClick={runWeekly}>生成本周</Button>
          </div>
          <div className="dl dl-insight l2">
            <div className="dl-head"><span>周次</span><span>结论</span><span>状态</span><span>来源</span><span /></div>
            {weekly.length === 0 ? <EmptyState compact variant="report" title="还没有周度洞察" reason="周度洞察生成后会列在这里。" /> : weekly.map((w) => (
              <div className="dl-row dl-row-1" key={w.id} role="button" tabIndex={0}
                onClick={() => openDetail(w)}
                onKeyDown={(e) => { if (e.key === 'Enter') openDetail(w); }}>
                <span className="dl-due lp-week">{w.week_start.slice(5)}～{w.week_end.slice(5)}</span>
                <span className="dl-name" title={w.headline}>{w.headline || '—'}</span>
                <span className="dl-status">{INSIGHT_STATUS[w.status] || w.status}</span>
                <span className="dl-owner">{w.generated_by === 'ai' ? 'AI' : '规则'}</span>
                <span className="dl-act"><button type="button">{w.status === 'pending' ? '确认' : '查看'}</button></span>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="section-title">提醒效果<span className="section-title-sub">{stats ? `近 ${stats.days} 天 · 以送达为分母` : ''}</span></div>
      <div className="dl dl-remind l2">
        <div className="dl-head">
          <span>类型</span><span style={{ textAlign: 'right' }}>送达</span><span style={{ textAlign: 'right' }}>已读</span>
          <span style={{ textAlign: 'right' }}>反馈</span><span style={{ textAlign: 'right' }}>采纳</span>
        </div>
        {rows.length === 0 ? <EmptyState compact variant="inbox" title="这段时间没有提醒" /> : rows.map((r) => (
          <div className="dl-row dl-row-1" key={r.type}>
            <span className="dl-name">{r.label}</span>
            <span className="dl-pct" data-label="送达">{r.sent}</span>
            <RateCell label="已读" value={r.read_rate} count={r.read} total={r.sent} />
            <RateCell label="反馈" value={r.feedback_rate} count={r.feedback} total={r.sent} />
            <RateCell label="采纳" value={r.adoption_rate} count={r.adopted} total={r.sent} />
          </div>
        ))}
      </div>

      {isAdmin && <NotificationEffectiveness />}

      <div className="section-title">行动项<span className="section-title-sub">由洞察转出 · {items.length} 条</span></div>
      <div className="dl dl-loop l2">
        <div className="dl-head"><span>行动</span><span>来源</span><span>负责人</span><span>状态</span><span style={{ textAlign: 'right' }}>截止</span></div>
        {items.length === 0 ? <EmptyState compact variant="inbox" title="这段时间还没有由洞察转出的行动项" reason="打开一条周度洞察，勾选行动并确认后会出现在这里。" /> : items.map((a) => {
          const m = a.metric_change;
          const moved = m && m.from != null && m.to != null && m.to !== m.from;
          return (
            <div className={['dl-row', m ? '' : 'dl-row-1'].filter(Boolean).join(' ')} key={a.id}>
              <span className="dl-name" title={a.title}>{a.title}</span>
              <span className="dl-owner">{a.source_label}</span>
              <span className="dl-owner">{a.owner_name || '—'}</span>
              <span className="dl-status">{STATUS_LABEL[a.status] || a.status}</span>
              <span className="dl-due">{a.due_date ? String(a.due_date).slice(5) : '—'}</span>
              {m ? (
                <span className="dl-sub">
                  {m.project}{' '}<em>{m.label} {m.from == null ? '—' : `${m.from}%`} → {m.to == null ? '—' : `${m.to}%`}{moved ? '' : '（未变）'}</em>
                </span>
              ) : null}
            </div>
          );
        })}
      </div>

      <PanelModal
        open={!!openInsight}
        onClose={() => setOpenInsight(null)}
        title={openInsight ? `周度洞察 · ${openInsight.week_start.slice(5)}～${openInsight.week_end.slice(5)}` : ''}
        subtitle={openInsight ? `${INSIGHT_STATUS[openInsight.status] || ''} · ${openInsight.generated_by === 'ai' ? 'AI 生成' : '规则生成'}` : ''}
        width={620}
        footer={openInsight && openInsight.status === 'pending' ? (
          <div className="pm-foot">
            <span className="pm-foot-note">确认后为勾选的行动建行动项，并通知对应负责人</span>
            <div className="lp-foot-btns">
              <Button onClick={dismissInsight} disabled={busy} className="ui-control">驳回</Button>
              <Button type="primary" onClick={confirmInsight} loading={busy} className="ui-control">确认分发</Button>
            </div>
          </div>
        ) : null}
      >
        <InsightDetail insight={openInsight} picked={picked} onTogglePick={togglePick} />
      </PanelModal>
    </div>
  );
}

export default InsightsPage;
