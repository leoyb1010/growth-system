import React, { useEffect, useMemo, useState } from 'react';
import { fmtYuan } from '../../utils/format';
import { api } from '../../hooks/useAuth';

/**
 * 日实收热力图（设计方案 §4.1-5，用户明确要求：白底随金额加深红、跟着时间走）
 * ------------------------------------------------------------------
 * 数据：GET /api/cps/daily-heat（CPS 日明细按日汇总，真实日数据；部门 GMV 是季度指标，
 * 没有可靠的日值，不拿它硬凑）。周期可切「本月 / 近 9 周」。
 * 一格 = 一天，按周排成列（周一在上）；颜色 5 档，从 --panel 到 --up。
 * 悬停显示日期与金额；底部图例低→高。
 *
 * variant="cockpit"（驾驶舱环廊式升级 · 2026-09-05）：设计稿「日实收热力」——
 *  · 默认近 5 周（35 格），行 = 周、列 = 周一…周日；格 20px 高、圆角 4，up 色以 opacity 表值
 *    （.12 + .88 × 金额/最大值），逐格 fadeIn 点亮（18ms 交错）；无数据的格是 --sunk，未到的日子淡显；
 *  · 悬停仍给日期与金额；脚注保留合计与最高；周期切换保留（本月 / 近 5 周）。
 * 403 = 本视角没有 CPS 数据权限，不是故障：整块不渲染，由父级把时间轴铺满整行。
 */
const WD = ['一', '二', '三', '四', '五', '六', '日'];
// 金额（元）走 utils/format 的 fmtYuan：≥1 万「X.X 万元」、否则「N 元」，缺失「—」（2026-10-17 统一）

function level(v, max) {
  if (!v || !max) return 0;
  const r = v / max;
  return r >= 0.8 ? 5 : r >= 0.6 ? 4 : r >= 0.4 ? 3 : r >= 0.2 ? 2 : 1;
}

export default function DailyHeatmap({ title = 'CPS 日实收热力', variant = 'default', onAvailability }) {
  const cockpit = variant === 'cockpit';
  const [period, setPeriod] = useState(cockpit ? '5w' : '9w');   // '5w' | '9w' | 'month'
  const [view, setView] = useState('wow');   // 驾驶舱：'wow' 环比 | 'amount' 金额
  const [data, setData] = useState(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    let alive = true;
    setErr(false);
    const now = new Date();
    const q = period === 'month'
      ? `month=${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
      : period === '5w' ? 'days=35' : 'days=63';
    api.get(`/cps/daily-heat?${q}`)
      .then((r) => { if (alive && r.code === 0) setData(r.data); else if (alive) { setData(null); setErr(true); } })
      // 403 = 本视角没有 CPS 数据权限，不是故障：整块不渲染，别显示成「暂不可用」（复审 R3）
      // 失败时同时清掉旧周期的网格，否则「暂不可用」会和上一周期的格子并排显示
      .catch((e) => { if (alive) { setData(null); setErr((e && (e.__status === 403 || Number(e.code) === 403)) ? 'forbidden' : true); } });
    return () => { alive = false; };
  }, [period]);

  // 让父级知道这块到底有没有渲染（无权限时时间轴要铺满整行）
  useEffect(() => { if (onAvailability) onAvailability(err !== 'forbidden'); }, [err, onAvailability]);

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

  if (cockpit) {
    const weeks = grid ? grid.cols : [];
    // 环比：与前一天比（跨周也连续），涨红跌绿，深浅按涨跌幅分五档；金额：按分位分五档（同一档内金额相近的
    // 日子颜色相同，差异才看得出来——9/5 版用 0.12+0.88×金额/最大值 铺 opacity，大多数日子都接近最大值，整片一样红）
    const flat = weeks.flat();
    const seq = flat.filter((c) => c.inRange && !c.future);
    const amounts = seq.map((c) => c.amount).filter((v) => v != null && v > 0).sort((a, b) => a - b);
    const quant = (v) => { if (v == null || v <= 0 || !amounts.length) return 0; const r = amounts.findIndex((x) => x >= v) / Math.max(1, amounts.length - 1); return r >= 0.8 ? 5 : r >= 0.6 ? 4 : r >= 0.4 ? 3 : r >= 0.2 ? 2 : 1; };
    const magLevel = (pct) => { const a = Math.abs(pct); return a < 3 ? 1 : a < 10 ? 2 : a < 25 ? 3 : a < 50 ? 4 : 5; };
    const prevOf = new Map();
    for (let i = 1; i < seq.length; i += 1) prevOf.set(seq[i].key, seq[i - 1]);
    let idx = 0;
    const cellOf = (c) => {
      const out = !c.inRange || c.future;
      if (out) return { cls: 'ck-hm-cell ck-hm-cell-out', title: c.future ? `${c.key} · 未到` : '' };
      const has = c.amount != null && c.amount > 0;
      const base = `${c.key} · ${c.amount == null ? '无数据' : `${fmtYuan(c.amount)} · ${c.count} 笔`}`;
      if (!has) return { cls: 'ck-hm-cell ck-hm-cell-none', title: base };
      if (view === 'amount') return { cls: `ck-hm-cell ck-hm-amt-${quant(c.amount)}${grid.best && grid.best.date === c.key ? ' ck-hm-cell-best' : ''}`, title: base };
      const prev = prevOf.get(c.key);
      if (!prev || !(prev.amount > 0)) return { cls: 'ck-hm-cell ck-hm-cell-flat', title: `${base} · 无前一日可比` };
      const pct = ((c.amount - prev.amount) / prev.amount) * 100;
      if (Math.abs(pct) < 0.5) return { cls: 'ck-hm-cell ck-hm-cell-flat', title: `${base} · 与前一日持平` };
      return { cls: `ck-hm-cell ck-hm-${pct > 0 ? 'up' : 'down'}-${magLevel(pct)}`, title: `${base} · 较前一日 ${pct > 0 ? '+' : ''}${pct.toFixed(1)}%` };
    };
    return (
      <div className="ck-panel ck-hm">
        <div className="ck-panel-head">
          <span className="ck-panel-title">日实收热力</span>
          <span className="ck-panel-hint" title={view === 'amount' ? 'CPS 每日实收 · 按分位分五档 · 单位万元' : 'CPS 每日实收 · 较前一日：红涨绿跌，越深变化越大'}>{view === 'amount' ? '按分位五档 · 万元' : '较前一日 · 红涨绿跌'}</span>
          <span className="ck-hm-switch">
            <span className="hm-switch">
              <button type="button" className={view === 'wow' ? 'on' : ''} aria-pressed={view === 'wow'} onClick={() => setView('wow')}>环比</button>
              <button type="button" className={view === 'amount' ? 'on' : ''} aria-pressed={view === 'amount'} onClick={() => setView('amount')}>金额</button>
            </span>
            <span className="hm-switch">
              <button type="button" className={period === 'month' ? 'on' : ''} aria-pressed={period === 'month'} onClick={() => setPeriod('month')}>本月</button>
              <button type="button" className={period === '5w' ? 'on' : ''} aria-pressed={period === '5w'} onClick={() => setPeriod('5w')}>近 5 周</button>
            </span>
          </span>
        </div>
        {err === true && <div className="ck-hm-none">日实收数据暂不可用</div>}
        {!err && !grid && <div className="ck-hm-none">加载中…</div>}
        {grid && (
          <>
            <div className="ck-hm-grid" role="img" aria-label={`近 ${weeks.length} 周日实收热力，合计 ${fmtYuan(grid.total)}`}>
              {weeks.map((col) => col.map((c) => {
                const i = idx; idx += 1;
                const { cls, title } = cellOf(c);
                return <span key={c.key} className={cls} style={{ animationDelay: `${(0.4 + i * 0.018).toFixed(2)}s` }} title={title} />;
              }))}
            </div>
            <div className="ck-hm-foot">
              <span className="ck-hm-legend">
                {view === 'amount'
                  ? <>低<i className="ck-hm-amt-1" /><i className="ck-hm-amt-2" /><i className="ck-hm-amt-3" /><i className="ck-hm-amt-4" /><i className="ck-hm-amt-5" />高<em>·</em>周一 → 周日</>
                  : <>跌<i className="ck-hm-down-5" /><i className="ck-hm-down-3" /><i className="ck-hm-down-1" /><i className="ck-hm-cell-flat" style={{ background: 'var(--mute)' }} /><i className="ck-hm-up-1" /><i className="ck-hm-up-3" /><i className="ck-hm-up-5" />涨<em>·</em>周一 → 周日</>}
              </span>
              <span>
                {grid.n} 天合计 <b>{fmtYuan(grid.total)}</b>
                {grid.best && <> · 最高 {grid.best.date.slice(5)} <b>{fmtYuan(grid.best.amount)}</b></>}
              </span>
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="hm">
      <div className="hm-head">
        <span className="hm-title">{title}<em>一格 = 一天 · 单位：万元</em></span>
        <span className="hm-switch">
          <button type="button" className={period === 'month' ? 'on' : ''} aria-pressed={period === 'month'} onClick={() => setPeriod('month')}>本月</button>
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
                        ? `${c.key} · ${c.amount == null ? '无数据' : `${fmtYuan(c.amount)} · ${c.count} 笔`}`
                        : c.future ? `${c.key} · 未到` : ''} />
                  ))}
                </div>
              ))}
            </div>
          </div>
          <div className="hm-foot">
            <span className="hm-legend">低<i className="hm-cell hm-l1" /><i className="hm-cell hm-l2" /><i className="hm-cell hm-l3" /><i className="hm-cell hm-l4" /><i className="hm-cell hm-l5" />高</span>
            <span className="hm-sum">
              {grid.n} 天合计 <b>{fmtYuan(grid.total)}</b>
              {grid.best && <> · 最高 {grid.best.date.slice(5)} <b>{fmtYuan(grid.best.amount)}</b></>}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
