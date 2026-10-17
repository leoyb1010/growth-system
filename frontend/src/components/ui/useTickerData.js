import { useEffect, useState } from 'react';
import { fmtInt, isMissing } from '../../utils/format';
import { api, useAuth } from '../../hooks/useAuth';
import { can } from '../../permissions/ability';
import { paceTokenName } from '../../theme/tokens';
import { sharedRequest } from '../../utils/sharedRequest';

/**
 * 顶部数据条取数
 * ------------------------------------------------------------------
 * 只调已有的 GET /api/dashboard（权限与数据范围由后端 applyDataScope 收窄，
 * 部门负责人看到的就是本部门口径）。失败时返回空数组，让数据条整体不渲染，
 * 不在顶栏留下报错痕迹。
 */
// 缺失返回 null（该项整条不播），有值走 utils/format 的取整千分位（单位由条目自带）
const wan = (v) => (isMissing(v) ? null : fmtInt(v));
// 好坏按「完成率 vs 时间进度」判，与主控台一致：领先=红、接近(差 5 个点内)=浅红、落后=绿。
// 以前按绝对完成率(≥100/≥80)判，季度中段谁都到不了 80，于是整条播报全绿——把"领先"也画成了"不好"。
const paceTone = (r, tp) => (r == null ? null : paceTokenName(r, tp));

export function buildTickerItems(d) {
  if (!d) return [];
  const k = d.kpi_cards || {};
  const tp = d.time_progress;
  const out = [];
  const push = (label, value, unit, tone) => {
    if (value === null || value === undefined || value === '') return;
    out.push({ label, value, unit, tone });
  };

  // An unrecorded current period is not a recorded zero. Keep operational items,
  // but do not publish zero-valued KPI headlines for an explicitly empty period.
  if (d.has_period_data !== false) {
  push('部门 GMV', wan(k.total_gmv_actual), '万元', paceTone(k.total_gmv_rate, tp));
  if (k.total_gmv_rate != null) push('GMV 完成率', `${Number(k.total_gmv_rate).toFixed(1)}`, '%', paceTone(k.total_gmv_rate, tp));
  // 各部门 GMV 分项（2026-08-29 产品决策：数据条加密关键指标）。
  // 只列设了 GMV 目标的部门；后端已按数据范围收窄，部门账号只会拿到本部门行。
  (k.dept_cards || []).forEach((c) => {
    if (!c.dept_name || !(Number(c.gmv_target) > 0)) return;
    push(`${c.dept_name} GMV`, wan(c.gmv_actual), '万元', paceTone(c.gmv_rate, tp));
  });
  push('净利润', wan(k.total_profit_actual), '万元', paceTone(k.total_profit_rate, tp));
  if (k.total_profit_rate != null) push('利润完成率', `${Number(k.total_profit_rate).toFixed(1)}`, '%', paceTone(k.total_profit_rate, tp));
  if (d.time_progress != null) push('时间进度', `${Number(d.time_progress).toFixed(1)}`, '%', null);

  // 重点业务指标（CPS / 学习会员 / 其他新形态等），按各自完成率着色
  (k.business_cards || []).slice(0, 6).forEach((c) => {
    const name = c.indicator || c.name;
    if (!name || c.actual == null) return;
    push(name, wan(c.actual), c.unit || '万元', c.rate == null ? null : paceTone(c.rate, tp));
  });

  }

  // 项目面：进行中体量 + 两类需要盯的数
  const inProgress = (d.project_status_distribution || []).find((s) => s.status === '进行中');
  if (inProgress?.count) push('进行中项目', inProgress.count, '个', null);
  if (k.risk_project_count) push('风险项目', k.risk_project_count, '个', 'down');
  if (k.due_this_week_count) push('本周到期', k.due_this_week_count, '个', 'downSoft');

  return out;
}

export default function useTickerData() {
  const [items, setItems] = useState([]);
  const { user } = useAuth();
  const role = user?.role;

  useEffect(() => {
    let alive = true;
    // 渠道/只读账号没有 dashboard.read：不打接口，省掉每次切路由的 403（复审 R3）
    if (!can(role, 'dashboard.read')) { setItems([]); return undefined; }
    sharedRequest(`${user?.id}:/dashboard`, () => api.get('/dashboard'))
      .then((res) => {
        if (!alive) return;
        if (res?.code === 0) setItems(buildTickerItems(res.data));
      })
      .catch(() => { /* 顶栏是装饰位，取数失败就整条不显示 */ });
    return () => { alive = false; };
  }, [role, user?.id]);

  return items;
}
