import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

/**
 * D7 入口守卫（2026-10）：
 *  · 顶栏不再常驻 AI 副驾驶胶囊（旧代码有 → 这条在旧代码上是红的）；完整副驾驶只从 ⌘K「问 AI」进；
 *  · 副驾驶抽屉与「问一下」弹层都只能按需加载（import()），Markdown 渲染不得进入口包或页面首屏依赖。
 */
const SRC = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

describe('AI 入口降级', () => {
  it('Layout 顶栏没有常驻副驾驶入口，命令面板里保留「问 AI」', () => {
    const src = read('components/Layout.js');
    expect(src).not.toMatch(/className=\{?[^}\n]*topbar-ai/);
    expect(src).toMatch(/label: '问 AI'/);
  });
  it('AIAssistantDrawer / AskModal / AIMarkdownContent 只被动态 import', () => {
    const offenders = [];
    for (const f of walk(SRC).filter((x) => /\.(js|jsx)$/.test(x) && !/\.test\./.test(x))) {
      const src = fs.readFileSync(f, 'utf8');
      const rel = path.relative(SRC, f);
      if (/^import\s[^;]*from\s+['"][^'"]*\/(AIAssistantDrawer|AskModal)['"]/m.test(src)) offenders.push(`${rel} 静态引入了弹层`);
      if (/^import\s[^;]*from\s+['"][^'"]*AIMarkdownContent['"]/m.test(src) && !/components\/ai\/(AIAssistantDrawer|AskModal|AIInsightCard)/.test(rel)) offenders.push(`${rel} 静态引入了 Markdown 渲染`);
    }
    expect(offenders).toEqual([]);
  });
});
