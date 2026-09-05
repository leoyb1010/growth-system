import React from 'react';

/**
 * StepProgress — 多步任务进度（leotexiao 064 Step Progress）
 * 连接线 scaleX 填充 + 当前节点弹性放大；纯 CSS 过渡（.step-* 见 index.css）。
 *
 * @param {string[]} steps 步骤名
 * @param {number} current 当前进行中的步骤下标（>= steps.length 表示全部完成）
 */
function StepProgress({ steps = [], current = 0, style }) {
  if (!steps.length) return null;
  return (
    <div style={style} className="ui-page-stepprogress">
      <div className="step-track">
        {steps.map((label, i) => (
          <React.Fragment key={label}>
            {i > 0 && <div className="step-connector" data-done={i <= current} />}
            <div className="step-node" data-active={i === current} data-done={i < current}>
              {i < current ? '✓' : i + 1}
            </div>
          </React.Fragment>
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6 }}>
        {steps.map((label, i) => (
          <span key={label} style={{ fontSize: 11.5, color: i === current ? 'var(--color-primary)' : i < current ? 'var(--color-success)' : 'var(--text-3)', fontWeight: i === current ? 700 : 400 }}>
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

export default StepProgress;
