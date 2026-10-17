import React from 'react';
import LedgerIcon from './LedgerIcon';

/**
 * 侧栏信息架构
 * ------------------------------------------------------------------
 * 设计稿 4.12：四组导航。分组按「看什么 → 管什么 → 专项 → 系统」组织，
 * 而不是按后端模块划分——决策者进来先看经营视角，执行者进来直奔业务台账。
 *
 * badge 字段声明本项要显示的数字角标取自哪个 dashboard 字段；
 * 数值为 0 或取不到时不渲染角标（不显示 0）。
 */
export const NAV_GROUPS = [
  {
    title: '经营视角',
    items: [
      { key: '/', icon: <LedgerIcon name="dashboard" />, label: '经营主控台', desc: '部门 GMV / 利润 / 风险一屏总览' },
      { key: '/week', icon: <LedgerIcon name="week" />, label: '本周管理', desc: '本周必须解决的事、变更、下周到期' },
      { key: '/today', icon: <LedgerIcon name="today" />, label: '今日更新', badge: 'stale', desc: '每个项目今天更没更，直接补进展' },
      { key: '/forecast', icon: <LedgerIcon name="forecast" />, label: '经营预测', badge: 'alerts', desc: '照当前势头全年能到多少、差多少' },
      // 2026-10 主动能力：洞察 → 行动 → 完成 → 指标变化（管理员 + 部门经理）
      { key: '/insights', icon: <LedgerIcon name="target" />, label: '闭环', desc: '洞察转成行动没有、做了有没有用' },
    ],
  },
  {
    title: '业务台账',
    items: [
      { key: '/projects', icon: <LedgerIcon name="project" />, label: '重点工作', badge: 'risk', desc: '项目台账，唯一维护入口' },
      { key: '/kpis', icon: <LedgerIcon name="kpi" />, label: '指标与目标', desc: '各部门季度目标与完成值' },
      { key: '/monthly-tasks', icon: <LedgerIcon name="monthly" />, label: '月度重点', desc: '季度目标拆到本月要做的事' },
      { key: '/achievements', icon: <LedgerIcon name="achievement" />, label: '季度成果', desc: '可复用的方法/工具/流程沉淀' },
      { key: '/weekly-reports', icon: <LedgerIcon name="report" />, label: '周报复盘', desc: '自动生成的周报，可编辑后导出' },
      // 2026-08-18 撤掉三个独立入口：
      //   · 行动项 / 风险台账 —— 它们从来就是「某一项重点工作」的附属，脱离项目单独看
      //     既没有上下文也没人维护（生产库里两张表长期 0 条）。已收进项目详情的
      //     「风险与行动」页签；跨项目的汇总看主控台风险区。
      //   · 月度复盘 —— 它只是把「月度重点」和「季度成果」两个已有页面套了层 Tabs，
      //     而这两个页面本身就在导航里，属于纯重复入口。
      // 三条路由都保留并重定向，旧书签与历史链接不会 404。
    ],
  },
  {
    title: '专项业务',
    items: [
      { key: '/cps', icon: <LedgerIcon name="payChannel" />, label: '连包投流', desc: 'CPS 渠道日报、趋势、预警' },
      { key: '/aso', icon: <LedgerIcon name="aso" />, label: 'ASO 优化', desc: '关键词排名、量级、覆盖分析' },
    ],
  },
  {
    title: '系统',
    items: [
      { key: '/data-entry', icon: <LedgerIcon name="kpi" />, label: '数据录入', desc: '五大模块快捷录入入口' },
      { key: '/agent-admin', icon: <LedgerIcon name="agent" />, label: 'Agent 输入', desc: '外部助手写入的草稿，确认或撤销' },
      { key: '/departments', icon: <LedgerIcon name="department" />, label: '部门管理', desc: '组织与数据隔离维度' },
      { key: '/users', icon: <LedgerIcon name="user" />, label: '用户管理', desc: '账号、角色、权限矩阵' },
      { key: '/audit-logs', icon: <LedgerIcon name="audit" />, label: '审计日志', desc: '谁在什么时候改了什么' },
      { key: '/archives', icon: <LedgerIcon name="archive" />, label: '归档管理', desc: '季度封存，封存后只读' },
    ],
  },
];

/** 路由归一：详情页/子路由高亮到所属主项 */
export function activeKeyOf(pathname) {
  if (pathname === '/') return '/';
  const all = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.key)).filter((k) => k !== '/');
  const hit = all.find((k) => pathname === k || pathname.startsWith(`${k}/`));
  if (hit) return hit;
  if (pathname.startsWith('/performances')) return '/kpis';
  return pathname;
}

export default NAV_GROUPS;
