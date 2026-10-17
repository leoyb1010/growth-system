import React from 'react';

/**
 * 骨架屏 —— 首屏加载态
 * ------------------------------------------------------------------
 * 为什么不用转圈：转圈只说「在等」，不说「等到的会是什么」。首屏本来就有固定
 * 版式（双主角卡 → 指标行 → 列表），先把版式占住，数据到位时是**填充**而不是
 * **跳变**，视觉位移几乎为零，感知等待也短。
 *
 * 只用于首屏（还没有任何数据时）。已经有数据的刷新一律保留旧数据，
 * 换骨架屏反而是倒退 —— 会把用户正在看的数字换成灰条。
 *
 * 动效：1.6s 扫光，reduced-motion 下退化为静态灰块（不闪）。
 */
function Bar({ w = '100%', h = 12, mt = 0, flat = false }) {
  // 圆角走 class 不走内联：内联变量让契约守卫无法核验值是不是令牌，
  // 而「圆角只用令牌」这条恰恰是守卫最该守住的。flat 用于图表占位（数据面 0 圆角）。
  return <div className={flat ? 'sk-bar sk-bar-flat' : 'sk-bar'} style={{ width: w, height: h, marginTop: mt }} />;
}

export default function PageSkeleton({ variant = 'dashboard' }) {
  // table：表格页（KpiPage 指标明细）此前传了 'table' 却落到默认的主控台骨架（双主角卡），与真实版式对不上
  if (variant === 'list' || variant === 'table') {
    return (
      <div className="sk" aria-busy="true" aria-label="加载中">
        <Bar w="30%" h={20} />
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="sk-row"><Bar w="22%" /><Bar w="14%" /><Bar w="30%" /><Bar w="10%" /></div>
        ))}
      </div>
    );
  }
  if (variant === 'panel') {
    return (
      <div className="sk" aria-busy="true" aria-label="加载中">
        <div className="sk-card"><Bar w="24%" h={14} /><Bar w="46%" h={30} mt={12} /><Bar w="100%" h={8} mt={16} /><Bar w="100%" h={8} mt={8} /></div>
      </div>
    );
  }
  // cockpit（驾驶舱环廊式，2026-09-05）：双主角 + 三小卡 → 指标带 → 环廊舞台 → 底部两块。
  // 骨架逐块对齐新版式，数据到位是填充不是跳变（CLS 预算 0.1）。
  if (variant === 'cockpit') {
    return (
      <div className="sk sk-cockpit" aria-busy="true" aria-label="加载中">
        <div className="sk-top">
          {[0, 1].map((i) => (
            <div key={i} className="sk-card sk-card-r">
              <Bar w="28%" h={13} />
              <Bar w="52%" h={40} mt={10} />
              <Bar w="100%" h={5} mt={18} />
              <Bar w="100%" h={5} mt={8} />
              <Bar w="100%" h={40} mt={12} flat />
            </div>
          ))}
          <div className="sk-stack">
            {[0, 1, 2].map((i) => <div key={i} className="sk-card sk-card-r"><Bar w="60%" h={11} /><Bar w="30%" h={22} mt={8} /></div>)}
          </div>
        </div>
        <div className="sk-band">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="sk-cell"><Bar w="50%" h={11} /><Bar w="60%" h={22} mt={8} /><Bar w="100%" h={20} mt={8} flat /><Bar w="100%" h={3} mt={8} /></div>
          ))}
        </div>
        <Bar w="28%" h={14} mt={6} />
        <div className="sk-stage" />
        <div className="sk-bottom">
          <div className="sk-card sk-card-r">{[0, 1, 2, 3].map((i) => <Bar key={i} w={`${55 + i * 10}%`} h={18} mt={i ? 11 : 0} />)}</div>
          <div className="sk-card sk-card-r"><Bar w="100%" h={20} /><Bar w="100%" h={20} mt={4} /><Bar w="100%" h={20} mt={4} /><Bar w="100%" h={20} mt={4} /></div>
        </div>
      </div>
    );
  }
  // dashboard：双主角卡 + 四指标 + 列表
  return (
    <div className="sk" aria-busy="true" aria-label="加载中">
      <div className="sk-hero">
        {[0, 1].map((i) => (
          <div key={i} className="sk-card">
            <Bar w="28%" h={13} />
            <Bar w="52%" h={34} mt={10} />
            <Bar w="100%" h={8} mt={18} />
            <Bar w="100%" h={8} mt={8} />
            <Bar w="100%" h={52} mt={18} flat />
          </div>
        ))}
      </div>
      <div className="sk-grid">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="sk-card"><Bar w="40%" h={13} /><Bar w="60%" h={26} mt={10} /><Bar w="100%" h={6} mt={16} /></div>
        ))}
      </div>
      <div className="sk-card"><Bar w="20%" h={14} />{[0, 1, 2].map((i) => <Bar key={i} w="100%" h={14} mt={12} />)}</div>
    </div>
  );
}
