const test = require('node:test');
const assert = require('node:assert/strict');
const { safeUrl, percentile, summarize, stopReason, comparisonReport } = require('../scripts/ui-upgrade-stress');
test('stress tool fails closed for production, alternate origins and embedded credentials', () => {
  for (const route of ['/api/private-domain', '/api/high-intent', '/api/%61rchive', '/api/projects?include_archived=true']) assert.throws(() => safeUrl('http://localhost:58941' + route));
  for (const url of ['http://localhost:58931/health','https://growth.leoyuan.top','http://127.0.0.1:58941','http://localhost.evil:3000','http://a@localhost:3000','https://localhost:3000']) assert.throws(() => safeUrl(url));
  assert.equal(safeUrl('http://localhost:58941/health').port, '58941');
});
test('percentiles and error metrics have known-reference results', () => {
  assert.equal(percentile(Array.from({length:100},(_,i)=>i+1), .95), 95);
  assert.equal(percentile([1,2,3,4], .5), 2); assert.equal(percentile([], .5), null);
  assert.equal(summarize([{ok:true,ms:1},{ok:false,ms:3}]).errorRate, .5);
});
test('load safety stops on low headroom, elapsed time, errors and slow requests', () => {
  const safe = { free: 2 * 1024 ** 3, idle: .7 }, start = Date.now();
  assert.equal(stopReason([], start, safe), null);
  assert.match(stopReason([], start, {...safe, idle:.1}), /CPU/);
  assert.match(stopReason([], start, {...safe, free:1}), /memory/);
  assert.match(stopReason([], start - 61000, safe), /cap/);
  assert.match(stopReason([{ok:false,ms:1},{ok:false,ms:1}],start,safe), /Error/);
  assert.match(stopReason(Array.from({length:8},()=>({ok:true,ms:1600})), start, safe), /p95/);
});
test('10 percent loading regression guard rejects a known slowdown without treating tiny CLS as loading regression', () => {
  const report = (lcp, cls=0, long=0) => ({diagnostic:'',freshBrowserPerPair:true,
    rows:['cold','warm'].flatMap(cache=>[1,2,3].map(sample=>({route:'/aso',cache,sample,settledMs:1000,lcp,longMs:long,cls,identity:{modalVisibility:[]}}))),
    violations:[],groups:['cold','warm'].map(cache=>({route:'/aso',cache,samples:3,settledP50ms:1000,settledP95ms:1000,lcpP50ms:lcp,longTaskP50ms:long,maxCls:cls}))});
  assert.equal(comparisonReport(report(100),report(109,.001)).relativeRegression,false);
  assert.equal(comparisonReport(report(100),report(111)).relativeRegression,true);
  assert.equal(comparisonReport(report(100),report(100,0,65)).relativeRegression,true);
  assert.throws(()=>comparisonReport(report(100),{...report(100),freshBrowserPerPair:false}));
  const modalReport=report(100);modalReport.rows[0].identity.modalVisibility=[{kind:'changelog'}];
  assert.throws(()=>comparisonReport(report(100),modalReport),/Different visible modal/);
  assert.throws(()=>comparisonReport({...report(100),scenario:'first-entry'},{...report(100),scenario:'returning-user'}),/Different user entry/);
});
test('four concurrent in-memory version claims produce one winner and preserve raw amount', async () => {
  // Isolated ORM-level conflict check, not a claim about HTTP transaction concurrency.
  const { Sequelize, DataTypes } = require('sequelize');
  const db = new Sequelize({ dialect:'sqlite', storage:':memory:', logging:false });
  try {
    const Row = db.define('Claim', { version:{type:DataTypes.INTEGER,defaultValue:1}, amount:DataTypes.INTEGER, remark:DataTypes.STRING });
    await Row.sync(); const row = await Row.create({amount:95});
    const results = await Promise.all([0,1,2,3].map(i=>Row.update({version:2,remark:`contender-${i}`},{where:{id:row.id,version:1}})));
    assert.equal(results.reduce((sum,[n])=>sum+n,0),1);
    const latest = await Row.findByPk(row.id); assert.equal(latest.version,2); assert.equal(latest.amount,95);
    // Self-proof: removing the expected-version predicate lets every contender write.
    const unsafe = await Promise.all([0,1,2,3].map(i=>Row.update({remark:`unsafe-${i}`},{where:{id:row.id}})));
    assert.throws(()=>assert.equal(unsafe.reduce((sum,[n])=>sum+n,0),1));
  } finally { await db.close(); }
});
