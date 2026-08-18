import React from 'react';
import Bullet from './Bullet';

/**
 * 分组子弹图（设计方案 §4.3 底部）
 * ------------------------------------------------------------------
 * 一条轨里叠「实际 / 预测收官 / 目标」，右侧列出预测收官、缺口、达成概率。
 * 相比每个指标各画一张图，同一张表里各指标共用列宽，可以横向比较
 * "哪个指标缺口最大、哪个概率最低"——这正是排优先级时要回答的问题。
 *
 * 各指标量级不同，因此每行按各自的量归一（不是全表共用一个 max），
 * 否则小量级指标会被压成一条看不见的线。
 */
const fmtNum = (v) => (v == null ? '—'
  : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 0 }));

const probTone = (p) => (p == null ? 'graphite' : p >= 70 ? 'up' : p >= 40 ? 'downSoft' : 'down');

export default function BulletTable({ rows = [] }) {
  const list = rows.filter((r) => r && r.target > 0);
  if (!list.length) return null;

  return (
    <div className="bt">
      <div className="bt-head">
        <span>指标</span>
        <span>实际 / 预测 / 目标</span>
        <span className="bt-num">预测收官</span>
        <span className="bt-num">缺口 / 超目标</span>
        <span className="bt-num">达成概率</span>
      </div>
      {list.map((r) => (
        <div className="bt-row" key={r.name}>
          <span className="bt-name">
            {r.name}
            <em>{r.unit}</em>
          </span>
          <span className="bt-chart">
            <Bullet actual={r.actual} forecast={r.forecast} target={r.target} height={18} label={r.name} />
          </span>
          <span className="bt-num bt-mono">{fmtNum(r.forecast)}</span>
          <span className="bt-num bt-mono"
            style={{ color: r.gap == null || Math.abs(r.gap) < 0.5 ? 'var(--faint)' : r.gap > 0 ? 'var(--down)' : 'var(--up)' }}>
            {r.gap == null ? '—'
              : Math.abs(r.gap) < 0.5 ? '持平'
                : r.gap > 0 ? `-${fmtNum(r.gap)}` : `+${fmtNum(-r.gap)}`}
          </span>
          <span className="bt-num bt-mono" style={{ color: `var(--${probTone(r.prob)})` }}>
            {r.prob == null ? '—' : `${Math.round(r.prob)}%`}
          </span>
        </div>
      ))}
      <div className="bt-note">
        红色实心 = 累计实际 · 浅红描边 = 预测收官 · 灰竖线 = 全年目标 ·
        「−」为缺口（预测低于目标），「+」为超目标 · 各行按自身量级归一，只比"离目标多远"，不比绝对值大小
      </div>
    </div>
  );
}
