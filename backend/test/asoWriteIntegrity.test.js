process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { sequelize, AsoProduct, AsoKeyword, AsoDailyKeywordMetric, AsoSnapshot } = require('../src/models');
const controller = require('../src/controllers/asoController');
const response = () => ({ statusCode:200, status(code){this.statusCode=code;return this;}, json(body){this.body=body;return this;} });
let product, otherProduct, keyword;
test.before(async () => {
  assert.equal(sequelize.options.storage, ':memory:');
  for (const model of [AsoProduct, AsoKeyword, AsoDailyKeywordMetric, AsoSnapshot]) await model.sync({ force:true });
  product=await AsoProduct.create({code:'integrity-a',name:'Integrity A'});
  otherProduct=await AsoProduct.create({code:'integrity-b',name:'Integrity B'});
  keyword=await AsoKeyword.create({product_id:product.id,keyword:'integrity'});
});
test.after(()=>sequelize.close());
const createRow = (date) => AsoDailyKeywordMetric.create({stat_date:date,product_id:product.id,keyword_id:keyword.id,today_volume:100,cost_amount:20,version:1});
test('ASO stale client version cannot overwrite newer data or leave snapshots', async () => {
  const row=await createRow('2026-09-01');
  const first=response(), stale=response();
  await controller.updateDailyMetric({params:{id:row.id},body:{version:1,today_volume:200,cost_amount:40}},first);
  await controller.updateDailyMetric({params:{id:row.id},body:{version:1,today_volume:50,cost_amount:10}},stale);
  assert.equal(first.statusCode,200);
  assert.equal(stale.statusCode,409);
  await row.reload();
  assert.equal(row.version,2); assert.equal(row.today_volume,200); assert.equal(Number(row.cost_amount),40);
  assert.equal(await AsoSnapshot.count({where:{record_id:row.id}}),1);
});
test('ASO missing or invalid edit versions return 400 without writes', async () => {
  const row=await createRow('2026-09-02');
  for(const version of [undefined,null,'',0,-1,1.5,'invalid']) {
    const out=response();
    await controller.updateDailyMetric({params:{id:row.id},body:{version,today_volume:900}},out);
    assert.equal(out.statusCode,400,String(version));
  }
  await row.reload(); assert.equal(row.version,1); assert.equal(row.today_volume,100);
  assert.equal(await AsoSnapshot.count({where:{record_id:row.id}}),0);
});
test('ASO rejects mismatched or absent keywords before saving, valid identities still succeed', async () => {
  for (const [productId,keywordId] of [[otherProduct.id,keyword.id],[product.id,999999]]) {
    const out=response();
    await controller.upsertDailyMetric({body:{stat_date:'2026-09-03',product_id:productId,keyword_id:keywordId,today_volume:300}},out);
    assert.equal(out.statusCode,400);
  }
  assert.equal(await AsoDailyKeywordMetric.count({where:{stat_date:'2026-09-03'}}),0);
  const valid=response();
  await controller.upsertDailyMetric({body:{stat_date:'2026-09-03',product_id:product.id,keyword_id:keyword.id,today_volume:300}},valid);
  assert.equal(valid.statusCode,200); assert.equal(valid.body.data.today_volume,300);
});
test('ASO edit refuses changes to record identity without snapshots', async () => {
  const row=await createRow('2026-09-04');
  for(const change of [{stat_date:'2026-09-05'},{product_id:otherProduct.id},{keyword_id:999999}]) {
    const out=response();
    await controller.updateDailyMetric({params:{id:row.id},body:{version:1,...change,today_volume:900}},out);
    assert.equal(out.statusCode,400);
  }
  await row.reload(); assert.equal(row.version,1); assert.equal(row.today_volume,100);
  assert.equal(await AsoSnapshot.count({where:{record_id:row.id}}),0);
});
test('ASO web edit sends the opened record version and constrains keyword identity', () => {
  const source=fs.readFileSync(path.resolve(__dirname,'../../frontend/src/components/aso/AsoKeywordsTab.js'),'utf8');
  assert.match(source,/version:\s*editingRecord\.version/);
  assert.match(source,/keywords\.filter\(.*product_id.*selectedProductId/s);
  assert.match(source,/onChange=\{\(\) => form\.setFieldValue\('keyword_id', undefined\)\}/);
});
