const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
// 2026-10-17：iOS 只在 MacBook（iOS 开发机）上编译。生产 Mac mini 跑后端单测 / 部署时不再用 swiftc 编译 iOS 源码
// （每次会在临时目录留约 89MB 模块缓存，给生产机造成存储压力）。由 .github/workflows/ios-ci.yml 在 MacBook runner 上
// 设 GROWTH_NATIVE_CONTRACTS=1 跑这一条；本机需要时也可手动设该变量。
test('native real-source contracts: decoding, failure states, races and permitted navigation', {
  skip: process.platform !== 'darwin' || process.env.GROWTH_NATIVE_CONTRACTS !== '1'
    ? '仅在 iOS 开发机（MacBook）上运行：设 GROWTH_NATIVE_CONTRACTS=1' : false,
  timeout: 120000,
}, () => {
  const root = path.resolve(__dirname, '../..');
  const output = execFileSync(process.execPath, [path.join(root, 'ios/tools/run-contract-tests.cjs')], {
    cwd: root, encoding: 'utf8', timeout: 110000,
  });
  assert.match(output, /PASS: all native synthetic contracts; actual source, no live operations/);
});
