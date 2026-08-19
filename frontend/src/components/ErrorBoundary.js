import React from 'react';
import { Result, Button } from 'antd';
import errorCrash from '../assets/illustrations/error-crash.png';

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

      const errMsg = this.state.error?.message || String(this.state.error);
      return (
        <div style={{ padding: '48px 24px', display: 'flex', justifyContent: 'center' }}>
          <Result
            icon={<img src={errorCrash} alt="" style={{ width: 200, maxWidth: '60%', height: 'auto', opacity: 0.96 }} />}
            title="页面出了点问题"
            subTitle="抱歉，页面遇到了一个错误。你可以尝试恢复或刷新页面。"
            extra={[
              <Button key="recover" type="primary" onClick={this.handleReload}>恢复页面</Button>,
              <Button key="refresh" onClick={this.handleRefresh}>刷新</Button>,
            ]}
          >
            <div style={{ textAlign: 'left', maxWidth: 600, margin: '0 auto', background: 'var(--sunk)', padding: 12, borderRadius: 0, borderLeft: '3px solid var(--down)' }}>
              <div style={{ color: 'var(--up)', fontSize: 14.5, fontWeight: 500 }}>{errMsg}</div>
              {this.state.errorInfo?.componentStack && (
                <pre style={{ color: 'var(--dim)', fontSize: 11.5, whiteSpace: 'pre-wrap', marginTop: 4 }}>
                  {this.state.errorInfo.componentStack.slice(0, 500)}
                </pre>
              )}
            </div>
          </Result>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
