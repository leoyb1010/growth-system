import React from 'react';
import { Tabs } from 'antd';
import { BarChartOutlined, AlertOutlined, SettingOutlined, EditOutlined, TableOutlined, AimOutlined, ExperimentOutlined } from '@ant-design/icons';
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

function CpsPage() {
  const { user } = useAuth();
  const role = user?.role || 'dept_staff';
  const cpsRole = user?.cps_role;
  const channelId = user?.cps_channel_id;
  const isChannelUser = isCpsChannelUser(user);
  const isViewer = isCpsChannelViewer(user);

  // 渠道只读观察者：只能查自己渠道下被授权产品的签约数据，无录入、无预测、无导出
  if (isViewer) {
    return (
      <div>
        <PageHeader help="cps" title="连包投流" subtitle="签约数据查询（只读）" />
        <PanelCard>
          <CpsMetricsTab channelId={channelId} readOnly countOnly />
        </PanelCard>
      </div>
    );
  }

  // 渠道账号：极简视图——只看自己的明细 + 录入
  if (isChannelUser) {
    const channelTabs = [
      { key: 'entry', label: <span><EditOutlined /> 日报录入</span>, children: <CpsChannelEntryTab /> },
      { key: 'metrics', label: <span><TableOutlined /> 我的数据</span>, children: <CpsMetricsTab channelId={channelId} /> },
    ];
    return (
      <div>
        <PageHeader help="cps" title="连包投流" subtitle="渠道日报数据录入" />
        <PanelCard><Tabs defaultActiveKey="entry" items={channelTabs} /></PanelCard>
      </div>
    );
  }

  // 管理员/运营：完整视图
  const tabItems = [
    { key: 'dashboard', label: <span><BarChartOutlined /> 看板</span>, children: <CpsDashboardTab channelId={channelId} /> },
    { key: 'forecast', label: <span><AimOutlined /> 预测</span>, children: <CpsForecastTab channelId={channelId} /> },
    { key: 'metrics', label: '明细数据', children: <CpsMetricsTab channelId={channelId} /> },
    { key: 'alerts', label: <span><AlertOutlined /> 预警</span>, children: <CpsAlertsTab /> },
    // 投流研究：异动哨兵 + 七本台账。与上面四个页签零耦合，整块摘掉不影响它们。
    { key: 'research', label: <span><ExperimentOutlined /> 投流研究</span>, children: <CpsResearchTab /> },
  ];
  if (can(role, 'cps.admin', cpsRole)) {
    tabItems.push({ key: 'admin', label: <span><SettingOutlined /> 字典管理</span>, children: <CpsAdminTab /> });
  }

  return (
    <div>
      <PageHeader help="cps" title="连包投流" subtitle="CPS 渠道签约数据看板、明细、预警与字典管理" />
      <PanelCard><Tabs defaultActiveKey="dashboard" items={tabItems} /></PanelCard>
    </div>
  );
}

export default CpsPage;
