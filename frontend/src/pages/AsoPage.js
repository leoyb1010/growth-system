import React from 'react';
import { Tabs } from 'antd';
import { useSearchParams } from 'react-router-dom';

import { useAuth } from '../hooks/useAuth';
import { can } from '../permissions/ability';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import AsoDashboardTab from '../components/aso/AsoDashboardTab';
import AsoKeywordsTab from '../components/aso/AsoKeywordsTab';
import AsoCampaignsTab from '../components/aso/AsoCampaignsTab';
import AsoDailyImportTab from '../components/aso/AsoDailyImportTab';
import AsoMetadataTab from '../components/aso/AsoMetadataTab';
import AsoAdminTab from '../components/aso/AsoAdminTab';
import LedgerIcon from '../components/ui/LedgerIcon';

function AsoPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  const role = user?.role || 'dept_staff';
  const asoRole = user?.aso_role;

  const tabItems = [
    { key: 'dashboard', label: <span><LedgerIcon name="dashboard" /> 看板</span>, children: <AsoDashboardTab /> },
    { key: 'keywords', label: <span><LedgerIcon name="table" /> 关键词明细</span>, children: <AsoKeywordsTab /> },
    { key: 'campaigns', label: <span><LedgerIcon name="fileSearch" /> 投放计划</span>, children: <AsoCampaignsTab /> },
    { key: 'daily', label: <span><LedgerIcon name="upload" /> 日报导入</span>, children: <AsoDailyImportTab /> },
    { key: 'coverage', label: <span><LedgerIcon name="form" /> 关键词覆盖</span>, children: <AsoMetadataTab /> },
  ];

  if (can(role, 'aso.admin', null, asoRole)) {
    tabItems.push({ key: 'admin', label: <span><LedgerIcon name="settings" /> 字典管理</span>, children: <AsoAdminTab /> });
  }
  const requestedTab = searchParams.get('tab');
  const activeKey = tabItems.some((item) => item.key === requestedTab) ? requestedTab : 'dashboard';
  const changeTab = (key) => {
    const next = new URLSearchParams(searchParams);
    if (key === 'dashboard') next.delete('tab'); else next.set('tab', key);
    setSearchParams(next, { replace: false });
  };

  return (
    <div>
      <PageHeader help="aso" title="ASO 优化" subtitle="苹果商店关键词优化、排名追踪、量级计划、日报复盘与关键词覆盖管理" />
      <PanelCard><Tabs activeKey={activeKey} onChange={changeTab} items={tabItems}
        more={{ trigger: 'click', icon: <span className="aso-tabs-more"><LedgerIcon name="more" /><span>更多</span></span> }} /></PanelCard>
    </div>
  );
}

export default AsoPage;
