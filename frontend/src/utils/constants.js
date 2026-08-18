/**
 * 系统级统一常量
 * 所有模块共享的状态色、优先级、排序规则
 */

// 状态色统一映射 — 取自设计令牌（theme/tokens.js）
// 2026-08 重构：语义收敛为「红=达成/增长、绿=落后/风险」，强度靠同色深浅，
// 不再有蓝/黄/紫。只换取色，排序规则与阈值一律不动。
// tag 用 antd 语义名（其色值已由 theme 映射到令牌）；border/dot 直接给令牌变量。
export const STATUS_COLORS = {
  '完成':   { tag: 'var(--up)',    border: 'var(--up)',       dot: 'var(--up)' },
  '进行中': { tag: 'var(--graphite)',    border: 'var(--graphite)', dot: 'var(--graphite)' },
  '合作中': { tag: 'var(--graphite)',    border: 'var(--graphite)', dot: 'var(--graphite)' },
  '阻塞中': { tag: 'var(--downSoft)',    border: 'var(--downSoft)', dot: 'var(--downSoft)' },
  '临期':   { tag: 'var(--downSoft)',    border: 'var(--downSoft)', dot: 'var(--downSoft)' },
  '低进度': { tag: 'var(--downSoft)',    border: 'var(--downSoft)', dot: 'var(--downSoft)' },
  '风险':   { tag: 'var(--down)',      border: 'var(--down)',     dot: 'var(--down)' },
  '未启动': { tag: 'var(--graphite)',    border: 'var(--mute)',     dot: 'var(--mute)' },
  // Performance 专用
  '正常':   { tag: 'var(--up)',    border: 'var(--up)',       dot: 'var(--up)' },
  '预警':   { tag: 'var(--downSoft)',    border: 'var(--downSoft)', dot: 'var(--downSoft)' },
  '严重':   { tag: 'var(--down)',      border: 'var(--down)',     dot: 'var(--down)' },
};

export const defaultStatusColor = { tag: 'var(--mute)', border: 'var(--mute)', dot: 'var(--mute)' };
export const getStatusStyle = (status) => STATUS_COLORS[status] || defaultStatusColor;

// 进度色：沿用既有「红涨绿跌」阈值（≥80 达成 / 60–80 接近 / <60 落后），只换色值来源
export const getProgressColor = (pct) => {
  if (pct >= 80) return 'var(--up)';
  if (pct >= 60) return 'var(--upSoft)';
  return 'var(--down)';
};

// 管理优先级排序权重（越小越靠前）
export const getManagementPriority = (item) => {
  if (item.is_risk || item.status === '风险') return 0;
  if (item.is_due_soon) return 1;
  if (item.severe_warning) return 2;
  if ((item.progress_pct || item.completion_rate || 0) < 60 && item.status !== '完成') return 3;
  return 4;
};

// 相对时间格式化
export const formatRelativeTime = (time) => {
  if (!time) return '-';
  const m = new Date(time);
  const now = new Date();
  const diffMs = now - m;
  const diffMin = Math.floor(diffMs / 60000);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin}分钟前`;
  if (diffHour < 24) return `${diffHour}小时前`;
  if (diffDay < 30) return `${diffDay} 天前`;
  return `${Math.floor(diffDay / 30)}月前`;
};

// 截止日期标签
export const formatDueLabel = (daysUntil) => {
  if (daysUntil === undefined || daysUntil === null) return null;
  if (daysUntil < 0) return { text: `逾期 ${Math.abs(daysUntil)} 天`, color: 'var(--down)' };
  if (daysUntil === 0) return { text: '今天到期', color: 'var(--downSoft)' };
  if (daysUntil <= 3) return { text: `剩 ${daysUntil} 天`, color: 'var(--downSoft)' };
  if (daysUntil <= 7) return { text: `剩 ${daysUntil} 天`, color: 'var(--mute)' };
  return null;
};
