/**
 * 生成 Web 端全套品牌图标（favicon + PWA 图标 17 个尺寸）。
 * ------------------------------------------------------------------
 * 与 ios/tools/make-app-icon.js 同源：同一份「脉冲上行」几何渲染，
 * 改品牌标就重跑两个脚本。此前 public/icons 整套还是换品牌之前的蓝色圆角方块
 * （与 iOS 旧图标同一批漏网）——favicon 是浏览器标签页与手机主屏上的门面。
 *
 * 尺寸差异（都是为了小尺寸可读，不是随意）：
 *   ≤48px：折线加粗到 2.6（24 网格），1.8 在 16px 下只有 1 像素、糊成灰线
 *   maskable：安全区规范要求主体缩进 60%，四周留满底色，防各家启动器裁切
 * 用法：node frontend/tools/make-pwa-icons.js
 */
const path = require('path');
const puppeteer = require(path.join(__dirname, '../../backend/node_modules/puppeteer'));
const { automationLaunchOptions } = require('../../backend/src/utils/puppeteerRuntime');

const OUT = path.join(__dirname, '../public/icons');
const ACCENT = '#2A2E35', FG = '#FFFFFF', UP = '#B32619';

function svg(px, { maskable = false } = {}) {
  const stroke = px <= 48 ? 2.6 : 1.8;
  const scale = maskable ? 0.60 : 0.935;
  // maskable 居中推导：墨迹包围盒 x∈[3,22] y∈[4,20]（含描边），0.60 缩放后
  // 宽 11.4 高 9.6 → 左距 (24-11.4)/2-1.8=4.5、上距 (24-9.6)/2-2.4=4.8
  const shift = maskable ? { x: 4.5, y: 4.8 } : { x: 0.32, y: 0.78 };
  return `<!doctype html><html><body style="margin:0">
<svg id="s" xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 24 24">
  <rect width="24" height="24" fill="${ACCENT}"/>
  <g transform="translate(${shift.x} ${shift.y}) scale(${scale})">
    <path d="M3 17h4l3-6 3 9 4-14" fill="none" stroke="${FG}"
          stroke-width="${stroke}" stroke-linecap="square" stroke-linejoin="miter" stroke-miterlimit="2"/>
    <rect x="18.5" y="4" width="3.5" height="3.5" fill="${UP}"/>
  </g>
</svg></body></html>`;
}

(async () => {
  let browser = null;
  try {
  browser = await puppeteer.launch(await automationLaunchOptions(puppeteer, { headless: 'new' }));
  const page = await browser.newPage();
  const JOBS = [
    ...[16, 32, 48, 64, 96, 128, 192, 256, 384, 512].map((n) => [`icon-${n}.png`, n, {}]),
    ['icon-180.png', 180, {}], ['apple-touch-icon.png', 180, {}],
    ['favicon-16.png', 16, {}], ['favicon-32.png', 32, {}], ['favicon-48.png', 48, {}],
    ['icon-maskable-192.png', 192, { maskable: true }],
    ['icon-maskable-512.png', 512, { maskable: true }],
  ];
  for (const [name, px, opts] of JOBS) {
    await page.setViewport({ width: px, height: px });
    await page.setContent(svg(px, opts));
    await (await page.$('#s')).screenshot({ path: path.join(OUT, name) });
  }
  console.log(`已生成 ${JOBS.length} 个图标 → public/icons/`);
  } finally {
    if (browser) await browser.close();
  }
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
