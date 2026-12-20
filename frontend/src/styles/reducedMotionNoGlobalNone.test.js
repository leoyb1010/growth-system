import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// 2026-10-17 审计（v1.107.0 发版前拦下）：减弱动态效果下对「全部元素」写 animation:none / transition:none，
// antd 的 Modal.confirm、下拉、message 收不到 animationend，关闭后遮罩永远盖在页面上，整页点不动。
// 全局降级只允许 index.css 的「时长归零」写法（0.01ms 动画 + 0s 过渡），保留结束事件。
const FILES = [
  'index.css', 'styles/shell.css', 'styles/refined.css', 'styles/cockpit.css',
  'styles/warRoom.css', 'styles/insights.css', 'components/dashboard/managementHome.css',
  'components/ui/briefBar.css', 'components/forecastBrief.css',
  'components/weeklyReportPresentation.css',
];
const dir = path.resolve(__dirname, '..');

describe('减弱动效：不许对全部元素写 animation/transition: none', () => {
  for (const f of FILES) {
    it(f, () => {
      const css = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const bad = [];
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const sel = m[1].trim(); const body = m[2];
        const universal = sel.split(',').some((s) => /(^|\s|>)\*(::?(before|after))?\s*$/.test(s.trim()));
        if (universal && /(animation|transition)\s*:\s*none/.test(body)) bad.push(`${sel} { ${body.trim().slice(0, 80)} }`);
      }
      expect(bad).toEqual([]);
    });
  }
});
