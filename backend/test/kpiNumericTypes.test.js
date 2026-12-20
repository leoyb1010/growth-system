const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');
const {Sequelize,DataTypes,Op}=require('sequelize');
const sequelize=new Sequelize({dialect:'sqlite',storage:':memory:',logging:false});
const Department=sequelize.define('Department',{name:DataTypes.STRING});
const Kpi=sequelize.define('Kpi',{dept_id:DataTypes.INTEGER,quarter:DataTypes.STRING,year:DataTypes.INTEGER,indicator_name:DataTypes.STRING,target:DataTypes.FLOAT,actual:DataTypes.FLOAT,unit:DataTypes.STRING},{createdAt:'created_at',updatedAt:'updated_at'});
Kpi.belongsTo(Department,{foreignKey:'dept_id'});
const root=path.resolve(__dirname,'../..');
const mocks={ '../utils/scopeWhere':require('../src/utils/scopeWhere'), '../models':{sequelize,Kpi,Department},sequelize:{Op},'../utils/response':require('../src/utils/response'),
 '../services/auditLogService':{logAudit:async()=>{}},'../services/archiveCheckService':{checkArchived:async()=>false,isArchived:async()=>false},
 '../utils/timeProgress':require('../src/utils/timeProgress'),'../utils/indicatorDirection':require('../src/utils/indicatorDirection'),
 '../utils/gmvComposition':require('../src/utils/gmvComposition'),'../services/kpiHistoryService':{getKpiWeeklyDeltas:async()=>new Map()},
 '../services/forecastSnapshotService':{scheduleSnapshotRebuild:()=>false},moment:require('moment'),
 '../utils/writeTx':{writeTx:(fn,o)=>typeof fn==='function'?sequelize.transaction(o||{},fn):sequelize.transaction(fn||{})}}; // M3：控制器改走 writeTx，沙箱里绑到本测试的 sequelize
const moduleBox={exports:{}};
const src=process.env.KPI_NUMERIC_BASELINE==='1'?require('node:child_process').execFileSync('git',['show','HEAD:backend/src/controllers/kpiController.js'],{cwd:root,encoding:'utf8'}):fs.readFileSync(path.join(root,'backend/src/controllers/kpiController.js'),'utf8');
vm.runInNewContext(src,{module:moduleBox,console,process,Date,require(id){if(!(id in mocks))throw Error(`Unexpected dependency ${id}`);return mocks[id];}});
const api=moduleBox.exports;
const response=()=>({body:null,statusCode:200,status(n){this.statusCode=n;return this;},json(v){this.body=v;return this;}});
let dept;let n=0;
const body=()=>({dept_id:dept.id,quarter:'Q3',year:2026,indicator_name:`synthetic-${n++}`,target:100,actual:50,unit:'万元'});
const req=b=>({body:b,user:{id:900,name:'synthetic'},params:{}});
test.before(async()=>{await sequelize.sync({force:true});dept=await Department.create({name:'synthetic'});});
test.after(async()=>{await sequelize.close();});
test('create rejects bool/array/object numeric inputs without database writes',async()=>{
 for(const field of ['target','actual','year'])for(const value of [true,false,[],[2026],{}]){
  const before=await Kpi.count();const res=response();await api.createKpi(req({...body(),[field]:value}),res);
  assert.notEqual(res.body.code,0,`${field}=${JSON.stringify(value)}`);assert.equal(await Kpi.count(),before);
 }
});
test('update rejects invalid JSON types and preserves original row',async()=>{
 const row=await Kpi.create(body());
 for(const field of ['target','actual','year'])for(const value of [true,false,[],[2026],{}]){
  await row.reload();const old=row.toJSON();const res=response();const r=req({[field]:value,updated_at:row.updated_at});r.params.id=row.id;await api.updateKpi(r,res);
  assert.notEqual(res.body.code,0,`${field}=${JSON.stringify(value)}`);await row.reload();assert.equal(row.target,old.target);assert.equal(row.actual,old.actual);assert.equal(row.year,old.year);
 }
});
test('annual batch rejects invalid amounts and year with no partial rows',async()=>{
 for(const field of ['target','actual','year'])for(const value of [true,false,[],[2026],{}]){
  const b=body();b.quarters=[{quarter:'Q1',target:100,actual:0},{quarter:'Q2',target:100,actual:0}];
  if(field==='year')b.year=value;else b.quarters[1][field]=value;
  const before=await Kpi.count();const res=response();await api.createAnnualKpis(req(b),res);assert.notEqual(res.body.code,0);assert.equal(await Kpi.count(),before);
 }
});
test('numeric/string/zero and optional create/annual null-empty protocols are preserved',async()=>{
 for(const value of [0,'0',12.5,'12.5',null,'']){const res=response();await api.createKpi(req({...body(),actual:value}),res);assert.equal(res.body.code,0);}
 const b=body();b.year='2026';b.quarters=[{quarter:'Q1',target:'0',actual:null},{quarter:'Q2',target:null,actual:9},{quarter:'Q3',target:'',actual:9},{quarter:'Q4',target:'100',actual:''}];
 const res=response();await api.createAnnualKpis(req(b),res);assert.equal(res.body.code,0);const rows=await Kpi.findAll({where:{indicator_name:b.indicator_name}});assert.equal(rows.length,2);assert.ok(rows.every(r=>r.actual===0));
 const row=await Kpi.create(body());const r=req({actual:'0',updated_at:row.updated_at});r.params.id=row.id;const updated=response();await api.updateKpi(r,updated);assert.equal(updated.body.code,0);await row.reload();assert.equal(row.actual,0);
});
