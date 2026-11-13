import React, { useEffect, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { calendarDays, numberText, yuanToWan } from './homeData';

export function HomeHeatmap({ period, rows, cutoff, onPeriodChange }) {
  const days = useMemo(
    () => calendarDays(period, rows, cutoff),
    [period, rows, cutoff],
  );
  const [chosen, setChosen] = useState(cutoff),
    scroll = useRef(null),
    year = period.mode === 'year',
    cell = year ? 10 : 20;
  const leading = (dayjs(days[0].date).day() + 6) % 7,
    max = Math.max(1, ...days.map((d) => d.value ?? 0));
  const selected =
    days.find((d) => d.date === chosen) ||
    days.find((d) => d.date === cutoff) ||
    days[0];
  const describe = (day) =>
    day.state === 'future'
      ? '未来日期，尚未产生数据'
      : day.state === 'missing'
        ? '未录入，不按0计算'
        : day.state === 'masked'
          ? `实收金额未授权 · ${numberText(day.row?.count, 0)} 笔`
          : `实收 ${numberText(yuanToWan(day.value))} 万元 · ${numberText(day.row?.count, 0)} 笔`;
  useEffect(() => {
    if (window.innerWidth <= 600 && scroll.current) {
      const index = days.findIndex((d) => d.date === cutoff);
      scroll.current.scrollLeft = Math.max(
        0,
        (Math.floor((index + leading) / 7) - 4) * (cell + 3),
      );
    }
  }, [days, cutoff, cell, leading]);
  const focusDay = (date, focus = false) => {
    if (!days.some((d) => d.date === date)) return;
    setChosen(date);
    if (focus)
      requestAnimationFrame(() =>
        scroll.current?.querySelector(`[data-date="${date}"]`)?.focus(),
      );
  };
  return (
    <>
      <div className="mh-heat-scroll" ref={scroll} id="home-heat-scroll">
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
                        year
                          ? onPeriodChange({
                              mode: 'quarter',
                              quarter: `Q${Math.ceil(Number(day.date.slice(5, 7)) / 3)}`,
                            })
                          : focusDay(day.date)
                      }
                      aria-label={`查看${Number(day.date.slice(5, 7))}月${year ? '所在季度' : '首日'}`}
                    >
                      {Number(day.date.slice(5, 7))}月
                    </button>
                  ),
              )}
            </div>
            <div
              className="mh-days"
              aria-label="日实收日历，方向键按日或周移动"
            >
              {Array.from({ length: leading }, (_, i) => (
                <span key={'blank' + i} />
              ))}
              {days.map((day) => (
                <button
                  type="button"
                  key={day.date}
                  data-date={day.date}
                  className={`mh-day ${day.state} ${day.date === cutoff ? 'yesterday' : ''}`}
                  style={
                    day.state === 'value'
                      ? {
                          '--heat-strength': `${20 + Math.floor((day.value / max) * 4) * 20}%`,
                        }
                      : undefined
                  }
                  title={`${day.date}${day.date === cutoff ? ' 昨日' : ''} · ${describe(day)}`}
                  aria-label={`${day.date}${day.date === cutoff ? ' 昨日' : ''} · ${describe(day)}`}
                  tabIndex={day.date === selected.date ? 0 : -1}
                  onClick={() => focusDay(day.date)}
                  onKeyDown={(e) => {
                    const n = {
                      ArrowRight: 7,
                      ArrowLeft: -7,
                      ArrowDown: 1,
                      ArrowUp: -1,
                    }[e.key];
                    if (n) {
                      e.preventDefault();
                      focusDay(
                        dayjs(day.date).add(n, 'day').format('YYYY-MM-DD'),
                        true,
                      );
                    }
                  }}
                />
              ))}
            </div>
          </div>
        </div>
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
        <span>深框为昨日</span>
        <span className="mh-intensity">
          低{' '}
          {['20%', '40%', '60%', '80%', '100%'].map((v) => (
            <i
              key={v}
              style={{
                background: `color-mix(in srgb,var(--accent) ${v},var(--panel))`,
              }}
            />
          ))}{' '}
          高
        </span>
      </div>
      <div className="mh-day-detail" aria-live="polite" id="home-day-detail">
        {selected.date} {selected.date === cutoff ? '· 昨日' : ''} ｜{' '}
        {describe(selected)}
      </div>
    </>
  );
}

export default HomeHeatmap;
