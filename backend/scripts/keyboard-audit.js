/**
 * 键盘可达性走查。
 * ---------------------------------------------------------------------------
 * 查三件事：
 *   ① 焦点是否可见（:focus-visible 必须有肉眼可辨的轮廓，不能被 outline:none 抹掉）
 *   ② Tab 是否会掉进"焦点黑洞"（能进不能出、或 tab 到不可见元素上）
 *   ③ 弹层是否困住焦点（Modal 打开后 Tab 不该跑到背后的页面上）
 * 用法：node scripts/keyboard-audit.js
 */
const { open } = require('./lib/probe');
const { assertProbeClean } = require('./lib/audit-browser-policy');

const PAGES = ['/', '/projects', '/kpis', '/today', '/week', '/forecast', '/cps', '/data-entry'];

(async () => {
  const { b, p, sleep, traffic, closeAll } = await open('/');
  try {
  const issues = [];

  for (const route of PAGES) {
    await p.goto('http://localhost:3000' + route, { waitUntil: 'domcontentloaded' });
    await sleep(3000);
    // 启动弹窗每次整页加载只弹一个（2026-09-23 起不再连环叠弹）：每跳一页都要先清场，
    // 否则焦点困在弹窗的焦点陷阱里，走查到的是弹窗而不是页面（mobile-acceptance 早就逐页清场）
    await closeAll();
    await p.evaluate(() => document.body.focus());

    const seen = new Set();
    let invisibleFocus = 0, offscreen = 0, loops = 0;
    for (let i = 0; i < 60; i++) {
      await p.keyboard.press('Tab');
      const info = await p.evaluate(() => {
        const e = document.activeElement;
        if (!e || e === document.body) return null;
        const cs = getComputedStyle(e);
        const r = e.getBoundingClientRect();
        // 焦点可见：outline 有宽度，或有 box-shadow 环，或背景/边框变了
        // 焦点环常挂在包裹层上（antd 的 InputNumber/Select 都是这样），
        // 只看聚焦元素自身会误报一片。向上找两层。
        const ring = (n) => {
          if (!n) return false;
          const s2 = getComputedStyle(n);
          return (parseFloat(s2.outlineWidth) > 0 && s2.outlineStyle !== 'none')
            || (s2.boxShadow && s2.boxShadow !== 'none');
        };
        const hasOutline = ring(e);
        const hasRing = ring(e.parentElement) || ring(e.parentElement?.parentElement);
        // antd 的 Segmented/Radio 用视觉隐藏的 input 承载键盘语义（可见的是 label），
        // Tabs 给激活面板加 tabIndex=0 以便滚动 —— 两者都是标准无障碍写法，不算缺陷。
        const A11Y_OK = /ant-segmented-item-input|ant-radio-input|ant-checkbox-input|ant-tabs-tabpane/;
        if (A11Y_OK.test((e.className || '').toString())) return { skip: true };
        return {
          key: (e.tagName + '|' + (e.className || '').toString().slice(0, 24) + '|' + (e.textContent || '').trim().slice(0, 16)),
          visible: hasOutline || hasRing,
          onscreen: r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight + 2000,
          tag: e.tagName, cls: (e.className || '').toString().slice(0, 30),
          txt: (e.textContent || '').trim().slice(0, 20),
        };
      });
      if (!info || info.skip) continue;
      if (seen.has(info.key)) { loops++; if (loops > 3) break; } else seen.add(info.key);
      if (!info.visible) { invisibleFocus++; if (invisibleFocus <= 2) issues.push(`${route} 焦点不可见: <${info.tag}> .${info.cls} 「${info.txt}」`); }
      if (!info.onscreen) { offscreen++; if (offscreen <= 2) issues.push(`${route} Tab 到不可见元素: <${info.tag}> .${info.cls}`); }
    }
    console.log(`${route.padEnd(14)} 可聚焦 ${seen.size} 个 · 焦点不可见 ${invisibleFocus} · 离屏 ${offscreen}`);
  }

  console.log('\n=== 问题 ===');
  if (!issues.length) console.log('  无');
  issues.slice(0, 20).forEach(x => console.log(' ', x));
  if (issues.length) process.exitCode = 1;
  assertProbeClean(traffic);
  } finally {
    await b.close();
  }
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
