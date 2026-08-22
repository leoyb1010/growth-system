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

/* 通用扩充（2026-08-22 四期：把全站最后 75 个 antd 图标收编，
   同屏不再出现 1.5px 与 antd 那套圆端点混排） */
const EXTRA = {
  target: <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4" /><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" /></>,
  api: <><path d="M9 3v4M15 3v4M9 17v4M15 17v4" /><path d="M5 7h14v10H5z" /></>,
  apple: <><path d="M12 7c0-2 1.5-3.5 3.5-3.5" /><path d="M16 7c2.5 0 4 2 4 5 0 4-2.5 8.5-4.5 8.5-1 0-1.5-.6-3.5-.6s-2.5.6-3.5.6C6.5 20.5 4 16 4 12c0-3 1.5-5 4-5 1.5 0 2.5.7 4 .7S14.5 7 16 7Z" /></>,
  appstore: <><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" /></>,
  bank: <><path d="M3 9 12 4l9 5M4 9v10M20 9v10M3 19h18" /><path d="M8 12v5M12 12v5M16 12v5" /></>,
  bulb: <><path d="M9 17a6 6 0 1 1 6 0v2H9v-2Z" /><path d="M10 21h4" /></>,
  checkCircle: <><circle cx="12" cy="12" r="8.5" /><path d="m8 12.5 2.5 2.5L16 9" /></>,
  compass: <><circle cx="12" cy="12" r="8.5" /><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z" /></>,
  copy: <><path d="M8 8h11v12H8z" /><path d="M5 16V4h11" /></>,
  money: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7v10M9.5 9.5h4a1.75 1.75 0 0 1 0 3.5h-3a1.75 1.75 0 0 0 0 3.5h4" /></>,
  chevronDown: <path d="m5 9 7 7 7-7" />,
  chevronRight: <path d="m9 5 7 7-7 7" />,
  download: <path d="M12 3v12M7.5 10.5 12 15l4.5-4.5M4 20h16" />,
  upload: <path d="M12 16V4M7.5 8.5 12 4l4.5 4.5M4 20h16" />,
  warnCircle: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7v6M12 16v.5" /></>,
  eye: <><path d="M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" /><circle cx="12" cy="12" r="3" /></>,
  eyeOff: <><path d="M4 5.5 20 19" /><path d="M9.5 6.4A9.9 9.9 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3 3.7M6.6 8.2A17 17 0 0 0 2.5 12S6 18 12 18a9.7 9.7 0 0 0 3.1-.5" /></>,
  fileImage: <><path d="M6 3h9l3 3v15H6z" /><path d="M15 3v3h3" /><path d="M9 17l2.5-3 2 2.2L15.5 14 18 17" /><circle cx="10" cy="11" r="1" /></>,
  fileMd: <><path d="M6 3h9l3 3v15H6z" /><path d="M15 3v3h3" /><path d="M9 17v-5l2 2.5L13 12v5M15.5 12v4M14 15l1.5 1.5L17 15" /></>,
  fileDoc: <><path d="M6 3h9l3 3v15H6z" /><path d="M15 3v3h3" /><path d="M9 12h6M9 15h6M9 18h3" /></>,
  fileSearch: <><path d="M6 3h9l3 3v9H6z" /><path d="M15 3v3h3" /><circle cx="11" cy="18" r="3" /><path d="m13.5 20.5 2.5 2.5" /></>,
  fund: <><path d="M3 20h18" /><path d="M3 16l5-6 4 3 5-7 4 4" /><path d="M3 16v4h18v-7" /></>,
  history: <><path d="M4 12a8 8 0 1 0 2.5-5.8" /><path d="M4 3v5h5" /><path d="M12 8v4.5l3 1.5" /></>,
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v6M12 7.5v.5" /></>,
  key: <><circle cx="8" cy="12" r="3.5" /><path d="M11.5 12H21M18 12v3M15 12v2" /></>,
  layout: <><path d="M3 4h18v16H3z" /><path d="M3 9h18M9 9v11" /></>,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 1 0-5.7-5.7L11.5 6.8M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 1 0 5.7 5.7l1.5-1.5" />,
  lock: <><path d="M5 11h14v10H5z" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>,
  unlock: <><path d="M5 11h14v10H5z" /><path d="M8 11V7a4 4 0 0 1 7.5-2" /></>,
  logout: <path d="M15 5H5v14h10M11 12h10M17.5 8.5 21 12l-3.5 3.5" />,
  mail: <><path d="M3 6h18v13H3z" /><path d="m3 6 9 7 9-7" /></>,
  menu: <path d="M3 6h18M3 12h12M3 18h18" />,
  minus: <path d="M5 12h14" />,
  more: <><circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.2" fill="currentColor" stroke="none" /></>,
  image: <><path d="M3 4h18v16H3z" /><path d="m5 17 4.5-5.5 3.5 4 3-3.5L20 17" /><circle cx="8.5" cy="8.5" r="1.5" /></>,
  play: <><circle cx="12" cy="12" r="8.5" /><path d="m10 8.5 6 3.5-6 3.5V8.5Z" /></>,
  help: <><circle cx="12" cy="12" r="8.5" /><path d="M9.5 9.5A2.5 2.5 0 1 1 12 13v1.5M12 17v.5" /></>,
  rise: <path d="M3 17 9 11l4 4 8-8M15 7h6v6" />,
  rocket: <><path d="M12 3c3 2.5 4.5 6 4.5 9.5L12 17l-4.5-4.5C7.5 9 9 5.5 12 3Z" /><circle cx="12" cy="10" r="1.75" /><path d="M8.5 15 6 21l5-2M15.5 15 18 21l-5-2" /></>,
  rollback: <path d="M4 8h11a5 5 0 0 1 0 10H8M4 8l4-4M4 8l4 4" />,
  shield: <><path d="M12 3 4.5 6v6c0 4.5 3 7.5 7.5 9 4.5-1.5 7.5-4.5 7.5-9V6L12 3Z" /><path d="m8.5 12 2.5 2.5L15.5 10" /></>,
  save: <><path d="M4 4h13l3 3v13H4z" /><path d="M8 4v6h8V4M8 20v-6h8v6" /></>,
  send: <path d="M21 3 3 10.5l7.5 3L14 21l7-18ZM10.5 13.5 21 3" />,
  star: <path d="m12 3.5 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 10.1l6.2-.9L12 3.5Z" />,
  stop: <><circle cx="12" cy="12" r="8.5" /><path d="M9 9h6v6H9z" /></>,
  table: <><path d="M3 5h18v14H3z" /><path d="M3 10h18M3 15h18M9 5v14M15 5v14" /></>,
  team: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.2 2.9-5.5 6.5-5.5s6.5 2.3 6.5 5.5" /><path d="M16 5.5a3.5 3.5 0 0 1 0 7M17.5 14.8c2.5.7 4 2.6 4 5.2" /></>,
  bolt: <path d="M13 3 5 14h6l-2 7 8-11h-6l2-7Z" />,
  warn: <><path d="M12 3 2.5 20h19L12 3Z" /><path d="M12 9v5M12 16.5v.5" /></>,
  list: <path d="M8 6h13M8 12h13M8 18h13M3.5 6h.5M3.5 12h.5M3.5 18h.5" />,
  profile: <><path d="M4 4h16v16H4z" /><path d="M8 9h8M8 13h8M8 17h4" /></>,
  form: <><path d="M5 3h14v18H5z" /><path d="M9 8h6M9 12h6M9 16h3" /></>,
  inbox: <><path d="M3 13 5.5 4h13L21 13v7H3v-7Z" /><path d="M3 13h5l1 3h6l1-3h5" /></>,
  schedule: <><path d="M4 6h16v14H4z" /><path d="M4 10h16M9 3v4M15 3v4" /><path d="m9 15 2 2 4-4" /></>,
  flag: <path d="M6 21V4h12l-2.5 4L18 12H6" />,
  arrowUp: <path d="M12 20V5M6.5 10.5 12 5l5.5 5.5" />,
  arrowDown: <path d="M12 4v15M6.5 13.5 12 19l5.5-5.5" />,
  apartment: <><path d="M4 21V9l8-5 8 5v12M4 21h16" /><path d="M9 21v-5h6v5M9 12h.5M14.5 12h.5" /></>,
};

export const LEDGER_ICONS = { ...BUSINESS, ...COMMON, ...EXTRA };

/**
 * 必须是 forwardRef：antd 的 Tooltip/Popover/Dropdown 需要拿到触发元素的 DOM 节点，
 * 拿不到 ref 就会退回已废弃的 findDOMNode 并在控制台刷警告
 * （antd 自带的图标本身就是 forwardRef，换成普通函数组件后四个页面立刻开始报）。
 */
const LedgerIcon = React.forwardRef(function LedgerIcon(
  { name, size = '1em', style, className, title, ...rest }, ref,
) {
  const path = LEDGER_ICONS[name];
  if (!path) {
    // 静默降级成空占位，绝不让一个拼错的名字把整页炸掉
    if (process.env.NODE_ENV !== 'production') console.warn(`[LedgerIcon] 未知图标: ${name}`);
    return null;
  }
  return (
    <svg
      ref={ref}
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
});

export default LedgerIcon;
