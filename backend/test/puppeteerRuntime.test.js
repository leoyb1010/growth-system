const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { automationLaunchOptions, getAutomationExecutablePath } = require('../src/utils/puppeteerRuntime');

test('Chrome resolution supports synchronous and asynchronous Puppeteer APIs', async () => {
  const executablePath = process.execPath; // Existing file; no browser process is started here.
  for (const executable of [() => executablePath, async () => executablePath]) {
    const options = await automationLaunchOptions({ executablePath: executable }, { headless: true, args: ['--test-flag'] });
    assert.equal(options.executablePath, executablePath);
    assert.equal(options.headless, true);
    assert.deepEqual(options.args, ['--test-flag']);
  }
});

test('missing dedicated browser fails with actionable installation guidance', async () => {
  await assert.rejects(getAutomationExecutablePath({ executablePath: async () => '/nonexistent/growth-test-browser' }), /Chrome for Testing 未安装/);
});

test('asynchronous resolution still rejects daily Chrome and symlink aliases', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-browser-policy-'));
  try {
    const target = path.join(dir, 'Google Chrome.app/Contents/MacOS/Google Chrome');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'synthetic executable placeholder');
    const alias = path.join(dir, 'alias');
    fs.symlinkSync(target, alias);
    for (const executablePath of [target, alias]) {
      await assert.rejects(getAutomationExecutablePath({ executablePath: async () => executablePath }), /拒绝使用本机日用 Google Chrome/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
