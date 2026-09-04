/**
 * 审计变更字段差分（2026-09-04 L1）
 * ------------------------------------------------------------------
 * 旧实现用 `!==` 逐键比较：old/new 都来自 toJSON()，created_at/updated_at 是两个 Date 对象，
 * 每条 KPI update 都被记成「改了时间戳」；findByPk(..., { include: [Department] }) 带出的关联对象同理。
 * 锁死：Date 按 valueOf、对象按 JSON 比较，include 进来的关联对象忽略。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sequelize, AuditLog } = require('../src/models');
const { logAudit, __private } = require('../src/services/auditLogService');
const { computeChangedFields, sameValue } = __private;

test.before(async () => { await sequelize.sync({ force: true }); });
test.after(async () => { await sequelize.close(); });

test('L1 同一时刻的两个 Date 对象不算变更；Date 与其 ISO 串也不算', () => {
  assert.equal(sameValue(new Date('2026-08-01T00:00:00Z'), new Date('2026-08-01T00:00:00Z')), true);
  assert.equal(sameValue(new Date('2026-08-01T00:00:00Z'), '2026-08-01T00:00:00.000Z'), true);
  assert.equal(sameValue(new Date('2026-08-01T00:00:00Z'), new Date('2026-08-02T00:00:00Z')), false);
  assert.equal(sameValue({ a: 1, b: [1, 2] }, { a: 1, b: [1, 2] }), true);
  assert.equal(sameValue({ a: 1 }, { a: 2 }), false);
  assert.equal(sameValue(100, '100'), false, '数值与字符串仍按严格比较（不在本次范围）');
});

test('L1 KPI 更新只记真正改动的业务字段；时间戳与 include 的关联对象不进 changed_fields', () => {
  const t = new Date('2026-08-01T08:00:00Z');
  const oldValues = { id: 1, actual: 100, target: 500, created_at: new Date(t), updated_at: new Date(t), Department: { id: 1, name: '拓展组' }, dept_id: 1 };
  const newValues = { id: 1, actual: 200, target: 500, created_at: new Date(t), updated_at: new Date(t.getTime() + 1000), Department: { id: 1, name: '拓展组(改名)' }, dept_id: 1 };
  const changed = computeChangedFields(oldValues, newValues);
  assert.deepEqual(Object.keys(changed), ['actual', 'updated_at'], 'created_at 与 Department 不得出现；updated_at 真变了才记');
  assert.deepEqual(changed.actual, { old: 100, new: 200 });

  const same = computeChangedFields(oldValues, { ...oldValues, created_at: new Date(t), updated_at: new Date(t), Department: { id: 1, name: '拓展组' } });
  assert.equal(same, null, '什么都没改 → null');
});

test('L1 JSON 列（如 content_json）按内容比较，不按引用', () => {
  const o = { content_json: { a: 1, b: { c: [1, 2] } } };
  assert.equal(computeChangedFields(o, { content_json: { a: 1, b: { c: [1, 2] } } }), null);
  assert.deepEqual(Object.keys(computeChangedFields(o, { content_json: { a: 1, b: { c: [1, 3] } } })), ['content_json']);
});

test('L1 落库回读：changed_fields 里没有 created_at / updated_at / Department 噪声', async () => {
  const t = new Date('2026-08-01T08:00:00Z');
  await logAudit('kpis', 42, 'update', { id: 1, name: 't' },
    { id: 42, actual: 100, created_at: new Date(t), updated_at: new Date(t), Department: { id: 1, name: '拓展组' } },
    { id: 42, actual: 300, created_at: new Date(t), updated_at: new Date(t), Department: { id: 1, name: '拓展组' } });
  const row = await AuditLog.findOne({ where: { table_name: 'kpis', record_id: 42 }, raw: true });
  const cf = typeof row.changed_fields === 'string' ? JSON.parse(row.changed_fields) : row.changed_fields;
  assert.deepEqual(cf, { actual: { old: 100, new: 300 } });
});
