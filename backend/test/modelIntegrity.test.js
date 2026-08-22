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

test('控制器里的 include { model, as } 必须有对应的模型关联（缺了就是接口 400）', () => {
  // AsoKeyword.belongsTo(AsoProduct, as:'product') 从 v1.15.0 起一直缺失，
  // 关键词页签的列表接口在生产 400 了一年多没人发现——因为自动清查只走默认页签。
  //
  // 守卫必须解析出**宿主模型**再查它的 associations：别名 'product' 在
  // AsoCampaign 等模型上也存在，只查「任一模型有此别名」的弱版本抓不到这个 bug
  // （写弱版本时验证过：把关联删掉它照样绿）。
  const models = require('../src/models');
  const dirs = ['controllers', 'services'].map((d) => path.join(__dirname, '..', 'src', d));
  const bad = [];
  for (const dir of dirs) {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8');
      // 宿主 = 发起查询的模型；把整个调用表达式按括号配平截出来
      for (const call of src.matchAll(/\b([A-Z]\w+)\.(findAll|findOne|findAndCountAll|findByPk|findAndCount|count)\s*\(/g)) {
        const host = models[call[1]];
        if (!host || !host.associations) continue;
        let depth = 0, i = call.index + call[0].length - 1;
        for (; i < src.length; i++) {
          if (src[i] === '(') depth++;
          else if (src[i] === ')') { depth--; if (depth === 0) break; }
        }
        const body = src.slice(call.index, i + 1);
        for (const inc of body.matchAll(/\{\s*model:\s*(\w+)\s*,\s*as:\s*'(\w+)'/g)) {
          const [, targetName, as] = inc;
          if (!models[targetName]) continue;
          const assoc = host.associations[as];
          if (assoc && (assoc.target === models[targetName] || assoc.target?.name === targetName)) continue;
          // 嵌套 include 的别名挂在中间层模型上，不在宿主上——只要 include 链里
          // 任一出现过的模型有这条关联就放行，否则会满屏假阳性
          const chain = [...body.matchAll(/model:\s*(\w+)/g)].map((x) => models[x[1]]).filter(Boolean);
          const nested = chain.some((mm) => mm.associations?.[as]?.target?.name === targetName);
          if (!nested) bad.push(`${f}: ${call[1]}.${call[2]} 里 include { model: ${targetName}, as: '${as}' } 但 ${call[1]} 没有这条关联`);
        }
      }
    }
  }
  assert.deepStrictEqual([...new Set(bad)], [], bad.join('\n'));
});
