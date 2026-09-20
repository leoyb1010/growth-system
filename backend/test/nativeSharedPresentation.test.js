const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const base = path.resolve(__dirname, '../../ios/GrowthApp/Sources');
const read = file => fs.readFileSync(path.join(base, file), 'utf8');
const theme = read('Design/Theme.swift'), components = read('Design/Components.swift'), motion = read('Design/Motion.swift');
function color(name, dark = false) {
  const match = theme.match(new RegExp(`static let ${name}\\s*= adaptive\\(light: 0x([A-Fa-f0-9]{6}), dark: 0x([A-Fa-f0-9]{6})`));
  assert.ok(match, 'Missing native color ' + name);
  return match[dark ? 2 : 1].match(/../g).map(v => parseInt(v, 16) / 255);
}
const luminance = rgb => rgb.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
const tint = (fg, bg, alpha) => fg.map((v, i) => v * alpha + bg[i] * (1 - alpha));
const section = (source, from, to) => source.slice(source.indexOf(from), to ? source.indexOf(to, source.indexOf(from)) : undefined);
test('native readable semantic text tokens retain exact brand palette and pace delegates to one existing rule', () => {
  assert.deepEqual(color('upSoftText'), [162, 81, 70].map(v => v / 255));
  assert.deepEqual(color('downSoftText'), [57, 115, 86].map(v => v / 255));
  assert.deepEqual(color('upSoftText', true), [226, 123, 108].map(v => v / 255));
  assert.deepEqual(color('downSoftText', true), [93, 180, 141].map(v => v / 255));
  const fn = section(theme, 'static func rateTextColor', '// MARK: 状态色');
  assert.match(fn, /paceTone\(rate, timeProgress\)/); assert.match(fn, /case \.near:\s*return upSoftText/);
});
test('contrast is calibrated and old bad combinations fail while actual new token pairs pass in both themes', () => {
  assert.equal(ratio([0, 0, 0], [1, 1, 1]), 21);
  const pass = (fg, bg) => assert.ok(ratio(fg, bg) >= 4.6, `contrast ${ratio(fg, bg)}`);
  assert.throws(() => pass([1, 1, 1], color('accent', true)), 'old dark selected white text must fail');
  assert.throws(() => pass(color('mute'), tint(color('mute'), [1, 1, 1], 0.12)), 'old pending tag must fail');
  assert.throws(() => pass([1, 1, 1], color('upSoft')), 'old near hero white caption must fail');
  for (const dark of [false, true]) {
    pass(color('accentFg', dark), color('accent', dark));
    pass(color('textPrimary', dark), color('bgCard', dark));
    pass(color('textSecondary', dark), color('bgCard', dark));
    pass(color('upSoftText', dark), color('bgCard', dark));
    pass(color('downSoftText', dark), color('bgCard', dark));
    for (const name of ['mute', 'upSoft', 'down', 'up', 'graphite']) pass(color('textPrimary', dark), tint(color(name, dark), color('bgCard', dark), 0.12));
  }
});
test('source guard: controls use real buttons, selected semantics, 44pt hit areas and scaled unclipped typography', () => {
  const segmented = section(components, 'struct Segmented: View');
  assert.match(segmented, /Button/); assert.doesNotMatch(segmented, /onTapGesture/);
  assert.match(segmented, /Theme\.accentFg/); assert.match(segmented, /\.isSelected/);
  assert.match(segmented, /minHeight: 44/); assert.match(segmented, /dynamicTypeSize/);
  const hero = section(components, 'struct HeroMetric', '// MARK: - 小指标');
  assert.match(hero, /ScaledMetric/); assert.match(hero, /minHeight:/); assert.doesNotMatch(hero, /\.frame\(height: hClass/);
  assert.match(hero, /Theme\.bgCard/); assert.match(hero, /Theme\.rateTextColor/);
  const tag = section(components, 'struct StatusTag', 'struct SectionTitle');
  assert.match(tag, /Theme\.textPrimary/); assert.match(tag, /alignment: \.leading/); assert.doesNotMatch(tag, /foregroundStyle\(color\)/);
  const projects = read('Features/Projects/ProjectsView.swift');
  assert.match(projects, /Theme\.accentFg/); assert.match(projects, /minHeight: 44/);
});
test('source guard: running reduced-motion changes remove/settle effects without spring motion', () => {
  for (const [start, end] of [['private struct Shimmer', '// MARK: - View'], ['private struct ValueCommit', 'private struct Sheen'], ['private struct Sheen', 'extension View'], ['struct PulseDot', null]]) {
    const part = section(motion, start, end);
    assert.match(part, /onChange\(of: reduceMotion\)/, start); assert.match(part, /Motion\.withoutAnimation/, start);
  }
  const effects = motion.slice(motion.indexOf('struct AnimatableNumber'));
  assert.doesNotMatch(effects, /\.spring\(response:/);
  assert.match(motion, /static let valueFeedback/);
  assert.doesNotMatch(motion, /Animation\.spring/);
});
test('risk list does not borrow achievement-red priority color', () => {
  const source = read('Features/Dashboard/DetailViews.swift');
  const risk = section(source, 'struct RiskListView', '// MARK: - 驾驶舱');
  assert.doesNotMatch(risk, /Theme\.priorityColor/); assert.match(risk, /Theme\.down/);
});
