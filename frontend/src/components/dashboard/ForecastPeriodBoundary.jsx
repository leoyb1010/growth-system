import React from 'react';
import { Button } from 'antd';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api, useAuth } from '../../hooks/useAuth';
import { cpsApi } from '../../services/cpsService';
import PageHeader from '../ui/PageHeader';
import ReportingPeriodPicker from '../ui/ReportingPeriodPicker';
import {
  reportingPeriodKey,
  reportingPeriodLabel,
} from '../../utils/reportingPeriod';
import {
  businessToday,
  readHomeReportingPeriod as readReportingPeriod,
  cpsQuery,
  homeHref,
  numberText,
  parseDimensionIds,
  periodRange,
  signingGmv,
  yuanToWan,
} from './homeData';
import useScopedRead from './useScopedRead';
import './managementHome.css';
/** Existing prediction APIs are anchored to now. Arbitrary past/future scopes use actual-only review. */
export default function ForecastPeriodBoundary({ kind, children }) {
  const [params, setParams] = useSearchParams(),
    navigate = useNavigate(),
    location = useLocation(),
    { user } = useAuth();
  const period = readReportingPeriod(params),
    current = readReportingPeriod(new URLSearchParams()),
    filters = {
      channels: parseDimensionIds(params.get('channel_ids')),
      products: parseDimensionIds(params.get('product_ids')),
    };
  const currentScope =
      period.year === current.year &&
      (period.mode === 'year' || period.quarter === current.quarter),
    r = periodRange(period),
    future = r.start > businessToday(),
    cps = kind === 'cps';
  const review = useScopedRead(
    `${reportingPeriodKey(period)}:${JSON.stringify(filters)}`,
    period,
    () =>
      cps
        ? cpsApi.getDashboard(cpsQuery(period, filters))
        : api.get(
            `/dashboard?mode=${period.mode}&year=${period.year}&quarter=${period.quarter}`,
          ),
    !currentScope && !future,
    String(user?.id ?? 'anonymous'),
  );
  // The model scope is the displayed snapshot; the return context is the complete
  // homepage selection captured together before navigation, even after a failed switch.
  const homeContext = location.state?.homeContext;
  const returnPeriod = homeContext?.period
    ? readReportingPeriod(new URLSearchParams(homeContext.period))
    : period;
  const savedFilters =
    homeContext?.filters || location.state?.homeFilters || {};
  const returnFilters = {
    channels: parseDimensionIds((savedFilters.channels || []).join(',')),
    products: parseDimensionIds((savedFilters.products || []).join(',')),
  };
  const setPeriod = (patch) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        Object.entries({ ...readReportingPeriod(previous), ...patch }).forEach(
          ([key, value]) => next.set(key, value),
        );
        return next;
      },
      {
        state: {
          ...location.state,
          homeContext: {
            period: { ...period, ...patch },
            filters: returnFilters,
          },
        },
      },
    );
  const back = (
    <Button
      className="ui-control"
      onClick={() =>
        navigate(
          homeHref(cps ? period : returnPeriod, cps ? filters : returnFilters),
        )
      }
    >
      ← 返回经营主控台
    </Button>
  );
  if (currentScope)
    return (
      <>
        <div className="mh-forecast-context">
          {back}
          <span>
            继承期间：{reportingPeriodLabel(period)}
            {cps
              ? ` · ${filters.channels.length ? filters.channels.length + '个渠道' : '全部授权渠道'} · ${filters.products.length ? filters.products.length + '个产品' : '全部授权产品'}`
              : ''}
            。现有模型提供当前季度与全年预测，未生成任意历史预测。
          </span>
        </div>
        {children}
      </>
    );
  const data = review.snapshot?.data,
    shown = review.snapshot?.scope || period,
    cards = data?.kpi_cards,
    p = data?.period;
  const rows = cps
    ? [
        [
          '签约 GMV（新签 + 续费）',
          p?.recorded_rows > 0 ? yuanToWan(signingGmv(p)) : null,
          null,
        ],
        [
          '实收金额',
          p?.recorded_rows > 0 ? yuanToWan(p?.actual_amount) : null,
          null,
        ],
      ]
    : [
        [
          '部门 GMV',
          data?.has_period_data === false ? null : cards?.total_gmv_actual,
          cards?.total_gmv_target,
        ],
        ['部门利润', cards?.total_profit_actual, cards?.total_profit_target],
      ];
  return (
    <div className="app-page mh-home mh-review">
      <PageHeader
        title={`${cps ? 'CPS 分析' : '整体业务'}复盘`}
        subtitle={reportingPeriodLabel(shown)}
        extra={[
          back,
          <ReportingPeriodPicker
            key="period"
            {...period}
            onChange={setPeriod}
            onCurrent={() => setPeriod(current)}
          />,
        ]}
      />
      <div className="mh-notice" role="status">
        {future
          ? '所选周期尚未开始，该周期不支持预测。'
          : '所选历史期间只显示实际与已设目标，不生成事后预测。'}
        {cps &&
          ` 当前范围：${filters.channels.length ? filters.channels.length + '个渠道' : '全部授权渠道'} / ${filters.products.length ? filters.products.length + '个产品' : '全部授权产品'}。`}
      </div>
      {(review.loading || review.error) && !future && (
        <div className="mh-notice" role={review.error ? 'alert' : 'status'}>
          {review.error
            ? '读取失败，保留上次成功期间的读数。'
            : `正在读取${reportingPeriodLabel(period)}${data ? '，仍显示上次成功期间。' : '…'}`}
          {review.error && (
            <Button className="ui-control" onClick={review.retry}>
              重试复盘
            </Button>
          )}
        </div>
      )}
      {!future && (
        <>
          <table className="mh-review-table">
            <caption>
              {cps
                ? '按继承的渠道与产品筛选；未录入不按0；签约GMV独立于实收'
                : '部门口径，不受 CPS 筛选影响'}{' '}
              · 单位：万元
            </caption>
            <thead>
              <tr>
                <th>指标</th>
                <th>已录入实际</th>
                <th>{cps ? '目标' : '期间目标'}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, actual, target]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td>{numberText(actual)}</td>
                  <td>{cps ? '未提供匹配目标' : numberText(target)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!cps && (
            <p className="mh-inline-note">
              期间最新录入值，可能包含期后补录；不代表历史某日的系统快照。
            </p>
          )}
          {cps && (
            <p className="mh-inline-note">
              签约 GMV
              直接汇总已存新签金额和续费金额。实收金额沿用业务记录，不按价格重算。金额未授权时显示“—”。
            </p>
          )}
        </>
      )}
    </div>
  );
}
