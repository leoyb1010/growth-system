import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import AIMarkdownContent from './AIMarkdownContent';

/**
 * 链接与加粗必须走 Markdown 渲染（否则单段回答里的 [来源](url) 会原样露出语法）；
 * 但只有实际检索到的来源 URL 才渲染成可点链接，其余一律降级为纯文本。
 */
afterEach(cleanup);

describe('AIMarkdownContent 链接与纯文本', () => {
  it('默认不开放普通链接，段落和列表里的加粗文字保留单换行', () => {
    const { container } = render(<AIMarkdownContent content={'**正文**\n下一行 [报告](https://news.example.com/a)\n\n- **进展**\n  继续'} />);
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('p').style.whiteSpace).toBe('pre-wrap');
    expect(container.querySelector('li').textContent).toBe('进展\n继续');
    expect(container.querySelector('li').style.whiteSpace).toBe('pre-wrap');
  });

  it('单段回答里的 Markdown 链接渲染成链接，不露出语法', () => {
    const { container } = render(
      <AIMarkdownContent content="外部检索显示市场规模增长（[报告](https://news.example.com/a)）。" allowedUrls={['https://news.example.com/a']} />,
    );
    const a = container.querySelector('a');
    expect(a).not.toBeNull();
    expect(a.getAttribute('href')).toBe('https://news.example.com/a');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toContain('noopener');
    expect(container.textContent).not.toContain('](');
  });

  it('不在来源白名单里的链接降级为纯文本；javascript: 协议不渲染成链接', () => {
    const { container } = render(
      <AIMarkdownContent content="见 [内网](https://internal.example.com/x) 与 [脚本](javascript:alert(1))。" allowedUrls={['https://news.example.com/a']} />,
    );
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('内网');
    expect(container.textContent).toContain('脚本');
    expect(container.textContent).not.toContain('javascript:');
    expect(container.textContent).not.toContain('internal.example.com');
  });

  it('本次没有外部来源时，正文里的链接一律不放行', () => {
    const { container } = render(<AIMarkdownContent content="见 [报告](https://news.example.com/a)。" allowedUrls={[]} />);
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('报告');
  });

  it('没有 Markdown 语法的纯文本保持原样（含换行）', () => {
    const { container } = render(<AIMarkdownContent content={'第一行\n第二行'} />);
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toBe('第一行\n第二行');
  });

  it('图片不渲染：AI 回答里的图片链接可以把数据拼在 URL 上外带', () => {
    const { container } = render(<AIMarkdownContent content={'![图](https://x.example.com/a.png)\n\n正文'} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('正文');
  });
});
