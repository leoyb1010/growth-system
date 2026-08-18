import React from 'react';
import { STATUS_COLORS } from '../../utils/constants';

/**
 * 下周日程带（设计方案 §4.2）
 * ------------------------------------------------------------------
 * 横向 7 天，事项按到期日落到对应列，用左边框语义色区分状态；
 * 无事项的日子置灰——空日和"有事但没排"必须看得出区别。
 */
const WD = ['日', '一', '二', '三', '四', '五', '六'];

export default function WeekCalendar({ start, items = [], onOpen }) {
  const base = start ? new Date(`${start}T00:00:00`) : new Date();
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(base);
    d.setDate(d.getDate() + i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return {
      key,
      md: `${d.getMonth() + 1}/${d.getDate()}`,
      wd: WD[d.getDay()],
      items: items.filter((p) => String(p.due_date || '').slice(0, 10) === key),
    };
  });

  const total = days.reduce((s, d) => s + d.items.length, 0);

  return (
    <div className="cal">
      <div className="cal-grid">
        {days.map((d) => (
          <div className={d.items.length ? 'cal-day' : 'cal-day cal-day-empty'} key={d.key}>
            <div className="cal-head"><b>{d.wd}</b><span>{d.md}</span></div>
            {d.items.length === 0
              ? <div className="cal-none">—</div>
              : d.items.map((p) => (
                <button type="button" className="cal-item" key={p.id}
                  style={{ borderLeftColor: (STATUS_COLORS[p.status] || {}).dot || 'var(--mute)' }}
                  onClick={() => onOpen && onOpen(p)} title={`${p.name} · ${p.status}`}>
                  {p.name}
                </button>
              ))}
          </div>
        ))}
      </div>
      <div className="cal-note">
        {total > 0 ? `未来 7 天共 ${total} 项到期 · 单位：个` : '未来 7 天没有到期的重点工作'}
      </div>
    </div>
  );
}
