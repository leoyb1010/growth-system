import React from 'react';

/**
 * 状态华夫图
 * ------------------------------------------------------------------
 * 设计方案 §4.1-4：一格 = 一个项目。相比饼图，华夫图能同时回答
 * 「各状态占比多少」和「总共几个」，而饼图只回答前者。
 * groups: [{ status, count, color }]
 */
export default function Waffle({ groups = [], total }) {
  const list = groups.filter((g) => g.count > 0);
  const sum = total ?? list.reduce((s, g) => s + g.count, 0);
  if (!sum) return <div className="waffle-empty">暂无重点工作</div>;

  const cells = [];
  list.forEach((g) => {
    for (let i = 0; i < g.count; i += 1) {
      cells.push({ key: `${g.status}-${i}`, color: g.color, status: g.status });
    }
  });

  return (
    <div className="waffle-wrap">
      <div className="waffle" role="img" aria-label={`重点工作状态分布，共 ${sum} 项`}>
        {cells.map((c) => (
          <i key={c.key} title={c.status} style={{ background: c.color }} />
        ))}
      </div>
      <div className="waffle-legend">
        {list.map((g) => (
          <span key={g.status}>
            <i style={{ background: g.color }} />{g.status} {g.count}
          </span>
        ))}
        <span className="waffle-total">共 {sum} 个 · 一格 = 一项</span>
      </div>
    </div>
  );
}
