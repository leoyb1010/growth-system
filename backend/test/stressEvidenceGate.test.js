const test = require('node:test');
const assert = require('node:assert/strict');
const { comparisonReport, hasFailures, validateBrowserReport, latchStop } = require('../scripts/ui-upgrade-stress');
test('comparison rejects zero-sample evidence instead of claiming no regression', () => {
  const empty = { freshBrowserPerPair: true, diagnostic: '', scenario: 'returning-user', rows: [], groups: [], violations: [] };
  assert.throws(() => comparisonReport(empty, empty), /sample|empty/i);
});
test('blocked external or write requests explicitly fail a browser report', () => {
  assert.equal(hasFailures({ rows: [{ issues: [], blockedRequests: [{ method: 'POST', path: '/api/blocked' }] }] }), true);
  assert.equal(hasFailures({ rows: [{ issues: [], blockedRequests: [] }] }), false);
});
test('stop decisions are sticky across later healthy worker samples', () => {
  assert.equal(latchStop('Low memory', null), 'Low memory');
  assert.equal(latchStop(null, 'Timeout'), 'Timeout');
  assert.equal(latchStop(null, null), null);
  assert.notEqual(null, latchStop('Low memory', null), 'Self-proof: overwriting with a healthy null would erase the safety stop');
});
test('sample matrix guard rejects missing, duplicate, invalid and mismatched conditions', () => {
  const report = () => ({diagnostic:'',freshBrowserPerPair:true,reducedMotion:false,rows:['cold','warm'].flatMap(cache=>[1,2,3].map(sample=>({route:'/aso',cache,sample,settledMs:100,lcp:50,longMs:0,cls:0}))),
    groups:['cold','warm'].map(cache=>({route:'/aso',cache,samples:3,settledP50ms:100,settledP95ms:100,lcpP50ms:50,longTaskP50ms:0,maxCls:0})),violations:[]});
  validateBrowserReport(report());
  const missing=report();missing.rows.pop();assert.throws(()=>validateBrowserReport(missing),/Incomplete/);
  const duplicate=report();duplicate.rows[1]={...duplicate.rows[0]};assert.throws(()=>validateBrowserReport(duplicate),/Duplicate/);
  const invalid=report();invalid.rows[0].lcp=NaN;assert.throws(()=>validateBrowserReport(invalid),/Invalid/);
  assert.throws(()=>comparisonReport(report(),{...report(),reducedMotion:true}),/reduced-motion/);
});
