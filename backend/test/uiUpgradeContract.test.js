const test = require('node:test'); const assert = require('node:assert/strict');
const baseline = require('./fixtures/ui-contract-v194.json');
const {collect,sourceContract} = require('../scripts/ui-contracts');
test('UI upgrade preserves all existing API calls, form fields and route identities',()=>{
  const current=collect();
  for(const [file,expected] of Object.entries(baseline.frontend)) assert.deepEqual(current.frontend[file],expected,file);
});
test('UI upgrade does not change backend business logic, permissions, scheduler or recipients',()=>{
  const current=collect();assert.deepEqual(current.backend,baseline.backend);assert.deepEqual(current.emailLogic,baseline.emailLogic);
});
test('contract guard self-proof: a changed HTTP method or dropped field is detected',()=>{
  const good=sourceContract(`api.patch('/cps/metrics/1/flow-dims', payload); const f=<Form.Item name="version"/>;`);
  const bad=sourceContract(`api.put('/cps/metrics/1/flow-dims', payload); const f=<Form.Item/>;`);
  assert.throws(()=>assert.deepEqual(bad,good));
});
