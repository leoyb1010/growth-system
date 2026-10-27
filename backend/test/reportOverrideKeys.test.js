/**
 * 周报改写按条目稳定键存（2026-10-27）
 * ------------------------------------------------------------------
 * #135 实例：改写按下标存（works[3].now），之后隐藏了排在前面的项目，
 * 给「鸿蒙有礼」写的进展落到了「商务储备」上。锁死：保存时下标按「用户正看着的那一版」
 * 换成 _key，之后隐藏 / 重排都不再错位；页脚不列被隐藏的项目。
 */
const test = require('node:test');
const assert = require('node:assert');
const { buildReportData, keyListOverrides } = require('../src/services/reportDataAdapter');

const projects = () => [
  { id: 36, name: '历史项目收尾', dept_name: '拓展组', owner_name: '甲', progress_pct: 10, weekly_progress: '原文36' },
  { id: 31, name: '鸿蒙有礼', dept_name: '拓展组', owner_name: '乙', progress_pct: 50, weekly_progress: '原文31' },
  { id: 35, name: '商务储备', dept_name: '拓展组', owner_name: '丙', progress_pct: 20, weekly_progress: '原文35' },
];
const content = (extra = {}) => ({
  week_start: '2026-10-19', week_end: '2026-10-25',
  kpi_summary_grouped: { time_progress: 27 },
  project_progress: projects(),
  next_week_key_work: projects().map(p => ({ id: p.id, name: p.name, next_week_focus: '下周' + p.id })),
  ...extra,
});
const nowOf = (data, name) => data.works.find(w => w.name === name).now;

test('保存时把下标换成稳定键，之后隐藏前面的项目也不错位', () => {
  const stored = content();
  const view = buildReportData(stored);
  const i = view.works.findIndex(w => w.name === '鸿蒙有礼');
  const ov = { works: [] }; ov.works[i] = { now: '给鸿蒙有礼的改写' };

  const keyed = keyListOverrides(ov, view);
  assert.deepStrictEqual(Object.keys(keyed.works), ['project_progress#31']);

  const pp = projects(); pp[0]._hidden = true;
  const after = buildReportData(content({ project_progress: pp, png_overrides: keyed }));
  assert.strictEqual(nowOf(after, '鸿蒙有礼'), '给鸿蒙有礼的改写');
  assert.strictEqual(nowOf(after, '商务储备'), '原文35', '改写不得漂到别的项目');
});

test('已有键 + 新下标混合：同一条目逐字段合并、新写的覆盖旧的；换不到键的下标原样保留', () => {
  const view = buildReportData(content());
  const i = view.works.findIndex(w => w.name === '鸿蒙有礼');
  const ov = { works: { 'project_progress#31': { now: '旧', next: '保留' }, [i]: { now: '新' }, 99: { now: '越界' } } };
  const keyed = keyListOverrides(ov, view);
  assert.deepStrictEqual(keyed.works['project_progress#31'], { now: '新', next: '保留' });
  assert.deepStrictEqual(keyed.works['99'], { now: '越界' });
  assert.deepStrictEqual(keyListOverrides(keyed, view).works, keyed.works, '重复换键结果不变（幂等）');
});

test('旧的数组形式改写仍按下标生效（未重新保存的历史周报不变样）', () => {
  const view = buildReportData(content());
  const ov = { works: [] }; ov.works[0] = { now: '按位置' };
  assert.strictEqual(buildReportData(content({ png_overrides: ov })).works[0].now, '按位置');
  assert.strictEqual(view.works[0].now !== '按位置', true);
});

test('无 _key 的定长列表（业务表现）不改形状', () => {
  const view = buildReportData(content());
  const ov = { highlights: [{ title: '改标题' }] };
  assert.ok(Array.isArray(keyListOverrides(ov, view).highlights));
});

test('页脚「下周汇报重点」不列在重点工作里被隐藏的项目', () => {
  const pp = projects(); pp[0]._hidden = true;
  const data = buildReportData(content({ project_progress: pp }));
  assert.ok(!data.nextFocus.includes('历史项目收尾'));
  assert.ok(data.nextFocus.includes('鸿蒙有礼'));
});
