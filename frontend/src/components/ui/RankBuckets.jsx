import React from 'react';

/**
 * 排名档位分布柱（设计方案 §4.8）
 * ------------------------------------------------------------------
 * 前三档 --up、未到榜 --down、其余 --mute。每根柱上标词数，底部标档位。
 * 词数来自窗口最后一个统计日、每词一票——用累计会把同一个词数多次。
 */
const BUCKETS = [
  { key: 't1', label: 'T1', tone: 'up' },
  { key: 't2_3', label: 'T2–3', tone: 'up' },
  { key: 't4_10', label: 'T4–10', tone: 'up' },
  { key: 't11_30', label: 'T11–30', tone: 'mute' },
  { key: 't31_100', label: 'T31–100', tone: 'mute' },
  { key: 'unranked', label: '未到榜', tone: 'down' },
];

export default function RankBuckets({ data }) {
  if (!data || !data.total) return <div className="rb-empty">窗口内没有关键词排名数据</div>;
  const max = Math.max(1, ...BUCKETS.map((b) => data[b.key] || 0));
  const top3 = (data.t1 || 0) + (data.t2_3 || 0) + (data.t4_10 || 0);
  return (
    <div className="rb">
      <div className="rb-title">
        排名档位分布
        <em>{data.date} · 共 {data.total} 词 · 前十 {top3} 词（{((top3 / data.total) * 100).toFixed(0)}%）· 单位：词</em>
      </div>
      <div className="rb-cols">
        {BUCKETS.map((b) => {
          const n = data[b.key] || 0;
          const h = (n / max) * 100;
          return (
            <div className="rb-col" key={b.key} title={`${b.label}：${n} 词`}>
              <span className="rb-n">{n}</span>
              <span className="rb-bar-wrap"><i style={{ height: `${h}%`, background: `var(--${b.tone})` }} /></span>
              <span className="rb-l">{b.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
