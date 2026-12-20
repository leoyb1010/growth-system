import React, { Suspense, lazy, useRef } from 'react';
import { Tabs, Button } from 'antd';
import { useSearchParams, useLocation } from 'react-router-dom';
import LedgerIcon from '../components/ui/LedgerIcon';
import { useAuth } from '../hooks/useAuth';
import { can, isCpsChannelUser, isCpsChannelViewer } from '../permissions/ability';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import PageSkeleton from '../components/ui/PageSkeleton';
import CpsMetricsTab from '../components/cps/CpsMetricsTab';

const CpsWarRoomTab = lazy(() => import('../components/cps/CpsWarRoomTab'));
const CpsDashboardTab = lazy(() => import('../components/cps/CpsDashboardTab'));
const CpsForecastTab = lazy(() => import('../components/cps/CpsForecastTab'));
const CpsAlertsTab = lazy(() => import('../components/cps/CpsAlertsTab'));
const CpsAdminTab = lazy(() => import('../components/cps/CpsAdminTab'));
const CpsResearchTab = lazy(() => import('../components/cps/CpsResearchTab'));
const CpsChannelEntryTab = lazy(() => import('../components/cps/CpsChannelEntryTab'));

function CpsPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const visitedTabsRef = useRef(new Set());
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

  // 渠道账号：极简视图——只看自己的明细 + 录入（有 cps.read 时支持直达本渠道只读预警页签）
  if (isChannelUser) {
    const canReadAlerts = can(role, 'cps.read', cpsRole);
    const channelTabs = [
      {
        key: 'entry',
        label: <span><LedgerIcon name="edit" /> 日报录入</span>,
        children: (
          <Suspense fallback={<PageSkeleton variant="panel" />}>
            <CpsChannelEntryTab />
          </Suspense>
        ),
      },
      { key: 'metrics', label: <span><LedgerIcon name="project" /> 我的数据</span>, children: <CpsMetricsTab channelId={channelId} /> },
      ...(canReadAlerts ? [{
        key: 'alerts',
        label: <span><LedgerIcon name="alert" /> 预警</span>,
        children: (
          <Suspense fallback={<PageSkeleton variant="panel" />}>
            <CpsAlertsTab />
          </Suspense>
        ),
      }] : []),
    ];
    const channelActiveKey = channelTabs.some((t) => t.key === urlTab) ? urlTab : 'entry';
    return (
      <div className="ui-page-cps">
        <PageHeader help="cps" title="连包投流" subtitle="渠道日报数据录入" />
        <PanelCard className="surface-card ui-card" bodyStyle={{ padding: 0 }}>
          <Tabs
            activeKey={channelActiveKey}
            onChange={(key) => {
              const next = new URLSearchParams(searchParams);
              if (key === 'entry') next.delete('tab');
              else next.set('tab', key);
              setSearchParams(next, { replace: true });
            }}
            destroyInactiveTabPane={false}
            items={channelTabs}
            className="ui-tabs"
          />
        </PanelCard>
      </div>
    );
  }

  // 今日作战室（CPS 活系统一期）：只给内部经营角色（cps_admin / cps_ops / 管理员，即有 cps.write 的）。
  const showWarRoom = can(role, 'cps.write', cpsRole);
  const showAdmin = can(role, 'cps.admin', cpsRole);
  const defaultTab = showWarRoom ? 'warroom' : 'dashboard';
  const validKeys = [
    ...(showWarRoom ? ['warroom'] : []),
    'dashboard',
    'forecast',
    'metrics',
    'alerts',
    'research',
    ...(showAdmin ? ['admin'] : []),
  ];
  const activeTab = validKeys.includes(urlTab) ? urlTab : defaultTab;
  visitedTabsRef.current.add(activeTab);

  const lazyPane = (key, node) => (visitedTabsRef.current.has(key) ? (
    <Suspense fallback={<PageSkeleton variant="panel" />}>
      {node}
    </Suspense>
  ) : null);

  // 管理员/运营：完整视图（重型页签首次访问才懒加载，已访问页签保持挂载不丢表单状态）
  const tabItems = [
    ...(showWarRoom ? [{ key: 'warroom', label: <span><LedgerIcon name="today" /> 作战室</span>, children: lazyPane('warroom', <CpsWarRoomTab />) }] : []),
    { key: 'dashboard', label: <span><LedgerIcon name="dashboard" /> 看板</span>, children: lazyPane('dashboard', <CpsDashboardTab active={activeTab === 'dashboard'} channelId={channelId} />) },
    { key: 'forecast', label: <span><LedgerIcon name="forecast" /> 预测</span>, children: lazyPane('forecast', <CpsForecastTab channelId={channelId} />) },
    { key: 'metrics', label: '明细数据', children: visitedTabsRef.current.has('metrics') ? <CpsMetricsTab channelId={channelId} /> : null },
    { key: 'alerts', label: <span><LedgerIcon name="sentinel" /> 预警</span>, children: lazyPane('alerts', <CpsAlertsTab />) },
    { key: 'research', label: <span><LedgerIcon name="channelNet" /> 投流研究</span>, children: lazyPane('research', <CpsResearchTab />) },
  ];
  if (showAdmin) {
    tabItems.push({ key: 'admin', label: <span><LedgerIcon name="settings" /> 字典管理</span>, children: lazyPane('admin', <CpsAdminTab />) });
  }

  return (
    <div className="ui-page-cps">
      <PageHeader help="cps" title="连包投流" subtitle="CPS 渠道签约数据看板、明细、预警与字典管理"
        extra={can(role, 'cps.write', cpsRole) ? [
          <Button key="import" type="primary" icon={<LedgerIcon name="upload" />} className="ui-control"
            onClick={() => setSearchParams({ tab: 'metrics', entry: 'import' }, { replace: true })}>导入日报</Button>,
        ] : undefined} />
      <PanelCard className="surface-card ui-card" bodyStyle={{ padding: 0 }}>
        <Tabs
          activeKey={activeTab}
          destroyInactiveTabPane={false}
          more={{ icon: <span className="aso-tabs-more">更多 ▾</span> }}
          onChange={(k) => setSearchParams(previous => {
            const next = new URLSearchParams(previous);
            if (k === defaultTab) next.delete('tab');
            else next.set('tab', k);
            return next;
          }, { replace: true })}
          items={tabItems}
          className="ui-tabs"
        />
      </PanelCard>
    </div>
  );
}

export default CpsPage;
