// 探针公共库：登录注入 + 关掉引导弹窗（更新日志点×，POPO 邮箱点稍后）
const puppeteer=require('puppeteer');
const {automationLaunchOptions}=require('../../src/utils/puppeteerRuntime');
// as: 用哪个账号打开（默认超管）。不给这个参数时，验收只覆盖超管视角——
// 部门用户/渠道账号看到的是被数据域裁过的页面，空态与缺指标的分支跟超管完全不同。
module.exports.open=async function(url,{width=1440,height=1300,dpr=1.5,as=null}={}){
  process.env.DOTENV_PATH='/private/tmp/growth-verify/verify.env';
  require('dotenv').config({path:process.env.DOTENV_PATH,override:true});
  if(process.env.DB_STORAGE!=='/private/tmp/growth-verify/verify.sqlite'||process.env.AUDIT_MODE!=='1')throw new Error('probe: 必须使用 verify.sqlite 且 AUDIT_MODE=1');
  const {User,sequelize}=require('/Users/leo/WorkBuddy/20260421163042/growth-system/backend/src/models');
  const {generateToken}=require('/Users/leo/WorkBuddy/20260421163042/growth-system/backend/src/utils/jwt');
  const a=as ? await User.findOne({where:{username:as}}) : await User.findOne({where:{role:'admin'}});
  if(!a) throw new Error('probe: 找不到账号 '+as);
  const t=generateToken({id:a.id,username:a.username,role:a.role,dept_id:a.dept_id,token_version:a.token_version||0});
  const uj=JSON.stringify({id:a.id,username:a.username,name:a.name,role:a.role,dept_id:a.dept_id,cps_role:a.cps_role,aso_role:a.aso_role});
  await sequelize.close();
  const b=await puppeteer.launch(automationLaunchOptions(puppeteer,{headless:'new'}));
  const p=await b.newPage();await p.setViewport({width,height,deviceScaleFactor:dpr});
  p.on('pageerror',e=>console.log('  [pageerror]',String(e).slice(0,160)));
  await p.evaluateOnNewDocument((tk,u)=>{localStorage.setItem('token',tk);localStorage.setItem('user',u);},t,uj);
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const closeAll=async()=>{for(let i=0;i<3;i++){await p.evaluate(()=>{[...document.querySelectorAll('.ant-modal-wrap')].filter(w=>w.style.display!=='none').forEach(w=>{const later=[...w.querySelectorAll('button')].find(b=>b.innerText.includes('稍后'));(later||w.querySelector('.ant-modal-close'))?.click();});});await sleep(700);}};
  await p.goto('http://localhost:3000'+url,{waitUntil:'networkidle2',timeout:30000});await sleep(3000);await closeAll();
  return {b,p,sleep,closeAll};
};
