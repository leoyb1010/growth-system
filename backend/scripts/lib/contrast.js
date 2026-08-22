/**
 * 对比度审计的公共实现。
 * ---------------------------------------------------------------------------
 * 第一版踩过一个坑：直接把 `rgba(179,38,25,.16)` 当成实心 #B32619，
 * 于是「红字配 16% 红底」被算成 1.00:1（文字与背景同色、完全看不见），
 * 而实际上那是白底上的浅粉，读起来毫无问题。
 * 半透明背景**必须**逐层向上合成到第一个不透明色为止，否则报出来的全是假阳性，
 * 真正该改的反而被淹掉。
 *
 * 第二个坑：`background-image: linear-gradient(rgba(255,255,255,.86), 同色)` 这种
 * 纯色 tint 层不体现在 backgroundColor 上。本项目正是用它把实心语义标签压成浅底
 * （见 shell.css 的 .ant-tag-has-color）。不合成 tint 的话，「进行中」会被算成
 * 近黑字配 #3A4048 深底 = 1.56:1，而它实际是 12.88:1。
 */

/** 'rgba(r, g, b, a)' → [r,g,b,a]，a 缺省为 1 */
function parseColor(s) {
  const m = String(s || '').match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?/);
  if (!m) return null;
  return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
}

/** src 以自身 alpha 叠在 dst 上 */
function over(src, dst) {
  const a = src[3];
  if (a >= 1) return [src[0], src[1], src[2], 1];
  return [
    src[0] * a + dst[0] * (1 - a),
    src[1] * a + dst[1] * (1 - a),
    src[2] * a + dst[2] * (1 - a),
    1,
  ];
}

function luminance([r, g, b]) {
  const f = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(fg, bg) {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

/** WCAG AA：大字(>=24px，或 >=18.66px 且 >=700 字重) 3:1，其余 4.5:1 */
function required(fontSizePx, fontWeight) {
  const large = fontSizePx >= 24 || (fontSizePx >= 18.66 && (fontWeight || 400) >= 700);
  return large ? 3 : 4.5;
}

/** 注入到页面里执行：收集所有承载文字的元素及其**合成后**的前后景 */
const COLLECT_FN = `(() => {
  const parse = ${parseColor.toString()};
  const over = ${over.toString()};
  const out = [];
  for (const e of document.querySelectorAll('body *')) {
    if (e.offsetParent === null && getComputedStyle(e).position !== 'fixed') continue;
    if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
    const cs = getComputedStyle(e);
    if (cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.5) continue;
    const fgRaw = parse(cs.color); if (!fgRaw) continue;
    // 逐层向上合成半透明背景，直到遇到不透明色
    const stack = [];
    let node = e, solid = null;
    while (node && node !== document.documentElement) {
      const st = getComputedStyle(node);
      const c = parse(st.backgroundColor);
      // 纯色 tint 层：linear-gradient(同一个颜色, 同一个颜色) 等价于一层覆盖色
      const gi = st.backgroundImage || '';
      const tint = /linear-gradient/.test(gi) ? parse(gi) : null;
      const layers = [];
      if (tint) layers.push(tint);
      if (c && c[3] > 0) layers.push(c);
      if (!layers.length) { node = node.parentElement; continue; }
      // 由上到下压：tint 在 backgroundColor 之上
      let acc = null, opaque = false;
      for (let i = layers.length - 1; i >= 0; i--) {
        acc = acc ? over(layers[i], acc) : layers[i];
        if (acc[3] >= 1) opaque = true;
      }
      if (opaque) { solid = acc; break; }
      stack.push(acc);
      node = node.parentElement;
    }
    if (!solid) solid = parse(getComputedStyle(document.documentElement).backgroundColor) || [255,255,255,1];
    let bg = solid;
    for (let i = stack.length - 1; i >= 0; i--) bg = over(stack[i], bg);
    const fg = fgRaw[3] < 1 ? over(fgRaw, bg) : fgRaw;
    out.push({
      fg: [fg[0], fg[1], fg[2]], bg: [bg[0], bg[1], bg[2]],
      fs: parseFloat(cs.fontSize), fw: parseInt(cs.fontWeight) || 400,
      txt: e.textContent.trim().slice(0, 26),
      cls: (e.className || '').toString().slice(0, 30) || e.tagName.toLowerCase(),
    });
  }
  return out;
})()`;

module.exports = { parseColor, over, luminance, contrast, required, COLLECT_FN };
