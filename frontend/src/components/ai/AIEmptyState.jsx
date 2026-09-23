import React from 'react';
import { Spin, Button, Alert } from 'antd';
import LedgerIcon from '../ui/LedgerIcon';

/**
 * AI 空状态 / Loading / Error
 */
export default function AIEmptyState({ type = 'empty', onRetry }) {
  if (type === 'loading') {
    return (
      <div style={{ textAlign: 'center', padding: '40px 0' }}>
        <Spin size="large" />
        <div style={{ marginTop: 12, color: 'var(--dim)', fontSize: 'var(--fs-4)' }}>AI 正在分析数据...</div>
      </div>
    );
  }

  if (type === 'error') {
    return (
      <div style={{ padding: '20px 0', textAlign: 'center' }}>
        <Alert
          type="error"
          message="分析失败"
          description="分析服务暂时没有返回结果。请重试；若持续失败，检查网络或联系管理员确认服务状态。"
          showIcon
          style={{ marginBottom: 12 }}
        />
        <Button size="small" onClick={onRetry} className="ui-control">重试</Button>
      </div>
    );
  }

  return (
    <div style={{ padding: '30px 0', textAlign: 'center' }}>
      <LedgerIcon name="agent" style={{ fontSize: 40, color: 'var(--faint)' }} />
      <div style={{ marginTop: 12, color: 'var(--dim)', fontSize: 'var(--fs-4)' }}>
        选择一个模式开始分析
      </div>
    </div>
  );
}
