/**
 * 项目完成自动生成成果草稿的审计归属（2026-09-04 M3）
 * ------------------------------------------------------------------
 * 此前 Achievement.create 的返回值没接，logAudit 的 record_id 写成了 project.id：
 * 「今日变更」按 achievements 表回查 dept_id 时命中的是另一条成果（或查不到），
 * 这条变更就被归到别的部门或被静默吞掉。锁死：record_id 必须是成果自己的 id。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sequelize, Department, User, Project, Achievement, AuditLog } = require('../src/models');
const { updateProject } = require('../src/controllers/projectController');

function mockRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

let dept; let user; let project;

test.before(async () => {
  await sequelize.sync({ force: true });
  dept = await Department.create({ name: '拓展组-成果审计' });
  const otherDept = await Department.create({ name: '运营组-成果审计' });
  user = await User.create({ username: 'ach_admin', name: '管理员', role: 'admin', dept_id: null, password_hash: 'x'.repeat(20), status: 'active' });
  // 先占一个成果 id，让「自动生成的成果 id」与「项目 id」必然不同，测试才能分辨两者
  await Achievement.create({ dept_id: otherDept.id, quarter: 'Q3', year: 2026, owner_name: '占位', achievement_type: '其他', project_name: '占位成果' });
  project = await Project.create({ name: '要完成的项目', dept_id: dept.id, type: '合作', owner_name: '张三', quarter: 'Q3', year: 2026, status: '进行中', weekly_progress: '收尾中' });
});
test.after(async () => { await sequelize.close(); });

test('M3 项目置为完成 → 自动生成成果草稿，审计 record_id = 成果 id（不是 project.id）', async () => {
  const fresh = await Project.findByPk(project.id);
  const res = mockRes();
  await updateProject({
    params: { id: project.id },
    body: { status: '完成', updated_at: fresh.updated_at },
    user: { id: user.id, name: user.name, username: user.username, role: 'admin', roleLevel: 0, dept_id: null },
    deptFilter: null,
    dataScope: { type: 'all', userId: user.id },
  }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.code, 0, res.body.message);

  const ach = await Achievement.findOne({ where: { project_id: project.id }, raw: true });
  assert.ok(ach, '应自动生成成果草稿');
  assert.equal(ach.achievement_status, '草稿');
  assert.equal(ach.dept_id, dept.id);
  assert.notEqual(ach.id, project.id, '测试前提：成果 id 与项目 id 不同');

  const audit = await AuditLog.findOne({ where: { table_name: 'achievements', action: 'create' }, order: [['id', 'DESC']], raw: true });
  assert.ok(audit, '自动生成成果必须记审计');
  assert.equal(audit.record_id, ach.id, 'record_id 必须是成果自己的 id');
  assert.notEqual(audit.record_id, project.id);
  const nv = typeof audit.new_values === 'string' ? JSON.parse(audit.new_values) : audit.new_values;
  assert.equal(nv.dept_id, dept.id, 'new_values 带部门，今日变更可直接归属');
  assert.match(nv.note, /自动生成成果草稿/);
});

const adminReq = (p, body) => ({
  params: { id: p.id },
  body: { ...body, updated_at: p.updated_at },
  user: { id: user.id, name: user.name, username: user.username, role: 'admin', roleLevel: 0, dept_id: null },
  deptFilter: null,
  dataScope: { type: 'all', userId: user.id },
});

test('跨年完成：成果草稿记在实际完成年度和季度，保留项目原归属', async () => {
  const p = await Project.create({ name: '去年四季度项目', dept_id: dept.id, type: '合作', owner_name: '李四', quarter: 'Q4', year: 2025, status: '进行中' });
  const res = mockRes();
  await updateProject(adminReq(await Project.findByPk(p.id), { status: '完成' }), res);
  assert.equal(res.body.code, 0, res.body.message);
  const ach = await Achievement.findOne({ where: { project_id: p.id }, raw: true });
  assert.equal(ach.year, new Date().getFullYear());
  assert.equal(ach.quarter, `Q${Math.floor(new Date().getMonth() / 3) + 1}`);
  assert.equal((await Project.findByPk(p.id)).year, 2025);
});

test('保存是一个整体：成果审计写失败时项目改动与成果草稿一起回滚', async () => {
  const p = await Project.create({ name: '回滚项目', dept_id: dept.id, type: '合作', owner_name: '王五', quarter: 'Q3', year: 2026, status: '进行中' });
  const origCreate = AuditLog.create;
  AuditLog.create = async function guarded(values, opts) {
    if (values.table_name === 'achievements') throw new Error('synthetic audit failure');
    return origCreate.call(this, values, opts);
  };
  const res = mockRes();
  try {
    await updateProject(adminReq(await Project.findByPk(p.id), { status: '完成', name: '回滚项目-改名' }), res);
  } finally { AuditLog.create = origCreate; }
  assert.equal(res.statusCode, 500);
  const after = await Project.findByPk(p.id);
  assert.equal(after.status, '进行中');
  assert.equal(after.name, '回滚项目');
  assert.equal(await Achievement.count({ where: { project_id: p.id } }), 0);
  assert.equal(await AuditLog.count({ where: { table_name: 'projects', record_id: p.id, action: 'update' } }), 0);
});
