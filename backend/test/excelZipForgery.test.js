/**
 * 声明值造假的压缩炸弹（2026-09-23 复审）：中央目录写「解压后 1000 字节」，实际塞 5MB。
 * 旧闸门只加声明值 → 放行，JSZip 先把整条解完才报错。现在带上限真解，超额即中止。
 * 本文件把上限调到 1MB（进程独立，不影响其它测试）。
 */
process.env.EXCEL_MAX_UNCOMPRESSED_BYTES = String(1024 * 1024);
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const safeExcel = require('../src/utils/safeExcel');

function zipOne({ payload, declared, method = 8, flags = 0 }) {
  const data = method === 8 ? zlib.deflateRawSync(payload) : payload;
  const name = Buffer.from('xl/worksheets/sheet1.xml');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(declared, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(flags, 8);
  central.writeUInt16LE(method, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(declared, 24);
  central.writeUInt16LE(name.length, 28); central.writeUInt32LE(0, 42);
  const dir = Buffer.concat([central, name]);
  const body = Buffer.concat([local, name, data]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(dir.length, 12); eocd.writeUInt32LE(body.length, 16);
  return Buffer.concat([body, dir, eocd]);
}

test('声明 1000 字节、实际 5MB：带上限真解时超额即拒，不会整条解完', () => {
  const bomb = zipOne({ payload: Buffer.alloc(5 * 1024 * 1024), declared: 1000 });
  assert.ok(bomb.length < 20 * 1024, `炸弹本身很小：${bomb.length} 字节`);
  assert.throws(() => safeExcel.inspectZipDirectory(bomb), (e) => e.userFacing && /解压后超过 1MB/.test(e.message));
});

test('额度内但实际与声明不符：按「损坏或被改过」拒', () => {
  const forged = zipOne({ payload: Buffer.alloc(100 * 1024, 'a'), declared: 1000 });
  assert.throws(() => safeExcel.inspectZipDirectory(forged), /内容与目录声明不一致/);
});

test('加密条目、未知压缩方式、压缩数据损坏：给出可操作的拒绝理由', () => {
  assert.throws(() => safeExcel.inspectZipDirectory(zipOne({ payload: Buffer.from('<x/>'), declared: 4, flags: 1 })), /密码保护/);
  assert.throws(() => safeExcel.inspectZipDirectory(zipOne({ payload: Buffer.from('<x/>'), declared: 4, method: 12 })), /不支持的压缩方式/);
  const bad = zipOne({ payload: Buffer.from('<hello world/>'), declared: 14 });
  const idx = bad.indexOf(Buffer.from('xl/worksheets/sheet1.xml')) + 24;
  bad.fill(0xff, idx, idx + 4);   // 破坏 deflate 数据
  assert.throws(() => safeExcel.inspectZipDirectory(bad), /无法解开|不一致/);
});

test('正常条目（声明与实际一致、存储或压缩）照常通过，返回实际字节数', () => {
  const r1 = safeExcel.inspectZipDirectory(zipOne({ payload: Buffer.alloc(200 * 1024, 'b'), declared: 200 * 1024 }));
  assert.equal(r1.uncompressedBytes, 200 * 1024);
  const r2 = safeExcel.inspectZipDirectory(zipOne({ payload: Buffer.from('<x/>'), declared: 4, method: 0 }));
  assert.equal(r2.uncompressedBytes, 4);
});
