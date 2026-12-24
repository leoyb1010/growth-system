/**
 * CPS 产品白名单解析（单一事实源）
 * ------------------------------------------------------------------
 * 存的是 JSON 数组字符串，如 "[20,21,23]"。只接受明确的正整数（数字或纯数字字符串）：
 * true / [7] / 1.9 这类值以前会被 Number() 隐式转成 1 / 7 / 1，等于把「限制」悄悄改成了别的范围。
 * @returns {{ ids: number[], invalid: boolean }}
 */
function parseCpsProductIds(raw) {
  if (raw === undefined || raw === null || raw === '') return { ids: [], invalid: false };
  let arr = raw;
  if (typeof raw === 'string') {
    try { arr = JSON.parse(raw); } catch (e) { return { ids: [], invalid: true }; }
  }
  if (!Array.isArray(arr)) return { ids: [], invalid: true };
  const ids = [];
  for (const v of arr) {
    const ok = typeof v === 'number' ? Number.isSafeInteger(v) && v > 0
      : typeof v === 'string' && /^\d{1,15}$/.test(v) && Number(v) > 0;
    if (!ok) return { ids: [], invalid: true };
    if (!ids.includes(Number(v))) ids.push(Number(v));
  }
  return { ids, invalid: false };
}

module.exports = { parseCpsProductIds };
