process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
const test = require('node:test');
const assert = require('node:assert/strict');
const auth = require('../src/middleware/auth');
const controller = require('../src/controllers/cpsController');
const forecast = require('../src/services/cpsForecastService');
const res = () => ({statusCode:200,status(value){this.statusCode=value;return this;},json(value){this.body=value;return this;}});
test('specialist-only primary roles remain denied dashboard/project APIs under unchanged permissions', async () => {
 for (const role of ['cps_admin','cps_ops','cps_channel_user','cps_channel_viewer','aso_admin','aso_ops','aso_viewer']) {
  const req={user:{id:11,username:'audit-only',role,roleLevel:2,cps_channel_id:12,cps_product_ids:'[2,3]'}};
  await auth.injectAccessContext(req,res(),()=>{});
  for (const permission of ['dashboard.read','project.read']) {
   const output=res(); let next=false; auth.requirePermission(permission)(req,output,()=>{next=true;});
   assert.equal(next,false,role+':'+permission); assert.equal(output.statusCode,403);
  }
 }
});
test('tampered channel/product URL is forced to authenticated channel and product scope before CPS prediction', async t => {
 const req={query:{channel_ids:'999,1000',product_ids:'888'},user:{id:12,username:'audit-channel',role:'cps_channel_user',roleLevel:2,cps_channel_id:12,cps_product_ids:'[2,3]'}};
 let injected=false; await auth.injectAccessContext(req,res(),()=>{injected=true;});assert.equal(injected,true);
 let scoped=false;auth.applyDataScope('cps_metric')(req,res(),()=>{scoped=true;});assert.equal(scoped,true);
 const original=forecast.getForecast;let received;t.after(()=>{forecast.getForecast=original;});
 forecast.getForecast=async params=>{received=params;return{insufficient_data:true};};
 const output=res();await controller.getForecast(req,output);
 assert.equal(output.body.code,0);assert.equal(received.channel_ids,'12');assert.equal(received.product_ids,'2,3');
});
