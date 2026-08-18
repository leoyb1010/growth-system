import React from 'react';
import { Badge, Tooltip } from 'antd';
import { RobotOutlined } from '@ant-design/icons';

/**
 * AI 悬浮按钮 - 固定右下角
 * 单色矩形（--up），零圆角无投影；有未读时才脉冲。
 */
export default function AIFloatingButton({ badgeData = {}, onClick, compact = false }) {
  const { totalBadge = 0 } = badgeData;
  const className = `ai-fab${compact ? ' ai-fab--compact' : ''}`;

  return (
    <Tooltip title="AI 业务副驾驶" placement="left">
      <div
        onClick={onClick}
        className={className}
        style={{ '--ai-fab-pulse-duration': totalBadge > 0 ? '2s' : '0s' }}
      >
        <Badge count={totalBadge} overflowCount={99} offset={[-2, 2]}>
          <div className="ai-fab-btn">
            <RobotOutlined style={{ fontSize: 21, color: '#fff' }} />
          </div>
        </Badge>
      </div>
    </Tooltip>
  );
}
