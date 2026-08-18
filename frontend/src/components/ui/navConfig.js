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
      { key: '/', icon: <DashboardOutlined />, label: '经营主控台', desc: '部门 GMV / 利润 / 风险一屏总览' },
      { key: '/week', icon: <CalendarOutlined />, label: '本周管理', desc: '本周必须解决的事、变更、下周到期' },
      { key: '/today', icon: <ClockCircleOutlined />, label: '今日更新', badge: 'stale', desc: '每个项目今天更没更，直接补进展' },
      { key: '/forecast', icon: <RiseOutlined />, label: '经营预测', badge: 'alerts', desc: '照当前势头全年能到多少、差多少' },
    ],
  },
  {
    title: '业务台账',
    items: [
      { key: '/projects', icon: <ProjectOutlined />, label: '重点工作', badge: 'risk', desc: '项目台账，唯一维护入口' },
      { key: '/kpis', icon: <BarChartOutlined />, label: '指标与目标', desc: '各部门季度目标与完成值' },
      { key: '/monthly-tasks', icon: <FormOutlined />, label: '月度重点', desc: '季度目标拆到本月要做的事' },
      { key: '/achievements', icon: <StarOutlined />, label: '季度成果', desc: '可复用的方法/工具/流程沉淀' },
      { key: '/action-items', icon: <CheckCircleOutlined />, label: '行动项', desc: '待办：谁、什么时候、做完什么' },
      { key: '/risks', icon: <AlertOutlined />, label: '风险台账', desc: '问题登记：项目风险的来源、等级、处置' },
      { key: '/weekly-reports', icon: <FileTextOutlined />, label: '周报复盘', desc: '自动生成的周报，可编辑后导出' },
      { key: '/settlement', icon: <ContainerOutlined />, label: '月度复盘', desc: '月末结算：指标 vs 月度重点对照，沉淀成果' },
    ],
  },
  {
    title: '专项业务',
    items: [
      { key: '/cps', icon: <DollarOutlined />, label: '连包投流', desc: 'CPS 渠道日报、趋势、预警' },
      { key: '/aso', icon: <AppleOutlined />, label: 'ASO 优化', desc: '关键词排名、量级、投放计划' },
    ],
  },
  {
    title: '系统',
    items: [
      { key: '/data-entry', icon: <ImportOutlined />, label: '数据录入', desc: '五大模块快捷录入入口' },
      { key: '/agent-admin', icon: <ApiOutlined />, label: 'Agent 输入', desc: '外部助手写入的草稿，确认或撤销' },
      { key: '/departments', icon: <BankOutlined />, label: '部门管理', desc: '组织与数据隔离维度' },
      { key: '/users', icon: <TeamOutlined />, label: '用户管理', desc: '账号、角色、权限矩阵' },
      { key: '/audit-logs', icon: <HistoryOutlined />, label: '审计日志', desc: '谁在什么时候改了什么' },
      { key: '/archives', icon: <InboxOutlined />, label: '归档管理', desc: '季度封存，封存后只读' },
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
