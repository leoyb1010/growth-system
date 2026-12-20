import React, { useEffect, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import useReducedMotion from '../../hooks/useReducedMotion';
import { calendarDays, numberText, summarizeHeatmapStats, yuanToWan } from './homeData';
import { amountPresentation, dayReceiptChange } from './heatPresentation';

export function HomeHeatmap({ period, rows, cutoff, onPeriodChange, onOpenDate, selectedDate, onSelectDate }) {
  const days = useMemo(
    () => calendarDays(period, rows, cutoff),
    [period, rows, cutoff],
  );
  const [internalChosen, setInternalChosen] = useState(cutoff);
  const isControlled = selectedDate !== undefined && typeof onSelectDate === "function";
  const chosen = isControlled ? (selectedDate || cutoff) : internalChosen;
  const reducedMotion = useReducedMotion();
  const [mode, setMode] = useState('amount');
  const stats = useMemo(() => summarizeHeatmapStats(days), [days]);
  const scroll = useRef(null),
    year = period.mode === 'year',
    cell = year ? 10 : 20;
  const leading = (dayjs(days[0].date).day() + 6) % 7;
  const positive = days
    .map((day) => day.value)
    .filter((value) => value > 0)
    .sort((a, b) => a - b);
  const byDate = new Map(days.map((day) => [day.date, day]));
  const comparison = (day) =>
    dayReceiptChange(
      day,
      byDate.get(dayjs(day.date).subtract(1, 'day').format('YYYY-MM-DD')),
    );
  const selected =
    days.find((day) => day.date === chosen) ||
    days.find((day) => day.date === cutoff) ||
    days[0];
  const months = [...new Set(days.map((day) => day.date.slice(0, 7)))].map(
    (month) => ({
      month,
      days: days.filter((day) => day.date.startsWith(month)),
    }),
  );
  const amountDescription = (day) =>
    day.state === 'future'
      ? '未来日期，尚未产生数据'
      : day.state === 'missing'
        ? '未录入，不按0计算'
        : day.state === 'masked'
          ? `实收金额未授权 · ${numberText(day.row?.count, 0)} 笔`
          : `${day.value < 0 ? '净退款' : '实收'} ${numberText(yuanToWan(day.value))} 万元 · ${numberText(day.row?.count, 0)} 笔`;
  const describe = (day) => {
    const amount = amountDescription(day);
    if (mode === 'amount') return '金额 · ' + amount;
    const change = comparison(day);
    return change.comparable
      ? `日环比 ${change.pct > 0 ? '+' : ''}${numberText(change.pct)}%${change.reason ? ' · ' + change.reason : ''} · ${amount}`
      : `日环比不可比 · ${change.reason} · ${amount}`;
  };
  const cutoffIndex = days.findIndex((day) => day.date === cutoff);
  useEffect(() => {
    if (year && window.innerWidth <= 600 && scroll.current) {
      scroll.current.scrollLeft = Math.max(
        0,
        (Math.floor((cutoffIndex + leading) / 7) - 4) * (cell + 3),
      );
    }
  }, [cutoffIndex, cell, leading, year]);
  useEffect(() => {
    const viewport = scroll.current;
    if (!year || !isControlled || !selectedDate || !viewport || viewport.scrollWidth <= viewport.clientWidth) return;
    const target = viewport.querySelector('.mh-day.is-selected');
    if (!target) return;
    // 只移动日历横轴，给放大后的选中框留出边距，保持上方趋势图的位置。
    const box = viewport.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    const shift = rect.left < box.left + 6 ? rect.left - box.left - 6
      : rect.right > box.right - 6 ? rect.right - box.right + 6 : 0;
    if (shift) viewport.scrollBy({ left: shift, behavior: reducedMotion ? 'instant' : 'smooth' });
  }, [year, period.year, cutoffIndex, isControlled, selectedDate, reducedMotion]);
  const focusDay = (date, focus = false, toggle = false) => {
    if (!days.some((day) => day.date === date)) return;
    if (isControlled) {
      onSelectDate(toggle && selectedDate === date ? null : date);
    } else {
      setInternalChosen(date);
    }
    if (focus)
      requestAnimationFrame(() =>
        scroll.current?.querySelector(`[data-date="${date}"]`)?.focus(),
      );
  };
  const renderDay = (day) => {
    const visual =
      mode === 'amount'
        ? amountPresentation(day.value, positive)
        : comparison(day);
    const painted = ['value', 'zero'].includes(day.state) && visual.tier > 0;
    return (
      <button
        type="button"
        key={day.date}
        data-date={day.date}
        className={`mh-day ${day.state} ${painted ? `heat-${visual.tone}-${visual.tier}` : ''} ${mode === 'amount' && day.value < 0 && day.state === 'value' ? 'negative' : ''} ${mode === 'change' && visual.comparable && visual.tone === 'neutral' ? 'change-flat' : ''} ${day.date === cutoff ? 'yesterday' : ''} ${isControlled && selectedDate === day.date ? 'is-selected' : ''}`}
        title={`${day.date}${day.date === cutoff ? ' 昨日' : ''} · ${describe(day)}`}
        aria-label={`${year ? '' : Number(day.date.slice(8)) + ' · '}${day.date}${day.date === cutoff ? ' 昨日' : ''} · ${describe(day)}`}
        tabIndex={day.date === selected.date ? 0 : -1}
        onClick={() => focusDay(day.date, false, true)}
        onKeyDown={(event) => {
          const n = (
            year
              ? { ArrowRight: 7, ArrowLeft: -7, ArrowDown: 1, ArrowUp: -1 }
              : { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 7, ArrowUp: -7 }
          )[event.key];
          if (n) {
            event.preventDefault();
            focusDay(dayjs(day.date).add(n, 'day').format('YYYY-MM-DD'), true);
          }
        }}
      >
        {year ? null : Number(day.date.slice(8))}
      </button>
    );
  };
  return (
    <>
      <div className="mh-heat-mode" role="group" aria-label="热力图口径">
        <button
          type="button"
          aria-pressed={mode === 'amount'}
          onClick={() => setMode('amount')}
        >
          金额
        </button>
        <button
          type="button"
          aria-pressed={mode === 'change'}
          onClick={() => setMode('change')}
        >
          日环比
        </button>
      </div>
      <div className="mh-calendar-caption">
        {days[0].date} 至 {days.at(-1).date} · {days.length} 个自然日 · 每格一天
        · {mode === 'amount' ? '金额' : '日环比'}
      </div>
      <div
        className={year ? 'mh-heat-scroll' : 'mh-heat-quarter'}
        ref={scroll}
        id="home-heat-scroll"
      >
        {year ? (
          <div className="mh-calendar" style={{ '--cell': `${cell}px` }}>
            <div className="mh-weekdays" aria-hidden="true">
              {['一', '', '三', '', '五', '', '日'].map((v, i) => (
                <span key={i}>{v}</span>
              ))}
            </div>
            <div>
              <div className="mh-months">
                {days.map(
                  (day, i) =>
                    (i === 0 || day.date.endsWith('-01')) && (
                      <button
                        type="button"
                        key={day.date}
                        style={{
                          left: `${Math.floor((i + leading) / 7) * (cell + 3)}px`,
                        }}
                        onClick={() =>
                          onPeriodChange({
                            mode: 'quarter',
                            quarter: `Q${Math.ceil(Number(day.date.slice(5, 7)) / 3)}`,
                          })
                        }
                        aria-label={`查看${Number(day.date.slice(5, 7))}月所在季度`}
                      >
                        {Number(day.date.slice(5, 7))}月
                      </button>
                    ),
                )}
              </div>
              <div
                className="mh-days"
                aria-label="年度日实收日历，方向键按日或周移动"
              >
                {Array.from({ length: leading }, (_, i) => (
                  <span key={'blank' + i} aria-hidden="true" />
                ))}
                {days.map(renderDay)}
              </div>
            </div>
          </div>
        ) : (
          <div className="mh-quarter-months">
            {months.map(({ month, days: monthDays }) => {
              const first = (dayjs(monthDays[0].date).day() + 6) % 7,
                trailing = 42 - first - monthDays.length;
              return (
                <section
                  className="mh-quarter-month"
                  key={month}
                  aria-label={`${period.year}年${Number(month.slice(5))}月`}
                >
                  <div className="mh-month-title">
                    <h3>{Number(month.slice(5))}月</h3>
                    <span>{monthDays.length}天</span>
                  </div>
                  <div className="mh-month-weekdays" aria-hidden="true">
                    {['一', '二', '三', '四', '五', '六', '日'].map((day) => (
                      <span key={day}>{day}</span>
                    ))}
                  </div>
                  <div className="mh-month-days">
                    {Array.from({ length: first }, (_, i) => (
                      <span
                        key={'leading' + i}
                        className="mh-month-blank"
                        aria-hidden="true"
                      />
                    ))}
                    {monthDays.map(renderDay)}
                    {Array.from({ length: trailing }, (_, i) => (
                      <span
                        key={'trailing' + i}
                        className="mh-month-blank"
                        aria-hidden="true"
                      />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
      <div className="mh-heat-legend">
        {mode === 'amount' && (
          <span>
            <i className="zero" />
            实收0
          </span>
        )}
        <span>
          <i className="missing" />
          未录入
        </span>
        <span>
          <i className="future" />
          未来
        </span>
        {mode === 'amount' && (
          <span>
            <i className="negative" />
            净退款
          </span>
        )}
        <span>深框为昨日</span>
        {mode === 'amount' ? (
          <span className="mh-intensity">
            金额低{' '}
            {[1, 2, 3, 4, 5].map((tier) => (
              <i
                key={tier}
                style={{ background: `var(--mh-heat-up-${tier})` }}
              />
            ))}{' '}
            高
          </span>
        ) : (
          <>
            <span className="mh-intensity">
              下跌{' '}
              {[5, 4, 3, 2, 1].map((tier) => (
                <i
                  key={tier}
                  style={{ background: `var(--mh-heat-down-${tier})` }}
                />
              ))}
            </span>
            <span className="mh-flat-key">持平</span>
            <span className="mh-intensity">
              {[1, 2, 3, 4, 5].map((tier) => (
                <i
                  key={tier}
                  style={{ background: `var(--mh-heat-up-${tier})` }}
                />
              ))}{' '}
              上涨
            </span>
          </>
        )}
      </div>
      <p className="mh-heat-basis">
        {mode === 'amount'
          ? '金额：正实收按本期分位分5档红色，同值同色；净负实收单列绿色。'
          : '日环比：仅比较前一自然日，前日须为正值；变动不足0.5%持平，强度按3%/10%/25%/50%分档。缺失、未授权或前日非正值均不可比。'}
      </p>
      <div className="mh-heat-stats" data-testid="home-heat-stats">
        <span>已录入 <b>{stats.recordedDays}</b> 天</span>
        <span>日均实收 <b>{stats.dailyAvg === null ? '—' : `${numberText(yuanToWan(stats.dailyAvg))} 万元`}</b></span>
        <span>峰值日 <b>{stats.peakDay ? `${numberText(yuanToWan(stats.peakDay.value))} 万元（${stats.peakDay.date.slice(5)}）` : '—'}</b></span>
        {stats.negativeDays > 0 && <span>净退款 <b>{stats.negativeDays}</b> 天</span>}
      </div>
      <div className="mh-day-detail" aria-live="polite" id="home-day-detail">
        <span>
          {selected.date} {selected.date === cutoff ? '· 昨日' : ''} ｜{' '}
          {describe(selected)}
        </span>
        {onOpenDate && selected.state !== 'future' && (
          <button
            type="button"
            className="mh-day-jump"
            onClick={() => onOpenDate(selected.date)}
          >
            查看当日明细 →
          </button>
        )}
      </div>
    </>
  );
}
export default HomeHeatmap;
