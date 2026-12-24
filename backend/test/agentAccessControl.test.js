/**
 * Agent 输入链的访问控制测试（2026-09-02 第七轮审计 S-1 / M-11 / L-1 / L-2）
 * ------------------------------------------------------------------
 * 锁死四条不变量：
 *  1. S-1：Agent 写操作按 operation_type 查真实权限点，而不是只查 agent.use；
 *          无权限时不产生任何副作用（不改草稿状态、不落 effect/审计）。
 *  2. M-11：项目可见范围失败关闭 —— 非全局角色且无部门 → 空集，而不是「不过滤」。
 *  3. M-11(下半)：没有 project.read 的账号连候选项目都不该回显（不查库直接返回）。
 *  4. L-1/L-2：绑定行无 token hash 一律拒绝；「今天/明天」按业务时区而不是 UTC。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const executor = require('../src/services/agentExecutorService');
const resolver = require('../src/services/agentResolverService');
const identity = require('../src/services/agentIdentityService');
const { parseIntent } = require('../src/services/agentIntentService');
const { todayString, addDays } = require('../src/utils/businessDate');

// ==================== S-1 ====================

test('S-1 Agent 写操作按 operation_type 校验权限点，agent.use 不再是通行证', () => {
  // 这三类角色在 middleware/auth 的矩阵里都持有 agent.use，但都没有写权限
  for (const role of ['supervisor', 'cps_admin', 'cps_ops', 'aso_viewer', 'cps_channel_user']) {
    for (const op of ['action_item.create', 'risk_register.create', 'project.quick_update']) {
      assert.throws(
        () => executor.assertOperationPermission(op, { role }),
        /权限/,
        `${role} 不该能执行 ${op}`
      );
    }
  }

  // 有权限的角色照常放行
  assert.doesNotThrow(() => executor.assertOperationPermission('action_item.create', { role: 'dept_manager' }));
  assert.doesNotThrow(() => executor.assertOperationPermission('risk_register.create', { role: 'admin' }));
  assert.doesNotThrow(() => executor.assertOperationPermission('project.quick_update', { role: 'dept_staff' }));

  // 部门成员：能建行动项、能快更项目，但不能写风险台账（与矩阵一致，不是一刀切）
  assert.doesNotThrow(() => executor.assertOperationPermission('action_item.create', { role: 'dept_staff' }));
  assert.throws(() => executor.assertOperationPermission('risk_register.create', { role: 'dept_staff' }), /权限/);
});

test('S-1 权限错误带 permissionDenied 标记，供控制器回 403 而不是 400/500', () => {
  try {
    executor.assertOperationPermission('action_item.create', { role: 'supervisor' });
    assert.fail('应当抛出权限错误');
  } catch (err) {
    assert.equal(err.permissionDenied, true);
    assert.match(err.message, /action_item\.create/);
  }
});

test('S-1 executeDraft 在权限闸门失败时不产生任何副作用', async () => {
  let updated = false;
  const draft = {
    id: 1,
    operation_type: 'action_item.create',
    status: 'pending',
    // 故意设成已过期：即便如此也不该走到「标记 expired」那一步，权限判定必须更早
    expires_at: new Date(Date.now() - 60 * 1000),
    payload: { title: '越权创建的行动项' },
    update: async () => { updated = true; },
  };

  await assert.rejects(
    () => executor.executeDraft(draft, { id: 9, role: 'supervisor', roleLevel: 2 }),
    /权限/
  );
  assert.equal(updated, false, '无权限时连草稿状态都不该被改写');
});

test('S-1 已过 injectAccessContext 的调用方直接采信 req.access.permissions', () => {
  // 传入的 permissions 优先于角色表：避免同一请求出现两套判定
  assert.doesNotThrow(() => executor.assertOperationPermission(
    'risk_register.create',
    { role: 'supervisor', permissions: ['agent.use', 'risk_register.create'] }
  ));
  assert.throws(() => executor.assertOperationPermission(
    'risk_register.create',
    { role: 'admin', permissions: ['agent.use'] }
  ), /权限/);
});

// ==================== M-11 ====================

test('M-11 buildProjectWhere 失败关闭：非全局角色且无部门 → 空集', () => {
  // cps_admin：roleLevel=1 且通常没有 dept_id，旧实现在这里返回 {} = 全公司可见
  const cpsAdmin = resolver.buildProjectWhere({ id: 5, role: 'cps_admin', roleLevel: 1, dept_id: null });
  assert.deepEqual(cpsAdmin, { id: null });

  // 无部门的部门经理 / 普通成员：没有可收窄的范围 → 空集
  assert.deepEqual(resolver.buildProjectWhere({ id: 6, role: 'dept_manager', roleLevel: 1, dept_id: null, name: '经理' }), { id: null });
  assert.deepEqual(resolver.buildProjectWhere({ id: 6, role: 'dept_staff', roleLevel: 2, dept_id: null, name: '成员' }), { id: null });

  // 全量范围（管理员、督导）返回空 where：督导在权限表里就是 all，与网页端同一口径
  assert.deepEqual(resolver.buildProjectWhere({ id: 1, role: 'admin', roleLevel: 0 }), {});
  assert.deepEqual(resolver.buildProjectWhere({ id: 1, role: 'super_admin', roleLevel: 0 }), {});
  assert.deepEqual(resolver.buildProjectWhere({ id: 6, role: 'supervisor', roleLevel: 2, dept_id: null, name: '督导' }), {});
  // 没有 project.read 的专项账号 / 渠道账号：空集
  assert.deepEqual(resolver.buildProjectWhere({ id: 7, role: 'aso_viewer', roleLevel: 2, dept_id: 3 }), { id: null });
  assert.deepEqual(resolver.buildProjectWhere({ id: 8, role: 'cps_channel_user', roleLevel: 2, dept_id: 3, cps_channel_id: 1 }), { id: null });
});

test('M-11 buildProjectWhere 对有部门的角色保持原有收窄口径', () => {
  const orOf = (w) => w[Object.getOwnPropertySymbols(w).find((s) => String(s) === 'Symbol(or)')];
  const manager = resolver.buildProjectWhere({ id: 7, role: 'dept_manager', roleLevel: 1, dept_id: 3 });
  assert.equal(manager.dept_id, 3);
  assert.equal(orOf(manager), undefined, '部门经理只按部门收窄，不加归属条件');

  const staff = resolver.buildProjectWhere({ id: 8, role: 'dept_staff', roleLevel: 2, dept_id: 3, name: '小张' });
  assert.equal(staff.dept_id, 3);
  assert.ok(Array.isArray(orOf(staff)), '普通成员在部门之上再加 owner/creator 收窄');
  assert.ok(orOf(staff).some((c) => c.owner_user_id === 8) && orOf(staff).some((c) => c.creator_id === 8));
});

test('M-11 没有 project.read 的账号不回显候选项目（且不查库）', async () => {
  // 库里没有 projects 表：一旦真去查就会抛错，因此这条断言同时证明了「短路在查库之前」
  const result = await resolver.resolveProject({
    user: { id: 5, role: 'cps_admin', roleLevel: 1, dept_id: null, name: 'CPS管理员' },
    targetHint: '连包',
    rawText: '更新一下连包项目进度到 60%',
  });
  assert.equal(result.status, 'no_match');
  assert.deepEqual(result.candidates, []);
  assert.match(result.message, /项目查看权限/);
});

// ==================== L-1 / L-2 ====================

test('L-1 绑定行没有 agent_token_hash 时必须拒绝（失败关闭）', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../src/services/agentIdentityService.js'), 'utf8');
  const body = src.slice(src.indexOf('async function resolveIdentity'));
  assert.match(body, /if \(!identity\.agent_token_hash\) return null;/);
  // 旧写法 `identity.agent_token_hash && ...` 是「没 hash 就跳过校验」，不能再出现
  assert.doesNotMatch(body, /if \(identity\.agent_token_hash &&/);
});

test('L-2 「今天/明天」按业务时区取日期，不再用 UTC', () => {
  const today = todayString();
  assert.equal(parseIntent('帮我创建行动项：今天把周报发出去').payload.due_date, today);
  assert.equal(parseIntent('帮我创建行动项：明天把周报发出去').payload.due_date, addDays(today, 1));
  // 年份也要跟着业务日期走，不能取 UTC 年
  assert.equal(parseIntent('帮我创建待办：3月5日交材料').payload.due_date, `${today.slice(0, 4)}-03-05`);
});

test('L-2 Agent 权限矩阵与 middleware/auth 同源，不得就地复制角色表', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../src/services/agentIdentityService.js'), 'utf8');
  assert.match(src, /require\('\.\.\/middleware\/auth'\)/);
  assert.equal(identity.getAgentPermissions({ role: 'supervisor' }).includes('agent.use'), true);
  assert.equal(identity.getAgentPermissions({ role: 'supervisor' }).includes('action_item.create'), false);
});
