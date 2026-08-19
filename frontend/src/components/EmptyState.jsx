import React from 'react';
import { Empty } from 'antd';
import emptyProjects from '../assets/illustrations/empty-projects.png';
import emptyReport from '../assets/illustrations/empty-report.png';
import errorCrash from '../assets/illustrations/error-crash.png';

// 统一空态/错误插画组件。集中一处控制插画风格，保证全站空态一致克制(去 AI 感)。
// 用法：<EmptyState variant="projects" description="暂无项目数据" extra={<Button/>} />
const ILLUSTRATIONS = {
  projects: emptyProjects,
  report: emptyReport,
  error: errorCrash,
};

export default function EmptyState({ variant, image, description, size = 200, extra, style }) {
  const src = image || (variant ? ILLUSTRATIONS[variant] : null);

  // 未指定插画时降级为 antd 默认 Empty，行为向后兼容
  if (!src) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={description}>{extra}</Empty>;
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '32px 16px',
        textAlign: 'center',
        ...style,
      }}
    >
      <img
        src={src}
        alt=""
        draggable={false}
        style={{ width: size, maxWidth: '72%', height: 'auto', opacity: 0.96, userSelect: 'none' }}
      />
      {description && (
        <div style={{ marginTop: 12, color: 'var(--dim)', fontSize: 14.5, lineHeight: 1.6 }}>{description}</div>
      )}
      {extra && <div style={{ marginTop: 16 }}>{extra}</div>}
    </div>
  );
}
