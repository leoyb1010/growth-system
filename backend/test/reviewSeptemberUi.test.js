const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path'); const vm = require('vm');
const read = file => fs.readFileSync(path.join(__dirname, '../../frontend/src', file), 'utf8');
test('supervisor forecast comparison requests company scope; legacy unscoped request reverses the signal', async () => {
  const source = read('pages/ForecastPage.js');
  const a = source.indexOf('    const params = { days:'); const b = source.indexOf('  }, [isAdmin]);', a);
  const body = source.slice(a, b);
  const rows = [['2026-08-28','company',1000], ['2026-08-28','dept',100], ['2026-09-04','company',1100], ['2026-09-04','dept',90]].map(([snapshot_date,scope_type,p50_year]) => ({snapshot_date,scope_type,scope_id:scope_type==='company'?0:99,indicator:'sample',p50_year,model_version:'v8',comparable_versions:['v8']}));
  async function run(code) {
    let result; const context = { isAdmin: false, setWowMap: r => {result = r;}, api: { get: async (_, {params}) => ({code:0,data:rows.filter(r => !params.scope_type || r.scope_type===params.scope_type)}) } };
    vm.runInNewContext(code,context); await new Promise(r => setImmediate(r)); return result.sample.pct;
  }
  assert.equal(await run(body), 10);
  assert.equal(await run(body.replace("scope_type: 'company', scope_id: 0", '')), -10, 'self proof: missing scope flips +10% to -10%');
});
test('KPI write callbacks invalidate quarter cards as well as the detail table', () => {
  const src = read('pages/KpiPage.js');
  const check = code => {
    const effect = code.slice(code.indexOf('// 四季度部门 GMV'), code.indexOf('// 2026-09-02 r7：删掉'));
    assert.match(effect, /filters.year, refreshVersion/);
    for (const [start, end] of [['const handleAnnualSubmit', 'const handleSubmit'], ['const handleSubmit', 'const handleEdit'], ['const handleDelete', 'const showDetail']]) assert.match(code.slice(code.indexOf(start),code.indexOf(end)), /setRefreshVersion/);
  };
  check(src);
  assert.throws(() => check(src.replaceAll('setRefreshVersion', 'missingInvalidation')), 'self proof: absent invalidation must fail');
});
