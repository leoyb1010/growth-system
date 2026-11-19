import React, { useState } from 'react';
import { Button, Input } from 'antd';
import LedgerIcon from '../ui/LedgerIcon';

/**
 * AI 聊天输入框
 */
export default function AIChatInput({ onSend, suggestedFollowUps = [], loading = false }) {
  const [input, setInput] = useState('');

  const handleSend = () => {
    const query = input.trim();
    if (loading || !query) return;
    onSend(query);
    setInput('');
  };

  return (
    <div style={{ borderTop: '1px solid var(--line)', padding: '10px 12px', background: 'var(--sunk)' }}>
      {/* 推荐追问 */}
      {suggestedFollowUps.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          {suggestedFollowUps.map((q, i) => (
            <Button type="default" size="small" disabled={loading}
              key={i}
              style={{ fontSize: 'var(--fs-5)', margin: '0 6px 4px 0' }}
              onClick={() => onSend(q)}
            >
              {q}
            </Button>
          ))}
        </div>
      )}
      {/* 输入框 */}
      <Input.Search
        value={input}
        onChange={e => setInput(e.target.value)}
        onSearch={handleSend}
        aria-label="业务问题"
        placeholder="问我任何关于业务数据的问题..."
        enterButton={<Button type="primary" loading={loading} aria-label="发送问题" icon={<LedgerIcon name="send" />} />}
        loading={loading}
        size="small"
        style={{ borderRadius: 0 }}
      />
    </div>
  );
}
