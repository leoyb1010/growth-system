import React from 'react';
import { Result, Button } from 'antd';
import LedgerIcon from './ui/LedgerIcon';

/**
 * 全局错误边界
 * 捕获子组件树中的 JavaScript 错误，防止整个应用白屏
 */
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

      return (
        <div style={{ padding: '48px 24px', display: 'flex', justifyContent: 'center' }}>
          <Result
            icon={<span style={{ width: 56, height: 56, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: 'var(--downWash)', borderLeft: '4px solid var(--down)', color: 'var(--down)' }}><LedgerIcon name="alert" size={28} /></span>}
            title="页面出了点问题"
            subTitle="页面组件没有正常加载。先尝试恢复；若仍出现，再刷新页面。"
            extra={[
              <Button key="recover" type="primary" onClick={this.handleReload}>恢复页面</Button>,
              <Button key="refresh" onClick={this.handleRefresh}>刷新</Button>,
            ]}
          />
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
