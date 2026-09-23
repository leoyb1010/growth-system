/**
 * Web / iOS 令牌一致性 —— 2026-08-23 漂移回归护栏。
 * ---------------------------------------------------------------------------
 * 两端的设计令牌没有共享来源，全靠人手同步，于是必然漂：
 *   · web 在 v3 把 --r-float 从 8 调到 10，iOS 的 radiusFloat 还停在 8；
 *   · iOS 的 App 图标落后了整整两代品牌（还是换品牌之前那张蓝色 PNG）。
 * 这两处都不会报错、不会崩，只会让两端看起来像两个产品。所以在测试里查死：
 * 语义色与圆角档位必须逐个对上，对不上就说清是哪一个。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const CSS = fs.readFileSync(path.join(__dirname, '../../frontend/src/index.css'), 'utf8');
const SWIFT = fs.readFileSync(
  path.join(__dirname, '../../ios/GrowthApp/Sources/Design/Theme.swift'), 'utf8');

/** :root 里的令牌值（只取浅色，深色两端各自适配） */
function cssVar(name) {
  const m = CSS.match(new RegExp(`--${name}:\\s*([^;]+);`));
  return m ? m[1].trim() : null;
}
/** Theme.swift 的 adaptive(light: 0xRRGGBB, ...) */
function swiftColor(name) {
  const m = SWIFT.match(new RegExp(`static let ${name}\\s*=\\s*adaptive\\(light:\\s*0x([0-9A-Fa-f]{6})`));
  return m ? `#${m[1].toUpperCase()}` : null;
}
function swiftAdaptive(name) {
  const m = SWIFT.match(new RegExp(`static let ${name}\\s*=\\s*adaptive\\(light:\\s*0x([0-9A-Fa-f]{6}),\\s*dark:\\s*0x([0-9A-Fa-f]{6})`));
  return m ? { light: `#${m[1].toUpperCase()}`, dark: `#${m[2].toUpperCase()}` } : null;
}
function swiftNum(name) {
  const m = SWIFT.match(new RegExp(`static let ${name}:\\s*CGFloat\\s*=\\s*([\\d.]+)`));
  return m ? Number(m[1]) : null;
}

test('语义色两端一致（红=达成 / 绿=风险 / 墨=交互）', () => {
  const pairs = [
    ['up', 'up', '达成红'],
    ['down', 'down', '风险绿'],
    ['accent', 'accent', '交互墨'],
    ['accent-fg', 'accentFg', '墨上前景'],
  ];
  const bad = [];
  for (const [css, swift, label] of pairs) {
    const a = (cssVar(css) || '').toUpperCase();
    const b = swiftColor(swift);
    if (!a || !b) { bad.push(`${label}: 取不到值（web=${a || 'nil'} ios=${b || 'nil'}）`); continue; }
    if (a !== b) bad.push(`${label}: web ${a} ≠ ios ${b}`);
  }
  assert.deepStrictEqual(bad, [], `设计令牌漂移：\n${bad.join('\n')}`);
});

test('设计令牌生成物必须新鲜且每主题键集合完整', () => {
  execFileSync(process.execPath, [path.join(__dirname, '../../scripts/export-tokens.js'), '--check'], { stdio: 'pipe' });
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '../../docs/client/design-tokens.json'), 'utf8'));
  // 2026-09-05 驾驶舱环廊式升级：+5（card / vig / railBg / accent-fg-soft / accent-fg-track），
  // 这五枚是 Web 专用的表面与合成色，iOS 不消费；键集合仍要求深浅完全对应。
  assert.equal(Object.keys(doc.color.light).length, 43);
  assert.deepStrictEqual(Object.keys(doc.color.light).sort(), Object.keys(doc.color.dark).sort());
  assert.deepStrictEqual(doc.radius, { control: 4, card: 6, float: 10, data: 0 });
  assert.deepStrictEqual(doc.motion, {
    fast: 120, base: 200, slow: 320, settle: 480,
    ease: 'cubic-bezier(.22, .61, .36, 1)',
  });
});

test('Web/iOS 两主题文字令牌与动效档位一致', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '../../docs/client/design-tokens.json'), 'utf8'));
  const pairs = [
    ['dim', 'textSecondary'],
    ['faint', 'textTertiary'],
  ];
  for (const [token, swift] of pairs) {
    const ios = swiftAdaptive(swift);
    assert.ok(ios, `iOS 缺 ${swift}`);
    assert.equal(ios.light, doc.color.light[token].toUpperCase(), `${token} 浅色漂移`);
    assert.equal(ios.dark, doc.color.dark[token].toUpperCase(), `${token} 深色漂移`);
  }
  const motion = fs.readFileSync(path.join(__dirname, '../../ios/GrowthApp/Sources/Design/Motion.swift'), 'utf8');
  // 2026-09-23：iOS 与 Web 用同一条缓动曲线（此前这里把系统 easeOut 钉死，等于保证两端手感不一致）
  const webEase = doc.motion.ease.match(/cubic-bezier\(([^)]+)\)/)[1].split(',').map((n) => Number(n));
  for (const [name, sec] of [['quick', '0.12'], ['standard', '0.20'], ['large', '0.32'], ['settle', '0.48']]) {
    const m = motion.match(new RegExp(`static let ${name} = Animation\\.timingCurve\\(([^)]*), duration: ${sec.replace('.', '\\.')}\\)`));
    assert.ok(m, `iOS Motion.${name} 必须是 timingCurve(…, duration: ${sec})`);
    assert.deepStrictEqual(m[1].split(',').map((n) => Number(n)), webEase, `iOS Motion.${name} 的曲线与 Web --ease 不一致`);
  }
  assert.doesNotMatch(motion, /Animation\.spring/);
  assert.doesNotMatch(motion, /static let (quick|standard|large|settle|resolve) = Animation\.easeOut/);
});

test('圆角四档两端一致（控件 4 / 卡片 6 / 浮层 10 / 数据面 0）', () => {
  const pairs = [['r-ctl', 'radiusControl'], ['r-card', 'radius'],
    ['r-float', 'radiusFloat'], ['r-data', 'radiusData']];
  const bad = [];
  for (const [css, swift] of pairs) {
    const a = Number(String(cssVar(css) || '').replace('px', ''));
    const b = swiftNum(swift);
    if (!Number.isFinite(a) || b == null) { bad.push(`${css}/${swift}: 取不到值`); continue; }
    if (a !== b) bad.push(`${css}: web ${a} ≠ ios ${swift} ${b}`);
  }
  assert.deepStrictEqual(bad, [], `圆角档位漂移：\n${bad.join('\n')}`);
});

test('品牌标两端同源：iOS 必须画同一条折线与同一枚收盘印', () => {
  const web = fs.readFileSync(
    path.join(__dirname, '../../frontend/src/components/ui/BrandMark.jsx'), 'utf8');
  const ios = fs.readFileSync(
    path.join(__dirname, '../../ios/GrowthApp/Sources/Design/BrandMark.swift'), 'utf8');
  // web 的折线顶点：d="M3 17h4l3-6 3 9 4-14" → 绝对坐标
  assert.ok(/M3 17h4l3-6 3 9 4-14/.test(web), 'web 品牌标折线变了，iOS 那份要同步');
  for (const pt of ['3, 17', '7, 17', '10, 11', '13, 20', '17, 6']) {
    assert.ok(ios.includes(`P(${pt})`), `iOS 品牌标缺顶点 P(${pt})`);
  }
  assert.ok(/18\.5 \* k, y: 4 \* k, width: 3\.5 \* k, height: 3\.5 \* k/.test(ios), 'iOS 收盘印几何不一致');
  assert.ok(/lineCap: \.square/.test(ios) && /lineJoin: \.miter/.test(ios), 'iOS 品牌标必须方端尖角');
  // App 图标必须由脚本生成，不许手工导出（手工导出正是它落后两代的原因）
  assert.ok(fs.existsSync(path.join(__dirname, '../../ios/tools/make-app-icon.js')),
    'App 图标生成脚本丢失，图标又会开始漂');
});

test('iOS 语义命名注释不许留旧口径（success 其实是达成红，不是绿）', () => {
  const av = fs.readFileSync(
    path.join(__dirname, '../../ios/GrowthApp/Sources/Design/AchievementViews.swift'), 'utf8');
  assert.ok(!/>=70 绿/.test(av),
    'AchievementViews 注释还写着「>=70 绿」，与实际映射相反，会误导下一个改这里的人');
});
