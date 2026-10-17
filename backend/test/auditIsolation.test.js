const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('Vite 开发代理默认隔离端口，生产端口必须显式双重确认', () => {
  const src = read('frontend/vite.config.js');
  assert.match(src, /VITE_PROXY_TARGET \|\| 'http:\/\/localhost:58941'/);
  assert.match(src, /VITE_ALLOW_PRODUCTION_PROXY/);
  assert.doesNotMatch(src, /VITE_PROXY_TARGET \|\| 'http:\/\/localhost:58931'/);
});

test('ui-acceptance 与 probe 必须校验 verify.sqlite + AUDIT_MODE', () => {
  for (const file of ['backend/scripts/ui-acceptance.js', 'backend/scripts/lib/probe.js']) {
    const src = read(file);
    assert.match(src, /\/private\/tmp\/growth-verify\/verify\.env/);
    assert.match(src, /\/private\/tmp\/growth-verify\/verify\.sqlite/);
    assert.match(src, /AUDIT_MODE/);
  }
  assert.doesNotMatch(read('backend/scripts/ui-acceptance.js'), /path\.resolve\(__dirname, '\.\.\/\.env'\)/);
});

test('所有 Puppeteer 自动化必须隔离日用 Chrome，并保证退出回收', () => {
  const automationFiles = [
    'backend/src/services/reportScreenshotService.js',
    'backend/scripts/ui-acceptance.js',
    'backend/scripts/lib/probe.js',
    'frontend/tools/make-pwa-icons.js',
    'ios/tools/make-app-icon.js',
  ];
  for (const file of automationFiles) {
    const src = read(file);
    assert.match(src, /automationLaunchOptions/);
    assert.doesNotMatch(src, /executablePath:\s*['"]\/Applications\/Google Chrome\.app/);
  }

  const runtime = read('backend/src/utils/puppeteerRuntime.js');
  assert.match(runtime, /Chrome for Testing/);
  assert.match(runtime, /拒绝使用本机日用 Google Chrome/);

  const screenshotService = read('backend/src/services/reportScreenshotService.js');
  assert.match(screenshotService, /scheduleBrowserIdleClose/);
  assert.match(screenshotService, /browserIdleTimer\.unref/);

  const app = read('backend/src/app.js');
  assert.match(app, /process\.once\('SIGTERM'/);
  assert.match(app, /process\.once\('SIGINT'/);
  assert.match(app, /await closeBrowser\(\)/);
});

test('隔离 env 使用凭证允许列表，且 app 在 AUDIT_MODE 下不启动 cron', () => {
  const env = read('backend/scripts/verify/mkenv.sh');
  assert.match(env, /grep -E '\^JWT_SECRET='/);
  assert.match(env, /NODE_ENV=test/);
  assert.doesNotMatch(env, /grep -vE/);
  assert.doesNotMatch(env, /POPO_|FEISHU_|CLAW_|AI_LLM_|APP_KEY|APP_SECRET/);

  const app = read('backend/src/app.js');
  assert.match(app, /process\.env\.AUDIT_MODE === '1'/);
  assert.match(app, /定时任务与外发能力已禁用/);
});

test('CPS flow-dims 必须消费 scopeWhere、事务快照且禁止静默失败', () => {
  const src = read('backend/src/controllers/cpsController.js');
  const block = src.slice(src.indexOf('async function updateFlowDims'), src.indexOf('async function updateMetric'));
  assert.match(block, /canSeeCpsSensitive/);
  assert.match(block, /mergeScopeWhere\(req, \{ id:/);
  assert.match(block, /sequelize\.transaction|writeTx\(/); // M3：写事务统一走 writeTx（IMMEDIATE）
  assert.match(block, /payload_json:/);
  assert.match(block, /transaction: t/);
  assert.doesNotMatch(block, /findByPk/);
  assert.doesNotMatch(block, /\.catch\(\(\) => \{\}\)/);
});

test('CPS 新推送不得回退管理员广播或通用 receiver', () => {
  const cron = read('backend/src/services/cpsCronService.js');
  const forecastCron = read('backend/src/services/forecastCronService.js');
  const digest = read('backend/src/services/forecastDigestService.js');
  const research = read('backend/src/controllers/cpsResearchController.js');
  assert.match(cron, /pushTargetService\.notifyTarget/);
  assert.match(forecastCron, /pushTargetService\.notifyTarget/);
  // 周报改成「收件人一次算清、只发一次」后不再经 notifyTarget，但目标/兜底名单仍必须来自 pushTargetService
  assert.match(digest, /pushTargetService\.(resolveTargetUserId|resolveFallbackUserIds)/);
  assert.match(research, /pushTargetService\.notifyTarget/);
  for (const src of [cron, forecastCron, digest, research]) {
    // 判据是「有没有真的去读通用 receiver」，不是「注释里有没有提到它」。
    // 原来的裸字符串匹配会把解释性注释也判成违规（2026-09-03 踩过：
    // 给死人开关补 notifyAdmin 时，注释里写明了它走哪条通道就被判红）。
    assert.doesNotMatch(src, /process\.env\.(CPS_SENTINEL_RECEIVER|POPO_ADMIN_RECEIVER)/);
    assert.doesNotMatch(src, /notifyRoles\(\['admin'/);
  }

  // 反向要求：cron 类任务的失败路径必须走 adminAlertService。
  // 业务内容按人分发（notifyTarget），但「任务自己挂了」不能依赖用户表配置——
  // 目标账号没邮箱时，死人开关会跟着一起哑掉（2026-09-03 审计 S2 的根因）。
  assert.match(cron, /adminAlertService\.notifyAdmin/, 'CPS cron 失败路径必须有管理员告警');
  assert.match(forecastCron, /adminAlertService\.notifyAdmin/, '预测 cron 失败路径必须有管理员告警');
});

test('PWA 名称/方向统一，图标变化必须改变 cache revision', () => {
  const manifest = JSON.parse(read('frontend/public/manifest.webmanifest'));
  assert.equal(manifest.name, 'LeoBMS');
  assert.equal(manifest.short_name, 'LeoBMS');
  assert.equal(manifest.orientation, 'any');
  const sw = read('frontend/public/sw.js');
  assert.match(sw, /importScripts\('\/pwa-revision\.js'\)/);
  assert.match(sw, /self\.__PWA_REVISION__/);

  const revisionModule = require('../../frontend/scripts/update-pwa-revision');
  const current = revisionModule.computeRevision();
  const changed = revisionModule.computeRevision('simulated-icon-change');
  assert.notEqual(current, changed);
  assert.match(read('frontend/public/pwa-revision.js'), new RegExp(current));
});
