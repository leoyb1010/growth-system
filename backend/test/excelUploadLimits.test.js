/**
 * 表格导入的体积闸门（2026-09-23 v1.101.0）
 * ------------------------------------------------------------------
 * 上传只限压缩后 10MB，exceljs 却会把整本解压进内存：高压缩比的 xlsx 能把进程顶过
 * pm2 的 500M 内存墙 → 重启 → 全站中断，且渠道外部账号也能上传。
 * 锁死：① 解析前只读 zip 中央目录，声明的解压后大小超限即拒，exceljs 不被调用；
 *       ② 单表行数上限；③ 所有表格导入路由都挂按账号计数的限流；④ 包体默认 2MB，只对附图放宽。
 */
process.env.EXCEL_MAX_ROWS = '200';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const ExcelJS = require('exceljs');

const safeExcel = require('../src/utils/safeExcel');

// 手工拼一个最小 zip：条目内容 payload 真实压缩写入，中央目录里「声明」的解压后大小可任意指定
// （默认与实际一致；造假时声明值与实际不符）。
function craftZip({ name = 'xl/worksheets/sheet1.xml', payload = Buffer.from('<x/>'), declaredUncompressed = payload.length, entries = 1 }) {
  const data = zlib.deflateRawSync(payload);
  const nameBuf = Buffer.from(name);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (let i = 0; i < entries; i++) {
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(0, 14); local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(declaredUncompressed, 22);
    local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0, 8); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(0, 16); central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(declaredUncompressed, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries, 8); eocd.writeUInt16LE(entries, 10);
  eocd.writeUInt32LE(dir.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, eocd]);
}

function tmpFile(name, buf) {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'xlsx-limit-')), name);
  fs.writeFileSync(p, buf);
  return p;
}

test('声明解压后 200MB 的 zip 在解析前被拒，exceljs 不被调用', async () => {
  const bomb = craftZip({ declaredUncompressed: 200 * 1024 * 1024 });
  assert.throws(() => safeExcel.inspectZipDirectory(bomb), (e) => e.userFacing && /解压后超过/.test(e.message));

  let parsed = false;
  const file = tmpFile('bomb.xlsx', bomb);
  // readWorkbook 内部 new ExcelJS.Workbook() 后调 xlsx.readFile：拦住它，证明闸门在它之前
  const proto = Object.getOwnPropertyDescriptor(ExcelJS.Workbook.prototype, 'xlsx');
  Object.defineProperty(ExcelJS.Workbook.prototype, 'xlsx', {
    configurable: true,
    get() { return { readFile: async () => { parsed = true; } }; },
  });
  try {
    await assert.rejects(safeExcel.readWorkbook(file), (e) => e instanceof safeExcel.ExcelLimitError);
    assert.equal(parsed, false, '超限文件不得进入 exceljs 解压');
  } finally {
    // 注意别在测试里直接读 prototype.xlsx：那会以原型为 this 触发 getter，把 _xlsx 挂到原型上污染所有实例
    if (proto) Object.defineProperty(ExcelJS.Workbook.prototype, 'xlsx', proto);
    else delete ExcelJS.Workbook.prototype.xlsx;
  }
});

test('累计超限、条目过多、ZIP64、非 zip 都给出可操作的中文拒绝理由', () => {
  const many = craftZip({ declaredUncompressed: 30 * 1024 * 1024, entries: 3 }); // 3×30MB = 90MB > 80MB
  assert.throws(() => safeExcel.inspectZipDirectory(many), /解压后超过/);
  assert.throws(() => safeExcel.inspectZipDirectory(craftZip({ declaredUncompressed: 10, entries: 2001 })), /条目过多/);
  assert.throws(() => safeExcel.inspectZipDirectory(craftZip({ declaredUncompressed: 0xffffffff })), /ZIP64/);
  assert.throws(() => safeExcel.inspectZipDirectory(Buffer.from('not a zip at all, just text '.repeat(10))), /不是有效的 xlsx/);
  const ok = safeExcel.inspectZipDirectory(craftZip({ payload: Buffer.alloc(1024, 'a'), entries: 3 }));
  assert.equal(ok.entries, 3);
  assert.equal(ok.uncompressedBytes, 3072);
});

test('正常模板照常解析；超过行数上限的工作表被拒', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('日报');
  ws.addRow(['日期', '渠道', '金额']);
  for (let i = 0; i < 50; i++) ws.addRow(['2026-09-01', `渠道${i}`, i]);
  const okFile = tmpFile('ok.xlsx', Buffer.from(await wb.xlsx.writeBuffer()));
  const parsed = await safeExcel.readWorkbook(okFile);
  assert.deepEqual(parsed.SheetNames, ['日报']);
  assert.equal(safeExcel.sheetToJson(parsed.Sheets['日报']).length, 50);

  const big = new ExcelJS.Workbook();
  const bs = big.addWorksheet('超长');
  for (let i = 0; i < 205; i++) bs.addRow([i, 'x']);
  const bigFile = tmpFile('big.xlsx', Buffer.from(await big.xlsx.writeBuffer()));
  await assert.rejects(safeExcel.readWorkbook(bigFile), /超过单次导入上限 200 行/);

  const csvFile = tmpFile('big.csv', Buffer.from(Array.from({ length: 205 }, (_, i) => `${i},x`).join('\n')));
  await assert.rejects(safeExcel.readWorkbook(csvFile), /超过单次导入上限/);
});

test('所有表格上传路由都挂按账号计数的限流，且在鉴权之后', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/routes/index.js'), 'utf8');
  const uploadRoutes = src.split('\n').filter((line) => /(cpsUpload|asoUpload|upload)\.single\('file'\)/.test(line) && /router\.post/.test(line));
  assert.ok(uploadRoutes.length >= 7, `应至少有 7 个上传入口，实际 ${uploadRoutes.length}`);
  for (const line of uploadRoutes) {
    assert.match(line, /\.\.\.auth,\s*xlsxUploadLimiter,/, `上传入口缺按账号限流：${line.trim().slice(0, 90)}`);
  }
});

test('包体默认 2MB，只有周报附图接口放宽到 10MB', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/app.js'), 'utf8');
  assert.doesNotMatch(src, /app\.use\(express\.json\(\{\s*limit:\s*'10mb'\s*\}\)\)/, '全局 10MB 解析已撤');
  const m = src.match(/const LARGE_BODY_ROUTE = (\/.*\/);/);
  assert.ok(m, '缺少大包体白名单');
  // eslint-disable-next-line no-eval
  const re = eval(m[1]);
  assert.equal(re.test('/api/weekly-reports/12/assets'), true);
  assert.equal(re.test('/api/weekly-reports/12/assets/5'), true);
  assert.equal(re.test('/api/weekly-reports/12'), false);
  assert.equal(re.test('/api/projects/1'), false);
  assert.equal(re.test('/api/agent/inbound'), false);
});
