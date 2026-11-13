import React from 'react';
import { Tabs, Button } from 'antd';
import { useSearchParams, useLocation } from 'react-router-dom';
import LedgerIcon from '../components/ui/LedgerIcon';
import { useAuth } from '../hooks/useAuth';
import { can, isCpsChannelUser, isCpsChannelViewer } from '../permissions/ability';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import CpsDashboardTab from '../components/cps/CpsDashboardTab';
import CpsForecastTab from '../components/cps/CpsForecastTab';
import CpsMetricsTab from '../components/cps/CpsMetricsTab';
import CpsAlertsTab from '../components/cps/CpsAlertsTab';
import CpsAdminTab from '../components/cps/CpsAdminTab';
import CpsResearchTab from '../components/cps/CpsResearchTab';
import CpsChannelEntryTab from '../components/cps/CpsChannelEntryTab';
import CpsWarRoomTab from '../components/cps/CpsWarRoomTab';

function CpsPage() {
  const { user } = useAuth();
  // 页签跟着地址栏走：告警/周报里的深链接是 /cps?tab=forecast，此前 Tabs 只有 defaultActiveKey，
  // 点进来永远落在看板（2026-09-03 复审）。只在地址栏确实是本页时才读 query——
  // 切页那一帧旧页还在屏幕上、useSearchParams 却已读到新 URL（见 AchievementPage 的同款注释）。
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const urlTab = location.pathname === '/cps' ? searchParams.get('tab') : null;
  const role = user?.role || 'dept_staff';
  const cpsRole = user?.cps_role;
  const channelId = user?.cps_channel_id;
  const isChannelUser = isCpsChannelUser(user);
  const isViewer = isCpsChannelViewer(user);

  // 渠道只读观察者：只能查自己渠道下被授权产品的签约数据，无录入、无预测、无导出
  if (isViewer) {
    return (
      <div className="ui-page-cps">
        <PageHeader help="cps" title="连包投流" subtitle="签约数据查询（只读）" />
        <PanelCard className="surface-card ui-card" bodyStyle={{ padding: 0 }}>
          <CpsMetricsTab channelId={channelId} readOnly countOnly />
        </PanelCard>
      </div>
    );
  }

  // 渠道账号：极简视图——只看自己的明细 + 录入
  if (isChannelUser) {
    const channelTabs = [
      { key: 'entry', label: <span><LedgerIcon name="edit" /> 日报录入</span>, children: <CpsChannelEntryTab /> },
      { key: 'metrics', label: <span><LedgerIcon name="project" /> 我的数据</span>, children: <CpsMetricsTab channelId={channelId} /> },
    ];
    return (
      <div className="ui-page-cps">
        <PageHeader help="cps" title="连包投流" subtitle="渠道日报数据录入" />
        <PanelCard className="surface-card ui-card" bodyStyle={{ padding: 0 }}><Tabs defaultActiveKey="entry" items={channelTabs}  className="ui-tabs"/></PanelCard>
      </div>
    );
  }

  // 今日作战室（CPS 活系统一期）：只给内部经营角色（cps_admin / cps_ops / 管理员，即有 cps.write 的）。
  // 渠道账号在上面已经提前 return 走极简视图；只读督导没有 cps.write，也不显示。接口层另有 403 兜底。
  const showWarRoom = can(role, 'cps.write', cpsRole);
  // 管理员/运营：完整视图
  const tabItems = [
    ...(showWarRoom ? [{ key: 'warroom', label: <span><LedgerIcon name="today" /> 作战室</span>, children: <CpsWarRoomTab /> }] : []),
    { key: 'dashboard', label: <span><LedgerIcon name="dashboard" /> 看板</span>, children: <CpsDashboardTab channelId={channelId} /> },
    { key: 'forecast', label: <span><LedgerIcon name="forecast" /> 预测</span>, children: <CpsForecastTab channelId={channelId} /> },
    { key: 'metrics', label: '明细数据', children: <CpsMetricsTab channelId={channelId} /> },
    { key: 'alerts', label: <span><LedgerIcon name="sentinel" /> 预警</span>, children: <CpsAlertsTab /> },
    // 投流研究：异动哨兵 + 八本台账。与上面四个页签零耦合，整块摘掉不影响它们。
    { key: 'research', label: <span><LedgerIcon name="channelNet" /> 投流研究</span>, children: <CpsResearchTab /> },
  ];
  // 作战室是第一个页签，也是内部角色进 /cps 的落点；没有作战室的角色仍落在看板
  const defaultTab = showWarRoom ? 'warroom' : 'dashboard';
  if (can(role, 'cps.admin', cpsRole)) {
    tabItems.push({ key: 'admin', label: <span><LedgerIcon name="settings" /> 字典管理</span>, children: <CpsAdminTab /> });
  }

  return (
    <div className="ui-page-cps">
      <PageHeader help="cps" title="连包投流" subtitle="CPS 渠道签约数据看板、明细、预警与字典管理"
        extra={can(role, 'cps.write', cpsRole) ? [
          // 页头主操作（设计契约：主操作在页头右侧）：日报导入是这一页最常做的写操作
          <Button key="import" type="primary" icon={<LedgerIcon name="upload" />} className="ui-control"
            onClick={() => setSearchParams({ tab: 'metrics', entry: 'import' }, { replace: true })}>导入日报</Button>,
        ] : undefined} />
      {/* 外层卡片不再给内边距：PanelCard 行内写死 padding 20，refined 的归零规则压不过它，页签整体又缩进 20px */}
      <PanelCard className="surface-card ui-card" bodyStyle={{ padding: 0 }}>
        <Tabs
          activeKey={tabItems.some((t) => t.key === urlTab) ? urlTab : defaultTab}
          onChange={(k) => setSearchParams(previous => {
            const next = new URLSearchParams(previous);
            if (k === defaultTab) next.delete('tab');
            else next.set('tab', k);
            return next;
          }, { replace: true })}
          items={tabItems}
         className="ui-tabs"/>
      </PanelCard>
    </div>
  );
}

export default CpsPage;
