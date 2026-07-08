process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');

const { createProject, __private } = require('../src/controllers/projectController');

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test('project filter: all-scope supervisor is not narrowed to owned projects', () => {
  const where = {};
  __private.applyProjectRoleFilter(where, {
    user: { id: 17, name: '审计-监管者', role: 'supervisor', roleLevel: 2 },
    access: { dataScopeType: 'all', userId: 17 },
    dataScope: { type: 'all', userId: 17 },
  });

  assert.equal(where[Op.and], undefined);
  assert.equal(where[Op.or], undefined);
  assert.deepEqual(Object.keys(where), []);
});

test('project filter: department scope keeps department-only filtering', () => {
  const where = { dept_id: 1 };
  __private.applyProjectRoleFilter(where, {
    user: { id: 18, name: '部门经理', role: 'dept_manager', roleLevel: 1 },
    access: { dataScopeType: 'department', userId: 18 },
    dataScope: { type: 'department', userId: 18 },
  });

  assert.equal(where.dept_id, 1);
  assert.equal(where[Op.and], undefined);
  assert.equal(where[Op.or], undefined);
});

test('project filter: self scope combines search condition with owner/creator guard', () => {
  const where = {
    dept_id: 1,
    [Op.or]: [{ name: { [Op.like]: '%ASO%' } }, { owner_name: { [Op.like]: '%ASO%' } }],
  };
  __private.applyProjectRoleFilter(where, {
    user: { id: 19, name: '部门员工', role: 'dept_staff', roleLevel: 2 },
    access: { dataScopeType: 'self', userId: 19 },
    dataScope: { type: 'self', userId: 19 },
  });

  assert.equal(where.dept_id, 1);
  assert.equal(where[Op.or], undefined);
  assert.equal(where[Op.and].length, 2);
  assert.deepEqual(where[Op.and][1][Op.or], [
    { owner_user_id: 19 },
    { creator_id: 19 },
    { owner_name: '部门员工' },
  ]);
});

test('createProject returns 400 when required type is missing', async () => {
  const res = mockRes();
  await createProject({
    body: { dept_id: 1, name: '缺类型项目', owner_name: '张三', quarter: 'Q3' },
    user: { id: 1, name: '部门经理', roleLevel: 1 },
  }, res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 1);
  assert.match(res.body.message, /项目类型/);
});

test('createProject returns 400 when required owner_name is missing', async () => {
  const res = mockRes();
  await createProject({
    body: { dept_id: 1, type: '重点工作', name: '缺负责人项目', quarter: 'Q3' },
    user: { id: 1, name: '部门经理', roleLevel: 1 },
  }, res);

  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /负责人/);
});
