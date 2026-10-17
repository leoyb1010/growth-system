// Offline renderer only: no DB, credentials, network or email transport.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const { automationLaunchOptions } = require('../../src/utils/puppeteerRuntime');
const { contrast, required, COLLECT_FN } = require('../lib/contrast');
const sandbox = { module: { exports: {} }, process: { env: {} }, require: name => {
  if (name === '../models') return { EmailLog: { create: () => { throw Error('No writes'); } } };
  throw Error(`No transport: ${name}`);
} };
vm.runInNewContext(fs.readFileSync(require.resolve('../../src/services/emailService'), 'utf8'), sandbox);
const html = sandbox.module.exports.renderBasicEmail({
  title: '本周经营摘要 · 演示数据', paragraphs: ['这是一封离线样式预览，未发送邮件。'],
  items: [{ label: '本周新增', value: '8,600 元' }, { label: '待处理事项', value: '2 项' }],
  sections: [{ heading: '下一步', items: ['检查待办中的具体事项。'] }],
  ctaUrl: 'https://example.invalid', ctaText: '查看详情', footerNote: '仅供设计验收 · 所有数字均为演示数据',
});
(async () => {
  const b = await puppeteer.launch(await automationLaunchOptions(puppeteer, { headless: 'new' }));
  try {
    const p = await b.newPage(); await p.setRequestInterception(true); p.on('request', r => r.abort());
    const results = [];
    for (const width of [1440, 390]) {
      await p.setViewport({ width, height: 900 }); await p.setContent(html);
      const rows = await p.evaluate(COLLECT_FN);
      const bad = rows.filter(x => contrast(x.fg, x.bg) < required(x.fs, x.fw));
      assert.equal(bad.length, 0, JSON.stringify(bad));
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await p.screenshot({ path: `/private/tmp/growth-ui1950-proof/email-${width}.png` });
      results.push({ width, checked: rows.length, contrastFailures: 0, overflow: 0 });
    }
    console.log(JSON.stringify(results));
  } finally { await b.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
