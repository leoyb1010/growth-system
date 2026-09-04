/**
 * CPS 产品单价的取值规则（2026-09-04 热修）
 * ------------------------------------------------------------------
 * 背景：导入时自动建的产品单价默认写 0，字典里一直没人补；v1.91.0 把渠道侧导入改成
 * 「一律以字典单价为准」后，9/2 起渠道上报的行单价全是 0（金额列因 Excel 自带而幸免）。
 *
 * 这门生意的产品命名约定是「名称 + 单价」：echo49.8 / 银发口语49.96 /
 * 新号-Echo学习会员-实用英语篇49.87。所以字典没价时，名称本身就是最可靠的兜底。
 */

/** 名称末尾的价格；「0元…」是免费/体验品，末尾数字不当单价 */
function priceFromName(name) {
  const s = String(name || '').trim();
  if (!s) return null;
  if (/^0\s*元/.test(s)) return null;
  const m = s.match(/(\d{1,5}(?:\.\d{1,2})?)\s*(?:元|￥|¥)?\s*$/);
  if (!m) return null;
  const v = Number(m[1]);
  if (!Number.isFinite(v) || v <= 0 || v > 100000) return null;
  return Number(v.toFixed(2));
}

/**
 * 单价取值：
 *   · 有定价权（cps.admin）：文件/表单给的价 > 字典价 > 名称推断；
 *   · 无定价权（渠道侧）：字典价 > 文件/表单给的价（仅当字典为 0 时兜底）> 名称推断。
 * 返回 { price, source }，source ∈ given / dict / given_fallback / name / none，
 * 调用方据此决定要不要提醒管理员去字典补价。
 */
function resolveUnitPrice({ dictPrice, givenPrice, name, canOverride }) {
  const dict = Number(dictPrice || 0);
  const given = Number(givenPrice || 0);
  if (canOverride && given > 0) return { price: given, source: 'given' };
  if (dict > 0) return { price: dict, source: 'dict' };
  if (given > 0) return { price: given, source: 'given_fallback' };
  const byName = priceFromName(name);
  if (byName) return { price: byName, source: 'name' };
  return { price: 0, source: 'none' };
}

module.exports = { priceFromName, resolveUnitPrice };
