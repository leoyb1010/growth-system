const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const gmv = require('../src/utils/gmvComposition');
const rowsFor = (name='synthetic',actual=100,target=100,dept_id=900) => ['Q1','Q2','Q3','Q4'].map((quarter,id)=>({id,indicator_name:name,actual,target,dept_id,quarter,unit:'万元'}));
class Clock extends Date { constructor(...args) { super(...(args.length ? args : ['2026-09-20T04:00:00Z'])); } }
async function result(rows) {
  const mocks = {
    '../models': { Kpi: {findAll:async()=>rows}, Department:{findAll:async()=>[]} },
    '../utils/timeProgress':require('../src/utils/timeProgress'), '../utils/gmvComposition':gmv,
    '../utils/indicatorDirection':require('../src/utils/indicatorDirection'),
    '../utils/indicatorLifecycle':{excludeArchived:r=>r},
    '../utils/businessDate':require('../src/utils/businessDate'),
    './kpiHistoryService':{getKpiActualAsOfMap:async()=>null},
    './forecastAccuracyService':{getCalibration:async()=>null},
    './cpsForecastService':{getForecast:async()=>({insufficient_data:true})},
  };
  const module = {exports:{}};
  const source = process.env.FORECAST_REVIEW_BASELINE === '1'
    ? require('node:child_process').execFileSync('git',['show','HEAD:backend/src/services/dashboardForecastService.js'],{cwd:root,encoding:'utf8'})
    : fs.readFileSync(path.join(root,'backend/src/services/dashboardForecastService.js'),'utf8');
  vm.runInNewContext(source,{module,Date:Clock,console,require(id){if(!(id in mocks))throw Error(id);return mocks[id];}});
  return (await module.exports.getForecast({year:2025})).indicators[0];
}
for (const [name,a,t,status] of [['synthetic',100,100,'achieved'],['synthetic',90,100,'not_achieved'],['synthetic',0,0,'achieved'],['客诉率',1,2,'achieved'],['客诉率',2,2,'achieved'],['客诉率',3,2,'not_achieved']]) {
  test(`completed annual ${name} ${a}/${t} is ${status}, without probability`,async()=>{
    const r=await result(rowsFor(name,a,t));
    // 比率类（客诉率）季度值不可相加：全年结果是四个季度的均值（审计 R4 P1-6）；
    // 金额/单量类（synthetic，万元）仍按全年累计求和。
    const isRatio = /率|%|百分比/.test(name);
    const expected = isRatio ? a : a*4;
    assert.equal(r.achievement.full_year,null);
    assert.equal(r.annual_outcome.status,status);
    assert.equal(r.annual_outcome.actual,expected);
    assert.equal(r.annual_outcome.target,isRatio ? t : t*4);
    const h=r.horizons.find(h=>h.key==='full_year');
    assert.equal(h.p50,expected);assert.equal(h.p25,expected);assert.equal(h.p75,expected);
  });
}
test('ratio annual outcome averages quarters instead of summing them; totals still sum',async()=>{
  const ratioRows=['Q1','Q2','Q3','Q4'].map((quarter,id)=>({id,indicator_name:'客诉率',actual:id+1,target:2,dept_id:900,quarter,unit:'百分比'}));
  const ratio=await result(ratioRows);
  assert.equal(ratio.annual_outcome.actual,2.5,'(1+2+3+4)/4 = 2.5%，不是 10%');
  assert.equal(ratio.annual_outcome.target,2);
  assert.equal(ratio.annual_outcome.status,'not_achieved');
  const amountRows=['Q1','Q2','Q3','Q4'].map((quarter,id)=>({id,indicator_name:'synthetic',actual:id+1,target:2,dept_id:900,quarter,unit:'万元'}));
  const amount=await result(amountRows);
  assert.equal(amount.annual_outcome.actual,10,'金额类仍为全年累计求和');
  assert.equal(amount.annual_outcome.target,8);
});
test('missing, invalid, bool, duplicate and mixed units never become annual outcome',async()=>{
  const cases=[rowsFor().slice(1),[...rowsFor(),rowsFor()[0]],rowsFor().map((r,i)=>i===2?{...r,unit:'元'}:r)];
  for(const field of ['actual','target']) for(const value of [null,undefined,NaN,Infinity,'',false,true]) cases.push(rowsFor().map((r,i)=>i===2?{...r,[field]:value}:r));
  for(const rows of cases){ const r=await result(rows);assert.equal(r.annual_outcome.status,'unknown');assert.equal(r.annual_outcome.actual,null);assert.equal(r.achievement.full_year,null); }
});
test('partial contributor quarters cannot combine into a complete year',async()=>{
  const r=await result([...rowsFor().slice(0,2),...rowsFor('synthetic',100,100,901).slice(2)]);
  assert.equal(r.annual_outcome.status,'unknown');
});
test('company GMV requires canonical subjects including entirely absent subject',async()=>{
  const all=gmv.DEPT_TOTAL_INCLUDED_DEPT_IDS.flatMap(id=>rowsFor('GMV',100,100,id));
  assert.equal((await result(all)).annual_outcome.status,'achieved');
  assert.equal((await result(all.filter(r=>r.dept_id!==gmv.DEPT_TOTAL_INCLUDED_DEPT_IDS[0]))).annual_outcome.status,'unknown');
});
