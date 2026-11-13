import React, { useState } from 'react';
import { Button, Input, Select } from 'antd';
import { useNavigate, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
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
import {
  goalPctOf,
  isContinuous,
  operatingStatusOf,
  projectMetricText,
} from '../../utils/projectManagement';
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
  projectPreferenceKey,
  readProjectPreference,
  signingGmv,
  yuanToWan,
} from './homeData';
import useScopedRead from './useScopedRead';
import HomeHeatmap from './HomeHeatmap';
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
function Metric({ label, value, target, rate, testId, children }) {
  return (
    <div className="mh-metric">
      <div className="mh-label">
        {label}
        <span> / 万元</span>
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
      </div>
      {children}
    </div>
  );
}
function Trend({ rows }) {
  const values = rows.map(signingGmv),
    max = Math.max(1, ...values.filter((v) => v !== null));
  let path = '',
    connected = false;
  rows.forEach((row, i) => {
    const v = values[i];
    if (v === null) {
      connected = false;
      return;
    }
    if (i && dayjs(row.date).diff(dayjs(rows[i - 1].date), 'day') > 1)
      connected = false;
    path += `${connected ? 'L' : 'M'}${((i / Math.max(1, rows.length - 1)) * 360).toFixed(1)},${(49 - (v / max) * 43).toFixed(1)} `;
    connected = true;
  });
  return (
    <div
      className="mh-trend"
      role="img"
      aria-label="当前筛选每日签约GMV趋势，缺失日断线"
    >
      <svg viewBox="0 0 360 55" preserveAspectRatio="none">
        <line x1="0" x2="360" y1="50" y2="50" stroke="var(--line)" />
        <path
          d={path}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="1.6"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
}
export default function ManagementDashboard() {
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
  const dashboard = useScopedRead(
    periodKey,
    period,
    () =>
      api.get(
        `/dashboard?mode=${period.mode}&year=${period.year}&quarter=${period.quarter}`,
      ),
    true,
    owner,
  );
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
    true,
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
  const [filterOpen, setFilterOpen] = useState(false),
    [filterDraft, setFilterDraft] = useState(null),
    [projectOpen, setProjectOpen] = useState(false),
    [projectDraft, setProjectDraft] = useState([]),
    [search, setSearch] = useState(''),
    [preferences, setPreferences] = useState({}),
    [dayOpen, setDayOpen] = useState(false);
  const projectPeriod = projects.snapshot?.scope || period,
    prefKey = projectPreferenceKey(owner, projectPeriod),
    allProjects = Array.isArray(projects.snapshot?.data)
      ? projects.snapshot.data
      : [],
    storageKey = owner + ':' + prefKey;
  let stored = preferences[storageKey];
  if (stored === undefined) {
    try {
      stored = readProjectPreference(localStorage.getItem(prefKey));
    } catch {
      stored = null;
    }
  }
  const selectedIds =
      stored ?? allProjects.slice(0, 3).map((p) => String(p.id)),
    selectedProjects = selectedIds
      .map((id) => allProjects.find((p) => String(p.id) === id))
      .filter(Boolean);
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
  const openProjects = () => {
    setSearch('');
    setProjectDraft(
      selectedIds.filter((id) => allProjects.some((p) => String(p.id) === id)),
    );
    setProjectOpen(true);
  };
  const saveProjects = () => {
    const ids = projectDraft.slice(0, 3);
    try {
      localStorage.setItem(prefKey, JSON.stringify(ids));
    } catch {
      /* Privacy mode retains in-memory preference. */
    }
    setPreferences((previous) => ({ ...previous, [storageKey]: ids }));
    setProjectOpen(false);
  };
  const applyFilters = () => {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      for (const key of ['mode', 'year', 'quarter'])
        next.set(key, String(filterDraft[key]));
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
  const orderedChoices = [
    ...projectDraft
      .map((id) => allProjects.find((p) => String(p.id) === id))
      .filter(Boolean),
    ...allProjects.filter((p) => !projectDraft.includes(String(p.id))),
  ].filter((p) => p.name.includes(search));
  return (
    <div className="app-page ui-page-dashboard mh-home">
      <PageHeader
        title="经营主控台"
        subtitle="期间经营简报 · 金额单位：万元"
        extra={[
          <div key="desktop" className="mh-desktop-period">
            <ReportingPeriodPicker
              {...period}
              onChange={setPeriod}
              onCurrent={() => setPeriod(current)}
            />
          </div>,
          <Button
            key="mobile"
            className="ui-control mh-mobile-period"
            onClick={openFilters}
          >
            周期 / 筛选
          </Button>,
        ]}
      />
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
          <div className="mh-cps-grid">
            <div className="mh-cps-period">
              <div className="mh-inline-scope">
                {reportingPeriodLabel(cpsPeriod)} ·{' '}
                {shownFilters.channels.length
                  ? `${shownFilters.channels.length}个渠道`
                  : '全部授权渠道'}{' '}
                ·{' '}
                {shownFilters.products.length
                  ? `${shownFilters.products.length}个产品`
                  : '全部授权产品'}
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
              </div>
              <div className="mh-cps-detail">
                实收金额{' '}
                <b data-testid="home-cps-revenue">
                  {numberText(recorded ? yuanToWan(c.actual_amount) : null)}
                </b>{' '}
                万元
                <span>
                  新签 {numberText(recorded ? c.new_sign : null, 0)} / 续费{' '}
                  {numberText(recorded ? c.renewal : null, 0)} 笔
                </span>
              </div>
              <Trend rows={cpsData?.trend || []} />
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
        </section>
      )}
      <div className={`mh-lower ${allowCps ? '' : 'mh-solo'}`}>
        <section className="mh-projects">
          <div className="mh-section-head">
            <div className="mh-section-title">
              <h2>重点项目</h2>
              <span>
                {selectedProjects.length} / 3 · {projectPeriod.year}{' '}
                {projectPeriod.mode === 'year' ? '年度' : projectPeriod.quarter}
              </span>
            </div>
            <Button
              type="link"
              className="ui-control mh-link"
              onClick={openProjects}
              disabled={!projects.snapshot}
            >
              调整重点项目
            </Button>
          </div>
          <ScopeNotice
            resource={projects}
            requested={selectedPeriodLabel + '项目'}
            retryLabel="重试项目数据"
          />
          <div id="home-project-list">
            {selectedProjects.map((p, i) => {
              const rate = goalPctOf(p);
              return (
                <button
                  type="button"
                  className="mh-project-row"
                  key={p.id}
                  onClick={() =>
                    navigate(
                      `/projects?focus=${p.id}&year=${projectPeriod.year}&quarter=${projectPeriod.quarter}`,
                    )
                  }
                >
                  <div className="mh-project-main">
                    <span className="mh-project-index">0{i + 1}</span>
                    <div>
                      <strong>{p.name}</strong>
                      <div className="mh-project-meta">
                        {projectPeriod.mode === 'year' && isContinuous(p)
                          ? `目标期 ${p.goal_period?.year || p.cycle_goal?.year || '—'} ${p.goal_period?.quarter || p.cycle_goal?.quarter || ''} · `
                          : ''}
                        {projectMetricText(p)}
                      </div>
                      {rate !== null && (
                        <div className="mh-project-track">
                          <i
                            style={{
                              width: `${Math.min(100, Math.max(0, rate))}%`,
                            }}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                  <span
                    className={p.status === '风险' ? 'mh-risk' : 'mh-muted'}
                  >
                    {operatingStatusOf(p)}
                    <small>
                      {rate === null
                        ? '未设可比目标'
                        : `${numberText(rate, 0)}%`}
                    </small>
                  </span>
                </button>
              );
            })}
            {Array.from({ length: 3 - selectedProjects.length }, (_, i) => (
              <Button
                key={i}
                className="ui-control mh-project-empty"
                onClick={openProjects}
                disabled={!projects.snapshot}
              >
                + 添加重点项目
              </Button>
            ))}
          </div>
          <p className="mh-inline-note">
            展示真实项目目标与进度；未提供项目 GMV 时不推算金额。
          </p>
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
        title="周期与 CPS 筛选"
        open={filterOpen}
        onCancel={() => setFilterOpen(false)}
        onOk={applyFilters}
        okText="应用筛选"
        cancelText="取消"
        width={420}
        rootClassName="mh-filter-modal"
      >
        <div className="mh-filter-period">
          {filterDraft && (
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
          )}
        </div>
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
      <SurfaceModal
        title="调整重点项目"
        open={projectOpen}
        onCancel={() => setProjectOpen(false)}
        onOk={saveProjects}
        okText="应用选择"
        cancelText="取消"
        width={420}
        rootClassName="mh-project-modal"
      >
        <p className="mh-inline-note">
          {reportingPeriodLabel(projectPeriod)} · 已选 {projectDraft.length} / 3
          · {projectDraft.length === 3 ? '先取消一项再替换' : '最多选择3项'}
        </p>
        <Input
          className="ui-field"
          aria-label="搜索项目"
          placeholder="搜索项目名称"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="mh-project-choices">
          {orderedChoices.map((p) => {
            const id = String(p.id),
              index = projectDraft.indexOf(id),
              selected = index >= 0;
            return (
              <div key={p.id} className="mh-project-choice">
                <label>
                  <input
                    type="checkbox"
                    checked={selected}
                    disabled={!selected && projectDraft.length >= 3}
                    onChange={(e) =>
                      setProjectDraft((previous) =>
                        e.target.checked
                          ? [...previous, id].slice(0, 3)
                          : previous.filter((v) => v !== id),
                      )
                    }
                  />
                  <span>{p.name}</span>
                </label>
                {selected && (
                  <div>
                    <Button
                      className="ui-control"
                      size="small"
                      aria-label={`${p.name}上移`}
                      disabled={index === 0}
                      onClick={() =>
                        setProjectDraft((previous) => {
                          const next = [...previous];
                          [next[index - 1], next[index]] = [
                            next[index],
                            next[index - 1],
                          ];
                          return next;
                        })
                      }
                    >
                      ↑
                    </Button>
                    <Button
                      className="ui-control"
                      size="small"
                      aria-label={`${p.name}下移`}
                      disabled={index === projectDraft.length - 1}
                      onClick={() =>
                        setProjectDraft((previous) => {
                          const next = [...previous];
                          [next[index + 1], next[index]] = [
                            next[index],
                            next[index + 1],
                          ];
                          return next;
                        })
                      }
                    >
                      ↓
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
          {!orderedChoices.length && (
            <p className="mh-empty">没有匹配的项目。</p>
          )}
        </div>
        <p className="mh-inline-note">
          仅影响首页展示，不改动项目数据。按当前账号和周期保存在本机浏览器；可全部取消。
        </p>
      </SurfaceModal>
    </div>
  );
}
