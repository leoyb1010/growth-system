import React from 'react';

/**
 * 周节奏条（设计方案 §4.2 顶部）
 * ------------------------------------------------------------------
 * 7 天，每天一组小柱表示当天的业务写入次数，今日高亮。
 * 数据取自 audit_logs 而非 projects.updated_at —— 后者只留最后一次修改时刻，
 * 同一天改三次也只算一次，画不出「哪天在推、哪天停摆」。
 * 未来的日子置灰而不是画 0 高柱，避免看成"那天没干活"。
 */
const BARS = 4;   // 每天用 4 根小柱表示强度档位

export default function WeekRhythm({ days = [] }) {
  if (!days.length) return null;
  const max = Math.max(1, ...days.map((d) => d.count || 0));

  return (
    <div className="rhythm" role="img" aria-label="本周每日更新次数">
      {days.map((d) => {
        const lit = d.is_future ? 0 : Math.ceil(((d.count || 0) / max) * BARS);
        return (
          <div key={d.date}
            className={d.is_today ? 'rhythm-day rhythm-day-today' : 'rhythm-day'}
            title={d.is_future ? `${d.date} 未到` : `${d.date} 更新 ${d.count} 次`}>
            <div className="rhythm-bars">
              {Array.from({ length: BARS }, (_, i) => (
                <i key={i} className={i < lit ? 'on' : ''} />
              ))}
            </div>
            <span className="rhythm-wd">{d.weekday}</span>
            <span className="rhythm-n">{d.is_future ? '—' : d.count}</span>
          </div>
        );
      })}
      <div className="rhythm-note">每日更新次数 · 单位：次</div>
    </div>
  );
}
