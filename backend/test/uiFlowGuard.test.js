const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('ASO 子页签必须深链，移动端更多按钮必须有可见名称', () => {
  const src = read('frontend/src/pages/AsoPage.js');
  assert.match(src, /useSearchParams/);
  assert.match(src, /activeKey=\{activeKey\}/);
  assert.match(src, /next\.set\('tab', key\)/);
  assert.match(src, /aso-tabs-more/);
  assert.match(src, />更多</);
});

test('ASO 图标操作必须有可访问名称与44px移动热区', () => {
  const src = read('frontend/src/components/aso/AsoKeywordsTab.js');
  for (const label of ['编辑关键词日报', '查看关键词日报历史', '删除关键词日报']) {
    assert.ok(src.includes(`aria-label="${label}"`), `缺 aria-label=${label}`);
  }
  const css = read('frontend/src/styles/shell.css');
  assert.match(css, /\.icon-action[^}]*min-width:\s*44px[^}]*min-height:\s*44px/s);
});

test('ASO 日报导入必须先预检、确认后单事务提交', () => {
  const front = read('frontend/src/components/aso/AsoDailyImportTab.js');
  const service = read('backend/src/services/asoImportService.js');
  const routes = read('backend/src/routes/index.js');
  assert.match(front, /previewDailyMetricsImport/);
  assert.match(front, /确认并原子提交/);
  assert.match(front, /取消，不写入/);
  assert.match(front, /安全忽略/);
  assert.match(front, /提交已锁定/);
  assert.match(front, /aria-describedby': 'aso-import-commit-status'/);
  assert.match(routes, /daily-metrics\/preview/);
  assert.match(service, /function classifyDailyMetricRow/);
  const importer = service.slice(service.indexOf('async function importDailyMetrics'), service.indexOf('async function importKeywords'));
  assert.match(importer, /classifyDailyMetricRow/);
  assert.match(importer, /sequelize\.transaction/);
  assert.match(importer, /await transaction\.commit/);
  assert.match(importer, /await transaction\.rollback/);
});

test('移动录入台首屏使用单行模块选择器，不再堆叠整列导轨', () => {
  const page = read('frontend/src/pages/DataEntryPage.js');
  const css = read('frontend/src/styles/shell.css');
  assert.match(page, /entry-mobile-nav/);
  assert.match(page, /aria-label="当前录入模块"/);
  assert.match(css, /@media \(max-width: 640px\)[\s\S]*\.entry-rail \{ display: none; \}/);
  assert.match(css, /\.entry-mobile-nav \{ display: grid;/);
});

test('空错态不得继续加载旧位图插画或向用户展示组件栈', () => {
  const empty = read('frontend/src/components/EmptyState.jsx');
  const boundary = read('frontend/src/components/ErrorBoundary.js');
  assert.doesNotMatch(empty, /assets\/illustrations|<img/);
  assert.match(empty, /LedgerIcon/);
  assert.doesNotMatch(boundary, /componentStack\.slice|<pre/);
});

test('顶栏行情文字必须把图形色映射到文字安全档', () => {
  const ticker = read('frontend/src/components/ui/Ticker.jsx');
  assert.match(ticker, /upSoft:\s*'upSoftText'/);
  assert.match(ticker, /downSoft:\s*'downSoftText'/);
  assert.match(ticker, /mute:\s*'faint'/);
  assert.match(ticker, /textTone\(tone\)/);
});

test('旧品牌色按 HEX/RGB 两种写法都必须清零', () => {
  const files = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(file);
    else if (/\.(css|js|jsx)$/.test(entry.name)) files.push(file);
  });
  walk(path.join(ROOT, 'frontend/src'));
  const banned = /#(?:3B5AFB|0B2E6F|DC2626|F59E0B|16A34A)\b|rgba?\(\s*(?:220\s*,\s*38\s*,\s*38|245\s*,\s*158\s*,\s*11|22\s*,\s*163\s*,\s*74)\b/i;
  const bad = files.filter((file) => banned.test(fs.readFileSync(file, 'utf8')));
  assert.deepStrictEqual(bad, []);
});

test('业务源码和打包配置不得直接依赖 antd 图标包', () => {
  const pkg = JSON.parse(read('frontend/package.json'));
  assert.equal(pkg.dependencies['@ant-design/icons'], undefined);
  assert.doesNotMatch(read('frontend/vite.config.js'), /@ant-design\/icons/);
});
