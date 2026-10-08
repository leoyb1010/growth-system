import React, { useRef } from 'react';
import { STATUS_COLORS, projectBarTone } from '../../utils/constants';
import useFlip from '../../hooks/useFlip';

/**
 * 重点工作列表
 * ------------------------------------------------------------------
 * 走统一列表语法 .dl（见 shell.css「统一列表语法」段）。
 *
 * 2026-08-18 重做的原因：上一版把「名称」列设成最大的 fr，而项目名普遍只有
 * 5-8 个字，多出来的宽度全变成名称格内部的死白，屏幕越宽越难看。现在：
 *   · 名称列封顶，余量让给进度条（越长越有用的图形）；
 *   · 每行固定带一条副行，放 weekly_progress —— 也就是这个项目最新在发生什么。
 *     以前这段文字只有点开右侧详情才看得到，列表则在放空。
 *   · 没有进展的行明写「尚无进展记录」，把空白变成待办信号。
 */
const dueText = (d) => {
  if (d == null) return '—';
  if (d < 0) return `逾期 ${-d} 天`;
  if (d === 0) return '今天';
  return `还剩 ${d} 天`;
};

// 副行取最新进展；多行文本压成一行，避免列表被撑成图文混排
const oneLine = (t) => String(t || '').replace(/\s+/g, ' ').trim();


export default function ProjectList({ items = [], selectedId, settledId = null, onSelect, onToday, loading = false, error = null, onRetry }) {
  // 位置连续（2026-09-23 动效 ⑥）：换视角 / 排序 / 筛选时，还在的行滑到新位置、新行落定
  const listRef = useRef(null);
  useFlip(listRef, items.map((p) => p.id).join(','));
  // 「还没到」不是「不存在」。此前这三种状态共用同一句为"筛选无结果"写的文案，
  // 于是取数在途的一秒多里，页面在劝用户去改筛选、去新增——而数据其实马上就到。
  if (loading && !items.length) {
    return <div className="dl-empty">正在加载项目…</div>;
  }
  if (error && !items.length) {
    return (
      <div className="dl-empty">
        项目列表没能加载出来：{error}
        {onRetry ? <><br /><button type="button" className="link-btn" onClick={onRetry}>重试</button></> : null}
      </div>
    );
  }
  if (!items.length) {
    return <div className="dl-empty">当前视角下没有项目。换个部门或季度筛选，或点右上角「新增项目」。</div>;
  }
  return (
    <div className="dl" ref={listRef}>
      <div className="dl-head">
        <span>#</span>
        <span>名称 / 最新进展</span>
        <span>负责人</span>
        <span>状态</span>
        <span>进度</span>
        <span style={{ textAlign: 'right' }}>%</span>
        <span style={{ textAlign: 'right' }}>到期</span>
        <span />
      </div>
      {items.map((p, i) => {
        const st = STATUS_COLORS[p.status] || {};
        const d = p.days_until_due;
        const overdue = d != null && d < 0 && p.status !== '完成';
        const pct = Math.max(0, Math.min(100, Number(p.progress_pct) || 0));
        // 状态已完成但进度没推到 100：是录入遗漏，不藏起来，用弱提示标出来
        const staleDone = p.status === '完成' && pct < 100;
        const progress = oneLine(p.weekly_progress);
        const tp = Number.isFinite(Number(p.time_progress)) ? Number(p.time_progress) : null;
        const cls = ['dl-row'];
        if (p.status === '风险') cls.push('dl-row-risk');
        if (String(selectedId) === String(p.id)) cls.push('dl-row-on');
        // 保存回执：这一行刚保存过（数据已回来）—— 一层达成红由浅到深再退去
        if (settledId != null && String(settledId) === String(p.id)) cls.push('dl-row-settle');
        return (
          <div className={cls.join(' ')} key={p.id} data-flip-key={p.id} onClick={() => onSelect && onSelect(p)}
            role="button" tabIndex={0}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget || !['Enter', ' '].includes(e.key)) return;
              e.preventDefault();
              if (onSelect) onSelect(p);
            }}>
            <span className="dl-idx">{i + 1}</span>
            <span className="dl-name" title={p.name}>{p.name}</span>
            <span className="dl-owner" title={p.owner_name || ''}>{p.owner_name || '—'}</span>
            <span className="dl-status">
              <i style={{ background: st.dot || 'var(--mute)' }} />{p.status}
            </span>
            <span className="dl-track" title={tp != null ? `进度 ${pct}% · 时间进度 ${Math.round(tp)}%` : `进度 ${pct}%`}>
              <i style={{ width: `${pct}%`, background: `var(--${projectBarTone(p)})` }} />
              {/* 时间进度刻度：条该长到哪儿才算跟上，一眼可见，不靠比大小猜 */}
              {tp != null && tp > 0 && tp < 100 && p.status !== '完成'
                ? <u style={{ left: `${Math.min(100, tp)}%` }} /> : null}
            </span>
            <span className={staleDone ? 'dl-pct dl-pct-warn' : 'dl-pct'}
              title={staleDone ? '状态已标完成，但进度还停在这个数值，建议补录到 100%' : undefined}>
              {pct}%
            </span>
            <span className={overdue ? 'dl-due dl-due-over' : 'dl-due'}>{dueText(d)}</span>
            <span className="dl-act">
              {onToday && (
                <button type="button" onClick={(e) => { e.stopPropagation(); onToday(p); }}>今日更新</button>
              )}
            </span>
            <span className={progress ? 'dl-sub' : 'dl-sub dl-sub-none'} title={progress || undefined}>
              {progress || '尚无进展记录'}
              {p.carried_over ? <em>承接自 {p.year} {p.quarter}</em> : null}
              {p.Department?.name ? <em>{p.Department.name}</em> : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}
