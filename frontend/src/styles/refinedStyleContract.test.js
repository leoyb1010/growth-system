import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import { expect, test } from 'vitest';

const read = (file) => postcss.parse(fs.readFileSync(path.resolve(__dirname, file), 'utf8'));
const shell = read('shell.css');
const refined = read('refined.css');
const home = read('../components/dashboard/managementHome.css');
const brief = read('../components/ui/briefBar.css');
const styles = (sheet, selector) => {
  const declarations = {};
  sheet.walkRules((rule) => {
    if (rule.selectors.includes(selector)) rule.walkDecls(({ prop, value }) => { declarations[prop] = value; });
  });
  return declarations;
};

test('全站风险边条与图标保持独立强弱，专项页没有单独覆写', () => {
  expect(styles(shell, ':root .ant-alert')['border-left-width']).toBe('3px');
  expect(styles(shell, ':root .ant-alert-error')['border-left-color']).toBe('var(--down)');
  expect(styles(shell, '.ant-alert-warning')['border-left-color']).toBe('var(--downSoft)');
  expect(styles(shell, '.ant-alert-error .ant-alert-icon').color).toBe('var(--down)');
  expect(styles(shell, '.ant-alert-warning .ant-alert-icon').color).toBe('var(--downSoftText)');
  for (const sheet of [shell, refined]) {
    sheet.walkRules(/\.ant-alert-(error|warning)/, (rule) => {
      expect(rule.selector).not.toContain('research-tabs');
      expect(rule.toString()).not.toMatch(/var\(--(ink|up\w*)\)/);
    });
  }
});

test('普通弹层仅外层限高，头尾固定，正文滚动', () => {
  const modal = (part) => styles(refined, ':root .ui-modal .ant-modal:not(.panel-modal) .ant-modal-' + part);
  expect(modal('content')).toMatchObject({ display: 'flex', 'flex-direction': 'column', overflow: 'hidden', 'max-height': expect.stringContaining('100dvh') });
  expect(modal('body')).toMatchObject({ flex: '1 1 auto', 'min-height': '0', 'overflow-y': 'auto' });
  expect(modal('header').flex).toBe('none');
  expect(modal('footer').flex).toBe('none');
  for (const sheet of [refined, home, brief, shell]) {
    sheet.walkRules((rule) => {
      if (rule.selectors.some((sel) => /\.ant-modal-(body|footer)$/.test(sel))) {
        rule.walkDecls((decl) => {
          expect(decl.prop, rule.selector).not.toBe('max-height');
          expect(decl.value, rule.selector).not.toBe('sticky');
        });
      }
      if (rule.selectors.some((sel) => sel.endsWith('.ant-modal-content'))) {
        rule.walkDecls(/^overflow(-y)?$/, (decl) => expect(decl.value, rule.selector).not.toMatch(/auto|scroll/));
      }
    });
  }
  const sheet = ':root .ui-modal.mh-filter-modal';
  expect(styles(home, sheet + ' .ant-modal-wrap:not(.ant-modal-centered) .ant-modal'))
    .toMatchObject({ position: 'absolute', top: 'auto', bottom: '0' });
  expect(styles(home, sheet + ' .ant-modal:not(.panel-modal) .ant-modal-content')['max-height']).toBe('90dvh');
});

test('运营模式下划线与键盘焦点使用交互令牌和内侧轮廓', () => {
  expect(styles(shell, '.op-mode-bar button::after').background).toBe('var(--accent)');
  expect(styles(shell, '.op-mode-bar button:focus-visible')['outline-offset']).toBe('-2px');
});
