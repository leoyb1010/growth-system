import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Row, Col, Button, Tag, Tooltip, Slider, Table, Select, DatePicker, Input, Form, Space, Alert, message } from 'antd';
import dayjs from 'dayjs';
import SurfaceModal from '../ui/SurfaceModal';
import MetricBand from '../ui/MetricBand';
import LedgerIcon from '../ui/LedgerIcon';
import PageSkeleton from '../ui/PageSkeleton';
import EmptyState from '../EmptyState';
import { warRoomApi } from '../../services/cpsWarRoomService';
import { notifyFetchError } from '../../utils/constants';
import { fmtYuan, fmtSignedYuan, fmtCount, fmtPct, isMissing } from '../../utils/format';

/**
 * 今日作战室（CPS 活系统一期，2026-11-06）
 * ------------------------------------------------------------------
 * 每天 09:00 的分析员段把模型、哨兵、情报与事项综合一遍，这一页是它的落点：
 * KPI 条 → 今日简报 → 问题 / 机会 / 需要你判断的 → 情景小工具 → 事项台账 → 投喂框。
 *
 * 口径约定（与全站一致）：达成/增收 = 红（--up），风险/减收 = 绿（--down）；缺失一律「—」。
 * 影响金额全部来自后端计算器（cpsImpactCalculator），这里只展示、不做任何金额计算。
 * 只对内部经营角色挂载（CpsPage 里判 cps.write）；接口层另有 403 兜底。
 */

const DIM = { color: 'var(--dim)' };
const FAINT = { color: 'var(--faint)' };
const CARD = { background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 'var(--r-card)', padding: '12px 16px', marginBottom: 12 };
const SMALL = { fontSize: 'var(--fs-5)' };

const PRIORITY_TAG = {
  P0: { color: 'var(--down)', label: 'P0' },
  P1: { color: 'var(--downSoft)', label: 'P1' },
  P2: { color: 'var(--graphite)', label: 'P2' },
};
const ACTION_STATUS = [
  { value: 'open', label: '待处理' },
  { value: 'doing', label: '处理中' },
  { value: 'done', label: '已完成' },
  { value: 'dropped', label: '已放弃' },
];
const INTEL_TYPES = [
  { value: 'pay_policy', label: '通道政策' },
  { value: 'provider_news', label: '渠道动态' },
  { value: 'industry', label: '行业动态' },
  { value: 'postmortem', label: '事件复盘' },
];
const LEVELS = [{ value: 'high', label: '高（录入即推送）' }, { value: 'medium', label: '中' }, { value: 'low', label: '低' }];
const CONF_LABEL = { high: '高', medium: '中', low: '低' };

const toneOf = (v) => (isMissing(v) || Number(v) === 0 ? 'var(--faint)' : Number(v) > 0 ? 'var(--up)' : 'var(--down)');
const wanNum = (v) => (isMissing(v) ? null : Number(v) / 10000);

/* ------------------------------ 洞察条目 ------------------------------ */

function InsightItem({ item, onConvert, onDismiss }) {
  const p = PRIORITY_TAG[item.priority] || PRIORITY_TAG.P2;
  return (
    <div style={CARD} data-testid="wr-insight">
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <Tag color={p.color}>{p.label}</Tag>
        <b style={{ flex: 1, minWidth: 0 }}>{item.title}</b>
        {item.seen_days > 1 && <span style={{ ...FAINT, ...SMALL }}>已持续 {item.seen_days} 天</span>}
        {item.source === 'rule' && <Tooltip title="规则候选（AI 未改写或未生成）"><span style={{ ...FAINT, ...SMALL }}>规则</span></Tooltip>}
      </div>
      {item.evidence && <div style={{ ...DIM, ...SMALL, marginTop: 6 }}>{item.evidence}</div>}
      <div style={{ ...SMALL, marginTop: 6 }}>
        {isMissing(item.impact_amount) ? (
          <span style={FAINT}>{item.impact_basis || '未量化'}</span>
        ) : (
          <Tooltip title={item.impact_basis}>
            <span>影响 <b style={{ color: toneOf(item.impact_amount), fontFamily: 'var(--font-mono)' }}>{fmtSignedYuan(item.impact_amount)}</b>
              {item.impact_month ? <span style={DIM}>（{item.impact_month} 月实收）</span> : null}
              <span style={{ ...FAINT, marginLeft: 4 }}>· 模型计算</span>
            </span>
          </Tooltip>
        )}
      </div>
      {item.suggested_action && <div style={{ ...SMALL, marginTop: 4 }}>下一步：{item.suggested_action}</div>}
      <Space size={8} style={{ marginTop: 8 }} wrap>
        {item.status === 'converted'
          ? <span style={{ ...FAINT, ...SMALL }}>已在事项台账</span>
          : <Button size="small" type="primary" className="ui-control" onClick={() => onConvert(item)}>转为事项</Button>}
        <Button size="small" className="ui-control" onClick={() => onDismiss(item)}>忽略</Button>
      </Space>
    </div>
  );
}

function InsightColumn({ title, hint, items, onConvert, onDismiss, empty }) {
  return (
    <div style={{ marginBottom: 16 }}>
      <div className="section-title" style={{ marginBottom: 8, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        <span>{title}{items.length ? ` · ${items.length}` : ''}</span>
        {hint ? <span style={{ ...FAINT, ...SMALL, fontWeight: 400 }}>{hint}</span> : null}
      </div>
      {items.length
        ? items.map((it) => <InsightItem key={it.id} item={it} onConvert={onConvert} onDismiss={onDismiss} />)
        : <div style={{ ...FAINT, ...SMALL, padding: '8px 0' }}>{empty}</div>}
    </div>
  );
}

/* ------------------------------ 情景小工具 ------------------------------ */

function ScenarioWidget({ presets, unitEconomics }) {
  const base = presets.find((s) => s.ref === 'S0') || null;
  const [active, setActive] = useState('S0');
  const [daily, setDaily] = useState(1300);
  const [custom, setCustom] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const seq = useRef(0);
  const timer = useRef(null);

  useEffect(() => () => { seq.current += 1; clearTimeout(timer.current); }, []);

  const runCustom = useCallback((v) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      const my = ++seq.current;
      setLoading(true); setErr('');
      try {
        const res = await warRoomApi.scenario({ type: 'total_daily', daily: v });
        if (my !== seq.current) return;
        if (res.code === 0 && res.data.ok) setCustom(res.data);
        else setErr(res.data?.reason || res.message || '算不出来');
      } catch (e) {
        if (my !== seq.current) return;
        setErr(notifyFetchError(e, '情景计算失败'));
      } finally { if (my === seq.current) setLoading(false); }
    }, 300);
  }, []);

  const shown = active === 'custom'
    ? (custom ? { label: `日均新签 ${daily} 单`, target_month: custom.target?.month, base: custom.target?.base, value: custom.target?.scenario, delta: custom.target?.delta, basis: custom.basis } : null)
    : presets.find((s) => s.ref === active);

  if (!base) {
    return <div style={{ ...FAINT, ...SMALL }}>队列模型参数不全，情景暂不可用（缺什么见简报里的数据缺口）。</div>;
  }
  return (
    <div>
      <Space size={6} wrap style={{ marginBottom: 10 }}>
        {presets.map((s) => (
          <Button key={s.ref} size="small" className="ui-control" type={active === s.ref ? 'primary' : 'default'} onClick={() => setActive(s.ref)}>{s.label}</Button>
        ))}
        <Button size="small" className="ui-control" type={active === 'custom' ? 'primary' : 'default'} onClick={() => { setActive('custom'); runCustom(daily); }}>自定义日均新签</Button>
      </Space>
      {active === 'custom' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
          <span style={{ ...DIM, ...SMALL }}>日均新签</span>
          <Slider style={{ flex: 1, minWidth: 160 }} min={0} max={5000} step={50} value={daily}
            onChange={(v) => { setDaily(v); runCustom(v); }} aria-label="自定义日均新签" />
          <span style={{ fontFamily: 'var(--font-mono)', minWidth: 72, textAlign: 'right' }}>{fmtCount(daily)} 单/日</span>
        </div>
      )}
      {err && <Alert type="warning" showIcon message={err} style={{ marginBottom: 8 }} />}
      {shown && (
        <div data-testid="wr-scenario-result">
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'baseline' }}>
            <div>
              <div style={{ ...DIM, ...SMALL }}>{shown.target_month} 月实收（情景）</div>
              <div style={{ fontSize: 22, fontWeight: 650, fontFamily: 'var(--font-mono)' }}>{loading ? '…' : fmtYuan(shown.value)}</div>
            </div>
            <div>
              <div style={{ ...DIM, ...SMALL }}>较模型基线</div>
              <div style={{ fontSize: 17, fontWeight: 600, color: toneOf(shown.delta), fontFamily: 'var(--font-mono)' }}>{loading ? '…' : fmtSignedYuan(shown.delta)}</div>
            </div>
            <div>
              <div style={{ ...DIM, ...SMALL }}>基线</div>
              <div style={{ fontSize: 17, fontFamily: 'var(--font-mono)' }}>{fmtYuan(shown.base)}</div>
            </div>
          </div>
          <div style={{ ...FAINT, ...SMALL, marginTop: 6 }}>{shown.basis}</div>
        </div>
      )}
      {unitEconomics && unitEconomics.ok && (
        <div style={{ ...CARD, marginTop: 12, marginBottom: 0 }}>
          <div style={{ ...DIM, ...SMALL, marginBottom: 4 }}>单位经济（每个新签的生命周期价值）</div>
          <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
            <span>毛额 <b style={{ fontFamily: 'var(--font-mono)' }}>¥{unitEconomics.ltv_gross}</b></span>
            <span>扣售后 <b style={{ fontFamily: 'var(--font-mono)' }}>{isMissing(unitEconomics.ltv_net) ? '—' : `¥${unitEconomics.ltv_net}`}</b></span>
            {unitEconomics.share_masked
              ? <span style={FAINT}>分成口径仅成本授权人可见</span>
              : (
                <>
                  <span>渠道单客上限 <b style={{ fontFamily: 'var(--font-mono)' }}>¥{unitEconomics.channel_value}</b></span>
                  <span>我方 <b style={{ fontFamily: 'var(--font-mono)' }}>¥{unitEconomics.our_value}</b></span>
                </>
              )}
          </div>
          <div style={{ ...FAINT, ...SMALL, marginTop: 4 }}>
            {unitEconomics.formula}{unitEconomics.share_note && !unitEconomics.share_masked ? ` · ${unitEconomics.share_note}` : ''}
            {unitEconomics.after_sale_source === 'missing' ? ' · 售后率缺失，净值未算' : ''}
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------ 投喂框 ------------------------------ */

function FeedBox({ meta, onSaved }) {
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [draft, setDraft] = useState(null);

  const parse = async () => {
    if (!text.trim() && !url.trim()) { message.warning('请粘贴文字或链接'); return; }
    setParsing(true);
    try {
      const res = await warRoomApi.parseFeed({ text, url: url.trim() || undefined });
      if (res.code === 0) { setResult(res.data); setDraft({ ...res.data.draft }); } else message.error(res.message || '整理失败');
    } catch (e) { notifyFetchError(e, '整理失败'); } finally { setParsing(false); }
  };
  const confirm = async () => {
    setSaving(true);
    try {
      const res = await warRoomApi.confirmFeed(draft);
      if (res.code === 0) {
        message.success(res.message || '已入库');
        setResult(null); setDraft(null); setText(''); setUrl('');
        if (onSaved) onSaved();
      } else message.error(res.message || '入库失败');
    } catch (e) { notifyFetchError(e, '入库失败'); } finally { setSaving(false); }
  };
  const set = (k) => (v) => setDraft((d) => ({ ...d, [k]: v }));
  const opts = (list) => (list || []).map((x) => ({ value: x.id, label: x.name }));

  return (
    <div>
      <Input.TextArea className="ui-field" rows={4} value={text} onChange={(e) => setText(e.target.value)} maxLength={20000}
        placeholder="粘贴聊天记录、渠道说法或政策原文。系统只整理，不会自动入库。" aria-label="投喂文字" />
      <Input className="ui-field" style={{ marginTop: 8 }} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="或贴一个 http(s) 链接（只抓正文当材料）" aria-label="投喂链接" />
      <Space style={{ marginTop: 8 }} wrap>
        <Button type="primary" className="ui-control" loading={parsing} onClick={parse}>交给 AI 整理</Button>
        <span style={{ ...FAINT, ...SMALL }}>时间、量级必须能在原文里找到，找不到就留空</span>
      </Space>
      {draft && (
        <div style={{ ...CARD, marginTop: 12 }} data-testid="wr-feed-draft">
          <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap', marginBottom: 8 }}>
            <Tag color="var(--graphite)">草稿</Tag>
            <span style={{ ...FAINT, ...SMALL }}>{result.mode === 'ai' ? 'AI 整理' : `规则整理（AI 未生成：${result.ai_error || '不可用'}）`}</span>
            {result.dropped_quotes?.length ? <span style={{ color: 'var(--down)', ...SMALL }}>已丢弃原文里找不到的：{result.dropped_quotes.map((k) => (k === 'time_quote' ? '时间' : '量级')).join('、')}</span> : null}
          </div>
          <Row gutter={[8, 8]}>
            <Col xs={24} md={12}><Input className="ui-field" value={draft.title} onChange={(e) => set('title')(e.target.value)} addonBefore="标题" /></Col>
            <Col xs={12} md={6}><Select className="ui-field" style={{ width: '100%' }} value={draft.intel_type} options={INTEL_TYPES} onChange={set('intel_type')} aria-label="类型" /></Col>
            <Col xs={12} md={6}><Select className="ui-field" style={{ width: '100%' }} value={draft.impact_level} options={LEVELS} onChange={set('impact_level')} aria-label="影响" /></Col>
            <Col xs={12} md={8}><Select className="ui-field" style={{ width: '100%' }} allowClear placeholder="渠道" value={draft.channel_id ?? undefined} options={opts(meta?.channels)} onChange={(v) => set('channel_id')(v ?? null)} /></Col>
            <Col xs={12} md={8}><Select className="ui-field" style={{ width: '100%' }} allowClear placeholder="支付通道" value={draft.pay_channel_id ?? undefined} options={opts(meta?.pay_channels)} onChange={(v) => set('pay_channel_id')(v ?? null)} /></Col>
            <Col xs={24} md={8}><DatePicker className="ui-field" style={{ width: '100%' }} placeholder="生效日（可空）" value={draft.effective_date ? dayjs(draft.effective_date) : null} onChange={(d) => set('effective_date')(d ? d.format('YYYY-MM-DD') : null)} /></Col>
          </Row>
          <div style={{ ...SMALL, marginTop: 8, display: 'grid', gridTemplateColumns: '72px 1fr', gap: '2px 10px' }}>
            <span style={FAINT}>时间</span><span>{draft.time_quote || '—'}</span>
            <span style={FAINT}>量级</span><span>{draft.magnitude ? `${draft.magnitude.text}（原文）` : '—'}</span>
            <span style={FAINT}>产品</span><span>{(meta?.products || []).find((p) => p.id === draft.product_id)?.name || '—'}</span>
            <span style={FAINT}>可信度</span><span>{CONF_LABEL[draft.confidence] || '—'}{draft.confidence_reason ? ` · ${draft.confidence_reason}` : ''}</span>
          </div>
          <Space style={{ marginTop: 10 }}>
            <Button type="primary" className="ui-control" loading={saving} onClick={confirm}>确认入库</Button>
            <Button className="ui-control" onClick={() => { setDraft(null); setResult(null); }}>放弃</Button>
          </Space>
        </div>
      )}
    </div>
  );
}

/* ------------------------------ 主组件 ------------------------------ */

function CpsWarRoomTab() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [meta, setMeta] = useState(null);
  const [running, setRunning] = useState(false);
  const [convertFor, setConvertFor] = useState(null);
  const [reviewFor, setReviewFor] = useState(null);
  const [convertForm] = Form.useForm();
  const [reviewForm] = Form.useForm();
  const seq = useRef(0);

  const load = useCallback(async () => {
    const my = ++seq.current;
    setLoading(true); setLoadError('');
    try {
      const res = await warRoomApi.get();
      if (my !== seq.current) return;
      if (res.code === 0) setData(res.data); else setLoadError(res.message || '加载失败');
    } catch (e) {
      if (my !== seq.current) return;
      setLoadError(notifyFetchError(e, '加载作战室失败'));
    } finally { if (my === seq.current) setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => () => { seq.current += 1; }, []);
  useEffect(() => { warRoomApi.meta().then((r) => { if (r.code === 0) setMeta(r.data); }).catch(() => {}); }, []);

  const dismiss = async (item) => {
    try {
      const res = await warRoomApi.updateInsight(item.id, { status: 'dismissed' });
      if (res.code === 0) { message.success('已忽略'); load(); } else message.error(res.message || '操作失败');
    } catch (e) { notifyFetchError(e, '操作失败'); }
  };
  const openConvert = (item) => { setConvertFor(item); convertForm.setFieldsValue({ title: item.suggested_action || item.title, owner_name: '', review_date: null }); };
  const submitConvert = async () => {
    const v = await convertForm.validateFields();
    const res = await warRoomApi.convertInsight(convertFor.id, { title: v.title, owner_name: v.owner_name || null, review_date: v.review_date ? v.review_date.format('YYYY-MM-DD') : null })
      .catch((e) => { notifyFetchError(e, '转事项失败'); return null; });
    if (res && res.code === 0) { message.success('已转为事项'); setConvertFor(null); load(); }
  };
  const patchAction = async (row, patch) => {
    try {
      const res = await warRoomApi.updateAction(row.id, patch);
      if (res.code === 0) load(); else message.error(res.message || '更新失败');
    } catch (e) { notifyFetchError(e, '更新失败'); }
  };
  const submitReview = async () => {
    const v = await reviewForm.validateFields();
    const res = await warRoomApi.updateAction(reviewFor.id, { review_conclusion: v.review_conclusion, status: v.status })
      .catch((e) => { notifyFetchError(e, '保存失败'); return null; });
    if (res && res.code === 0) { message.success('已保存复盘'); setReviewFor(null); load(); }
  };
  const runNow = async () => {
    setRunning(true);
    try {
      const res = await warRoomApi.runNow();
      if (res.code === 0) { message.success(`已生成（${res.data.mode === 'ai' ? 'AI' : '规则版'}，${res.data.items} 条）`); load(); } else message.error(res.message || '生成失败');
    } catch (e) { notifyFetchError(e, '生成失败'); } finally { setRunning(false); }
  };

  const k = data?.kpis;
  const kpiItems = useMemo(() => (k ? [
    { key: 'amount', label: '昨日实收', value: wanNum(k.actual_amount), unit: '万元', delta: k.actual_amount_vs_7d_pct, deltaUnit: '%', tone: 'up', hint: '增减较前 7 日日均' },
    { key: 'new', label: '昨日新签', value: k.new_sign, unit: '笔', delta: k.new_sign_vs_7d_pct, deltaUnit: '%', tone: 'upSoft', hint: `增减较前 7 日日均 ${fmtCount(k.new_sign_prev7_avg)}` },
    { key: 'term', label: '昨日解约', value: k.terminate, unit: '笔', tone: 'downSoft', hint: `解约/新签 ${fmtPct(k.terminate_per_new_pct)}` },
    k.quarter ? { key: 'q', label: `${k.quarter.label}实收 P50`, value: wanNum(k.quarter.p50), unit: '万元', rate: k.quarter.realized_pct, tone: 'graphite', hint: `区间 ${fmtYuan(k.quarter.p25)}–${fmtYuan(k.quarter.p75)} · 已实现 ${fmtPct(k.quarter.realized_pct)}` } : null,
  ] : []), [k]);

  if (loading && !data) return <PageSkeleton />;
  if (loadError && !data) return <EmptyState variant="error" title="作战室没能加载出来" reason={`${loadError}。这不是「没有数据」，请重试。`} extra={<Button onClick={load} className="ui-control">重新加载</Button>} />;

  const brief = data?.brief;
  const zero = (data?.coverage || []).filter((c) => c.coverage_pct === 0);
  const actionColumns = [
    { title: '事项', dataIndex: 'title', render: (t, r) => (<div><div>{t}</div>{r.expected_impact_note ? <div style={{ ...FAINT, ...SMALL }}>{r.expected_impact_note}</div> : null}</div>) },
    { title: '负责人', dataIndex: 'owner_name', width: 120, render: (v, r) => (
      <Input size="small" className="ui-field" defaultValue={v || ''} placeholder="待指派" onBlur={(e) => { if ((e.target.value || '') !== (v || '')) patchAction(r, { owner_name: e.target.value || null }); }} aria-label="负责人" />
    ) },
    { title: '状态', dataIndex: 'status', width: 116, render: (v, r) => (
      <Select size="small" className="ui-field" style={{ width: '100%' }} value={v} options={ACTION_STATUS} onChange={(s) => patchAction(r, { status: s })} aria-label="状态" />
    ) },
    { title: '预期影响', dataIndex: 'expected_impact', width: 120, align: 'right', render: (v) => <span style={{ color: toneOf(v), fontFamily: 'var(--font-mono)' }}>{fmtSignedYuan(v)}</span> },
    { title: '复盘日', dataIndex: 'review_date', width: 140, render: (v, r) => (
      <DatePicker size="small" className="ui-field" value={v ? dayjs(v) : null} onChange={(d) => patchAction(r, { review_date: d ? d.format('YYYY-MM-DD') : null })} />
    ) },
    { title: '复盘结论', dataIndex: 'review_conclusion', width: 160, render: (v, r) => (
      <Button size="small" type="link" onClick={() => { setReviewFor(r); reviewForm.setFieldsValue({ review_conclusion: v || '', status: r.status }); }}>{v ? String(v).slice(0, 16) : '写复盘'}</Button>
    ) },
  ];

  return (
    <div className="cps-war-room" style={{ padding: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ ...DIM, ...SMALL }}>
          {brief ? (
            <>
              数据日 {brief.brief_date} · {brief.mode === 'ai' ? 'AI 分析员已完成扫描' : 'AI 未生成，以下为规则版'}
              {brief.generated_at ? ` · ${dayjs(brief.generated_at).format('MM-DD HH:mm')} 生成` : ''}
              {brief.model_version ? ` · 模型 ${brief.model_version}` : ''}
            </>
          ) : '还没有简报：每天 09:00 自动生成'}
        </div>
        <Space>
          <Button size="small" className="ui-control" icon={<LedgerIcon name="refresh" />} onClick={load} loading={loading}>刷新</Button>
          {data?.can_admin && <Button size="small" className="ui-control" onClick={runNow} loading={running}>立即生成（不推送）</Button>}
        </Space>
      </div>

      {!brief ? (
        <EmptyState variant="data" title="今天的简报还没生成" reason="分析员每天 09:00 跑一遍；错过时启动补偿会补上。管理员可以点「立即生成」。" />
      ) : (
        <>
          {kpiItems.length > 0 && <div style={{ marginBottom: 12 }}><MetricBand dense items={kpiItems} /></div>}

          <div style={{ ...CARD, borderLeft: '3px solid var(--accent)' }} data-testid="wr-brief">
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
              <b>今日简报</b>
              {brief.mode === 'ai'
                ? <Tag color="var(--graphite)">AI 生成 · 数字已逐一核对</Tag>
                : <Tooltip title={brief.ai_error}><Tag color="var(--downSoft)">AI 未生成 · 规则版</Tag></Tooltip>}
            </div>
            {brief.headline && <div style={{ fontSize: 17, fontWeight: 600, marginTop: 6 }}>{brief.headline}</div>}
            {brief.body && <div style={{ whiteSpace: 'pre-wrap', marginTop: 6, lineHeight: 1.7 }}>{brief.body}</div>}
            {/* 简报里已有「系统看不见的」一段时不再重复列缺口 */}
            {zero.length > 0 && !String(brief.body || '').includes('系统看不见的') && (
              <div style={{ ...FAINT, ...SMALL, marginTop: 8 }}>
                数据缺口：{zero.map((c) => `${c.name} 0%`).join(' · ')}——{zero.map((c) => c.effect).join('；')}
              </div>
            )}
          </div>

          <Row gutter={[16, 0]}>
            <Col xs={24} lg={13}>
              <InsightColumn title="待解决的问题" hint="按优先级与影响金额排序" items={data.problems || []} onConvert={openConvert} onDismiss={dismiss} empty="今天没有待解决的问题" />
            </Col>
            <Col xs={24} lg={11}>
              <InsightColumn title="机会" hint="金额由模型计算，非 AI 估" items={data.opportunities || []} onConvert={openConvert} onDismiss={dismiss} empty="今天没有识别出机会" />
              <InsightColumn title="需要你判断的" items={data.questions || []} onConvert={openConvert} onDismiss={dismiss} empty="今天没有需要判断的问题" />
            </Col>
          </Row>

          <div style={CARD}>
            <div className="section-title" style={{ marginBottom: 8 }}>情景小工具 <span style={{ ...FAINT, ...SMALL, fontWeight: 400 }}>情景值 = 模型基线 × 情景/基线的队列递推比</span></div>
            <ScenarioWidget presets={data.scenarios || []} unitEconomics={data.unit_economics} />
          </div>
        </>
      )}

      <div style={CARD}>
        <div className="section-title" style={{ marginBottom: 8 }}>事项台账 <span style={{ ...FAINT, ...SMALL, fontWeight: 400 }}>到复盘日会在「需要你判断的」里提醒；自动复盘在三期</span></div>
        <Table size="small" rowKey="id" columns={actionColumns} dataSource={data?.actions || []} pagination={{ pageSize: 10, hideOnSinglePage: true }} scroll={{ x: 760 }}
          locale={{ emptyText: '还没有事项：在上面的问题或机会里点「转为事项」' }} />
      </div>

      <div style={CARD}>
        <div className="section-title" style={{ marginBottom: 8 }}>投喂情报 <span style={{ ...FAINT, ...SMALL, fontWeight: 400 }}>文字或链接 → 整理成草稿 → 你确认后入库；高影响录入即推送</span></div>
        <FeedBox meta={meta} onSaved={load} />
      </div>

      <SurfaceModal title="转为事项" open={!!convertFor} onCancel={() => setConvertFor(null)} onOk={submitConvert} okText="加入台账" destroyOnHidden>
        <Form form={convertForm} layout="vertical">
          <Form.Item name="title" label="事项" rules={[{ required: true, min: 2, message: '写清楚要做什么' }]}><Input className="ui-field" maxLength={255} /></Form.Item>
          <Form.Item name="owner_name" label="负责人"><Input className="ui-field" maxLength={100} placeholder="待指派" /></Form.Item>
          <Form.Item name="review_date" label="复盘日期"><DatePicker className="ui-field" style={{ width: '100%' }} /></Form.Item>
          {convertFor && !isMissing(convertFor.impact_amount) && (
            <div style={{ ...DIM, ...SMALL }}>预期影响沿用模型计算：{fmtSignedYuan(convertFor.impact_amount)}{convertFor.impact_month ? `（${convertFor.impact_month}）` : ''}</div>
          )}
        </Form>
      </SurfaceModal>

      <SurfaceModal title="写复盘" open={!!reviewFor} onCancel={() => setReviewFor(null)} onOk={submitReview} okText="保存" destroyOnHidden>
        <Form form={reviewForm} layout="vertical">
          <Form.Item name="review_conclusion" label="复盘结论" rules={[{ required: true, message: '写一句实际影响与是否继续' }]}><Input.TextArea className="ui-field" rows={4} maxLength={4000} /></Form.Item>
          <Form.Item name="status" label="状态"><Select className="ui-field" options={ACTION_STATUS} /></Form.Item>
          {reviewFor && <div style={{ ...DIM, ...SMALL }}>预期影响：{fmtSignedYuan(reviewFor.expected_impact)}{reviewFor.review_date ? ` · 复盘日 ${reviewFor.review_date}` : ''}</div>}
        </Form>
      </SurfaceModal>
    </div>
  );
}

export { InsightItem, ScenarioWidget };
export default CpsWarRoomTab;
