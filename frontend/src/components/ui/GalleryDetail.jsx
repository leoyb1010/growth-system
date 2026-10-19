import { isContinuous, goalPctOf, projectMetricText, operatingStatusOf, operatingToneOf } from '../../utils/projectManagement';
import React, { useRef } from 'react';

/**
 * 智能详情（驾驶舱环廊式升级 · 2026-09-05）—— 与环廊选中卡实时联动
 * ------------------------------------------------------------------
 * 两个插槽同一份组件：≥1620 视口渲染在右栏（inline=false，竖排、按钮沉底），
 * 以下渲染在环廊正下方（inline=true，左右两列）。
 * 自上而下：标题 + n / N → 部门 · 类型（mono，代替稿里并不存在的项目编号）→
 *   项目名 + 优先级胶囊 → 工作目标 → 完成率条（色由后端 progress_status 决定，刻度是时间进度）→
 *   明细 5 行 → AI 提醒（只用已取到的个人摘要，换卡不发 LLM 请求）→ 目标偏差 → 两个按钮。
 * 「完成复核」后端没有这个动作：主按钮是「更新进展」（复用今日更新弹层，走乐观锁的真实写入），
 * 幽灵按钮「在重点工作中打开」（/projects?focus=id）。
 */
const STATUS_TEXT_TONE = {
  '风险': 'down', '阻塞中': 'down', '未启动': 'faint', '进行中': 'upSoftText', '合作中': 'upSoftText', '完成': 'up',
};
const PROGRESS_BAR_TONE = { ahead: 'up', on_track: 'upSoft', behind: 'down' };
const clamp = (v) => Math.max(0, Math.min(100, Number(v) || 0));

function dueText(p) {
  if (!p?.due_date) return '未设到期';
  const d = p.days_until;
  const tail = d == null ? '' : d < 0 ? ` · 逾期 ${-d} 天` : d === 0 ? ' · 今天' : ` · 剩 ${d} 天`;
  return `${p.due_date}${tail}`;
}

export default function GalleryDetail({
  project, index = 0, total = 0, timeProgress, aiItems = [], aiScoped = false, aiEnabled = true,
  deviation = [], onUpdate, onOpen, onHoverChange, inline = false, canUpdate = true,
}) {
  const hoverRef = useRef(false);
  const focusRef = useRef(false);
  const p = project;
  const tp = p?.time_progress ?? timeProgress;
  const continuous = isContinuous(p);
  const tpc = continuous || tp == null ? null : clamp(tp);
  const barTone = continuous ? operatingToneOf(p) : p ? (PROGRESS_BAR_TONE[p.progress_status] || 'graphite') : 'graphite';
  const stTone = p ? (STATUS_TEXT_TONE[p.status] || 'ink') : 'ink';
  const priHi = p?.priority === '高';

  const main = (
    <div className="ck-dt-main">
      <div className="ck-dt-head">
        <span className="ck-dt-icon"><i /></span>
        <span className="ck-dt-title">智能详情</span>
        <span className="ck-dt-idx">{total ? `${index + 1} / ${total}` : '0 / 0'}</span>
      </div>
      {!p ? (
        <div className="ck-dt-none" style={{ marginTop: 16 }}>当前季度没有进行中的重点工作，环廊为空时这里没有详情。</div>
      ) : (
        <>
          <div className="ck-dt-code">{[p.dept_name, p.type].filter(Boolean).join(' · ') || '未归类'}</div>
          <div className="ck-dt-name">
            <b title={p.name}>{p.name}</b>
            <span className={priHi ? 'ck-dt-pri ck-dt-pri-hi' : 'ck-dt-pri ck-dt-pri-md'}>{p.priority || '中'}优先级</span>
          </div>
          <div className="ck-dt-desc">{p.goal || p.weekly_progress || '尚未填写工作目标 —— 在重点工作里补一句，周报与 AI 提醒都会引用它。'}</div>
          <div className="ck-dt-bar">
            <span className="ck-track">
              <i style={{ width: `${clamp(goalPctOf(p))}%`, background: `var(--${barTone})` }} />
              {tpc != null && <b style={{ left: `${tpc}%` }} title={`时间进度 ${tpc.toFixed(0)}%`} />}
            </span>
            {/* 数字照实显示（数据里真有 250% / −20% 这种脏值时不能把它洗成 100% / 0%），条宽才夹到 0–100 */}
            <b className="ck-dt-pct">{goalPctOf(p) == null ? '—' : `${Math.round(goalPctOf(p))}%`}</b>
          </div>
          <div className="ck-dt-sub">
            {continuous ? `本季目标：${projectMetricText(p)}` : '完成率 vs 时间进度'}{tpc != null ? ` ${tpc.toFixed(0)}%` : ''}
            {!continuous && (p.progress_status === 'behind' ? ' · 落后' : p.progress_status === 'ahead' ? ' · 领先' : p.progress_status === 'on_track' ? ' · 接近' : '')}
          </div>
          <div className="ck-dt-rows">
            <div className="ck-dt-row"><span>负责人</span><b>{p.owner_name || '未指派'}</b></div>
            <div className="ck-dt-row"><span>所属线</span><b>{p.type || p.dept_name || '—'}</b></div>
            <div className="ck-dt-row"><span>{continuous ? '动作截止' : '截止'}</span><b style={p.days_until != null && p.days_until < 0 ? { color: 'var(--down)' } : undefined}>{continuous ? p.action_due_date || '未设动作日期' : dueText(p)}</b></div>
            <div className="ck-dt-row"><span>当前状态</span><b style={{ color: `var(--${stTone})` }}>{operatingStatusOf(p)}</b></div>
            <div className="ck-dt-row"><span>优先级</span><b style={priHi ? { color: 'var(--up)' } : undefined}>{p.priority || '中'}</b></div>
            {p.days_since_update != null && (
              <div className="ck-dt-row"><span>最近更新</span><b style={p.days_since_update > 3 ? { color: 'var(--downSoftText)' } : undefined}>{p.days_since_update === 0 ? '今天' : `${p.days_since_update} 天前`}</b></div>
            )}
          </div>
        </>
      )}
    </div>
  );

  const side = (
    <div className="ck-dt-side">
      <div className="ck-dt-card">
        <div className="ck-dt-card-t">
          <span>AI 经营提醒</span>
          <em>{!aiEnabled ? '未开启' : aiScoped ? '与本项目相关' : '全局 · 前 3 条'}</em>
        </div>
        {!aiEnabled ? <div className="ck-dt-none">AI 个人提醒未开启</div>
          : aiItems.length === 0 ? <div className="ck-dt-none">暂无必须处理的提醒</div>
            : aiItems.slice(0, 3).map((a, i) => (
              <div className="ck-dt-ai" key={a.id || `${a.title}-${i}`} title={[a.description, a.suggested_action ? `建议：${a.suggested_action}` : ''].filter(Boolean).join('｜')}>
                <i />
                <span>{a.title}{a.suggested_action ? `：${a.suggested_action}` : a.description ? `：${a.description}` : ''}</span>
              </div>
            ))}
      </div>
      <div className="ck-dt-card">
        <div className="ck-dt-card-t"><span>目标偏差</span><em>{deviation?.length ? '落后于时间进度' : '本视角'}</em></div>
        {deviation === null ? <div className="ck-dt-none">历史指标见上方；当前目标偏差请回到当前季度查看。</div> : deviation.length === 0
          ? <div className="ck-dt-none ck-dt-none-ok">各项指标均不落后于时间进度</div>
          : deviation.map((d) => (
            <div className="ck-dt-dev" key={d.key || d.label} role={d.onClick ? 'button' : undefined} tabIndex={d.onClick ? 0 : undefined}
              onClick={d.onClick} onKeyDown={(e) => { if (d.onClick && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); d.onClick(); } }}
              style={d.onClick ? { cursor: 'pointer' } : undefined}>
              <i /><span>{d.label}</span><b>{d.value}</b>
            </div>
          ))}
      </div>
      <div className="ck-dt-actions">
        <button type="button" className="ck-btn" disabled={!p} onClick={() => p && onOpen && onOpen(p)}>在重点工作中打开</button>
        <button type="button" className="ck-btn ck-btn-primary" disabled={!p || !canUpdate}
          title={!canUpdate ? '当前账号没有更新项目的权限' : undefined}
          onClick={() => p && canUpdate && onUpdate && onUpdate(p)}>更新进展</button>
      </div>
    </div>
  );

  const hoverProps = onHoverChange ? {
    onMouseEnter: () => { hoverRef.current = true; onHoverChange(true); },
    onMouseLeave: () => { hoverRef.current = false; onHoverChange(focusRef.current); },
    onFocusCapture: () => { focusRef.current = true; onHoverChange(true); },
    onBlurCapture: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        focusRef.current = false;
        onHoverChange(hoverRef.current);
      }
    },
  } : {};

  if (inline) {
    return (
      <section className="ck-detail-inline" aria-label="智能详情" {...hoverProps}>
        {main}
        {side}
      </section>
    );
  }
  return (
    <aside className="ck-rail" aria-label="智能详情" {...hoverProps}>
      <div className="ck-dt">
        {main}
        {side}
      </div>
    </aside>
  );
}
