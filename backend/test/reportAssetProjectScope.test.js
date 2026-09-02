/**
 * 周报附图的项目归属校验（2026-09-02 第七轮审计 M-12）
 * ------------------------------------------------------------------
 * loadAccessibleReport 只判「这份周报里本部门有没有数据」，通过之后 project_id 是自由输入：
 * 部门经理可以把图挂到别部门的项目 id 下，而公司周报 PNG 导出按 project_id 分组渲染，
 * 于是图片被注入进别人的章节。这里锁死：上传/改挂载点都必须过数据范围。
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sequelize, Department, Project, User } = require('../src/models');
const { __private } = require('../src/controllers/reportAssetController');

let own;
let other;

test('准备数据', async () => {
  await sequelize.sync();
  const deptA = await Department.create({ name: '拓展组-资产测试' });
  const deptB = await Department.create({ name: '运营组-资产测试' });
  const zhang = await User.create({ username: 'asset_zhang', name: '张三', role: 'dept_manager', dept_id: deptA.id, password_hash: 'x'.repeat(20), status: 'active' });
  const li = await User.create({ username: 'asset_li', name: '李四', role: 'dept_staff', dept_id: deptB.id, password_hash: 'x'.repeat(20), status: 'active' });
  own = await Project.create({ name: '本部门项目', dept_id: deptA.id, type: '合作', owner_name: '张三', owner_user_id: zhang.id, creator_id: zhang.id, quarter: 'Q3', year: 2026 });
  other = await Project.create({ name: '别部门项目', dept_id: deptB.id, type: '合作', owner_name: '李四', owner_user_id: li.id, creator_id: li.id, quarter: 'Q3', year: 2026 });
});

test('M-12 部门范围只能挂本部门项目', async () => {
  const req = {
    user: { id: own.owner_user_id, name: '张三', dept_id: own.dept_id },
    dataScope: { type: 'department', deptId: own.dept_id, userId: own.owner_user_id },
  };
  assert.equal((await __private.findProjectInScope(req, own.id))?.id, own.id);
  assert.equal(await __private.findProjectInScope(req, other.id), null, '别部门项目必须拿不到');
});

test('M-12 全量范围照常可挂任意项目，非法 id 一律拒绝', async () => {
  const adminReq = { user: { id: 1, name: 'admin', dept_id: null }, dataScope: { type: 'all', userId: 1 } };
  assert.equal((await __private.findProjectInScope(adminReq, other.id))?.id, other.id);

  for (const bad of ['abc', -1, 0, null, undefined, '1 OR 1=1']) {
    assert.equal(await __private.findProjectInScope(adminReq, bad), null, `非法 project_id ${bad} 应被拒绝`);
  }
});

test('M-12 缺失 dataScope 时按 self 兜底，不退回全量', async () => {
  const req = { user: { id: other.owner_user_id, name: '李四', dept_id: other.dept_id } };
  // self 范围 = 本部门 + 本人归属：本人的项目能拿到
  assert.equal((await __private.findProjectInScope(req, other.id))?.id, other.id);
  // 别人的项目拿不到（旧代码没有这道校验，等于全量）
  assert.equal(await __private.findProjectInScope(req, own.id), null);
});
