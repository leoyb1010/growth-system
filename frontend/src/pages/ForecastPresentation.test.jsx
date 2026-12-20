import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LIGHT } from '../theme/tokens';
import { MemoryRouter } from 'react-router-dom';
import HeroBand from '../components/ui/HeroBand';
import CockpitBand from '../components/ui/CockpitBand';

const api = vi.hoisted(() => ({ get: vi.fn(() => { throw new Error('Unexpected network'); }), post: vi.fn(() => { throw new Error('Unexpected network'); }) }));
vi.mock('../hooks/useAuth', () => ({ api, useAuth: () => ({ user: { id: 1, role: 'admin' } }) }));
vi.mock('antd', () => {
  const Wrap = ({ children }) => <div>{children}</div>;
  return { Button: Wrap, Row: Wrap, Col: Wrap, Segmented: Wrap, Slider: Wrap, Spin: Wrap, Empty: Wrap, Collapse: Wrap,
    Card: ({ children, title, extra, className, style }) => <section className={className} style={style}><header>{title}</header><aside>{extra}</aside>{children}</section>,
    Tag: ({ children, style, color }) => <span data-tag-color={color} style={style}>{children}</span>,
    Tooltip: ({ title, children }) => <div data-tooltip={typeof title === 'string' ? title : ''}>{children}</div>,
  };
});
vi.mock('../components/ForecastAlertPanel', () => ({ default: () => null }));
vi.mock('../components/ForecastInsightPanel', () => ({ PathToTargetPanel: () => null, AiDiagnosisCard: () => null, ModelBadges: () => null }));
vi.mock('../components/ui/QuarterBars', () => ({ default: () => null }));
vi.mock('../components/ui/CountUp', () => ({ default: ({ value, format }) => <span>{format ? format(value) : value}</span> }));
vi.mock('../components/ui/SettleBand', () => ({ default: () => null }));
vi.mock('../components/ui/LedgerIcon', () => ({ default: () => null }));
import { AchievementHero, ConfBadge, HorizonChip, IndicatorCard, QuarterHero, BacktestLine } from './ForecastPage';

beforeEach(() => {
  api.get.mockClear(); api.post.mockClear();
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Real network prohibited'); }));
  document.documentElement.style.setProperty('--ink', LIGHT.ink);
  document.documentElement.style.setProperty('--up', LIGHT.up);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.documentElement.removeAttribute('style'); });
const horizon = overrides => ({ key: 'full_year', label: '全年', p25: 12345, p50: 12345, p75: 12345, confidence: 'high', ...overrides });
const indicator = overrides => ({ name: '合成 GMV', unit: '万元', basis: { attainment_pct: 0, time_progress_pct: 90, current_actual: 0, current_target: 100 }, horizons: [], quarter_projection: [], ...overrides });
const assertPartial = container => {
  expect(container.textContent).toContain('待补齐资料');
  expect(container.textContent).not.toContain('12,345');
  expect(container.textContent).not.toContain('0%');
  expect(container.textContent).not.toContain('高置信');
};
test('recorded attainment is distinguished from model probability without forcing the probability to 100', () => {
  const ind = indicator({ achievement: { full_year: { target: 100, actual_ytd: 120, gap: -30, prob_pct: 91 } }, horizons: [{}, {}, {}, { p50: 130 }] });
  const { container, rerender } = render(<AchievementHero ind={ind} />);
  expect(container.textContent).toContain('当前录入累计已达目标');
  expect(container.querySelector('.fc-hero-n').textContent).toBe('91%');
  rerender(<AchievementHero ind={{ ...ind, achievement: { full_year: { ...ind.achievement.full_year, actual_ytd: 0 } } }} />);
  expect(container.textContent).not.toContain('当前录入累计已达目标');
});
const assertTerminal = container => {
  expect(container.textContent).toContain('全年已达成');
  expect(container.textContent).toContain('已录入实际 120万元 / 目标 100万元');
  expect(container.textContent).not.toMatch(/\d+%|预测年收官|本季达成/);
};
const assertAmount = container => {
  const value = container.querySelector('.fc-horizon-value');
  expect(value).not.toBeNull();
  expect(value.textContent).toBe('12,345万元');
  expect(value.childElementCount).toBe(0);
};
const assertNear = element => {
  expect(element.textContent).toContain('接近进度');
  expect(element.style.color).toBe('var(--upSoftText)');
};
const assertNeutral = element => {
  const expected = document.createElement('span'); expected.style.borderLeftColor = LIGHT.ink;
  const achievement = document.createElement('span'); achievement.style.borderLeftColor = LIGHT.up;
  expect(element.style.color).toBe('var(--ink)');
  expect(element.style.borderLeftColor).toBe(expected.style.borderLeftColor);
  expect(element.style.borderLeftColor).not.toBe(achievement.style.borderLeftColor);
};

test('incomplete annual data shows a truthful unknown state, not partial amounts, zero probability or confidence', () => {
  const { container } = render(<IndicatorCard ind={indicator({ annual_outcome: { status: 'unknown', complete: false }, horizons: [horizon({ is_partial: true })] })} />);
  assertPartial(container);
  expect(screen.getByRole('status').textContent).toContain('全年资料不完整');
  expect(screen.getByRole('status').textContent).toContain('补齐前不作全年达成判断');
  expect(container.querySelector('[data-tooltip]').getAttribute('data-tooltip')).toContain('不能把已录入部分当作全年实际');
  expect(api.get).not.toHaveBeenCalled(); expect(api.post).not.toHaveBeenCalled();
});
test('completed annual outcome is recorded achievement, not a probability forecast', () => {
  const { container } = render(<IndicatorCard ind={indicator({ annual_outcome: { status: 'achieved', complete: true, actual: 120, target: 100 }, horizons: [horizon({ is_actual: true, p50: 120 })] })} />);
  assertTerminal(container);
  expect(container.textContent).not.toContain('高置信');
  expect(container.querySelector('[data-tooltip]').getAttribute('data-tooltip')).toContain('非预测值');
});
test('quarter pace uses the canonical near-threshold light-red text token instead of binary risk green', () => {
  const { rerender } = render(<IndicatorCard ind={indicator({ basis: { attainment_pct: 85, time_progress_pct: 90 } })} />);
  assertNear(screen.getByText(/本季达成 85%/));
  rerender(<IndicatorCard ind={indicator({ basis: { attainment_pct: 84, time_progress_pct: 90 } })} />);
  expect(screen.getByText(/本季达成 84%/).style.color).toBe('var(--down)');
  rerender(<IndicatorCard ind={indicator({ basis: { attainment_pct: 90, time_progress_pct: 90 } })} />);
  expect(screen.getByText(/本季达成 90%/).style.color).toBe('var(--up)');
});
test('high confidence stays neutral rather than suggesting positive business achievement', () => {
  render(<ConfBadge level="high" />);
  assertNeutral(screen.getByText('高置信'));
});
test('amount and unit share the nonbreaking value class; real forecast tooltip names its quantiles', () => {
  const { container } = render(<HorizonChip h={horizon({})} unit="万元" />);
  assertAmount(container);
  expect(container.querySelector('[data-tooltip]').getAttribute('data-tooltip')).toContain('P25–P75');
  expect(container.querySelector('[data-tooltip]').getAttribute('data-tooltip')).toContain('非对账数字');
});
test('zero is a valid recorded actual and must not be hidden as missing data', () => {
  render(<HorizonChip h={horizon({ is_actual: true, p50: 0 })} unit="万元" />);
  expect(screen.getByText('0万元')).toBeTruthy();
  expect(screen.queryByText('待补齐资料')).toBeNull();
});

// Explicit rendered bad-state mutations based on baseline 4b20243 behavior:
// partial values rendered normally, no annual outcome, binary pace, semantic-red confidence,
// and unclassified amount nodes. The same assertions above must reject each old behavior.
test('guards self-prove against rendered old-behavior fixtures, not source keywords', () => {
  let view = render(<div><div className="value-commit">12,345万元</div><span>高置信</span><span>0%</span></div>);
  expect(() => assertPartial(view.container)).toThrow();
  expect(() => assertTerminal(view.container)).toThrow();
  expect(() => assertAmount(view.container)).toThrow();
  view.unmount();
  view = render(<span style={{ color: 'var(--down)' }}>本季达成 85% · 慢于进度</span>);
  expect(() => assertNear(view.container.firstChild)).toThrow();
  view.unmount();
  view = render(<span style={{ color: 'var(--ink)', borderLeft: `2px solid ${LIGHT.up}` }}>高置信</span>);
  expect(() => assertNeutral(view.container.firstChild)).toThrow();
});

// ── v10：状态与方法标、本季卡、回测小字 ──
const qHorizon = (o) => ({ key: 'current_quarter', label: '本季度', p10: 1700, p25: 1800, p50: 2000, p75: 2220, p90: 2400, interval_pct: 11, confidence: 'medium', method: 'pace', state: 'normal', ...o });
const bt = { quarter: 'Q3', label: '2026-Q3', mape_pct: 3.6, cover50_pct: 52, cover80_pct: 81, bias_pct: -1.3, samples: 92, quarters: [{ label: '2026-Q3', mape_pct: 3.6, cover50_pct: 52, cover80_pct: 81 }] };

test('full-year achieved: keeps the closing forecast and expected surplus prominent', () => {
  const ind = indicator({
    achievement: { full_year: { target: 6704, actual_ytd: 8012, prob_pct: 100, gap: -3870, state: 'locked' } },
    horizons: [{}, {}, {}, { key: 'full_year', p25: 10300, p50: 10574, p75: 10840, method: 'prior', state: 'locked' }],
  });
  const { container } = render(<AchievementHero ind={ind} />);
  expect(container.textContent).toContain('已达成');
  expect(container.textContent).toContain('全年预计收官');
  expect(container.textContent).toContain('目标已达成，收官预测继续更新');
  expect(container.textContent).toContain('全年预计超目标 3,870万元');
  expect(container.textContent).toContain('累计 8,012');
  expect(container.querySelector('.fc-hero-n').textContent).toBe('10,574万元');
  expect(container.textContent).not.toContain('已锁定');
  expect(container.textContent).not.toMatch(/100%/);
});

test('achieved annual forecast still responds to scenario changes when this quarter has no actual', () => {
  const annual = { key: 'full_year', p25: 10000, p50: 10574, p75: 11000, method: 'prior', state: 'locked', interval_pct: 4 };
  const ind = indicator({
    basis: { insufficient_data: true },
    achievement: { full_year: { target: 6704, actual_ytd: 8012, prob_pct: 100, gap: -3870, state: 'locked' } },
    horizons: [annual],
  });
  const { container, rerender } = render(<AchievementHero ind={ind} />);
  expect(container.querySelector('.fc-hero-n').textContent).toBe('10,574万元');
  expect(container.textContent).toContain('区间 ±4%');
  const revised = { ...ind, horizons: [{ ...annual, p50: 11574, method: 'manual' }],
    achievement: { full_year: { ...ind.achievement.full_year, gap: -4870 } } };
  rerender(<AchievementHero ind={revised} base={ind} />);
  expect(container.querySelector('.fc-hero-n').textContent).toBe('11,574万元');
  expect(container.textContent).toContain('全年预计超目标 4,870万元');
  expect(container.textContent).toContain('手工');
  expect(container.textContent).toContain('+1000');
  expect(container.textContent).toContain('累计 8,012');
});

test('achieved annual forecast treats zero as a value and missing prediction as unknown', () => {
  const ind = indicator({ achievement: { full_year: { target: 100, actual_ytd: 120, state: 'locked', gap: 0 } },
    horizons: [{ key: 'full_year', p50: 0 }] });
  const { container, rerender } = render(<AchievementHero ind={ind} />);
  expect(container.querySelector('.fc-hero-n').textContent).toBe('0万元');
  expect(container.textContent).toContain('全年预计恰好达标');
  rerender(<AchievementHero ind={{ ...ind, horizons: [] }} />);
  expect(container.querySelector('.fc-hero-n').textContent).toBe('—万元');
});

test('quarter card (normal): fan bar foot shows interval and probability; backtest line below', () => {
  const ind = indicator({
    basis: { current_quarter: 'Q4', current_actual: 600, current_target: 2100, method: 'pace', quarter_state: 'normal' },
    horizons: [qHorizon({})],
    achievement: { current_quarter: { target: 2100, prob_pct: 27, gap: 100, state: 'normal' } },
    backtest: bt,
  });
  const { container } = render(<QuarterHero ind={ind} />);
  expect(container.textContent).toContain('区间 ±11%');
  expect(container.textContent).toContain('达成概率 27%');
  expect(container.textContent).toContain('流速');
  expect(container.textContent).toContain('Q3 回测：误差 3.6%，区间覆盖 52%');
  const tips = [...container.querySelectorAll('[data-tooltip]')].map((n) => n.getAttribute('data-tooltip'));
  expect(tips.some((t) => t.includes('50% 区间') && t.includes('80% 区间'))).toBe(true);
});

test('quarter card (pending entry): dash instead of a number, says it holds the prior, no probability', () => {
  const ind = indicator({
    basis: { current_quarter: 'Q4', current_actual: 0, current_target: 2011, method: 'prior', quarter_state: 'pending_entry' },
    horizons: [qHorizon({ method: 'prior', state: 'pending_entry', p50: 2875 })],
    achievement: { current_quarter: null, current_quarter_state: { state: 'pending_entry', target: 2011, reason: '本季还没有录入，暂按先验' } },
  });
  const { container } = render(<QuarterHero ind={ind} />);
  expect(container.querySelector('.fc-qcard-n').textContent).toBe('—');
  expect(container.textContent).toContain('本季还没有录入，暂按先验');
  expect(container.textContent).toContain('待录入');
  expect(container.textContent).not.toContain('达成概率');
});

test('quarter card (insufficient): gives the number but no probability', () => {
  const ind = indicator({
    basis: { current_quarter: 'Q4', current_actual: 250, current_target: 2011, method: 'prior', quarter_state: 'insufficient' },
    horizons: [qHorizon({ method: 'prior', state: 'insufficient', p50: 2812 })],
    achievement: { current_quarter: null, current_quarter_state: { state: 'insufficient', target: 2011, reason: '本季观测不足两周，暂不给达成概率' } },
  });
  const { container } = render(<QuarterHero ind={ind} />);
  expect(container.querySelector('.fc-qcard-n').textContent).toContain('2,812');
  expect(container.textContent).toContain('数据不足 · 暂不给概率');
  expect(container.textContent).not.toContain('达成概率');
});

test('horizon chip: pending current quarter shows a dash and the state; tooltip keeps quantile names', () => {
  const { container } = render(<HorizonChip h={qHorizon({ state: 'pending_entry', method: 'prior' })} unit="万元" />);
  expect(container.querySelector('.fc-horizon-value').textContent).toBe('—');
  expect(container.textContent).toContain('待录入');
  const tip = container.querySelector('[data-tooltip]').getAttribute('data-tooltip');
  expect(tip).toContain('P25–P75');
  expect(tip).toContain('P10–P90');
  expect(tip).toContain('先验混合');
});

test('backtest line renders nothing without a backtest', () => {
  const { container } = render(<BacktestLine bt={null} />);
  expect(container.textContent).toBe('');
});

for (const key of ['current_quarter', 'half_year', 'full_year']) {
  test(`${key} keeps its numeric prediction when the target is achieved`, () => {
    const { container } = render(<HorizonChip h={horizon({ key, state: 'locked' })} unit="万元" />);
    expect(container.querySelector('.fc-horizon-value').textContent).toBe('12,345万元');
    expect(container.textContent).toContain('已达成');
    expect(container.textContent).toContain('高置信');
    expect(container.textContent).not.toContain('已锁定');
  });
}

test('dashboard keeps the annual forecast and describes achievement as a status', () => {
  const { container } = render(<MemoryRouter><HeroBand timeProgress={80} gmv={{
    label: 'GMV', value: 8012, rate: 120, unit: '万元',
    forecast: { scope: 'year', state: 'locked', lo: 10300, p50: 10574, hi: 10840, target: 6704 },
  }} /></MemoryRouter>);
  expect(container.textContent).toContain('全年目标已达成 · 预测继续更新');
  expect(container.querySelector('.ck-hero-settle')).not.toBeNull();
  expect(container.textContent).not.toContain('不再显示概率');
});

test('missing historical trend points are treated as missing, not zero, in delta pills', () => {
  // 倒数第二点缺失（null）：旧实现 map(Number) 把 null 变 0 → 20 ⬇ 100%；现在应不给环比
  const heroMissing = render(<MemoryRouter><HeroBand timeProgress={80} gmv={{
    label: 'GMV', value: 100, rate: 50, unit: '万元', series: [20, null], delta: null,
  }} /></MemoryRouter>);
  expect(heroMissing.container.querySelector('.ck-pill')).toBeNull();
  cleanup();
  const heroComplete = render(<MemoryRouter><HeroBand timeProgress={80} gmv={{
    label: 'GMV', value: 100, rate: 50, unit: '万元', series: [20, 100], delta: null,
  }} /></MemoryRouter>);
  expect(heroComplete.container.querySelector('.ck-pill')).not.toBeNull();
  cleanup();
  const bandMissing = render(<MemoryRouter><CockpitBand items={[
    { key: 'cps', label: 'CPS', value: 100, unit: '万元', series: [20, null] },
  ]} /></MemoryRouter>);
  expect(bandMissing.container.querySelector('.ck-delta')).toBeNull();
  cleanup();
  const bandComplete = render(<MemoryRouter><CockpitBand items={[
    { key: 'cps', label: 'CPS', value: 100, unit: '万元', series: [20, 100] },
  ]} /></MemoryRouter>);
  expect(bandComplete.container.querySelector('.ck-delta')).not.toBeNull();
});
