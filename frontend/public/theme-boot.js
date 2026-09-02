// 首帧主题引导：深色/自动(系统深色)用户在 bundle 加载前先落深色令牌，
// 否则第一帧永远是浅色底（「深色首帧闪浅色」）。
// 必须是同源外部文件：后端 CSP 是 script-src 'self'，内联脚本会被拦（v1.89.0 踩过）。
// 契约与 src/theme/ThemeProvider.jsx 一致：键 leobms_theme ∈ light/dark/auto。
//
// 为什么光设 html 底色不够（2026-09-02 r7 审计 M-16，实测复现）：
//   index.css 的 :root 里有一份静态浅色兜底（--bg:#F2F3F4），body 又是
//   background: var(--app-bg) → var(--bg)。CSS 一到，body 就被铺成浅色，
//   把 html 的深底整块盖住；真正的深色令牌要等 React 挂载后 ThemeProvider 才写进来。
//   所以这里必须**同时把决定首屏底色的几个 CSS 变量写到 documentElement 的 inline style**
//   —— inline 优先级高于样式表的 :root 规则，CSS 加载完也盖不掉它。
(function () {
  // ⚠️ 唯一合法的令牌硬编码副本：每个值必须与 src/theme/tokens.js 的 DARK 逐字相同。
  // 本文件先于 bundle 执行、且是经典脚本，import 不了 tokens.js，只能抄。
  // 漂移由 src/theme/themeBoot.test.js 在 vitest（部署门禁里跑）逐键比对锁死，抄错会红。
  //
  // ⚠️ 只允许写 tokens.js DARK **里真实存在的键**。不要图省事写 --app-bg / --card-bg /
  // --text-1 这类 index.css 里的派生别名：ThemeProvider.applyTokens 只覆盖 DARK/LIGHT 的键，
  // 别名一旦被 inline 写死，用户切回浅色时没人覆盖它，body 会永远停在深色。
  // 派生别名本来就是 var(--bg) 转发的，写对源令牌它们自动跟着变。
  var BOOT_DARK = {
    bg: '#0D0E10',        // 画布底：body / --app-bg 的最终来源，首帧防闪的关键
    panel: '#14161A',     // 卡片底：首屏骨架/顶栏一旦渲染立刻用到
    sunk: '#1E2126',
    line: '#282C33',
    ink: '#E9EAEC',       // 正文墨色：body color → --text-1 → --ink
    surface1: '#181B20'
  };

  try {
    var pref = localStorage.getItem('leobms_theme');
    var dark = pref === 'dark' || (pref === 'auto'
      && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (dark) {
      var el = document.documentElement;
      el.setAttribute('data-theme', 'dark');
      el.style.colorScheme = 'dark';
      el.style.backgroundColor = BOOT_DARK.bg;
      for (var k in BOOT_DARK) {
        if (Object.prototype.hasOwnProperty.call(BOOT_DARK, k)) {
          el.style.setProperty('--' + k, BOOT_DARK[k]);
        }
      }
    }
  } catch (e) { /* 隐私模式等：维持浅色首帧 */ }
})();
