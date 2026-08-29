// 首帧主题引导：深色/自动(系统深色)用户在 bundle 加载前先落深底色，
// 否则第一帧永远是浅色底（「深色首帧闪浅色」）。
// 必须是同源外部文件：后端 CSP 是 script-src 'self'，内联脚本会被拦（v1.89.0 踩过）。
// 契约与 src/theme/ThemeProvider.jsx 一致：键 leobms_theme ∈ light/dark/auto；
// 深底色是 tokens.js DARK.bg 的唯一合法副本，改那边要同步这里。
(function () {
  try {
    var pref = localStorage.getItem('leobms_theme');
    var dark = pref === 'dark' || (pref === 'auto'
      && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (dark) {
      var el = document.documentElement;
      el.setAttribute('data-theme', 'dark');
      el.style.colorScheme = 'dark';
      el.style.backgroundColor = '#0D0E10';
    }
  } catch (e) { /* 隐私模式等：维持浅色首帧 */ }
})();
