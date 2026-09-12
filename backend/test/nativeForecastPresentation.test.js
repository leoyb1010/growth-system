// Source and color-math contract only. This does not replace SwiftUI device rendering.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { contrast } = require('../scripts/lib/contrast');
const base = path.resolve(__dirname, '../../ios/GrowthApp/Sources');
const forecast = fs.readFileSync(path.join(base, 'Features/Business/ForecastView.swift'), 'utf8');
const achievement = fs.readFileSync(path.join(base, 'Design/AchievementViews.swift'), 'utf8');
const theme = fs.readFileSync(path.join(base, 'Design/Theme.swift'), 'utf8');

function checkBadge(source) {
  const card = source.slice(source.indexOf('private struct HorizonCard: View'));
  const mapping = card.match(/private var confColor: Color \{([\s\S]*?)\n    \}/)?.[1];
  assert.ok(mapping, 'confidence mapping exists');
  assert.match(mapping, /case "high": return Theme\.textPrimary/);
  assert.match(mapping, /case "medium": return Theme\.textSecondary/);
  assert.match(mapping, /default: return Theme\.textTertiary/);
  const badge = card.slice(card.indexOf('Text(confLabel)'), card.indexOf('Text("¥'));
  assert.match(badge, /font\(\.system\(size: 12\.5, weight: \.semibold\)\)/);
  assert.match(badge, /foregroundStyle\(Theme\.textPrimary\)/);
  assert.match(badge, /background\(confColor\.opacity\(0\.10\)\)/);
  assert.match(badge, /overlay\(alignment: \.leading\)/);
  assert.match(badge, /Rectangle\(\)\.fill\(confColor\)\.frame\(width: 2\)/);
  assert.doesNotMatch(badge, /Capsule|foregroundStyle\(confColor\)/);
}
function checkTextFloor(source) {
  for (const match of source.matchAll(/\.system\(size:\s*(\d+(?:\.\d+)?)/g)) {
    assert.ok(Number(match[1]) >= 12.5, `native explicit text size ${match[1]} is below 12.5`);
  }
}
function color(name, mode) {
  const match = theme.match(new RegExp(`static let ${name}\\s*= adaptive\\(light: 0x([A-Fa-f0-9]{6}), dark: 0x([A-Fa-f0-9]{6})`));
  assert.ok(match, `missing adaptive neutral ${name}`);
  return (mode === 'light' ? match[1] : match[2]).match(/../g).map(hex => parseInt(hex, 16));
}

test('native confidence badge is neutral text, a ten-percent tint and leading ordinal bar', () => checkBadge(forecast));
test('native explicit forecast explanatory text respects the mobile floor', () => checkTextFloor(achievement));
test('neutral badge text and meaningful bar retain contrast in both native themes', () => {
  assert.equal(contrast([0, 0, 0], [255, 255, 255]), 21);
  for (const mode of ['light', 'dark']) for (const tone of ['textPrimary', 'textSecondary', 'textTertiary']) {
    const baseColor = color('bgCard', mode), stripe = color(tone, mode);
    const background = stripe.map((value, index) => value * 0.1 + baseColor[index] * 0.9);
    assert.ok(contrast(color('textPrimary', mode), background) >= 4.6, `${mode}/${tone} text`);
    assert.ok(contrast(stripe, background) >= 3.1, `${mode}/${tone} meaningful stripe`);
  }
});
test('native presentation guards reject original semantic color and tiny text regressions', () => {
  assert.throws(() => checkBadge(forecast.replace('case "medium": return Theme.textSecondary', 'case "medium": return Theme.warning')));
  assert.throws(() => checkTextFloor('.font(.system(size: 10))'));
  assert.ok(contrast([210, 105, 90], [255, 255, 255]) < 4.5, 'old upSoft small text must fail');
});
