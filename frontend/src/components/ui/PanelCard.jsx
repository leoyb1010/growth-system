import React from 'react';
import { Card } from 'antd';

const PanelCard = ({ title, extra, children, bodyStyle, ...rest }) => {
  return (
    <Card
      className={["surface-card", 'ui-card'].filter(Boolean).join(' ')}
      title={title}
      extra={extra}
      styles={{ body: {
        padding: 20,
        ...bodyStyle,
      } }}
      {...rest}
    >
      {children}
    </Card>
  );
};

export default PanelCard;
