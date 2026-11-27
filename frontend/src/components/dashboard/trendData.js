import { finite, periodRange, signingGmv } from './homeData';

/**
 * 纯 YYYY-MM-DD 自然日加减（走 Date.UTC 整数分量，不依赖本地时区解析）。
 */
export function shiftYmd(ymd, deltaDays = 0) {
  const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(deltaDays)));
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

/**
 * 枚举 [startYmd, endYmd] 闭区间的连续自然日 YYYY-MM-DD 字符串。
 */
export function enumerateYmd(startYmd, endYmd) {
  if (!startYmd || !endYmd || startYmd > endYmd) return [];
  const out = [];
  let cur = startYmd;
  let guard = 0;
  while (cur && cur <= endYmd && guard < 400) {
    out.push(cur);
    cur = shiftYmd(cur, 1);
    guard += 1;
  }
  return out;
}

/**
 * 构建 CPS 趋势自然日序列：
 * - 缺失日保留在轴上，state='missing'、signingGmv=null（断线不补0）；
 * - 录入为 0 标记 state='zero'、signingGmv=0（画点，与未录入明确区分）；
 * - 7 日均线（按已录入日）：回看 7 个自然日窗口 [i-6..i]，分母仅算已录入日，窗口内 ≥3 天才给出数值，否则 null。
 */
export function buildTrendSeries(period, rows = [], cutoff = null) {
  const range = period ? periodRange(period) : null;
  const byDate = new Map();
  for (const r of rows || []) {
    if (r && r.date) byDate.set(String(r.date).slice(0, 10), r);
  }

  let dates = [];
  if (range) {
    const end = cutoff && cutoff < range.end ? cutoff : range.end;
    if (range.start <= end) dates = enumerateYmd(range.start, end);
  }
  if (!dates.length && byDate.size > 0) {
    const sorted = [...byDate.keys()].sort();
    dates = enumerateYmd(sorted[0], sorted[sorted.length - 1]);
  }

  const points = dates.map((date) => {
    const row = byDate.get(date) || null;
    if (!row) {
      return { date, state: 'missing', signingGmv: null, actualAmount: null, count: null, ma7: null };
    }
    const gmv = signingGmv(row);
    const actual = finite(row.amount);
    const count = finite(row.count);
    const value = gmv !== null ? gmv : null;
    const state = value === null ? 'missing' : value === 0 ? 'zero' : 'value';
    return { date, state, signingGmv: value, actualAmount: actual, count, ma7: null };
  });

  // 计算 7 日移动均线（按已录入日，≥3 天有效录入才绘制）
  for (let i = 0; i < points.length; i += 1) {
    const from = Math.max(0, i - 6);
    let sum = 0;
    let recorded = 0;
    for (let j = from; j <= i; j += 1) {
      const v = points[j].signingGmv;
      if (v !== null) {
        sum += v;
        recorded += 1;
      }
    }
    points[i].ma7 = recorded >= 3 ? sum / recorded : null;
  }

  return points;
}

/**
 * 断线分段：缺失/null 处断开；长度为 1 的孤立点收入 isolated（只画点不画退化线）。
 */
export function buildLineSegments(points, valueAccessor) {
  const segments = [];
  const isolated = [];
  let cur = [];

  const flush = () => {
    if (cur.length >= 2) segments.push(cur);
    else if (cur.length === 1) isolated.push(cur[0]);
    cur = [];
  };

  points.forEach((pt, index) => {
    const v = valueAccessor(pt);
    if (v === null || v === undefined || !Number.isFinite(v)) {
      flush();
      return;
    }
    cur.push({ index, value: v, point: pt });
  });
  flush();

  return { segments, isolated };
}

/**
 * 键盘自然日步进：严格按自然日序列步进，落在缺失日也不跳过，确保读屏与视觉如实提示「未录入」。
 */
export function stepTrendDate(points, currentDate, deltaDays = 0) {
  if (!points.length) return null;
  const idx = points.findIndex((p) => p.date === currentDate);
  if (idx < 0) {
    return deltaDays < 0 ? points[0].date : points[points.length - 1].date;
  }
  const next = Math.max(0, Math.min(points.length - 1, idx + Number(deltaDays)));
  return points[next].date;
}
