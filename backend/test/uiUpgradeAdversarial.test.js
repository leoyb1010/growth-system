// UI release adversarial matrix. No production database, no network transport.
process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.AUDIT_MODE = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Op } = require('sequelize');
const auth = require('../src/middleware/auth');
const cps = require('../src/utils/cpsAccess');
const { sequelize } = require('../src/models');
const roles = ['admin', 'supervisor', 'dept_manager', 'dept_staff', 'cps_admin', 'cps_ops', 'cps_channel_user', 'cps_channel_viewer', 'aso_admin', 'aso_ops', 'aso_viewer'];
const permissions = ['dashboard.read','kpi.read','kpi.create','kpi.update','kpi.delete','project.read','project.create','project.quick_update','project.delete','cps.read','cps.write','cps.admin','cps.channel_upload','aso.read','aso.write','aso.admin'];
const response = () => ({ statusCode:200, status(v){this.statusCode=v;return this},json(body){this.body=body;return this} });
async function context(role, overlays={}) {
  const req={user:{id:9001,username:'synthetic-user',role,dept_id:1,cps_channel_id:99,cps_product_ids:'[101,102]',...overlays}};
  let passed=false;await auth.injectAccessContext(req,response(),()=>{passed=true});assert.ok(passed);return req;
}
test.after(()=>sequelize.close());
test('all 176 base/overlay roles agree between UI permission gates and backend enforcement', async()=>{
  const src=fs.readFileSync(path.resolve(__dirname,'../../frontend/src/permissions/ability.js'),'utf8');
  const ui=await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
  for(const role of roles) for(const cps_role of [null,'admin','ops','channel_user']) for(const aso_role of [null,'admin','ops','viewer']) {
    const req=await context(role,{cps_role,aso_role});
    for(const permission of permissions) {
      let passed=false;const res=response();auth.requirePermission(permission)(req,res,()=>{passed=true});
      assert.equal(ui.canUser(req.user,permission),passed,`${role}/${cps_role}/${aso_role}: ${permission}`);
      if(!passed)assert.equal(res.statusCode,403);
    }
  }
});
test('department role overlays cannot widen ordinary KPI/project data; all channel identities remain constrained',async()=>{
  for(const role of ['dept_manager','dept_staff']) for(const cps_role of [null,'admin','ops','channel_user']) {
    const req=await context(role,{cps_role});let passed=false;
    auth.applyDataScope('kpi')(req,response(),()=>{passed=true});
    assert.ok(passed);assert.equal(req.dataScope.where.dept_id,1);
  }
  for(const role of ['cps_channel_user','cps_channel_viewer','dept_staff']) {
    const req=await context(role,role==='dept_staff'?{cps_role:'channel_user'}:{});let passed=false;
    auth.applyDataScope('cps_metric')(req,response(),()=>{passed=true});assert.ok(passed);
    const effective=cps.mergeScopeWhere(req,{channel_id:999,product_id:999});
    assert.equal(effective.channel_id,99);assert.deepEqual(effective.product_id[Op.in],[101,102]);
    assert.throws(()=>cps.assertPayloadInScope(req,{channel_id:999,product_id:101}));
    assert.throws(()=>cps.assertPayloadInScope(req,{channel_id:99,product_id:999}));
    assert.equal(cps.canSeeCpsSensitive(req),false);
  }
});
test('missing channel and malformed product scope fail closed even when UI query is forged',async()=>{
  for(const overrides of [{cps_channel_id:null},{cps_product_ids:'invalid-json'},{cps_product_ids:'[0,101]'},{cps_product_ids:'{}'}]) {
    const req=await context('cps_channel_user',overrides);const res=response();let passed=false;
    auth.applyDataScope('cps_metric')(req,res,()=>{passed=true});
    assert.equal(passed,false,JSON.stringify(overrides));assert.equal(res.statusCode,403);
  }
  assert.throws(()=>cps.mergeScopeWhere({},{}),/数据范围未初始化/);
});
test('role-specific cost visibility and nested snapshot masking survive UI upgrade',async()=>{
  for(const role of roles) {
    const req=await context(role);assert.equal(cps.canSeeCpsSensitive(req),role==='admin',role);
  }
  for(const username of ['liuziting','suzehong'])assert.equal(cps.canSeeCpsSensitive(await context('dept_staff',{username})),true);
  const snapshot=cps.maskSnapshotPayload({payload_json:JSON.stringify({actual_count:561,spend_amount:50,items:[{boost_cost:5,our_share_rate:0.2}]})},false);
  const payload=JSON.parse(snapshot.payload_json);assert.equal(payload.actual_count,561);assert.equal(payload.spend_amount,null);assert.equal(payload.items[0].boost_cost,null);assert.equal(payload.items[0].our_share_rate,null);
});
test('adversarial matrix self-proof rejects a UI permission escalation and an unscoped channel query',async()=>{
  const req=await context('cps_channel_viewer');let passed=false;auth.requirePermission('cps.write')(req,response(),()=>{passed=true});
  assert.throws(()=>assert.equal(true,passed));
  auth.applyDataScope('cps_metric')(req,response(),()=>{});
  assert.throws(()=>assert.deepEqual({channel_id:999},cps.mergeScopeWhere(req,{channel_id:999})));
});
