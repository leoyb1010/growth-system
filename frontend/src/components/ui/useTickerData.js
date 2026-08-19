import { useEffect, useState } from 'react';
import { api } from '../../hooks/useAuth';

/**
 * 顶部数据条取数
 * ------------------------------------------------------------------
 * 只调已有的 GET /api/dashboard（权限与数据范围由后端 applyDataScope 收窄，
 * 部门负责人看到的就是本部门口径）。失败时返回空数组，让数据条整体不渲染，
 * 不在顶栏留下报错痕迹。
 */
const wan = (v) => (v == null ? null : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 0 }));
// 好坏按「完成率 vs 时间进度」判，与主控台一致：领先=红、接近(差 5 个点内)=浅红、落后=绿。
// 以前按绝对完成率(≥100/≥80)判，季度中段谁都到不了 80，于是整条播报全绿——把"领先"也画成了"不好"。
const paceTone = (r, tp) => {
  if (r == null) return null;
  if (tp == null) return r >= 100 ? 'up' : 'upSoft';
  const gap = Number(r) - Number(tp);
  return gap >= 0 ? 'up' : gap >= -5 ? 'upSoft' : 'down';
};

export function buildTickerItems(d) {
  if (!d) return [];
  const k = d.kpi_cards || {};
  const tp = d.time_progress;
  const out = [];
  const push = (label, value, unit, tone) => {
    if (value === null || value === undefined || value === '') return;
    out.push({ label, value, unit, tone });
  };

  push('部门 GMV', wan(k.total_gmv_actual), '万元', paceTone(k.total_gmv_rate, tp));
  if (k.total_gmv_rate != null) push('GMV 完成率', `${Number(k.total_gmv_rate).toFixed(1)}`, '%', paceTone(k.total_gmv_rate, tp));
  push('净利润', wan(k.total_profit_actual), '万元', paceTone(k.total_profit_rate, tp));
  if (k.total_profit_rate != null) push('利润完成率', `${Number(k.total_profit_rate).toFixed(1)}`, '%', paceTone(k.total_profit_rate, tp));
  if (d.time_progress != null) push('时间进度', `${Number(d.time_progress).toFixed(1)}`, '%', null);
  if (k.risk_project_count) push('风险项目', k.risk_project_count, '个', 'down');
  if (k.due_this_week_count) push('本周到期', k.due_this_week_count, '个', 'downSoft');

  // 重点业务指标（CPS / 学习会员等），按各自完成率着色
  (k.business_cards || []).slice(0, 4).forEach((c) => {
    const name = c.indicator || c.name;
    if (!name || c.actual == null) return;
    push(name, wan(c.actual), c.unit || '万元', c.rate == null ? null : paceTone(c.rate, tp));
  });

  return out;
}

export default function useTickerData() {
  const [items, setItems] = useState([]);

  useEffect(() => {
    let alive = true;
    api.get('/dashboard')
      .then((res) => {
        if (!alive) return;
        if (res?.code === 0) setItems(buildTickerItems(res.data));
      })
      .catch(() => { /* 顶栏是装饰位，取数失败就整条不显示 */ });
    return () => { alive = false; };
  }, []);

  return items;
}
