import React from 'react';

/**
 * 品牌标「脉冲上行」
 * ------------------------------------------------------------------
 * 演进：蓝色 PNG → 红底白「L」字母块 → 现在的图形标。
 * 字母简写不是品牌，全球高级产品没有一个把首字母当标识（2026-08-22 评审拍板）。
 *
 * 图形含义：哨兵心跳走成一条行情上行线 + 右上角一枚达成红「收盘印」方块，
 * 一个图形同时说清机制（每天监测）与结果（增长），也正是本产品的两个签名。
 *
 * 几何与 Ledger Icons 同源：24 网格、方形端点、尖角折线；折线 2.2px（在 24 网格上
 * 比图标的 1.5px 粗，因为品牌标常在 16–48px 间使用，细线会糊）。
 * 单色场合（PNG 页眉/深色底）把 accent 换成 currentColor 即可，印章跟随 tone。
 */
export default function BrandMark({ size = 24, tone = 'default', style, className, ...rest }) {
  // tone='mono' 时整标单色（周报 PNG、打印、极小尺寸用），否则印章走达成红
  const stampFill = tone === 'mono' ? 'currentColor' : 'var(--up)';
  return (
    <span
      className={className}
      role="img"
      aria-label="LeoBMS 增长业务管理系统"
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: size, height: size, flex: `0 0 ${size}px`,
        background: 'var(--accent)', color: 'var(--accent-fg)',
        borderRadius: 'var(--r-ctl)',
        userSelect: 'none',
        ...style,
      }}
      {...rest}
    >
      <svg
        viewBox="0 0 24 24"
        width={Math.round(size * 0.68)}
        height={Math.round(size * 0.68)}
        aria-hidden="true"
        style={{ display: 'block' }}
      >
        <path
          d="M3 17h4l3-6 3 9 4-14"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="square"
          strokeLinejoin="miter"
        />
        <rect x="18.5" y="4" width="3.5" height="3.5" fill={stampFill} stroke="none" />
      </svg>
    </span>
  );
}
