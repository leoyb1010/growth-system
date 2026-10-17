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
  // 「查看关键词日报历史」已按 2026-09-02 产品需求下线：那个弹窗里显示的是版本快照，
  // 对日报明细这个场景没有信息量（用户原话「目前显示内容毫无意义」）。
  // 关键词的排名历史另有去处 —— 新的「关键词优化分析」页签，那里是按天的排名曲线。
  for (const label of ['编辑关键词日报', '删除关键词日报']) {
    assert.ok(src.includes(`aria-label="${label}"`), `缺 aria-label=${label}`);
  }
  // 反向钉死：下线的入口不许悄悄回来（删了又被某次「顺手补全操作列」加回去是常见回潮）
  assert.ok(!src.includes('查看关键词日报历史'), '「历史」按钮已按产品需求下线，不应重新出现');
  assert.ok(!/getSnapshots/.test(src), '历史按钮下线后不应再调用快照接口');

  const css = read('frontend/src/styles/shell.css');
  assert.match(css, /\.icon-action[^}]*min-width:\s*44px[^}]*min-height:\s*44px/s);
});

test('ASO 关键词明细必须支持多选批量删除，且写操作按权限收窄', () => {
  // 2026-09-02 需求：明细页定位是「日报明细记录」，要能按所选日期批量清理错误批次。
  const src = read('frontend/src/components/aso/AsoKeywordsTab.js');
  assert.match(src, /rowSelection/, '缺少多选');
  assert.match(src, /batchDeleteDailyMetrics/, '缺少批量删除调用');
  assert.match(src, /删除选中/, '缺少批量删除入口文案');
  // 选择列与删除入口都必须按写权限判，否则只读账号点了必 403
  assert.match(src, /aso\.write/, '批量删除必须按 aso.write 收窄');
  assert.match(src, /useSubmitGuard/, '批量删除要防双击（同 tick 双击会发两次）');
});

test('ASO 日报导入必须先预检、确认后单事务提交', () => {
  const front = read('frontend/src/components/aso/AsoDailyImportTab.js');
  const service = read('backend/src/services/asoImportService.js');
  const routes = read('backend/src/routes/index.js');
  // 预检本身不能省——它是「不写脏数据」的唯一防线。
  // 变的是交互（2026-09-02 产品需求）：预检从「手动点一次按钮」改成「选完文件自动跑」，
  // 干净就直接导入，有问题才弹确认框。所以不再断言旧的两段式按钮文案，
  // 改为断言新流程的两个出口都在，且阻断性错误时不给「继续」这个必然失败的选项。
  assert.match(front, /previewDailyMetricsImport/);
  assert.match(front, /取消，我去改表格/, '有问题时必须给「去改表格」的出口');
  assert.match(front, /仍然继续导入/, '仅可忽略的问题要允许用户继续');
  assert.match(front, /can_commit/, '必须消费 can_commit：为 false 时不能提供「继续」');
  assert.match(routes, /daily-metrics\/preview/);
  assert.match(service, /function classifyDailyMetricRow/);
  const importer = service.slice(service.indexOf('async function importDailyMetrics'), service.indexOf('async function importKeywords'));
  assert.match(importer, /classifyDailyMetricRow/);
  assert.match(importer, /sequelize\.transaction|writeTx\(/); // M3：写事务统一走 writeTx（IMMEDIATE）
  assert.match(importer, /await transaction\.commit/);
  assert.match(importer, /await transaction\.rollback/);
});

test('移动录入台首屏使用单行模块选择器，不再堆叠整列导轨', () => {
  const page = read('frontend/src/pages/DataEntryPage.js');
  const css = read('frontend/src/styles/shell.css');
  assert.match(page, /entry-mobile-nav/);
  assert.match(page, /aria-label="当前录入模块"/);
  // 手机档断点 2026-09-23 统一到 767（与外壳 antd md=768 对齐，修 641–767 的断点缝），并限定 screen（打印不套手机样式）
  assert.match(css, /@media (screen and )?\(max-width: 767px\)[\s\S]*\.entry-rail \{ display: none; \}/);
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
