// 全局状态色映射 - V3 系统级标准
// 适用模块：Project / MonthlyTask / Achievement / Performance

// 设计方案 §2.2 的状态映射：完成=--up(达成红)，进行中/合作中=--graphite(中性)，
// 风险=--down(落后绿)，临期/阻塞/低进度=--downSoft，未启动=--mute。
// tag 字段直接给具体令牌值（不再用 antd 预设色名），避免全站冒出多色标签。
export const STATUS_COLORS = {
  // Project / MonthlyTask 状态
  '完成':   { tag: 'var(--up)',        border: 'var(--up)',        dot: 'var(--up)',        bg: 'var(--upWash)' },
  '进行中': { tag: 'var(--graphite)',  border: 'var(--graphite)',  dot: 'var(--graphite)',  bg: 'var(--sunk)' },
  '合作中': { tag: 'var(--graphite)',  border: 'var(--graphite)',  dot: 'var(--graphite)',  bg: 'var(--sunk)' },
  '风险':   { tag: 'var(--down)',      border: 'var(--down)',      dot: 'var(--down)',      bg: 'var(--downWash)' },
  '阻塞中': { tag: 'var(--downSoft)',  border: 'var(--downSoft)',  dot: 'var(--downSoft)',  bg: 'var(--downWash)' },
  '未启动': { tag: 'var(--mute)',      border: 'var(--mute)',      dot: 'var(--mute)',      bg: 'var(--sunk)' },
  // Performance 预警状态
  '正常':   { tag: 'var(--up)',        border: 'var(--up)',        dot: 'var(--up)',        bg: 'var(--upWash)' },
  '预警':   { tag: 'var(--downSoft)',  border: 'var(--downSoft)',  dot: 'var(--downSoft)',  bg: 'var(--downWash)' },
  '严重':   { tag: 'var(--down)',      border: 'var(--down)',      dot: 'var(--down)',      bg: 'var(--downWash)' },
};

export const defaultStatusColor = { tag: 'var(--mute)', border: 'var(--mute)', dot: 'var(--mute)', bg: 'var(--sunk)' };

export const getStatusStyle = (status) => STATUS_COLORS[status] || defaultStatusColor;

// 进度条颜色（保留用于项目进度条，基于项目自身进度）
export const getProgressColor = (pct) => {
  if (pct >= 80) return 'var(--up)';
  if (pct >= 60) return 'var(--downSoft)';
  return 'var(--down)';
};

// 完成率颜色（基于时间进度对比）—— 中国惯例 红达标/绿未达标：达标(好)=红，接近=橙，落后=绿
export const getCompletionColor = (rate, timeProgress) => {
  if (timeProgress !== undefined && timeProgress !== null) {
    if (rate >= timeProgress + 5) return 'var(--up)';
    if (rate >= timeProgress - 5) return 'var(--downSoft)';
    return 'var(--down)';
  }
  // 降级：无时间进度时用硬阈值
  if (rate >= 90) return 'var(--up)';
  if (rate >= 60) return 'var(--downSoft)';
  return 'var(--down)';
};

// 优先级颜色
export const PRIORITY_COLORS = {
  '高': { tag: 'var(--up)',        color: 'var(--up)' },
  '中': { tag: 'var(--downSoft)',  color: 'var(--downSoft)' },
  '低': { tag: 'var(--mute)',      color: 'var(--faint)' },
};

// 管理优先级排序权重（数值越大越优先）
export const MANAGEMENT_PRIORITY = {
  '风险': 100,
  '严重': 100,
  '预警': 80,
  '进行中': 60,
  '未启动': 40,
  '完成': 20,
  '正常': 20,
};

// 计算管理优先级分数（用于排序）
export const calcManagementPriority = (item) => {
  let score = MANAGEMENT_PRIORITY[item.status] || 0;
  // 临期加分
  if (item.days_until_due !== undefined && item.days_until_due >= 0 && item.days_until_due <= 7) {
    score += 50;
  }
  // 落后于时间进度加分
  if (item.progress_status === 'behind' && item.status !== '完成') {
    score += 30;
  }
  // 长期未更新加分
  if (item.days_since_update !== undefined && item.days_since_update > 3) {
    score += 20;
  }
  return score;
};
