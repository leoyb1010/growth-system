import React from 'react';
import FilterBar from './FilterBar';
import { isContinuous, operatingStatusOf } from '../../utils/projectManagement';
import { isStale, actionDaysUntil } from '../../utils/projectTime';

/**
 * 重点工作筛选行（设计方案 §4.4；2026-10 改版后是通用 FilterBar 的一层薄封装）
 * ------------------------------------------------------------------
 * 七个视角：全部 / 风险 / 断更 / 临期 / 低进度 / 进行中 / 完成。
 * 「风险 / 断更 / 临期 / 低进度」不是 status 字段，是派生条件——所以筛选在客户端做，
 * 与后端的 status 过滤并存而不冲突。
 *   · 风险 = 状态「风险」或「阻塞中」（阻塞中此前在表单、更新弹层、视角里都选不到）；
 *   · 断更 = 未完成且距上次更新满 3 天（与今日更新页「待更新」同一口径，见 utils/projectTime）。
 */
export const LENSES = [
  { key: 'all', label: '全部' },
  { key: 'risk', label: '风险', hint: '运营需关注、阻塞或交付风险' },
  { key: 'stale', label: '断更', hint: '超过 3 天没有更新' },
  { key: 'due', label: '临期', hint: '7 天内到期或已逾期' },
  { key: 'low', label: '需关注', hint: '运营项目按检查点判断；交付项目进度低于 60%' },
  { key: 'doing', label: '进行中' },
  { key: 'done', label: '完成' },
];
export const PROJECT_VIEWS = [{ key: 'list', label: '列表' }, { key: 'kanban', label: '看板' }];
export const LENS_KEYS = LENSES.map((l) => l.key);

/** 视角判定：与 constants 里的业务阈值保持一致，不另立标准 */
export function matchLens(p, lens) {
  if (lens === 'all') return true;
  if (lens === 'risk') return isContinuous(p) ? ['需关注', '阻塞中'].includes(operatingStatusOf(p)) : p.status === '风险' || p.status === '阻塞中';
  if (lens === 'done') return p.status === '完成';
  if (lens === 'doing') return p.status === '进行中' || p.status === '合作中';
  if (lens === 'stale') return isStale(p);
  if (lens === 'due') {
    if (isContinuous(p)) { const d = actionDaysUntil(p); return p.status !== '完成' && d != null && d <= 7; }
    const d = p.days_until_due;
    return p.status !== '完成' && d != null && d <= 7;
  }
  if (lens === 'low') {
    return isContinuous(p) ? operatingStatusOf(p) === '需关注' : p.status !== '完成' && (p.progress_pct ?? 0) < 60;
  }
  return true;
}

export default function ProjectFilterBar({ lens, onLens, counts, view, onView, panelId = 'project-ledger', children }) {
  return (
    <FilterBar lenses={LENSES} lens={lens} onLens={onLens} counts={counts} label="项目视角"
      panelId={panelId} views={PROJECT_VIEWS} view={view} onView={onView}>
      {children}
    </FilterBar>
  );
}
