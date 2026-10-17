// Read-only visual/interaction inventory; all browser traffic is restricted to the isolated stack.
const fs = require('fs'); const path = require('path'); const assert = require('node:assert/strict');
require('dotenv').config({ path: '/private/tmp/growth-verify/verify.env', override: true });
assert.equal(process.env.AUDIT_MODE, '1'); assert.equal(process.env.DB_STORAGE, '/private/tmp/growth-verify/verify.sqlite');
const puppeteer = require('puppeteer'); const { automationLaunchOptions } = require('../../src/utils/puppeteerRuntime');
const { User, sequelize } = require('../../src/models'); const { generateToken } = require('../../src/utils/jwt');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const mode = process.argv[2] || 'baseline';
const out = process.env.UI_PROOF_DIR || '/private/tmp/growth-ui1950-proof';
const routes = ['/', '/week', '/today', '/forecast', '/projects', '/kpis', '/monthly-tasks', '/achievements', '/weekly-reports', '/cps', '/aso', '/data-entry', '/departments', '/users', '/audit-logs', '/agent-admin'];
const tabs = {
  '/kpis': [['年度指标'], ['业务线业绩']],
  '/weekly-reports': [['历史周报']],
  '/cps': [['预测'], ['明细数据'], ['预警'], ['投流研究'], ['投流研究','投流日表'], ['投流研究','渠道记分卡'], ['投流研究','续费概览'], ['投流研究','客诉台账'], ['投流研究','支付通道'], ['投流研究','情报流'], ['字典管理']],
  '/aso': [['关键词明细'], ['关键词优化分析'], ['日报导入'], ['关键词覆盖'], ['关键词覆盖分析']],
  '/agent-admin': [['写入记录 / 回退'], ['Agent 绑定']],
};
async function clickTab(p, label) {
  const ok = await p.evaluate(label => { const tab = [...document.querySelectorAll('[role="tab"]')].find(e => e.textContent.trim() === label && e.getClientRects().length); tab?.click(); return !!tab; }, label);
  assert.ok(ok, `missing tab: ${label}`); await sleep(700);
}
async function inventory(p) {
  return p.evaluate(() => {
    const visible = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const clean = s => (s || '').replace(/\s+/g, ' ').trim();
    return {
      path: location.pathname + location.search,
      controls: [...document.querySelectorAll('main button, main a, main [role="tab"], main [role="button"]')].filter(visible).map(e => ({ tag:e.tagName, role:e.getAttribute('role'), label:clean(e.getAttribute('aria-label') || e.getAttribute('title') || e.textContent), disabled:e.disabled || e.getAttribute('aria-disabled') === 'true' })),
      fields: [...document.querySelectorAll('main input, main textarea, main select')].filter(visible).map(e => ({ tag:e.tagName, type:e.type, id:e.id, placeholder:e.placeholder || '', disabled:e.disabled })),
      headings: [...document.querySelectorAll('main h1,main h2,main .ant-table-thead th')].map(e => clean(e.textContent)),
      overflow: Math.max(0, document.documentElement.scrollWidth-document.documentElement.clientWidth),
      nodes: document.getElementsByTagName('*').length,
    };
  });
}
(async()=>{
  let b;
  const evidence = fs.existsSync(path.join(out,`${mode}.json`)) ? JSON.parse(fs.readFileSync(path.join(out,`${mode}.json`),'utf8')) : [];
  const existing = new Set(evidence.map(e=>e.key));
  const persist = () => fs.writeFileSync(path.join(out,`${mode}.json`),JSON.stringify(evidence,null,2));
  try {
    fs.mkdirSync(path.join(out, mode), {recursive:true});
    const a = await User.findOne({where:{username:'yuanbo',status:'active'}});
    const token = generateToken({id:a.id,username:a.username,role:a.role,dept_id:a.dept_id,token_version:a.token_version||0});
    b = await puppeteer.launch(await automationLaunchOptions(puppeteer,{headless:'new'}));
    const p = await b.newPage();
    let issues=[];
    p.on('pageerror',e=>issues.push(e.message));p.on('console',m=>{if(['warning','warn','error'].includes(m.type()))issues.push(m.text())});
    await p.evaluateOnNewDocument((token,u)=>{localStorage.setItem('token',token);localStorage.setItem('user',JSON.stringify(u));},token,{id:a.id,username:a.username,name:a.name,role:a.role,dept_id:a.dept_id});
    for(const theme of ['light','dark']) {
      await p.goto('http://localhost:3000/',{waitUntil:'networkidle2'});
      await p.evaluate(t=>localStorage.setItem('leobms_theme',t),theme);
      for(const width of [1440,1280,914]) {
        await p.setViewport({width,height:1000,deviceScaleFactor:1});
        for(const route of routes) {
          const key=route==='/'?'dashboard':route.slice(1);
          const baseKey=`${theme}-${width}-${key}`;
          if(existing.has(baseKey) && (width!==1440 || (tabs[route]||[]).every(c=>existing.has(`${baseKey}-${c.join('-')}`))))continue;
          issues=[];
          await p.goto('http://localhost:3000'+route,{waitUntil:'networkidle2'}); await sleep(600);
          await p.evaluate(()=>document.querySelectorAll('.ant-modal-close').forEach(e=>e.click()));
          await sleep(150);
          const item={key:`${theme}-${width}-${key}`,theme,width,route,...await inventory(p),issues:[...issues]};
          await p.screenshot({path:path.join(out,mode,`${item.key}.png`),fullPage:false});
          if(!existing.has(item.key)){evidence.push(item);existing.add(item.key);} persist();
          console.log(`${mode}: ${item.key} controls=${item.controls.length} overflow=${item.overflow} issues=${issues.length}`);
          if(width===1440) for(const chain of tabs[route]||[]) {
            if(existing.has(`${baseKey}-${chain.join('-')}`))continue;
            for(const name of chain) await clickTab(p,name);
            const child={key:`${theme}-${width}-${key}-${chain.join('-')}`,theme,width,route,tab:chain,...await inventory(p),issues:[...issues]};
            await p.screenshot({path:path.join(out,mode,`${child.key.replace(/[\/ ]/g,'_')}.png`),fullPage:false}); evidence.push(child);existing.add(child.key);persist();
          }
        }
      }
    }
    for(const route of ['/login','/register']) {
      const ctx=await b.createBrowserContext(); const p=await ctx.newPage(); await p.setViewport({width:1440,height:1000});
      await p.goto('http://localhost:3000'+route,{waitUntil:'networkidle2'}); await p.screenshot({path:path.join(out,mode,`${route.slice(1)}.png`)}); await ctx.close();
    }
    fs.writeFileSync(path.join(out,`${mode}.json`),JSON.stringify(evidence,null,2));
    console.log(`Saved ${evidence.length} viewport/state records`);
  } finally {if(b)await b.close();await sequelize.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
