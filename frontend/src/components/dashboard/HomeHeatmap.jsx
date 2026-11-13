import React, { useEffect, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { calendarDays, numberText, yuanToWan } from './homeData';

export function HomeHeatmap({ period, rows, cutoff, onPeriodChange }) {
  const days = useMemo(
    () => calendarDays(period, rows, cutoff),
    [period, rows, cutoff],
  );
  const [chosen, setChosen] = useState(cutoff);
  const scroll = useRef(null),
    year = period.mode === 'year',
    cell = year ? 10 : 20;
  const leading = (dayjs(days[0].date).day() + 6) % 7;
  const positive = days
    .map((day) => day.value)
    .filter((value) => value > 0)
    .sort((a, b) => a - b);
  // Empirical quintiles are visual only. Tied amounts always share their midpoint rank.
  const tierFor = (value) => {
    if (!(value > 0)) return null;
    const rank =
      ((positive.indexOf(value) + positive.lastIndexOf(value)) / 2 + 0.5) /
      positive.length;
    return Math.max(1, Math.min(5, Math.ceil(rank * 5)));
  };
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
  const describe = (day) =>
    day.state === 'future'
      ? '未来日期，尚未产生数据'
      : day.state === 'missing'
        ? '未录入，不按0计算'
        : day.state === 'masked'
          ? `实收金额未授权 · ${numberText(day.row?.count, 0)} 笔`
          : `${day.value < 0 ? '净退款' : '实收'} ${numberText(yuanToWan(day.value))} 万元 · ${numberText(day.row?.count, 0)} 笔`;
  useEffect(() => {
    if (year && window.innerWidth <= 600 && scroll.current) {
      const index = days.findIndex((day) => day.date === cutoff);
      scroll.current.scrollLeft = Math.max(
        0,
        (Math.floor((index + leading) / 7) - 4) * (cell + 3),
      );
    }
  }, [days, cutoff, cell, leading, year]);
  const focusDay = (date, focus = false) => {
    if (!days.some((day) => day.date === date)) return;
    setChosen(date);
    if (focus)
      requestAnimationFrame(() =>
        scroll.current?.querySelector(`[data-date="${date}"]`)?.focus(),
      );
  };
  const renderDay = (day) => {
    const tier = day.state === 'value' ? tierFor(day.value) : null;
    return (
      <button
        type="button"
        key={day.date}
        data-date={day.date}
        className={`mh-day ${day.state} ${tier ? 'heat-' + tier : ''} ${day.value < 0 && day.state === 'value' ? 'negative' : ''} ${day.date === cutoff ? 'yesterday' : ''}`}
        title={`${day.date}${day.date === cutoff ? ' 昨日' : ''} · ${describe(day)}`}
        aria-label={`${year ? '' : Number(day.date.slice(8)) + ' · '}${day.date}${day.date === cutoff ? ' 昨日' : ''} · ${describe(day)}`}
        tabIndex={day.date === selected.date ? 0 : -1}
        onClick={() => focusDay(day.date)}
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
      <div className="mh-calendar-caption">
        {days[0].date} 至 {days.at(-1).date} · {days.length} 个自然日 · 每格一天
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
        <span>
          <i className="zero" />
          实收0
        </span>
        <span>
          <i className="missing" />
          未录入
        </span>
        <span>
          <i className="future" />
          未来
        </span>
        <span>
          <i className="negative" />
          净退款
        </span>
        <span>深框为昨日</span>
        <span className="mh-intensity">
          低{' '}
          {[1, 2, 3, 4, 5].map((tier) => (
            <i key={tier} style={{ background: `var(--mh-heat-${tier})` }} />
          ))}{' '}
          高
        </span>
      </div>
      <p className="mh-heat-basis">
        蓝色按本期正实收分位分档 · 同值同色 · 净退款单列
      </p>
      <div className="mh-day-detail" aria-live="polite" id="home-day-detail">
        {selected.date} {selected.date === cutoff ? '· 昨日' : ''} ｜{' '}
        {describe(selected)}
      </div>
    </>
  );
}
export default HomeHeatmap;
