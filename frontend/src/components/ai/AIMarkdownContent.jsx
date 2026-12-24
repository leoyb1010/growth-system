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
  p: ({ children }) => (
    <p style={{ margin: '4px 0', lineHeight: 1.7 }}>{children}</p>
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
    <li style={{ margin: '2px 0', lineHeight: 1.6 }}>{children}</li>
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
  // 链接（默认）：新窗口打开、不带 Referer；非 http(s) 协议（javascript: 等）降级为纯文本。
  // 组件内传了 allowedUrls 时会换成更严格的版本（只放行实际检索到的来源 URL）
  a: ({ href, children }) => (/^https?:\/\//i.test(String(href || ''))
    ? <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a>
    : <span>{children}</span>),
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
function AIMarkdownContent({ content, style = {}, compact = false, allowedUrls = null }) {
  // allowedUrls 为 null：没有来源限制（历史回答、其它场景）；为空数组：本次没有外部来源，正文里不放链接。
  // 模型不能在正文里造一个带内部数据的链接让用户点，所以只放行实际检索到的来源 URL
  const allowed = Array.isArray(allowedUrls) ? new Set(allowedUrls.map(String)) : null;
  const mdComponents = useMemo(() => {
    if (!allowed) return components;
    const isAllowed = (href) => /^https?:\/\//i.test(String(href || '')) && allowed.has(String(href));
    return {
      ...components,
      a: ({ href, children }) => (isAllowed(href)
        ? <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a>
        : <span>{children}</span>),
    };
  }, [allowed]);
  if (!content) return null;

  // 纯文本检测：如果没有 Markdown 语法标记，直接渲染
  const hasMarkdown = /[*#`>\-\[\]|]{2,}|```|\n{2,}/.test(content);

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
