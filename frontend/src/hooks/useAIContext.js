/**
 * useAIContext - 自动检测当前页面和对象，组装 AI 请求参数
 * V7: 更精准的页面映射，支持动态参数提取
 */
import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import dayjs from 'dayjs';

// 路由 → 页面映射（精确匹配优先）
const ROUTE_PAGE_MAP = {
  '/': 'dashboard',
  '/today': 'dashboard',
  '/week': 'week',
  '/cps': 'cps',
  '/aso': 'aso',
  '/forecast': 'forecast',
  '/insights': 'insights',
  '/kpis': 'kpis',
  '/projects': 'projects',
  '/performances': 'kpis',
  '/monthly-tasks': 'monthly_tasks',
  '/achievements': 'achievements',
  '/weekly-reports': 'weekly_reports',
  '/data-entry': 'dashboard',
  '/users': 'settings',
  '/departments': 'settings',
  '/audit-logs': 'settings',
  '/archives': 'settings',
  '/settlement': 'week',
};

// 页面 → 语义描述（供 AI prompt 使用）
const PAGE_DESCRIPTIONS = {
  dashboard: '经营主控台，展示 KPI 指标、项目状态、风险预警',
  week: '本周管理，展示周维度重点工作和风险',
  kpis: '核心指标页面，展示季度KPI完成率',
  projects: '项目推进页面，展示所有项目详情和进度',
  monthly_tasks: '月度任务页面，展示月度工作进展',
  achievements: '季度成果页面，展示成果沉淀',
  weekly_reports: '周报与复盘页面，展示周报内容',
  settings: '系统设置页面',
  cps: '连包投流，展示渠道和产品的实收与投放表现',
  aso: 'ASO 看板，展示关键词排名与优化走势',
  forecast: '经营预测，展示季度与全年预测及情景分析',
  insights: '经营洞察，展示业务分析与变化信号',
};

const PAGE_LABELS = {
  dashboard: '经营主控台', week: '本周管理', kpis: '核心指标', projects: '重点工作',
  monthly_tasks: '月度工作', achievements: '季度成果', weekly_reports: '周报复盘',
  settings: '系统设置', cps: '连包投流', aso: 'ASO 看板', forecast: '经营预测', insights: '经营洞察',
};

const positiveId = (value) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0
  ? Number(value) : undefined;

// 后端校验仅接受原有页面类别。新页面仍用经营主控台的数据范围，真实页面随对象传递。
export function aiRequestContext(currentPage, currentObject) {
  if (['cps', 'aso', 'forecast', 'insights', 'settings'].includes(currentPage)) {
    return { currentPage: 'dashboard', currentObject: { ...currentObject, page: currentPage } };
  }
  return { currentPage, currentObject };
}

export function formatAIContextLabel(currentPage, currentObject = {}) {
  const labels = [PAGE_LABELS[currentPage]];
  const obj = currentObject || {};
  if (obj.projectId) labels.push(`项目 #${obj.projectId}`);
  if (obj.channelId) labels.push(`渠道 #${obj.channelId}`);
  else if (Array.isArray(obj.channelIds) && obj.channelIds.length) labels.push(`渠道 #${obj.channelIds.join('、#')}`);
  if (obj.productId) labels.push(`产品 #${obj.productId}`);
  else if (Array.isArray(obj.productIds) && obj.productIds.length) labels.push(`产品 #${obj.productIds.join('、#')}`);
  if (obj.reportId) labels.push(`周报 #${obj.reportId}`);
  labels.push([obj.year, obj.quarter].filter(Boolean).join(' '));
  return labels.filter(Boolean).join(' · ');
}

export function resolveAIContext({ pathname, search, state }) {
  const params = new URLSearchParams(search);
  const currentPage = ROUTE_PAGE_MAP[pathname] ||
    Object.entries(ROUTE_PAGE_MAP).find(([route]) => pathname.startsWith(route + '/'))?.[1] ||
    'dashboard';
  const currentObject = {};
  const pathParts = pathname.split('/').filter(Boolean);
  const id = pathParts.length > 1 && positiveId(pathParts.at(-1));
  if (id) currentObject.id = id;
  const detail = currentPage === 'projects' ? state?.aiProject : null;
  const projectId = positiveId(params.get('projectId')) || positiveId(params.get('focus')) ||
    (currentPage === 'projects' && (id || positiveId(detail?.projectId)));
  if (projectId) currentObject.projectId = projectId;
  for (const [key, pluralParam, singularParam] of [['channel', 'channel_ids', 'channel_id'], ['product', 'product_ids', 'product_id']]) {
    const raw = params.get(`${key}Id`) || params.get(pluralParam) || params.get(singularParam) || '';
    const ids = [...new Set(raw.split(',').map(positiveId).filter(Boolean))];
    if (!ids.length) continue;
    if (ids.length === 1) currentObject[`${key}Id`] = ids[0];
    else currentObject[`${key}Ids`] = ids;
  }
  const reportId = positiveId(params.get('reportId'));
  if (reportId) currentObject.reportId = reportId;
  const year = positiveId(params.get('year') ?? detail?.year);
  const quarter = params.get('quarter') ?? detail?.quarter;
  if (year >= 2000 && year <= 2199) currentObject.year = year;
  if (/^Q[1-4]$/.test(quarter)) currentObject.quarter = quarter;

  const monday = dayjs().startOf('isoWeek');
  currentObject.weekRange = `${monday.format('YYYY-MM-DD')}~${monday.add(6, 'days').format('YYYY-MM-DD')}`;
  return {
    currentPage,
    currentObject,
    pageDescription: PAGE_DESCRIPTIONS[currentPage] || '',
    contextLabel: formatAIContextLabel(currentPage, currentObject),
  };
}

export function useAIContext() {
  const { pathname, search, state } = useLocation();
  return useMemo(() => resolveAIContext({ pathname, search, state }), [pathname, search, state]);
}

export default useAIContext;
