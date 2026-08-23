const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseColor, over, contrast } = require('../scripts/lib/contrast');

const tokens = JSON.parse(fs.readFileSync(path.join(__dirname, '../../docs/client/design-tokens.json'), 'utf8')).color;

function rgb(value) {
  if (String(value).startsWith('#')) {
    const raw = value.slice(1);
    return [parseInt(raw.slice(0, 2), 16), parseInt(raw.slice(2, 4), 16), parseInt(raw.slice(4, 6), 16), 1];
  }
  return parseColor(value);
}

function ratio(fg, bg) {
  return contrast(rgb(fg), rgb(bg));
}

test('按钮 hover 与步骤 active 的前景/背景在两主题均满足 AA', () => {
  for (const theme of [tokens.light, tokens.dark]) {
    assert.ok(ratio(theme['accent-fg'], theme['accent-hover']) >= 4.5);
    assert.ok(ratio(theme['accent-fg'], theme.accent) >= 4.5);
  }
});

test('步骤 done 的墨字叠在淡红底上满足 AA', () => {
  for (const theme of [tokens.light, tokens.dark]) {
    const panel = rgb(theme.panel);
    const wash = rgb(theme.upWash);
    const background = over(wash, panel);
    assert.ok(contrast(rgb(theme.ink), background) >= 4.5);
  }
});

test('旧的白字+浅红 hover 夹具确实不达标（守卫自证）', () => {
  assert.ok(ratio('#FFFFFF', tokens.light.upSoft) < 4.5);
  assert.ok(ratio('#FFFFFF', tokens.dark.upSoft) < 4.5);
});
