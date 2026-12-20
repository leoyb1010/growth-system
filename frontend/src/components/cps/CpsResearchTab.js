import BriefBar from '../ui/BriefBar';
import SurfaceModal from '../ui/SurfaceModal';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Table, Button, Modal, Form, Input, InputNumber, Select, DatePicker, Tabs, message, Tag, Space, Alert, Tooltip } from 'antd';
import EmptyState from '../EmptyState';
import PageSkeleton from '../ui/PageSkeleton';

import dayjs from 'dayjs';
import { api } from '../../hooks/useAuth';
import { notifyFetchError } from '../../utils/constants';
import { fmtAmount, fmtYuan } from '../../utils/format';
import ShareRing from '../ui/ShareRing';
import LedgerIcon from '../ui/LedgerIcon';

/**
 * 连包投流研究台
 * ------------------------------------------------------------------
 * 两块能力：
 *   1) 异动哨兵 —— 只读，每天 09:00 也会推 POPO，这里是随时可查的同一份结果。
 *   2) 台账 —— 八张新表的录入维护，是后续所有分析的原料。
 *
 * 经济口径（决定了这里为什么这么记）：我方每期固定留成 30%、不垫投放，首单即盈利；
 * 渠道拿 70% 但自垫投放费靠续费回本。冲量成本是从我们那 30% 里直接扣的利润减项，
 * 所以它必须与自然单严格分列、且只对授权人可见。
 */

// 只剩三本需要手工录的台账：现有 CPS 日报放不下的东西。
// 投放消耗/冲量/支付通道已作为可空列直接加在日报表上（在「投流日表」里就地补），
// 渠道记分卡与续费概览全部由日报算出，零录入。
const RES = {
  complaints: '客诉台账',
  'pay-channels': '支付通道',
  intel: '情报流',
};

const COMPLAINT_SOURCES = [
  { value: 'channel_official', label: '通道方通报' },
  { value: 'customer_service', label: '客服侧' },
  { value: 'user_direct', label: '用户直诉' },
  { value: 'other', label: '其他' },
];

const INTEL_TYPES = [
  { value: 'pay_policy', label: '通道政策' },
  { value: 'provider_news', label: '渠道舆情' },
  { value: 'industry', label: '行业动态' },
  { value: 'postmortem', label: '事件复盘' },
];

// 项目里 --panel / --dim 是 CSS **变量**不是 class：写 className="panel" / "dim" 完全不生效
// （实测 .dim 的实际颜色与正文墨色一致，脱敏占位符看着跟真数据一样）。统一走内联令牌。
const DIM = { color: 'var(--dim)' };
const FAINT = { color: 'var(--faint)' };
const CARD = {
  background: 'var(--panel)', border: '1px solid var(--line)',
  borderRadius: 'var(--r-card)', padding: '12px 16px', marginBottom: 8,
};

// 数字走 utils/format（2026-10-17 统一）：明细金额 fmtAmount（千分位、最多 2 位小数），计数 fmtAmount(…, { digits: 3 })
// 与原 toLocaleString 默认精度一致；速览卡金额 fmtYuan（元 →「X 万元 / N 元」）。缺失一律「—」。

/* ---------------------------- 异动哨兵 · 展示层 ----------------------------
 * 哨兵按「范围 × 指标」逐条报，一个渠道断签会同时报「新签」「新签金额」两条，
 * 平铺出来就是几十行同构文字。这里只做展示整理，不改判定：
 *   · 按范围（渠道 / 产品 / 整体）分组成卡片；
 *   · 同一指标的笔数与金额合并成一行（如「新签」+「新签金额」）；
 *   · 组内与组间按「持续偏离优先、偏离幅度次之」排序，最该看的在最上面。
 */
const SCOPE_TYPE_LABEL = { channel: '渠道', product: '产品', all: '整体' };
const metricBase = (m) => String(m || '').replace(/_(count|amount)$/, '');
const isAmountMetric = (m) => /_amount$/.test(String(m || ''));
const scopeTypeOf = (a) => (a.channel_id ? 'channel' : a.product_id ? 'product' : 'all');
// 排序分：持续偏离 > 单日突变；其次看持续天数、偏离幅度和金额体量 ——
// 一个大渠道断签 90 天，必须排在小渠道退款翻几倍之前。
const rowScore = (r) => {
  const a = r.main;
  const amt = Math.abs(Number((r.amount || (isAmountMetric(a.metric) ? a : null))?.baseline) || 0);
  return (a.kind === 'persistent' ? 1000 : 0)
    + Math.min(Math.abs(Number(a.pct_change) || 0), 300)
    + Math.min(Number(a.persist_days) || 0, 90) * 3
    + 50 * Math.log10(1 + amt);
};

function fmtMetricValue(metric, v) {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (isAmountMetric(metric)) return fmtYuan(n, { digits: 1 });
  return fmtAmount(Math.abs(n) >= 100 ? Math.round(n) : n, { digits: 1 });
}

function groupAnomalies(list) {
  const groups = new Map();
  for (const a of list) {
    const type = scopeTypeOf(a);
    const key = `${type}:${a.channel_id || a.product_id || a.scope}`;
    if (!groups.has(key)) groups.set(key, { key, type, scope: a.scope, rows: new Map() });
    const rows = groups.get(key).rows;
    const rk = `${metricBase(a.metric)}|${a.kind || 'spike'}`;
    if (!rows.has(rk)) rows.set(rk, { key: rk, count: null, amount: null });
    rows.get(rk)[isAmountMetric(a.metric) ? 'amount' : 'count'] = a;
  }
  const built = [...groups.values()].map((g) => {
    const persistentBases = new Set([...g.rows.keys()].filter((k) => k.endsWith('|persistent')).map((k) => k.split('|')[0]));
    const rows = [...g.rows.values()].filter((r) => !(r.key.endsWith('|spike') && persistentBases.has(r.key.split('|')[0]))).map((r) => {
      const main = r.count || r.amount;
      const label = r.count ? r.count.metric_label : String(r.amount.metric_label).replace(/金额$/, '');
      return { ...r, main, label };
    }).sort((x, y) => rowScore(y) - rowScore(x));
    return {
      ...g,
      rows,
      score: Math.max(...rows.map(rowScore)),
      longest: Math.max(0, ...rows.map((r) => Number(r.main.persist_days) || 0)),
    };
  });
  return clusterSameEvent(built).sort((a, b) => b.score - a.score || b.rows.length - a.rows.length);
}

/**
 * 「同一件事」合并：多个产品只有一条持续偏离、且指标与起始日都相同（典型是渠道断供后
 * 一串产品同日新签归零），合成一张卡，行标签换成产品名 —— 否则十几张一模一样的单行卡片。
 */
function clusterSameEvent(groups) {
  const buckets = new Map();
  const rest = [];
  for (const g of groups) {
    const r = g.rows[0];
    if (g.type === 'product' && g.rows.length === 1 && r.main.kind === 'persistent') {
      const k = `${metricBase(r.main.metric)}|${r.main.since}|${r.main.direction}`;
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(g);
    } else rest.push(g);
  }
  for (const [k, list] of buckets) {
    if (list.length < 3) { rest.push(...list); continue; }
    const first = list[0].rows[0];
    const rows = list.map((g) => ({ ...g.rows[0], key: g.key, label: g.scope }))
      .sort((x, y) => rowScore(y) - rowScore(x));
    rest.push({
      key: `cluster:${k}`,
      type: 'product',
      cluster: true,
      scope: `${list.length} 个产品${first.label}${first.main.direction === 'down' ? '持续走低' : '持续走高'}`,
      sub: `同自 ${first.main.since} 起，多为渠道断供的连带结果`,
      rows,
      score: Math.max(...list.map((g) => g.score)),
      longest: Math.max(...list.map((g) => g.longest)),
      members: list.length,
    });
  }
  return rest;
}

/** 当前值相对常态的位置条：中线 = 常态，满格 = 常态的 2 倍；归零时只剩一个空槽 */
function RatioBar({ value, baseline, bad }) {
  const v = Number(value) || 0;
  const b = Number(baseline) || 0;
  const ratio = b > 0 ? Math.max(0, Math.min(v / b, 2)) : (v > 0 ? 2 : 0);
  return (
    <div className="sn-bar" title={b > 0 ? `当前为常态的 ${Math.round((v / b) * 100)}%` : ''}>
      <i className={bad ? 'is-bad' : 'is-good'} style={{ width: `${(ratio / 2) * 100}%` }} />
      <b />
    </div>
  );
}

function AnomalyRow({ row }) {
  const a = row.main;
  const persistent = a.kind === 'persistent';
  const pct = Number(a.pct_change) || 0;
  const second = row.count && row.amount ? row.amount : null;
  const attribution = [...(a.by_channel || []), ...(a.by_product || [])].slice(0, 3);
  return (
    <div className="sn-row">
      <div className="sn-metric">{row.label}</div>
      <div className="sn-num">
        <span>{fmtMetricValue(a.metric, a.value)}</span>
        {second && <small>{fmtMetricValue(second.metric, second.value)}</small>}
      </div>
      <div className="sn-num sn-dim">
        <span>{fmtMetricValue(a.metric, a.baseline)}</span>
        {second && <small>{fmtMetricValue(second.metric, second.baseline)}</small>}
      </div>
      <div><span className={`sn-delta ${a.is_bad ? 'is-bad' : 'is-good'}`}>{pct > 0 ? '↑' : '↓'} {Math.round(Math.abs(pct))}%</span></div>
      <RatioBar value={a.value} baseline={a.baseline} bad={a.is_bad} />
      <div className="sn-when">
        {persistent
          ? <><b>{a.persist_days} 天</b><small>自 {String(a.since || '').slice(5)}</small></>
          : <><b>单日</b><small>对比 28 日中位</small></>}
      </div>
      {!!attribution.length && (
        <div className="sn-attr">
          主因
          {attribution.map((t) => (
            <span key={t.name}>{t.name} {t.delta > 0 ? '+' : ''}{fmtAmount(t.delta, { digits: 1 })}{t.share_pct != null ? ` · ${t.share_pct}%` : ''}</span>
          ))}
        </div>
      )}
    </div>
  );
}

function AnomalyGroup({ group }) {
  return (
    <div className="sn-card">
      <div className="sn-card-hd">
        <span className="sn-type">{SCOPE_TYPE_LABEL[group.type]}</span>
        <b className="sn-scope">{group.scope}</b>
        {group.sub && <span className="sn-sub">{group.sub}</span>}
        {group.longest >= 30 && <span className="sn-flag">长期 · {group.longest} 天</span>}
        <span className="sn-count">{group.rows.length} 项</span>
      </div>
      <div className="sn-head">
        <span>{group.cluster ? '产品' : '指标'}</span><span>当前</span><span>常态</span><span>变化</span><span>相对常态</span><span>持续</span>
      </div>
      {group.rows.map((r) => <AnomalyRow key={r.key} row={r} />)}
    </div>
  );
}

const GROUP_PAGE = 6;

function AnomalyBoard({ bad, good }) {
  const [filter, setFilter] = useState('all');
  const [showAll, setShowAll] = useState(false);
  const [showGood, setShowGood] = useState(false);
  const badGroups = useMemo(() => groupAnomalies(bad), [bad]);
  const goodGroups = useMemo(() => groupAnomalies(good), [good]);
  const counts = useMemo(() => {
    const c = { all: badGroups.length, channel: 0, product: 0, all_scope: 0 };
    badGroups.forEach((g) => { c[g.type === 'all' ? 'all_scope' : g.type] += 1; });
    return c;
  }, [badGroups]);
  const shown = badGroups.filter((g) => filter === 'all' || (filter === 'all_scope' ? g.type === 'all' : g.type === filter));
  const visible = showAll ? shown : shown.slice(0, GROUP_PAGE);

  return (
    <div>
      {!!badGroups.length && (
        <>
          <div className="sn-toolbar">
            <div className="section-title" style={{ margin: 0 }}>需要关注</div>
            <div className="sn-filter" role="tablist">
              {[['all', '全部'], ['all_scope', '整体'], ['channel', '渠道'], ['product', '产品']].filter(([k]) => k === 'all' || counts[k] > 0).map(([k, label]) => (
                <button key={k} type="button" role="tab" aria-selected={filter === k}
                  className={filter === k ? 'on' : ''} onClick={() => { setFilter(k); setShowAll(false); }}>
                  {label}<em>{counts[k]}</em>
                </button>
              ))}
            </div>
          </div>
          {visible.map((g) => <AnomalyGroup key={g.key} group={g} />)}
          {shown.length > GROUP_PAGE && (
            <button type="button" className="sn-more" onClick={() => setShowAll((v) => !v)}>
              {showAll ? '收起' : `展开其余 ${shown.length - GROUP_PAGE} 个范围`}
            </button>
          )}
        </>
      )}
      {!!goodGroups.length && (
        <div style={{ marginTop: 20 }}>
          <button type="button" className="sn-more sn-more-plain" onClick={() => setShowGood((v) => !v)}>
            {showGood ? '收起正向变化' : `正向变化 ${good.length} 项（${goodGroups.length} 个范围）· 展开`}
          </button>
          {showGood && goodGroups.map((g) => <AnomalyGroup key={g.key} group={g} />)}
        </div>
      )}
    </div>
  );
}

function SentinelSummary({ data, bad }) {
  const persistent = bad.filter((a) => a.kind === 'persistent');
  const groups = useMemo(() => groupAnomalies(bad), [bad]);
  const longest = persistent.reduce((m, a) => ((Number(a.persist_days) || 0) > (Number(m?.persist_days) || 0) ? a : m), null);
  const health = (data.blank_fields || []).length + (data.stale_channels || []).length;
  const redline = data.redline?.summary || {};
  const over = Number(redline.over) || 0;
  const near = Number(redline.near) || 0;
  const tiles = [
    { k: '需要关注', v: groups.length, n: `个范围 · 共 ${bad.length} 条异动`, tone: groups.length ? 'bad' : null },
    { k: '持续偏离', v: persistent.length, n: '已成趋势，非单日波动', tone: persistent.length ? 'bad' : null },
    { k: '最长偏离', v: longest ? `${longest.persist_days} 天` : '—', n: longest ? `${longest.scope} · ${longest.metric_label}` : '无' },
    { k: '红线', v: redline.total ? over + near : '—', n: redline.total ? `${over} 触线 · ${near} 临近` : '未录客诉，无法判断', tone: over ? 'bad' : null },
    { k: '数据健康', v: health ? `${health} 项` : '正常', n: health ? '有字段空白或断供' : '回传完整', tone: health ? 'warn' : null },
  ];
  return (
    <div className="sn-summary">
      {tiles.map((t) => (
        <div key={t.k} className={`sn-tile${t.tone ? ` is-${t.tone}` : ''}`}>
          <div className="sn-tile-k">{t.k}</div>
          <div className="sn-tile-v">{t.v}</div>
          <div className="sn-tile-n" title={t.n}>{t.n}</div>
        </div>
      ))}
    </div>
  );
}

function SentinelNotices({ data }) {
  const upcoming = data.upcoming_intel || [];
  const channels = data.redline?.channels || [];
  const healthCount = (data.blank_fields || []).length + (data.stale_channels || []).length;
  if (!upcoming.length && !channels.length && !healthCount) return null;
  const summary = [
    upcoming.length ? `生效倒计时 ${upcoming.length} 项` : null,
    healthCount ? `数据异常 ${healthCount} 项` : null,
    channels.length ? `客诉红线 ${channels.length} 个通道` : null,
  ].filter(Boolean).join(' · ');
  return (
    <BriefBar className="sn-notices" icon="sentinel" label="哨兵提示" summary={summary} title={`哨兵提示 · ${data.date}`}>
      {/* 生效倒计时：这个业务里唯一能提前知道的硬时间点，必须排在异动列表之前 —— */}
      {/* 异动是「已经发生」，倒计时是「还来得及准备」，后者更急。 */}
      {upcoming.length > 0 && (
        <div style={{ ...CARD, borderLeft: '3px solid var(--accent)', marginBottom: 'var(--sp-4)' }}>
          <div className="section-title" style={{ marginBottom: 'var(--sp-2)' }}>
            <LedgerIcon name="intel" style={{ marginRight: 'var(--sp-2)' }} />生效倒计时
          </div>
          {upcoming.map((it) => (
            <div key={it.id} style={{ display: 'flex', gap: 'var(--sp-2)', alignItems: 'baseline', flexWrap: 'wrap', paddingBlock: 'var(--sp-1)' }}>
              <Tag color={it.impact_level === 'high' ? 'var(--down)' : undefined}>{it.type_label}</Tag>
              <b style={{ flex: '1 1 12em', minWidth: 0 }}>{it.title}</b>
              <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700,
                color: it.days_left <= 3 ? 'var(--down)' : 'var(--ink)' }}>
                {it.days_left <= 0 ? '今日生效' : `${it.days_left} 天`}
              </span>
              <span style={DIM}>{it.effective_date}</span>
            </div>
          ))}
        </div>
      )}

      {healthCount > 0 && (
        <div className="sn-health">
          {(data.blank_fields || []).map((b) => (
            <div key={b.metric}>
              <span className="sn-dot is-warn" />
              <b>{b.metric_label}近 {b.days} 天没有数据</b>
              <span>
                {b.metric === 'complaint_ledger'
                  ? '红线距离与冲量成本都算不出来；到本页「客诉台账」录入（来自通道方通报或客服侧）。'
                  : '依赖它的分析无法开展。'}
              </span>
            </div>
          ))}
          {(data.stale_channels || []).map((s) => (
            <div key={s.channel}>
              <span className="sn-dot is-warn" />
              <b>{s.channel} 断供</b>
              <span>最后回传 {s.last_date || '从未'}{s.days != null ? `，已 ${s.days} 天` : ''}</span>
            </div>
          ))}
        </div>
      )}

      {channels.length > 0 && (
        <div style={{ marginBottom: 'var(--sp-4)' }}>
          <div className="section-title" style={{ marginBottom: 'var(--sp-2)' }}>
            客诉红线 · {data.redline.rolling_days} 日滚动
          </div>
          {channels.map((c) => {
            // 语义色：越线/临近/正在逼近都是风险(绿)，只有确认安全才是达成(红)。
            // 注意倒计时不能跟随 status 取色 —— 后端只在持续恶化时才给倒计时，
            // 它永远是风险信号，safe 状态下也必须是绿的，不能染成"好消息红"。
            const riskTone = 'var(--down)';
            const tone = c.status === 'over' || c.status === 'near' ? riskTone
              : c.status === 'safe' ? 'var(--up)' : 'var(--faint)';
            const label = {
              over: '已触线', near: '临近', safe: '安全',
              unknown: '数据不足', no_redline: '未配红线',
            }[c.status] || c.status;
            return (
              <div key={c.pay_channel_id} style={CARD}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 'var(--sp-2)', flexWrap: 'wrap' }}>
                  <b>{c.pay_channel}</b>
                  <span style={{ color: tone, fontWeight: 600 }}>{label}</span>
                  <span style={DIM}>
                    {c.rolling_rate_bp == null ? '客诉率未知' : `${c.rolling_rate_bp}‱`}
                    {c.redline_bp != null ? ` / 红线 ${c.redline_bp}‱` : ' / 未设红线'}
                  </span>
                  {c.days_to_redline != null && (
                    <span style={{ color: riskTone, fontWeight: 600 }}>
                      {c.days_to_redline === 0 ? '已在线上' : `按当前趋势约 ${c.days_to_redline} 天后触线`}
                    </span>
                  )}
                </div>
                <div style={{ ...DIM, fontSize: 'var(--fs-5)', marginTop: 'var(--sp-1)' }}>
                  {c.basis_note}
                  {c.window_complaints ? ` · 窗口内 ${fmtAmount(c.window_complaints, { digits: 3 })} 件` : ''}
                  {c.top_contributors?.length
                    ? ` · 主要来源：${c.top_contributors.map((t) => `${t.name} ${t.complaints}`).join('、')}` : ''}
                </div>
                {c.redline_action && (
                  <div style={{ ...FAINT, fontSize: 'var(--fs-5)', marginTop: 2 }}>触线处置：{c.redline_action}</div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </BriefBar>
  );
}

function SentinelPanel() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [date, setDate] = useState(dayjs().subtract(1, 'day'));
  const reqSeq = useRef(0);

  const load = async (d) => {
    const seq = ++reqSeq.current;
    setLoading(true); setLoadError(null);
    try {
      const res = await api.get(`/cps/sentinel?date=${d.format('YYYY-MM-DD')}`);
      if (seq !== reqSeq.current) return;      // 迟到的旧响应不许覆盖新结果
      if (res.code === 0) setData(res.data);
      else setLoadError(res.message || '检测失败');
    } catch (err) {
      if (seq !== reqSeq.current) return;
      // 风险哨兵在自己挂掉时显示"今日无异动"是最坏的失败模式，必须把错误摆在正文里
      setLoadError(notifyFetchError(err, '哨兵检测失败'));
      setData(null);
    } finally { if (seq === reqSeq.current) setLoading(false); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在挂载时按默认日期拉一次；之后由日期选择器的 onChange 触发
  useEffect(() => { load(date); }, []);

  const bad = useMemo(() => (data?.anomalies || []).filter((a) => a.is_bad), [data]);
  const good = useMemo(() => (data?.anomalies || []).filter((a) => !a.is_bad), [data]);

  return (
    <div>
      <div className="sn-top">
        <Space wrap>
          <DatePicker value={date} onChange={(d) => { if (d) { setDate(d); load(d); } }} allowClear={false}  className="ui-field"/>
          <Button icon={<LedgerIcon name="refresh" />} onClick={() => load(date)} loading={loading} className="ui-control">重新检测</Button>
        </Space>
        <span style={{ ...FAINT, fontSize: 'var(--fs-6)' }}>
          与每日 09:00 推送同一份结果 · 基线 {data?.baseline_days || 28} 天 · 中位数 + MAD 稳健判定
        </span>
      </div>

      {data && !data.no_data && <SentinelSummary data={data} bad={bad} />}

      {data?.no_data && (
        <Alert type="warning" showIcon style={{ marginBottom: 16 }}
          message={`${data.date} 全渠道零回传`}
          description={`无任何数据可检测。最后有数据的日期：${data.last_data_date || '无'}。若尚未到当日回传时点属正常，否则请核查上报链路。`} />
      )}

      {data && <SentinelNotices data={data} />}

      {loadError && (
        <Alert type="error" showIcon style={{ marginBottom: 16 }}
          message="哨兵没能跑出结果"
          description={`${loadError}。这不代表"今日无异动" —— 请重试或检查后端。`}
          action={<Button size="small" onClick={() => load(date)} className="ui-control">重试</Button>} />
      )}
      {loading && !data && <PageSkeleton variant="panel" />}
      {!loading && !loadError && data && !bad.length && !good.length && !data.no_data && (
        <EmptyState compact variant="inbox" title="今日无异动" reason="哨兵每天按渠道 × 产品扫一遍，有异动会列在这里。" />
      )}

      {data && <AnomalyBoard bad={bad} good={good} />}
    </div>
  );
}

/** 派生视图：数据源就是现有 CPS 日报，零录入。 */
function DerivedPanel({ kind, meta }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState(null);
  const seq = useRef(0);
  const [range, setRange] = useState([dayjs().subtract(29, 'day'), dayjs()]);
  // 投流维度补录:这四列(支付通道/消耗/冲量单/冲量成本)以前"待补"却没有任何写入口 ——
  // 能力审计 P0-2。走既有 PUT /cps/metrics/:id,后端只对内部角色放行这四个字段。
  const [enrichRow, setEnrichRow] = useState(null);
  const [enrichSaving, setEnrichSaving] = useState(false);
  const [enrichForm] = Form.useForm();
  const canEnrich = !!meta?.can_see_sensitive;

  // 真锁必须是 ref：state 锁同 tick 双击双双放行（同 TodayUpdateDrawer 的教训），
  // 补录重复提交会把台账行写乱。state 只驱动按钮 loading。
  const enrichLockRef = useRef(false);
  const saveEnrich = async (values) => {
    if (enrichLockRef.current || enrichSaving || !enrichRow) return;
    enrichLockRef.current = true;
    setEnrichSaving(true);
    try {
      // 专用 PATCH:只碰四列。绝不能走 PUT /cps/metrics/:id —— 那是整行重算语义,
      // 缺省字段会被当 0 重写,补录会把该行业务数字清零。
      await api.patch(`/cps/metrics/${enrichRow.id}/flow-dims`, {
        pay_channel_id: values.pay_channel_id ?? null,
        spend_amount: values.spend_amount ?? null,
        boost_order_count: values.boost_order_count ?? null,
        boost_cost: values.boost_cost ?? null,
      });
      message.success('已补录');
      setEnrichRow(null); enrichForm.resetFields();
      load(range);
    } catch (e) {
      message.error('补录失败: ' + (e?.message || e.message));
    } finally { enrichLockRef.current = false; setEnrichSaving(false); }
  };

  const load = async (r) => {
    const my = ++seq.current;
    setLoading(true); setErr(null);
    try {
      const qs = kind === 'renewal' ? ''
        : `?from=${r[0].format('YYYY-MM-DD')}&to=${r[1].format('YYYY-MM-DD')}`;
      const res = await api.get(`/cps/research-view/${kind === 'renewal' ? 'renewal' : kind}${qs}`);
      if (my !== seq.current) return;
      if (res.code === 0) setData(res.data); else setErr(res.message || '加载失败');
    } catch (e) {
      if (my !== seq.current) return;
      setErr(notifyFetchError(e, '加载失败')); setData(null);
    } finally { if (my === seq.current) setLoading(false); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 切表时按当前窗口重拉；窗口变化由选择器的 onChange 触发，load 每次渲染新建
  useEffect(() => { load(range); }, [kind]);

  const COLS = {
    'flow-daily': [
      { title: '日期', dataIndex: 'stat_date', width: 110 },
      { title: '渠道', dataIndex: 'channel_name' },
      { title: '产品', dataIndex: 'product_name' },
      { title: '新签', dataIndex: 'new_sign', align: 'right', render: (v) => fmtAmount(v, { digits: 3 }) },
      { title: '续费', dataIndex: 'renewal', align: 'right', render: (v) => fmtAmount(v, { digits: 3 }) },
      { title: '订单数', dataIndex: 'order_count', align: 'right', render: (v) => fmtAmount(v, { digits: 3 }) },
      { title: 'GMV', dataIndex: 'gmv_amount', align: 'right', render: (v) => fmtAmount(v) },
      { title: '实际到账', dataIndex: 'actual_amount', align: 'right', render: (v) => fmtAmount(v) },
      { title: '支付通道', dataIndex: 'pay_channel_name', render: (v) => v || <span style={FAINT}>待补</span> },
      { title: '投放消耗', dataIndex: 'spend_amount', align: 'right', render: (v) => (v == null ? <span style={FAINT}>待补</span> : fmtAmount(v)) },
      { title: '冲量单', dataIndex: 'boost_order_count', align: 'right', render: (v) => (v == null ? <span style={FAINT}>待补</span> : fmtAmount(v, { digits: 3 })) },
      { title: '冲量成本', dataIndex: 'boost_cost', align: 'right', render: (v) => (v == null ? <span style={FAINT}>待补</span> : fmtAmount(v)) },
      ...(canEnrich ? [{
        title: '', width: 70, fixed: 'right',
        render: (_, r) => (
          <Button type="link" size="small" onClick={() => {
            setEnrichRow(r);
            enrichForm.setFieldsValue({
              pay_channel_id: r.pay_channel_id ?? undefined,
              spend_amount: r.spend_amount ?? undefined,
              boost_order_count: r.boost_order_count ?? undefined,
              boost_cost: r.boost_cost ?? undefined,
            });
          }} className="ui-control">{r.enriched ? '改' : '补录'}</Button>
        ),
      }] : []),
    ],
    scorecard: [
      { title: '渠道', dataIndex: 'channel' },
      { title: '新签', dataIndex: 'new_sign', align: 'right', render: (v) => fmtAmount(v, { digits: 3 }) },
      { title: '续费', dataIndex: 'renewal', align: 'right', render: (v) => fmtAmount(v, { digits: 3 }) },
      { title: '续签比', dataIndex: 'renew_ratio', align: 'right', render: (v) => (v == null ? '—' : v) },
      { title: '退款率', dataIndex: 'refund_rate_pct', align: 'right', render: (v) => (v == null ? '—' : `${v}%`) },
      { title: '解约率', dataIndex: 'terminate_rate_pct', align: 'right', render: (v) => (v == null ? '—' : `${v}%`) },
      { title: '客诉', dataIndex: 'complaint_count', align: 'right', render: (v) => (v == null ? <span style={FAINT}>未录</span> : fmtAmount(v, { digits: 3 })) },
      { title: 'GMV', dataIndex: 'gmv_amount', align: 'right', render: (v) => fmtAmount(v) },
      { title: '回款率', dataIndex: 'collect_rate_pct', align: 'right', render: (v) => (v == null ? '—' : `${v}%`) },
      { title: '回传覆盖', dataIndex: 'report_coverage_pct', align: 'right', render: (v) => (v == null ? '—' : `${v}%`) },
    ],
    renewal: [
      { title: '月份', dataIndex: 'month', width: 100 },
      { title: '新签', dataIndex: 'new_sign', align: 'right', render: (v) => fmtAmount(v, { digits: 3 }) },
      { title: '续费', dataIndex: 'renewal', align: 'right', render: (v) => fmtAmount(v, { digits: 3 }) },
      { title: '续费金额', dataIndex: 'renewal_amount', align: 'right', render: (v) => fmtAmount(v) },
      { title: '续费退款', dataIndex: 'renewal_refund', align: 'right', render: (v) => fmtAmount(v, { digits: 3 }) },
      { title: '解约', dataIndex: 'terminate', align: 'right', render: (v) => fmtAmount(v, { digits: 3 }) },
      { title: '续费/新签', dataIndex: 'renew_to_new', align: 'right', render: (v) => (v == null ? '—' : v) },
      { title: '新签最多的渠道', dataIndex: 'top_channel', render: (v) => v || '—' },
    ],
  };
  const rows = kind === 'scorecard' ? (data?.channels || [])
    : kind === 'renewal' ? (data?.months || []) : (data?.rows || []);

  return (
    <div>
      <Space style={{ marginBottom: 12 }} wrap>
        {kind !== 'renewal' && (
          <DatePicker.RangePicker value={range} allowClear={false}
            onChange={(r) => { if (r && r[0] && r[1]) { setRange(r); load(r); } }}  className="ui-field"/>
        )}
        <Button icon={<LedgerIcon name="refresh" />} onClick={() => load(range)} loading={loading} className="ui-control">刷新</Button>
        {data?.note && <span style={{ ...DIM, fontSize: 'var(--fs-5)' }}>{data.note}</span>}
      </Space>
      {err && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }} message="没加载出来" description={err}
          action={<Button size="small" onClick={() => load(range)} className="ui-control">重试</Button>} />
      )}
      {kind === 'flow-daily' && data && (
        <div style={{ ...DIM, fontSize: 'var(--fs-5)', marginBottom: 8 }}>
          共 {fmtAmount(data.total, { digits: 3 })} 行现有日报数据；其中 {fmtAmount(data.enriched, { digits: 3 })} 行（{data.coverage_pct}%）已补录投流维度。
          订单数与 GMV 直接来自日报，不需要重录；只需按需补「支付通道 / 投放消耗 / 冲量」三项。
        </div>
      )}
      {/* rowKey 不能收 index：antd 已弃用且行序变化时会错位。三种视图各有天然主键。 */}
      <Table dataSource={rows} columns={COLS[kind]}
        rowKey={(r) => r.id ?? r.channel_id ?? r.month}
        loading={loading} size="small" scroll={{ x: 'max-content' }}
        pagination={kind === 'flow-daily' ? { pageSize: 20, showSizeChanger: false } : false}
        locale={{ emptyText: loading ? ' ' : err ? <EmptyState compact variant="error" title="没能加载出来" reason={`${err}（不是没有数据）`} /> : <EmptyState compact variant="data" title="窗口内没有数据" reason="换个时间窗口，或先在「明细数据」导入日报。" /> }}  className="ui-table"/>
      {kind === 'flow-daily' && (
        <SurfaceModal forceRender title={enrichRow ? `补录投流维度 · ${enrichRow.stat_date} · ${enrichRow.channel_name} · ${enrichRow.product_name}` : ''}
          open={!!enrichRow} onCancel={() => setEnrichRow(null)} onOk={() => enrichForm.submit()}
          confirmLoading={enrichSaving} maskClosable={!enrichSaving} width={480} destroyOnHidden>
          <Form form={enrichForm} layout="vertical" onFinish={saveEnrich} preserve={false} className="ui-form">
            <Form.Item name="pay_channel_id" label="支付通道" extra="红线按通道考核;不填该行不进通道级分母">
              <Select allowClear options={(meta?.pay_channels || []).map((p) => ({ value: p.id, label: p.name }))}  className="ui-field"/>
            </Form.Item>
            <Form.Item name="spend_amount" label="投放消耗（元）" extra="渠道垫付;用于回本估算,拿不到留空">
              <InputNumber style={{ width: '100%' }} min={0}  className="ui-field"/>
            </Form.Item>
            <Form.Item name="boost_order_count" label="冲量单数" extra="与自然单严格分列">
              <InputNumber style={{ width: '100%' }} min={0}  className="ui-field"/>
            </Form.Item>
            <Form.Item name="boost_cost" label="冲量成本（元）" extra="从我方留成里直接扣的利润减项">
              <InputNumber style={{ width: '100%' }} min={0}  className="ui-field"/>
            </Form.Item>
          </Form>
        </SurfaceModal>
      )}
    </div>
  );
}

function LedgerPanel({ resource, meta, onReload }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  // 服务端对这些台账没有去重：写入慢时多点几次「确定」就会多落几条。
  // 客诉台账尤其要命 —— 重复行会抬高滚动客诉率，算出假触线，真金白银去买冲量单对冲。
  const [saving, setSaving] = useState(false);
  const [listError, setListError] = useState(null);
  const [form] = Form.useForm();

  const load = async () => {
    setLoading(true); setListError(null);
    try {
      const res = await api.get(`/cps/research/${resource}?pageSize=500`);
      if (res.code === 0) setRows(res.data || []);
      else setListError(res.message || '加载失败');
    } catch (err) {
      // 失败时若照常渲染空表格，"接口挂了"和"台账本来就空"看起来一模一样
      setListError(notifyFetchError(err, '加载失败'));
      setRows([]);
    } finally { setLoading(false); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- load 每次渲染新建，只按台账类型重拉
  useEffect(() => { load(); }, [resource]);

  const chName = useMemo(() => new Map((meta?.channels || []).map((c) => [c.id, c.name])), [meta]);
  const prName = useMemo(() => new Map((meta?.products || []).map((p) => [p.id, p.name])), [meta]);
  const pcName = useMemo(() => new Map((meta?.pay_channels || []).map((p) => [p.id, p.name])), [meta]);
  const canWrite = !!meta?.can_write;
  const canSee = !!meta?.can_see_sensitive;

  // 真锁必须是 ref：state 锁同 tick 双击双双放行。台账（尤其客诉）重复行会抬高
  // 滚动客诉率、算出假触线，真金白银去买冲量单对冲——这里不能省。
  const submitLockRef = useRef(false);
  const submit = async (values) => {
    if (submitLockRef.current || saving) return;
    submitLockRef.current = true;
    setSaving(true);
    const payload = { ...values };
    ['stat_date', 'happened_at', 'effective_date', 'period_start', 'period_end', 'received_at', 'cooperate_since'].forEach((k) => {
      if (payload[k] && dayjs.isDayjs(payload[k])) payload[k] = payload[k].format('YYYY-MM-DD');
    });
    if (payload.cohort_month && dayjs.isDayjs(payload.cohort_month)) payload.cohort_month = payload.cohort_month.format('YYYY-MM');
    try {
      if (editing) await api.put(`/cps/research/${resource}/${editing.id}`, payload);
      else await api.post(`/cps/research/${resource}`, payload);
      message.success(editing ? '已更新' : '已保存');
      setOpen(false); setEditing(null); form.resetFields();
      load(); onReload?.();
    } catch (err) {
      message.error('保存失败: ' + (err?.message || err.message));
    } finally { submitLockRef.current = false; setSaving(false); }
  };

  const del = (row) => Modal.confirm({
    title: '确认删除这条记录？',
    content: '删除后不可恢复，但会留在审计日志里。',
    okText: '删除', cancelText: '取消',
    onOk: async () => {
      try { await api.delete(`/cps/research/${resource}/${row.id}`); message.success('已删除'); load(); }
      catch (err) { message.error('删除失败: ' + (err?.message || err.message)); }
    },
  });

  const masked = <Tooltip title="冲量、消耗、留成比例等成本数据仅管理员与指定负责人可见"><span style={DIM}>···</span></Tooltip>;

  const COLUMNS = {
    complaints: [
      { title: '日期', dataIndex: 'stat_date', width: 110 },
      { title: '支付通道', dataIndex: 'pay_channel_id', render: (v) => pcName.get(v) || '—' },
      { title: '客诉数', dataIndex: 'complaint_count', align: 'right', render: (v) => fmtAmount(v, { digits: 3 }) },
      { title: '已处理', dataIndex: 'handled_count', align: 'right', render: (v) => fmtAmount(v, { digits: 3 }) },
      {
        title: '官方客诉率',
        dataIndex: 'official_rate_bp',
        align: 'right',
        render: (v) => (v == null ? <span style={DIM}>—</span> : `${v} ‱`),
      },
      { title: '分母(订单数)', dataIndex: 'base_order_count', align: 'right', render: (v) => fmtAmount(v, { digits: 3 }) },
      { title: '来源', dataIndex: 'source', width: 110, render: (v) => <Tag>{COMPLAINT_SOURCES.find((x) => x.value === v)?.label || v}</Tag> },
      { title: '归因渠道', dataIndex: 'channel_id', render: (v) => chName.get(v) || <span style={DIM}>未归因</span> },
      { title: '产品', dataIndex: 'product_id', render: (v) => prName.get(v) || '—' },
      { title: '录入', dataIndex: 'recorder_name', width: 90, render: (v) => v || '—' },
      { title: '备注', dataIndex: 'remark', render: (v) => (v ? <span className="cell-clip" title={v}>{v}</span> : '—') },
    ],
    'pay-channels': [
      { title: '通道', dataIndex: 'name' },
      { title: '类型', dataIndex: 'channel_type', render: (v) => v || '—' },
      { title: '结算周期', dataIndex: 'settle_cycle', render: (v) => v || '—' },
      { title: '客诉红线', dataIndex: 'complaint_redline_bp', align: 'right', render: (v) => (v == null ? '—' : `${v} ‱`) },
      { title: '通道费率', dataIndex: 'fee_rate', align: 'right', render: (v, r) => (r._masked ? masked : (v == null ? '—' : `${(v * 100).toFixed(3)}%`)) },
      {
        title: '我方留成',
        dataIndex: 'our_share_rate',
        align: 'right',
        render: (v, r) => {
          if (r._masked) return masked;
          const rate = v ?? meta?.default_our_share;
          return rate == null ? <span style={DIM}>—</span> : `${(rate * 100).toFixed(0)}%`;
        },
      },
      { title: '触线处置', dataIndex: 'redline_action', render: (v) => (v ? <span className="cell-clip" title={v}>{v}</span> : '—') },
      { title: '状态', dataIndex: 'status', width: 80, render: (v) => <Tag>{v === 'active' ? '启用' : '停用'}</Tag> },
    ],
    intel: [
      { title: '日期', dataIndex: 'happened_at', width: 110 },
      { title: '类型', dataIndex: 'intel_type', width: 100, render: (v) => <Tag>{INTEL_TYPES.find((t) => t.value === v)?.label || v}</Tag> },
      { title: '标题', dataIndex: 'title', render: (v) => (v ? <span className="cell-clip cell-clip-wide" title={v}>{v}</span> : '—') },
      { title: '关联通道', dataIndex: 'pay_channel_id', render: (v) => pcName.get(v) || '—' },
      { title: '关联渠道', dataIndex: 'channel_id', render: (v) => chName.get(v) || '—' },
      {
        title: '影响',
        dataIndex: 'impact_level',
        width: 80,
        // 高影响=风险。与全站浅底标签同一约定：语义靠底色与边框，文字走墨色 ——
        // 风险绿直接当文字压在同色系淡底上，深色主题只有 3.98:1（AA 要 4.5）。
        render: (v) => (v === 'high'
          ? <Tag style={{ color: 'var(--ink)', background: 'var(--downWash)', borderColor: 'var(--downSoft)' }}>高</Tag>
          : <Tag>{{ medium: '中', low: '低' }[v] || v}</Tag>),
      },
      { title: '生效日', dataIndex: 'effective_date', render: (v) => v || '—' },
      { title: '录入', dataIndex: 'author_name', width: 90, render: (v) => v || '—' },
    ],
  };

  const FIELDS = {
    complaints: (
      <>
        {/* 禁选未来：手滑把 2026 敲成 2027 的行会安静潜伏到明年才进滚动窗口，
            届时既算不进当期客诉率、又无从追溯。服务端也拒，这里只是少一次白填。 */}
        <Form.Item name="stat_date" label="客诉日期" rules={[{ required: true, message: '请选择日期' }]}>
          <DatePicker style={{ width: '100%' }} disabledDate={(d) => d && d.isAfter(dayjs(), 'day')}  className="ui-field"/>
        </Form.Item>
        <Form.Item name="pay_channel_id" label="支付通道" rules={[{ required: true, message: '必须指定支付通道' }]}
          extra="红线是按支付通道考核的，不填这一项就算不出红线距离">
          <Select showSearch optionFilterProp="label" options={(meta?.pay_channels || []).map((p) => ({ value: p.id, label: p.name }))}  className="ui-field"/>
        </Form.Item>
        <Form.Item name="complaint_count" label="客诉数" rules={[{ required: true, message: '请填客诉数' }]}><InputNumber style={{ width: '100%' }} min={0}  className="ui-field"/></Form.Item>
        <Form.Item name="source" label="数据来源" initialValue="channel_official"
          extra="通道方通报的口径最权威，红线判定优先采用它给的官方客诉率">
          <Select options={COMPLAINT_SOURCES}  className="ui-field"/>
        </Form.Item>
        <Form.Item name="official_rate_bp" label="官方客诉率（万分比）"
          extra="通道方直接给了比率就填这里；填了就以它为准，不再用我们自己的分母去算">
          <InputNumber style={{ width: '100%' }} min={0} step={0.01}  className="ui-field"/>
        </Form.Item>
        <Form.Item name="base_order_count" label="分母：当期订单数"
          extra="留空则自动回落到投流日表、再回落到日指标表的订单数，并在结果里标明用了哪一层">
          <InputNumber style={{ width: '100%' }} min={0}  className="ui-field"/>
        </Form.Item>
        <Form.Item name="handled_count" label="已处理/已消解"><InputNumber style={{ width: '100%' }} min={0}  className="ui-field"/></Form.Item>
        <Form.Item name="channel_id" label="归因渠道服务商" extra="这批客诉是谁的量带来的；用于把对冲成本追到源头">
          <Select allowClear options={(meta?.channels || []).map((c) => ({ value: c.id, label: c.name }))}  className="ui-field"/>
        </Form.Item>
        <Form.Item name="product_id" label="产品"><Select allowClear showSearch optionFilterProp="label" options={(meta?.products || []).map((p) => ({ value: p.id, label: p.name }))}  className="ui-field"/></Form.Item>
        <Form.Item name="remark" label="备注"><Input.TextArea rows={2} placeholder="如：通道方本周通报口径、集中投诉的原因"  className="ui-field"/></Form.Item>
      </>
    ),
    'pay-channels': (
      <>
        <Form.Item name="code" label="编码" rules={[{ required: true, message: '请填编码' }]}><Input placeholder="如 alipay / wechat / unionpay"  className="ui-field"/></Form.Item>
        <Form.Item name="name" label="通道名称" rules={[{ required: true, message: '请填名称' }]}><Input placeholder="如 支付宝代扣"  className="ui-field"/></Form.Item>
        <Form.Item name="channel_type" label="类型"><Select allowClear options={['代扣', '主扫', '话费', '其他'].map((v) => ({ value: v, label: v }))}  className="ui-field"/></Form.Item>
        <Form.Item name="settle_cycle" label="结算周期"><Select allowClear options={['T+1', 'T+7', '月结', '其他'].map((v) => ({ value: v, label: v }))}  className="ui-field"/></Form.Item>
        <Form.Item name="complaint_redline_bp" label="客诉红线（万分比）" extra="如填 3 表示万分之三；到线即触发补充订单对冲"><InputNumber style={{ width: '100%' }} min={0} step={0.1}  className="ui-field"/></Form.Item>
        {canSee && <Form.Item name="fee_rate" label="通道费率" extra="小数，如 0.006 表示 0.6%"><InputNumber style={{ width: '100%' }} min={0} step={0.0001}  className="ui-field"/></Form.Item>}
        {canSee && <Form.Item name="our_share_rate" label="我方留成比例" extra={`小数；留空取全局默认 ${((meta?.default_our_share || 0.3) * 100).toFixed(0)}%`}><InputNumber style={{ width: '100%' }} min={0} max={1} step={0.01}  className="ui-field"/></Form.Item>}
        <Form.Item name="redline_action" label="触线处置" extra="当前无处罚机制，触线即买入无客诉订单对冲，据实记录"><Input.TextArea rows={2}  className="ui-field"/></Form.Item>
        <Form.Item name="status" label="状态" initialValue="active"><Select options={[{ value: 'active', label: '启用' }, { value: 'inactive', label: '停用' }]}  className="ui-field"/></Form.Item>
      </>
    ),
    intel: (
      <>
        <Form.Item name="happened_at" label="日期" rules={[{ required: true, message: '请选择日期' }]}><DatePicker style={{ width: '100%' }}  className="ui-field"/></Form.Item>
        <Form.Item name="intel_type" label="类型" rules={[{ required: true, message: '请选择类型' }]}><Select options={INTEL_TYPES}  className="ui-field"/></Form.Item>
        <Form.Item name="title" label="标题" rules={[{ required: true, message: '请填标题' }]}><Input placeholder="一句话说清是什么事"  className="ui-field"/></Form.Item>
        <Form.Item name="content" label="内容"><Input.TextArea rows={4}  className="ui-field"/></Form.Item>
        <Form.Item name="pay_channel_id" label="关联支付通道"><Select allowClear options={(meta?.pay_channels || []).map((p) => ({ value: p.id, label: p.name }))}  className="ui-field"/></Form.Item>
        <Form.Item name="channel_id" label="关联渠道"><Select allowClear options={(meta?.channels || []).map((c) => ({ value: c.id, label: c.name }))}  className="ui-field"/></Form.Item>
        <Form.Item name="impact_level" label="影响级别" initialValue="medium" extra="选「高」会立即推送，不等日报"><Select options={[{ value: 'high', label: '高' }, { value: 'medium', label: '中' }, { value: 'low', label: '低' }]}  className="ui-field"/></Form.Item>
        <Form.Item name="effective_date" label="生效日" extra="政策类填了会在生效前提醒重估"><DatePicker style={{ width: '100%' }}  className="ui-field"/></Form.Item>
        <Form.Item name="source_url" label="来源链接"><Input placeholder="https://"  className="ui-field"/></Form.Item>
      </>
    ),
  };

  // 正文/备注/链接这类长文本不适合塞进列，但只写不读等于没记 ——
  // 情报流的价值全在正文，纯 cps.read 账号原本永远看不到它。
  const EXPANDABLE = {
    intel: {
      rowExpandable: (r) => !!(r.content || r.source_url),
      expandedRowRender: (r) => (
        <div style={{ padding: '4px 8px' }}>
          {r.content && <div style={{ whiteSpace: 'pre-wrap', fontSize: 'var(--fs-5)' }}>{r.content}</div>}
          {r.source_url && (
            <div style={{ marginTop: 6, fontSize: 'var(--fs-5)' }}>
              来源：{/^https?:\/\//i.test(String(r.source_url)) ? <a href={r.source_url} target="_blank" rel="noreferrer noopener">{r.source_url}</a> : <span>{r.source_url}</span>}
            </div>
          )}
        </div>
      ),
    },
    complaints: {
      rowExpandable: (r) => !!r.remark,
      expandedRowRender: (r) => <div style={{ padding: '4px 8px', fontSize: 'var(--fs-5)' }}>{r.remark}</div>,
    },
  };

  const cols = [...(COLUMNS[resource] || [])];
  if (canWrite) {
    cols.push({
      title: '操作', width: 100, fixed: 'right',
      render: (_, r) => (
        <Space size={4}>
          <Button type="text" size="small" aria-label="编辑这一行" title="编辑" icon={<LedgerIcon name="edit" />} onClick={() => {
            setEditing(r);
            const v = { ...r };
            ['stat_date', 'happened_at', 'effective_date', 'period_start', 'period_end', 'received_at', 'cooperate_since'].forEach((k) => { if (v[k]) v[k] = dayjs(v[k]); });
            if (v.cohort_month) v.cohort_month = dayjs(v.cohort_month, 'YYYY-MM');
            setOpen(true);
            // 必须先挂载 Form 再写值，否则首次点编辑会告警 useForm 未连接到任何 Form
            setTimeout(() => form.setFieldsValue(v), 0);
          }}  className="ui-control"/>
          <Button type="text" size="small" danger aria-label="删除这一行" title="删除" icon={<LedgerIcon name="trash" />} onClick={() => del(r)}  className="ui-control"/>
        </Space>
      ),
    });
  }

  return (
    <div>
      <Space style={{ marginBottom: 12 }}>
        {canWrite && (
          <Button type="primary" icon={<LedgerIcon name="plus" />} onClick={() => { setEditing(null); form.resetFields(); setOpen(true); }} className="ui-control">
            新增{RES[resource]}
          </Button>
        )}
        <Button icon={<LedgerIcon name="refresh" />} onClick={load} loading={loading} className="ui-control">刷新</Button>
        {meta && !canSee && <span style={{ ...DIM, fontSize: 'var(--fs-5)' }}>成本类数据（消耗、冲量、留成比例）对当前账号不可见</span>}
        {!meta && <span style={{ ...DIM, fontSize: 'var(--fs-5)' }}>基础信息加载中…</span>}
      </Space>
      <Table
        dataSource={rows} columns={cols} rowKey="id" loading={loading}
        size="small" scroll={{ x: 'max-content' }} pagination={{ pageSize: 20, showSizeChanger: false }}
        expandable={EXPANDABLE[resource]}
        locale={{ emptyText: listError
          ? <EmptyState compact variant="error" title="台账没能加载出来" reason={`${listError}（不是台账为空）`} />
          : <EmptyState compact variant="inbox" title={`还没有${RES[resource]}数据`} reason={`有录入权限时可点「新增${RES[resource]}」录入。`} /> }}
       className="ui-table"/>
      <SurfaceModal
        title={`${editing ? '编辑' : '新增'}${RES[resource]}`}
        open={open} onCancel={() => { setOpen(false); setEditing(null); }}
        onOk={() => form.submit()} width={560} destroyOnHidden
        confirmLoading={saving} maskClosable={!saving}
      >
        <Form form={form} layout="vertical" onFinish={submit} preserve={false} className="ui-form">
          {FIELDS[resource]}
        </Form>
      </SurfaceModal>
    </div>
  );
}


/**
 * 研究台速览 —— 三七留成环 + 三个事实
 * 只在有权看成本数据时出现（渠道与无权账号连请求都不发，403 也不当错误弹）。
 * 口径措辞必须与后端 basis 对齐：现在是按默认比例推算，不是结算确认的数字。
 */
function ShareBrief({ canSee }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    if (!canSee) return;
    let alive = true;
    api.get('/cps/research-view/economics')
      .then((res) => { if (!alive) return; if (res.code === 0) setD(res.data); else setErr(res.message); })
      .catch((e) => { if (alive) setErr(e?.message || '加载失败'); });
    return () => { alive = false; };
  }, [canSee]);

  if (!canSee) return null;
  if (err) return <Alert type="warning" showIcon style={{ marginBottom: 16 }} message="留成速览没加载出来" description={`${err}。下方台账不受影响。`} />;
  if (!d) return null;
  if (!d.has_data) {
    return <Alert type="info" showIcon style={{ marginBottom: 16 }} message="近 90 天没有日报数据，留成速览无法计算" />;
  }

  const noBoost = d.coverage.boost_cost === 0;
  return (
    <div className="res-brief">
      <ShareRing
        ourPct={d.default_share * 100}
        erosionPct={d.erosion_pct}
        centerValue={`${d.effective_share_pct}%`}
        centerLabel="有效留成率"
        footNote={<>近 90 天 · 我方净留成 <b>{fmtYuan(d.our_share_net, { digits: 0 })}</b></>}
        size={144}
      />
      <div className="res-brief-facts">
        <div>
          <div className="res-fact-k">实收金额</div>
          <div className="res-fact-v">{fmtYuan(d.gross_receipt, { digits: 0 })}</div>
          <div className="res-fact-n">GMV {fmtYuan(d.gmv, { digits: 0 })}</div>
        </div>
        <div>
          <div className="res-fact-k">我方留成（名义 30%）</div>
          <div className="res-fact-v" style={{ color: 'var(--up)' }}>{fmtYuan(d.our_share_gross, { digits: 0 })}</div>
          <div className="res-fact-n">不垫投放，首单即盈利</div>
        </div>
        <div>
          <div className="res-fact-k">渠道分成</div>
          <div className="res-fact-v">{fmtYuan(d.channel_share, { digits: 0 })}</div>
          <div className="res-fact-n">自垫投放，靠续费回本</div>
        </div>
        <div>
          <div className="res-fact-k">冲量成本侵蚀</div>
          <div className="res-fact-v" style={{ color: noBoost ? 'var(--faint)' : 'var(--down)' }}>
            {noBoost ? '未录入' : `${d.erosion_pct}%`}
          </div>
          <div className="res-fact-n">
            {noBoost ? `${d.coverage.total_rows} 行日报都没填冲量成本` : `${fmtYuan(d.boost_cost, { digits: 0 })} · ${d.boost_orders} 单`}
          </div>
        </div>
      </div>
      <div className="res-brief-note">
        <LedgerIcon name="share" style={{ marginRight: 6, color: 'var(--faint)' }} />
        留成按默认比例 {(d.default_share * 100).toFixed(0)}% 推算（结算台账尚未启用，这不是对账确认的数字）。
        {noBoost && ' 冲量成本一栏为空时，环上不会出现侵蚀缺口——这代表「没录」，不代表「没花」。'}
      </div>
    </div>
  );
}

export default function CpsResearchTab() {
  const [meta, setMeta] = useState(null);
  const [metaErr, setMetaErr] = useState(null);
  const loadMeta = async () => {
    setMetaErr(null);
    try {
      const res = await api.get('/cps/research/meta');
      if (res.code === 0) setMeta(res.data);
      else setMetaErr(res.message || '加载失败');
    } catch (err) {
      // meta 拿不到时不能装作"你没权限"：那会给超管显示一句错误的权限声明，
      // 而且整个研究台会永久只读且没有重试入口。
      setMetaErr(notifyFetchError(err, '加载基础信息失败'));
    }
  };
  useEffect(() => { loadMeta(); }, []);

  const items = [
    { key: 'sentinel', label: <span><LedgerIcon name="sentinel" /> 异动哨兵</span>, children: <SentinelPanel /> },
    // 下面三个直接读现有 CPS 日报，零录入
    { key: 'flow-daily', label: <span><LedgerIcon name="boost" /> 投流日表</span>, children: <DerivedPanel kind="flow-daily" meta={meta} /> },
    { key: 'scorecard', label: <span><LedgerIcon name="scorecard" /> 渠道记分卡</span>, children: <DerivedPanel kind="scorecard" meta={meta} /> },
    { key: 'renewal', label: <span><LedgerIcon name="share" /> 续费概览</span>, children: <DerivedPanel kind="renewal" meta={meta} /> },
    // 下面三本是现有表放不下、需要手工录的
    ...Object.keys(RES).map((k) => ({
      key: k,
      label: <span><LedgerIcon name={{ complaints: 'complaint', 'pay-channels': 'payChannel', intel: 'intel' }[k]} /> {RES[k]}</span>,
      children: <LedgerPanel resource={k} meta={meta} onReload={loadMeta} />,
    })),
  ];
  return (
    <>
      {metaErr && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }}
          message="基础信息没加载出来"
          description={`${metaErr}。下拉选项与可写判定都依赖它，请重试。`}
          action={<Button size="small" onClick={loadMeta} className="ui-control">重试</Button>} />
      )}
      <ShareBrief canSee={!!meta?.can_see_sensitive} />
      <Tabs items={items} defaultActiveKey="sentinel" className="ui-tabs research-tabs"/>
    </>
  );
}
