import React from 'react';

/**
 * 周节奏条（本周管理顶部）
 * ------------------------------------------------------------------
 * 用户反馈：四根小柱看不懂、日期点不了。改为 7 个可点的日期格：
 * 每格 = 星期 + 日期 + 当天业务写入次数（大数字），今日高亮，未来日置灰不可点。
 * 点选某天 → 下方「变更」时间轴切到那一天；再点一次回到今天。
 */
export default function WeekRhythm({ days = [], selected, onSelect }) {
  if (!days.length) return null;
  const max = Math.max(1, ...days.map((d) => d.count || 0));
  return (
    <div className="rhythm2" role="tablist" aria-label="本周每日更新次数">
      {days.map((d) => {
        const on = selected ? selected === d.date : d.is_today;
        const cls = ['rhythm2-day'];
        if (on) cls.push('on');
        if (d.is_today) cls.push('today');
        if (d.is_future) cls.push('future');
        const pct = d.is_future ? 0 : ((d.count || 0) / max) * 100;
        return (
          <button type="button" key={d.date} className={cls.join(' ')} disabled={d.is_future}
            role="tab" aria-selected={on}
            onClick={() => onSelect && onSelect(on && !d.is_today ? null : d.date)}
            title={d.is_future ? `${d.date} 未到` : `${d.date} · 更新 ${d.count} 次 · 点击查看当天变更`}>
            <span className="rhythm2-wd">周{d.weekday}<em>{d.date.slice(5)}</em></span>
            <b className="rhythm2-n">{d.is_future ? '—' : d.count}</b>
            <span className="rhythm2-bar"><i style={{ width: `${pct}%` }} /></span>
            <span className="rhythm2-cap">{d.is_future ? '未到' : d.is_today ? '今天' : '次更新'}</span>
          </button>
        );
      })}
      <div className="rhythm2-note">每日业务写入次数 · 点某天可看当天变更</div>
    </div>
  );
}
