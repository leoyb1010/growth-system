const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const vm=require('node:vm');const path=require('node:path');
const policy=require('../scripts/lib/audit-browser-policy');
test('frozen audit areas cannot be fetched or navigated even on isolated origins',()=>{
  for(const route of ['/private-domain','/high-intent','/archive','/api/archives','/api/%61rchive','/api/privateDomain','/api/projects?include_archived=true','/api/audit-logs?table_name=archives']) {
    assert.equal(policy.allowedReadOnlyRequest(`http://localhost:3000${route}`,'GET'),false,route);
    assert.throws(()=>policy.probePageUrl(route));
  }
  assert.equal(policy.allowedReadOnlyRequest('http://localhost:3000/api/projects?include_archived=false','GET'),true);
  assert.equal(policy.allowedReadOnlyRequest('http://localhost:3000/src/components/PrivateRoute.jsx','GET'),true,'Shared authentication is not a frozen business area');
  assert.equal(policy.allowedReadOnlyRequest('http://localhost:3000/@fs/private/tmp/growth-audit-cache/deps/react.js','GET'),true,'macOS private/tmp cache is not a business route');
});
test('missing, blocked or noisy probe evidence cannot pass',()=>{
  policy.assertProbeClean({blocked:[],console:[],pageErrors:[]});
  for(const value of [undefined,{}, {blocked:[{}],console:[],pageErrors:[]},{blocked:[],console:['warning'],pageErrors:[]},{blocked:[],console:[],pageErrors:['error']}])assert.throws(()=>policy.assertProbeClean(value));
});
test('read-only probe accepts isolated reads and the single calculated forecast POST only',()=>{
  assert.equal(policy.allowedReadOnlyRequest('http://localhost:3000/api/cps/metrics','GET'),true);
  assert.equal(policy.allowedReadOnlyRequest('http://127.0.0.1:58941/api/dashboard/forecast','POST'),true);
  for(const [url,method] of [['http://localhost:58931/api/changelog','GET'],['https://growth.leoyuan.top/','GET'],['http://localhost.evil.test:3000/','GET'],['http://user:secret@localhost:3000/','GET'],['http://localhost:3000/api/cps/metrics','PUT'],['http://localhost:3000/api/auth/login','POST'],['http://localhost:3000/api/dashboard/forecast','PATCH']]) assert.equal(policy.allowedReadOnlyRequest(url,method),false,`${method} ${url}`);
  assert.equal(policy.probePageUrl('/cps?tab=metrics'),'http://localhost:3000/cps?tab=metrics');
  assert.equal(policy.probeBaseOrigin('http://127.0.0.1:3000/'),'http://127.0.0.1:3000');
  for(const origin of ['http://localhost:58931','https://growth.leoyuan.top','http://localhost:3000/path','http://user:secret@localhost:3000'])assert.throws(()=>policy.probeBaseOrigin(origin));
  for(const route of ['//evil.test','https://evil.test','/\\evil.test'])assert.throws(()=>policy.probePageUrl(route));
  assert.equal(JSON.stringify(policy.requestSummary('http://localhost:3000/api/auth/refresh?token=secret','POST')).includes('secret'),false);
});
test('probe loads this worktree and closes its own browser on failed navigation',async()=>{
  let browserClosed=0,dbClosed=0;
  const page={setViewport:async()=>{},setRequestInterception:async()=>{},on:()=>{},evaluateOnNewDocument:async()=>{},goto:async()=>{throw Error('synthetic navigation failure');}};
  const browser={newPage:async()=>page,close:async()=>{browserClosed++;}};
  const module={exports:{}};
  const imports=[];
  const requireFake=name=>{
    imports.push(name);
    if(name==='puppeteer')return{launch:async()=>browser};
    if(name==='../../src/utils/puppeteerRuntime')return{automationLaunchOptions:()=>({})};
    if(name==='./audit-browser-policy')return policy;
    if(name==='dotenv')return{config:()=>{}};
    if(name==='../../src/models'||name==='/Users/leo/WorkBuddy/20260421163042/growth-system/backend/src/models')return{User:{findOne:async()=>({id:1,username:'synthetic',role:'admin'})},sequelize:{close:async()=>{dbClosed++;}}};
    if(name==='../../src/utils/jwt'||name==='/Users/leo/WorkBuddy/20260421163042/growth-system/backend/src/utils/jwt')return{generateToken:()=> 'synthetic'};
    throw Error(`Unexpected dependency ${name}`);
  };
  const source=process.env.AUDIT_PROBE_BASELINE?require('node:child_process').execFileSync('git',['show',`${process.env.AUDIT_PROBE_BASELINE}:backend/scripts/lib/probe.js`],{encoding:'utf8',cwd:path.resolve(__dirname,'../..')}):fs.readFileSync(path.resolve(__dirname,'../scripts/lib/probe.js'),'utf8');
  vm.runInNewContext(source,{module,require:requireFake,process:{env:{DB_STORAGE:'/private/tmp/growth-verify/verify.sqlite',AUDIT_MODE:'1'}},console,setTimeout});
  await assert.rejects(module.exports.open('/cps'),/synthetic navigation failure/);
  assert.equal(dbClosed,1);assert.equal(browserClosed,1);
  assert.equal(imports.some(name=>name.startsWith('/Users/')),false);
});
