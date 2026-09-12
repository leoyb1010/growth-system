const test=require('node:test'); const assert=require('node:assert/strict');
const fs=require('node:fs'); const vm=require('node:vm'); const path=require('node:path');
const policy=require('../scripts/lib/audit-browser-policy');
const source=process.env.AUDIT_PERF_BASELINE?require('node:child_process').execFileSync('git',['show',`${process.env.AUDIT_PERF_BASELINE}:backend/scripts/perf-budget.js`],{cwd:path.resolve(__dirname,'../..'),encoding:'utf8'}):fs.readFileSync(path.resolve(__dirname,'../scripts/perf-budget.js'),'utf8');
async function execute({env={},wire=400*1024,long=0,app=true,encoding='gzip',blocked=false}={}) {
  const urls=[]; let current='/',closed=0,opened=0;
  const html='<script type="module" src="/assets/entry.js"></script>';
  const body='x'.repeat(900000);
  const page={evaluateOnNewDocument:async()=>{},goto:async raw=>{current=new URL(raw).pathname;},evaluate:async()=>({nodes:100,cls:0,long,pathname:current,app})};
  const fakeProcess={env};
  const safeRequire=name=>{
    if(name==='./lib/probe') return{open:async()=>{opened++;return{b:{close:async()=>{closed++;}},p:page,sleep:async()=>{},traffic:{blocked:blocked?[{}]:[],console:[],pageErrors:[]}};}};
    if(name==='./lib/audit-browser-policy')return policy;
    if(name==='./ui-upgrade-stress')return{readOnlyGet:async raw=>{urls.push(raw);return{ok:true,encoding,bytes:wire,body:raw.endsWith('/')?html:body};}};
    if(['node:assert/strict','fs','path'].includes(name))return require(name);
    throw Error(`Unexpected dependency ${name}`);
  };
  const context={require:safeRequire,process:fakeProcess,Buffer,URL,Date,console:{log:()=>{},error:()=>{}},fetch:async raw=>{
    urls.push(raw);return{ok:true,text:async()=>html,headers:{get:()=>null},arrayBuffer:async()=>new Uint8Array(900000).buffer};
  }};
  await vm.runInNewContext(source,context);
  return{urls,closed,opened,exitCode:fakeProcess.exitCode||0};
}
test('perf budget uses isolated compiled source only and closes its browser',async()=>{
  const result=await execute();
  assert.equal(result.exitCode,0); assert.equal(result.closed,1);
  assert.ok(result.urls.length>=2);
  assert.ok(result.urls.every(raw=>new URL(raw).origin==='http://localhost:3000'));
});
test('perf budget rejects production override before opening a browser',async()=>{
  const result=await execute({env:{PROD_ORIGIN:'http://localhost:58931'}});
  assert.equal(result.exitCode,1); assert.equal(result.opened,0); assert.equal(result.urls.length,0);
});
test('wire bytes, absent compression, absent app, blocked requests and over-budget work cannot report success',async()=>{
  for(const options of [{wire:500*1024},{encoding:'identity'},{app:false},{blocked:true},{long:801}]) {
    const result=await execute(options);
    assert.equal(result.exitCode,1,JSON.stringify(options)); assert.equal(result.closed,1);
  }
});
