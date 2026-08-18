const puppeteer=require('puppeteer');
process.env.DOTENV_PATH='/private/tmp/growth-verify/verify.env';
require('dotenv').config({path:process.env.DOTENV_PATH,override:true});
(async()=>{
try{
const {User,sequelize}=require('./src/models');
const {generateToken}=require('./src/utils/jwt');
const a=await User.findOne({where:{role:'admin'}});
const t=generateToken({id:a.id,username:a.username,role:a.role,dept_id:a.dept_id,token_version:a.token_version||0});
const uj=JSON.stringify({id:a.id,username:a.username,name:a.name,role:a.role,dept_id:a.dept_id});
await sequelize.close();
const b=await puppeteer.launch({headless:'new',executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
const p=await b.newPage();
await p.setViewport({width:1440,height:1050,deviceScaleFactor:2});
await p.evaluateOnNewDocument((tk,u)=>{localStorage.setItem('token',tk);localStorage.setItem('user',u);},t,uj);
await p.goto('http://localhost:3000/projects',{waitUntil:'networkidle2'});
await new Promise(r=>setTimeout(r,2200));
for(let i=0;i<4;i++){await p.evaluate(()=>{document.querySelectorAll('.ant-modal-close').forEach(x=>x.click());});await new Promise(r=>setTimeout(r,300));}
await p.screenshot({path:'/private/tmp/growth-verify/shots/proj-list.png',clip:{x:280,y:46,width:1160,height:560}});
await p.evaluate(()=>document.querySelector('.pfb-all')?.click());
await new Promise(r=>setTimeout(r,1500));
const m=await p.$('.ant-modal-content');
if(m){await m.screenshot({path:'/private/tmp/growth-verify/shots/proj-all.png'});console.log('both ok');}
else console.log('list ok, modal missing');
await b.close();
}catch(e){console.log('ERR',e.message);}
})();
