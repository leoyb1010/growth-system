import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../../hooks/useAuth';

/**
 * 日实收热力图（设计方案 §4.1-5，用户明确要求：白底随金额加深红、跟着时间走）
 * ------------------------------------------------------------------
 * 数据：GET /api/cps/daily-heat（CPS 日明细按日汇总，真实日数据；部门 GMV 是季度指标，
 * 没有可靠的日值，不拿它硬凑）。周期可切「本月 / 近 9 周」。
 * 一格 = 一天，按周排成列（周一在上）；颜色 5 档，从 --panel 到 --up。
 * 悬停显示日期与金额；底部图例低→高。
 */
const WD = ['一', '二', '三', '四', '五', '六', '日'];
const wanFmt = (v) => `${(v / 10000).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} 万元`;

function level(v, max) {
  if (!v || !max) return 0;
  const r = v / max;
  return r >= 0.8 ? 5 : r >= 0.6 ? 4 : r >= 0.4 ? 3 : r >= 0.2 ? 2 : 1;
}

export default function DailyHeatmap({ title = 'CPS 日实收热力' }) {
  const [period, setPeriod] = useState('9w');   // '9w' | 'month'
  const [data, setData] = useState(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    let alive = true;
    setErr(false);
    const now = new Date();
    const q = period === 'month'
      ? `month=${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
      : 'days=63';
    api.get(`/cps/daily-heat?${q}`)
      .then((r) => { if (alive && r.code === 0) setData(r.data); else if (alive) setErr(true); })
      // 403 = 本视角没有 CPS 数据权限，不是故障：整块不渲染，别显示成「暂不可用」（复审 R3）
      .catch((e) => { if (alive) setErr((e && (e.__status === 403 || Number(e.code) === 403)) ? 'forbidden' : true); });
    return () => { alive = false; };
  }, [period]);

  const grid = useMemo(() => {
    if (!data) return null;
    const byDate = new Map((data.days || []).map((d) => [d.date, d]));
    const start = new Date(`${data.start}T00:00:00`);
    const end = new Date(`${data.end}T00:00:00`);
    // 对齐到周一开头
    const s = new Date(start); const off = (s.getDay() + 6) % 7; s.setDate(s.getDate() - off);
    const cols = [];
    const today = new Date(); today.setHours(0, 0, 0, 0);
    let max = 0;
    for (const d of byDate.values()) max = Math.max(max, d.amount || 0);
    for (let c = new Date(s); c <= end; c.setDate(c.getDate() + 7)) {
      const col = [];
      for (let i = 0; i < 7; i += 1) {
        const d = new Date(c); d.setDate(c.getDate() + i);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const inRange = d >= start && d <= end;
        const future = d > today;
        const rec = byDate.get(key);
        col.push({ key, inRange, future, amount: rec?.amount ?? null, count: rec?.count ?? null, lv: rec ? level(rec.amount, max) : 0, md: `${d.getMonth() + 1}/${d.getDate()}` });
      }
      cols.push(col);
    }
    const total = (data.days || []).reduce((x, d) => x + (d.amount || 0), 0);
    const best = (data.days || []).reduce((b, d) => (!b || d.amount > b.amount ? d : b), null);
    return { cols, max, total, best, n: (data.days || []).length };
  }, [data]);

  // 无 CPS 权限的视角：整块不渲染（403 不是故障）
  if (err === 'forbidden') return null;
  return (
    <div className="hm">
      <div className="hm-head">
        <span className="hm-title">{title}<em>一格 = 一天 · 单位：万元</em></span>
        <span className="hm-switch">
          <button type="button" className={period === 'month' ? 'on' : ''} onClick={() => setPeriod('month')}>本月</button>
          <button type="button" className={period === '9w' ? 'on' : ''} onClick={() => setPeriod('9w')}>近 9 周</button>
        </span>
      </div>
      {err === true && <div className="hm-none">日实收数据暂不可用</div>}
      {!err && !grid && <div className="hm-none">加载中…</div>}
      {grid && (
        <>
          <div className="hm-body">
            <div className="hm-wd">{WD.map((w) => <span key={w}>{w}</span>)}</div>
            <div className="hm-cols">
              {grid.cols.map((col, ci) => (
                <div className="hm-col" key={ci}>
                  {col.map((c) => (
                    <i key={c.key}
                      className={`hm-cell hm-l${c.lv}${!c.inRange || c.future ? ' hm-out' : ''}`}
                      title={c.inRange && !c.future
                        ? `${c.key} · ${c.amount == null ? '无数据' : `${wanFmt(c.amount)} · ${c.count} 笔`}`
                        : c.future ? `${c.key} · 未到` : ''} />
                  ))}
                </div>
              ))}
            </div>
          </div>
          <div className="hm-foot">
            <span className="hm-legend">低<i className="hm-cell hm-l1" /><i className="hm-cell hm-l2" /><i className="hm-cell hm-l3" /><i className="hm-cell hm-l4" /><i className="hm-cell hm-l5" />高</span>
            <span className="hm-sum">
              {grid.n} 天合计 <b>{wanFmt(grid.total)}</b>
              {grid.best && <> · 最高 {grid.best.date.slice(5)} <b>{wanFmt(grid.best.amount)}</b></>}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
