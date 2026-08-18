import React from 'react';
import {
  DashboardOutlined, CalendarOutlined, ClockCircleOutlined, RiseOutlined,
  ProjectOutlined, BarChartOutlined, FormOutlined, StarOutlined,
  CheckCircleOutlined, AlertOutlined, FileTextOutlined, ContainerOutlined,
  DollarOutlined, AppleOutlined,
  ImportOutlined, ApiOutlined, BankOutlined, TeamOutlined, HistoryOutlined, InboxOutlined,
} from '@ant-design/icons';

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
      { key: '/', icon: <DashboardOutlined />, label: '经营主控台' },
      { key: '/week', icon: <CalendarOutlined />, label: '本周管理' },
      { key: '/today', icon: <ClockCircleOutlined />, label: '今日更新', badge: 'stale' },
      { key: '/forecast', icon: <RiseOutlined />, label: '经营预测', badge: 'alerts' },
    ],
  },
  {
    title: '业务台账',
    items: [
      { key: '/projects', icon: <ProjectOutlined />, label: '重点工作', badge: 'risk' },
      { key: '/kpis', icon: <BarChartOutlined />, label: '指标与目标' },
      { key: '/monthly-tasks', icon: <FormOutlined />, label: '月度重点' },
      { key: '/achievements', icon: <StarOutlined />, label: '季度成果' },
      { key: '/action-items', icon: <CheckCircleOutlined />, label: '行动项' },
      { key: '/risks', icon: <AlertOutlined />, label: '风险台账' },
      { key: '/weekly-reports', icon: <FileTextOutlined />, label: '周报复盘' },
      { key: '/settlement', icon: <ContainerOutlined />, label: '月度复盘' },
    ],
  },
  {
    title: '专项业务',
    items: [
      { key: '/cps', icon: <DollarOutlined />, label: '连包投流' },
      { key: '/aso', icon: <AppleOutlined />, label: 'ASO 优化' },
    ],
  },
  {
    title: '系统',
    items: [
      { key: '/data-entry', icon: <ImportOutlined />, label: '数据录入' },
      { key: '/agent-admin', icon: <ApiOutlined />, label: 'Agent 输入' },
      { key: '/departments', icon: <BankOutlined />, label: '部门管理' },
      { key: '/users', icon: <TeamOutlined />, label: '用户管理' },
      { key: '/audit-logs', icon: <HistoryOutlined />, label: '审计日志' },
      { key: '/archives', icon: <InboxOutlined />, label: '归档管理' },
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
