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
