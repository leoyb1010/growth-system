import React from 'react';

/**
 * Ledger Icons —— 本产品自绘图标系统
 * ------------------------------------------------------------------
 * 为什么不用 antd 图标：圆端点 + 圆折角，和 IBM Plex Mono 数字的「硬」气质打架；
 * 而且通用符号表达不了业务概念（「冲量」用上传箭头、「红线」用警告三角，语义都是错位的）。
 * 图标是品牌笔迹，不是素材库拼贴。
 *
 * 几何规范（全站唯一标准，新增图标必须遵守）：
 *   · 24×24 网格，安全边距 2，实画 20×20
 *   · stroke 1.5 恒定，方形端点 + 尖角折线（square cap / miter join）
 *     —— 呼应数据面 0 圆角的「锐」，与圆角控件形成材质对比
 *   · 只用 24 网格上的整数与 .5 坐标，禁自由曲线堆细节
 *   · 填充只允许 30% 透明度的语义色块（如留成环的 30% 扇形）
 *
 * 用法：<LedgerIcon name="sentinel" />  尺寸随 font-size，颜色随 currentColor。
 */

/* 业务专属（这些概念没有现成图标，必须自绘） */
const BUSINESS = {
  // 支付通道：收单的管道
  payChannel: <path d="M4 8h16M4 8v10h16V8M4 8l2-4h12l2 4M10 13h4" />,
  // 哨兵：瞭望塔
  sentinel: <path d="M12 21V11M12 11 4 5.5V3h16v2.5L12 11ZM7 21h10" />,
  // 客诉红线：警戒温度计
  redline: <path d="M12 3v10M12 13a4 4 0 1 0 .01 0M8 6H4M8 10H6" />,
  // 冲量：配重砝码（为压客诉率买入的无客诉单）
  boost: <path d="M5 20h14M12 20V8M8 12l4-4 4 4M7 4h10" />,
  // 预测：收敛线束
  forecast: <><path d="M3 19c4-1 6-8 9-8s5 5 9 3M3 13c3-1 5-6 8-6" /><path d="M17 8l4-2v4" /></>,
  // 渠道网：节点网络
  channelNet: (
    <>
      <circle cx="6" cy="6" r="2.5" /><circle cx="18" cy="6" r="2.5" />
      <circle cx="6" cy="18" r="2.5" /><circle cx="18" cy="18" r="2.5" />
      <path d="M8.5 6h7M6 8.5v7M18 8.5v7M8.5 18h7" />
    </>
  ),
  // 情报：电波
  intel: <><circle cx="12" cy="12" r="1.25" fill="currentColor" stroke="none" /><path d="M12 6a6 6 0 0 1 6 6M12 2.5A9.5 9.5 0 0 1 21.5 12" /></>,
  // 结算：对账双向
  settlement: <path d="M4 9h13l-3-3M20 15H7l3 3M4 5v2M20 17v2" />,
  // 记分卡：带勾的评分表
  scorecard: <><path d="M5 3h14v18H5z" /><path d="M9 9h6M9 13h6" /><path d="M9 17l1.5 1.5L13 16" /></>,
  // 客诉：对话中的感叹
  complaint: <><path d="M4 5h16v11H9l-5 4V5Z" /><path d="M12 8v3M12 13v.5" /></>,
  // 留成：三七分割环（我方 30%）
  share: <><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5A8.5 8.5 0 0 1 20.5 12L12 12Z" fill="currentColor" stroke="none" opacity=".3" /></>,
  // 播报：行情条
  ticker: <path d="M3 12h3l2-5 3 10 2.5-7 2 3H21" />,
};

/* 高频通用（按同一几何重绘，保证同屏不出现两种线宽） */
const COMMON = {
  dashboard: <path d="M3 20h18M6 20v-9M11 20V5M16 20v-6M21 20V8" />,
  today: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5.5l3.5 2" /></>,
  week: <><path d="M4 6h16v14H4z" /><path d="M4 10h16M9 3v4M15 3v4" /></>,
  project: <><path d="M5 4h14v16H5z" /><path d="M9 9h6M9 13h6M9 17h3" /></>,
  kpi: <path d="M4 19h16M4 19V9m5 10V5m5 14v-7m5 7V8" />,
  monthly: <><path d="M4 5h16v15H4z" /><path d="M4 9h16M8 3v4M16 3v4" /><path d="M8 13h3M8 16h6" /></>,
  achievement: <><path d="M8 3h8v5a4 4 0 1 1-8 0V3Z" /><path d="M12 12v4M8 20h8M10 20l1-4h2l1 4" /></>,
  report: <><path d="M6 3h9l3 3v15H6z" /><path d="M15 3v3h3" /><path d="M9 12h6M9 16h4" /></>,
  archive: <><path d="M3 6h18v4H3zM5 10v10h14V10" /><path d="M10 14h4" /></>,
  department: <path d="M4 20V9l8-5 8 5v11M4 20h16M9 20v-5h6v5" />,
  user: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20c0-3.5 3-6 7-6s7 2.5 7 6" /></>,
  audit: <><path d="M6 3h12v18H6z" /><path d="M9 8h6M9 12h6M9 16h3" /></>,
  agent: <><path d="M6 8h12v10H6z" /><path d="M12 4v4M9 12h.5M14.5 12h.5M9 15.5h6" /></>,
  aso: <><path d="M7 3h10v18H7z" /><path d="M10 6h4M12 18v.5" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  close: <path d="m5 5 14 14M19 5 5 19" />,
  edit: <><path d="M4 20h4L19 9l-4-4L4 16v4Z" /><path d="m14 6 4 4" /></>,
  trash: <><path d="M5 6h14M9 6V3h6v3M7 6v15h10V6" /><path d="M11 10v7M14 10v7" /></>,
  refresh: <><path d="M20 12a8 8 0 1 1-2.5-5.8" /><path d="M20 3v5h-5" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.5 5.5l2 2M16.5 16.5l2 2M18.5 5.5l-2 2M7.5 16.5l-2 2" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  check: <path d="M4 12.5 10 18 20 6" />,
  arrowRight: <path d="m9 5 7 7-7 7" />,
  alert: <><path d="M12 3 2.5 20h19L12 3Z" /><path d="M12 9v5M12 16.5v.5" /></>,
  bell: <><path d="M6 9a6 6 0 1 1 12 0v6l2 3H4l2-3V9Z" /><path d="M10 21h4" /></>,
  copilot: <><circle cx="12" cy="12" r="8.5" /><path d="M15.5 8.5 13 13l-4.5 2.5L11 11Z" /></>,
};

export const LEDGER_ICONS = { ...BUSINESS, ...COMMON };

export default function LedgerIcon({ name, size = '1em', style, className, title, ...rest }) {
  const path = LEDGER_ICONS[name];
  if (!path) {
    // 静默降级成空占位，绝不让一个拼错的名字把整页炸掉
    if (process.env.NODE_ENV !== 'production') console.warn(`[LedgerIcon] 未知图标: ${name}`);
    return null;
  }
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : 'true'}
      focusable="false"
      style={{ display: 'inline-block', verticalAlign: '-0.14em', flex: 'none', ...style }}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="square"
      strokeLinejoin="miter"
      {...rest}
    >
      {path}
    </svg>
  );
}
