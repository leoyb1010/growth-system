import React from 'react';
import { Tabs } from 'antd';
import { useSearchParams } from 'react-router-dom';

import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import AsoDashboardTab from '../components/aso/AsoDashboardTab';
import AsoKeywordsTab from '../components/aso/AsoKeywordsTab';
import AsoKeywordAnalysisTab from '../components/aso/AsoKeywordAnalysisTab';
import AsoDailyImportTab from '../components/aso/AsoDailyImportTab';
import AsoMetadataTab from '../components/aso/AsoMetadataTab';
import AsoCoverageAnalysisTab from '../components/aso/AsoCoverageAnalysisTab';
import LedgerIcon from '../components/ui/LedgerIcon';

function AsoPage() {
  const [searchParams, setSearchParams] = useSearchParams();

  // 2026-09-02：「投放计划」与「字典管理」两个页签下线（业务确认暂时无用）。
  // 只摘 UI 入口，后端路由与数据原样保留，需要时把页签加回来即可恢复。
  const tabItems = [
    { key: 'dashboard', label: <span><LedgerIcon name="dashboard" /> 看板</span>, children: <AsoDashboardTab /> },
    { key: 'keywords', label: <span><LedgerIcon name="table" /> 关键词明细</span>, children: <AsoKeywordsTab /> },
    { key: 'keyword-analysis', label: <span><LedgerIcon name="rise" /> 关键词优化分析</span>, children: <AsoKeywordAnalysisTab /> },
    { key: 'daily', label: <span><LedgerIcon name="upload" /> 日报导入</span>, children: <AsoDailyImportTab /> },
    { key: 'coverage', label: <span><LedgerIcon name="form" /> 关键词覆盖</span>, children: <AsoMetadataTab /> },
    { key: 'coverage-analysis', label: <span><LedgerIcon name="fund" /> 关键词覆盖分析</span>, children: <AsoCoverageAnalysisTab /> },
  ];

  const requestedTab = searchParams.get('tab');
  const activeKey = tabItems.some((item) => item.key === requestedTab) ? requestedTab : 'dashboard';
  const changeTab = (key) => {
    const next = new URLSearchParams(searchParams);
    if (key === 'dashboard') next.delete('tab'); else next.set('tab', key);
    setSearchParams(next, { replace: false });
  };

  return (
    <div className="ui-page-aso">
      <PageHeader help="aso" title="ASO 优化" subtitle="苹果商店关键词优化、排名追踪、变动分析、日报复盘与关键词覆盖管理" />
      <PanelCard className="surface-card ui-card" bodyStyle={{ padding: 0 }}><Tabs activeKey={activeKey} onChange={changeTab} items={tabItems}
        more={{ trigger: 'click', icon: <span className="aso-tabs-more"><LedgerIcon name="more" /><span>更多</span></span> }}  className="ui-tabs"/></PanelCard>
    </div>
  );
}

export default AsoPage;
