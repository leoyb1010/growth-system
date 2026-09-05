import React from 'react';
import { Result, Button } from 'antd';
import LedgerIcon from './ui/LedgerIcon';

/**
 * 全局错误边界
 * 捕获子组件树中的 JavaScript 错误，防止整个应用白屏
 */

/**
 * 是不是「懒加载 chunk 拉不下来」这类错误。
 * 这类错误必须和普通渲染错误分开对待：React.lazy 会把 rejected 的 promise **缓存**下来，
 * 重置 hasError 后组件一挂载就原地再抛一次 —— 所谓「恢复页面」对它百分之百无效，
 * 唯一出路是刷新（index.html 是 no-store，刷新即拿到新的 chunk hash）。
 * 老文案「先尝试恢复；若仍出现，再刷新页面」把用户往死路上引（r7 审计低危项）。
 */
function isChunkLoadError(error) {
  const text = `${error?.name || ''} ${error?.message || ''}`;
  return /dynamically imported module|Loading chunk|ChunkLoadError|Importing a module script failed|error loading dynamically imported/i.test(text);
}
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    this.setState({ errorInfo });
    console.error('[ErrorBoundary] 捕获到未处理错误:', error, errorInfo);
  }

  handleReload = () => {
    this.setState({ hasError: false, error: null, errorInfo: null });
    // 如果提供了 onReset 回调，调用它
    if (this.props.onReset) {
      this.props.onReset();
    }
  };

  handleRefresh = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback(this.state.error, this.handleReload);
      }

      // chunk 加载失败：只给刷新一条路，别提供一个点了必然复现的「恢复」
      const chunkFailed = isChunkLoadError(this.state.error);

      return (
        <div style={{ padding: '48px 24px', display: 'flex', justifyContent: 'center' }}>
          <Result
            icon={<span style={{ width: 56, height: 56, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: 'var(--downWash)', borderLeft: '4px solid var(--down)', color: 'var(--down)' }}><LedgerIcon name="alert" size={28} /></span>}
            title={chunkFailed ? '页面文件没加载出来' : '页面出了点问题'}
            subTitle={chunkFailed
              ? '通常是系统刚发了新版，或网络中断。刷新即可拿到最新版本。'
              : '这个页面渲染失败了。可以先重新渲染一次；仍不行就刷新页面。'}
            extra={chunkFailed ? [
              <Button key="refresh" type="primary" onClick={this.handleRefresh} className="ui-control">刷新页面</Button>,
            ] : [
              <Button key="recover" type="primary" onClick={this.handleReload} className="ui-control">重新渲染</Button>,
              <Button key="refresh" onClick={this.handleRefresh} className="ui-control">刷新</Button>,
            ]}
          />
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
