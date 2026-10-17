// Functional parity: real isolated UI writes + exact synthetic-record cleanup.
// Run only after the upgrade is complete. No production traffic or account mutations.
const fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
require('dotenv').config({path:'/private/tmp/growth-verify/verify.env',override:true});
assert.equal(process.env.DB_STORAGE,'/private/tmp/growth-verify/verify.sqlite');assert.equal(process.env.AUDIT_MODE,'1');
const m=require('../../src/models');const {Op}=require('sequelize');const {generateToken}=require('../../src/utils/jwt');
const puppeteer=require('puppeteer');const {automationLaunchOptions}=require('../../src/utils/puppeteerRuntime');
const OUT=process.env.UI_FUNCTION_PROOF_DIR||'/private/tmp/growth-ui1950-proof/function-parity';
const prefix=`UI1950-${Date.now()}`;const owned=new Map();const results=[];let browser,page,token,admin,report;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const mark=(name,id)=>{if(!owned.has(name))owned.set(name,new Set());owned.get(name).add(Number(id));return Number(id)};
const resourceModels={'projects':'Project','kpis':'Kpi','monthly-tasks':'MonthlyTask','achievements':'Achievement','performances':'Performance','weekly-reports':'WeeklyReport'};
function ownsPath(url,id){const parts=url.split('/');const model=parts[2]==='cps'&&parts[3]==='metrics'?'CpsDailyMetric':resourceModels[parts[2]];return !!model&&!!owned.get(model)?.has(Number(id));}
async function api(route,body,method='POST'){
  const multi=body instanceof FormData;
  const r=await fetch('http://127.0.0.1:58941/api'+route,{method,headers:{Authorization:`Bearer ${token}`,...(body&&!multi?{'Content-Type':'application/json'}:{})},body:body?(multi?body:JSON.stringify(body)):undefined});
  const data=await r.json();return {status:r.status,...data};
}
async function click(label,selector='button'){
  const ok=await page.evaluate((selector,label)=>{const e=[...document.querySelectorAll(selector)].find(e=>e.getClientRects().length&&e.textContent.replace(/\s/g,'')===label.replace(/\s/g,''));e?.click();return !!e;},selector,label);assert.ok(ok,`missing ${selector} ${label}`);
}
async function field(id,value){const selector=`.ant-modal-wrap:not([style*="display: none"]) #${id}`;await page.waitForSelector(selector,{visible:true});await page.focus(selector);await page.$eval(selector,e=>e.select());await page.keyboard.type(String(value));}
async function select(id,label){await page.click(`.ant-modal-wrap:not([style*="display: none"]) #${id}`);await sleep(150);await click(label,'.ant-select-item-option-content');}
async function submit(endpoint,method='POST'){
  const waited=page.waitForResponse(r=>new URL(r.url()).pathname==='/api'+endpoint&&r.request().method()===method,{timeout:20000});
  await click('确定','.ant-modal-footer button');const r=await waited;const body=await r.json();assert.equal(body.code,0,JSON.stringify(body));await sleep(450);return body.data;
}
async function nav(route){await page.goto('http://localhost:3000'+route,{waitUntil:'networkidle2',timeout:45000});await sleep(400);await page.evaluate(()=>document.querySelectorAll('.ant-modal-close').forEach(e=>e.click()));await sleep(100);}
async function rowButton(text,label){const ok=await page.evaluate((text,label)=>{const row=[...document.querySelectorAll('tr')].find(e=>e.textContent.includes(text));const button=row&&[...row.querySelectorAll('button')].find(b=>b.textContent.replace(/\s/g,'')===label);button?.click();return !!button;},text,label);assert.ok(ok,`missing row action ${text}/${label}`);await sleep(250);}
async function shot(name){await page.screenshot({path:path.join(OUT,name+'.png'),fullPage:false});}
async function stage(name,level,fn){if(process.env.UI_FUNCTION_ONLY&&!process.env.UI_FUNCTION_ONLY.split(',').includes(name))return;try{const proof=await fn();results.push({name,level,status:'passed',proof});console.log(`PASS ${level} ${name}`);}catch(e){results.push({name,level,status:'failed',error:e.stack});await shot(name+'-failure').catch(()=>{});console.error(`FAIL ${name}: ${e.message}`);}finally{fs.writeFileSync(path.join(OUT,'results.json'),JSON.stringify({prefix,results,owned:Object.fromEntries([...owned].map(([k,v])=>[k,[...v]]))},null,2));}}
async function uiCrud({route,button,fields,model,endpoint,editField,editValue,nameField}){
  const name=fields[nameField];await nav(route);await click(button);await sleep(200);
  if(model==='Performance')await select('dept_id','拓展组');
  for(const [id,value]of Object.entries(fields))await field(id,value);
  const created=await submit(endpoint);const id=mark(model,created.id);await shot(model+'-created');
  if(model==='MonthlyTask'||model==='Achievement'){const list=await page.evaluate(()=>[...document.querySelectorAll('main button')].some(e=>e.textContent.replace(/\s/g,'')==='列表'));if(list)await click('列表');}
  await rowButton(name,'编辑');await field(editField,editValue);await submit(`${endpoint}/${id}`,'PUT');
  const saved=await m[model].findByPk(id);assert.equal(String(saved[editField]),String(editValue));await shot(model+'-edited');
  await rowButton(name,'删除');const wait=page.waitForResponse(r=>new URL(r.url()).pathname===`/api${endpoint}/${id}`&&r.request().method()==='DELETE');
  await click('确定','.ant-popconfirm button');assert.equal((await (await wait).json()).code,0);assert.equal(await m[model].findByPk(id),null);
  return {id,created:'browser form',edited:'browser form + database readback',deleted:'browser confirmation + database readback'};
}
async function cleanup(){
  const ids=name=>[...(owned.get(name)||[])];
  const destroy=async(name,where)=>{if(m[name]&&where)await m[name].destroy({where,force:true});};
  if(ids('AsoProduct').length){
    for(const name of ['AsoDailyKeywordMetric','AsoKeyword'])for(const row of await m[name].findAll({where:{product_id:{[Op.in]:ids('AsoProduct')}},attributes:['id']}))mark(name,row.id);
    await destroy('AsoImportLog',{product_id:{[Op.in]:ids('AsoProduct')}});
  }
  await destroy('AsoImportLog',{file_name:prefix+'.csv'});
  if(ids('AsoDailyKeywordMetric').length)await destroy('AsoSnapshot',{record_type:'aso_daily_keyword_metric',record_id:{[Op.in]:ids('AsoDailyKeywordMetric')}});
  for(const [name,fk,owner]of [['CpsDailyMetricSnapshot','metric_id','CpsDailyMetric'],['AsoSnapshot','daily_metric_id','AsoDailyKeywordMetric']])if(ids(owner).length&&m[name]?.rawAttributes[fk])await destroy(name,{[fk]:{[Op.in]:ids(owner)}});
  if(ids('Project').length){for(const [name,field]of [['ProjectUpdateLog','project_id'],['ActionItem','source_id'],['RiskRegister','project_id']])if(m[name]?.rawAttributes[field])await destroy(name,{[field]:{[Op.in]:ids('Project')}});}
  for(const name of ['ActionItem','RiskRegister','MonthlyTask','Achievement','Performance','Kpi','CpsDailyMetric','CpsProduct','CpsChannel','AsoDailyKeywordMetric','AsoKeyword','AsoProduct','WeeklyReport','Project'])if(ids(name).length){
    await destroy('AuditLog',{table_name:m[name].getTableName(),record_id:{[Op.in]:ids(name)}});
    await destroy(name,{id:{[Op.in]:ids(name)}});
  }
}
(async()=>{fs.mkdirSync(OUT,{recursive:true});try{
  admin=await m.User.findOne({where:{username:'yuanbo',status:'active'}});assert.ok(admin);token=generateToken({id:admin.id,username:admin.username,role:admin.role,dept_id:admin.dept_id,token_version:admin.token_version||0});
  browser=await puppeteer.launch(await automationLaunchOptions(puppeteer,{headless:'new'}));page=await browser.newPage();await page.setViewport({width:1440,height:1100});
  const consoleIssues=[];page.on('pageerror',e=>consoleIssues.push(e.message));page.on('console',m=>{if(['error','warn','warning'].includes(m.type()))consoleIssues.push(m.text());});
  page.on('response',r=>{if(r.status()>=400)console.log(`HTTP ${r.status()} ${new URL(r.url()).pathname}`);});
  await page.evaluateOnNewDocument((tk,u)=>{localStorage.setItem('token',tk);localStorage.setItem('user',JSON.stringify(u));},token,{id:admin.id,username:admin.username,name:admin.name,role:admin.role,dept_id:admin.dept_id});
  await page.setRequestInterception(true);page.on('request',async r=>{try{
    const u=new URL(r.url());if(!['http:','https:'].includes(u.protocol))return r.continue();
    const block=()=>r.respond({status:403,contentType:'application/json',body:JSON.stringify({code:403,message:'验收阻断非测试请求'})});
    if(!['localhost','127.0.0.1'].includes(u.hostname)||!['3000','58941'].includes(u.port))return block();
    if(!u.pathname.startsWith('/api/'))return r.continue();
    if(r.method()==='GET'&&/\/archives/.test(u.pathname))return r.respond({status:200,contentType:'application/json',body:JSON.stringify({code:0,data:[]})});
    if(/\/(?:private|archives|high-intent|auth\/(?!me)|users\/)/.test(u.pathname))return block();
    if(r.method()!=='GET'&&u.pathname.startsWith('/api/notifications/'))return block();
    if(report&&['/api/weekly-reports/latest','/api/weekly-reports'].includes(u.pathname)){
      const current=await m.WeeklyReport.findByPk(report.id);const data=u.pathname.endsWith('latest')?{id:current.id,week_start:current.week_start,week_end:current.week_end,content:current.content_json}:[{id:current.id,week_start:current.week_start,week_end:current.week_end,generated_at:'2098-09-07 18:00'}];return r.respond({status:200,contentType:'application/json',body:JSON.stringify({code:0,data})});
    }
    if(r.method()==='POST'&&u.pathname==='/api/weekly-reports/generate'&&report){return r.respond({status:200,contentType:'application/json',body:JSON.stringify({code:0,data:{id:report.id,...report.content_json}})});}
    if(r.method()==='GET'&&['/api/projects','/api/kpis','/api/monthly-tasks','/api/achievements','/api/performances'].includes(u.pathname)){u.searchParams.set('dept_id','1');return r.continue({url:u.href});}
    if(!['GET','HEAD','OPTIONS'].includes(r.method())){
      const id=u.pathname.match(/\/(\d+)(?:\/|$)/)?.[1];
      const create=['/api/projects','/api/kpis','/api/kpis/annual','/api/performances','/api/monthly-tasks','/api/achievements','/api/aso/import/daily-metrics/preview','/api/aso/import/daily-metrics'];
      if(id&&!ownsPath(u.pathname,id))return block();if(!id&&!create.includes(u.pathname))return block();
      if(!id&&!u.pathname.startsWith('/api/aso/')&&!String(r.postData()).includes(prefix))return block();
    }
    return r.continue();
  }catch(e){consoleIssues.push('interceptor '+e.message);if(!r.isInterceptResolutionHandled())await r.abort();}});
  await stage('project-create-edit-relations','real-browser-and-api',async()=>{
    const name=prefix+'项目';await nav('/projects');await click('新增项目');await sleep(200);await select('type','其他');await field('name',name);await field('owner_name','UI 验收');await field('goal','合成项目目标');const created=await submit('/projects');mark('Project',created.id);
    const open=await page.evaluate(name=>{const e=[...document.querySelectorAll('.dl-row')].find(e=>e.textContent.includes(name));e?.click();return !!e;},name);assert.ok(open,'new project visible');await sleep(350);await shot('project-detail');await click('编辑','.ant-modal-wrap button');await field('goal','合成项目目标已编辑');await submit(`/projects/${created.id}`,'PUT');assert.equal((await m.Project.findByPk(created.id)).goal,'合成项目目标已编辑');
    const task=await api('/monthly-tasks',{dept_id:1,project_id:created.id,month:new Date().toISOString().slice(0,7),quarter:'Q3',owner_name:'UI 验收',category:'合成',task:prefix+'关联月度',status:'未启动'});assert.equal(task.code,0);mark('MonthlyTask',task.data.id);
    const action=await api('/action-items',{title:prefix+'行动',source_type:'project',source_id:created.id,owner_id:admin.id,priority:'medium'});assert.equal(action.code,0);mark('ActionItem',action.data.id);
    const risk=await api('/risk-register',{project_id:created.id,title:prefix+'风险',description:'合成测试',risk_level:'low',owner_id:admin.id});assert.equal(risk.code,0);mark('RiskRegister',risk.data.id);
    const relations=await api(`/projects/${created.id}/relations`,null,'GET');assert.equal(relations.code,0);assert.match(JSON.stringify(relations.data),new RegExp(String(task.data.id)));
    await nav('/projects');await page.evaluate(name=>[...document.querySelectorAll('.dl-row')].find(e=>e.textContent.includes(name))?.click(),name);await sleep(300);const tab=await page.evaluate(()=>[...document.querySelectorAll('[role="tab"]')].find(e=>e.textContent.startsWith('风险与行动'))?.textContent);assert.ok(tab);await click(tab,'[role="tab"]');await sleep(400);await shot('project-risks-actions');await click('删除','.ant-modal-wrap button');const deleting=page.waitForResponse(r=>new URL(r.url()).pathname===`/api/projects/${created.id}`&&r.request().method()==='DELETE');await click('删除','.ant-popconfirm button');assert.equal((await(await deleting).json()).code,0);assert.equal(await m.Project.findByPk(created.id),null);return {projectId:created.id,projectWrites:'UI create/edit/delete',relatedTaskRiskActionWrites:'API',detail:'UI'};
  });
  await stage('monthly-crud','real-browser',()=>uiCrud({route:'/monthly-tasks',button:'新增工作',fields:{owner_name:'UI 验收',category:'合成',task:prefix+'月度',goal:'目标'},model:'MonthlyTask',endpoint:'/monthly-tasks',editField:'goal',editValue:'编辑后的月度目标',nameField:'task'}));
  await stage('achievement-crud','real-browser',()=>uiCrud({route:'/achievements',button:'新增成果',fields:{owner_name:'UI 验收',achievement_type:'合成',project_name:prefix+'成果',description:'原说明'},model:'Achievement',endpoint:'/achievements',editField:'description',editValue:'编辑后的成果说明',nameField:'project_name'}));
  await stage('performance-crud','real-browser',()=>uiCrud({route:'/kpis?tab=performance',button:'新增业绩',fields:{business_type:prefix+'业务线',indicator:'合成指标',q3_target:'100',q3_actual:'60'},model:'Performance',endpoint:'/performances',editField:'q3_actual',editValue:'70',nameField:'business_type'}));
  await stage('annual-kpi-create','real-browser',async()=>{
    await nav('/kpis?tab=annual');await click('新增年度指标');await field('indicator_name',prefix+'年度');for(const q of ['q1','q2','q3','q4']){await field(q+'_target','100');await field(q+'_actual','60');}const data=await submit('/kpis/annual');const rows=await m.Kpi.findAll({where:{dept_id:1,indicator_name:prefix+'年度'}});assert.equal(rows.length,4);rows.forEach(r=>mark('Kpi',r.id));assert.ok(rows.every(r=>Number(r.target)===100));await shot('annual-kpi-created');
    const q3=rows.find(r=>r.quarter==='Q3');await nav('/kpis');const opened=await page.evaluate(name=>{const row=[...document.querySelectorAll('.kt-row')].find(e=>e.textContent.includes(name));row?.click();return !!row;},prefix+'年度');assert.ok(opened);await sleep(200);await click('编辑','.ant-modal-wrap button');await field('target','110');await submit(`/kpis/${q3.id}`,'PUT');assert.equal(Number((await m.Kpi.findByPk(q3.id)).target),110);await nav('/kpis?tab=annual');await shot('annual-kpi-edited');
    return {rows:rows.map(r=>r.id),responseShape:Object.keys(data||{}),edit:'Q3 edit via core KPI UI reflected in annual summary'};
  });
  await stage('kpi-quarter-save-refresh','real-browser-and-api',async()=>{
    const year=2097;assert.equal(await m.Kpi.count({where:{year,dept_id:1,indicator_name:'GMV',quarter:'Q3'}}),0,'fixture identity must be unused');const created=await api('/kpis',{dept_id:1,indicator_name:'GMV',quarter:'Q3',year,target:321,actual:123,unit:'万元'});assert.equal(created.code,0);mark('Kpi',created.data.id);
    await nav('/kpis');const input='.kpi-filter input.ant-input-number-input';await page.focus(input);await page.$eval(input,e=>e.select());await page.keyboard.type(String(year));await page.keyboard.press('Tab');await page.waitForFunction(()=>document.querySelector('.qc-cell:nth-child(3)')?.innerText.includes('321'));
    await page.$eval('.kt-row:not(.kt-row-sum)',e=>e.click());await sleep(250);await click('编辑','.ant-modal-wrap button');await field('target','654');await submit(`/kpis/${created.data.id}`,'PUT');await page.waitForFunction(()=>document.querySelector('.qc-cell:nth-child(3)')?.innerText.includes('654'));await shot('kpi-quarter-refreshed');await page.$eval('.kt-row:not(.kt-row-sum)',e=>e.click());await sleep(200);await click('删除','.ant-modal-wrap button');const deleted=page.waitForResponse(r=>new URL(r.url()).pathname===`/api/kpis/${created.data.id}`&&r.request().method()==='DELETE');await click('删除','.ant-popconfirm button');assert.equal((await(await deleted).json()).code,0);assert.equal(await m.Kpi.findByPk(created.data.id),null);return {id:created.data.id,oldTarget:321,newTarget:654,delete:'UI'};
  });
  await stage('cps-original-amount-version-flow-patch','real-api-and-browser-edit',async()=>{
    const ch=await api('/cps/channels',{code:prefix+'-ch',name:prefix+'渠道'});assert.equal(ch.code,0);mark('CpsChannel',ch.data.id);const pr=await api('/cps/products',{code:prefix+'-pr',name:prefix+'产品',unit_price:10});assert.equal(pr.code,0);mark('CpsProduct',pr.data.id);
    const base={stat_date:new Date().toISOString().slice(0,10),channel_id:ch.data.id,product_id:pr.data.id,new_sign_count:561,unit_price:10};const created=await api('/cps/metrics',{...base,actual_amount:5595});assert.equal(created.code,0);const id=mark('CpsDailyMetric',created.data.id);
    await nav('/cps?tab=metrics');await page.waitForSelector(`tr[data-row-key="${id}"]`);await page.click(`tr[data-row-key="${id}"] button[aria-label="编辑数据"]`);await sleep(300);assert.equal(await page.$eval('#stat_date',e=>e.disabled),true);await field('remark',prefix+'仅备注');await submit(`/cps/metrics/${id}`,'PUT');const saved=await m.CpsDailyMetric.findByPk(id);assert.equal(Number(saved.actual_amount),5595);assert.equal(saved.new_sign_count,561);
    assert.equal((await api(`/cps/metrics/${id}`,{...base,version:1},'PUT')).status,409);
    const patched=await api(`/cps/metrics/${id}/flow-dims`,{spend_amount:5,remark:'must not change',new_sign_count:0,actual_amount:0},'PATCH');assert.equal(patched.code,0);await saved.reload();assert.equal(saved.new_sign_count,561);assert.equal(Number(saved.actual_amount),5595);await shot('cps-preserved');return {id,actual_amount:5595,new_sign_count:561,staleStatus:409,patchPreserved:true};
  });
  await stage('aso-preview-atomic-ui-import','real-browser-and-api',async()=>{
    const p=await m.AsoProduct.create({name:prefix+'ASO',code:prefix+'-aso'});mark('AsoProduct',p.id);const date=new Date().toISOString().slice(0,10);const csv=`日期,产品编码,关键词,今日排名\n${date},${p.code},${prefix}-keyword,5`;
    const make=content=>{const f=new FormData();f.append('default_product_id',String(p.id));f.append('file',new Blob([content],{type:'text/csv'}),prefix+'.csv');return f;};const preview=await api('/aso/import/daily-metrics/preview',make(csv));assert.equal(preview.code,0);assert.equal(preview.data.can_commit,true);assert.equal(await m.AsoDailyKeywordMetric.count({where:{product_id:p.id}}),0);
    const invalid=csv+`\n${date},${p.code},,6`;const bad=await api('/aso/import/daily-metrics/preview',make(invalid));assert.equal(bad.data.can_commit,false);const rejected=await api('/aso/import/daily-metrics',make(invalid));assert.notEqual(rejected.code,0);assert.equal(await m.AsoDailyKeywordMetric.count({where:{product_id:p.id}}),0);
    const csvPath=path.join(OUT,prefix+'.csv');fs.writeFileSync(csvPath,csv);await nav('/aso?tab=daily');await page.click('main .ant-select-selector');await click(p.name,'.ant-select-item-option-content');const chooser=page.waitForFileChooser();const imported=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/aso/import/daily-metrics'&&r.request().method()==='POST',{timeout:30000});await click('选择文件并导入');await(await chooser).accept([csvPath]);assert.equal((await(await imported).json()).code,0);await sleep(500);
    const saved=await m.AsoDailyKeywordMetric.findAll({where:{product_id:p.id}});saved.forEach(r=>mark('AsoDailyKeywordMetric',r.id));const keywords=await m.AsoKeyword.findAll({where:{product_id:p.id}});keywords.forEach(r=>mark('AsoKeyword',r.id));assert.equal(saved.length,1);await shot('aso-import-success');return {product:p.id,previewNoWrites:true,invalidAtomic:true,validImport:'UI file chooser → preview → commit'};
  });
  await stage('weekly-report-edit-history-exports','real-browser-save-export-synthetic-content',async()=>{
    const content={week_start:'2098-09-01',week_end:'2098-09-07',generated_at:'2098-09-07 18:00',week_conclusion:prefix+'周报结论',content_rev:0,key_changes:[],kpi_summary:[],kpi_summary_grouped:{row1:[],row2:[],row3:[]},kpi_dept_summary:{time_progress:50,total_gmv:{actual:60,target:100,rate:60},departments:[]},project_progress:[],next_week_key_work:[],achievements:[],monthly_tasks:[]};
    report=await m.WeeklyReport.create({week_start:content.week_start,week_end:content.week_end,content_json:content,generated_at:new Date()});mark('WeeklyReport',report.id);
    const downloadDir=path.join(OUT,'downloads');fs.mkdirSync(downloadDir,{recursive:true});const client=await page.createCDPSession();await client.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:downloadDir});
    await nav('/weekly-reports');await click('编辑内容');await page.waitForSelector('iframe');const frame=await(await page.$('iframe')).contentFrame();await frame.waitForSelector('[contenteditable="true"]');const editor=await frame.$('[contenteditable="true"]');await editor.evaluate(e=>{e.focus();const range=document.createRange();range.selectNodeContents(e);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);});await page.keyboard.type(prefix+'编辑后周报');await page.keyboard.press('Enter');await sleep(400);const saveLabel=await page.evaluate(()=>[...document.querySelectorAll('main button')].find(e=>e.textContent.trim().startsWith('保存'))?.textContent);assert.ok(saveLabel,'save button after inline edit');const saving=page.waitForResponse(r=>new URL(r.url()).pathname===`/api/weekly-reports/${report.id}/content`&&r.request().method()==='PUT');await click(saveLabel);assert.equal((await(await saving).json()).code,0);await report.reload();assert.match(JSON.stringify(report.content_json),/编辑后周报/);await shot('report-saved');
    for(const label of ['导出 Markdown','导出 Word','导出图片']){const clicked=await page.evaluate(label=>{const b=[...document.querySelectorAll('main button')].find(e=>e.getClientRects().length&&e.textContent.trim().startsWith(label));b?.click();return !!b;},label);assert.ok(clicked,`export action ${label}`);await sleep(label.includes('图片')?4000:500);}
    const deadline=Date.now()+90000;while(Date.now()<deadline&&!fs.readdirSync(downloadDir).some(n=>n.endsWith('.png')))await sleep(1000);const files=fs.readdirSync(downloadDir);for(const ext of ['.md','.doc','.png'])assert.ok(files.some(n=>n.endsWith(ext)),`download ${ext}`);const png=fs.readFileSync(path.join(downloadDir,files.find(n=>n.endsWith('.png'))));assert.equal(png.subarray(1,4).toString(),'PNG');assert.ok(png.length>5000);
    await click('历史周报','[role="tab"]');await click('查看');await sleep(500);await shot('report-history');await page.evaluate(()=>document.querySelectorAll('.ant-modal-close').forEach(e=>e.click()));await click('当前周报','[role="tab"]');await click('生成周报');await click('确认生成','.ant-popconfirm button');await sleep(700);await shot('report-generation-synthetic');return {reportId:report.id,edit:'real UI + API',exports:files,generation:'UI lifecycle with intercepted synthetic response; no regeneration of existing report',history:'fixture-only list transport, actual by-id API'};
  });
  results.push({name:'console',level:'browser',status:consoleIssues.length?'failed':'passed',issues:consoleIssues});
}finally{try{await cleanup();results.push({name:'cleanup',status:'passed',scope:'only exact IDs created by this run'});}catch(e){results.push({name:'cleanup',status:'failed',error:e.stack});}if(browser)await browser.close();await m.sequelize.close();fs.writeFileSync(path.join(OUT,'results.json'),JSON.stringify({prefix,results,exclusions:['account changes/binding','real outbound notifications','production traffic','existing business-record writes'],owned:Object.fromEntries([...owned].map(([k,v])=>[k,[...v]]))},null,2));}
assert.equal(results.filter(r=>r.status==='failed').length,0,'see results.json');})().catch(e=>{console.error(e);process.exitCode=1});
