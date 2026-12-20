import React, { useRef } from 'react';
import { Tooltip } from 'antd';
import { STATUS_COLORS, projectBarTone } from '../../utils/constants';
import { freshText, isStale, dueShort, dueTip, isOverdue, timeProgressOf, showTick, pctOf } from '../../utils/projectTime';
import { isContinuous, goalPctOf, projectMetricText, operatingStatusOf, operatingToneOf } from '../../utils/projectManagement';
import useFlip from '../../hooks/useFlip';
import EmptyState from '../EmptyState';
import PageSkeleton from './PageSkeleton';

/**
 * 重点工作列表（2026-10 界面改版，方案 demo A）
 * ------------------------------------------------------------------
 * 走统一列表语法 .dl（.dl-v2 一套列定义，月度重点 / 季度成果 / 今日更新共用同一套行结构）。
 *   项目（名称 + 最新进展副行 + 承接标）/ 负责人·部门 / 状态（7px 方点 + 文字）
 *   / 进度条（竖线 = 时间进度）/ 完成 % / 到期（MM/DD，剩余天数在悬停里）/ 更新于 + 「更新」
 *
 * 交互结构（a11y）：行本身是 <div>，不是 role=button —— 以前整行是按钮、里面又套「今日更新」按钮，
 * 读屏会把两个可交互元素嵌在一起。现在行里是两个并列的真按钮：项目名（打开详情）与「更新」；
 * 鼠标点行的空白处仍然打开详情（点到按钮上则交给按钮自己）。
 *
 * 「更新」按钮：断更的行常驻，其余悬停才出现，触屏一律常驻（见 shell.css .dl-upd）。
 */
const oneLine = (t) => String(t || '').replace(/\s+/g, ' ').trim();

export default function ProjectList({
  items = [], selectedId, settledId = null, onSelect, onToday,
  loading = false, error = null, onRetry, id, emptyText,
}) {
  const listRef = useRef(null);
  useFlip(listRef, items.map((p) => p.id).join(','));
  if (loading && !items.length) {
    return <div id={id}><PageSkeleton variant="list" /></div>;
  }
  if (error && !items.length) {
    return (
      <EmptyState compact boxed variant="error" id={id} title="项目列表没能加载出来" reason={error}
        extra={onRetry ? <button type="button" className="link-btn" onClick={onRetry}>重试</button> : null} />
    );
  }
  if (!items.length) {
    return <EmptyState compact boxed variant="projects" id={id} title={emptyText || '当前视角下没有项目'} reason={emptyText ? undefined : '换个视角、部门或季度看看。'} />;
  }
  const hasContinuous = items.some(isContinuous);
  const mixed = hasContinuous && items.some((item) => !isContinuous(item));
  const openRow = (e, p) => {
    // 点到行内按钮 / 链接：交给它们自己处理
    if (e.target.closest && e.target.closest('button, a, input, label')) return;
    if (onSelect) onSelect(p);
  };
  return (
    <div className={`dl dl-v2 dl-proj${hasContinuous ? ' dl-ops' : ''}`} ref={listRef} id={id} role="region" aria-label="项目列表">
      <div className="dl-head" aria-hidden="true">
        <span>项目</span>
        <span>负责人 · 部门</span>
        <span>{hasContinuous ? '运营状态' : '状态'}</span>
        <span>{hasContinuous ? '本季目标 / 实际' : '交付进度'}</span>
        <span className="dl-r">达成</span>
        <span>{mixed ? '下一步 / 到期' : hasContinuous ? '下一步' : '到期'}</span>
        <span>更新于</span>
      </div>
      {items.map((p) => {
        const st = STATUS_COLORS[p.status] || {};
        const continuous = isContinuous(p);
        const pct = continuous ? goalPctOf(p) : pctOf(p);
        const staleDone = p.status === '完成' && pct < 100;
        const progress = oneLine(p.weekly_progress);
        const tp = timeProgressOf(p);
        const stale = isStale(p);
        const cls = ['dl-row'];
        if (String(selectedId) === String(p.id)) cls.push('dl-row-on');
        if (stale) cls.push('dl-row-stale');
        if (settledId != null && String(settledId) === String(p.id)) cls.push('dl-row-settle');
        return (
          <div className={cls.join(' ')} key={p.id} data-flip-key={p.id} onClick={(e) => openRow(e, p)}>
            <div className="dl-c-main">
              <div className="dl-nm">
                <button type="button" className="dl-open" title={p.name} onClick={() => onSelect && onSelect(p)}>{p.name}</button>
                {p.carried_over ? <span className="dl-chip">承接自 {p.year} {p.quarter}</span> : null}
              </div>
              <div className={progress ? 'dl-nm-sub' : 'dl-nm-sub dl-nm-none'} title={progress || undefined}>
                {progress || '尚无进展记录'}
              </div>
            </div>
            <div className="dl-who">
              <span title={p.owner_name || ''}>{p.owner_name || '未指派'}</span>
              {p.Department?.name ? <small>{p.Department.name}</small> : null}
            </div>
            <div className="dl-st" title={p.operating_status_reason}><i style={{ background: continuous ? `var(--${operatingToneOf(p)})` : st.dot || 'var(--mute)' }} />{operatingStatusOf(p)}</div>
            {continuous ? <div className="op-goal-cell"><b>{projectMetricText(p)}</b><small>{p.cycle_goal?.metric_name || '设置目标后按检查点评估'}</small><span className="op-goal-track"><i style={{ width: `${Math.max(0, Math.min(100, pct || 0))}%`, background: `var(--${operatingToneOf(p)})` }} /></span></div> : <div className="dl-bar" title={tp != null ? `进度 ${pct}% · 时间进度 ${Math.round(tp)}%` : `进度 ${pct}%`}><b style={{ width: `${pct}%`, background: `var(--${projectBarTone(p)})` }} />{showTick(p) ? <u style={{ left: `${tp}%` }} /> : null}</div>}
            <div className={staleDone && !continuous ? 'dl-pct dl-pct-warn' : 'dl-pct'}>{pct == null ? '—' : `${Math.round(pct)}%`}</div>
            {continuous ? <div className="op-next-cell" title={p.next_action || '尚未填写下一步'}><span>{p.next_action || '待补充动作'}</span><small>{p.action_due_date ? `${dueShort(p.action_due_date)} 截止` : '未设动作日期'}</small></div> : <Tooltip title={dueTip(p)} mouseEnterDelay={0.15}><div className={isOverdue(p) ? 'dl-due2 dl-due-over' : 'dl-due2'}>{mixed && p.due_date ? '到期 ' : ''}{dueShort(p.due_date)}</div></Tooltip>}
            <div className={stale ? 'dl-fresh dl-fresh-stale' : 'dl-fresh'}>
              <span>{freshText(p.updated_at)}</span>
              {onToday && p.status !== '完成' ? (
                <button type="button" className="dl-upd" aria-label={`更新「${p.name}」`}
                  onClick={() => onToday(p)}>更新</button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
