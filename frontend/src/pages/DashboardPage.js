import { isContinuous, projectMetricText, operatingStatusOf } from '../utils/projectManagement';
import ManagementDashboard from '../components/dashboard/ManagementDashboard';
import React, { useEffect, useState, useRef, useCallback } from 'react';
import { Row, Col, Card, Tag, Button, message, Progress, Badge, Tooltip } from 'antd';
import EmptyState from '../components/EmptyState';
import PanelModal from '../components/ui/PanelModal';
import { useNavigate, useSearchParams } from 'react-router-dom';
import ReportingPeriodPicker from '../components/ui/ReportingPeriodPicker';
import { readReportingPeriod, reportingPeriodKey, reportingPeriodLabel } from '../utils/reportingPeriod';
import { api, useAuth } from '../hooks/useAuth';
import { can, canUser, getCanonicalRole, homeRouteFor } from '../permissions/ability';
import dayjs from 'dayjs';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import { getProgressColor, tableLabelOf, notifyFetchError } from '../utils/constants';
import { fmtInt, fmtPct } from '../utils/format';
import { fetchPersonalDigest, markPersonalDigestRead } from '../services/aiService';
import StatusButton from '../components/ui/motion/StatusButton';
import HeroBand from '../components/ui/HeroBand';
import CockpitBand from '../components/ui/CockpitBand';
import CockpitGallerySection from '../components/ui/CockpitGallerySection';
import MobileFold from '../components/ui/MobileFold';
import { paceTokenName } from '../theme/tokens';
import DueGantt from '../components/ui/DueGantt';
import DailyHeatmap from '../components/ui/DailyHeatmap';
import PageSkeleton from '../components/ui/PageSkeleton';
import LedgerIcon from '../components/ui/LedgerIcon';
import useMediaQuery from '../hooks/useMediaQuery';
import useHealth from '../hooks/useHealth';
// 驾驶舱环廊式（2026-09-05）：所有 .ck-* 规则集中一处，随本页 chunk 加载
import '../styles/cockpit.css';

// 「我负责」按稳定主键 owner_user_id 匹配（按 owner_name 同名会串）；
// 老数据没回填 owner_user_id 的才退回按名字认
function isMyProject(p, user) {
  if (!p || !user) return false;
  if (p.owner_user_id != null) return String(p.owner_user_id) === String(user.id);
  return !!p.owner_name && p.owner_name === user.name;
}

// 入场编排是否已播过（模块级 = 本次打开网页内有效；刷新 / 重新打开网页会再播一次）
let cockpitIntroPlayed = false;

function MemberDashboardPage() {
  const [dashboardSnapshot, setDashboardSnapshot] = useState(null);
  const [forbidden, setForbidden] = useState(false);
  const [loading, setLoading] = useState(true);
  // 驾驶舱入场编排只在「本次打开网页后首次进入主控台」时播放（2026-09-23 用户拍板）：
  // 旧实现每次回到主控台都重挂、完整重播约 2.1 秒。编排播完摘掉 ck-intro，之后挂载的块不补播。
  const [intro, setIntro] = useState(() => !cockpitIntroPlayed);
  const [periodParams, setPeriodParams] = useSearchParams();
  const selectedPeriod = readReportingPeriod(periodParams);
  const { mode: viewMode, year: selectedYear, quarter: selectedQuarter } = selectedPeriod;
  const requestKey = reportingPeriodKey(selectedPeriod);
  const setPeriod = patch => setPeriodParams(previous => {
    const next = new URLSearchParams(previous);
    Object.entries({ ...readReportingPeriod(previous), ...patch }).forEach(([key, value]) => next.set(key, String(value)));
    return next;
  });
  const [dashboardError, setDashboardError] = useState(false);
  // The selected request and the last successful presentation can differ while loading.
  // Store the successful payload and its scope together; never relabel old numbers.
  const data = dashboardSnapshot?.data || null;
  const displayedMode = dashboardSnapshot?.mode || viewMode;
  const displayedPeriod = { mode: displayedMode, year: dashboardSnapshot?.year ?? selectedYear, quarter: dashboardSnapshot?.quarter ?? selectedQuarter };
  const currentPeriod = readReportingPeriod(new URLSearchParams());
  const isCurrentView = displayedPeriod.year === currentPeriod.year && (displayedMode === 'year' || displayedPeriod.quarter === currentPeriod.quarter);
  const cockpitReady = !!data && !forbidden;
  useEffect(() => {
    if (!intro || !cockpitReady) return undefined;
    cockpitIntroPlayed = true;
    const t = setTimeout(() => setIntro(false), 2300);   // 最长一段（描线 .4s + 1.6s）播完再摘
    return () => clearTimeout(t);
  }, [intro, cockpitReady]);


  // ===== 指标带走势（设计方案 §4.1-2）=====
  // 历史值由后端回放 audit_logs 得出，与经营预测同源；走势末点必然等于卡片当前值。
  const [trendSnapshot, setTrendSnapshot] = useState(null);
  const trend = trendSnapshot?.key === dashboardSnapshot?.key ? trendSnapshot?.data : null;
  useEffect(() => {
    let alive = true;
    setTrendSnapshot(null);
    api.get(`/dashboard/trend?weeks=8&mode=${viewMode}&year=${selectedYear}&quarter=${selectedQuarter}`)
      .then((res) => { if (alive && res?.code === 0) setTrendSnapshot({ key: requestKey, data: res.data }); })
      .catch(() => { /* 取不到就不画走势线，不用假数据顶替 */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- requestKey 由 viewMode / 年 / 季拼成，变化即重拉，是正确的间接依赖
  }, [requestKey]);

  // 首屏双主角的收敛带要分位预测与全年目标 —— 复用预测速览同一个接口。
  // 取不到就不画收敛带(不留空轨假装有预测)。
  const [heroForecast, setHeroForecast] = useState(null);
  useEffect(() => {
    let alive = true;
    api.post('/dashboard/forecast', {})
      .then((res) => {
        if (!alive) return;
        if (res?.code !== 0) { setHeroForecast({ gmv: null, profit: null }); return; }
        // 两个口径都取：季度视图给本季收官（horizons[0] + achievement.current_quarter），
        // 全年视图给全年收官（horizons[3] + achievement.full_year）。2026-09-06 用户反馈：
        // 「选当前季度时预测就该是季度的」。后端给的是 P25/P75 四分位带，字段按实际口径，不许对不上。
        const pick = (name) => {
          const ind = (res.data?.indicators || []).find((i) => i.name === name);
          if (!ind) return null;
          const hs = ind.horizons || [];
          // v10：带上状态（已锁定 / 待录入 / 数据不足）与方法、区间宽度；状态不是 normal 时卡上不写概率
          const band = (h, ach, scope, note) => (!h || h.p50 == null ? null : {
            scope, lo: h.p25, p50: h.p50, hi: h.p75, target: ach?.target ?? note?.target ?? null, prob: ach?.prob_pct ?? null,
            state: ach?.state || h.state || null, method: h.method || null, intervalPct: h.interval_pct ?? null,
            note: note?.reason || null,
          });
          return {
            quarter: band(hs.find((h) => h.key === 'current_quarter') || hs[0], ind.achievement?.current_quarter, 'quarter', ind.achievement?.current_quarter_state),
            year: band(hs.find((h) => h.key === 'full_year') || hs[3], ind.achievement?.full_year, 'year'),
          };
        };
        setHeroForecast({ gmv: pick('GMV'), profit: pick('净利润') });
      })
      // 预测拿不到不影响主控台其余部分；但要把"等待中"落成"没有"，否则主角卡会一直给收敛带留空位
      .catch(() => { if (alive) setHeroForecast({ gmv: null, profit: null }); });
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
  const canReadCps = can(role, 'cps.read', user?.cps_role, user?.aso_role);
  const isMember = canonicalRole === 'department_member';

  // 今日更新 Drawer
  const [todayDrawerVisible, setTodayDrawerVisible] = useState(false);
  const [todayChanges, setTodayChanges] = useState([]);
  // 今日抽屉取数中：先开后取，取到之前不能把初始空数组画成「所有项目均近期更新 / 0」（2026-09-23）
  const [todayLoading, setTodayLoading] = useState(false);
  const [todayStale, setTodayStale] = useState([]);
  const [todayProjects, setTodayProjects] = useState([]);
  // 三块数据各自的加载失败标记：某块挂了就在卡上显示「—」，不拿 0 冒充"今天没事"
  const [todayErrors, setTodayErrors] = useState({});

  // ===== 驾驶舱环廊式（2026-09-05）=====
  // 环廊槽位 / 更新弹层 / 右栏悬停都住在 CockpitGallerySection 里（每几秒变一次，不能让整页跟着重渲染）
  // ≥1620 右栏侧置；以下内联到环廊下方。手机档（≤767，与外壳 < 768 同一断点）环廊退化为竖排列表（触屏上滚轮 / 3D 都是死路）
  const wide = useMediaQuery('(min-width: 1620px)');
  const mobile = useMediaQuery('screen and (max-width: 767px)');
  // 甘特刻度在窄屏做减法而不是缩字号（方案 §5-7）。hook 必须在任何条件 return 之前调用。
  const isNarrow = useMediaQuery('(max-width: 1099px)');
  // 无 CPS 权限时热力整块不渲染，时间轴要铺满整行
  const [heatAvailable, setHeatAvailable] = useState(() => can(user?.role || 'dept_staff', 'cps.read', user?.cps_role, user?.aso_role));
  const onHeatAvailability = useCallback((v) => setHeatAvailable(v), []);
  // 数据口径状态条：/health 往返毫秒 —— 与顶栏心跳共用同一个单例探针（hooks/useHealth），不再各开定时器
  const health = useHealth();
  const sync = health.pending ? null : { ok: health.ok, ms: health.ms };

  // 只有驾驶舱数据依赖 viewMode(季度/全年)；切换视图时重新拉取。
  const dashSeq = useRef(0);
  useEffect(() => {
    fetchDashboard();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 同上：按 requestKey 重拉，fetchDashboard 每次渲染新建
  }, [requestKey]);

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
    setDashboardError(false);
    try {
      const res = await api.get(`/dashboard?mode=${viewMode}&year=${selectedYear}&quarter=${selectedQuarter}`);
      if (seq !== dashSeq.current) return;
      if (res.code === 0) {
        setDashboardSnapshot({ key: requestKey, ...selectedPeriod, data: res.data });
        setForbidden(false);
      } else throw res;
    } catch (err) {
      if (seq !== dashSeq.current) return;
      // axios 拦截器 reject 的是响应体本身：403 读 err.code，不是 err.response.status。
      // 403 = 没有这个页面的权限（渠道账号就是这样），不是故障，别弹「获取失败」吓人。
      if (err?.code === 403 || err?.status === 403) setForbidden(true);
      else {
        setDashboardError(true);
        notifyFetchError(err, '获取仪表盘数据失败');
      }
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

  // 已读回写（2026-10）：点一条标一条，「全部已读」标今天全部；先改本地再回写，失败不打扰
  const markDigestRead = async (item) => {
    if (item && (!item.id || item.is_read)) return;
    setAiDigest((prev) => (prev ? { ...prev, items: (prev.items || []).map((i) => (!item || i.id === item.id ? { ...i, is_read: true } : i)) } : prev));
    try { await markPersonalDigestRead(item ? item.id : undefined); } catch (err) { /* 静默 */ }
  };

  // 打开今日更新 Drawer 并加载数据。
  // Promise.all 时任一接口失败，三个 state 一起不更新，抽屉照样渲染「风险 0 / 待更新 0 / 今日变更 0」——
  // 一条一闪而过的 toast 换来三个假的"今天没事"。改为各卡独立降级：谁挂了谁显示「—」。
  const openTodayDrawer = async () => {
    setTodayDrawerVisible(true);
    setTodayLoading(true);
    setTodayErrors({});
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
    setTodayLoading(false);
    if (Object.keys(errs).length) message.error('部分今日数据没能加载，卡片以「—」标出');
  };

  // 抽屉里的计数：该块加载失败就是「—」，颜色退回中性，不参与风险配色
  const todayNum = (key, count) => (todayLoading ? '…' : todayErrors[key] ? '—' : count);
  const todayColor = (key, color) => (todayLoading || todayErrors[key] ? 'var(--faint)' : color);
  const todayPending = <div className="today-pending" role="status">读取中…</div>;
  const todayLoadFailed = Object.keys(todayErrors).length > 0;
  const todayRetryBar = todayLoadFailed ? (
    <div style={{ marginBottom: 16, padding: '8px 12px', background: 'var(--sunk)', fontSize: 'var(--fs-5)', color: 'var(--dim)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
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
  if (loading && !data) return <PageSkeleton variant="cockpit" />;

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
        <Button key="retry" type="primary" onClick={fetchDashboard} className="ui-control">重新加载</Button>
      ]} />
      <div style={{ textAlign: 'center', padding: 80, color: 'var(--faint)' }}>
        <LedgerIcon name="alert" style={{ fontSize: 40, marginBottom: 16, display: 'block' }} />
        <div>仪表盘数据加载失败，请稍后重试</div>
      </div>
    </div>
  );

  const modeLabel = reportingPeriodLabel(displayedPeriod);
  const requestedLabel = reportingPeriodLabel(selectedPeriod);
  const dashboardNotice = (loading || dashboardError || dashboardSnapshot?.key !== requestKey) && (
    <div className="ck-note" role={dashboardError ? 'alert' : 'status'}>
      <span>{dashboardError
        ? `${requestedLabel}加载失败，仍显示上次成功加载的${modeLabel}数据。`
        : `正在加载${requestedLabel}，仍显示上次成功加载的${modeLabel}数据。`}</span>
      {dashboardError && <Button size="small" onClick={fetchDashboard} className="ui-control">重试加载</Button>}
    </div>
  );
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
  const periodControls = <ReportingPeriodPicker key="period" {...selectedPeriod} onChange={setPeriod}
    onCurrent={requestKey === reportingPeriodKey(currentPeriod) ? undefined : () => setPeriod(currentPeriod)} />;
  const scopeNotice = <div className="ck-note ck-period-scope" role="status">
    <span>{data.has_period_data === false ? `${modeLabel}暂无指标记录，未自动切换其他期间。` : `${modeLabel}指标为该期间最新录入值，走势末点含期后补录。`}{!isCurrentView ? '非当前期间不显示当前预测。' : ''} 今日到期、风险和待办仍按今天计算，不是历史快照。</span>
  </div>;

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

  // 缺失点（null）不按 0 相减：走势任一端历史不可恢复时不显示「较上周」涨幅
  const lastDelta = (arr) => {
    if (!Array.isArray(arr) || arr.length < 2) return null;
    const prev = arr[arr.length - 2];
    const last = arr[arr.length - 1];
    if (prev == null || last == null) return null;
    return Math.round((last - prev) * 10) / 10;
  };

  const bandItems = [
    {
      key: 'gmv', label: '部门 GMV',
      hideDelta: !isCurrentView,
      value: data.has_period_data === false ? null : data.kpi_cards?.total_gmv_actual, unit: '万元',
      delta: lastDelta(trend?.gmv), deltaUnit: '万元',
      series: trend?.gmv, partial: !!trend?.partial_last,
      rate: data.kpi_cards?.total_gmv_rate, timeProgress,
      tone: paceTokenName(data.kpi_cards?.total_gmv_rate, timeProgress),
      // 目标口径跟视图走：后端在 mode=year 时返回的就是全年目标，
      // 写死「本季目标」会在全年视角下把全年盘子标成一个季度的盘子。
      hint: `${displayedMode === 'year' ? '全年目标' : isCurrentView ? '本季目标' : '所选季度目标'} ${fmtInt(data.kpi_cards?.total_gmv_target)} 万元`,
      forecast: isCurrentView ? heroForecast?.gmv?.[displayedMode === 'year' ? 'year' : 'quarter'] || null : null, forecastPending: isCurrentView && heroForecast === null,
    },
    {
      key: 'profit', label: '部门利润',
      hideDelta: !isCurrentView,
      value: data.has_period_data === false ? null : data.kpi_cards?.total_profit_actual, unit: '万元',
      delta: lastDelta(trend?.profit), deltaUnit: '万元',
      series: trend?.profit, partial: !!trend?.partial_last,
      rate: data.kpi_cards?.total_profit_rate, timeProgress,
      tone: paceTokenName(data.kpi_cards?.total_profit_rate, timeProgress),
      forecast: isCurrentView ? heroForecast?.profit?.[displayedMode === 'year' ? 'year' : 'quarter'] || null : null, forecastPending: isCurrentView && heroForecast === null,
      hint: `${displayedMode === 'year' ? '全年目标' : isCurrentView ? '本季目标' : '所选季度目标'} ${fmtInt(data.kpi_cards?.total_profit_target)} 万元`,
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

  // 目标偏差只收后端明确判为落后（error）的主指标：状态缺失是「未知」，不能当成落后列进偏差栏。
  const primaryKpiCards = [
    { title: '部门 GMV', rate: data.kpi_cards?.total_gmv_rate, status: data.kpi_cards?.total_gmv_status },
    { title: '部门利润', rate: data.kpi_cards?.total_profit_rate, status: data.kpi_cards?.total_profit_status },
  ];

  // 重点业务指标也走指标带。参考指标（学习会员）不背目标，只给实际值不给完成率，
  // 免得画出一条并不承诺的完成率条。
  // 各部门 GMV / 利润：后端 dept_cards 一直有返回，此前首页没展示；放进重点业务带填满一行
  const deptBandItems = (data.kpi_cards?.dept_cards || []).flatMap((d) => {
    const out = [];
    if (d.gmv_target > 0 || d.gmv_actual > 0) {
      out.push({
        key: `dept-gmv-${d.dept_id}`, label: `${d.dept_name} GMV`,
        value: d.gmv_actual, unit: '万元', rate: d.gmv_rate, timeProgress,
        tone: paceTokenName(d.gmv_rate, timeProgress), hint: `目标 ${fmtInt(d.gmv_target)} 万元`,
        // 走势与主角卡同源（audit_logs 回放），取不到就不画
        series: trend?.by_dept_gmv?.[d.dept_id] || null, partial: !!trend?.partial_last,
      });
    }
    if (d.profit_target > 0 || d.profit_actual > 0) {
      out.push({
        key: `dept-profit-${d.dept_id}`, label: `${d.dept_name}利润`,
        value: d.profit_actual, unit: '万元', rate: d.profit_rate, timeProgress,
        tone: paceTokenName(d.profit_rate, timeProgress), hint: `目标 ${fmtInt(d.profit_target)} 万元`,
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
      series: (b.indicator && trend?.by_indicator?.[b.indicator]) || null, partial: !!trend?.partial_last,
      tone: hasRate ? paceTokenName(b.rate, timeProgress) : 'graphite',
      hint: b.reference_note
        ? `目标 ${fmtInt(b.target)} ${unit} · ${b.reference_note}`
        : `目标 ${fmtInt(b.target)} ${unit}`,
    };
  });

  // 今日变化渲染（Drawer 内复用）
  const renderChangeItem = (c, idx, total) => {
    const tableLabel = tableLabelOf(c.table_name);
    const actionConfig = { create: { label: '新增', color: 'var(--up)', tag: 'var(--up)' }, update: { label: '更新', color: 'var(--upSoft)', tag: 'var(--upSoft)' }, delete: { label: '删除', color: 'var(--down)', tag: 'var(--down)' } }[c.action] || { label: c.action, color: 'var(--mute)', tag: 'var(--mute)' };
    return (
      <div key={c.id || idx} className="ledger-item-enter" style={{ '--stagger-index': Math.min(idx, 12), display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 0', borderBottom: idx < total - 1 ? '1px solid var(--sunk)' : 'none' }}>
        <div style={{ width: 6, height: 6, borderRadius: '50%', background: actionConfig.color, marginTop: 7, flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 'var(--fs-4)', color: 'var(--ink)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <Tag color={actionConfig.tag} style={{ margin: 0, fontSize: 'var(--fs-6)', lineHeight: '18px', padding: '0 4px' }}>{actionConfig.label}</Tag>
            <span>{tableLabel}</span>
            {c.operator_name && <span className="subtle-text" style={{ marginLeft: 4 }}>by {c.operator_name}</span>}
          </div>
          <div className="subtle-text" style={{ fontSize: 'var(--fs-6)', marginTop: 2 }}>{dayjs(c.created_at).format('HH:mm')}</div>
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
          {items.some((i) => i.id && !i.is_read) && (
            <button type="button" className="ai-strip-refresh" onClick={() => markDigestRead(null)}>全部已读</button>
          )}
          <button type="button" className="ai-strip-refresh" disabled={aiDigestLoading} onClick={fetchAiDigest}>
            {aiDigestLoading ? '刷新中…' : '刷新'}
          </button>
        </div>
        {items.length === 0 ? <div className="ai-strip-none">暂无必须处理的提醒</div> : (
          <div className="ai-strip-items">
            {items.map((item, idx) => {
              const hot = !item.is_read && (item.priority === 'high' || item.priority === 'urgent');
              const cls = ['ai-chip', hot ? 'ai-chip-hot' : '', item.is_read ? 'ai-chip-read' : ''].filter(Boolean).join(' ');
              return (
                <Tooltip key={item.id || idx} title={[item.description, item.suggested_action ? `建议：${item.suggested_action}` : '', item.id && !item.is_read ? '点击标为已读' : ''].filter(Boolean).join('｜')}>
                  <span
                    className={cls}
                    role={item.id && !item.is_read ? 'button' : undefined}
                    tabIndex={item.id && !item.is_read ? 0 : undefined}
                    onClick={() => markDigestRead(item)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); markDigestRead(item); } }}
                  >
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
          subtitle={`${modeLabel} · 我负责的项目与当前待办`}
          extra={[
            periodControls,
            <Button key="forecast" icon={<LedgerIcon name="rise" />} onClick={() => navigate('/forecast')} className="ui-control">当前预测</Button>,
            <Button key="today" type="primary" ghost icon={<LedgerIcon name="edit" />} onClick={openTodayDrawer} className="ui-control">快速更新</Button>,
          ]}
        />

        {dashboardNotice}
        {scopeNotice}
        {/* 成员区：我的项目概览 */}
        <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
          {(() => {
            const myProjects = (data.recent_projects || []).filter(p => isMyProject(p, user));
            const riskCount = myProjects.filter(p => p.is_risk).length;
            const dueCount = myProjects.filter(p => p.is_due_soon).length;
            const completedCount = myProjects.filter(p => p.status === '完成').length;
            return [
              { title: '我负责的项目', value: myProjects.length, icon: <LedgerIcon name="rocket" style={{ fontSize: 'var(--fs-2)', color: 'var(--graphite)' }} />, color: 'var(--up)' },
              { title: '风险项目', value: riskCount, icon: <LedgerIcon name="warn" style={{ fontSize: 'var(--fs-2)', color: 'var(--down)' }} />, color: riskCount > 0 ? 'var(--down)' : 'var(--dim)' },
              { title: '即将到期', value: dueCount, icon: <LedgerIcon name="today" style={{ fontSize: 'var(--fs-2)', color: 'var(--downSoftText)' }} />, color: dueCount > 0 ? 'var(--downSoftText)' : 'var(--dim)' },
              { title: '已完成', value: completedCount, icon: <LedgerIcon name="checkCircle" style={{ fontSize: 'var(--fs-2)', color: 'var(--up)' }} />, color: 'var(--up)' },
            ].map((card, idx) => (
              <Col xs={12} sm={12} xl={6} key={idx}>
                <Card className={["surface-card hover-lift", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 20 } }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
                    <div className="metric-label">{card.title}</div>
                    <div style={{ width: 36, height: 36, borderRadius: 'var(--r-ctl)', background: 'var(--sunk)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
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
                const myProjects = (data.recent_projects || []).filter(p => isMyProject(p, user));
                if (myProjects.length === 0) {
                  return <EmptyState compact variant="projects" title="你名下还没有项目" reason="项目在「重点工作」页新增，负责人选到你即可。" />;
                }
                return myProjects.map(p => (
                  /* 风险行底必须是 --downWash：红=达成、绿=风险是本项目刻意的语义，
                     用 --upWash 等于把「有风险」画成「已达成」（r7 M-20） */
                  <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', marginBottom: 8, background: p.status === '风险' ? 'var(--downWash)' : 'var(--sunk)', borderRadius: 'var(--r-ctl)' }}>
                    {p.status === '风险' && <Tag color="var(--down)" style={{ margin: 0, fontSize: 'var(--fs-6)' }}>风险</Tag>}
                    {p.is_due_soon && <Tag color="var(--downSoft)" style={{ margin: 0, fontSize: 'var(--fs-6)' }}>临期</Tag>}
                    <span style={{ flex: 1, fontSize: 'var(--fs-4)', color: 'var(--ink)', fontWeight: 500 }}>{p.name}</span>
                    {isContinuous(p) ? <span style={{ fontSize: 'var(--fs-6)', color: 'var(--dim)' }} title={projectMetricText(p)}>{operatingStatusOf(p)}</span> : <Progress type="circle" percent={p.progress_pct} size={32} strokeColor={getProgressColor(p.progress_pct)} />}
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
                const myProjects = (data.recent_projects || []).filter(p => isMyProject(p, user));
                const todos = [];
                // 风险
                myProjects.filter(p => p.is_risk).forEach(p => todos.push({ text: `${p.name}`, type: 'risk' }));
                // 临期
                myProjects.filter(p => p.is_due_soon && !p.is_risk).forEach(p => todos.push({ text: `${p.name} 即将到期`, type: 'due' }));
                // 待更新
                const staleItems = staleProjects.filter(p => isMyProject(p, user));
                staleItems.forEach(p => todos.push({ text: `${p.name} ${p.days_since_update} 天未更新`, type: 'stale' }));
                if (todos.length === 0) {
                  return <EmptyState compact variant="inbox" title="今天没有待办" reason="有到期、有风险或超 3 天未更新的项目会自动出现在这里。" />;
                }
                return todos.map((t, idx) => (
                  /* 同屏此前自相矛盾：risk 用达成红底 --upWash、due 用风险绿底 --downWash。
                     两者都是负面待办，统一 --downWash；靠左侧竖条区分严重度
                     （风险=实心 --down，临期=较浅的图形色 --downSoft，边框是图形不是文字，可用）。 */
                  <div key={idx} style={{ padding: '8px 12px', marginBottom: 6, background: t.type === 'stale' ? 'var(--sunk)' : 'var(--downWash)', borderLeft: `3px solid ${t.type === 'risk' ? 'var(--down)' : t.type === 'due' ? 'var(--downSoft)' : 'var(--line)'}`, borderRadius: 'var(--r-ctl)', fontSize: 'var(--fs-4)' }}>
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
              <Row gutter={[12, 12]}>
                {[
                  { label: '项目推进', icon: <LedgerIcon name="rocket" />, path: '/projects' },
                  { label: '月度任务', icon: <LedgerIcon name="profile" />, path: '/monthly-tasks' },
                  { label: '季度成果', icon: <LedgerIcon name="star" />, path: '/achievements' },
                  { label: '周报复盘', icon: <LedgerIcon name="dashboard" />, path: '/weekly-reports' },
                ].map(item => (
                  <Col xs={24} sm={8} key={item.label}>
                    <Card
                      className={["surface-card hover-lift", 'ui-card'].filter(Boolean).join(' ')}
                      style={{ borderRadius: 'var(--r-card)', background: 'var(--surface1)', border: '1px solid var(--line)' }}
                      styles={{ body: { padding: 16, cursor: 'pointer', textAlign: 'center' } }}
                      onClick={() => navigate(item.path)}
                    >
                      <div style={{ fontSize: 'var(--fs-1)', marginBottom: 6, color: 'var(--graphite)' }}>{item.icon}</div>
                      <div style={{ fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>{item.label}</div>
                    </Card>
                  </Col>
                ))}
              </Row>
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
            <Col xs={24} sm={8}>
              <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 14 } }}>
                <div className="metric-label">风险项目</div>
                <div className="metric-value" style={{ fontSize: 'var(--fs-2)', color: todayColor('projects', todayProjects.filter(p => p.is_risk && isMyProject(p, user)).length > 0 ? 'var(--down)' : 'var(--dim)') }}>{todayNum('projects', todayProjects.filter(p => p.is_risk && isMyProject(p, user)).length)}</div>
              </Card>
            </Col>
            <Col xs={24} sm={8}>
              <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 14 } }}>
                <div className="metric-label">待更新</div>
                <div className="metric-value" style={{ fontSize: 'var(--fs-2)', color: todayColor('stale', todayStale.filter(p => isMyProject(p, user)).length > 0 ? 'var(--downSoftText)' : 'var(--dim)') }}>{todayNum('stale', todayStale.filter(p => isMyProject(p, user)).length)}</div>
              </Card>
            </Col>
            <Col xs={24} sm={8}>
              <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 14 } }}>
                <div className="metric-label">今日变更</div>
                <div className="metric-value" style={{ fontSize: 'var(--fs-2)', color: 'var(--faint)' }}>{todayNum('changes', todayChanges.length)}</div>
              </Card>
            </Col>
          </Row>
          {todayRetryBar}

          {/* 待更新项目 */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontWeight: 600, fontSize: 'var(--fs-4)', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
              待更新项目
            </div>
            {(() => {
              if (todayLoading) return todayPending;
              if (todayErrors.stale) return <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 'var(--r-card)' }}>这份清单没能加载，暂时看不到是否有未更新项目</div>;
              const myStale = todayStale.filter(p => isMyProject(p, user));
              if (myStale.length === 0) return <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 'var(--r-card)' }}>所有项目均近期更新 </div>;
              return myStale.map(p => {
                const sl = getStaleLevel(p.days_since_update);
                return (
                  <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', marginBottom: 8, background: sl.bg, borderRadius: 'var(--r-ctl)' }}>
                    <span style={{ fontSize: 'var(--fs-4)' }}></span>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 'var(--fs-4)', fontWeight: 500, color: 'var(--ink)' }}>{p.name}</div>
                    </div>
                    <Tag color={sl.level === 'critical' ? 'var(--down)' : 'var(--downSoft)'} style={{ fontSize: 'var(--fs-6)' }}>{sl.label}</Tag>
                    <Button type="link" size="small" icon={<LedgerIcon name="edit" />} onClick={() => { setTodayDrawerVisible(false); navigate('/projects'); }} className="ui-control">前往更新</Button>
                  </div>
                );
              });
            })()}
          </div>

          {/* 快捷入口：中性表面 + 统一圆角 + 响应式折行 */}
          <div style={{ background: 'var(--surface1)', border: '1px solid var(--line)', borderRadius: 'var(--r-card)', padding: 16 }}>
            <div style={{ fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)', marginBottom: 10 }}>快捷入口</div>
            <Row gutter={[12, 12]}>
              {[
                { title: '项目推进', desc: '维护项目进度、状态、风险', path: '/projects' },
                { title: '月度任务', desc: '更新月度工作进展', path: '/monthly-tasks' },
                { title: '季度成果', desc: '录入和更新成果', path: '/achievements' },
              ].map((entry) => (
                <Col xs={24} sm={8} key={entry.path}>
                  <div style={{ padding: '10px 12px', background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 'var(--r-card)', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 6 }}>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 'var(--fs-5)', color: 'var(--ink)' }}>{entry.title}</div>
                      <div style={{ fontSize: 'var(--fs-6)', color: 'var(--dim)', marginTop: 2 }}>{entry.desc}</div>
                    </div>
                    <div>
                      <Button type="link" size="small" style={{ paddingInline: 0 }} onClick={() => { setTodayDrawerVisible(false); navigate(entry.path); }} className="ui-control">前往 →</Button>
                    </div>
                  </div>
                </Col>
              ))}
            </Row>
          </div>
        </PanelModal>
      </div>
    );
  }

  // ===== 管理员/部门负责人首页：经营主控台 · 环廊式（2026-09-05）=====
  // 主区自上而下：指标完成度带（双主角 + 今天要盯的）→ 重点业务指标带 → 3D 项目环廊 →
  // [<1620 内联智能详情] → 项目时间轴 + 日实收热力 → 数据口径状态条；≥1620 智能详情在右栏。
  // 撤下的旧区块：AI 提醒条（进右栏 AI 卡）、本周要盯的（今日项在盯办三卡、7 日到期在时间轴）、
  // 经营预测速览（收敛带留在主角卡，独立页有完整预测）、常用入口（侧栏 + ⌘K 覆盖）、目标偏差（进右栏）。
  const focusItems = Array.isArray(data.focus_projects) ? data.focus_projects
    // 老版本后端没有 focus_projects：退回到期甘特的项目集合（字段兼容），不至于空一块
    : (data.gantt_projects || []).slice(0, 9);

  // 目标偏差（口径同旧「目标偏差」栏）：主指标落后 + 各部门 GMV 落后
  const deviationRows = !isCurrentView ? null : [
    ...primaryKpiCards.filter((c) => c.status === 'error').map((c) => ({ key: c.title, label: c.title, value: fmtPct(c.rate) })),
    ...(data.kpi_cards?.dept_cards || []).filter((d) => d.gmv_status === 'error' && Number(d.gmv_target) > 0)
      .map((d) => ({ key: `dept-${d.dept_id}`, label: `${d.dept_name} GMV`, value: fmtPct(d.gmv_rate), onClick: () => navigate('/kpis') })),
  ];

  // 快速更新走 /projects/:id/quick-update，门槛是 project.quick_update（同今日更新页，r7 M-23）
  const canUpdateProject = canUser(user, 'project.quick_update');
  const asOf = data.data_as_of ? dayjs(data.data_as_of).format('YYYY-MM-DD HH:mm') : null;

  return (
    <div className={["app-page", 'ui-page-dashboard', 'ck', intro && 'ck-intro'].filter(Boolean).join(' ')}>
      <PageHeader
        help="dashboard"
        title={canonicalRole === 'super_admin' ? '经营主控台' : '部门主控台'}
        subtitle={`${modeLabel} · 期间指标与当前待办分开呈现`}
        extra={[
          periodControls,
          <Button key="forecast" icon={<LedgerIcon name="rise" />} onClick={() => navigate('/forecast')} className="ui-control">当前预测</Button>,
          <Button key="today" icon={<LedgerIcon name="today" />} onClick={openTodayDrawer} className="ui-control">今日更新</Button>,
          <Button key="ai" icon={<LedgerIcon name="agent" />} onClick={() => window.__aiAssistant?.openDrawer('today_judgment')} className="ui-control">AI 今日分析</Button>,
          can(role, 'weekly_report.generate') && <StatusButton key="report" type="primary" icon={<LedgerIcon name="report" />} onClick={handleGenerateReport} successText="已生成" errorText="生成失败" className="ui-control">生成上周周报</StatusButton>,
        ]}
      />

      {dashboardNotice}
      {scopeNotice}

      {/* .ck-body 是网格：列 1 自上而下放主区各块，≥1620 时列 2 是右栏（跨所有行、粘顶） */}
      <div className={wide ? 'ck-body ck-body-rail' : 'ck-body'}>
        {/* ═ 指标完成度带：双主角 + 今天要盯的 ═ */}
        <div className="ck-block">
          <HeroBand
            gmv={bandItems[0]}
            profit={bandItems[1]}
            timeProgress={timeProgress}
            intro={intro}
            memoryScope={reportingPeriodKey(displayedPeriod)}
            askScope={modeLabel}
            watch={[
              // 「今天要盯的」三件全部锚定今天（7 日内到期在下方时间轴）
              { key: 'risk', label: '当前风险', count: riskCount, tone: 'down', hint: '需要立即处置', okText: '当前无风险项', to: '/projects?lens=risk' },
              { key: 'due', label: '今日到期', count: todayDueCount, tone: 'downSoft', hint: '重点工作', okText: '今日无到期', to: '/today' },
              { key: 'stale', label: '超 3 天未更新', count: staleCount ?? 0, tone: 'downSoft', hint: '进度已断更', okText: '推进记录完整', to: '/today' },
            ]}
          />
        </div>

        {/* ═ 重点业务指标带：CPS / 学习会员等各自独立口径，不并入部门总计 ═ */}
        <div className="ck-block">
          <CockpitBand items={[...secondaryBandItems, ...deptBandItems]} hideDelta={!isCurrentView} askScope={modeLabel} />
        </div>

        {/* ═ 3D 项目环廊 + 智能详情（右栏 / 内联）+ 更新弹层 ═ */}
        <CockpitGallerySection
          items={focusItems} wide={wide} mobile={mobile}
          timeProgress={data.operational_time_progress ?? timeProgress} aiDigest={aiDigest} deviation={deviationRows}
          canUpdate={canUpdateProject} pausedExternal={todayDrawerVisible}
          onUpdated={() => { fetchDashboard(); fetchStaleProjects(); }}
          onOpenProject={(p) => navigate(`/projects?focus=${p.id}`)}
          onEmptyAction={() => navigate('/projects')}
        />

        {/* ═ 底部：项目时间轴 + 日实收热力 ═ */}
        <div className="ck-block">
          <MobileFold title={isCurrentView ? '当前项目时间轴 · 日实收热力' : '当前项目时间轴'} hint={isCurrentView ? '近 14 天 / 近 5 周' : '当前近 14 天'}>
            <div className={heatAvailable && isCurrentView ? 'ck-bottom' : 'ck-bottom ck-bottom-solo'}>
              <div className="ck-panel">
                <div className="ck-panel-head">
                  <span className="ck-panel-title">项目时间轴</span>
                  <span className="ck-panel-hint">今天为红线 · {data.gantt_window === 'upcoming' ? '最近到期' : `近 ${data.gantt_near_days || 14} 天`}</span>
                </div>
                <DueGantt
                  variant="cockpit"
                  items={data.gantt_projects || []}
                  nearDays={data.gantt_near_days || 14}
                  windowKind={data.gantt_window || 'near'}
                  narrow={isNarrow}
                />
              </div>
              {/* 没有 CPS 读权限的视角连请求都不发（403 不是故障，但会在控制台留一条红字） */}
              {canReadCps && isCurrentView && <DailyHeatmap variant="cockpit" onAvailability={onHeatAvailability} />}
            </div>
          </MobileFold>
        </div>

        {/* ═ 数据口径状态条：口径必须写实 —— GMV / 利润是录入口径，不是对账 ═ */}
        <div className="ck-block">
          <div className="ck-status" role="status">
            <i className={sync && !sync.ok ? 'ck-status-dot ck-status-dot-bad' : 'ck-status-dot'} />
            <span>数据更新至 {asOf || '暂无留痕'} · GMV / 利润为录入口径（指标与目标）· 预测为推算、非对账数字</span>
            <span className="ck-status-r">
              {sync == null ? 'SYNC …' : sync.ok ? `SYNC OK${sync.ms != null ? ` · ${sync.ms}ms` : ''}` : sync.ms == null ? 'SYNC 探测失败' : 'SYNC 只读'}
            </span>
          </div>
        </div>
      </div>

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
              <div className="metric-value" style={{ fontSize: 'var(--fs-2)', color: todayColor('projects', todayProjects.filter(p => p.is_risk).length > 0 ? 'var(--down)' : 'var(--dim)') }}>{todayNum('projects', todayProjects.filter(p => p.is_risk).length)}</div>
              <div className="subtle-text" style={{ fontSize: 'var(--fs-6)' }}>{todayLoading ? '读取中' : todayErrors.projects ? '未能加载' : todayProjects.filter(p => p.is_risk).length > 0 ? '需关注' : '无风险'}</div>
            </Card>
          </Col>
          <Col span={8}>
            <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 14 } }}>
              <div className="metric-label">待更新</div>
              <div className="metric-value" style={{ fontSize: 'var(--fs-2)', color: todayColor('stale', todayStale.length > 0 ? 'var(--downSoftText)' : 'var(--dim)') }}>{todayNum('stale', todayStale.length)}</div>
              <div className="subtle-text" style={{ fontSize: 'var(--fs-6)' }}>{todayErrors.stale ? '未能加载' : '超3天未更新'}</div>
            </Card>
          </Col>
          <Col span={8}>
            <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 14 } }}>
              <div className="metric-label">数据变更</div>
              <div className="metric-value" style={{ fontSize: 'var(--fs-2)', color: 'var(--faint)' }}>{todayNum('changes', todayChanges.length)}</div>
              <div className="subtle-text" style={{ fontSize: 'var(--fs-6)' }}>{todayErrors.changes ? '未能加载' : '条操作记录'}</div>
            </Card>
          </Col>
        </Row>
        {todayRetryBar}

        {/* 今日变更流 */}
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontWeight: 600, fontSize: 'var(--fs-4)', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
            今日变更
            {/* 角标也要跟着错误态收口：这一栏加载失败时 state 里可能还留着上一次的旧数组，
                标题挂着「12」、正文却写「没能加载」，三处自相矛盾比不显示更糟。 */}
            {!todayLoading && !todayErrors.changes && todayChanges.length > 0 && <Badge count={todayChanges.length} style={{ backgroundColor: 'var(--up)' }} />}
          </div>
          {todayLoading ? todayPending : todayErrors.changes ? (
            <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0, fontSize: 'var(--fs-5)' }}>变更流没能加载，不代表今天没有变更</div>
          ) : todayChanges.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0 }}>
              <LedgerIcon name="today" style={{ fontSize: 'var(--fs-2)', marginBottom: 6, display: 'block', opacity: 0.4 }} />
              <div style={{ fontSize: 'var(--fs-5)' }}>今日暂无数据变更</div>
            </div>
          ) : (
            <div style={{ maxHeight: 240, overflowY: 'auto', background: 'var(--sunk)', borderRadius: 0, padding: '8px 12px' }}>
              {todayChanges.slice(0, 30).map((c, idx) => renderChangeItem(c, idx, Math.min(todayChanges.length, 30)))}
            </div>
          )}
        </div>

        {/* 待更新项目 */}
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontWeight: 600, fontSize: 'var(--fs-4)', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
            待更新项目
            {!todayLoading && !todayErrors.stale && todayStale.length > 0 && <Badge count={todayStale.length} style={{ backgroundColor: 'var(--downSoft)' }} />}
          </div>
          {todayLoading ? todayPending : todayErrors.stale ? (
            <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0, fontSize: 'var(--fs-5)' }}>这份清单没能加载，暂时看不到是否有未更新项目</div>
          ) : todayStale.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0 }}>所有项目均近期更新 </div>
          ) : (
            todayStale.map(p => {
              const sl = getStaleLevel(p.days_since_update);
              return (
                <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', marginBottom: 8, background: sl.bg, borderRadius: 0 }}>
                  <span style={{ fontSize: 'var(--fs-4)' }}></span>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 'var(--fs-4)', fontWeight: 500, color: 'var(--ink)' }}>{p.name}</div>
                    <div className="subtle-text" style={{ fontSize: 'var(--fs-6)' }}>{p.Department?.name} · {p.owner_name}</div>
                  </div>
                  <Tag color={sl.level === 'critical' ? 'var(--down)' : 'var(--downSoft)'} style={{ fontSize: 'var(--fs-6)' }}>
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
        <div style={{ background: 'var(--surface1)', border: '1px solid var(--line)', borderRadius: 'var(--r-card)', padding: 16 }}>
          <div style={{ fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)', marginBottom: 8 }}>快捷录入</div>
          <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', lineHeight: 2 }}>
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

function DashboardPage() {
  const { user } = useAuth();
  return getCanonicalRole(user?.role || 'dept_staff') === 'department_member'
    ? <MemberDashboardPage />
    : <ManagementDashboard />;
}
export default DashboardPage;

/**
 * KPI 数字组件 — 数字过冲落定动画（Confidence Settle）
 * 必须是独立组件才能使用 hook
 */
