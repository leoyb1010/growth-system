import React, { useEffect, useState, useMemo, useRef } from 'react';
import { Row, Col, Card, Tag, Button, message, Progress, Segmented, Badge, Empty, Tooltip } from 'antd';
import PanelModal from '../components/ui/PanelModal';

import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { PieChart } from 'echarts/charts';
import { TooltipComponent, LegendComponent, GraphicComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
// 按需引入：本页只用一个环形饼图(含 tooltip/legend/中心文字 graphic)，
// 避免全量 echarts-for-react 打进 entry(约 500KB raw)。
echarts.use([PieChart, TooltipComponent, LegendComponent, GraphicComponent, CanvasRenderer]);
import { useNavigate } from 'react-router-dom';
import { api, useAuth } from '../hooks/useAuth';
import { can, getCanonicalRole, homeRouteFor } from '../permissions/ability';
import dayjs from 'dayjs';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import { getStatusStyle, getProgressColor, tableLabelOf, notifyFetchError } from '../utils/constants';
import useAIAssistant from '../hooks/useAIAssistant';
import useAIContext from '../hooks/useAIContext';
import { fetchPersonalDigest } from '../services/aiService';
import ForecastGlance from '../components/ui/ForecastGlance';
import StatusButton from '../components/ui/motion/StatusButton';
import { resolveChartColors } from '../theme/chartColor';
import MetricBand from '../components/ui/MetricBand';
import HeroBand from '../components/ui/HeroBand';
import MobileFold from '../components/ui/MobileFold';
import { progressTokenName, paceTokenName } from '../theme/tokens';
import DueGantt from '../components/ui/DueGantt';
import DailyHeatmap from '../components/ui/DailyHeatmap';
import { STATUS_COLORS } from '../utils/constants';
import PageSkeleton from '../components/ui/PageSkeleton';
import LedgerIcon from '../components/ui/LedgerIcon';

function DashboardPage() {
  const [data, setData] = useState(null);
  const [forbidden, setForbidden] = useState(false);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState('quarter');

  const fmt = (n) => (Number(n) || 0).toLocaleString(undefined, { maximumFractionDigits: 0 });

  // ===== 指标带走势（设计方案 §4.1-2）=====
  // 历史值由后端回放 audit_logs 得出，与经营预测同源；走势末点必然等于卡片当前值。
  const [trend, setTrend] = useState(null);
  useEffect(() => {
    let alive = true;
    api.get(`/dashboard/trend?weeks=8&mode=${viewMode}`)
      .then((res) => { if (alive && res?.code === 0) setTrend(res.data); })
      .catch(() => { /* 取不到就不画走势线，不用假数据顶替 */ });
    return () => { alive = false; };
  }, [viewMode]);

  // 首屏双主角的收敛带要分位预测与全年目标 —— 复用预测速览同一个接口。
  // 取不到就不画收敛带(不留空轨假装有预测)。
  const [heroForecast, setHeroForecast] = useState(null);
  useEffect(() => {
    let alive = true;
    api.post('/dashboard/forecast', {})
      .then((res) => {
        if (!alive || res?.code !== 0) return;
        const pick = (name) => {
          const ind = (res.data?.indicators || []).find((i) => i.name === name);
          if (!ind) return null;
          const yearH = (ind.horizons || [])[3];
          const fy = ind.achievement?.full_year;
          if (!yearH || yearH.p50 == null) return null;
          // 后端给的是 P25/P75 四分位带，文案与字段都按实际口径来，不许对不上。
          return {
            lo: yearH.p25, p50: yearH.p50, hi: yearH.p75,
            target: fy?.target ?? null, prob: fy?.prob_pct ?? null,
          };
        };
        setHeroForecast({ gmv: pick('GMV'), profit: pick('净利润') });
      })
      .catch(() => { /* 预测拿不到不影响主控台其余部分 */ });
    return () => { alive = false; };
  }, []);

  const [staleProjects, setStaleProjects] = useState([]);
  const [aiDigest, setAiDigest] = useState(null);
  const [aiDigestLoading, setAiDigestLoading] = useState(false);
  const navigate = useNavigate();
  const { user } = useAuth();   // isAdmin 本页未用；权限判定一律走 can()/canUser()
  const homeRoute = homeRouteFor(user?.role, user?.cps_role, user?.aso_role);
  const role = user?.role || 'dept_staff';
  const canonicalRole = getCanonicalRole(role);
  const isMember = canonicalRole === 'department_member';

  // 今日更新 Drawer
  const [todayDrawerVisible, setTodayDrawerVisible] = useState(false);
  const [todayChanges, setTodayChanges] = useState([]);
  const [todayStale, setTodayStale] = useState([]);
  const [todayProjects, setTodayProjects] = useState([]);
  // 三块数据各自的加载失败标记：某块挂了就在卡上显示「—」，不拿 0 冒充"今天没事"
  const [todayErrors, setTodayErrors] = useState({});

  // 只有驾驶舱数据依赖 viewMode(季度/全年)；切换视图时重新拉取。
  const dashSeq = useRef(0);
  useEffect(() => {
    fetchDashboard();
  }, [viewMode]);

  // 长期未更新项目、AI 个人摘要与 viewMode 无关，只在挂载时拉取一次，避免切换视图重复请求。
  useEffect(() => {
    fetchStaleProjects();
    fetchAiDigest();
  }, []);

  const fetchDashboard = async () => {
    // 「Q3 季度 ↔ 全年累计」连点时慢的旧响应后到，会把季度数字挂在"全年累计"标题下 ——
    // 页头口径与卡片数字来自两次不同请求，读的人无从察觉。只接受最后一次切换的响应。
    const seq = ++dashSeq.current;
    setLoading(true);
    try {
      const res = await api.get(`/dashboard?mode=${viewMode}`);
      if (seq !== dashSeq.current) return;
      if (res.code === 0) {
        setData(res.data);
      }
    } catch (err) {
      if (seq !== dashSeq.current) return;
      // axios 拦截器 reject 的是响应体本身：403 读 err.code，不是 err.response.status。
      // 403 = 没有这个页面的权限（渠道账号就是这样），不是故障，别弹「获取失败」吓人。
      if (err?.code === 403 || err?.status === 403) setForbidden(true);
      else notifyFetchError(err, '获取仪表盘数据失败');
    } finally {
      if (seq === dashSeq.current) setLoading(false);
    }
  };

  const fetchStaleProjects = async () => {
    try {
      // 与 week_focus / 今日更新页同一口径（3 天）：此前取 7 天集合却写「超过 3 天未更新」，同屏两个数打架（复审 R3）
      const res = await api.get('/projects/stale', { params: { days: 3 } });
      if (res.code === 0) setStaleProjects(res.data);
    } catch (err) { /* 静默 */ }
  };

  const fetchAiDigest = async () => {
    setAiDigestLoading(true);
    try {
      const res = await fetchPersonalDigest();
      if (res.code === 0) setAiDigest(res.data);
    } catch (err) {
      setAiDigest(null);
    } finally {
      setAiDigestLoading(false);
    }
  };

  // 打开今日更新 Drawer 并加载数据。
  // Promise.all 时任一接口失败，三个 state 一起不更新，抽屉照样渲染「风险 0 / 待更新 0 / 今日变更 0」——
  // 一条一闪而过的 toast 换来三个假的"今天没事"。改为各卡独立降级：谁挂了谁显示「—」。
  const openTodayDrawer = async () => {
    setTodayDrawerVisible(true);
    const settled = await Promise.allSettled([
      api.get('/dashboard/today-changes'),
      api.get('/projects/stale', { params: { days: 3 } }),
      api.get('/projects', { params: { sort: 'priority' } }),
    ]);
    const errs = {};
    const take = (result, key, setter) => {
      if (result.status === 'fulfilled' && result.value?.code === 0) {
        setter(Array.isArray(result.value.data) ? result.value.data : []);
        return;
      }
      errs[key] = result.status === 'rejected'
        ? (result.reason?.message || '加载失败')
        : (result.value?.message || '加载失败');
    };
    take(settled[0], 'changes', setTodayChanges);
    take(settled[1], 'stale', setTodayStale);
    take(settled[2], 'projects', setTodayProjects);
    setTodayErrors(errs);
    if (Object.keys(errs).length) message.error('部分今日数据没能加载，卡片以「—」标出');
  };

  // 抽屉里的计数：该块加载失败就是「—」，颜色退回中性，不参与风险配色
  const todayNum = (key, count) => (todayErrors[key] ? '—' : count);
  const todayColor = (key, color) => (todayErrors[key] ? 'var(--faint)' : color);
  const todayLoadFailed = Object.keys(todayErrors).length > 0;
  const todayRetryBar = todayLoadFailed ? (
    <div style={{ marginBottom: 16, padding: '8px 12px', background: 'var(--sunk)', fontSize: 13, color: 'var(--dim)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <span>部分数据没能加载，「—」表示未知，不代表没有。</span>
      <Button size="small" onClick={openTodayDrawer} className="ui-control">重试</Button>
    </div>
  ) : null;

  const handleGenerateReport = async () => {
    try {
      const res = await api.post('/weekly-reports/generate', {});
      if (res.code === 0) {
        message.success('周报生成成功，可在周报与复盘页面查看');
        // 延迟跳转，让 StatusButton 的成功对勾有落定时间
        setTimeout(() => navigate('/weekly-reports'), 900);
      } else {
        message.error(res.message || '生成周报失败');
        throw new Error(res.message || 'fail');
      }
    } catch (err) {
      if (!(err instanceof Error && err.message)) {
        console.error('生成周报失败:', err);
        message.error(typeof err === 'string' ? err : '生成周报失败，请稍后重试');
      }
      // 403 是"没有这个页面的权限"，不是故障——区分开，否则渠道账号会以为系统坏了
      if (err?.code === 403 || err?.status === 403) setForbidden(true);
      throw err; // 让 StatusButton 进入 error 态
    }
  };

  // 首屏用骨架屏占住版式；有数据后的刷新保留旧数据，不退回骨架
  if (loading && !data) return <PageSkeleton variant="dashboard" />;

  // 无权限：说清楚是权限而不是故障，并把人送到他有权限的页面
  if (forbidden) return (
    <div className={["app-page", 'ui-page-dashboard'].filter(Boolean).join(' ')}>
      <PageHeader help="dashboard" title="经营主控台" subtitle="你的账号没有这个页面的权限" />
      <div className="l1" style={{ padding: 32, textAlign: 'center' }}>
        <div style={{ color: 'var(--dim)', lineHeight: 1.8 }}>
          经营主控台面向部门及以上视角。你的账号（{user?.name || user?.username}）没有开通这项权限。
          <br />需要查看请联系管理员开通；日常工作请从左侧栏进入你负责的模块。
        </div>
        <div style={{ marginTop: 16, display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
          {homeRoute !== '/' && <Button type="primary" onClick={() => navigate(homeRoute)} className="ui-control">去我的工作台</Button>}
        </div>
      </div>
    </div>
  );

  // 兜底：data 为 null 且不是权限问题时，才是真的加载失败
  if (!data) return (
    <div className={["app-page", 'ui-page-dashboard'].filter(Boolean).join(' ')}>
      <PageHeader help="dashboard" title="经营主控台" subtitle="数据加载异常" extra={[
        <Button key="retry" type="primary" onClick={() => { setData(null); fetchDashboard(); }} className="ui-control">重新加载</Button>
      ]} />
      <div style={{ textAlign: 'center', padding: 80, color: 'var(--faint)' }}>
        <LedgerIcon name="alert" style={{ fontSize: 40, marginBottom: 16, display: 'block' }} />
        <div>仪表盘数据加载失败，请稍后重试</div>
      </div>
    </div>
  );

  const modeLabel = viewMode === 'year' ? '全年累计' : `${data.current_quarter} 季度`;
  // 「风险」一词的唯一判据：status=风险 的项目计数（2026-08-29 产品决策）。
  // AI 规则判定的进度/偏差类信号不再冠以「风险」，按今天/本周两个时间箱分栏盯办。
  const riskCount = data.kpi_cards?.risk_project_count || 0;
  // 今日到期：优先读后端的全量统计 due_today_count（r7 M-5）。
  // 回退路径是从 recent_projects 里数，而那是「最近更新 Top10」——一旦今日到期的项目
  // 之后还有 10 个项目被更新过，它就被挤出列表，首屏直接显示「今日无到期」。
  // 后端字段缺失（老版本后端）时仍走旧算法，不至于把数字变成 0。
  const todayDueCount = data.due_today_count != null
    ? Number(data.due_today_count) || 0
    : (data.recent_projects || [])
      // diff 向零截断：明天到期也会算成 0 天 → 用同一天判定（复审 R3）
      .filter(p => p.is_due_soon && p.due_date && dayjs(p.due_date).isSame(dayjs(), 'day') && p.status !== '完成').length;
  const showQuarterFallback = data.quarter_fallback && viewMode !== 'year';

  // 长期未更新项目分级
  const getStaleLevel = (days) => {
    if (days >= 14) return { label: `${days} 天`, level: 'critical', color: 'var(--down)', bg: 'var(--downWash)' };
    // color 是当文字色用的：--downSoft 是图形色（tokens.js 明令禁止当 color），
    // 文字必须取 --downSoftText，否则小字对比度不达 AA。
    if (days >= 10) return { label: `${days} 天`, level: 'warning', color: 'var(--downSoftText)', bg: 'var(--downWash)' };
    return { label: `${days} 天`, level: 'caution', color: 'var(--downSoftText)', bg: 'var(--downWash)' };
  };

  // KPI 指标行 — 分主次两层
  const timeProgress = data.time_progress || 0;
  // 主指标：部门级 GMV + 利润
  // 节奏差 = 完成率 − 时间进度，单位「个点」；正=快于进度
  const paceGap = data.kpi_cards?.total_gmv_rate != null
    ? Math.round((Number(data.kpi_cards.total_gmv_rate) - timeProgress) * 10) / 10
    : null;
  const staleCount = (data.week_focus || []).find((f) => f.type === 'stale')?.count ?? null;

  const lastDelta = (arr) => (Array.isArray(arr) && arr.length >= 2
    ? Math.round((arr[arr.length - 1] - arr[arr.length - 2]) * 10) / 10
    : null);

  const bandItems = [
    {
      key: 'gmv', label: '部门 GMV',
      value: data.kpi_cards?.total_gmv_actual, unit: '万元',
      delta: lastDelta(trend?.gmv), deltaUnit: '万元',
      series: trend?.gmv, partial: !!trend?.partial_last,
      rate: data.kpi_cards?.total_gmv_rate, timeProgress,
      tone: paceTokenName(data.kpi_cards?.total_gmv_rate, timeProgress),
      // 目标口径跟视图走：后端在 mode=year 时返回的就是全年目标，
      // 写死「本季目标」会在全年视角下把全年盘子标成一个季度的盘子。
      hint: `${viewMode === 'year' ? '全年目标' : '本季目标'} ${fmt(data.kpi_cards?.total_gmv_target)} 万元`,
      forecast: heroForecast?.gmv || null,
    },
    {
      key: 'profit', label: '部门利润',
      value: data.kpi_cards?.total_profit_actual, unit: '万元',
      delta: lastDelta(trend?.profit), deltaUnit: '万元',
      series: trend?.profit, partial: !!trend?.partial_last,
      rate: data.kpi_cards?.total_profit_rate, timeProgress,
      tone: paceTokenName(data.kpi_cards?.total_profit_rate, timeProgress),
      forecast: heroForecast?.profit || null,
      hint: `${viewMode === 'year' ? '全年目标' : '本季目标'} ${fmt(data.kpi_cards?.total_profit_target)} 万元`,
    },
    {
      // 用户反馈：「个点」看不懂。改成两根条直接对比（完成率 vs 时间进度），
      // 文字只说领先/落后多少
      key: 'pace', label: 'GMV 进度 vs 时间',
      value: paceGap == null ? null : Math.abs(paceGap), unit: '%',
      valuePrefix: paceGap == null ? '' : paceGap >= 0 ? '领先 ' : '落后 ',
      // 收敛到 paceTokenName 唯一出处：此前手写中间档为 downSoft，与规范的 upSoft 相反（真语义漂移）
      tone: paceGap == null ? 'graphite' : paceTokenName(data.kpi_cards?.total_gmv_rate, timeProgress),
      compare: paceGap == null ? null : [
        { label: '完成率', pct: Number(data.kpi_cards?.total_gmv_rate) || 0, tone: paceGap >= 0 ? 'up' : 'down' },
        { label: '时间进度', pct: timeProgress, tone: 'graphite' },
      ],
      hint: '完成率高于时间进度即领先',
    },
    {
      key: 'risk', label: '风险项目',
      value: data.kpi_cards?.risk_project_count ?? 0, unit: '项',
      tone: (data.kpi_cards?.risk_project_count || 0) > 0 ? 'down' : 'graphite',
      hint: (data.kpi_cards?.risk_project_count || 0) > 0 ? '需要本周处置' : '当前无风险项',
    },
    {
      key: 'due', label: '本周到期',
      value: data.kpi_cards?.due_this_week_count ?? 0, unit: '项',
      tone: (data.kpi_cards?.due_this_week_count || 0) > 0 ? 'downSoft' : 'graphite',
      hint: '7 日内到期的重点工作',
    },
    {
      key: 'stale', label: '超 3 天未更新',
      value: staleCount ?? 0, unit: '项',
      tone: (staleCount || 0) > 0 ? 'downSoft' : 'graphite',
      hint: (staleCount || 0) > 0 ? '进度已断更' : '推进记录完整',
    },
  ];

  const primaryKpiCards = [
    {
      title: '部门 GMV', value: `${data.kpi_cards?.total_gmv_rate || 0}%`, suffix: '完成率',
      hint: `目标 ${(data.kpi_cards?.total_gmv_target || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })} 万 · 实际 ${(data.kpi_cards?.total_gmv_actual || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })} 万 · 时间进度 ${timeProgress.toFixed(0)}%`,
      status: data.kpi_cards?.total_gmv_status || 'error',
      icon: <LedgerIcon name="team" style={{ fontSize: 22, color: 'var(--graphite)' }} />,
    },
    {
      title: '部门利润', value: `${data.kpi_cards?.total_profit_rate || 0}%`, suffix: '完成率',
      hint: `目标 ${(data.kpi_cards?.total_profit_target || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })} 万 · 实际 ${(data.kpi_cards?.total_profit_actual || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })} 万 · 时间进度 ${timeProgress.toFixed(0)}%`,
      status: data.kpi_cards?.total_profit_status || 'error',
      icon: <LedgerIcon name="money" style={{ fontSize: 22, color: 'var(--graphite)' }} />,
    },
  ];
  // 次指标：重点业务指标（CPS / 学习会员 / 私域），替代原「各组指标」
  const bizIconColor = { cps: 'var(--graphite)', study_member: 'var(--graphite)', private: 'var(--graphite)' };
  const secondaryKpiCards = (data.kpi_cards?.business_cards || []).map((b) => {
    const isRef = b.reference || b.rate == null; // 参考指标(学习会员)：不背目标，展示实际值而非完成率
    const unit = b.unit || '万元';
    return {
      title: b.title,
      value: isRef ? `${fmt(b.actual)} ${unit}` : `${b.rate}%`,
      suffix: isRef ? '实际·参考' : '完成率',
      hint: isRef
        ? `目标 ${fmt(b.target)} ${unit}（参考） · 实际 ${fmt(b.actual)} ${unit} · 时间进度 ${timeProgress.toFixed(0)}%`
        : `目标 ${fmt(b.target)} ${unit} · 实际 ${fmt(b.actual)} ${unit} · 时间进度 ${timeProgress.toFixed(0)}%`,
      status: b.status || 'error',
      icon: <LedgerIcon name="fund" style={{ fontSize: 17, color: bizIconColor[b.key] || 'var(--graphite)' }} />,
      isSecondary: true,
    };
  });

  // 重点业务指标也走指标带。参考指标（学习会员）不背目标，只给实际值不给完成率，
  // 免得画出一条并不承诺的完成率条。
  // 各部门 GMV / 利润：后端 dept_cards 一直有返回，此前首页没展示；放进重点业务带填满一行
  const deptBandItems = (data.kpi_cards?.dept_cards || []).flatMap((d) => {
    const out = [];
    if (d.gmv_target > 0 || d.gmv_actual > 0) {
      out.push({
        key: `dept-gmv-${d.dept_id}`, label: `${d.dept_name} GMV`,
        value: d.gmv_actual, unit: '万元', rate: d.gmv_rate, timeProgress,
        tone: paceTokenName(d.gmv_rate, timeProgress), hint: `目标 ${fmt(d.gmv_target)} 万元`,
      });
    }
    if (d.profit_target > 0 || d.profit_actual > 0) {
      out.push({
        key: `dept-profit-${d.dept_id}`, label: `${d.dept_name}利润`,
        value: d.profit_actual, unit: '万元', rate: d.profit_rate, timeProgress,
        tone: paceTokenName(d.profit_rate, timeProgress), hint: `目标 ${fmt(d.profit_target)} 万元`,
      });
    }
    return out;
  });

  // 参考指标(学习会员)以前一律不给完成率，卡上只剩个孤零零的实际值。
  // 有目标就算完成率，只在 hint 里标明「参考目标」——藏数字不等于说清口径。
  const secondaryBandItems = (data.kpi_cards?.business_cards || []).map((b) => {
    const unit = b.unit || '万元';
    const hasRate = b.rate != null && Number(b.target) > 0;
    return {
      key: b.key || b.title,
      label: b.title,
      value: b.actual,
      unit,
      rate: hasRate ? b.rate : null,
      timeProgress,
      tone: hasRate ? paceTokenName(b.rate, timeProgress) : 'graphite',
      hint: b.reference_note
        ? `目标 ${fmt(b.target)} ${unit} · ${b.reference_note}`
        : `目标 ${fmt(b.target)} ${unit}`,
    };
  });

  // 甘特刻度在窄屏做减法而不是缩字号（方案 §5-7）
  const isNarrow = typeof window !== 'undefined' && window.innerWidth < 1100;

  // 工作状态分布饼图 — 品牌色系（克制配色）
  // 设计方案 §2.2：完成=达成红、进行中=中性石墨、风险=落后绿、未启动=静默灰
  const CHART_COLORS = {
    completed: 'var(--up)',
    inProgress: 'var(--graphite)',
    risk: 'var(--down)',
    notStarted: 'var(--mute)',
  };
  const totalProjects = (data.project_status_distribution || []).reduce((sum, item) => sum + Number(item.count || 0), 0);

  const statusChartOption = {
    tooltip: { trigger: 'item', formatter: '{b}: {c}个 ({d}%)' },
    legend: { bottom: 0, textStyle: { fontSize: 13, color: 'var(--dim)' } },
    graphic: {
      type: 'text',
      left: 'center',
      top: 'center',
      style: {
        text: `${totalProjects}\n项目总数`,
        textAlign: 'center',
        fill: 'var(--ink)',
        fontSize: 17,
        fontWeight: 700,
        lineHeight: 24,
      },
    },
    series: [{
      name: '状态', type: 'pie', radius: ['42%', '72%'], avoidLabelOverlap: false,
      // 分隔描边用面板色：写死 #fff 在深色主题下是每片扇区一圈白边
      itemStyle: { borderRadius: 0, borderColor: 'var(--panel)', borderWidth: 2 },
      label: { show: true, formatter: '{b}\n{c}个', fontSize: 13, color: 'var(--ink)' },
      emphasis: {
        itemStyle: { shadowBlur: 10, shadowOffsetX: 0, shadowColor: 'rgba(0, 0, 0, 0.1)' },
        scale: true,
        scaleSize: 4,
      },
      data: (data.project_status_distribution || []).map(item => ({
        name: item.status, value: item.count,
        itemStyle: {
          color: item.status === '完成' ? CHART_COLORS.completed
            : item.status === '进行中' ? CHART_COLORS.inProgress
            : item.status === '风险' ? CHART_COLORS.risk
            : CHART_COLORS.notStarted
        }
      }))
    }]
  };

  // 今日变化渲染（Drawer 内复用）
  const renderChangeItem = (c, idx, total) => {
    const tableLabel = tableLabelOf(c.table_name);
    const actionConfig = { create: { label: '新增', color: 'var(--up)', tag: 'var(--up)' }, update: { label: '更新', color: 'var(--upSoft)', tag: 'var(--upSoft)' }, delete: { label: '删除', color: 'var(--down)', tag: 'var(--down)' } }[c.action] || { label: c.action, color: 'var(--mute)', tag: 'var(--mute)' };
    return (
      <div key={c.id || idx} className="ledger-item-enter" style={{ '--stagger-index': Math.min(idx, 12), display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 0', borderBottom: idx < total - 1 ? '1px solid var(--sunk)' : 'none' }}>
        <div style={{ width: 6, height: 6, borderRadius: '50%', background: actionConfig.color, marginTop: 7, flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14.5, color: 'var(--ink)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <Tag color={actionConfig.tag} style={{ margin: 0, fontSize: 11.5, lineHeight: '18px', padding: '0 4px' }}>{actionConfig.label}</Tag>
            <span>{tableLabel}</span>
            {c.operator_name && <span className="subtle-text" style={{ marginLeft: 4 }}>by {c.operator_name}</span>}
          </div>
          <div className="subtle-text" style={{ fontSize: 11.5, marginTop: 2 }}>{dayjs(c.created_at).format('HH:mm')}</div>
        </div>
      </div>
    );
  };

  const typeLabel = (type) => ({
    // 「风险」一词只归 status=风险 的项目（产品决策）；AI 规则信号标「关注」
    project_risk: '关注',
    project_progress: '进度',
    kpi: '指标',
    action_item: '待办',
    closure: '闭环',
  }[type] || '提醒');

  const renderAiDigestCompact = (title = 'AI 提醒') => {
    const items = (aiDigest?.items || []).slice(0, 6);
    if (!aiDigest?.enabled) return null;
    // 一行提醒条：白底发丝线，只有"高优先级"条目本身带一点红；不再整块铺红底
    return (
      <div className="ai-strip">
        <div className="ai-strip-head">
          <span className="ai-strip-title">{title}</span>
          {aiDigest.summary && <span className="ai-strip-sum">{aiDigest.summary}</span>}
          <button type="button" className="ai-strip-refresh" disabled={aiDigestLoading} onClick={fetchAiDigest}>
            {aiDigestLoading ? '刷新中…' : '刷新'}
          </button>
        </div>
        {items.length === 0 ? <div className="ai-strip-none">暂无必须处理的提醒</div> : (
          <div className="ai-strip-items">
            {items.map((item, idx) => {
              const hot = item.priority === 'high' || item.priority === 'urgent';
              return (
                <Tooltip key={idx} title={[item.description, item.suggested_action ? `建议：${item.suggested_action}` : ''].filter(Boolean).join('｜')}>
                  <span className={hot ? 'ai-chip ai-chip-hot' : 'ai-chip'}>
                    <i />{typeLabel(item.type)} · {item.title}
                    {item.due_date && <em>{item.due_date.slice(5)}</em>}
                  </span>
                </Tooltip>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  // ===== 角色化首页渲染 =====
  // 普通成员首页：自己的项目 + 快捷更新 + 个人待办
  if (isMember) {
    return (
      <div className={["app-page", 'ui-page-dashboard'].filter(Boolean).join(' ')}>
        <PageHeader
          help="dashboard"
          title="我的工作台"
          subtitle={`${data.current_year}年 · ${modeLabel} · 我负责的项目与待办`}
          extra={[
            <Segmented
              key="mode" value={viewMode} onChange={(v) => setViewMode(v)}
              options={[{ label: `${data.current_quarter} 季度`, value: 'quarter' }, { label: '全年累计', value: 'year' }]}
             className="ui-field"/>,
            <Button key="forecast" icon={<LedgerIcon name="rise" />} onClick={() => navigate('/forecast')} className="ui-control">经营预测</Button>,
            <Button key="today" type="primary" ghost icon={<LedgerIcon name="edit" />} onClick={openTodayDrawer} className="ui-control">快速更新</Button>,
          ]}
        />

        {/* 成员区：我的项目概览 */}
        <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
          {(() => {
            const myProjects = (data.recent_projects || []).filter(p => p.owner_name === user?.name);
            const riskCount = myProjects.filter(p => p.is_risk).length;
            const dueCount = myProjects.filter(p => p.is_due_soon).length;
            const completedCount = myProjects.filter(p => p.status === '完成').length;
            const myKpiRate = data.kpi_cards?.total_gmv_rate || 0;
            return [
              { title: '我负责的项目', value: myProjects.length, icon: <LedgerIcon name="rocket" style={{ fontSize: 22, color: 'var(--graphite)' }} />, color: 'var(--up)' },
              { title: '风险项目', value: riskCount, icon: <LedgerIcon name="warn" style={{ fontSize: 22, color: 'var(--down)' }} />, color: riskCount > 0 ? 'var(--down)' : 'var(--dim)' },
              { title: '即将到期', value: dueCount, icon: <LedgerIcon name="today" style={{ fontSize: 22, color: 'var(--downSoftText)' }} />, color: dueCount > 0 ? 'var(--downSoft)' : 'var(--dim)' },
              { title: '已完成', value: completedCount, icon: <LedgerIcon name="checkCircle" style={{ fontSize: 22, color: 'var(--up)' }} />, color: 'var(--up)' },
            ].map((card, idx) => (
              <Col xs={12} sm={12} xl={6} key={idx}>
                <Card className={["surface-card hover-lift", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 20 } }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
                    <div className="metric-label">{card.title}</div>
                    <div style={{ width: 36, height: 36, borderRadius: 0, background: 'var(--sunk)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      {card.icon}
                    </div>
                  </div>
                  <div className="metric-value" style={{ color: card.color }}>{card.value}</div>
                </Card>
              </Col>
            ));
          })()}
        </Row>

        {renderAiDigestCompact('我的 AI 提醒')}

        {/* 成员区：我的项目列表 + 快捷更新 */}
        <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
          <Col xs={24} lg={14}>
            <PanelCard
              title={<span><LedgerIcon name="rocket" style={{ color: 'var(--graphite)', marginRight: 8 }} />我的项目</span>}
              subtitle="我负责的项目 · 点击可快速更新"
              extra={<Button type="link" size="small" onClick={() => navigate('/projects')} className="ui-control">项目推进 →</Button>}
             className="surface-card ui-card">
              {(() => {
                const myProjects = (data.recent_projects || []).filter(p => p.owner_name === user?.name);
                if (myProjects.length === 0) {
                  return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="你名下还没有项目。项目在「重点工作」页新增，负责人选到你即可。" />;
                }
                return myProjects.map(p => (
                  /* 风险行底必须是 --downWash：红=达成、绿=风险是本项目刻意的语义，
                     用 --upWash 等于把「有风险」画成「已达成」（r7 M-20） */
                  <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', marginBottom: 8, background: p.status === '风险' ? 'var(--downWash)' : 'var(--sunk)', borderRadius: 0 }}>
                    {p.status === '风险' && <Tag color="var(--down)" style={{ margin: 0, fontSize: 11.5 }}>风险</Tag>}
                    {p.is_due_soon && <Tag color="var(--downSoft)" style={{ margin: 0, fontSize: 11.5 }}>临期</Tag>}
                    <span style={{ flex: 1, fontSize: 14.5, color: 'var(--ink)', fontWeight: 500 }}>{p.name}</span>
                    <Progress type="circle" percent={p.progress_pct} size={32} strokeColor={getProgressColor(p.progress_pct)} />
                    <Button type="link" size="small" icon={<LedgerIcon name="edit" />} onClick={openTodayDrawer} className="ui-control">更新</Button>
                  </div>
                ));
              })()}
            </PanelCard>
          </Col>
          <Col xs={24} lg={10}>
            <PanelCard
              title={<span><LedgerIcon name="today" style={{ color: 'var(--downSoftText)', marginRight: 8 }} />我的待办</span>}
              subtitle="到期/风险/待更新"
             className="surface-card ui-card">
              {(() => {
                const myProjects = (data.recent_projects || []).filter(p => p.owner_name === user?.name);
                const todos = [];
                // 风险
                myProjects.filter(p => p.is_risk).forEach(p => todos.push({ text: `${p.name}`, type: 'risk' }));
                // 临期
                myProjects.filter(p => p.is_due_soon && !p.is_risk).forEach(p => todos.push({ text: `${p.name} 即将到期`, type: 'due' }));
                // 待更新
                const staleItems = staleProjects.filter(p => p.owner_name === user?.name);
                staleItems.forEach(p => todos.push({ text: `${p.name} ${p.days_since_update} 天未更新`, type: 'stale' }));
                if (todos.length === 0) {
                  return <Empty description="今天没有待办。有到期、有风险、或超 3 天未更新的项目会自动出现在这里。" image={Empty.PRESENTED_IMAGE_SIMPLE} />;
                }
                return todos.map((t, idx) => (
                  /* 同屏此前自相矛盾：risk 用达成红底 --upWash、due 用风险绿底 --downWash。
                     两者都是负面待办，统一 --downWash；靠左侧竖条区分严重度
                     （风险=实心 --down，临期=较浅的图形色 --downSoft，边框是图形不是文字，可用）。 */
                  <div key={idx} style={{ padding: '8px 12px', marginBottom: 6, background: t.type === 'stale' ? 'var(--sunk)' : 'var(--downWash)', borderLeft: `3px solid ${t.type === 'risk' ? 'var(--down)' : t.type === 'due' ? 'var(--downSoft)' : 'var(--line)'}`, borderRadius: 0, fontSize: 14.5 }}>
                    {t.text}
                  </div>
                ));
              })()}
            </PanelCard>
          </Col>
        </Row>

        {/* 成员区：快捷操作 */}
        <Row gutter={[16, 16]}>
          <Col span={24}>
            <PanelCard title="快捷入口" subtitle="常用功能快速到达" className="surface-card ui-card">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12 }}>
                {[
                  { label: '项目推进', icon: <LedgerIcon name="rocket" />, path: '/projects', color: 'var(--graphite)' },
                  { label: '月度任务', icon: <LedgerIcon name="profile" />, path: '/monthly-tasks', color: 'var(--graphite)' },
                  { label: '季度成果', icon: <LedgerIcon name="star" />, path: '/achievements', color: 'var(--graphite)' },
                  { label: '周报复盘', icon: <LedgerIcon name="dashboard" />, path: '/weekly-reports', color: 'var(--up)' },
                ].map(item => (
                  <Card key={item.label} className={["surface-card hover-lift", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 16, cursor: 'pointer', textAlign: 'center' } }} onClick={() => navigate(item.path)}>
                    <div style={{ fontSize: 30, marginBottom: 6 }}>{item.icon}</div>
                    <div style={{ fontWeight: 600, fontSize: 14.5, color: item.color }}>{item.label}</div>
                  </Card>
                ))}
              </div>
            </PanelCard>
          </Col>
        </Row>

        {/* 今日更新 Drawer（成员版） */}
        <PanelModal
          title={<span><LedgerIcon name="edit" style={{ color: 'var(--graphite)', marginRight: 8 }} />快速更新 · {dayjs().format('M月D日')}</span>}
          open={todayDrawerVisible}
          onClose={() => setTodayDrawerVisible(false)}
          width={720}
          extra={<Button onClick={() => setTodayDrawerVisible(false)} className="ui-control">关闭</Button>}
        >
          {/* 今日摘要卡片 */}
          <Row gutter={[12, 12]} style={{ marginBottom: 20 }}>
            <Col span={8}>
              <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 14 } }}>
                <div className="metric-label">风险项目</div>
                <div className="metric-value" style={{ fontSize: 22, color: todayColor('projects', todayProjects.filter(p => p.is_risk && p.owner_name === user?.name).length > 0 ? 'var(--down)' : 'var(--dim)') }}>{todayNum('projects', todayProjects.filter(p => p.is_risk && p.owner_name === user?.name).length)}</div>
              </Card>
            </Col>
            <Col span={8}>
              <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 14 } }}>
                <div className="metric-label">待更新</div>
                <div className="metric-value" style={{ fontSize: 22, color: todayColor('stale', todayStale.filter(p => p.owner_name === user?.name).length > 0 ? 'var(--downSoft)' : 'var(--down)') }}>{todayNum('stale', todayStale.filter(p => p.owner_name === user?.name).length)}</div>
              </Card>
            </Col>
            <Col span={8}>
              <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 14 } }}>
                <div className="metric-label">今日变更</div>
                <div className="metric-value" style={{ fontSize: 22, color: 'var(--faint)' }}>{todayNum('changes', todayChanges.length)}</div>
              </Card>
            </Col>
          </Row>
          {todayRetryBar}

          {/* 待更新项目 */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontWeight: 600, fontSize: 14.5, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
              待更新项目
            </div>
            {(() => {
              if (todayErrors.stale) return <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0 }}>这份清单没能加载，暂时看不到是否有未更新项目</div>;
              const myStale = todayStale.filter(p => p.owner_name === user?.name);
              if (myStale.length === 0) return <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0 }}>所有项目均近期更新 </div>;
              return myStale.map(p => {
                const sl = getStaleLevel(p.days_since_update);
                return (
                  <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', marginBottom: 8, background: sl.bg, borderRadius: 0 }}>
                    <span style={{ fontSize: 14.5 }}></span>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 14.5, fontWeight: 500, color: 'var(--ink)' }}>{p.name}</div>
                    </div>
                    <Tag color={sl.level === 'critical' ? 'var(--down)' : sl.level === 'var(--downSoft)' ? 'var(--downSoft)' : 'var(--downSoft)'} style={{ fontSize: 11.5 }}>{sl.label}</Tag>
                    <Button type="link" size="small" icon={<LedgerIcon name="edit" />} onClick={() => { setTodayDrawerVisible(false); navigate('/projects'); }} className="ui-control">前往更新</Button>
                  </div>
                );
              });
            })()}
          </div>

          {/* 快捷入口 */}
          <div style={{ background: 'var(--upWash)', borderRadius: 0, padding: 16 }}>
            <div style={{ fontWeight: 600, fontSize: 14.5, color: 'var(--up)', marginBottom: 8 }}>快捷入口</div>
            <div style={{ fontSize: 13, color: 'var(--dim)', lineHeight: 2 }}>
              <div><strong>项目推进</strong>：维护项目进度、状态、风险 — <Button type="link" size="small" onClick={() => { setTodayDrawerVisible(false); navigate('/projects'); }} className="ui-control">前往 →</Button></div>
              <div><strong>月度任务</strong>：更新月度工作进展 — <Button type="link" size="small" onClick={() => { setTodayDrawerVisible(false); navigate('/monthly-tasks'); }} className="ui-control">前往 →</Button></div>
              <div><strong>季度成果</strong>：录入和更新成果 — <Button type="link" size="small" onClick={() => { setTodayDrawerVisible(false); navigate('/achievements'); }} className="ui-control">前往 →</Button></div>
            </div>
          </div>
        </PanelModal>
      </div>
    );
  }

  // ===== 管理员/部门负责人首页（原有仪表盘） =====
  return (
    <div className={["app-page", 'ui-page-dashboard'].filter(Boolean).join(' ')}>
      <PageHeader
        help="dashboard"
        title={canonicalRole === 'super_admin' ? '经营主控台' : '部门主控台'}
        subtitle={`${data.current_year}年 · ${modeLabel} · 本周状态、待办事项与风险一览`}
        extra={[
          <Segmented
            key="mode" value={viewMode} onChange={(v) => setViewMode(v)}
            options={[{ label: `${data.current_quarter} 季度`, value: 'quarter' }, { label: '全年累计', value: 'year' }]}
           className="ui-field"/>,
          <Button key="forecast" type="primary" ghost icon={<LedgerIcon name="rise" />} onClick={() => navigate('/forecast')} className="ui-control">经营预测</Button>,
          <Button key="today" type="primary" ghost icon={<LedgerIcon name="today" />} onClick={openTodayDrawer} className="ui-control">今日更新</Button>,
          <Button key="ai" icon={<LedgerIcon name="agent" />} onClick={() => window.__aiAssistant?.openDrawer('today_judgment')} className="ui-control">AI 分析</Button>,
          can(role, 'weekly_report.generate') && <StatusButton key="report" type="primary" icon={<LedgerIcon name="report" />} onClick={handleGenerateReport} successText="已生成" errorText="生成失败" className="ui-control">生成周报</StatusButton>,
        ]}
      />

      {/* ===== 首屏主角带（视觉升级一期）：GMV 主角 8 + 利润/今日三件事 4。
           六格同尺寸 KPI 带退役；节奏差并进主角双条；风险/到期/超期成为「今天要盯的」三行 ===== */}
      <HeroBand
        gmv={bandItems[0]}
        profit={bandItems[1]}
        timeProgress={timeProgress}
        watch={[
          // 「今天要盯的」三行全部锚定今天（7 日内到期挪去下方「本周要盯的」）
          { key: 'risk', label: '风险项目', count: riskCount, tone: 'down', hint: '需要立即处置', okText: '当前无风险项', to: '/projects' },
          { key: 'due', label: '今日到期', count: todayDueCount, tone: 'downSoft', hint: '重点工作', okText: '今日无到期', to: '/today' },
          { key: 'stale', label: '超 3 天未更新', count: staleCount ?? 0, tone: 'downSoft', hint: '进度已断更', okText: '推进记录完整', to: '/today' },
        ]}
      />

      {renderAiDigestCompact('AI 经营提醒')}

      {/* ===== 重点业务指标：CPS / 学习会员等，各自独立口径，不并入部门总计 ===== */}
      {secondaryKpiCards.length > 0 && (
        <>
          <div className="section-title">重点业务指标</div>
          <MetricBand items={[...secondaryBandItems, ...deptBandItems]} dense />
        </>
      )}

      {/* ===== 经营预测速览（手机上默认折叠，见 MobileFold）===== */}
      <MobileFold title="经营预测速览" hint="全年达成概率">
        <ForecastGlance />
      </MobileFold>

      {/* 季度回退提示 */}
      {showQuarterFallback && (
        <div style={{ marginBottom: 24, padding: '12px 20px', background: 'var(--downWash)', border: '1px solid var(--downWash)', borderRadius: 0, display: 'flex', alignItems: 'center', gap: 10 }}>
          <LedgerIcon name="alert" style={{ fontSize: 17, color: 'var(--downSoftText)' }} />
          <span style={{ fontSize: 14.5, color: 'var(--downSoftText)' }}>
            当前季度（{data.current_quarter}）暂无数据，已自动切换至 <strong>{data.effective_quarter}</strong> 季度数据
          </span>
        </div>
      )}

      {/* ===== 本周要盯的 + 目标偏差：并排两栏（2026-08-29 产品决策）。
           「风险」一词只归 status=风险 的项目（上方「今天要盯的」+ 这条 alert-strip），
           本栏是周时间箱的盯办清单，不再与风险混叫。 ===== */}
      <div className="section-title">
        本周要盯的与目标偏差
        <span className="section-title-sub">7 日内到期 / 断更 / 周关注 / 完成率落后于时间进度</span>
      </div>
      {riskCount > 0 && (
        <div className="alert-strip">
          <span className="alert-strip-txt">当前有 {riskCount} 个风险项目需要关注</span>
          <Button type="link" size="small" onClick={() => navigate('/projects?lens=risk')} className="ui-control">查看详情 →</Button>
        </div>
      )}
      <div className="dash-split">
        <div className="rm">
          <div className="rm-title">本周要盯的<button type="button" onClick={openTodayDrawer}>查看详情 →</button></div>
          {(() => {
            const reminders = [];
            const seen = new Set();
            const add = (r) => { const k = `${r.type}_${r.text}`; if (!seen.has(k)) { seen.add(k); reminders.push(r); } };
            if (todayDueCount > 0) add({ type: 'due_today', text: `${todayDueCount} 个项目今日到期`, count: todayDueCount });
            const dueSoon = data.due_soon_projects || [];
            if (dueSoon.length > 0) add({ type: 'due_soon', text: `${dueSoon.length} 个项目 7 天内到期`, count: dueSoon.length });
            // 风险项目不在此重复——它在「今天要盯的」与上方红条里，一个事实一个出口
            (data.week_focus || []).forEach(f => add(f));
            const staleN = staleProjects.length;
            if (staleN > 0) add({ type: 'stale', text: `${staleN} 个项目超过 3 天未更新`, count: staleN });
            if (reminders.length === 0) return <div className="rm-none">本周暂无需要盯办的事项</div>;
            const toneOf = (t) => (t === 'due_today' ? 'down' : t === 'due_soon' || t === 'stale' ? 'downSoft' : 'graphite');
            return (
              <div className="rm-list">
                {reminders.map((r, idx) => (
                  <div className="rm-row" key={idx}>
                    <i style={{ background: `var(--${toneOf(r.type)})` }} />
                    <span>{r.text}</span>
                    <b>{r.count}</b>
                  </div>
                ))}
              </div>
            );
          })()}
        </div>

        <div className="rm">
          <div className="rm-title">目标偏差<span>完成率落后于时间进度</span></div>
          {(() => {
            const deviating = (data.kpi_cards?.dept_cards || []).filter(d => d.gmv_status === 'error' && Number(d.gmv_target) > 0);
            const primaryBad = primaryKpiCards.filter(c => c.status === 'error');
            if (deviating.length === 0 && primaryBad.length === 0) {
              return <div className="rm-none rm-none-ok">各项指标均不落后于时间进度</div>;
            }
            return (
              <div className="rm-list">
                {primaryBad.map((c, idx) => (
                  <div className="rm-row" key={`p-${idx}`}>
                    <i style={{ background: 'var(--down)' }} /><span>{c.title}</span><b>{c.value}</b>
                  </div>
                ))}
                {deviating.map((d) => (
                  <div className="rm-row" key={d.dept_id}
                    role="button" tabIndex={0} onClick={() => navigate('/kpis')}>
                    <i style={{ background: 'var(--down)' }} />
                    <span>{d.dept_name} GMV</span>
                    <b>{Number(d.gmv_rate).toFixed(1)}%<em> / 时间进度 {timeProgress.toFixed(0)}%</em></b>
                  </div>
                ))}
              </div>
            );
          })()}
        </div>
      </div>

      {/* ===== 到期甘特 + 状态华夫图（设计方案 §4.1-4）；手机上默认折叠 ===== */}
      <MobileFold title="重点工作节奏 · 日实收热力" hint="甘特 / 热力">
        <div className="section-title">
          重点工作节奏 · 日实收热力
          <span className="section-title-sub">左：重点工作距到期天数 · 右：CPS 每日实收，越深越高</span>
        </div>
        <div className="dash-split">
          <DueGantt
            items={data.gantt_projects || []}
            nearDays={data.gantt_near_days || 14}
            windowKind={data.gantt_window || 'near'}
            narrow={isNarrow}
          />
          <DailyHeatmap />
        </div>
      </MobileFold>

      {/* ===== 快捷入口；手机上折叠——导航抽屉里已有全部入口 ===== */}
      <MobileFold title="常用入口">
      <div className="section-title">常用入口</div>
      <div className="quick-grid">
        {[
          { label: '今日更新', desc: '查看变更与待办', action: openTodayDrawer },
          { label: '重点工作', desc: '项目数据唯一维护入口', path: '/projects' },
          { label: '本周管理', desc: '过程管理，自动汇总', path: '/week' },
          { label: '周报复盘', desc: '结果输出，自动生成', path: '/weekly-reports' },
        ].map((item) => (
          <button type="button" key={item.label} className="quick-item"
            onClick={() => (item.action ? item.action() : navigate(item.path))}>
            <span className="quick-label">{item.label}</span>
            <span className="quick-desc">{item.desc}</span>
          </button>
        ))}
      </div>
      </MobileFold>

      {/* ===== 今日更新 Drawer（从驾驶舱弹出） ===== */}
      <PanelModal
        title={<span><LedgerIcon name="today" style={{ color: 'var(--graphite)', marginRight: 8 }} />今日更新 · {dayjs().format('M月D日 dddd')}</span>}
        open={todayDrawerVisible}
        onClose={() => setTodayDrawerVisible(false)}
        width={720}
        extra={<Button onClick={() => setTodayDrawerVisible(false)} className="ui-control">关闭</Button>}
      >
        {/* 今日摘要卡片 */}
        <Row gutter={[12, 12]} style={{ marginBottom: 20 }}>
          <Col span={8}>
            <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 14 } }}>
              <div className="metric-label">风险项目</div>
              <div className="metric-value" style={{ fontSize: 22, color: todayColor('projects', todayProjects.filter(p => p.is_risk).length > 0 ? 'var(--down)' : 'var(--dim)') }}>{todayNum('projects', todayProjects.filter(p => p.is_risk).length)}</div>
              <div className="subtle-text" style={{ fontSize: 11.5 }}>{todayErrors.projects ? '未能加载' : todayProjects.filter(p => p.is_risk).length > 0 ? '需关注' : '无风险'}</div>
            </Card>
          </Col>
          <Col span={8}>
            <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 14 } }}>
              <div className="metric-label">待更新</div>
              <div className="metric-value" style={{ fontSize: 22, color: todayColor('stale', todayStale.length > 0 ? 'var(--downSoft)' : 'var(--down)') }}>{todayNum('stale', todayStale.length)}</div>
              <div className="subtle-text" style={{ fontSize: 11.5 }}>{todayErrors.stale ? '未能加载' : '超3天未更新'}</div>
            </Card>
          </Col>
          <Col span={8}>
            <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 14 } }}>
              <div className="metric-label">数据变更</div>
              <div className="metric-value" style={{ fontSize: 22, color: 'var(--faint)' }}>{todayNum('changes', todayChanges.length)}</div>
              <div className="subtle-text" style={{ fontSize: 11.5 }}>{todayErrors.changes ? '未能加载' : '条操作记录'}</div>
            </Card>
          </Col>
        </Row>
        {todayRetryBar}

        {/* 今日变更流 */}
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontWeight: 600, fontSize: 14.5, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
            今日变更
            {/* 角标也要跟着错误态收口：这一栏加载失败时 state 里可能还留着上一次的旧数组，
                标题挂着「12」、正文却写「没能加载」，三处自相矛盾比不显示更糟。 */}
            {!todayErrors.changes && todayChanges.length > 0 && <Badge count={todayChanges.length} style={{ backgroundColor: 'var(--up)' }} />}
          </div>
          {todayErrors.changes ? (
            <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0, fontSize: 13 }}>变更流没能加载，不代表今天没有变更</div>
          ) : todayChanges.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0 }}>
              <LedgerIcon name="today" style={{ fontSize: 22, marginBottom: 6, display: 'block', opacity: 0.4 }} />
              <div style={{ fontSize: 13 }}>今日暂无数据变更</div>
            </div>
          ) : (
            <div style={{ maxHeight: 240, overflowY: 'auto', background: 'var(--sunk)', borderRadius: 0, padding: '8px 12px' }}>
              {todayChanges.slice(0, 30).map((c, idx) => renderChangeItem(c, idx, Math.min(todayChanges.length, 30)))}
            </div>
          )}
        </div>

        {/* 待更新项目 */}
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontWeight: 600, fontSize: 14.5, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
            待更新项目
            {!todayErrors.stale && todayStale.length > 0 && <Badge count={todayStale.length} style={{ backgroundColor: 'var(--downSoft)' }} />}
          </div>
          {todayErrors.stale ? (
            <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0, fontSize: 13 }}>这份清单没能加载，暂时看不到是否有未更新项目</div>
          ) : todayStale.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0 }}>所有项目均近期更新 </div>
          ) : (
            todayStale.map(p => {
              const sl = getStaleLevel(p.days_since_update);
              return (
                <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', marginBottom: 8, background: sl.bg, borderRadius: 0 }}>
                  <span style={{ fontSize: 14.5 }}></span>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 14.5, fontWeight: 500, color: 'var(--ink)' }}>{p.name}</div>
                    <div className="subtle-text" style={{ fontSize: 11.5 }}>{p.Department?.name} · {p.owner_name}</div>
                  </div>
                  <Tag color={sl.level === 'critical' ? 'var(--down)' : sl.level === 'var(--downSoft)' ? 'var(--downSoft)' : 'var(--downSoft)'} style={{ fontSize: 11.5 }}>
                    {sl.label}
                  </Tag>
                  <Button type="link" size="small" icon={<LedgerIcon name="edit" />} onClick={() => { setTodayDrawerVisible(false); navigate('/projects'); }} className="ui-control">
                    前往更新
                  </Button>
                </div>
              );
            })
          )}
        </div>

        {/* 快捷录入入口 */}
        <div style={{ background: 'var(--upWash)', borderRadius: 0, padding: 16 }}>
          <div style={{ fontWeight: 600, fontSize: 14.5, color: 'var(--up)', marginBottom: 8 }}>快捷录入</div>
          <div style={{ fontSize: 13, color: 'var(--dim)', lineHeight: 2 }}>
            <div><strong>项目推进</strong>：维护项目进度、状态、风险（唯一填写入口） — 
              <Button type="link" size="small" onClick={() => { setTodayDrawerVisible(false); navigate('/projects'); }} className="ui-control">前往 →</Button>
            </div>
            <div><strong>本周管理</strong>：查看本周重点与风险汇总（自动生成） — 
              <Button type="link" size="small" onClick={() => { setTodayDrawerVisible(false); navigate('/week'); }} className="ui-control">前往 →</Button>
            </div>
            <div><strong>周报与复盘</strong>：输出本周总结（自动生成，可补充管理评语） — 
              <Button type="link" size="small" onClick={() => { setTodayDrawerVisible(false); navigate('/weekly-reports'); }} className="ui-control">前往 →</Button>
            </div>
          </div>
        </div>
      </PanelModal>

    </div>
  );
}

export default DashboardPage;

/**
 * KPI 数字组件 — 数字过冲落定动画（Confidence Settle）
 * 必须是独立组件才能使用 hook
 */
