/**
 * 界面重构 · 令牌与语义色验收（静态检查部分）
 * ------------------------------------------------------------------
 * 设计稿的验收清单里有几条是可以静态校验的，放进 CI 防回归：
 *  1. 语义色只有红(达成/增长)与绿(落后/风险)，不得出现蓝/黄/紫作为语义色
 *  2. 状态与进度取色必须走令牌变量，不得写死十六进制
 *  3. 排序规则与阈值不得随取色一起被改动（业务行为不变）
 *  4. 零圆角
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const FE = path.join(__dirname, '../../frontend/src');
const read = (p) => fs.readFileSync(path.join(FE, p), 'utf8');

/**
 * 把注释内容抹成空格（保留换行与总长度，因此所有 index 仍与原文一一对应）。
 *
 * 为什么必须有这个（2026-09-02 第七轮审计）：下面几条守卫是纯文本匹配，
 * 而注释里天然会出现它们要抓的东西 —— 记录一次事故就得写下当时的色值、
 * 解释一个 API 的行为就得提它的名字。第七轮修复后同时红了三条，全是注释误报：
 *   · ThemeProvider.jsx 的注释写了实测到的 #F2F3F4
 *   · TransitionRoutes.jsx 的注释解释了 useSearchParams 的归属
 * 守卫一旦分不清代码和注释，就会开始「狼来了」，几次之后没人再认真看它。
 *
 * 字符串内的 // 与 /* 不能当注释（URL 里全是 //），所以要跟着引号状态走。
 * 正则字面量不处理：这几个文件里没有，且误判方向是「少剥一点」，不会漏报。
 */
function stripComments(src) {
  const out = src.split('');
  let i = 0;
  const n = src.length;
  let state = 'code';   // code | line | block | str
  let quote = '';
  const blank = (idx) => { if (out[idx] !== '\n') out[idx] = ' '; };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (state === 'code') {
      if (c === '/' && d === '/') { state = 'line'; blank(i); blank(i + 1); i += 2; continue; }
      if (c === '/' && d === '*') { state = 'block'; blank(i); blank(i + 1); i += 2; continue; }
      if (c === '"' || c === "'" || c === '`') { state = 'str'; quote = c; i += 1; continue; }
      i += 1; continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; i += 1; continue; }
      blank(i); i += 1; continue;
    }
    if (state === 'block') {
      if (c === '*' && d === '/') { blank(i); blank(i + 1); state = 'code'; i += 2; continue; }
      blank(i); i += 1; continue;
    }
    // str
    if (c === '\\') { i += 2; continue; }
    if (c === quote) { state = 'code'; quote = ''; }
    i += 1;
  }
  return out.join('');
}
const readCode = (f) => stripComments(fs.readFileSync(f, 'utf8'));

test('设计令牌两套齐备，且深浅色键名一一对应', () => {
  const src = read('theme/tokens.js');
  const keys = (block) => [...block.matchAll(/^\s{2}([a-zA-Z]+):/gm)].map((m) => m[1]);
  const light = src.slice(src.indexOf('export const LIGHT'), src.indexOf('export const DARK'));
  const dark = src.slice(src.indexOf('export const DARK'), src.indexOf('FONT_TEXT'));
  const lk = keys(light).sort(), dk = keys(dark).sort();
  assert.deepStrictEqual(lk, dk, '深浅色令牌键必须完全对应，否则切主题会有变量落空');
  ['up', 'down', 'ink', 'panel', 'line', 'sunk', 'graphite', 'mute'].forEach((k) => {
    assert.ok(lk.includes(k), `缺少核心令牌 ${k}`);
  });
});

test('状态色与进度色全部走令牌，不得写死色值', () => {
  const src = read('utils/constants.js');
  const statusBlock = src.slice(src.indexOf('export const STATUS_COLORS'), src.indexOf('getManagementPriority'));
  assert.ok(!/#[0-9A-Fa-f]{6}/.test(statusBlock), '状态/进度取色不得出现硬编码十六进制');
  assert.ok(/var\(--up\)/.test(statusBlock) && /var\(--down\)/.test(statusBlock), '须使用语义令牌');
});

test('不得出现蓝/黄/紫作为语义色（旧配色残留检查）', () => {
  const forbidden = ['#3B5AFB', '#722ED1', '#F59E0B', '#16A34A', '#DC2626', 'geekblue', 'processing'];
  const files = ['utils/constants.js', 'theme/index.js', 'theme/tokens.js'];
  files.forEach((f) => {
    const src = read(f);
    forbidden.forEach((c) => {
      assert.ok(!src.includes(c), `${f} 仍含旧语义色 ${c}`);
    });
  });
});

test('业务规则未被取色改动波及：管理优先级排序与阈值保持原样', () => {
  // 排序的**活实现**在后端 projectController（前端 sort=priority 只是透传）；
  // 前端那份 getManagementPriority 从未被引用，2026-08-23 死码清理已删。
  const be = fs.readFileSync(path.join(__dirname, '../src/controllers/projectController.js'), 'utf8');
  assert.ok(/if \(p\.is_risk\) return 0;/.test(be), '风险最优先的排序不得变（后端实现）');
  const src = read('utils/constants.js');
  assert.ok(/pct >= 80/.test(src) && /pct >= 60/.test(src), '进度阈值 80/60 不得变');
});

test('圆角兼容名只许映射到真令牌（不许夹带自立数值）', () => {
  // 死码清理删掉了无人引用的 --radius-control/tag/full；剩下的兼容名必须
  // 全部是 var(--r-*) 的别名，一旦有人在这里写死 px 就是第二套圆角标准的开端。
  const css = read('index.css');
  for (const m of css.matchAll(/--radius-[\w-]+:\s*([^;]+);/g)) {
    assert.ok(/^var\(--r(?:adius)?-/.test(m[1].trim()), `圆角兼容名夹带数值：${m[0]}`);
  }
});

test('antd 主题：圆角三档(控件 4/卡 6/弹层 10)，主色=交互墨色，达成红只做语义', () => {
  const src = read('theme/index.js');
  assert.ok(/borderRadius: 4/.test(src), '交互控件 4px');
  assert.ok(/borderRadiusLG: 6/.test(src), '卡片 6px');
  assert.ok(/Modal: \{[^}]*borderRadiusLG: 10/.test(src), '弹层 10px（v3 与 --r-float 同步）');
  assert.ok(/colorPrimary: T\.accent/.test(src), '交互主色是墨色 accent，不再是达成红');
  assert.ok(/colorSuccess: T\.up/.test(src), '达成语义仍是红');
  assert.ok(/colorError: T\.down/.test(src), '错误态应为「落后绿」，与全站语义一致');
});

test('主题三档：默认浅色，「自动」是可选项而非强加（2026-08-29 产品拍板取代旧的「不跟随系统」）', () => {
  const src = read('theme/ThemeProvider.jsx');
  // auto 档必须存在且跟随系统；但默认必须仍是 light——旧决策的合理内核
  // （明亮办公环境、红绿语义不随昼夜跳变）保留为默认值，跟随系统只给选了 auto 的人
  assert.ok(/'light', 'dark', 'auto'/.test(src), '偏好必须是 light/dark/auto 三档');
  assert.ok(/prefers-color-scheme/.test(src), 'auto 档须跟随系统配色');
  assert.ok(/return 'light'/.test(src), '无偏好/异常时默认必须是 light，不得默认 auto');
  assert.ok(/pref !== 'auto'/.test(src) || /pref === 'auto'/.test(src), '系统监听必须只在 auto 档挂载');
  assert.ok(/localStorage/.test(src), '用户选择须持久化');
  assert.ok(/setProperty/.test(src), '令牌须挂到根节点 inline style');
  // 首帧防闪引导与 ThemeProvider 的存储契约必须一致。
  // 必须是同源外部文件（CSP script-src 'self' 拦内联，v1.89.0 实际踩过）且不带 defer。
  const fs2 = require('fs'); const path2 = require('path');
  const html = fs2.readFileSync(path2.join(__dirname, '../../frontend/index.html'), 'utf8');
  assert.ok(/<script src="\/theme-boot\.js"><\/script>/.test(html), 'index.html 须以外部同源脚本引首帧主题引导（内联会被 CSP 拦）');
  assert.ok(!/<script>[\s\S]*localStorage/.test(html), 'index.html 不得再放内联主题脚本（CSP 拦截）');
  const boot = fs2.readFileSync(path2.join(__dirname, '../../frontend/public/theme-boot.js'), 'utf8');
  assert.ok(boot.includes("localStorage.getItem('leobms_theme')"), 'theme-boot 须读同一存储键');
  assert.ok(boot.includes('prefers-color-scheme'), 'theme-boot 须能解析 auto 档');
});

// 2026-09-23 v1.101.0：旧变量名的存量引用已全部改写成语义令牌，桥接定义随之删除。
// 反过来守：源码里不许再出现旧名（出现就是没有定义的变量 —— 取值落空，颜色/圆角静默失效）。
const LEGACY_VARS = ['app-bg', 'card-bg', 'text-1', 'text-2', 'text-3', 'border-soft', 'border-1', 'color-primary', 'color-primary-bg',
  'color-success', 'color-success-light', 'color-warning', 'color-error', 'color-error-light', 'bg-muted', 'bg-subtle',
  'shadow-sm', 'shadow-xl', 'radius-sm', 'radius-md', 'radius-lg', 'radius-xl', 'radius-card'];
test('旧变量名已全部迁到语义令牌，不许回流', () => {
  const root = path.join(__dirname, '../../frontend/src');
  const files = [];
  (function walk(d) {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (/\.(js|jsx|css)$/.test(f) && !/\.test\./.test(f)) files.push(p);
    }
  })(root);
  const hits = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    for (const name of LEGACY_VARS) {
      const re = new RegExp(`var\\(--${name}(?=[,)])|^\\s*--${name}\\s*:`, 'm');
      if (re.test(src)) hits.push(`${path.relative(root, f)}: --${name}`);
    }
  }
  assert.deepStrictEqual(hits, [], `旧变量名回流：\n${hits.join('\n')}`);
});

// ─────────────────────────────────────────────────────────────
// 本页帮助（问号）覆盖率
// ─────────────────────────────────────────────────────────────
const PAGES_DIR = path.join(__dirname, '../../frontend/src/pages');
const HELP_FILE = path.join(__dirname, '../../frontend/src/components/ui/pageHelp.js');

test('帮助：PageHeader 提供问号按钮并渲染 pageHelp 内容', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '../../frontend/src/components/ui/PageHeader.jsx'), 'utf8');
  // 图标已全站换成自绘的 Ledger Icons（v1.78），守的是「问号可用性存在」这件事本身
  assert.ok(/LedgerIcon\s+name="help"/.test(src), 'PageHeader 缺少问号图标');
  assert.ok(src.includes('getPageHelp'), 'PageHeader 未接入 pageHelp');
  assert.ok(src.includes('aria-label="本页操作说明"'), '问号按钮缺少无障碍标签');
});

test('帮助：所有 PageHeader 调用点都带 help，且 key 存在', () => {
  const help = fs.readFileSync(HELP_FILE, 'utf8');
  const known = new Set([...help.matchAll(/^\s{2}(\w+):\s*\{/gm)].map((m) => m[1]));
  assert.ok(known.size >= 15, `帮助条目过少：${known.size}`);

  const missing = [];
  const unknown = [];
  for (const f of fs.readdirSync(PAGES_DIR).filter((n) => /\.jsx?$/.test(n))) {
    const src = fs.readFileSync(path.join(PAGES_DIR, f), 'utf8');
    for (const m of src.matchAll(/<PageHeader([\s\S]{0,240}?)(\/>|>)/g)) {
      const key = /help="([^"]+)"/.exec(m[1]);
      if (!key) missing.push(f);
      else if (!known.has(key[1])) unknown.push(`${f}:${key[1]}`);
    }
  }
  assert.deepStrictEqual(missing, [], `PageHeader 未挂 help：${missing.join(', ')}`);
  assert.deepStrictEqual(unknown, [], `help key 不存在：${unknown.join(', ')}`);
});

test('帮助：每条都有可执行步骤，不是空壳', () => {
  const help = fs.readFileSync(HELP_FILE, 'utf8');
  const blocks = [...help.matchAll(/^\s{2}(\w+):\s*\{([\s\S]*?)^\s{2}\},/gm)];
  assert.ok(blocks.length >= 15, '帮助条目解析失败');
  for (const [, key, body] of blocks) {
    assert.ok(/title:\s*'[^']+'/.test(body), `${key} 缺少 title`);
    const arr = /steps:\s*\[([\s\S]*?)\],/.exec(body);
    const steps = arr ? (arr[1].match(/'/g) || []).length / 2 : 0;
    assert.ok(steps >= 2, `${key} 步骤过少（${steps}）`);
  }
});

// ─────────────────────────────────────────────────────────────
// 语义色不得再被"按色相"映射反
// ─────────────────────────────────────────────────────────────
const SRC = path.join(__dirname, '../../frontend/src');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(js|jsx|css)$/.test(e.name)) out.push(p);
  }
  return out;
}
const ALL_SRC = walk(SRC);
const rel = (p) => path.relative(SRC, p);

test('全站不得残留硬编码十六进制色（令牌定义文件除外）', () => {
  // 2026-11-13: user-authorized blue homepage palette is a scoped token definition, not a global theme change.
  const allow = new Set(['theme/tokens.js', 'index.css', 'components/dashboard/homePalette.css']);
  const bad = [];
  for (const f of ALL_SRC) {
    if (allow.has(rel(f))) continue;
    // 只扫代码：注释里记录事故色值是合理的（见 stripComments 的说明）
    const hits = (readCode(f).match(/#[0-9a-fA-F]{6}\b/g) || []);
    if (hits.length) bad.push(`${rel(f)}: ${[...new Set(hits)].join(',')}`);
  }
  assert.deepStrictEqual(bad, [], `硬编码色应改为 var(--token)：\n${bad.join('\n')}`);
});

test('不得再向 antd 传预设色名（会冒出多色标签）', () => {
  // 既查 JSX 属性 color="blue"，也查映射对象里的 color: 'blue'（今天在 Agent/通知中心各漏了一批）
  const PRESET = /(?:\bcolor\s*[=:]\s*)["'](geekblue|processing|purple|warning|gold|cyan|blue|volcano|success|error|orange|red|green|lime|magenta|default)["']/;
  const bad = [];
  for (const f of ALL_SRC) {
    if (!/\.(js|jsx)$/.test(f)) continue;
    const src = fs.readFileSync(f, 'utf8');
    src.split('\n').forEach((line, i) => {
      if (PRESET.test(line)) bad.push(`${rel(f)}:${i + 1}`);
    });
  }
  assert.deepStrictEqual(bad, [], `应改为 color="var(--token)"：\n${bad.join('\n')}`);
});

test('风险/落后走 --down，达成/完成走 --up（语义不得倒置）', () => {
  const src = fs.readFileSync(path.join(SRC, 'utils/constants.js'), 'utf8');
  const pick = (k) => new RegExp(`'${k}':\\s*\\{[^}]*border: '(var\\(--\\w+\\))'`).exec(src)?.[1];
  assert.strictEqual(pick('完成'), 'var(--up)', '完成必须是达成红');
  assert.strictEqual(pick('风险'), 'var(--down)', '风险必须是落后绿');
  assert.strictEqual(pick('进行中'), 'var(--graphite)', '进行中必须是中性石墨');
  assert.strictEqual(pick('未启动'), 'var(--mute)', '未启动必须是静默灰');

  // 达成概率越高越好：半环仪表的取色阈值。Gauge 已随死码清理下线，
  // 文件在才校验——避免"删掉一个没人用的组件"反过来弄挂语义契约测试。
  const gPath = path.join(SRC, 'components/ui/Gauge.jsx');
  if (fs.existsSync(gPath)) {
    const m = /toneOf = \(p\) => \(p >= 70 \? '(\w+)'/.exec(fs.readFileSync(gPath, 'utf8'));
    assert.strictEqual(m && m[1], 'up', '高达成概率必须是达成红');
  }
});

test('图表调色板按语义命名取色，不是按原色相', () => {
  for (const f of ['components/cps/CpsDashboardTab.js', 'components/cps/CpsForecastTab.js', 'pages/ForecastPage.js', 'components/aso/AsoDashboardTab.js']) {
    const src = fs.readFileSync(path.join(SRC, f), 'utf8');
    const blk = /const COLORS = lazyPalette\(\{([\s\S]*?)\}\);/.exec(src);
    assert.ok(blk, `${f} 未使用 lazyPalette`);
    assert.match(blk[1], /success: 'up'/, `${f}: success 应取 up（达成红）`);
    assert.match(blk[1], /error: 'down'/, `${f}: error 应取 down（落后绿）`);
  }
});

test('ECharts option 必须经 resolveChartColors（canvas 不认 CSS 变量）', () => {
  const bad = [];
  for (const f of ALL_SRC) {
    if (!/\.(js|jsx)$/.test(f)) continue;
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/<ReactEChartsCore[^>]*?option=\{([^}]*(?:\}[^>]*?)??)\}/g)) {
      if (!m[1].includes('resolveChartColors')) bad.push(`${rel(f)}: option={${m[1].slice(0, 40)}}`);
    }
  }
  assert.deepStrictEqual(bad, [], `图表 option 未解析 CSS 变量：\n${bad.join('\n')}`);
});

test('圆角只允许令牌值 / 阴影只允许令牌 / 零渐变（2026-08-19 契约 v2）', () => {
  // v2 契约：交互控件 2px（--r-ctl）、数据面 0（--r-data）、圆点 50%；
  // 阴影只允许两枚令牌 --shadow-raise（L2 抬升）与 --shadow-float（L3 浮层），
  // 以及令牌自身的定义处（index.css / tokens.js）。其余一律不许写死数值。
  const bad = [];
  for (const f of ALL_SRC) {
    const src = fs.readFileSync(f, 'utf8');
    const isTokenFile = /index\.css$|theme\/tokens\.js$/.test(f);
    const lines = src.split('\n');
    lines.forEach((line, i) => {
      const at = `${rel(f)}:${i + 1}`;
      // 圆角：数值只允许 0 / 2 / 50% / var(--r-*)；50% 是圆点
      const rm = line.match(/border-?[Rr]adius:\s*['"]?([^;,'"}]+)/);
      if (rm) {
        const v = rm[1].trim();
        const ok = /^(0|0px|4|4px|6|6px|8|8px|50%|var\(--r-(ctl|card|float|data)\)|var\(--radius-[a-z]+\)|9999px)$/.test(v)
          || /var\(--r-|var\(--radius-/.test(v);
        if (!ok && !isTokenFile) bad.push(`${at} 圆角 ${v}`);
      }
      const ctx = `${lines[i - 1] || ''}\n${line}`;
      if (/-gradient\(/.test(line) && !/mask-image|skeleton|texture|tint/i.test(ctx)) bad.push(`${at} 渐变`);
      // 阴影：0 0 0 Npx 是焦点环/脉冲放行；令牌引用放行；令牌定义文件放行
      const sm = line.match(/box-?[Ss]hadow:\s*['"]?([^;'"}]+?)(?=['";}]|,\s*[a-zA-Z]+:|$)/);
      if (sm && !isTokenFile) {
        const v = sm[1].trim();
        const ok = /^(none|0 0 0|var\(--shadow-(raise|float|lg|xl|modal)\)|inset)/.test(v) || /var\(--shadow-/.test(v);
        if (!ok) bad.push(`${at} 阴影 ${v}`);
      }
    });
  }
  assert.deepStrictEqual(bad, [], `契约 v2.1：圆角只用令牌(控件 4/卡 6/弹层 8/数据 0)、阴影只用 --shadow-raise/--shadow-float、零渐变：\n${bad.join('\n')}`);
});

test('用到的标识符必须有对应导入（漏 import 时构建不一定报错）', () => {
  // 踩过两次：图标 BulbOutlined、dayjs 都是"用了没导入"，
  // 但打包时被其他模块的全局副作用兜住，直到运行时才炸。
  const WATCH = ['dayjs', 'moment', 'echarts', 'useState', 'useEffect', 'useMemo', 'useCallback', 'useRef', 'useNavigate', 'useSearchParams'];
  const bad = [];
  for (const f of ALL_SRC) {
    if (!/\.(js|jsx)$/.test(f)) continue;
    // 同样只看代码：注释里解释 useSearchParams / dayjs 的行为不该算「用到」
    const src = readCode(f);
    const body = src.replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?$/gm, '');

    for (const id of WATCH) {
      const used = new RegExp(`\\b${id}\\s*[.(]`).test(body);
      const imported = new RegExp(`^import\\s+(?:\\*\\s+as\\s+)?${id}\\b|\\b${id}\\b[^\\n]*from\\s+['"]|\\{[^}]*\\b${id}\\b[^}]*\\}\\s*from`, 'm').test(src);
      if (used && !imported) bad.push(`${rel(f)}: 用到 ${id} 但未导入`);
    }

    // antd 图标：JSX 里出现 <XxxOutlined /> 就必须在 import 里
    const usedIcons = new Set([...body.matchAll(/<([A-Z]\w*(?:Outlined|Filled|TwoTone))\b/g)].map((m) => m[1]));
    const importedIcons = new Set();
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]@ant-design\/icons['"]/g)) {
      m[1].split(',').forEach((x) => importedIcons.add(x.trim()));
    }
    for (const ic of usedIcons) {
      if (!importedIcons.has(ic)) bad.push(`${rel(f)}: 用到图标 ${ic} 但未导入`);
    }
  }
  assert.deepStrictEqual(bad, [], `缺少导入：\n${bad.join('\n')}`);
});

test('页面里调用的 setXxx / 局部函数必须有对应声明（防清死代码时漏删调用点）', () => {
  // 今天真踩到：删了 const [dataLoaded, setDataLoaded] 却留了 setDataLoaded(true)，
  // vite 构建不报错，首页运行时才抛 ReferenceError。
  const bad = [];
  const PAGES = path.join(SRC, 'pages');
  // Check production pages, not test framework methods such as vi.setSystemTime.
  for (const f of fs.readdirSync(PAGES).filter((n) => /\.jsx?$/.test(n) && !/\.test\.jsx?$/.test(n))) {
    const src = fs.readFileSync(path.join(PAGES, f), 'utf8');
    // 声明集合：useState 的两个名、const/let/function 声明、导入名、形参
    const declared = new Set();
    for (const m of src.matchAll(/const \[(\w+), (\w+)\]/g)) { declared.add(m[1]); declared.add(m[2]); }
    for (const m of src.matchAll(/(?:const|let|var|function)\s+(\w+)/g)) declared.add(m[1]);
    for (const m of src.matchAll(/import\s+(?:\{([^}]*)\}|(\w+))/g)) {
      if (m[1]) m[1].split(',').forEach((x) => declared.add(x.trim().split(/\s+as\s+/).pop()));
      if (m[2]) declared.add(m[2]);
    }
    for (const m of src.matchAll(/\(\s*\{([^}]*)\}\s*\)\s*(?:=>|\{)/g)) {
      m[1].split(',').forEach((x) => declared.add(x.trim().split(/[:=]/)[0].trim()));
    }
    // 调用点：setXxx( 形式
    for (const m of src.matchAll(/\b(set[A-Z]\w+)\s*\(/g)) {
      const name = m[1];
      if (!declared.has(name) && !/^set(Timeout|Interval|Property|Attribute|Item|State|Fields?Value)$/.test(name)) {
        bad.push(`pages/${f}: 调用了 ${name}() 但没有声明`);
      }
    }
  }
  assert.deepStrictEqual([...new Set(bad)], [], `未声明的调用：\n${[...new Set(bad)].join('\n')}`);
});

test('React hooks 不得出现在早退 return 之后（今天已踩两次）', () => {
  // 只看函数组件的顶层语句：遇到第一个顶层 `if (...) return` 后，
  // 之后再出现顶层 useState/useEffect/useMemo/useCallback/useRef 即违规。
  const bad = [];
  for (const f of ALL_SRC) {
    if (!/\.(js|jsx)$/.test(f)) continue;
    const src = fs.readFileSync(f, 'utf8');
    // 组件：function Xxx(...) { ... }  或 const Xxx = (...) => { ... }，只取大写开头
    const comps = [...src.matchAll(/^(?:export\s+default\s+)?function\s+([A-Z]\w*)\s*\([^)]*\)\s*\{$/gm)];
    for (const c of comps) {
      // 粗略取函数体：从这一行到下一个顶格 `}` 
      const start = c.index + c[0].length;
      const endM = /^\}/m.exec(src.slice(start));
      if (!endM) continue;
      const body = src.slice(start, start + endM.index);
      const lines = body.split('\n');
      let sawReturn = -1;
      for (let i = 0; i < lines.length; i += 1) {
        const l = lines[i];
        // 顶层缩进两格的语句
        if (!/^  \S/.test(l)) continue;
        if (sawReturn < 0 && /^  if\s*\(.*\)\s*return\b/.test(l)) sawReturn = i;
        if (sawReturn < 0 && /^  if\s*\(.*\)\s*\{$/.test(l) && /^\s+return\b/.test(lines[i + 1] || '') && /^  \}/.test(lines[i + 2] || '')) sawReturn = i;
        if (sawReturn >= 0 && /^  (?:const\s+\[?\w+.*=\s*)?use(State|Effect|Memo|Callback|Ref|Context)\s*\(/.test(l)) {
          bad.push(`${rel(f)} · ${c[1]}：第 ${sawReturn + 1} 行早退之后仍有 hook（第 ${i + 1} 行）`);
          break;
        }
      }
    }
  }
  assert.deepStrictEqual(bad, [], `hooks 顺序违规：\n${bad.join('\n')}`);
});

test('JSX 里用到的组件必须在本文件声明或导入（防误删辅助函数）', () => {
  // 今天真踩到：替换 AchievementHero 时把中间的 WowTag 一并删了，构建不报错，页面运行时抛 ReferenceError
  const bad = [];
  for (const f of ALL_SRC) {
    if (!/\.(js|jsx)$/.test(f)) continue;
    const src = fs.readFileSync(f, 'utf8');
    // 去掉注释里的示例代码，避免把 // 用法：<Button/> 当真实用法
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const used = new Set([...code.matchAll(/<([A-Z][A-Za-z0-9_]*)[\s/>]/g)].map((m) => m[1]));
    if (!used.size) continue;
    const declared = new Set();
    for (const m of src.matchAll(/(?:function|const|let|var|class)\s+([A-Z][A-Za-z0-9_]*)/g)) declared.add(m[1]);
    for (const m of src.matchAll(/import\s+([A-Z][A-Za-z0-9_]*)\s*(?:,|from)/g)) declared.add(m[1]);
    for (const m of src.matchAll(/import\s+(?:[A-Za-z0-9_]+\s*,\s*)?\{([^}]*)\}/g)) {
      m[1].split(',').forEach((x) => declared.add(x.trim().split(/\s+as\s+/).pop().trim()));
    }
    for (const m of src.matchAll(/const\s+\{([^}]*)\}\s*=/g)) m[1].split(',').forEach((x) => declared.add(x.trim().split(':').pop().trim()));
    // 成员访问形式 <Foo.Bar> 只需 Foo 已声明
    for (const u of used) {
      const root = u.split('.')[0];
      if (!declared.has(root) && !declared.has(u)) bad.push(`${rel(f)}: <${u}> 未声明/未导入`);
    }
  }
  assert.deepStrictEqual([...new Set(bad)], [], `未定义的组件：\n${[...new Set(bad)].join('\n')}`);
});

// ─────────────────────────────────────────────────────────────
// 2026-08-19 review 发现的两个真 bug，加测试锁死
// ─────────────────────────────────────────────────────────────
test('HeroBand 必须过滤空指标（部门用户没有利润指标时不能画 0 值主角卡）', () => {
  const src = read('components/ui/HeroBand.jsx');
  assert.ok(/hasContent/.test(src), '需要 hasContent 判定');
  assert.ok(/cards\s*=\s*\[gmv, profit\]\.filter\(hasContent\)/.test(src), '两张卡都要过一遍 hasContent');
  assert.ok(/hero-solo/.test(src) || /cards\.length > 1/.test(src), '只剩一张卡时要整宽而不是留半屏空');
});

test('403 是权限不是故障：取数失败提示必须区分（notifyFetchError）', () => {
  const util = read('utils/constants.js');
  assert.ok(/export function notifyFetchError/.test(util), 'utils 需要 notifyFetchError');
  // 判的是响应体上的 code（axios 拦截器 reject 的是响应体本身），不是 err.response.status。
  // 只锁"403 必须单独成一支"，不锁具体写法 —— 现实现同时兼容 err.code 与 err.status。
  assert.ok(/err\?\.code/.test(util), '要读 err.code');
  assert.ok(/=== 403/.test(util), '403 必须单独成一支，不能混进泛化文案');
  // 主控台必须有独立的 forbidden 分支，而不是笼统报"加载失败"
  const dash = read('pages/DashboardPage.js');
  assert.ok(/setForbidden\(true\)/.test(dash), '主控台需要 forbidden 分支');
  assert.ok(/没有这个页面的权限/.test(dash), '文案要说清是权限');
  assert.ok(/homeRouteFor/.test(dash), '要给出"去我的工作台"的出口');
  // 登录后按权限落地，而不是硬编码 /
  const login = read('pages/LoginPage.js');
  assert.ok(/homeRouteFor/.test(login), '登录跳转要按权限');
});

test('探针支持 as 参数：验收不能只覆盖超管视角', () => {
  const probe = fs.readFileSync(path.join(__dirname, '../scripts/lib/probe.js'), 'utf8');
  assert.ok(/as\s*=\s*null/.test(probe), 'probe.open 需要 as 参数');
  assert.ok(/找不到账号/.test(probe), '账号不存在要显式报错，而不是静默回退超管');
});

// ── 2026-08-20 review 修复的回归护栏 ─────────────────────────────
test('录入台五个保存按钮必须带提交锁（服务端无去重，双击就会多一条）', () => {
  const src = fs.readFileSync(path.join(SRC, 'pages/DataEntryPage.js'), 'utf8');
  const submits = (src.match(/htmlType="submit"/g) || []).length;
  const guarded = (src.match(/htmlType="submit" loading=\{isSubmitting\}/g) || []).length;
  assert.ok(submits > 0, '录入台应当有提交按钮');
  assert.strictEqual(guarded, submits, `${submits} 个提交按钮里只有 ${guarded} 个带 loading 锁`);
  assert.ok(/useSubmitGuard/.test(src), '必须接 useSubmitGuard，不能各写各的 loading');
});

test('useSubmitGuard 的锁必须是 ref，不能只靠 state', () => {
  const src = fs.readFileSync(path.join(SRC, 'hooks/useSubmitGuard.js'), 'utf8');
  assert.ok(/locked\.current/.test(src), '同一 tick 内的两次点击拿到同一个闭包，state 守卫会双双放行');
  assert.ok(!/\}, \[submitFn, isSubmitting/.test(src), 'isSubmitting 不该进 useCallback 依赖');
});

test('绩效季度求和必须 ||0：主控台与周报口径不得分叉', () => {
  const dash = fs.readFileSync(path.join(__dirname, '../src/controllers/dashboardController.js'), 'utf8');
  const wk = fs.readFileSync(path.join(__dirname, '../src/services/weeklyReportService.js'), 'utf8');
  // 主控台已不再做绩效季度求和（预警分布无消费方，已删）；若重新引入，必须同样 ||0。
  for (const [name, src, required] of [['dashboardController', dash, false], ['weeklyReportService', wk, true]]) {
    const m = /const totalTarget = .*q1_target.*\n/.exec(src);
    if (!m && !required) continue;
    assert.ok(m, `${name} 里没找到绩效季度求和`);
    assert.ok(/\(parseFloat\(p\.q1_target\) \|\| 0\)/.test(m[0]),
      `${name}: 空季度会让 parseFloat 返回 NaN 污染整个和，该行会被静默丢掉`);
  }
});

test('交互态（hover/focus/选中）不得用 --up：红只留给数据', () => {
  const css = fs.readFileSync(path.join(SRC, 'styles/shell.css'), 'utf8');
  const bad = [];
  for (const line of css.split('\n')) {
    // 只看交互伪类的规则行，且只看会形成"交互反馈"的属性
    if (!/:(hover|focus|focus-visible|active)\b/.test(line)) continue;
    if (!/var\(--up\)/.test(line)) continue;
    // 数据元素的悬停高亮本来就该是数据色（柱/条/格/点）
    if (/\.(bar|spark|hm-|fg-k|qb-k|dot|cell|tick|delta|trend|ticker)/.test(line)) continue;
    bad.push(line.trim().slice(0, 100));
  }
  assert.deepStrictEqual(bad, [], '这些交互态用了达成红，应改 --accent:\n' + bad.join('\n'));
});

// ── 品牌一期护栏(2026-08-22 品牌 95 分方案 · 一期)────────────────
test('品牌标必须是图形标,不许退回字母简写', () => {
  const s = fs.readFileSync(path.join(SRC, 'components/ui/BrandMark.jsx'), 'utf8');
  assert.ok(/<svg/.test(s) && /d="M3 17h4l3-6 3 9 4-14"/.test(s),
    '品牌标「脉冲上行」= 心跳走成上行线 + 收盘印;字母简写不是品牌');
  assert.ok(!/>L</.test(s), '不得回退到字母 L');
});

test('侧栏导航图标必须全部走 LedgerIcon(同屏不许两种线宽)', () => {
  const s = fs.readFileSync(path.join(SRC, 'components/ui/navConfig.js'), 'utf8');
  const antd = (s.match(/<\w+Outlined\s*\/>/g) || []).length;
  const ledger = (s.match(/<LedgerIcon name="/g) || []).length;
  assert.strictEqual(antd, 0, `navConfig 仍有 ${antd} 个 antd 图标,与 Ledger 的 1.5px 方端点线宽打架`);
  assert.ok(ledger >= 17, `Ledger 图标应覆盖全部导航项,当前 ${ledger}`);
});

test('Ledger 图标几何规范:1.5 线宽 + 方端点 + 尖角', () => {
  const s = fs.readFileSync(path.join(SRC, 'components/ui/LedgerIcon.jsx'), 'utf8');
  assert.ok(/strokeWidth="1\.5"/.test(s), 'stroke 必须恒定 1.5');
  assert.ok(/strokeLinecap="square"/.test(s) && /strokeLinejoin="miter"/.test(s),
    '方形端点 + 尖角折线是这套图标的性格,呼应数据面 0 圆角');
  assert.ok(/viewBox="0 0 24 24"/.test(s), '统一 24 网格');
});

test('顶栏 HUD 玻璃三要素齐全且有兜底', () => {
  const css = fs.readFileSync(path.join(SRC, 'styles/shell.css'), 'utf8');
  const i = css.indexOf('.topbar {');
  const block = css.slice(i, i + 900);
  assert.ok(/backdrop-filter: blur\(var\(--glass-blur\)\) saturate\(180%\)/.test(block),
    '缺 saturate 的玻璃只是磨砂塑料');
  assert.ok(/inset 0 1px 0 var\(--glass-hi\)/.test(block), '缺内侧高光边就没有「厚度」');
  assert.ok(/@supports not \(\(backdrop-filter/.test(css), '玻璃是增强不是依赖,必须有实底兜底');
});

test('浮层圆角为 10px(v3 上调,承托玻璃厚度)', () => {
  const s = fs.readFileSync(path.join(SRC, 'index.css'), 'utf8');
  assert.ok(/--r-float:\s*10px/.test(s), '浮层圆角应为 10px');
});


test('全站零 antd 图标：图标系统只能是自绘的 Ledger Icons', () => {
  // v1.78 收编了最后 79 个 antd 图标。混用的代价是同屏出现两种线宽与端点形状
  // （antd 是圆端点圆折角，Ledger 是 1.5px 方端尖角），这种不一致一眼可见。
  // 这条守卫存在的意义是：以后随手 import 一个 antd 图标救急，会在这里被拦下。
  const bad = [];
  for (const f of ALL_SRC) {
    if (!/\.(js|jsx)$/.test(f)) continue;
    const src = fs.readFileSync(f, 'utf8');
    if (/@ant-design\/icons/.test(src)) bad.push(`${rel(f)}: 引入了 @ant-design/icons`);
    const used = [...src.matchAll(/\b([A-Z][A-Za-z]*(?:Outlined|Filled|TwoTone))\b/g)].map((m) => m[1]);
    if (used.length) bad.push(`${rel(f)}: 用到 antd 图标 ${[...new Set(used)].join('、')}`);
  }
  assert.deepStrictEqual(bad, [], `图标必须走 <LedgerIcon name="..." />：\n${bad.join('\n')}`);
});

test('Ledger 图标：引用的 name 必须真实存在（拼错会静默渲染成空）', () => {
  // LedgerIcon 对未知 name 是静默返回 null —— 这是对的（不能让一个拼错的名字炸掉整页），
  // 但代价是拼错时界面上只是少了个图标，没人会发现。所以在测试里查死。
  const iconSrc = fs.readFileSync(
    path.join(__dirname, '../../frontend/src/components/ui/LedgerIcon.jsx'), 'utf8');
  const known = new Set([...iconSrc.matchAll(/^  ([a-zA-Z]+): /gm)].map((m) => m[1]));
  assert.ok(known.size >= 90, `Ledger 图标数异常：${known.size}`);
  const bad = [];
  for (const f of ALL_SRC) {
    if (!/\.(js|jsx)$/.test(f) || /LedgerIcon\.jsx$/.test(f)) continue;
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/<LedgerIcon[^>]*\bname="([^"]+)"/g)) {
      if (!known.has(m[1])) bad.push(`${rel(f)}: 未知图标 name="${m[1]}"`);
    }
  }
  assert.deepStrictEqual(bad, [], bad.join('\n'));
});

test('季度好坏判定只能有一个出处（不许任何页面复刻 pace 口径）', () => {
  // QuarterCards 曾自己复刻了一份 toneOf，且把「基本同步」判成 downSoft(风险绿)，
  // 于是同一张卡上「领先 2.4%」是达成红、紧挨着的完成率大数字却是风险绿 ——
  // 同一件事给出两个相反的信号。口径只能有一个出处。
  const bad = [];
  for (const f of ALL_SRC) {
    if (!/\.(js|jsx)$/.test(f) || /theme\/tokens\.js$/.test(f)) continue;
    const src = fs.readFileSync(f, 'utf8');
    // 复刻特征：完成率与时间进度在页面里直接比较阈值；函数改名也必须抓到。
    const copiedThreshold = /(?:completion_rate|\brate\b|\batt\b)[^\n]{0,80}>=\s*(?:\w+\s*[-+]\s*5|90|60)/.test(src)
      || /(?:rate|att)\s*-\s*(?:timeProgress|time_progress|tp)[^\n]{0,80}>=\s*-?5/.test(src)
      || /const\s+\w*[Tt]oneOf\s*=\s*\(\s*rate\s*,\s*tp\s*\)/.test(src);
    if (copiedThreshold) {
      bad.push(`${rel(f)}: 自己实现了 pace 判定，应改用 paceTokenName`);
    }
  }
  assert.deepStrictEqual(bad, [], bad.join('\n'));
});

test('图形色不许直接当文字色用（对比度不够）', () => {
  // --mute 是轨道/禁用的图形色（白底 1.4:1），--upSoft/--downSoft 是进度填充色
  // （白底 2.9:1 / 2.7:1）。当文字必须走 --faint / --upSoftText / --downSoftText。
  //
  // 只查两类位置：CSS 文件里的 color:（那里 color 一定是文字色），
  // 以及 JS 里带 style 的行（内联样式）。**不查**普通配置对象里的 color 字段 ——
  // 那些多半喂给 <Tag color={...}>，在 antd 里是背景色，而本项目的 .ant-tag-has-color
  // 还会再叠一层 tint 压成浅底、文字走墨色，实测 12:1 以上，拦它是假阳性。
  const bad = [];
  for (const f of ALL_SRC) {
    if (!/\.(css|js|jsx)$/.test(f) || /index\.css$|theme\/tokens\.js$/.test(f)) continue;
    const isCss = /\.css$/.test(f);
    const src = fs.readFileSync(f, 'utf8');
    src.split('\n').forEach((line, i) => {
      if (!isCss && !/style\s*[=:]/.test(line)) return;
      if (/(^|[^-\w])color:\s*['"]?var\(--(mute|upSoft|downSoft)\)/.test(line)
        && !/border-color|background|caret|outline|accent-color|text-decoration/.test(line)) {
        bad.push(`${rel(f)}:${i + 1} 用图形色当文字色：${line.trim().slice(0, 70)}`);
      }
    });
  }
  assert.deepStrictEqual(bad, [], `改用 --faint / --upSoftText / --downSoftText：\n${bad.join('\n')}`);
});

test('notifyFetchError 的错误变量必须来自最近的 catch（否则运行时 ReferenceError）', () => {
  // 批量把 message.error('保存失败') 换成 notifyFetchError(e, ...) 时踩到的：
  // 有的 catch 写的是 (err)、有的是无绑定的 `catch {`，变量对不上就是一枚
  // 只有走到失败分支才会引爆的 ReferenceError —— 而失败分支恰恰最少被测到。
  const bad = [];
  for (const f of ALL_SRC) {
    if (!/\.(js|jsx)$/.test(f)) continue;
    const src = readCode(f);
    // 跳过定义处（function notifyFetchError(err, ...)），只查调用点
    for (const m of src.matchAll(/(?<!function\s)notifyFetchError\((\w+)\s*,/g)) {
      const head = src.slice(0, m.index);
      // 绑定来源有两类，都算数（2026-09-02 第七轮审计）：
      //   1. catch 的形参 —— 原始意图
      //   2. 外层函数的形参 —— 把「怎么报错」抽成 reportXxxError(err) 这种小函数是
      //      好写法，不该被守卫判成「不在任何 catch 里」。DepartmentSelect 的
      //      reportDeptError(err) 就是这样被误报的，而它的调用点确实在 catch 里。
      // 判据仍然严格：取「调用点之前最近的一次绑定」，名字必须对得上，
      // 所以真正的错拼（catch(err) 里写 notifyFetchError(e)）照样会红。
      const binds = [...head.matchAll(
        /catch\s*\(\s*(\w+)\s*\)|\.catch\(\s*\(?\s*(\w+)\s*\)?\s*=>|function\s+\w+\s*\(\s*(\w+)\s*[,)]|=>\s*\{|\(\s*(\w+)\s*\)\s*=>/g,
      )];
      const last = binds[binds.length - 1];
      const bound = last && (last[1] || last[2] || last[3] || last[4]);
      if (!bound) { bad.push(`${rel(f)}: notifyFetchError(${m[1]}) 不在任何 catch 里`); continue; }
      if (bound !== m[1]) bad.push(`${rel(f)}: catch(${bound}) 却用了 ${m[1]}`);
    }
  }
  assert.deepStrictEqual(bad, [], bad.join('\n'));
});

test('notifyFetchError 必须真的能弹出提示（曾经取的全局从未被赋值）', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '../../frontend/src/utils/constants.js'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
  assert.ok(!/window\.__antdMessage/.test(code),
    'window.__antdMessage 从未被任何代码赋值，取它等于永远拿不到 message 实例，所有调用点都在静默失败');
  assert.ok(/import \{[^}]*message[^}]*\} from 'antd'/.test(src), '应直接使用 antd 的 message 实例');
  // 失败原因要分类，不能一律回退成一句泛化文案
  for (const kw of ['403', '401', 'timeout', 'Network Error', '>= 500']) {
    assert.ok(src.includes(kw), `notifyFetchError 缺少 ${kw} 的分支`);
  }
});

test('字号只允许字阶值（2026-08-23 设计标准审计后锁定）', () => {
  // 字阶：11.5 / 13 / 14.5 / 17 / 22 / 30 + 展示大数 26 / 36 / 40。
  // 审计前散落着 10/11/12/13.5/15/16/20 —— 每个野值都是一次「顺手写死」，
  // 攒多了同屏就是七八种近似字号，这正是「规矩但简陋」的来源。
  // CSS 侧豁免 @media 块（移动端有独立字阶，下限 12.5）。
  const SCALE = new Set([11.5, 13, 14.5, 17, 22, 26, 30, 36, 40]);
  const bad = [];
  for (const f of ALL_SRC) {
    const src = fs.readFileSync(f, 'utf8');
    if (/\.(js|jsx)$/.test(f)) {
      // JS 内联：fontSize: 13 / fontSize: compact ? 11.5 : 13 / fontSize: '13px'
      for (const m of src.matchAll(/fontSize:\s*(?:compact\s*\?\s*([\d.]+)\s*:\s*)?['"]?([\d.]+)/g)) {
        for (const v of [m[1], m[2]]) {
          if (v && !SCALE.has(Number(v))) bad.push(`${rel(f)} fontSize ${v}`);
        }
      }
    } else if (/\.css$/.test(f) && !/index\.css$/.test(f)) {
      // CSS：逐行跟踪 @media 深度，媒体块内走移动端字阶不查
      let depth = 0, inMedia = 0;
      src.split('\n').forEach((line, i) => {
        if (/@media/.test(line)) inMedia = depth + 1;
        depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
        if (inMedia && depth < inMedia) inMedia = 0;
        if (inMedia) return;
        const m = line.match(/font-size:\s*([\d.]+)px/);
        if (m && !SCALE.has(Number(m[1]))) bad.push(`${rel(f)}:${i + 1} font-size ${m[1]}px`);
      });
    }
  }
  assert.deepStrictEqual([...new Set(bad)], [], `字号出阶：\n${[...new Set(bad)].join('\n')}`);
});

test('homepage color tokens stay local and cannot redefine or style the global theme', () => {
  const palette = require('../../frontend/node_modules/postcss').parse(read('components/dashboard/homePalette.css'));
  palette.walkRules(rule => assert.ok(rule.selectors.every(selector => selector.includes('.mh-home') && !selector.includes(':root')), rule.selector));
  palette.walkDecls(declaration => assert.ok(declaration.prop.startsWith('--mh-'), declaration.prop));
});
