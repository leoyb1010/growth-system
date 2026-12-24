import React, { useMemo } from 'react';
import ReactMarkdown from 'react-markdown';

/**
 * AI 输出 Markdown 渲染组件
 * 统一处理 LLM 返回的 Markdown 内容，替换原有 white-space:pre-wrap 纯文本
 */
const markdownStyles = {
  fontSize: 'var(--fs-4)',
  lineHeight: 1.7,
  color: 'var(--dim)',
  wordBreak: 'break-word',
};

/**
 * 自定义 Markdown 渲染器（覆盖默认标签样式）
 */
const components = {
  // 段落
  // pre-wrap：段内单个换行要保留（纯文本分支原本就保留，走 Markdown 后不能被吞）
  p: ({ children }) => (
    <p style={{ margin: '4px 0', lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>{children}</p>
  ),
  // 粗体
  strong: ({ children }) => (
    <strong style={{ color: 'var(--ink)', fontWeight: 600 }}>{children}</strong>
  ),
  // 列表
  ul: ({ children }) => (
    <ul style={{ margin: '4px 0', paddingLeft: 18 }}>{children}</ul>
  ),
  ol: ({ children }) => (
    <ol style={{ margin: '4px 0', paddingLeft: 18 }}>{children}</ol>
  ),
  li: ({ children }) => (
    <li style={{ margin: '2px 0', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{children}</li>
  ),
  // 标题（AI 输出中不常用但需兜底）
  h1: ({ children }) => (
    <h1 style={{ fontSize: 'var(--fs-3)', fontWeight: 700, margin: '8px 0 4px', color: 'var(--ink)' }}>{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 style={{ fontSize: 'var(--fs-4)', fontWeight: 600, margin: '8px 0 4px', color: 'var(--ink)' }}>{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 style={{ fontSize: 'var(--fs-4)', fontWeight: 600, margin: '6px 0 4px', color: 'var(--ink)' }}>{children}</h3>
  ),
  // 行内代码
  // react-markdown ≥ 9 不再传 inline；行内代码没有 language- 类名且 node 只占一行，
  // 块级代码经 <pre> 包裹（下方 pre 组件接管）。以此区分，否则所有行内 `x` 都会变成独立代码块。
  code: ({ children, className, node }) => {
    const multiline = node?.position && node.position.start.line !== node.position.end.line;
    const inline = !className && !multiline && !String(children).includes('\n');
    if (inline) {
      return (
        <code style={{
          background: 'var(--sunk)',
          padding: '1px 4px',
          borderRadius: 0,
          fontSize: 'var(--fs-5)',
          color: 'var(--up)',
        }}>{children}</code>
      );
    }
    // 代码块
    return (
      <pre style={{
        background: 'var(--sunk)',
        padding: '8px 10px',
        borderRadius: 0,
        fontSize: 'var(--fs-5)',
        overflowX: 'auto',
        margin: '6px 0',
      }}>
        <code>{children}</code>
      </pre>
    );
  },
  // 分割线
  hr: () => (
    <hr style={{ border: 'none', borderTop: '1px solid var(--line)', margin: '8px 0' }} />
  ),
  // 图片不渲染：AI 回答里的图片链接可以把数据拼在 URL 上外带
  img: () => null,
  // 链接（默认）：不放行任何链接，显示为纯文本。组件内传了来源白名单时会换成放行白名单的版本。
  a: ({ children }) => <span>{children}</span>,
  // 引用
  blockquote: ({ children }) => (
    <blockquote style={{
      borderLeft: '3px solid var(--graphite)',
      margin: '6px 0',
      padding: '2px 10px',
      color: 'var(--dim)',
      background: 'var(--surface1)',
      borderRadius: 'var(--r-ctl)',
    }}>{children}</blockquote>
  ),
};

/**
 * AIMarkdownContent
 * @param {string} content - Markdown 文本
 * @param {object} style - 额外样式覆盖
 * @param {boolean} compact - 紧凑模式（用于聊天气泡）
 */
function AIMarkdownContent({ content, style = {}, compact = false, allowedUrls = [] }) {
  // 只放行实际检索到的来源 URL（默认一个都不放行）：模型不能在正文里造一个带内部数据的链接让用户点。
  // 简报、分析原文、洞察卡片这些没有来源清单的场景，正文里的链接一律显示为纯文本。
  const allowedKey = Array.isArray(allowedUrls) ? allowedUrls.map(String).join('\n') : '';
  const mdComponents = useMemo(() => {
    const allowed = new Set(allowedKey ? allowedKey.split('\n') : []);
    if (!allowed.size) return components;
    const isAllowed = (href) => /^https?:\/\//i.test(String(href || '')) && allowed.has(String(href));
    return {
      ...components,
      a: ({ href, children }) => (isAllowed(href)
        ? <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a>
        : <span>{children}</span>),
    };
  }, [allowedKey]);
  if (!content) return null;

  // 链接与加粗也要走 Markdown 渲染：否则单段回答里的 [来源](url) 会原样露出语法。
  // 链接不区分协议与大小写：javascript: / HTTPS:// / 站内路径都先进 ReactMarkdown，再按白名单降级为纯文本。
  const hasMarkdown = /[*#`>\-\[\]|]{2,}|```|\n{2,}|\[[^\]\n]+\]\([^)\n]+\)|\*\*[^*\n]+\*\*/.test(content);


  if (!hasMarkdown) {
    return (
      <div style={{
        ...markdownStyles,
        whiteSpace: 'pre-wrap',
        ...(compact ? { fontSize: 'var(--fs-4)', lineHeight: 1.6 } : {}),
        ...style,
      }}>
        {content}
      </div>
    );
  }

  return (
    <div style={{
      ...markdownStyles,
      ...(compact ? { fontSize: 'var(--fs-4)', lineHeight: 1.6 } : {}),
      ...style,
    }}>
      <ReactMarkdown components={mdComponents}>{content}</ReactMarkdown>
    </div>
  );
}

export default React.memo(AIMarkdownContent);
