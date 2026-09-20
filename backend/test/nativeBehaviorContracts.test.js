const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
// The project's self-hosted CI is macOS. Other backend-only hosts cannot run Combine.
test('native real-source contracts: decoding, failure states, races and permitted navigation', {
  skip: process.platform !== 'darwin',
  timeout: 120000,
}, () => {
  const root = path.resolve(__dirname, '../..');
  const output = execFileSync(process.execPath, [path.join(root, 'ios/tools/run-contract-tests.cjs')], {
    cwd: root, encoding: 'utf8', timeout: 110000,
  });
  assert.match(output, /PASS: all native synthetic contracts; actual source, no live operations/);
});
