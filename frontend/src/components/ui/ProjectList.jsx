import React from 'react';
import { STATUS_COLORS } from '../../utils/constants';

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

/**
 * 进度条颜色 = 「跟不跟得上」，不是重复左边已有的状态点。
 * 后端 progress_status 已经把 进度 vs 时间进度 判好了，直接用，避免前后端两套算法。
 * 黑/深灰一律不用（用户明确否掉）：中性态用「接近」的浅红，而不是石墨。
 */
const barColor = (p) => {
  if (p.status === '完成') return 'var(--up)';
  if (p.status === '未启动') return 'var(--mute)';
  if (p.status === '风险' || p.is_risk) return 'var(--down)';
  if (p.progress_status === 'ahead') return 'var(--up)';
  if (p.progress_status === 'behind') return 'var(--down)';
  return 'var(--upSoft)';           // on_track：跟得上但没领先
};

export default function ProjectList({ items = [], selectedId, onSelect, onToday }) {
  if (!items.length) {
    return <div className="dl-empty">当前视角下没有项目。换个部门或季度筛选，或点右上角「新增项目」。</div>;
  }
  return (
    <div className="dl">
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
        return (
          <div className={cls.join(' ')} key={p.id} onClick={() => onSelect && onSelect(p)}
            role="button" tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter' && onSelect) onSelect(p); }}>
            <span className="dl-idx">{i + 1}</span>
            <span className="dl-name" title={p.name}>{p.name}</span>
            <span className="dl-owner" title={p.owner_name || ''}>{p.owner_name || '—'}</span>
            <span className="dl-status">
              <i style={{ background: st.dot || 'var(--mute)' }} />{p.status}
            </span>
            <span className="dl-track" title={tp != null ? `进度 ${pct}% · 时间进度 ${Math.round(tp)}%` : `进度 ${pct}%`}>
              <i style={{ width: `${pct}%`, background: barColor(p) }} />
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
              {p.Department?.name ? <em>{p.Department.name}</em> : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}
