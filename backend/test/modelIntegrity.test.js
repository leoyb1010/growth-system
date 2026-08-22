/**
 * 模型引用完整性 —— 2026-08-22 事故回归护栏。
 * v1.74 退役 CpsFlowDaily 模型时,cpsRedlineService 仍在解构引用它:
 * require 得 undefined → 每次调用抛错 → 接口 500,哨兵红线段被 catch 静默吞掉,
 * 「触线倒计时」在生产实际停摆而无人察觉。
 * 这类错误必须死在测试里:逐个扫描 services/controllers 对 ../models 的解构,
 * 任何解构名不在 models 导出里就直接失败。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const models = require('../src/models');

function destructuredNames(src) {
  const out = [];
  const re = /const\s*\{([^}]+)\}\s*=\s*require\(['"][./]*models['"]?\)/g;
  let m;
  while ((m = re.exec(src))) {
    for (const raw of m[1].split(',')) {
      const name = raw.split(':')[0].trim();
      if (name && /^[A-Z]/.test(name)) out.push(name);   // 只查模型类(大写开头);sequelize/Op 等跳过
    }
  }
  return out;
}

test('services/controllers 解构的每个模型都必须真实存在', () => {
  const roots = ['src/services', 'src/controllers', 'src/ai'];
  const missing = [];
  for (const root of roots) {
    const dir = path.join(__dirname, '..', root);
    if (!fs.existsSync(dir)) continue;
    const walk = (d) => {
      for (const f of fs.readdirSync(d)) {
        const p = path.join(d, f);
        if (fs.statSync(p).isDirectory()) { walk(p); continue; }
        if (!f.endsWith('.js')) continue;
        const src = fs.readFileSync(p, 'utf8');
        for (const name of destructuredNames(src)) {
          if (!(name in models) || models[name] === undefined) {
            missing.push(`${path.relative(path.join(__dirname, '..'), p)} → ${name}`);
          }
        }
      }
    };
    walk(dir);
  }
  assert.deepStrictEqual(missing, [],
    '以下文件解构了不存在的模型(会在运行时才炸,而且往往被 catch 吞掉):\n' + missing.join('\n'));
});

test('服务里用到的 Cps* 模型必须真的从 models 导入（漏 import 只在运行时炸）', () => {
  // 踩过两次：cpsRedlineService 引了已退役的 CpsFlowDaily；
  // cpsSentinelService 用了 CpsIntelFeed 却没写进 require —— 两次都是接口 500，
  // 而调用方的 catch 把它吞成了「今日无异动」，比直接报错更难发现。
  const dir = path.join(__dirname, '..', 'src', 'services');
  const bad = [];
  for (const f of fs.readdirSync(dir).filter((x) => /^cps.*\.js$/.test(x))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const imported = new Set();
    for (const m of src.matchAll(/const\s*\{([^}]*)\}\s*=\s*require\(['"]\.\.\/models['"]\)/g)) {
      m[1].split(',').forEach((x) => imported.add(x.trim()));
    }
    const body = src.replace(/const\s*\{[^}]*\}\s*=\s*require\(['"]\.\.\/models['"]\);?/g, '');
    for (const used of new Set([...body.matchAll(/\b(Cps[A-Z]\w*)\s*\./g)].map((m) => m[1]))) {
      if (!imported.has(used)) bad.push(`${f}: 用到 ${used} 但未从 models 导入`);
    }
  }
  assert.deepStrictEqual(bad, [], bad.join('\n'));
});
