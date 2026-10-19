import { weeklyProjectProgress, weeklyProjectStatus } from './weeklyProjectProgress';
import { paceColorOf } from '../components/ui/KpiTable';
import { fmtYuan, fmtSignedYuan, fmtCount, fmtRatioPct, isMissing, DASH } from './format';

/**
 * 周报导出（Markdown / Word）及其与页面共用的小工具（2026-09-23 v1.101.0 从 WeeklyReportPage 原样移出）
 * ------------------------------------------------------------------
 * 纯函数：只吃周报 content，不碰组件状态。搬迁是逐字的（组件内的函数只减了两格缩进，
 * Word 文档头那段跨行模板字符串的内部行原样保留），输出与搬迁前逐字节一致 ——
 * 见 weeklyReportExport.test.js，以及发版前在隔离环境对同一份周报的新旧导出结果比对。
 */

/**
 * 周报着色（r7 M-4）
 * status = 后端算好的 progress_status（周报的部门汇总 gmv / others 都带，
 * 见 weeklyReportService.paceOf）。反向指标（客诉率）必须吃它：
 * 拿原始 completion_rate 自己判，2%/5% 这种健康值会被染成落后绿。
 * 老周报快照没有这个字段 → paceColorOf 内部回退到「完成率 vs 时间进度」。
 */
const paceColor = (rate, timeProgress, text = false, status) => paceColorOf(status, rate, timeProgress, text);

// 数字格式统一走 utils/format（2026-09-23 v1.101.0）：缺失显示「—」而不是 0；金额只写「万元/元」、不再拼 ¥
// （旧 fmtMoney 自带「万元」、调用处又加 ¥，外发周报里是「¥12.3 万元」）；计数不再误用金额格式。
const fmtPercent = fmtRatioPct;

const fmtDayOverDayPct = (value) => {
  if (value == null) return '前日为0';
  const n = Number(value) || 0;
  return `${n.toFixed(Math.abs(n) >= 10 ? 1 : 2)}%`;
};

const fmtCpsDayOverDay = (cps) => {
  const d = cps?.day_over_day || {};
  if (!d.current_date) return '暂无日环比';
  return `${fmtSignedYuan(d.actual_amount_delta)}（${fmtDayOverDayPct(d.actual_amount_delta_pct)}）`;
};

/**
 * 同组 rowSpan 合并辅助函数
 * 返回带 rowSpan 信息的数组，同 dept_name 连续行的部门列合并
 */
// 带符号的「万」；缺失写「—」，不写「+null万」（2026-10-17 审计：Word 导出分支）
const signedWan = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Number(v) >= 0 ? '+' : ''}${v}万`);

function addRowSpan(items) {
  if (!items || items.length === 0) return [];
  // 按 dept_name 分组，保持原始顺序
  const result = items.map(item => ({ ...item, deptRowSpan: 0 }));
  let i = 0;
  while (i < result.length) {
    const dept = result[i].dept_name;
    let j = i;
    while (j < result.length && result[j].dept_name === dept) j++;
    // i ~ j-1 是同一组
    result[i].deptRowSpan = j - i;
    i = j;
  }
  return result;
}

// ===== 兼容旧周报：management_comment 合并到 week_conclusion =====
const getConclusion = (data) => {
  const auto = data.week_conclusion || '';
  const manual = data.management_comment || '';
  if (!auto && !manual) return '';
  if (!manual) return auto;
  if (!auto) return manual;
  return auto + '\n\n✍' + manual;
};

const getBusinessSummary = (data) => data.business_summary || {
  aso: data.aso_summary,
  cps: data.cps_summary,
};

const docEsc = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const buildMergedHtmlRows = (items, textFn) => {
  if (!items || items.length === 0) return '';
  const rows = addRowSpan(items);
  return rows.map(p => {
    const rowStyle = p.status === '风险' ? ' style="background:var(--downWash)"' : '';   // 同上：风险=--down 系
    const deptCell = p.deptRowSpan > 0 ? `<td rowspan="${p.deptRowSpan}" style="width:80px;white-space:nowrap">${docEsc(p.dept_name)}</td>` : '';
    return `<tr${rowStyle}>${deptCell}<td style="width:180px">${docEsc(p.name)}</td><td class="text-cell">${textFn(p)}</td><td style="width:180px;text-align:left">${docEsc(weeklyProjectProgress(p))}</td><td style="width:70px;text-align:center">${p.status === '风险' ? '<span style="background:var(--down);color:#fff;padding:2px 8px;border-radius:0;font-size:11.5px">风险</span>' : (docEsc(weeklyProjectStatus(p)))}</td></tr>`;
  }).join('');
};

const generateMarkdown = (content) => {
  const { kpi_summary, project_progress, risk_and_warnings, next_week_key_work, next_week_focus, new_achievements } = content;
  const keyWorkItems = Array.isArray(next_week_key_work) ? next_week_key_work : (Array.isArray(next_week_focus?.upcoming_projects) ? next_week_focus.upcoming_projects : []);
  const conclusion = getConclusion(content);
  const business = getBusinessSummary(content);
  // 表格单元格转义：竖线会截断列、换行会碎表
  const mdCell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, '<br/>');
  let md = `# 增长组业务周报\n\n`;
  md += `**周期**：${content.week_start} 至 ${content.week_end}\n\n`;
  if (conclusion) md += `**本周结论**：${conclusion.replace(/\n/g, '；')}\n\n`;
  md += `---\n\n`;
  md += `## 一、本周数据摘要\n\n`;
  if (kpi_summary?.length) {
    const grouped = content.kpi_summary_grouped;
    const tp = grouped?.time_progress;
    if (tp != null) md += `> 季度时间进度：${tp}%\n\n`;
    if (grouped) {
      if (grouped.row1?.length) {
        md += `### 部门级指标\n\n| 指标 | 完成率 | 目标 | 实际 | 单位 |\n|------|--------|------|------|------|\n`;
        grouped.row1.forEach(k => { md += `| ${k.label} | ${k.rate}% | ${k.target} | ${k.actual} | ${k.unit} |\n`; });
        md += `\n`;
      }
      if (grouped.row2?.length) {
        md += `### 各组 GMV\n\n| 部门 | 完成率 | 目标 | 实际 | 单位 |\n|------|--------|------|------|------|\n`;
        grouped.row2.forEach(k => { md += `| ${k.label} | ${k.completion_rate}% | ${k.target} | ${k.actual} | ${k.unit} |\n`; });
        md += `\n`;
      }
      if (grouped.row3?.length) {
        md += `### 其他业务指标\n\n| 部门·指标 | 完成率 | 目标 | 实际 | 单位 |\n|-----------|--------|------|------|------|\n`;
        grouped.row3.forEach(k => { md += `| ${k.label} | ${k.completion_rate}% | ${k.target} | ${k.actual} | ${k.unit} |\n`; });
        md += `\n`;
      }
    } else {
      md += `| 部门 | 指标 | 完成率 | 目标 | 实际 | 单位 |\n|------|------|--------|------|------|------|\n`;
      kpi_summary.forEach(k => { md += `| ${k.dept_name} | ${k.indicator} | ${k.completion_rate}% | ${k.target} | ${k.actual} | ${k.unit} |\n`; });
    }
  } else { md += `暂无数据\n`; }
  md += `\n## 重点业务速览\n\n`;
  if (business?.aso?.enabled) {
    if (business.aso.has_data) {
      const aso = business.aso;
      md += `### ASO 优化\n\n`;
      md += `| 优化词 | T1 到榜 | T3 到榜 | T3率 | 消耗 |\n|---|---:|---:|---:|---:|\n`;
      md += `| ${fmtCount(aso.current?.optimized_keywords)} | ${fmtCount(aso.current?.t1_keywords)} | ${fmtCount(aso.current?.t3_keywords)} | ${fmtPercent(aso.current?.t3_rate)} | ${fmtYuan(aso.current?.total_cost)} |\n\n`;
    } else {
      md += `### ASO 优化\n\n本周暂无 ASO 日报数据\n\n`;
    }
  }
  if (business?.cps?.enabled) {
    if (business.cps.has_data) {
      const cps = business.cps;
      md += `### CPS 投流\n\n`;
      md += `| 实收 | 签约 | 较前一日实收 | 退款 | 预警 |\n|---:|---:|---:|---:|---:|\n`;
      md += `| ${fmtYuan(cps.current?.actual_amount)} | ${fmtCount(cps.current?.actual_count)} | ${fmtCpsDayOverDay(cps)} | ${fmtCount(cps.current?.refund_count)} | ${fmtCount(cps.current?.alert_count)} |\n\n`;
    } else {
      md += `### CPS 投流\n\n本周暂无 CPS 投流数据\n\n`;
    }
  }

  const mrMd = content.monthly_recap;
  const mrKpiShow = mrMd?.kpi?.has_data;
  if (mrMd && (mrKpiShow || (mrMd.aso?.enabled && mrMd.aso?.has_data) || (mrMd.cps?.enabled && mrMd.cps?.has_data))) {
    const cmp = mrMd.compare_period?.start ? `${parseInt(mrMd.compare_period.start.slice(5, 7), 10)}月` : '上月';
    const dd = (v, money) => (v == null || v === 0) ? '' : `（较${cmp} ${v >= 0 ? '+' : '-'}${money ? fmtYuan(Math.abs(v)) : fmtCount(Math.abs(v))}）`;
    md += `\n## 上月全月数据 · ${mrMd.label}（${mrMd.period?.start} ~ ${mrMd.period?.end} · 环比${cmp}）\n\n`;
    if (mrMd.conclusion?.text) md += `> ${mrMd.conclusion.text}\n\n`;
    if (mrKpiShow) {
      const mk = mrMd.kpi;
      // 值已是「万」；缺失写「—」（null >= 0 为真，旧写法会写出「+null万」）
      const incWan = (v) => (isMissing(v) ? DASH : `${v >= 0 ? '+' : ''}${v}万`);
      md += `### 部门 GMV 本月新增\n\n| 部门 | 本月新增 GMV | 环比${cmp} |\n|------|---:|---:|\n`;
      md += `| **合计** | **${incWan(mk.total_gmv_inc)}** | ${mk.total_gmv_inc_mom != null ? (mk.total_gmv_inc_mom >= 0 ? '+' : '') + mk.total_gmv_inc_mom + '万' : '-'} |\n`;
      (mk.departments || []).forEach(d => { md += `| ${d.dept_name} | ${incWan(d.gmv_inc)} | ${d.gmv_inc_mom != null ? (d.gmv_inc_mom >= 0 ? '+' : '') + d.gmv_inc_mom + '万' : '-'} |\n`; });
      md += `\n`;
      if ((mk.groups || []).length) {
        md += `### 分组明细\n\n| 分组 | 本月新增 | 环比${cmp} |\n|------|---:|---:|\n`;
        mk.groups.forEach(g => { md += `| ${g.label} | ${incWan(g.inc)} | ${g.inc_mom != null ? (g.inc_mom >= 0 ? '+' : '') + g.inc_mom + '万' : '-'} |\n`; });
        md += `\n`;
      }
      if (mk.approximate) md += `> * 部门/分组 GMV 为周报快照差分近似值\n\n`;
    }
    if (mrMd.aso?.enabled && mrMd.aso?.has_data) {
      const a = mrMd.aso;
      md += `### ASO 优化 · 全月\n\n| 优化词 | T1 到榜 | T3 到榜 | 消耗 |\n|---:|---:|---:|---:|\n`;
      md += `| ${fmtCount(a.current?.optimized_keywords)}${dd(a.delta?.optimized_keywords)} | ${fmtCount(a.current?.t1_keywords)}${dd(a.delta?.t1_keywords)} | ${fmtCount(a.current?.t3_keywords)}${dd(a.delta?.t3_keywords)} | ${fmtYuan(a.current?.total_cost)}${dd(a.delta?.total_cost, true)} |\n\n`;
    }
    if (mrMd.cps?.enabled && mrMd.cps?.has_data) {
      const c = mrMd.cps;
      md += `### CPS 投流 · 全月\n\n| 实收 | 签约 | 新签 | 续费 |\n|---:|---:|---:|---:|\n`;
      md += `| ${fmtYuan(c.current?.actual_amount)}${dd(c.delta?.actual_amount, true)} | ${fmtCount(c.current?.actual_count)}${dd(c.delta?.actual_count)} | ${fmtCount(c.current?.new_sign)}${dd(c.delta?.new_sign)} | ${fmtCount(c.current?.renewal)}${dd(c.delta?.renewal)} |\n\n`;
    }
  }

  const qrMd = content.quarterly_recap;
  if (qrMd && (qrMd.kpi?.has_data || (qrMd.aso?.enabled && qrMd.aso?.has_data) || (qrMd.cps?.enabled && qrMd.cps?.has_data))) {
    const qcmp = qrMd.compare_quarter?.label || '上季';
    const qdd = (v, money) => (v == null || v === 0) ? '' : `（较${qcmp} ${v >= 0 ? '+' : '-'}${money ? fmtYuan(Math.abs(v)) : fmtCount(Math.abs(v))}）`;
    md += `\n## 本季度回顾 · ${qrMd.label}（${qrMd.period?.start} ~ ${qrMd.period?.end} · 环比${qcmp}）\n\n`;
    if (qrMd.conclusion?.text) md += `> ${qrMd.conclusion.text}\n\n`;
    if (qrMd.kpi?.has_data) {
      const qk = qrMd.kpi;
      const tg = qk.total_gmv || {};
      md += `### 部门 GMV 完成情况\n\n| 部门 | GMV 完成率 | 实际 | 环比${qcmp} |\n|------|---:|---:|---:|\n`;
      md += `| **合计** | **${tg.rate}%** | ${tg.actual}万 | ${tg.wow_actual_delta != null ? (tg.wow_actual_delta >= 0 ? '+' : '') + tg.wow_actual_delta + '万' : '-'} |\n`;
      (qk.departments || []).forEach(d => { if (d.gmv) md += `| ${d.dept_name} | ${d.gmv.rate}% | ${d.gmv.actual}万 | ${d.gmv.wow_actual_delta != null ? (d.gmv.wow_actual_delta >= 0 ? '+' : '') + d.gmv.wow_actual_delta + '万' : '-'} |\n`; });
      md += `\n`;
      if ((qk.groups || []).length) {
        md += `### 分组完成情况\n\n| 分组 | 完成率 | 实际 |\n|------|---:|---:|\n`;
        qk.groups.forEach(g => { md += `| ${g.label} | ${g.rate}% | ${g.actual}万 |\n`; });
        md += `\n`;
      }
    }
    if (qrMd.aso?.enabled && qrMd.aso?.has_data) {
      const a = qrMd.aso;
      md += `### ASO 优化 · 全季\n\n| 优化词 | T3 到榜 | 总量 | 消耗 |\n|---:|---:|---:|---:|\n`;
      md += `| ${fmtCount(a.current?.optimized_keywords)}${qdd(a.delta?.optimized_keywords)} | ${fmtCount(a.current?.t3_keywords)}${qdd(a.delta?.t3_keywords)} | ${fmtCount(a.current?.total_volume)}${qdd(a.delta?.total_volume)} | ${fmtYuan(a.current?.total_cost)}${qdd(a.delta?.total_cost, true)} |\n\n`;
    }
    if (qrMd.cps?.enabled && qrMd.cps?.has_data) {
      const c = qrMd.cps;
      md += `### CPS 投流 · 全季\n\n| 实收 | 签约 | 新签 | 续费 |\n|---:|---:|---:|---:|\n`;
      md += `| ${fmtYuan(c.current?.actual_amount)}${qdd(c.delta?.actual_amount, true)} | ${fmtCount(c.current?.actual_count)}${qdd(c.delta?.actual_count)} | ${fmtCount(c.current?.new_sign)}${qdd(c.delta?.new_sign)} | ${fmtCount(c.current?.renewal)}${qdd(c.delta?.renewal)} |\n\n`;
    }
  }

  md += `\n## 二、重点工作进展\n\n`;
  const visiblePp = (project_progress || []).filter(p => !p._hidden);
  if (visiblePp.length) {
    md += `| 部门 | 项目名称 | 本周进展 | 周期目标 / 交付进度 | 状态 |\n|------|----------|----------|------|------|\n`;
    visiblePp.forEach(p => { md += `| ${mdCell(p.dept_name)} | ${mdCell(p.name)} | ${mdCell(p.weekly_progress || '-')} | ${mdCell(weeklyProjectProgress(p))} | ${mdCell(weeklyProjectStatus(p))} |\n`; });
  } else { md += `本周无更新项目\n`; }
  md += `\n## 三、风险与预警\n\n`;
  const riskProjects = Array.isArray(risk_and_warnings?.risk_projects) ? risk_and_warnings.risk_projects : [];
  if (riskProjects.length) {
    md += `### 风险项目\n\n| 部门 | 项目名称 | 风险描述 |\n|------|----------|----------|\n`;
    riskProjects.forEach(p => { md += `| ${mdCell(p.dept_name)} | ${mdCell(p.name)} | ${mdCell(p.risk_desc || '-')} |\n`; });
    md += `\n`;
  }
  if (!riskProjects.length && !(risk_and_warnings?.severe_warnings?.length)) {
    md += `本周无风险项目或严重预警指标\n\n`;
  }
  md += `## 四、下周重点工作\n\n`;
  const visibleKeyWork = keyWorkItems.filter(p => !p._hidden);
  if (visibleKeyWork.length) {
    md += `| 部门 | 项目名称 | 下周重点工作 | 周期目标 / 交付进度 | 状态 |\n|------|----------|-------------|------|------|\n`;
    visibleKeyWork.forEach(p => { md += `| ${mdCell(p.dept_name)} | ${mdCell(p.name)} | ${mdCell(p.next_week_focus || p.due_date || '-')} | ${mdCell(weeklyProjectProgress(p))} | ${mdCell(weeklyProjectStatus(p))} |\n`; });
    md += `\n`;
  }
  md += `## 五、新增成果\n\n`;
  if (new_achievements?.length) {
    md += `| 部门 | 项目/工作 | 成果类型 | 量化结果 | 优先级 |\n|------|----------|----------|----------|--------|\n`;
    new_achievements.forEach(a => { md += `| ${mdCell(a.dept_name)} | ${mdCell(a.project_name)} | ${mdCell(a.achievement_type)} | ${mdCell(a.quantified_result || '-')} | ${mdCell(a.priority)} |\n`; });
  } else { md += `本周无新增成果\n`; }
  md += `\n---\n\n自动生成于 ${content.generated_at}\n`;
  return md;
};

const generateDocHtml = (content) => {
  const { kpi_summary, project_progress, risk_and_warnings, next_week_key_work, next_week_focus, new_achievements } = content;
  const keyWorkItems = Array.isArray(next_week_key_work) ? next_week_key_work : (Array.isArray(next_week_focus?.upcoming_projects) ? next_week_focus.upcoming_projects : []);
  const conclusion = getConclusion(content);
  const business = getBusinessSummary(content);
  const textToHtml = (t) => docEsc(t == null || t === '' ? '-' : t).replace(/\n/g, '<br/>');
  const riskProjects = Array.isArray(risk_and_warnings?.risk_projects) ? risk_and_warnings.risk_projects : [];
  const severeWarnings = Array.isArray(risk_and_warnings?.severe_warnings) ? risk_and_warnings.severe_warnings : [];

  let html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><title>增长组周报</title>
<style>
body { font-family: "Microsoft YaHei", "PingFang SC", sans-serif; padding: 40px; color: var(--ink); }
h1 { color: var(--up); border-bottom: 3px solid var(--up); padding-bottom: 10px; }
h2 { color: var(--ink); border-left: 4px solid var(--up); padding-left: 10px; margin-top: 30px; }
h3 { color: var(--dim); }
table { border-collapse: collapse; width: 100%; margin: 12px 0; table-layout: fixed; }
th, td { border: 1px solid var(--line); padding: 8px 12px; font-size: 13px; word-break: break-word; overflow-wrap: break-word; }
th { background: var(--sunk); font-weight: 600; }
td.text-cell { white-space: pre-wrap; }
.risk { color: var(--down); font-weight: 600; }
.conclusion-box { background: var(--upWash); border: 1px solid var(--upWash); padding: 14px 18px; margin: 16px 0; color: var(--upSoftText); line-height: 1.7; }
.business-row { display: flex; gap: 12px; margin: 14px 0; }
.business-card { flex: 1; border: 1px solid var(--line); border-left: 4px solid var(--up); padding: 14px 16px; background: #fff; }
.business-card h3 { margin: 0 0 10px 0; color: var(--ink); }
.metric-line { font-size: 13px; line-height: 1.9; color: var(--ink); }
.metric-line strong { color: var(--ink); }
.footer { margin-top: 30px; color: var(--dim); font-size: 13px; border-top: 1px solid var(--line); padding-top: 10px; }
</style></head><body>`;
  html += `<h1>增长组业务周报</h1><p><strong>周期</strong>：${docEsc(content.week_start)} 至 ${docEsc(content.week_end)}</p>`;
  if (conclusion) {
    html += `<div class="conclusion-box"><strong>本周结论</strong><br/>${textToHtml(conclusion)}</div>`;
  }
  html += `<h2>一、本周数据摘要</h2>`;
  if (kpi_summary?.length) {
    const grouped = content.kpi_summary_grouped;
    const tp = grouped?.time_progress;
    if (tp != null) html += `<p style="color:var(--dim);font-size:13px">季度时间进度：${tp}%</p>`;
    if (grouped) {
      if (grouped.row1?.length) {
        html += `<h3>部门级指标</h3><table><tr><th>指标</th><th>完成率</th><th>目标</th><th>实际</th><th>单位</th></tr>`;
        grouped.row1.forEach(k => {
          const color = paceColor(k.rate, tp, true, k.progress_status);
          html += `<tr><td>${docEsc(k.label)}</td><td style="color:${color};font-weight:600">${k.rate}%</td><td>${k.target}</td><td>${k.actual}</td><td>${docEsc(k.unit)}</td></tr>`;
        });
        html += `</table>`;
      }
      if (grouped.row2?.length) {
        html += `<h3>各组 GMV</h3><table><tr><th>部门</th><th>完成率</th><th>目标</th><th>实际</th><th>单位</th></tr>`;
        grouped.row2.forEach(k => {
          const color = paceColor(k.completion_rate, tp, true, k.progress_status);
          html += `<tr><td>${docEsc(k.label)}</td><td style="color:${color};font-weight:600">${k.completion_rate}%</td><td>${k.target}</td><td>${k.actual}</td><td>${docEsc(k.unit)}</td></tr>`;
        });
        html += `</table>`;
      }
      if (grouped.row3?.length) {
        html += `<h3>其他业务指标</h3><table><tr><th>部门·指标</th><th>完成率</th><th>目标</th><th>实际</th><th>单位</th></tr>`;
        grouped.row3.forEach(k => {
          const color = paceColor(k.completion_rate, tp, true, k.progress_status);
          html += `<tr><td>${docEsc(k.label)}</td><td style="color:${color};font-weight:600">${k.completion_rate}%</td><td>${k.target}</td><td>${k.actual}</td><td>${docEsc(k.unit)}</td></tr>`;
        });
        html += `</table>`;
      }
    } else {
      html += `<table><tr><th>部门</th><th>指标</th><th>完成率</th><th>目标</th><th>实际</th><th>单位</th></tr>`;
      kpi_summary.forEach(k => {
        const color = paceColor(k.completion_rate, tp, true, k.progress_status);
        html += `<tr><td>${docEsc(k.dept_name)}</td><td>${docEsc(k.indicator)}</td><td style="color:${color};font-weight:600">${k.completion_rate}%</td><td>${k.target}</td><td>${k.actual}</td><td>${docEsc(k.unit)}</td></tr>`;
      });
      html += `</table>`;
    }
  } else { html += `<p>暂无数据</p>`; }

  html += `<h2>重点业务速览</h2><div class="business-row">`;
  if (business?.aso?.enabled) {
    const aso = business.aso;
    html += `<div class="business-card"><h3>ASO 优化</h3>`;
    html += aso.has_data
      ? `<div class="metric-line"><strong>优化词</strong> ${fmtCount(aso.current?.optimized_keywords)} · <strong>T1</strong> ${fmtCount(aso.current?.t1_keywords)} · <strong>T3</strong> ${fmtCount(aso.current?.t3_keywords)}</div><div class="metric-line"><strong>T3率</strong> ${fmtPercent(aso.current?.t3_rate)} · <strong>消耗</strong> ${fmtYuan(aso.current?.total_cost)}</div>`
      : `<div class="metric-line">本周暂无 ASO 日报数据</div>`;
    html += `</div>`;
  }
  if (business?.cps?.enabled) {
    const cps = business.cps;
    html += `<div class="business-card" style="border-left-color:var(--down)"><h3>CPS 投流</h3>`;
    html += cps.has_data
      ? `<div class="metric-line"><strong>实收</strong> ${fmtYuan(cps.current?.actual_amount)} · <strong>签约</strong> ${fmtCount(cps.current?.actual_count)}单 · <strong>较前一日</strong> ${fmtCpsDayOverDay(cps)}</div><div class="metric-line"><strong>退款</strong> ${fmtCount(cps.current?.refund_count)}笔 · <strong>预警</strong> ${fmtCount(cps.current?.alert_count)}项</div>`
      : `<div class="metric-line">本周暂无 CPS 投流数据</div>`;
    html += `</div>`;
  }
  html += `</div>`;

  // 上月全月回顾（跨月周）：对齐 generateMarkdown 的取数逻辑
  const mrMd = content.monthly_recap;
  const mrKpiShow = mrMd?.kpi?.has_data;
  if (mrMd && (mrKpiShow || (mrMd.aso?.enabled && mrMd.aso?.has_data) || (mrMd.cps?.enabled && mrMd.cps?.has_data))) {
    const cmp = mrMd.compare_period?.start ? `${parseInt(mrMd.compare_period.start.slice(5, 7), 10)}月` : '上月';
    const dd = (v, money) => (v == null || v === 0) ? '' : `（较${cmp} ${v >= 0 ? '+' : '-'}${money ? fmtYuan(Math.abs(v)) : fmtCount(Math.abs(v))}）`;
    html += `<h2>上月全月数据 · ${docEsc(mrMd.label)}（${docEsc(mrMd.period?.start)} ~ ${docEsc(mrMd.period?.end)} · 环比${cmp}）</h2>`;
    if (mrMd.conclusion?.text) html += `<div class="conclusion-box">${textToHtml(mrMd.conclusion.text)}</div>`;
    if (mrKpiShow) {
      const mk = mrMd.kpi;
      html += `<h3>部门 GMV 本月新增</h3><table><tr><th>部门</th><th>本月新增 GMV</th><th>环比${cmp}</th></tr>`;
      html += `<tr><td><strong>合计</strong></td><td><strong>${signedWan(mk.total_gmv_inc)}</strong></td><td>${mk.total_gmv_inc_mom != null ? (mk.total_gmv_inc_mom >= 0 ? '+' : '') + mk.total_gmv_inc_mom + '万' : '-'}</td></tr>`;
      (mk.departments || []).forEach(d => { html += `<tr><td>${docEsc(d.dept_name)}</td><td>${signedWan(d.gmv_inc)}</td><td>${d.gmv_inc_mom != null ? (d.gmv_inc_mom >= 0 ? '+' : '') + d.gmv_inc_mom + '万' : '-'}</td></tr>`; });
      html += `</table>`;
      if ((mk.groups || []).length) {
        html += `<h3>分组明细</h3><table><tr><th>分组</th><th>本月新增</th><th>环比${cmp}</th></tr>`;
        mk.groups.forEach(g => { html += `<tr><td>${docEsc(g.label)}</td><td>${signedWan(g.inc)}</td><td>${g.inc_mom != null ? (g.inc_mom >= 0 ? '+' : '') + g.inc_mom + '万' : '-'}</td></tr>`; });
        html += `</table>`;
      }
      if (mk.approximate) html += `<p style="color:var(--dim);font-size:13px">* 部门/分组 GMV 为周报快照差分近似值</p>`;
    }
    if (mrMd.aso?.enabled && mrMd.aso?.has_data) {
      const a = mrMd.aso;
      html += `<h3>ASO 优化 · 全月</h3><table><tr><th>优化词</th><th>T1 到榜</th><th>T3 到榜</th><th>消耗</th></tr>`;
      html += `<tr><td>${fmtCount(a.current?.optimized_keywords)}${dd(a.delta?.optimized_keywords)}</td><td>${fmtCount(a.current?.t1_keywords)}${dd(a.delta?.t1_keywords)}</td><td>${fmtCount(a.current?.t3_keywords)}${dd(a.delta?.t3_keywords)}</td><td>${fmtYuan(a.current?.total_cost)}${dd(a.delta?.total_cost, true)}</td></tr></table>`;
    }
    if (mrMd.cps?.enabled && mrMd.cps?.has_data) {
      const c = mrMd.cps;
      html += `<h3>CPS 投流 · 全月</h3><table><tr><th>实收</th><th>签约</th><th>新签</th><th>续费</th></tr>`;
      html += `<tr><td>${fmtYuan(c.current?.actual_amount)}${dd(c.delta?.actual_amount, true)}</td><td>${fmtCount(c.current?.actual_count)}${dd(c.delta?.actual_count)}</td><td>${fmtCount(c.current?.new_sign)}${dd(c.delta?.new_sign)}</td><td>${fmtCount(c.current?.renewal)}${dd(c.delta?.renewal)}</td></tr></table>`;
    }
  }

  // 本季度回顾（跨季周）：对齐 generateMarkdown 的取数逻辑
  const qrMd = content.quarterly_recap;
  if (qrMd && (qrMd.kpi?.has_data || (qrMd.aso?.enabled && qrMd.aso?.has_data) || (qrMd.cps?.enabled && qrMd.cps?.has_data))) {
    const qcmp = qrMd.compare_quarter?.label || '上季';
    const qdd = (v, money) => (v == null || v === 0) ? '' : `（较${docEsc(qcmp)} ${v >= 0 ? '+' : '-'}${money ? fmtYuan(Math.abs(v)) : fmtCount(Math.abs(v))}）`;
    html += `<h2>本季度回顾 · ${docEsc(qrMd.label)}（${docEsc(qrMd.period?.start)} ~ ${docEsc(qrMd.period?.end)} · 环比${docEsc(qcmp)}）</h2>`;
    if (qrMd.conclusion?.text) html += `<div class="conclusion-box">${textToHtml(qrMd.conclusion.text)}</div>`;
    if (qrMd.kpi?.has_data) {
      const qk = qrMd.kpi;
      const tg = qk.total_gmv || {};
      html += `<h3>部门 GMV 完成情况</h3><table><tr><th>部门</th><th>GMV 完成率</th><th>实际</th><th>环比${docEsc(qcmp)}</th></tr>`;
      html += `<tr><td><strong>合计</strong></td><td><strong>${tg.rate}%</strong></td><td>${tg.actual}万</td><td>${tg.wow_actual_delta != null ? (tg.wow_actual_delta >= 0 ? '+' : '') + tg.wow_actual_delta + '万' : '-'}</td></tr>`;
      (qk.departments || []).forEach(d => { if (d.gmv) html += `<tr><td>${docEsc(d.dept_name)}</td><td>${d.gmv.rate}%</td><td>${d.gmv.actual}万</td><td>${d.gmv.wow_actual_delta != null ? (d.gmv.wow_actual_delta >= 0 ? '+' : '') + d.gmv.wow_actual_delta + '万' : '-'}</td></tr>`; });
      html += `</table>`;
      if ((qk.groups || []).length) {
        html += `<h3>分组完成情况</h3><table><tr><th>分组</th><th>完成率</th><th>实际</th></tr>`;
        qk.groups.forEach(g => { html += `<tr><td>${docEsc(g.label)}</td><td>${g.rate}%</td><td>${g.actual}万</td></tr>`; });
        html += `</table>`;
      }
    }
    if (qrMd.aso?.enabled && qrMd.aso?.has_data) {
      const a = qrMd.aso;
      html += `<h3>ASO 优化 · 全季</h3><table><tr><th>优化词</th><th>T3 到榜</th><th>总量</th><th>消耗</th></tr>`;
      html += `<tr><td>${fmtCount(a.current?.optimized_keywords)}${qdd(a.delta?.optimized_keywords)}</td><td>${fmtCount(a.current?.t3_keywords)}${qdd(a.delta?.t3_keywords)}</td><td>${fmtCount(a.current?.total_volume)}${qdd(a.delta?.total_volume)}</td><td>${fmtYuan(a.current?.total_cost)}${qdd(a.delta?.total_cost, true)}</td></tr></table>`;
    }
    if (qrMd.cps?.enabled && qrMd.cps?.has_data) {
      const c = qrMd.cps;
      html += `<h3>CPS 投流 · 全季</h3><table><tr><th>实收</th><th>签约</th><th>新签</th><th>续费</th></tr>`;
      html += `<tr><td>${fmtYuan(c.current?.actual_amount)}${qdd(c.delta?.actual_amount, true)}</td><td>${fmtCount(c.current?.actual_count)}${qdd(c.delta?.actual_count)}</td><td>${fmtCount(c.current?.new_sign)}${qdd(c.delta?.new_sign)}</td><td>${fmtCount(c.current?.renewal)}${qdd(c.delta?.renewal)}</td></tr></table>`;
    }
  }

  html += `<h2>二、重点工作进展</h2>`;
  {
    const visiblePp = (project_progress || []).filter(p => !p._hidden);
    if (visiblePp.length) {
      html += `<table><colgroup><col style="width:80px"/><col style="width:180px"/><col/><col style="width:180px"/><col style="width:70px"/></colgroup>`;
      html += `<thead><tr><th>部门</th><th>项目名称</th><th>本周进展</th><th>周期目标 / 交付进度</th><th>状态</th></tr></thead><tbody>`;
      html += buildMergedHtmlRows(visiblePp, p => textToHtml(p.weekly_progress));
      html += `</tbody></table>`;
    } else { html += `<p>本周无更新项目</p>`; }
  }

  html += `<h2>三、风险与预警</h2>`;
  if (riskProjects.length) {
    html += `<h3>风险项目（${riskProjects.length} 项）</h3>`;
    html += `<table><thead><tr><th style="width:80px">部门</th><th style="width:180px">项目名称</th><th>风险描述</th></tr></thead><tbody>`;
    riskProjects.forEach(p => { html += `<tr style="background:var(--downWash)"><td>${docEsc(p.dept_name)}</td><td>${docEsc(p.name)}</td><td class="text-cell">${textToHtml(p.risk_desc)}</td></tr>`; });
    html += `</tbody></table>`;
  }
  if (severeWarnings.length) {
    html += `<h3>严重预警指标（${severeWarnings.length} 项）</h3>`;
    html += `<table><thead><tr><th>部门</th><th>业务类型</th><th>指标</th><th>完成率</th><th>差额</th></tr></thead><tbody>`;
    severeWarnings.forEach(w => { html += `<tr><td>${docEsc(w.dept_name)}</td><td>${docEsc(w.business_type)}</td><td>${docEsc(w.indicator)}</td><td style="color:var(--down);font-weight:600">${w.completion_rate}%</td><td>${docEsc(w.gap)}</td></tr>`; });
    html += `</tbody></table>`;
  }
  if (!riskProjects.length && !severeWarnings.length) {
    html += `<p style="color:var(--up)">本周无风险项目或严重预警指标</p>`;
  }

  html += `<h2>四、下周重点工作</h2>`;
  {
    const visibleKeyWork = keyWorkItems.filter(p => !p._hidden);
    if (visibleKeyWork.length) {
      html += `<table><colgroup><col style="width:80px"/><col style="width:180px"/><col/><col style="width:180px"/><col style="width:70px"/></colgroup>`;
      html += `<thead><tr><th>部门</th><th>项目名称</th><th>下周重点工作</th><th>周期目标 / 交付进度</th><th>状态</th></tr></thead><tbody>`;
      html += buildMergedHtmlRows(visibleKeyWork, p => textToHtml(p.next_week_focus || p.due_date));
      html += `</tbody></table>`;
    } else { html += `<p>暂无项目填写下周重点工作</p>`; }
  }

  html += `<h2>五、新增成果</h2>`;
  if (new_achievements?.length) {
    html += `<table><tr><th>部门</th><th>项目/工作</th><th>成果类型</th><th>量化结果</th><th>优先级</th></tr>`;
    new_achievements.forEach(a => { html += `<tr><td>${docEsc(a.dept_name)}</td><td>${docEsc(a.project_name)}</td><td>${docEsc(a.achievement_type)}</td><td class="text-cell">${textToHtml(a.quantified_result)}</td><td>${docEsc(a.priority)}</td></tr>`; });
    html += `</table>`;
  } else { html += `<p>本周无新增成果</p>`; }

  html += `<div class="footer">自动生成于 ${content.generated_at}</div></body></html>`;
  return html;
};

export {
  paceColor, fmtPercent, fmtCpsDayOverDay, addRowSpan,
  getConclusion, getBusinessSummary, docEsc, buildMergedHtmlRows,
  generateMarkdown, generateDocHtml,
};
