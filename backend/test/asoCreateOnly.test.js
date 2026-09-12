process.env.DB_DIALECT='sqlite';
process.env.DB_STORAGE=':memory:';
process.env.NODE_ENV='test';
const test=require('node:test');
const assert=require('node:assert/strict');
const {sequelize,AsoProduct,AsoKeyword,AsoDailyKeywordMetric,AsoSnapshot}=require('../src/models');
const {upsertDailyMetric}=require('../src/controllers/asoController');
const response=()=>({statusCode:200,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}});
let product,keyword;
const identity=date=>({stat_date:date,product_id:product.id,keyword_id:keyword.id});
const createRow=date=>AsoDailyKeywordMetric.create({...identity(date),today_volume:321,cost_amount:55.6,current_rank:3,version:7});
test.before(async()=>{
  assert.equal(sequelize.options.storage,':memory:');
  for(const model of [AsoProduct,AsoKeyword,AsoDailyKeywordMetric,AsoSnapshot]) await model.sync({force:true});
  product=await AsoProduct.create({code:'create-only',name:'Create-only synthetic'});
  keyword=await AsoKeyword.create({product_id:product.id,keyword:'Create-only synthetic'});
});
test.after(()=>sequelize.close());
test('ASO identity has an actual composite unique index in SQLite',async()=>{
  const indexes=await sequelize.getQueryInterface().showIndex('aso_daily_keyword_metrics');
  assert.ok(indexes.some(index=>index.unique && index.fields.map(field=>field.attribute).join(',')==='stat_date,product_id,keyword_id'));
});
test('create_only rejects existing identity with no snapshot or value changes',async()=>{
  const row=await createRow('2026-09-06'), out=response();
  await row.reload();
  const before=row.toJSON();
  await upsertDailyMetric({body:{...identity('2026-09-06'),create_only:true}},out);
  assert.equal(out.statusCode,409);
  assert.match(out.body.message,/已有|已存在/);
  await row.reload(); assert.deepEqual(row.toJSON(),before);
  assert.equal(await AsoSnapshot.count({where:{record_id:row.id}}),0);
});
test('create_only maps a real unique-index race to safe 409',async(t)=>{
  const row=await createRow('2026-09-07'), out=response();
  await row.reload();
  const before=row.toJSON();
  // Emulate pre-check racing with another insert; the actual SQLite unique constraint remains active.
  t.mock.method(AsoDailyKeywordMetric,'findOne',async()=>null);
  await upsertDailyMetric({body:{...identity('2026-09-07'),create_only:true}},out);
  assert.equal(out.statusCode,409);
  t.mock.restoreAll();
  await row.reload(); assert.deepEqual(row.toJSON(),before);
  assert.equal(await AsoSnapshot.count({where:{record_id:row.id}}),0);
});
test('create_only creates a new record and default POST retains upsert compatibility',async()=>{
  const created=response();
  await upsertDailyMetric({body:{...identity('2026-09-08'),create_only:true,today_volume:80,cost_amount:9}},created);
  assert.equal(created.statusCode,200); assert.equal(created.body.data.version,1);
  const updated=response();
  await upsertDailyMetric({body:{...identity('2026-09-08'),today_volume:90,cost_amount:10}},updated);
  assert.equal(updated.statusCode,200); assert.equal(updated.body.data.id,created.body.data.id);
  assert.equal(updated.body.data.version,2); assert.equal(updated.body.data.today_volume,90);
  assert.equal(await AsoSnapshot.count({where:{record_id:created.body.data.id}}),1);
});
