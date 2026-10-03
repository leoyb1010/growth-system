const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

test('Puppeteer 25 connected property supports render reuse and shutdown', async () => {
  const filename = path.resolve(__dirname, '../src/services/reportScreenshotService.js');
  const localRequire = createRequire(filename);
  let launches = 0, browserCloses = 0, pageCloses = 0;
  const browser = {
    connected: true,
    async close() { browserCloses++; this.connected = false; },
    async newPage() { return {
      setJavaScriptEnabled: async () => {}, setRequestInterception: async () => {}, on() {},
      setViewport: async () => {}, setContent: async () => {}, evaluate: async () => {},
      screenshot: async () => Buffer.from('synthetic-png'), close: async () => { pageCloses++; },
    }; },
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, __dirname: path.dirname(filename), process, console, setTimeout, clearTimeout,
    require(name) {
      if (name === 'puppeteer') return { async launch(options) { launches++; assert.equal(options.executablePath, 'dedicated-test-browser'); browser.connected = true; return browser; } };
      if (name === '../utils/puppeteerRuntime') return { automationLaunchOptions: async () => ({ executablePath: 'dedicated-test-browser' }) };
      return localRequire(name);
    },
  }, { filename });
  const service = module.exports;
  try {
    await service.generateReportPng({}, null, { useTemplate: false });
    await service.generateReportPng({}, null, { useTemplate: false });
    assert.equal(launches, 1, 'reuse connected browser without removed isConnected method');
    assert.equal(pageCloses, 2);
    await service.closeBrowser();
    await service.closeBrowser();
    assert.equal(browserCloses, 1, 'close exactly once');
    await service.generateReportPng({}, null, { useTemplate: false });
    assert.equal(launches, 2, 'new render relaunches after close');
  } finally {
    await service.closeBrowser();
  }
  assert.equal(browserCloses, 2);
});
