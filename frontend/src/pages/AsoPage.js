import React, { Suspense, lazy, useRef } from 'react';
import { Tabs } from 'antd';
import { useSearchParams } from 'react-router-dom';

import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import PageSkeleton from '../components/ui/PageSkeleton';
import AsoDashboardTab from '../components/aso/AsoDashboardTab';
import LedgerIcon from '../components/ui/LedgerIcon';

const AsoKeywordsTab = lazy(() => import('../components/aso/AsoKeywordsTab'));
const AsoKeywordAnalysisTab = lazy(() => import('../components/aso/AsoKeywordAnalysisTab'));
const AsoDailyImportTab = lazy(() => import('../components/aso/AsoDailyImportTab'));
const AsoMetadataTab = lazy(() => import('../components/aso/AsoMetadataTab'));
const AsoCoverageAnalysisTab = lazy(() => import('../components/aso/AsoCoverageAnalysisTab'));

const VALID_TABS = ['dashboard', 'keywords', 'keyword-analysis', 'daily', 'coverage', 'coverage-analysis'];

function AsoPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const visitedTabsRef = useRef(new Set());

  const requestedTab = searchParams.get('tab');
  const activeKey = VALID_TABS.includes(requestedTab) ? requestedTab : 'dashboard';
  visitedTabsRef.current.add(activeKey);

  const lazyPane = (key, node) => (visitedTabsRef.current.has(key) ? (
    <Suspense fallback={<PageSkeleton variant="panel" />}>
      {node}
    </Suspense>
  ) : null);

  // 首屏看板保持直出；其余重型页签首次访问按需懒加载，已访问页签保持挂载不丢表单/筛选状态
  const tabItems = [
    { key: 'dashboard', label: <span><LedgerIcon name="dashboard" /> 看板</span>, children: <AsoDashboardTab /> },
    { key: 'keywords', label: <span><LedgerIcon name="table" /> 关键词明细</span>, children: lazyPane('keywords', <AsoKeywordsTab />) },
    { key: 'keyword-analysis', label: <span><LedgerIcon name="rise" /> 关键词优化分析</span>, children: lazyPane('keyword-analysis', <AsoKeywordAnalysisTab />) },
    { key: 'daily', label: <span><LedgerIcon name="upload" /> 日报导入</span>, children: lazyPane('daily', <AsoDailyImportTab />) },
    { key: 'coverage', label: <span><LedgerIcon name="form" /> 关键词覆盖</span>, children: lazyPane('coverage', <AsoMetadataTab />) },
    { key: 'coverage-analysis', label: <span><LedgerIcon name="fund" /> 关键词覆盖分析</span>, children: lazyPane('coverage-analysis', <AsoCoverageAnalysisTab />) },
  ];

  const changeTab = (key) => {
    const next = new URLSearchParams(searchParams);
    if (key === 'dashboard') next.delete('tab'); else next.set('tab', key);
    setSearchParams(next, { replace: false });
  };

  return (
    <div className="ui-page-aso">
      <PageHeader help="aso" title="ASO 优化" subtitle="苹果商店关键词优化、排名追踪、变动分析、日报复盘与关键词覆盖管理" />
      <PanelCard className="surface-card ui-card" bodyStyle={{ padding: 0 }}>
        <Tabs
          activeKey={activeKey}
          destroyInactiveTabPane={false}
          onChange={changeTab}
          items={tabItems}
          more={{ trigger: 'click', icon: <span className="aso-tabs-more"><LedgerIcon name="more" /><span>更多</span></span> }}
          className="ui-tabs"
        />
      </PanelCard>
    </div>
  );
}

export default AsoPage;
