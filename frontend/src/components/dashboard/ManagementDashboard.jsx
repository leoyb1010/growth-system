import React, { lazy, Suspense, useState } from 'react';
import { Button, Select } from 'antd';
import { useNavigate, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { isContinuous } from '../../utils/projectManagement';
import useMediaQuery from '../../hooks/useMediaQuery';
import { api, useAuth } from '../../hooks/useAuth';
import {
  can,
  isCpsChannelUser,
  isCpsChannelViewer,
} from '../../permissions/ability';
import { cpsApi } from '../../services/cpsService';
import PageHeader from '../ui/PageHeader';
import ReportingPeriodPicker from '../ui/ReportingPeriodPicker';
import SurfaceModal from '../ui/SurfaceModal';
import {
  reportingPeriodKey,
  reportingPeriodLabel,
} from '../../utils/reportingPeriod';
import { kpiPresentation } from './heatPresentation';
import {
  businessToday,
  businessYesterday,
  readHomeReportingPeriod as readReportingPeriod,
  cpsQuery,
  finite,
  forecastHref,
  numberText,
  parseDimensionIds,
  periodRange,
  kpiGapAndPace,
  projectDetailHref,
  signingGmv,
  yuanToWan,
} from './homeData';
import useScopedRead from './useScopedRead';
import { sharedRequest } from '../../utils/sharedRequest';
import HomeHeatmap from './HomeHeatmap';
import HomeProjectList from './HomeProjectList';
import HomeOperatingPulse from './HomeOperatingPulse';
import HomeCpsTrend from './HomeCpsTrend';

const AskModal = lazy(() => import('../ai/AskModal'));
const ProjectDetailModal = lazy(() => import('../ui/ProjectDetailModal'));
const TodayUpdateDrawer = lazy(() => import('../ui/TodayUpdateDrawer'));
export { HomeHeatmap } from './HomeHeatmap';
import './managementHome.css';

function ScopeNotice({ resource, requested, children, retryLabel }) {
  const old = resource.snapshot,
    label = old && reportingPeriodLabel(old.scope.period || old.scope);
  if (!resource.loading && !resource.error) return null;
  return (
    <div className="mh-notice" role={resource.error ? 'alert' : 'status'}>
      <span>
        {resource.error ? `${requested}加载失败` : `正在加载${requested}`}
        {old ? `，仍显示${label}的上次成功数据。` : '，暂不显示数值。'}
        {children}
      </span>
      {resource.error && (
        <Button className="ui-control" size="small" onClick={resource.retry}>
          {retryLabel}
        </Button>
      )}
    </div>
  );
}
function Metric({
  label,
  value,
  target,
  rate,
  timeProgress,
  tone,
  testId,
  period,
  asOfDate,
  onAsk,
  children,
}) {
  const gapPace = kpiGapAndPace({ value, target, period, asOfDate });
  const gapSummary =
    gapPace.state === 'active'
      ? `剩余缺口 ${numberText(gapPace.gap)} 万元 · 余 ${gapPace.remainingDays} 天，日均需 ${numberText(gapPace.dailyRequired)} 万元`
      : gapPace.state === 'ended'
        ? `本期已结束 · 缺口 ${numberText(gapPace.gap)} 万元`
        : gapPace.state === 'achieved'
          ? '本期目标已达成'
          : '缺口节奏 —';
  const {
    elapsed,
    gap,
    tone: pace,
    achieved,
  } = kpiPresentation(value, target, timeProgress, rate);
  const status = achieved
    ? '目标已达成'
    : gap === null
      ? '时间进度暂不可比'
      : pace === 'upSoft'
        ? `接近时间进度（落后 ${numberText(Math.abs(gap))} 个百分点）`
        : gap > 0
          ? `领先时间进度 ${numberText(gap)} 个百分点`
          : gap < 0
            ? `落后时间进度 ${numberText(Math.abs(gap))} 个百分点`
            : '与时间进度持平';
  return (
    <div className={`mh-metric mh-metric-${tone} pace-${pace}`}>
      <div className="mh-label-row">
        <div className="mh-label">
          {label}
          <span> / 万元</span>
        </div>
        {onAsk && (
          <button
            type="button"
            className="ask-btn"
            aria-label={`就${label}问 AI`}
            onClick={onAsk}
          >
            问一下
          </button>
        )}
      </div>
      <div className="mh-number" data-testid={testId}>
        {numberText(value)}
      </div>
      <div className="mh-metric-meta">
        <span>目标 {numberText(target)} 万元</span>
        <span>
          {finite(target) > 0 && finite(value) !== null
            ? `达成 ${numberText(rate ?? (Number(value) / Number(target)) * 100)}%`
            : '未设置可比目标'}
        </span>
      </div>
      <div className="mh-track">
        {finite(target) > 0 && finite(value) !== null && (
          <i
            style={{
              width: `${Math.min(100, Math.max(0, (Number(value) / Number(target)) * 100))}%`,
            }}
          />
        )}
        {elapsed !== null && (
          <b
            className="mh-time-marker"
            style={{ left: `${Math.min(100, Math.max(0, elapsed))}%` }}
          />
        )}
      </div>
      <div className={`mh-pace-state pace-${pace}`}>
        <span>{status}</span>
        <span>
          {elapsed === null ? '时间进度未提供' : `时间 ${numberText(elapsed)}%`}
        </span>
      </div>
      <div className="mh-gap-pace" data-testid={testId ? `${testId}-pace` : undefined}>
        {gapSummary}
      </div>
      {children}
    </div>
  );
}
export default function ManagementDashboard() {
  const compactPeriod = useMediaQuery('(max-width: 900px)');
  const { user } = useAuth(),
    navigate = useNavigate(),
    [params, setParams] = useSearchParams();
  const period = readReportingPeriod(params),
    periodKey = reportingPeriodKey(period),
    current = readReportingPeriod(new URLSearchParams()),
    owner = String(user?.id ?? 'anonymous');
  const filters = {
      channels: parseDimensionIds(params.get('channel_ids')),
      products: parseDimensionIds(params.get('product_ids')),
    },
    dimKey = JSON.stringify(filters);
  const allowCps = can(
      user?.role || 'dept_staff',
      'cps.read',
      user?.cps_role,
      user?.aso_role,
    ),
    allowCpsForecast =
      allowCps && !isCpsChannelViewer(user) && !isCpsChannelUser(user);
  // 侧栏 Layout 取角标时已按 `${user?.id}:/dashboard` 共享过默认期间（当前季度）的首页数据；
  // 首页正是默认期间时复用同一个共享键，避免同一次进入页面发两份 /dashboard（审计 R4 P1-11 / 新#6）。
  const isDefaultPeriod = periodKey === reportingPeriodKey(current);
  const dashboard = useScopedRead(
    periodKey,
    period,
    () =>
      isDefaultPeriod
        ? sharedRequest(`${user?.id}:/dashboard`, () => api.get('/dashboard'))
        : api.get(
            `/dashboard?mode=${period.mode}&year=${period.year}&quarter=${period.quarter}`,
          ),
    true,
    owner,
  );
  const allowProjects = can(
    user?.role || 'dept_staff',
    'project.read',
    user?.cps_role,
    user?.aso_role,
  );
  const allowQuickUpdate = can(
    user?.role || 'dept_staff',
    'project.quick_update',
    user?.cps_role,
    user?.aso_role,
  );
  const allowProjectUpdate = can(
    user?.role || 'dept_staff',
    'project.update',
    user?.cps_role,
    user?.aso_role,
  );
  const allowAi = can(
    user?.role || 'dept_staff',
    'ai.use',
    user?.cps_role,
    user?.aso_role,
  );
  const [pulseRefresh, setPulseRefresh] = useState(0);
  const [askContext, setAskContext] = useState(null);
  const [detailProject, setDetailProject] = useState(null);
  const [quickProject, setQuickProject] = useState(null);
  const [selection, setSelection] = useState(null);
  const projects = useScopedRead(
    periodKey,
    period,
    () =>
      api.get('/projects', {
        params: {
          year: period.year,
          ...(period.mode === 'quarter' ? { quarter: period.quarter } : {}),
          sort: 'priority',
        },
      }),
    allowProjects,
    owner,
  );
  const requestedCpsQuery = cpsQuery(period, filters),
    futurePeriod = requestedCpsQuery === null,
    periodNotStarted = periodRange(period).start > businessToday();
  const cps = useScopedRead(
    `${periodKey}:${dimKey}`,
    { period, filters },
    () => cpsApi.getDashboard(requestedCpsQuery),
    allowCps && !futurePeriod,
    owner,
  );
  const dictionaries = useScopedRead(
    'cps-dictionaries',
    {},
    async () => {
      const [channels, products] = await Promise.all([
        cpsApi.getChannels(),
        cpsApi.getProducts(),
      ]);
      if (channels?.code !== 0 || products?.code !== 0)
        throw new Error('筛选选项加载失败');
      return {
        code: 0,
        data: { channels: channels.data || [], products: products.data || [] },
      };
    },
    allowCps,
    owner,
  );
  const setPeriod = (patch) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      Object.entries({ ...readReportingPeriod(previous), ...patch }).forEach(
        ([key, value]) => next.set(key, String(value)),
      );
      return next;
    });
  const data = dashboard.snapshot?.data,
    shownPeriod = dashboard.snapshot?.scope || period,
    cards = data?.kpi_cards,
    cpsData = cps.snapshot?.data,
    cpsPeriod = cps.snapshot?.scope.period || period,
    shownFilters = cps.snapshot?.scope.filters || filters;
  const cutoff = cpsData?.fixed_ranges?.daily?.date || businessYesterday(),
    cpsRange = periodRange(cpsPeriod),
    c = cpsData?.period;
  // 两处日期选择随当前展示的快照联动。请求期间继续使用旧读数，新快照落地后解除旧选择。
  const selectedCpsDate = selection?.snapshot === cps.snapshot ? selection?.date : null;
  const selectCpsDate = (date) => setSelection(date ? { snapshot: cps.snapshot, date } : null);
  const [filterOpen, setFilterOpen] = useState(false),
    [filterDraft, setFilterDraft] = useState(null),
    [dayOpen, setDayOpen] = useState(false);
  const projectPeriod = projects.snapshot?.scope || period;
  const allProjects = Array.isArray(projects.snapshot?.data)
    ? projects.snapshot.data
    : [];
  const dirtyDimensions =
    filters.channels.length > 0 || filters.products.length > 0;
  const openFilters = () => {
    setFilterDraft({
      ...period,
      channels: [...filters.channels],
      products: [...filters.products],
    });
    setFilterOpen(true);
  };
  const clearFilters = () =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('channel_ids');
      next.delete('product_ids');
      return next;
    });
  const applyFilters = () => {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (compactPeriod) {
        for (const key of ['mode', 'year', 'quarter'])
          next.set(key, String(filterDraft[key]));
      }
      for (const [key, values] of [
        ['channel_ids', filterDraft.channels],
        ['product_ids', filterDraft.products],
      ]) {
        if (values.length) next.set(key, values.join(','));
        else next.delete(key);
      }
      return next;
    });
    setFilterOpen(false);
  };
  const yesterday = cpsData?.daily,
    recorded = finite(c?.recorded_rows) > 0,
    yesterdayRecorded = finite(yesterday?.recorded_rows) > 0,
    showYesterday =
      (cutoff >= cpsRange.start && cutoff <= cpsRange.end) || dayOpen;
  const selectedPeriodLabel = reportingPeriodLabel(period);
  const forecastButton = (kind, label) => (
    <Button
      type="link"
      className="ui-control mh-link"
      onClick={() =>
        navigate(
          forecastHref(
            kind,
            kind === 'cps' ? cpsPeriod : shownPeriod,
            kind === 'cps' ? shownFilters : {},
          ),
          { state: { homeFilters: filters, homeContext: { period, filters } } },
        )
      }
    >
      {label} →
    </Button>
  );
  const dataAsOfDate = data?.data_as_of
    ? dayjs(data.data_as_of).format('YYYY-MM-DD')
    : businessToday();
  const isCurrentPeriod =
    period.year === current.year &&
    (period.mode === 'year' || period.quarter === current.quarter);
  const handleQuickSaved = () => {
    setQuickProject(null);
    setDetailProject(null);
    dashboard.retry();
    projects.retry();
    setPulseRefresh((n) => n + 1);
  };
  // 脉冲只针对当前经营季。列表切期时保留上一份快照展示，但不能用它发起写操作。
  const snapshotReady = projects.snapshot?.key === periodKey && !projects.loading && !projects.error;
  const openQuickById = (projectId) => {
    if (!isCurrentPeriod || projects.loading) return;
    const target = readReportingPeriod(new URLSearchParams());
    const hit = snapshotReady && allProjects.find((p) => Number(p.id) === Number(projectId));
    const matchesTarget = (goal) => Number(goal?.year) === target.year && goal?.quarter === target.quarter;
    // 抽屉优先使用 cycle_goal。即使 goal_period 正确，也不能放行冲突的实际目标。
    const currentGoal = !isContinuous(hit) ||
      (matchesTarget(hit.goal_period || hit.cycle_goal) && (!hit.cycle_goal || matchesTarget(hit.cycle_goal)));
    if (hit && allowQuickUpdate && currentGoal) {
      setQuickProject(hit);
    } else {
      navigate(projectDetailHref({ id: projectId }, target));
    }
  };
  return (
    <div className="app-page ui-page-dashboard mh-home">
      <PageHeader
        help="dashboard"
        title="经营主控台"
        subtitle="期间经营简报 · 金额单位：万元"
        extra={compactPeriod ? (
          <Button className="ui-control mh-mobile-period" onClick={openFilters}>
            周期 / 筛选
          </Button>
        ) : (
          <div className="mh-desktop-period">
            <ReportingPeriodPicker
              {...period}
              onChange={setPeriod}
              onCurrent={() => setPeriod(current)}
            />
          </div>
        )}
      />
      {isCurrentPeriod && (
        <HomeOperatingPulse
          key={owner}
          quickUpdateLoading={allowProjects && !snapshotReady && !projects.error}
          refreshKey={pulseRefresh}
          canUseAi={allowAi}
          onAskAi={(ctx) => setAskContext(ctx)}
          onNavigate={(url) => navigate(url)}
          onQuickUpdateProject={allowQuickUpdate ? openQuickById : undefined}
        />
      )}
      <ScopeNotice
        resource={dashboard}
        requested={selectedPeriodLabel}
        retryLabel="重试部门数据"
      />
      <section className="mh-department" aria-labelledby="home-dept-title">
        <div className="mh-section-head">
          <div className="mh-section-title">
            <h2 id="home-dept-title">部门经营</h2>
            <span>{reportingPeriodLabel(shownPeriod)}</span>
          </div>
          {forecastButton(
            'business',
            periodRange(shownPeriod).end < cutoff
              ? '整体业务复盘'
              : '整体业务预测',
          )}
        </div>
        <div className="mh-dept-grid">
          <Metric
            label="部门 GMV"
            value={
              data?.has_period_data === false ? null : cards?.total_gmv_actual
            }
            target={cards?.total_gmv_target}
            rate={cards?.total_gmv_rate}
            testId="home-dept-gmv"
            tone="gmv"
            timeProgress={data?.time_progress}
            period={shownPeriod}
            asOfDate={dataAsOfDate}
            onAsk={
              allowAi && cards
                ? () =>
                    setAskContext(
                      `${reportingPeriodLabel(shownPeriod)} 部门 GMV 实际 ${numberText(cards.total_gmv_actual)} 万元 / 目标 ${numberText(cards.total_gmv_target)} 万元`,
                    )
                : null
            }
          >
            <div className="mh-components">
              {(cards?.dept_cards || [])
                .filter((d) => d.gmv_in_total === true)
                .map((d) => (
                  <span key={d.dept_id}>
                    <i />
                    {d.dept_name}{' '}
                    <b>
                      {numberText(
                        data.has_period_data === false ? null : d.gmv_actual,
                      )}
                    </b>
                  </span>
                ))}
              <span className="mh-muted">构成分解，不重复相加</span>
            </div>
          </Metric>
          <Metric
            label="部门利润"
            value={cards?.total_profit_actual}
            target={cards?.total_profit_target}
            rate={cards?.total_profit_rate}
            testId="home-dept-profit"
            tone="profit"
            timeProgress={data?.time_progress}
            period={shownPeriod}
            asOfDate={dataAsOfDate}
            onAsk={
              allowAi && cards
                ? () =>
                    setAskContext(
                      `${reportingPeriodLabel(shownPeriod)} 部门利润 实际 ${numberText(cards.total_profit_actual)} 万元 / 目标 ${numberText(cards.total_profit_target)} 万元`,
                    )
                : null
            }
          >
            <div className="mh-components">
              {(cards?.dept_cards || [])
                .filter(
                  (d) =>
                    d.has_profit_data ??
                    (d.profit_status && d.profit_status !== 'none'),
                )
                .map((d) => (
                  <span key={d.dept_id}>
                    {d.dept_name} <b>{numberText(d.profit_actual)}</b>
                  </span>
                ))}
              <span className="mh-muted">
                独立录入口径，非对账
                {!(cards?.dept_cards || []).some(
                  (d) =>
                    d.has_profit_data ??
                    (d.profit_status && d.profit_status !== 'none'),
                )
                  ? ' · 未提供部门利润分解'
                  : ''}
              </span>
            </div>
          </Metric>
        </div>
        {data?.has_period_data === false && (
          <p className="mh-inline-note">
            该期间暂无部门指标记录，未自动切换至其他期间。
          </p>
        )}
      </section>
      {allowCps && (
        <section className="mh-cps" aria-labelledby="home-cps-title">
          <div className="mh-section-head">
            <div className="mh-section-title">
              <h2 id="home-cps-title">CPS 业务</h2>
              {dirtyDimensions && (
                <>
                  <span className="mh-filter-badge">
                    已筛选{' '}
                    {Number(filters.channels.length > 0) +
                      Number(filters.products.length > 0)}
                  </span>
                  <Button
                    size="small"
                    type="link"
                    className="mh-link ui-control"
                    onClick={clearFilters}
                  >
                    清除
                  </Button>
                </>
              )}
            </div>
            <div className="mh-cps-actions">
              <Button
                size="small"
                className="ui-control"
                id="home-cps-filter"
                onClick={openFilters}
              >
                CPS 筛选
                {filters.channels.length
                  ? ` · ${filters.channels.length}渠道`
                  : ''}
                {filters.products.length
                  ? ` · ${filters.products.length}产品`
                  : ''}
              </Button>
              {allowCpsForecast &&
                forecastButton(
                  'cps',
                  cpsRange.end < cutoff ? 'CPS 分析复盘' : 'CPS 分析预测',
                )}
            </div>
          </div>
          <ScopeNotice
            resource={cps}
            requested={selectedPeriodLabel + ' CPS'}
            retryLabel="重试 CPS 数据"
          >
            {cps.snapshot
              ? '筛选标记为所选条件，当前读数以已加载范围为准。'
              : ''}
          </ScopeNotice>
          <div className={`mh-cps-grid${futurePeriod || !showYesterday ? ' mh-cps-single' : ''}`}>
            <div className="mh-cps-period">
              <div className="mh-inline-scope">
                <h3>{reportingPeriodLabel(cpsPeriod)}</h3>
                <span>
                  {shownFilters.channels.length
                    ? `${shownFilters.channels.length}个渠道`
                    : '全部授权渠道'} ·{' '}
                  {shownFilters.products.length
                    ? `${shownFilters.products.length}个产品`
                    : '全部授权产品'}
                </span>
              </div>
              <div className="mh-cps-numbers">
                <div>
                  <div className="mh-label">实收单量 / 笔</div>
                  <strong data-testid="home-cps-count">
                    {numberText(recorded ? c.actual_count : null, 0)}
                  </strong>
                </div>
                <div>
                  <div className="mh-label">签约 GMV / 万元</div>
                  <strong data-testid="home-cps-gmv">
                    {numberText(recorded ? yuanToWan(signingGmv(c)) : null)}
                  </strong>
                </div>
                <div>
                  <div className="mh-label">实收金额 / 万元</div>
                  <strong data-testid="home-cps-revenue">
                    {numberText(recorded ? yuanToWan(c.actual_amount) : null)}
                  </strong>
                </div>
              </div>
              <div className="mh-cps-detail">
                新签 {numberText(recorded ? c.new_sign : null, 0)} 笔 · 续费{' '}
                {numberText(recorded ? c.renewal : null, 0)} 笔
              </div>
            </div>
            <div className="mh-yesterday">
              {futurePeriod ? (
                <div className="mh-collapsed">
                  {periodNotStarted
                    ? '所选期间尚未开始，切换当季查看昨日明细。'
                    : '昨日位于上一期间；当前周期尚无昨日数据。'}
                </div>
              ) : showYesterday ? (
                <>
                  <div className="mh-yesterday-head">
                    <h3>
                      昨日明细 <span>{cutoff}</span>
                    </h3>
                    <span>
                      {cutoff < cpsRange.start || cutoff > cpsRange.end
                        ? '不在所选期间'
                        : '固定日期 · 随 CPS 筛选'}
                    </span>
                  </div>
                  <div className="mh-yesterday-grid">
                    {[
                      ['新签单量', yesterday?.new_sign, '笔'],
                      ['续费单量', yesterday?.renewal, '笔'],
                      [
                        '新签金额',
                        yuanToWan(yesterday?.new_sign_amount),
                        '万元',
                      ],
                      [
                        '续费金额',
                        yuanToWan(yesterday?.renewal_amount),
                        '万元',
                      ],
                    ].map(([name, value, unit]) => (
                      <div key={name}>
                        <div className="mh-label">{name}</div>
                        <strong data-testid={'yesterday-' + name}>
                          {numberText(
                            yesterdayRecorded ? value : null,
                            unit === '笔' ? 0 : 1,
                          )}
                          <small>{unit}</small>
                        </strong>
                      </div>
                    ))}
                  </div>
                  <div className="mh-yesterday-note">
                    {yesterdayRecorded
                      ? `售后退款 −${numberText(yesterday?.after_sale_refund, 0)} 笔 · 实收单量 = 新签 + 续费 − 售后退款`
                      : '昨日尚未录入，不按0展示。'}
                    {(cutoff < cpsRange.start || cutoff > cpsRange.end) && (
                      <Button
                        type="link"
                        size="small"
                        className="mh-link ui-control"
                        onClick={() => setDayOpen(false)}
                      >
                        收起
                      </Button>
                    )}
                  </div>
                </>
              ) : (
                <div className="mh-collapsed">
                  昨日（{cutoff}）不在所选周期内
                  <Button
                    type="link"
                    className="mh-link ui-control"
                    onClick={() => setDayOpen(true)}
                  >
                    展开查看 ↓
                  </Button>
                </div>
              )}
            </div>
          </div>
          {(recorded || cpsData?.trend?.length > 0) && (
            <HomeCpsTrend
              period={cpsPeriod}
              rows={cpsData?.trend || []}
              cutoff={cutoff}
              selectedDate={selectedCpsDate && selectedCpsDate <= cutoff ? selectedCpsDate : null}
              onSelectDate={selectCpsDate}
            />
          )}
          <details className="mh-method">
            <summary>签约 GMV = 新签金额 + 续费金额 · 查看口径</summary>
            <div>
              签约 GMV
              直接汇总已存的新签金额和续费金额，独立于实收金额，不参与部门
              GMV 总计。实收金额沿用业务记录，不在首页按价格重算。实收单量 =
              新签 + 续费 −
              售后退款；售后退款未区分订单类型，因此不提供类型实收筛选。未录入日不按0汇总。金额缺失或未授权显示“—”。
            </div>
          </details>
          {(cpsData || futurePeriod) && !recorded && (
            <p className="mh-inline-note">
              {futurePeriod
                ? periodNotStarted
                  ? '所选期间尚未开始。'
                  : '所选期间截至昨日尚无可汇总日期。'
                : '该期间没有已录入记录。'}
            </p>
          )}
        </section>
      )}
      <div className={`mh-lower ${allowCps ? '' : 'mh-solo'}`}>
        <section className="mh-projects">
          <div className="mh-section-head">
            <div className="mh-section-title">
              <h2>全部项目</h2>
              <span>{reportingPeriodLabel(projectPeriod)}</span>
            </div>
          </div>
          <ScopeNotice
            resource={projects}
            requested={selectedPeriodLabel + '项目'}
            retryLabel="重试项目数据"
          />
          <HomeProjectList
            key={reportingPeriodKey(projectPeriod)}
            period={projectPeriod}
            projects={allProjects}
            availability={
              !allowProjects
                ? 'forbidden'
                : projects.snapshot
                  ? 'ready'
                  : projects.error
                    ? 'error'
                    : 'loading'
            }
            onOpen={(project) =>
              navigate(projectDetailHref(project, projectPeriod))
            }
          />
        </section>
        {allowCps && (
          <section className="mh-heat">
            <div className="mh-section-head">
              <div>
                <h2>日实收热力图</h2>
                <p className="mh-inline-scope">
                  随 CPS 筛选 · 合计{' '}
                  <b data-testid="home-heat-total">
                    {numberText(recorded ? yuanToWan(c?.actual_amount) : null)}
                  </b>{' '}
                  万元
                </p>
              </div>
              <span className="mh-muted">
                {reportingPeriodLabel(cpsPeriod)}
              </span>
            </div>
            {cps.snapshot || futurePeriod ? (
              <HomeHeatmap
                period={cpsPeriod}
                rows={cpsData?.trend || []}
                cutoff={cutoff}
                onPeriodChange={setPeriod}
                selectedDate={selectedCpsDate}
                onSelectDate={selectCpsDate}
              />
            ) : (
              <div className="mh-empty">
                {cps.error
                  ? '日实收数据读取失败，可在 CPS 区重试。'
                  : '正在读取日实收数据…'}
              </div>
            )}
          </section>
        )}
      </div>
      <footer className="mh-footer">
        <span>
          部门指标为所选期间最新录入值 · CPS 汇总截至昨日 {cutoff}
          {!cpsData?.fixed_ranges?.daily?.date
            ? '（日期按北京时间回退，等待服务端锚点）'
            : ''}
        </span>
        <span>
          {data?.data_as_of
            ? `部门数据更新 ${dayjs(data.data_as_of).format('MM-DD HH:mm')}`
            : '部门指标暂无更新时间'}
        </span>
      </footer>
      <SurfaceModal
        title={compactPeriod ? '周期与 CPS 筛选' : 'CPS 筛选'}
        open={filterOpen}
        onCancel={() => setFilterOpen(false)}
        onOk={applyFilters}
        okText="应用筛选"
        cancelText="取消"
        width={420}
        rootClassName="mh-filter-modal"
      >
        {compactPeriod && filterDraft && (
          <div className="mh-filter-period">
            <ReportingPeriodPicker
              year={filterDraft.year}
              quarter={filterDraft.quarter}
              mode={filterDraft.mode}
              onChange={(patch) =>
                setFilterDraft((previous) => ({ ...previous, ...patch }))
              }
              onCurrent={() =>
                setFilterDraft((previous) => ({ ...previous, ...current }))
              }
            />
          </div>
        )}
        {allowCps && filterDraft && (
          <>
            <label className="mh-field-label" htmlFor="home-channel-select">
              渠道 · 可多选（空为全部授权渠道）
            </label>
            <Select
              id="home-channel-select"
              aria-label="渠道"
              mode="multiple"
              allowClear
              value={filterDraft.channels}
              onChange={(channels) =>
                setFilterDraft((previous) => ({ ...previous, channels }))
              }
              options={(dictionaries.snapshot?.data.channels || []).map(
                (c) => ({ value: c.id, label: c.name }),
              )}
              className="ui-field"
              style={{ width: '100%' }}
            />
            <label className="mh-field-label" htmlFor="home-product-select">
              产品 · 可多选（空为全部授权产品）
            </label>
            <Select
              id="home-product-select"
              aria-label="产品"
              mode="multiple"
              allowClear
              value={filterDraft.products}
              onChange={(products) =>
                setFilterDraft((previous) => ({ ...previous, products }))
              }
              options={(dictionaries.snapshot?.data.products || []).map(
                (p) => ({ value: p.id, label: p.name }),
              )}
              className="ui-field"
              style={{ width: '100%' }}
            />
            {dictionaries.error && (
              <div role="alert" className="mh-notice">
                筛选选项读取失败
                <Button className="ui-control" onClick={dictionaries.retry}>
                  重试选项
                </Button>
              </div>
            )}
            <p className="mh-inline-note">
              周期影响全部模块；渠道和产品只影响 CPS、日实收和 CPS
              预测，不影响部门和项目。
            </p>
            <Button
              className="ui-control"
              onClick={() =>
                setFilterDraft((previous) => ({
                  ...previous,
                  channels: [],
                  products: [],
                }))
              }
            >
              清除 CPS 筛选
            </Button>
          </>
        )}
      </SurfaceModal>
      {askContext && (
        <Suspense fallback={null}>
          <AskModal
            key={askContext}
            open={Boolean(askContext)}
            context={askContext}
            onClose={() => setAskContext(null)}
          />
        </Suspense>
      )}
      {detailProject && (
        <Suspense fallback={null}>
          <ProjectDetailModal
            open={Boolean(detailProject)}
            record={detailProject}
            onClose={() => setDetailProject(null)}
            onEdit={(r) => {
              setDetailProject(null);
              navigate(`${projectDetailHref(r, projectPeriod)}&edit=1`);
            }}
            onToday={(r) => {
              setDetailProject(null);
              setQuickProject(r);
            }}
            canUpdate={allowProjectUpdate}
            canDelete={false}
            canQuickUpdate={allowQuickUpdate}
            canUseAi={allowAi}
            canAdoptOpp={false}
          />
        </Suspense>
      )}
      {quickProject && (
        <Suspense fallback={null}>
          <TodayUpdateDrawer
            open={Boolean(quickProject)}
            item={quickProject}
            onClose={() => setQuickProject(null)}
            onSaved={handleQuickSaved}
          />
        </Suspense>
      )}
    </div>
  );
}
