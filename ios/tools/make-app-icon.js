/**
 * 生成 iOS App 图标（1024×1024）。
 * ------------------------------------------------------------------
 * 为什么要有这个脚本：图标必须与 web 的品牌标「脉冲上行」严格同源
 * （frontend/src/components/ui/BrandMark.jsx）。手工导出迟早会漂——
 * 之前留在仓库里的还是换品牌之前那张蓝色 PNG，蓝色根本不在色板里。
 * 这里直接用同一份 SVG 几何走 headless Chrome 渲染，改品牌标就重跑一次。
 *
 * 两处与 web 的刻意差异，都是为了图标这个尺寸：
 *   · 描边 1.8 而非 2.2 —— 2.2 是为 16–48px 调的（细线在那个尺寸会糊），
 *     放到 1024 再缩到 60–180px 显示时太肥，线条会粘成一坨。
 *   · stroke-miterlimit=2 —— 底部那个折返是锐角，默认 miterlimit 会甩出
 *     一根很长的尖刺，超出构图。
 * 不做圆角：iOS 自己套 squircle 遮罩，源图必须是满幅方图。
 *
 * 用法：node ios/tools/make-app-icon.js
 */
const path = require('path');
// puppeteer 装在 backend 下（前端不依赖它）。从这里显式解析，
// 免得非要 cd 到 backend 才能跑这个脚本。
const puppeteer = require(path.join(__dirname, '../../backend/node_modules/puppeteer'));
const { automationLaunchOptions } = require('../../backend/src/utils/puppeteerRuntime');

const OUT = path.join(__dirname, '../GrowthApp/Resources/Assets.xcassets/AppIcon.appiconset/icon-1024.png');
const ACCENT = '#2A2E35';   // --accent 墨（品牌标底色）
const FG = '#FFFFFF';       // --accent-fg
const UP = '#B32619';       // --up 达成红（收盘印）

// translate/scale 由墨迹包围盒实测得出：折线加描边后 x∈[3,22] y∈[4,20]，
// 几何中心不是网格中心，直接按 0..24 居中会明显偏左下。
const HTML = `<!doctype html><html><body style="margin:0">
<svg id="s" xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 24 24">
  <rect width="24" height="24" fill="${ACCENT}"/>
  <g transform="translate(0.32 0.78) scale(0.935)">
    <path d="M3 17h4l3-6 3 9 4-14" fill="none" stroke="${FG}"
          stroke-width="1.8" stroke-linecap="square" stroke-linejoin="miter" stroke-miterlimit="2"/>
    <rect x="18.5" y="4" width="3.5" height="3.5" fill="${UP}"/>
  </g>
</svg></body></html>`;

(async () => {
  let browser = null;
  try {
  browser = await puppeteer.launch(await automationLaunchOptions(puppeteer, { headless: 'new' }));
  const page = await browser.newPage();
  await page.setViewport({ width: 1024, height: 1024 });
  await page.setContent(HTML);
  await (await page.$('#s')).screenshot({ path: OUT });
  console.log('已生成', OUT);
  } finally {
    if (browser) await browser.close();
  }
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
