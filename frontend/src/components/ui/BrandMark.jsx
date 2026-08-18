import React from 'react';

/**
 * 品牌标记
 * ------------------------------------------------------------------
 * 原来是一张蓝色的 brand-mark.png —— 全站唯一一处蓝色，出现在顶栏、登录页、
 * 注册页三个最显眼的位置，与「达成红 + 白底」的语言脱节。
 * 改成 CSS 画的红底白 L：跟着令牌走，深色主题也不用换图。
 */
export default function BrandMark({ size = 24, style, className, ...rest }) {
  return (
    <span
      className={className}
      aria-label="LeoBMS"
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: size, height: size, flex: `0 0 ${size}px`,
        background: 'var(--up)', color: '#fff',
        fontFamily: 'var(--font-mono)', fontWeight: 700,
        fontSize: Math.round(size * 0.52), lineHeight: 1, letterSpacing: '-0.02em',
        userSelect: 'none',
        ...style,
      }}
      {...rest}
    >L</span>
  );
}
