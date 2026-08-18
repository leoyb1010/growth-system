import React, { useEffect, useState } from 'react';
import { Button, Skeleton } from 'antd';
import { RiseOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { api } from '../../hooks/useAuth';
import Gauge from './Gauge';
import Bullet from './Bullet';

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
const CONF_LABEL = { high: '高置信', medium: '中置信', low: '低置信·情景参考' };

function GlanceItem({ ind }) {
  const fy = ind.achievement?.full_year;
  const prob = fy?.prob_pct == null ? null : Math.round(fy.prob_pct);
  const yearH = ind.horizons?.[3];
  const closeQ = ind.horizons?.[0];
  const unit = ind.unit || '万元';

  const target = fy?.target ?? null;
  const forecast = yearH?.p50 ?? null;
  const actual = fy?.actual_ytd ?? null;
  const gap = fy?.gap;

  return (
    <div className="fg-cell">
      <div className="fg-head">
        <span className="fg-name">{ind.name}</span>
        <span className="fg-conf">{CONF_LABEL[yearH?.confidence] || ''}</span>
      </div>

      <div className="fg-body">
        {prob != null && <Gauge value={prob} size={112} label="全年达成概率" />}

        <div className="fg-bullet">
          <Bullet
            actual={actual} forecast={forecast} target={target}
            label={ind.name} height={20}
          />
          <div className="fg-legend">
            <span><i className="fg-k-actual" />实际 {wan(actual)}</span>
            <span><i className="fg-k-forecast" />预测收官 {wan(forecast)}</span>
            <span><i className="fg-k-target" />目标 {wan(target)}</span>
            <span className="fg-unit">单位：{unit}</span>
          </div>
          <div className="fg-gap">
            本季收官 {wan(closeQ?.p50)} {unit}
            {gap > 0 && <b className="fg-short"> · 缺口 {wan(gap)} {unit}</b>}
            {gap < 0 && <b className="fg-surplus"> · 富余 {wan(-gap)} {unit}</b>}
          </div>
        </div>
      </div>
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
        <Button type="link" size="small" icon={<RiseOutlined />} onClick={() => navigate('/forecast')}>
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
