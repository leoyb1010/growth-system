import React, { useEffect, useState } from 'react';
import { Button, Skeleton } from 'antd';
import { RiseOutlined, AimOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { api } from '../../hooks/useAuth';
import useSettleNumber from './motion/useSettleNumber';
import PanelCard from './PanelCard';

const fmt = (v, unit) => {
  const n = Number(v || 0);
  const s = Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1)}万` : `${Math.round(n)}`;
  return unit ? `${s}${unit}` : s;
};
// 达成概率越高越好：高=达成红，中=浅绿，低=落后绿
const probColor = (p) => (p >= 70 ? 'var(--up)' : p >= 40 ? 'var(--downSoft)' : 'var(--down)');
const CONF_LABEL = { high: '高置信', medium: '中置信', low: '低置信' };

function GlanceItem({ ind, index }) {
  const fy = ind.achievement?.full_year;
  const prob = Math.round(fy?.prob_pct ?? 0);
  const shown = useSettleNumber(prob, { duration: 1100 });
  const closeQ = ind.horizons?.[0];
  const yearH = ind.horizons?.[3];
  const color = probColor(prob);
  return (
    <div className="list-item-enter" style={{ '--stagger-index': index, flex: 1, minWidth: 200, padding: '12px 14px', background: 'var(--bg-muted)', borderRadius: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-1)' }}>{ind.name}</span>
        {yearH && <span style={{ fontSize: 10, color: 'var(--text-3)' }}>{CONF_LABEL[yearH.confidence] || ''}</span>}
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 4 }}>
        {fy ? (
          <>
            <span style={{ fontSize: 26, fontWeight: 800, color, fontVariantNumeric: 'tabular-nums' }}>{shown}%</span>
            <span style={{ fontSize: 11, color: 'var(--text-3)' }}>全年达成概率</span>
          </>
        ) : (
          <span style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-1)' }}>{fmt(yearH?.p50, ind.unit)}</span>
        )}
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-2)', marginTop: 4 }}>
        本季收官 {fmt(closeQ?.p50, ind.unit)} · 全年 {fmt(yearH?.p50, ind.unit)}
        {fy && fy.gap > 0 && <span style={{ color: 'var(--down)', fontWeight: 600 }}> · 缺口 {fmt(fy.gap, ind.unit)}</span>}
        {fy && fy.gap < 0 && <span style={{ color: 'var(--up)', fontWeight: 600 }}> · 富余 {fmt(-fy.gap, ind.unit)}</span>}
      </div>
    </div>
  );
}

/**
 * 经营预测速览卡：驾驶舱首页嵌入。中性因子调用预测接口，只展示 GMV/净利润的
 * 收官 P50 + 全年达成概率。接口失败时静默隐藏，不影响驾驶舱主流程。
 */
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
    <PanelCard
      title={<span><AimOutlined style={{ color: 'var(--up)', marginRight: 8 }} />经营预测速览</span>}
      subtitle="本季收官 + 全年目标达成概率（中性情景）"
      extra={<Button type="link" size="small" icon={<RiseOutlined />} onClick={() => navigate('/forecast')}>完整预测 →</Button>}
      style={{ marginBottom: 24 }}
    >
      {!inds ? <Skeleton active paragraph={{ rows: 1 }} /> : (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {inds.map((ind, i) => <GlanceItem key={ind.name} ind={ind} index={i} />)}
        </div>
      )}
    </PanelCard>
  );
}

export default ForecastGlance;
