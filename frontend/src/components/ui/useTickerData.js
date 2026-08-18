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
const rateTone = (r) => (r == null ? null : r >= 100 ? 'up' : r >= 80 ? 'upSoft' : 'down');

export function buildTickerItems(d) {
  if (!d) return [];
  const k = d.kpi_cards || {};
  const out = [];
  const push = (label, value, unit, tone) => {
    if (value === null || value === undefined || value === '') return;
    out.push({ label, value, unit, tone });
  };

  push('部门 GMV', wan(k.total_gmv_actual), '万元', rateTone(k.total_gmv_rate));
  if (k.total_gmv_rate != null) push('GMV 完成率', `${Number(k.total_gmv_rate).toFixed(1)}`, '%', rateTone(k.total_gmv_rate));
  push('净利润', wan(k.total_profit_actual), '万元', rateTone(k.total_profit_rate));
  if (k.total_profit_rate != null) push('利润完成率', `${Number(k.total_profit_rate).toFixed(1)}`, '%', rateTone(k.total_profit_rate));
  if (d.time_progress != null) push('时间进度', `${Number(d.time_progress).toFixed(1)}`, '%', null);
  if (k.risk_project_count) push('风险项目', k.risk_project_count, '个', 'down');
  if (k.due_this_week_count) push('本周到期', k.due_this_week_count, '个', 'downSoft');

  // 重点业务指标（CPS / 学习会员等），按各自完成率着色
  (k.business_cards || []).slice(0, 4).forEach((c) => {
    const name = c.indicator || c.name;
    if (!name || c.actual == null) return;
    push(name, wan(c.actual), c.unit || '万', rateTone(c.rate));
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
