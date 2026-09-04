/**
 * 周报部门视角的收窄（2026-09-04 M4 / M5 / M7）
 * ------------------------------------------------------------------
 * M4：monthly_recap / quarterly_recap 里的 cps / aso 子段是公司级整月、整季数据，
 *     没有 cps.read / aso.read 就必须删掉（与 business_summary 同一条规则）。
 * M5：png_overrides 是管理员写的公司口径文案，部门视角只保留显隐标记（_hidden），文案一律丢弃。
 * M7：manual_edited_keys 只记「与库中现值不同」的键；整份回写不得把全部键记成手工编辑。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const { __private } = require('../src/controllers/weeklyReportController');
const { filterReportContentForDept, pruneOverridesForDept, computeManualEditedKeys } = __private;
const { applyOverrides } = require('../src/services/reportDataAdapter');

function content() {
  return {
    week_start: '2026-08-31', week_end: '2026-09-06', generated_at: '2026-09-07 10:00',
    kpi_summary: [
      { dept_id: 1, dept_name: '拓展组', indicator: 'GMV', target: 2000, actual: 800, unit: '万元', completion_rate: 40 },
      { dept_id: 2, dept_name: '私域组', indicator: 'GMV', target: 500, actual: 100, unit: '万元', completion_rate: 20 },
    ],
    project_progress: [{ dept_id: 1, dept_name: '拓展组', name: '甲' }],
    monthly_recap: {
      month: '2026-08', label: '8月',
      kpi: { has_data: true, approximate: true, total_gmv_inc: 955, departments: [{ dept_id: 1, dept_name: '拓展组', gmv_inc: 800 }, { dept_id: 2, dept_name: '私域组', gmv_inc: 155 }], groups: [] },
      conclusion: { text: '8月部门 GMV 合计新增 955 万', source: 'rule' },
      cps: { enabled: true, has_data: true, current: { actual_amount: 1234567 } },
      aso: { enabled: true, has_data: true, current: { total_cost: 88888 } },
    },
    quarterly_recap: {
      quarter: 'Q2', label: 'Q2', year: 2026,
      kpi: { has_data: false },
      conclusion: { text: '公司级季度结论', source: 'rule' },
      cps: { enabled: true, has_data: true, current: { actual_amount: 7654321 } },
      aso: { enabled: true, has_data: true, current: { total_cost: 99999 } },
    },
    png_sections: { cps: false },
    png_overrides: {
      summary: { text: '公司口径摘要' },
      headline: { quarterGoal: '公司目标文案' },
      works: [{ name: '改名', _hidden: true }, { desc: '第二条文案' }, { hidden: true, owner: '谁' }],
      keyChanges: [{ text: '改写' }],
    },
  };
}

test('M4 部门视角：月度/季度回顾里的 cps / aso 按 cps.read / aso.read 删除', async () => {
  const none = await filterReportContentForDept(content(), 1, '拓展组', {});
  assert.equal(none.content.monthly_recap.cps, undefined);
  assert.equal(none.content.monthly_recap.aso, undefined);
  assert.equal(none.content.quarterly_recap.cps, undefined, 'kpi.has_data=false 的分支同样要删');
  assert.equal(none.content.quarterly_recap.aso, undefined);
  assert.ok(none.content.monthly_recap.kpi, 'kpi 段照常保留（已按部门重算）');
  assert.equal(none.content.monthly_recap.kpi.total_gmv_inc, 800);
  assert.equal(none.content.quarterly_recap.conclusion.text, '', '公司级结论文本清空');

  const cpsOnly = await filterReportContentForDept(content(), 1, '拓展组', { canSeeCps: true });
  assert.equal(cpsOnly.content.monthly_recap.cps.current.actual_amount, 1234567);
  assert.equal(cpsOnly.content.monthly_recap.aso, undefined);
  assert.equal(cpsOnly.content.quarterly_recap.cps.current.actual_amount, 7654321);

  const both = await filterReportContentForDept(content(), 1, '拓展组', { canSeeCps: true, canSeeAso: true });
  assert.equal(both.content.monthly_recap.aso.current.total_cost, 88888);
  assert.equal(both.content.quarterly_recap.aso.current.total_cost, 99999);
});

test('M5 部门视角：png_overrides 只留显隐标记，公司口径文案一律丢弃；png_sections 原样透出', async () => {
  const out = await filterReportContentForDept(content(), 1, '拓展组', {});
  assert.deepEqual(out.content.png_overrides, {
    works: [{ _hidden: true }, null, { hidden: true }],
  });
  assert.deepEqual(out.content.png_sections, { cps: false });

  // 剪枝后的 overrides 仍能被 applyOverrides 按下标合并，不会错位
  const base = { works: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], summary: { text: '派生摘要' } };
  const merged = applyOverrides(base, out.content.png_overrides);
  assert.deepEqual(merged.works, [{ name: 'A', _hidden: true }, { name: 'B' }, { name: 'C', hidden: true }]);
  assert.equal(merged.summary.text, '派生摘要', '公司口径摘要不得叠加到部门视角');
});

test('M5 pruneOverridesForDept：没有任何显隐标记时整键删除；非布尔的 _hidden 不算', async () => {
  assert.equal(pruneOverridesForDept({ summary: { text: 'x' }, works: [{ desc: 'y' }] }), undefined);
  assert.equal(pruneOverridesForDept({ works: [{ _hidden: 'yes' }] }), undefined);
  assert.equal(pruneOverridesForDept(null), undefined);
  assert.equal(pruneOverridesForDept('junk'), undefined);
  const c = content();
  delete c.png_overrides.works;
  const out = await filterReportContentForDept(c, 1, '拓展组', {});
  assert.equal(out.content.png_overrides, undefined, '只剩文案类改写 → 键整体不下发');
});

test('M7 整份回写（内容与库中一致）→ 手工编辑清单为空', () => {
  const existing = content();
  const incoming = JSON.parse(JSON.stringify(existing));
  assert.deepEqual(computeManualEditedKeys(existing, incoming, []), []);
  assert.deepEqual(computeManualEditedKeys(existing, { ...incoming, content_rev: 3, base_rev: 2 }, undefined), []);
});

test('M7 只有真改动的键进清单；kpi_* 派生段与周期/生成时间/元数据永不进清单', () => {
  const existing = content();
  const incoming = JSON.parse(JSON.stringify(existing));
  incoming.week_conclusion = '管理员改过的结论';
  incoming.monthly_recap.conclusion.text = '改过的月度结论';
  incoming.kpi_summary[0].actual = 999;          // 派生段：不算手工编辑
  incoming.week_start = '2026-01-01';            // 周期：不算
  incoming.generated_at = '2099-01-01';          // 生成时间：不算
  incoming.content_rev = 9;                      // 元数据：不算
  incoming.manual_edited_keys = ['week_conclusion', 'kpi_summary'];
  const keys = computeManualEditedKeys(existing, incoming, ['summary', 'kpi_dept_summary']);
  assert.deepEqual(keys.sort(), ['monthly_recap', 'summary', 'week_conclusion'].sort());
});

test('M7 历史清单去重保留；库中不存在的新键算新增编辑', () => {
  const existing = content();
  const incoming = { week_conclusion: '新写的结论' };
  assert.deepEqual(computeManualEditedKeys(existing, incoming, ['week_conclusion', 'week_conclusion']), ['week_conclusion']);
  assert.deepEqual(computeManualEditedKeys(existing, { custom_note: 'x' }, []), ['custom_note']);
});
