import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 表单弹层必须有未保存保护（2026-10-17 H4 守卫）
 * 保护做在 SurfaceModal 里（Form.Provider 自动判脏，见 SurfaceModalUnsaved.test.jsx 的运行时证明）。
 * 这里静态兜住两种「绕过」：
 *   1. 直接用 antd <Modal> 包 <Form>（ArchivePage 曾经这样）—— 拿不到外壳的保护；表单弹层一律用 SurfaceModal / PanelModal；
 *   2. 调用点显式 dirty={false} 关掉保护 —— 只允许「自己另管未保存」的弹层这样写，且前 3 行内必须有注释说明原因。
 */
const SRC = path.resolve(__dirname, '../..');
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return /\.(js|jsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}
const files = walk(SRC);
const rel = (p) => path.relative(SRC, p);

// 找出 <Tag …> … </Tag> 的元素体（按嵌套深度配对，够用于本仓库的写法）
function elements(src, tag) {
  const out = [];
  const re = new RegExp(`<${tag}\\b|</${tag}>`, 'g');
  const stack = [];
  let m;
  while ((m = re.exec(src))) {
    if (m[0].startsWith('</')) { const start = stack.pop(); if (start != null && !stack.length) out.push(src.slice(start, m.index)); }
    else stack.push(m.index);
  }
  return out;
}

describe('表单弹层的未保存保护不被绕过', () => {
  it('没有直接用 antd <Modal> 包 <Form> 的地方（SurfaceModal 自身除外）', () => {
    const offenders = [];
    for (const f of files) {
      if (rel(f) === path.join('components', 'ui', 'SurfaceModal.jsx')) continue;
      const src = fs.readFileSync(f, 'utf8');
      if (!/import\s*\{[^}]*\bModal\b[^}]*\}\s*from\s*'antd'/.test(src)) continue;
      if (elements(src, 'Modal').some((body) => /<Form\b/.test(body))) offenders.push(rel(f));
    }
    expect(offenders).toEqual([]);
  });

  it('显式 dirty={false} 的弹层都写了原因（前 3 行内有注释）', () => {
    const offenders = [];
    for (const f of files) {
      const lines = fs.readFileSync(f, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!/\bdirty=\{false\}/.test(line) || /^\s*(\*|\/\/)/.test(line)) return;   // 注释里的示例不算
        const before = lines.slice(Math.max(0, i - 3), i + 1).join('\n');
        if (!/\/\/|\/\*/.test(before)) offenders.push(`${rel(f)}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it('SurfaceModal 仍然用 Form.Provider 包住内容并接管关闭（运行时行为见 SurfaceModalUnsaved.test.jsx）', () => {
    const src = fs.readFileSync(path.join(SRC, 'components/ui/SurfaceModal.jsx'), 'utf8');
    expect(src).toMatch(/<Form\.Provider onFormChange=\{handleFormChange\}>/);
    expect(src).toMatch(/onCancel=\{handleCancel\}/);
    expect(src).toMatch(/useUnsavedGuard\(guardActive\)/);
  });
});
