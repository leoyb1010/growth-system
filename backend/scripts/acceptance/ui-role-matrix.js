// Read-only, isolated role regression probe. Never creates users or sends a mutation.
const fs=require('fs');const path=require('path');const assert=require('node:assert/strict');
require('dotenv').config({path:'/private/tmp/growth-verify/verify.env',override:true});
assert.equal(process.env.DB_STORAGE,'/private/tmp/growth-verify/verify.sqlite');assert.equal(process.env.AUDIT_MODE,'1');
const {Op}=require('sequelize');const {User,sequelize}=require('../../src/models');
const {generateToken}=require('../../src/utils/jwt');const auth=require('../../src/middleware/auth');const cpsAccess=require('../../src/utils/cpsAccess');
const puppeteer=require('puppeteer');const {automationLaunchOptions}=require('../../src/utils/puppeteerRuntime');
const out=process.env.UI_ROLE_PROOF_DIR||'/private/tmp/growth-ui1950-proof/role-matrix';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const cases=[
  {key:'admin',where:{role:'admin'},routes:['/kpis','/cps?tab=metrics','/aso?tab=daily']},
  {key:'supervisor',where:{role:'supervisor'},routes:['/kpis','/cps?tab=metrics','/aso?tab=daily']},
  {key:'department-manager',where:{role:'dept_manager',dept_id:1},routes:['/kpis','/aso?tab=daily']},
  {key:'department-member-cps',where:{role:'dept_staff',dept_id:1},routes:['/kpis','/cps?tab=metrics']},
  {key:'channel-viewer',where:{role:'cps_channel_viewer'},routes:['/cps']},
];
async function inspectPage(p){return p.evaluate(()=>{
  const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden';
  const clean=s=>(s||'').replace(/\s+/g,' ').trim();
  return {path:location.pathname+location.search,buttons:[...document.querySelectorAll('main button')].filter(visible).map(e=>({label:clean(e.getAttribute('aria-label')||e.textContent),disabled:e.disabled})),tabs:[...document.querySelectorAll('main [role="tab"]')].filter(visible).map(e=>clean(e.textContent)),columns:[...document.querySelectorAll('main th')].filter(visible).map(e=>clean(e.textContent)),overflow:Math.max(0,document.documentElement.scrollWidth-document.documentElement.clientWidth),errorBoundary:!!document.querySelector('.ant-result-error')};
});}
function assertMasked(data){
  if(Array.isArray(data)){data.forEach(assertMasked);return;}
  if(!data||typeof data!=='object')return;
  for(const [k,v] of Object.entries(data)){
    if(['spend_amount','boost_cost','our_share_rate','share_rate','fee_rate'].includes(k))assert.ok(v==null,`sensitive field ${k} leaked`);
    assertMasked(v);
  }
}
(async()=>{
  const evidence={startedAt:new Date().toISOString(),matrix:[],missingRoles:[],blocked:[],failures:[]};let browser;
  fs.mkdirSync(out,{recursive:true});
  const persist=()=>fs.writeFileSync(path.join(out,'result.json'),JSON.stringify(evidence,null,2));
  try{
    browser=await puppeteer.launch(await automationLaunchOptions(puppeteer,{headless:'new'}));
    for(const c of cases){
      if(process.env.UI_ROLE_ONLY&&c.key!==process.env.UI_ROLE_ONLY)continue;
      const user=await User.findOne({where:{...c.where,status:'active',must_change_password:false,[Op.or]:[{dept_id:null},{dept_id:{[Op.ne]:2}}]}});
      if(!user){evidence.missingRoles.push(c.key);continue;}
      const uj={id:user.id,username:user.username,name:user.name,role:user.role,dept_id:user.dept_id,cps_role:user.cps_role,aso_role:user.aso_role,cps_channel_id:user.cps_channel_id};
      const req={user:uj};await auth.injectAccessContext(req,{},()=>{});
      const token=generateToken({...uj,token_version:user.token_version||0});
      const roleEvidence={role:c.key,api:[],pages:[]};evidence.matrix.push(roleEvidence);
      for(const [endpoint,permission] of [['/cps/metrics?limit=1','cps.read'],['/aso/products','aso.read']]){
        const response=await fetch('http://localhost:58941/api'+endpoint,{headers:{Authorization:`Bearer ${token}`}});
        const allowed=req.access.permissions.includes(permission);assert.equal(response.status,allowed?200:403,`${c.key} ${endpoint}`);
        const body=await response.json();if(allowed&&endpoint.startsWith('/cps/')&&!cpsAccess.canSeeCpsSensitive(req))assertMasked(body.data);
        if(allowed&&req.access.cpsCountOnly){assert.ok(!JSON.stringify(body.data).match(/"(?:[^"]*(?:amount|price|revenue|income|gmv)[^"]*)"\s*:/i),'count-only response contains money key');}
        roleEvidence.api.push({endpoint,status:response.status,expected:allowed?200:403,masked:allowed&&endpoint.startsWith('/cps/')&&!cpsAccess.canSeeCpsSensitive(req)});
      }
      const context=await browser.createBrowserContext();const page=await context.newPage();let issues=[];
      page.on('response',r=>{if(r.status()>=400)console.log(`HTTP ${c.key} ${r.status()} ${new URL(r.url()).pathname}`);});
      try{
        await page.setRequestInterception(true);page.on('request',r=>{
          const u=new URL(r.url());
          if(!['http:','https:'].includes(u.protocol))return r.continue();
          if(!['localhost','127.0.0.1'].includes(u.hostname)||!['3000','58941'].includes(u.port)||!['GET','HEAD','OPTIONS'].includes(r.method())){
            evidence.blocked.push({role:c.key,method:r.method(),path:u.pathname});return r.respond({status:403,contentType:'application/json',body:JSON.stringify({code:403,message:'只读验收阻断写入'})});
          }
          return r.continue();
        });
        page.on('pageerror',e=>issues.push(e.message));page.on('console',m=>{if(['warn','warning','error'].includes(m.type()))issues.push(m.text());});
        await page.evaluateOnNewDocument((tk,u)=>{localStorage.setItem('token',tk);localStorage.setItem('user',JSON.stringify(u));},token,uj);
        for(const theme of ['light','dark'])for(const width of [1440,914])for(const route of c.routes){
          issues=[];await page.setViewport({width,height:1000,deviceScaleFactor:1});
          await page.goto('http://localhost:3000'+route,{waitUntil:'networkidle2',timeout:45000});
          const changeTheme=await page.evaluate(t=>{const changed=localStorage.getItem('leobms_theme')!==t;localStorage.setItem('leobms_theme',t);return changed;},theme);
          if(changeTheme)await page.reload({waitUntil:'networkidle2',timeout:45000});
          await sleep(600);
          await page.evaluate(()=>document.querySelectorAll('.ant-modal-close').forEach(e=>e.click()));await sleep(250);
          const state=await inspectPage(page);const key=`${c.key}-${theme}-${width}-${route.replace(/[^a-z0-9]/gi,'_')}`;
          state.key=key;state.theme=theme;state.width=width;state.issues=[...issues];roleEvidence.pages.push(state);
          await page.screenshot({path:path.join(out,key+'.png'),fullPage:false});
          if(state.overflow>1)evidence.failures.push(`${key}: overflow ${state.overflow}`);
          if(state.errorBoundary)evidence.failures.push(`${key}: error boundary`);
          if(issues.length)evidence.failures.push(`${key}: ${issues.join('; ')}`);
          if(req.access.cpsCountOnly){assert.equal(state.tabs.length,0);assert.ok(!state.columns.some(x=>/金额|单价|消耗|成本/.test(x)));assert.ok(!state.buttons.some(x=>/导入|导出|新增|保存/.test(x.label)));}
          if(route.includes('daily')&&!req.access.permissions.includes('aso.write'))assert.ok(!state.buttons.some(x=>/选择文件|导入日报/.test(x.label)));
          console.log(`${key}: ${state.buttons.length} buttons, ${state.tabs.length} tabs, ${issues.length} issues`);persist();
        }
      }finally{await context.close();}
    }
    evidence.completedAt=new Date().toISOString();persist();assert.equal(evidence.failures.length,0,JSON.stringify(evidence.failures));
  }finally{persist();if(browser)await browser.close();await sequelize.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
