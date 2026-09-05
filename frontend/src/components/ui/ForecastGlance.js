import React, { useEffect, useState } from 'react';
import { Button, Skeleton } from 'antd';

import { useNavigate } from 'react-router-dom';
import { api } from '../../hooks/useAuth';
import Bullet from './Bullet';
import LedgerIcon from './LedgerIcon';

/**
 * 经营预测速览（设计方案 §4.1-3）
 * ------------------------------------------------------------------
 * 每个指标一格：左半环给「全年达成概率」，右子弹图把「实际 / 预测收官 / 目标」
 * 摞在同一条轨上——这是判断"照这个势头能不能收官"的最短路径，比三个数字并排更快读出结论。
 * 取数不变，仍是 POST /dashboard/forecast 的中性情景；接口失败时整块静默隐藏。
 */
const wan = (v) => {
  const n = Number(v || 0);
  return n.toLocaleString('zh-CN', { maximumFractionDigits: 0 });
};
// 2026-08-29 用户拍板：「置信」保留（与 ForecastPage 同口径）
const CONF_LABEL = { high: '高置信', medium: '中置信', low: '低置信·参考' };

function GlanceItem({ ind }) {
  const fy = ind.achievement?.full_year;
  // 目标未覆盖全年时后端不做达成判断，改发说明（reason/target_quarters）。
  // 此前前端不消费它：null 被画成「全年目标 0」还挂着「高置信」——错误的肯定断言（审计遗留 2）
  const note = ind.achievement?.full_year_target_note;
  const prob = fy?.prob_pct == null ? null : Math.round(fy.prob_pct);
  const yearH = ind.horizons?.[3];
  const closeQ = ind.horizons?.[0];
  const unit = ind.unit || '万元';

  const target = fy?.target ?? null;
  const forecast = yearH?.p50 ?? null;
  const actual = fy?.actual_ytd ?? note?.actual_ytd ?? null;
  const gap = fy?.gap;
  const probTone = prob == null ? 'graphite' : prob >= 70 ? 'up' : prob >= 40 ? 'downSoft' : 'down';
  // 数据不足（本季零录入）：p50 只是占位值，速览里不能拿它下「照当前势头会怎样」的结论
  // —— 此前这类指标被预测成刚好达标、概率 97%，在首屏是最刺眼的一条假消息。
  const insufficient = !!ind.basis?.insufficient_data;

  // 一句话结论放最前面：不用先看小字才知道好坏
  const verdict = insufficient ? '本季尚无实际录入，暂不作势头判断'
    : gap == null ? '—'
      : gap > 0 ? `照当前势头全年缺口 ${wan(gap)} ${unit}`
        : `照当前势头全年超目标 ${wan(-gap)} ${unit}`;

  if (note) {
    return (
      <div className="fg-cell">
        <div className="fg-head">
          <span className="fg-name">{ind.name}<em>{unit}</em></span>
          {/* 不作全年判断时置信标签一并隐藏，避免「不判断」旁边挂着「高置信」 */}
        </div>
        <div className="fg-lead">
          <b style={{ color: 'var(--faint)' }}>—</b>
          <span className="fg-lead-l">全年达成概率</span>
          <span className="fg-verdict" style={{ color: 'var(--faint)' }}>{note.reason || '目标未覆盖全年，不作达成判断'}</span>
        </div>
        <div className="fg-nums">
          <span><i className="fg-k-actual" />累计实际 <b>{wan(actual)}</b></span>
          <span><i className="fg-k-forecast" />预测收官 <b>{wan(forecast)}</b></span>
          <span><i className="fg-k-target" />目标({note.target_quarters ?? '部分'}季) <b>{wan(note.target_partial)}</b></span>
        </div>
        <div className="fg-gap">本季收官 {wan(closeQ?.p50)} {unit}</div>
      </div>
    );
  }

  return (
    <div className="fg-cell">
      <div className="fg-head">
        <span className="fg-name">{ind.name}<em>{unit}</em></span>
        <span className="fg-conf">{insufficient ? '数据不足' : (CONF_LABEL[yearH?.confidence] || '')}</span>
      </div>

      {/* 第一行：达成概率大数字 + 结论 */}
      <div className="fg-lead">
        <b style={{ color: `var(--${insufficient ? 'faint' : probTone})` }}>{insufficient || prob == null ? '—' : prob}{!insufficient && prob != null && <i>%</i>}</b>
        <span className="fg-lead-l">全年达成概率</span>
        <span className="fg-verdict" style={{ color: insufficient ? 'var(--faint)' : gap > 0 ? 'var(--down)' : 'var(--up)' }}>{verdict}</span>
      </div>

      {/* 第二行：三个量并排大数字，颜色与下方条一致——不需要再看图例 */}
      <div className="fg-nums">
        <span><i className="fg-k-actual" />累计实际 <b>{wan(actual)}</b></span>
        <span><i className="fg-k-forecast" />预测收官 <b>{wan(forecast)}</b></span>
        <span><i className="fg-k-target" />全年目标 <b>{wan(target)}</b></span>
      </div>

      {/* 第三行：三个量在同一条轨上 */}
      <Bullet actual={actual} forecast={forecast} target={target} label={ind.name} height={16} />
      <div className="fg-gap">本季收官 {wan(closeQ?.p50)} {unit}</div>
    </div>
  );
}

function ForecastGlance() {
  const navigate = useNavigate();
  const [inds, setInds] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    api.post('/dashboard/forecast', { factors: {} })
      .then((res) => {
        if (!alive) return;
        if (res.code === 0) {
          const primary = (res.data?.indicators || []).filter((i) => ['GMV', '净利润'].includes(i.name));
          setInds(primary);
          if (!primary.length) setFailed(true);
        } else setFailed(true);
      })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, []);

  if (failed) return null;

  return (
    <>
      <div className="section-title" style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
        <span>
          经营预测速览
          <span className="section-title-sub">中性情景 · 全年目标达成概率与收官预测</span>
        </span>
        <Button type="link" size="small" icon={<LedgerIcon name="rise" />} onClick={() => navigate('/forecast')} className="ui-control">
          完整预测 →
        </Button>
      </div>
      {!inds ? <Skeleton active paragraph={{ rows: 2 }} /> : (
        <div className="forecast-glance">
          {inds.map((ind) => <GlanceItem key={ind.name} ind={ind} />)}
        </div>
      )}
    </>
  );
}

export default ForecastGlance;
