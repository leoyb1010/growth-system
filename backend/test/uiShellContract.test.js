const test = require('node:test'); const assert = require('node:assert/strict');
const { shellDimensions } = require('../scripts/lib/ui-shell-contract');
test('refined dimensions are explicit and legacy dimensions stay unchanged', () => {
  assert.deepEqual(shellDimensions(true, 1440), { topbar: 48, rail: 208 });
  assert.deepEqual(shellDimensions(true, 914), { topbar: 48, rail: 186 });
  assert.deepEqual(shellDimensions(true, 320), { topbar: 88, rail: 186 });
  assert.deepEqual(shellDimensions(false, 1440), { topbar: 42, rail: 186 });
  assert.throws(() => assert.deepEqual({ topbar: 42, rail: 186 }, shellDimensions(true, 1440)));
});
