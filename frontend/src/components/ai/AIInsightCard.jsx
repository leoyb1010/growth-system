import React from 'react';
import { Tag, Button, Space } from 'antd';
import AIMarkdownContent from './AIMarkdownContent';

const TYPE_STYLE_MAP = {
  // 洞察卡的四档：危险/预警走落后绿，信息中性，达成走增长红
  danger:  { bg: 'var(--downWash)', border: 'var(--down)',     tag: 'var(--down)' },
  warning: { bg: 'var(--downWash)', border: 'var(--downSoft)', tag: 'var(--downSoft)' },
  info:    { bg: 'var(--sunk)',     border: 'var(--graphite)', tag: 'var(--graphite)' },
  success: { bg: 'var(--upWash)',   border: 'var(--up)',       tag: 'var(--up)' },
  action: { bg: 'var(--upWash)', border: 'var(--upSoft)', tag: 'var(--graphite)' },
};

/**
 * AI 洞察卡片
 */
export default function AIInsightCard({ card, onAction }) {
  const style = TYPE_STYLE_MAP[card.type] || TYPE_STYLE_MAP.info;

  return (
    <div style={{
      background: style.bg,
      border: `1px solid ${style.border}`,
      borderRadius: 0,
      padding: '12px 14px',
      marginBottom: 8,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        {card.icon && <span style={{ fontSize: 'var(--fs-3)' }}>{card.icon}</span>}
        <span style={{ fontWeight: 600, fontSize: 'var(--fs-4)', flex: 1 }}>{card.title}</span>
        {card.tags?.slice(0, 3).map((tag, i) => (
          <Tag key={i} color={style.tag} style={{ fontSize: 'var(--fs-6)', margin: 0 }}>{tag}</Tag>
        ))}
      </div>
      {card.description && (
        <div style={{ marginBottom: card.actions?.length ? 8 : 0 }}>
          <AIMarkdownContent content={card.description} compact />
        </div>
      )}
      {card.actions?.length > 0 && (
        <Space size={4} style={{ marginTop: 4 }}>
          {card.actions.map((action, i) => (
            <Button
              key={i}
              size="small"
              type={action.type === 'primary' ? 'primary' : 'default'}
              onClick={() => onAction?.(action)}
              style={{ fontSize: 'var(--fs-5)' }}
             className="ui-control">
              {action.label}
            </Button>
          ))}
        </Space>
      )}
    </div>
  );
}
