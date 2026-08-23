#!/usr/bin/env node
/**
 * 把 Web 的设计令牌导出成客户端可直接吃的 JSON。
 * ------------------------------------------------------------------
 * iOS / Android 客户端不该手抄一份颜色——那必然漂移。这里从
 * frontend/src/theme/tokens.js（唯一真源）扫出 LIGHT/DARK 两套，
 * 连同圆角、字号、间距、动效一起写进 docs/client/design-tokens.json。
 * 改完令牌跑一次 `node scripts/export-tokens.js` 即可。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const tokenSource = fs.readFileSync(path.join(ROOT, 'frontend/src/theme/tokens.js'), 'utf8');
const cssSource = fs.readFileSync(path.join(ROOT, 'frontend/src/index.css'), 'utf8');

function cssToken(name) {
  const match = cssSource.match(new RegExp(`--${name}:\\s*([^;]+);`));
  if (!match) throw new Error(`找不到 CSS 令牌 --${name}`);
  return match[1].trim();
}

function px(name) {
  const value = cssToken(name);
  if (!/^-?\d+(?:\.\d+)?px$/.test(value)) throw new Error(`--${name} 不是 px 值: ${value}`);
  return Number(value.slice(0, -2));
}

function ms(name) {
  const value = cssToken(name);
  if (!/^\d+(?:\.\d+)?ms$/.test(value)) throw new Error(`--${name} 不是 ms 值: ${value}`);
  return Number(value.slice(0, -2));
}

async function main() {
  // 用 JS 引擎读取真实导出对象，避免正则遇到“一行多个 token”时静默漏键。
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(tokenSource).toString('base64')}`;
  const { LIGHT, DARK } = await import(moduleUrl);
  const doc = {
  _meta: {
    source: 'frontend/src/theme/tokens.js',
    generated: '由 node scripts/export-tokens.js 生成，勿手改',
    semantics: {
      up: '达成 / 增长（红）——只用于数据：增量、进度条、浅底标签、信号点',
      down: '落后 / 风险（绿）',
      accent: '交互色（墨）——按钮 / 选中 / 聚焦 / 胶囊。禁止用 up 做交互态',
      surface1: 'L1 表面（只用色阶，无阴影）',
      panel: 'L2 抬升（配 shadow-raise，每屏 ≤ 3 处）',
      'glass-bg': 'L3 浮层（配 blur 14，每屏 ≤ 1 处）',
    },
  },
    radius: { control: px('r-ctl'), card: px('r-card'), float: px('r-float'), data: px('r-data') },
    type: { scale: [1, 2, 3, 4, 5, 6].map((i) => px(`fs-${i}`)), mobileFloor: 12.5, mono: 'IBM Plex Mono', text: 'PingFang SC' },
    spacing: [1, 2, 3, 4, 5, 6, 7].map((i) => px(`sp-${i}`)),
    motion: { fast: ms('t-fast'), base: ms('t-base'), slow: ms('t-slow'), settle: ms('t-settle'), ease: cssToken('ease') },
    color: { light: LIGHT, dark: DARK },
  };

  const out = path.join(ROOT, 'docs/client/design-tokens.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const rendered = `${JSON.stringify(doc, null, 2)}\n`;
  if (process.argv.includes('--check')) {
    const existing = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
    if (existing !== rendered) throw new Error('design-tokens.json 已过期，请运行 node scripts/export-tokens.js');
    console.log(`令牌生成物已同步（light ${Object.keys(LIGHT).length} / dark ${Object.keys(DARK).length}）`);
    return;
  }
  fs.writeFileSync(out, rendered);
  console.log(`已写入 ${path.relative(ROOT, out)}（light ${Object.keys(LIGHT).length} / dark ${Object.keys(DARK).length} 个颜色令牌）`);
}

main().catch((error) => { console.error(error.message); process.exit(1); });
