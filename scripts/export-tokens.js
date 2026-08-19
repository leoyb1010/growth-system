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
const src = fs.readFileSync(path.join(ROOT, 'frontend/src/theme/tokens.js'), 'utf8');

function grab(name) {
  const i = src.indexOf(`export const ${name} = {`);
  if (i < 0) throw new Error(`找不到 ${name}`);
  const j = src.indexOf('};', i);
  const body = src.slice(i, j);
  const out = {};
  for (const m of body.matchAll(/^\s*'?([a-zA-Z0-9_-]+)'?:\s*'([^']+)'/gm)) out[m[1]] = m[2];
  return out;
}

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
  radius: { control: 4, card: 6, float: 8, data: 0 },
  type: { scale: [30, 22, 17, 14.5, 13, 11.5], mobileFloor: 12.5, mono: 'IBM Plex Mono', text: 'PingFang SC' },
  spacing: [4, 8, 12, 16, 24, 32, 48],
  motion: { fast: 120, base: 200, slow: 320, ease: 'cubic-bezier(.22,.61,.36,1)' },
  color: { light: grab('LIGHT'), dark: grab('DARK') },
};

const out = path.join(ROOT, 'docs/client/design-tokens.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
console.log(`已写入 ${path.relative(ROOT, out)}（light ${Object.keys(doc.color.light).length} / dark ${Object.keys(doc.color.dark).length} 个颜色令牌）`);
