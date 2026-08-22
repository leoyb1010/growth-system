/**
 * 研究台访问控制 · 静态契约回归
 * 这些不变量一旦被改回去，就会重新打开 2026-08-20 深审抓到的那批越权口子。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '../src');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

test('研究台五个入口都必须先拒绝渠道账号', () => {
  const s = read('controllers/cpsResearchController.js');
  for (const fn of ['list', 'create', 'update', 'remove', 'meta']) {
    const i = s.indexOf(`async function ${fn}(req, res) {`);
    assert.ok(i > 0, `找不到 ${fn}`);
    // 守卫必须是函数体第一句：放在 try 里面或后面，异常路径就绕过去了
    assert.ok(s.slice(i, i + 200).includes('if (denyChannel(req, res)) return;'),
      `${fn} 缺少 denyChannel 守卫`);
  }
  assert.ok(/dataScopeType === 'cps_channel' \|\| a\.cpsCountOnly === true/.test(s),
    'denyChannel 必须同时覆盖渠道账号与只读观察者');
});

test('不得回退到"未绑定渠道就放行"的失败敞开写法', () => {
  const s = read('controllers/cpsResearchController.js');
  assert.ok(!/dataScopeType === 'cps_channel' && a\.dataScopeValue\)\s*\{[\s\S]{0,120}\}\s*return \{\};/.test(s),
    '渠道账号未绑定 channel_id 时必须拒绝，不能返回空过滤器（等于看全部渠道）');
});

test('create/update 的返回值必须脱敏', () => {
  const s = read('controllers/cpsResearchController.js');
  assert.ok(/return success\(res, maskOne\(row, spec\.table, canSeeSensitive\(req\)\), '已保存'\)/.test(s),
    'create 返回未脱敏的行 = 空 body 的 POST 就能捞出成本列');
  assert.ok(/return success\(res, maskOne\(row, spec\.table, canSeeSensitive\(req\)\), '已更新'\)/.test(s),
    'update 返回未脱敏的行 = 循环 id 发空 PUT 就能把成本列全导出');
});

test('create 与 update 都要剥掉受保护字段', () => {
  const s = read('controllers/cpsResearchController.js');
  assert.ok(/const payload = stripProtected\(req\.body\);/.test(s), 'create 未剥保护字段');
  assert.ok(/await row\.update\(stripProtected\(req\.body\)\);/.test(s), 'update 未剥保护字段');
  assert.ok(/'created_at'/.test(s), 'created_at 必须在保护清单里，否则可倒填台账日期');
  assert.ok(/'recorder_id'|'uploader_id'/.test(s), '溯源字段必须由服务端写死');
});

test('资源分发不得穿透原型链', () => {
  const s = read('controllers/cpsResearchController.js');
  assert.ok(/Object\.prototype\.hasOwnProperty\.call\(REGISTRY, key\)/.test(s),
    '直接取 REGISTRY[resource] 会命中 constructor/__proto__ 并崩成 500');
});

test('数据库错误详情不得回给客户端', () => {
  const s = read('controllers/cpsResearchController.js');
  assert.ok(!/error\(res, '保存失败: ' \+ err\.message/.test(s), 'DB 错误里带列名与约束片段');
  assert.ok(!/error\(res, '更新失败: ' \+ err\.message/.test(s));
});

test('哨兵与红线接口同样拒绝渠道账号，且日期要校验合法性', () => {
  for (const f of ['controllers/cpsSentinelController.js', 'controllers/cpsRedlineController.js']) {
    const s = read(f);
    assert.ok(/dataScopeType === 'cps_channel' \|\| a\.cpsCountOnly === true/.test(s), `${f} 缺渠道拒绝`);
    assert.ok(/function validDate/.test(s), `${f} 缺日期合法性校验（2026-13-45 会崩成 500）`);
  }
});

test('红线不得再用全局订单数当单通道分母', () => {
  const s = read('services/cpsRedlineService.js');
  assert.ok(!/globalOrdersByDay/.test(s),
    '全局订单含所有通道，拿它当单通道分母会把客诉率算低几十倍 → 误判「安全」');
  assert.ok(/MIN_COVERAGE/.test(s), '覆盖率不足时必须判 unknown 而不是 safe');
});

test('客诉数等数值字段服务端必须拒绝负数(前端 min=0 挡不住直连 API)', () => {
  const s = read('controllers/cpsResearchController.js');
  assert.ok(/FIELD_RULES/.test(s) && /complaint_count: \{ int: true, min: 0 \}/.test(s),
    '负 complaint_count 会压低滚动客诉率、让红线判定失真(2026-08-22 对抗审计 H1)');
  assert.ok(/const vErr = validateFields\(req\.params\.resource, payload\)/.test(s), 'create 未接校验');
  assert.ok(/const upErr = validateFields\(req\.params\.resource, req\.body/.test(s), 'update 未接校验');
});
