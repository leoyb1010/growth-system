/**
 * 2026-10-12 部门负责人显式配置 + 项目协作人
 *  · 部门负责人可为管理员角色（运营组刘姿婷）：部门提醒发给她，不再上卷到公司级
 *  · 项目提醒 = 负责人 + 协作人（在职、非渠道）
 *  · 本人范围可见性把协作人算进来；协作人匹配精确（11 不会误中 1）
 *  · 日报：显式部门负责人按部门经理视角出数
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.AUDIT_MODE = '1';
process.env.GROWTH_PUSH_TARGET_USERNAME = 'om_target';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');

const { sequelize, Department, User, Project } = require('../src/models');
const owners = require('../src/services/businessOwnerService');
const { parseMemberIds, serializeMemberIds, memberLikeClauses, isMember } = require('../src/utils/projectMembers');
const { buildScopeWhere } = require('../src/utils/scopeWhere');
const workReminder = require('../src/services/workReminderService');

let ops; let target; let iris; let staff; let channel; let other; let p25;

test.before(async () => {
  await sequelize.sync({ force: true });
  const pw = 'x'.repeat(20);
  ops = await Department.create({ name: '运营组-OM' });
  target = await User.create({ username: 'om_target', name: '袁博', role: 'admin', status: 'active', password_hash: pw });
  iris = await User.create({ username: 'om_iris', name: '刘姿婷', role: 'admin', dept_id: ops.id, status: 'active', password_hash: pw });
  staff = await User.create({ username: 'om_su', name: '苏泽鸿', role: 'dept_staff', dept_id: ops.id, status: 'active', password_hash: pw });
  channel = await User.create({ username: 'om_ch', name: '渠道', role: 'cps_channel_user', dept_id: ops.id, status: 'active', password_hash: pw });
  other = await User.create({ username: 'om_other', name: '旁人', role: 'dept_staff', dept_id: ops.id, status: 'active', password_hash: pw });
  p25 = await Project.create({
    dept_id: ops.id, type: '运营优化', name: 'CPS投放精细化运营', owner_name: '刘姿婷', owner_user_id: iris.id,
    member_user_ids: serializeMemberIds([staff.id, channel.id]), status: '进行中', quarter: 'Q4', year: 2026,
  });
});
test.after(async () => { await sequelize.close(); });

test('协作人串：紧凑 JSON、去重、空数组存 null；匹配精确不误中前缀', () => {
  assert.equal(serializeMemberIds([11, '11', 3]), '[11,3]');
  assert.equal(serializeMemberIds([]), null);
  assert.deepEqual(parseMemberIds('[11,3]'), [11, 3]);
  assert.deepEqual(parseMemberIds('oops'), []);
  assert.ok(isMember({ member_user_ids: '[11,3]' }, 3));
  assert.ok(!isMember({ member_user_ids: '[11]' }, 1));
  const pats = memberLikeClauses(1).map((c) => c.member_user_ids[Op.like].slice(1, -1));
  for (const stored of ['[11]', '[11,21]', '[21,11]', '[3,11,4]']) assert.ok(!pats.some((p) => stored.includes(p)), stored);
  for (const stored of ['[1]', '[1,2]', '[2,1]', '[3,1,4]']) assert.ok(pats.some((p) => stored.includes(p)), stored);
});

test('部门没配负责人时上卷公司级；配了管理员角色的负责人后发给她', async () => {
  assert.deepEqual(await owners.deptOwnerIds(ops.id), [target.id]);
  await ops.update({ manager_user_id: iris.id });
  assert.deepEqual(await owners.deptOwnerIds(ops.id), [iris.id]);
  const map = await owners.managedDeptMap();
  assert.equal(map.get(iris.id), ops.id);
});

test('项目提醒 = 负责人 + 协作人，渠道账号与停用账号排除', async () => {
  const ids = await owners.projectOwnerIds(p25.toJSON());
  assert.deepEqual(ids.sort(), [iris.id, staff.id].sort());
  await staff.update({ status: 'disabled' });
  assert.deepEqual(await owners.projectOwnerIds(p25.toJSON()), [iris.id]);
  await staff.update({ status: 'active' });
});

test('本人范围：协作人能看到参与的项目，旁人看不到', async () => {
  const where = (uid) => ({ [Op.or]: [{ owner_user_id: uid }, { creator_id: uid }, ...memberLikeClauses(uid)] });
  assert.equal(await Project.count({ where: where(staff.id) }), 1);
  assert.equal(await Project.count({ where: where(other.id) }), 0);
  const scoped = (u) => buildScopeWhere('project', { type: 'self', deptId: ops.id, userId: u.id, userName: u.name });
  assert.equal(await Project.count({ where: scoped(staff) }), 1);
  assert.equal(await Project.count({ where: scoped(other) }), 0);
});

test('日报视角：显式部门负责人（管理员角色）按部门经理出数；推送目标保持公司视角', () => {
  const { ownerView } = workReminder._internal;
  const ctx = { managedDept: new Map([[iris.id, ops.id]]) };
  const v = ownerView(iris.toJSON(), ctx);
  assert.equal(v.role, 'dept_manager');
  assert.equal(v.dept_id, ops.id);
  assert.equal(ownerView(target.toJSON(), ctx).role, 'admin');
  assert.equal(ownerView(iris.toJSON()).role, 'dept_staff');
});
