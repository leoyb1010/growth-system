// Owned temporary database/server only. No production URL, account or credentials.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const assert=require('node:assert/strict');const {spawn}=require('node:child_process');const {once}=require('node:events');
const root=path.resolve(__dirname,'../../..'),build=path.resolve(process.argv[2]||'/private/tmp/growth-history-preview-20261008');
assert.ok(fs.existsSync(path.join(build,'index.html')));
const work=fs.mkdtempSync(path.join(os.tmpdir(),'growth-history-smoke-')),evidence=path.join(root,'audit-evidence/history-periods');fs.mkdirSync(evidence,{recursive:true});
const env={PATH:process.env.PATH,HOME:process.env.HOME,TZ:'Asia/Shanghai',NODE_ENV:'test',AUDIT_MODE:'1',DB_DIALECT:'sqlite',DB_STORAGE:path.join(work,'synthetic.sqlite'),DOTENV_PATH:path.join(work,'empty.env'),JWT_SECRET:'synthetic-history-browser-no-production-secret',FRONTEND_BUILD_PATH:build,BIND_HOST:'127.0.0.1'};
Object.assign(process.env,env);
const m=require('../../src/models');const {periodAt}=require('../../src/utils/projectPeriod');
const now=new Date(),current=periodAt(now),previous=periodAt(new Date(current.year,(Number(current.quarter[1])-1)*3-1,15)),olderYear=previous.year-1;
const emptyQuarter=['Q1','Q2','Q3','Q4'].find(q=>q!==previous.quarter&&q!==current.quarter);
let browser,server,page;const findings=[];
async function clickText(text,selector='button') {for(const el of await page.$$(selector))if(await el.evaluate((e,t)=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&e.innerText.replace(/\s/g,'')===t,text.replace(/\s/g,''))){await el.click();return;}throw Error('Missing visible control '+text);}
async function quarter(q){await page.click('.reporting-period-picker .ant-select');await page.locator(`.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option[title="${q}"]`).click();}
async function year(y){
 const input=await page.$('input[aria-label="年份"]');assert.ok(input);await input.focus();
 // CDP on macOS does not execute native Cmd+A editing commands reliably.
 // Move the caret and clear through actual key events, proving the field is empty.
 for(let i=0;i<10;i++)await input.press('ArrowRight');
 for(let i=0;i<10;i++)await input.press('Backspace');
 assert.equal(await input.evaluate(el=>el.value),'');
 await input.type(String(y),{delay:50});
 const typed=await input.evaluate(el=>el.value);console.log('YEAR_INPUT',JSON.stringify({expected:y,typed}));assert.equal(typed,String(y));
 await input.press('Tab');
}
async function waitDashboard(action,y,q,mode,amount){
 console.log('PERIOD_REQUEST',y,q,mode,amount);
 const pending=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname==='/api/dashboard'&&u.searchParams.get('year')===String(y)&&u.searchParams.get('quarter')===q&&u.searchParams.get('mode')===mode;});
 pending.catch(()=>{}); // An input assertion can fail before we await the response.
 await action();const data=(await(await pending).json()).data;
 assert.equal(data.selected_year,y);assert.equal(data.selected_quarter,q);assert.equal(data.kpi_cards.total_gmv_actual,amount);
 await page.waitForFunction(({y,q,mode})=>{const t=document.querySelector('.app-main')?.innerText||'';return t.includes(`${y}年 ${mode==='year'?'全年累计':q+' 季度'}`)&&!t.includes('仍显示上次成功加载');},{},{y,q,mode});
 if(amount>0)await page.waitForFunction(value=>document.querySelector('.ck-hero-val')?.textContent.replace(/,/g,'')===String(value),{},amount);
 return data;
}
async function main(){
 await m.sequelize.sync({force:true});await m.Department.create({id:1,name:'合成历史部门',type:'team'});
 await m.User.create({id:1,username:'history-smoke',name:'合成负责人',role:'admin',email:'synthetic@example.invalid',password_hash:await require('bcryptjs').hash('SyntheticHistory123',10)});
 for(const [period,actual] of [[current,444],[previous,333],[{year:olderYear,quarter:previous.quarter},222]])await m.Kpi.create({dept_id:1,indicator_name:'GMV',...period,target:1000,actual});
 const base={dept_id:1,type:'其他',owner_name:'合成负责人',owner_user_id:1,creator_id:1};
 await m.Project.create({...base,...previous,name:'当前承接项目',status:'进行中'});
 await m.Project.create({...base,quarter:previous.quarter,year:olderYear,name:'往年已完成项目',status:'完成'});
 for(const year of [current.year,olderYear])await m.Achievement.create({dept_id:1,year,quarter:previous.quarter,owner_name:'合成负责人',achievement_type:'其他',project_name:`${year}年合成成果`});
 await m.sequelize.close();
 const reservation=net.createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');const port=reservation.address().port;await new Promise(r=>reservation.close(r));const origin=`http://127.0.0.1:${port}`;
 const log=fs.createWriteStream(path.join(evidence,'browser-server.log'));server=spawn(process.execPath,['src/app.js'],{cwd:path.join(root,'backend'),env:{...env,PORT:String(port)},stdio:['ignore','pipe','pipe']});server.stdout.pipe(log);server.stderr.pipe(log);
 for(let i=0;;i++){if(server.exitCode!==null)throw Error('Synthetic server exited');try{if((await fetch(origin+'/health')).ok)break;}catch{}if(i>120)throw Error('Health timeout');await new Promise(r=>setTimeout(r,250));}
 const puppeteer=require('puppeteer');browser=await puppeteer.launch(await require('../../src/utils/puppeteerRuntime').automationLaunchOptions(puppeteer,{headless:true}));page=await browser.newPage();
 const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.setViewport({width:1440,height:1000});await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
 await page.setRequestInterception(true);page.on('request',r=>r.url().startsWith(origin+'/')||/^(data|blob):/.test(r.url())?r.continue():r.abort());
 await page.goto(origin+'/login',{waitUntil:'networkidle0'});await page.type('input[placeholder="请输入用户名"]','history-smoke');await page.type('input[placeholder="请输入密码"]','SyntheticHistory123');await page.click('button[type=submit]');await page.waitForFunction(()=>!location.pathname.includes('/login'));
 await page.goto(origin+'/',{waitUntil:'networkidle0'});for(const modal of await page.$$('.ant-modal'))if(await modal.evaluate(e=>e.getBoundingClientRect().height>0)){const close=await modal.$('.ant-modal-close');if(close)await close.click();}
 await page.waitForSelector('.reporting-period-picker');await page.waitForFunction(()=>document.querySelector('.ck-hero-val')?.textContent==='444');
 await page.screenshot({path:path.join(evidence,'home-current.png'),fullPage:true});
 await waitDashboard(()=>quarter(previous.quarter),previous.year,previous.quarter,'quarter',333);
 assert.equal(await page.$('.ck-hero-settle'),null,'historical view must not show current forecast');
 assert.equal(await page.$('.ck-delta'),null,'late-period corrections must not be labelled weekly growth');
 assert.ok(await page.$eval('.app-main',e=>e.innerText.includes('当前风险')));
 findings.push('current → prior quarter selects real data and hides current forecast while current work remains labelled');
 await waitDashboard(()=>year(olderYear),olderYear,previous.quarter,'quarter',222);
 await page.reload({waitUntil:'networkidle0'});await page.waitForFunction(()=>document.querySelector('.ck-hero-val')?.textContent==='222');
 assert.equal(new URL(page.url()).searchParams.get('year'),String(olderYear));
 findings.push('cross-year selection and reload preserve the selected period');
 const empty=await waitDashboard(()=>quarter(emptyQuarter),olderYear,emptyQuarter,'quarter',0);assert.equal(empty.has_period_data,false);assert.equal(empty.quarter_fallback,false);
 await page.waitForFunction(()=>document.querySelector('.app-main')?.innerText.includes('暂无指标记录'));
 await page.goBack({waitUntil:'networkidle0'});await page.waitForFunction(()=>document.querySelector('.ck-hero-val')?.textContent==='222');
 findings.push('empty period stays empty; browser Back restores prior selection and data');
 for(const width of [1440,1024,768,390,320]){
  await page.setViewport({width,height:1000});await page.screenshot({path:path.join(evidence,`home-history-${width}.png`),fullPage:true});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
  const controls=await page.$$eval('.reporting-period-picker > .ant-space-item',els=>els.map(e=>{const r=e.getBoundingClientRect();return{left:r.left,right:r.right,width:r.width,height:r.height};}));
  assert.equal(controls.length,4);assert.ok(controls.every(c=>c.width>10&&c.height>10&&c.left>=-2&&c.right<=width+2),JSON.stringify({width,controls}));
 }
 await page.setViewport({width:1440,height:1000});
 await waitDashboard(()=>clickText('回到当前季度'),current.year,current.quarter,'quarter',444);
 await waitDashboard(()=>clickText('全年累计','.ant-segmented-item-label'),current.year,current.quarter,'year',current.year===previous.year?777:444);
 assert.ok(await page.$('.reporting-period-picker .ant-select-disabled'));
 await waitDashboard(()=>clickText('季度','.ant-segmented-item-label'),current.year,current.quarter,'quarter',444);
 findings.push('return-current, full-year and quarter modes use the same year and correct aggregates');
 await page.goto(origin+'/projects',{waitUntil:'networkidle0'});await year(olderYear);await quarter(previous.quarter);await page.waitForFunction(()=>document.querySelector('.dl')?.innerText.includes('往年已完成项目'));
 assert.equal(await page.$eval('.dl',e=>e.innerText.includes('当前承接项目')),false);
 await page.goto(origin+'/achievements',{waitUntil:'networkidle0'});await year(olderYear);await page.waitForFunction(y=>document.querySelector('.app-main')?.innerText.includes(`${y}年合成成果`),{},olderYear);
 assert.equal(await page.$eval('.app-main',(e,y)=>e.innerText.includes(`${y}年合成成果`),current.year),false);
 findings.push('project and achievement year selectors retrieve prior-year records without current-year leakage');
 assert.deepEqual(errors,[]);fs.writeFileSync(path.join(evidence,'browser-results.json'),JSON.stringify({synthetic:true,current,previous,olderYear,viewports:[1440,1024,768,390,320],findings,pageErrors:errors},null,2));console.log('PASS: history quarter/year selection, real data, reload/back, empty, current work, year-only lists, responsive rendering');
}
main().catch(async error=>{console.error(error);if(page){await page.screenshot({path:path.join(evidence,'failure.png'),fullPage:true}).catch(()=>{});console.error(await page.evaluate(()=>document.body.innerText).catch(()=>''));}process.exitCode=1;}).finally(async()=>{if(browser)await browser.close();if(server&&server.exitCode===null){server.kill('SIGTERM');await once(server,'exit');}await m.sequelize.close().catch(()=>{});fs.rmSync(work,{recursive:true,force:true});});
