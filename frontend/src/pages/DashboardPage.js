import React, { useEffect, useState, useMemo } from 'react';
import { Row, Col, Card, Table, Tag, Button, message, Progress, Segmented, Drawer, Input, Badge, Spin, Empty, Tooltip } from 'antd';
import { WarningOutlined, FileTextOutlined, FundOutlined, RiseOutlined, DollarOutlined, TeamOutlined, ClockCircleOutlined, AlertOutlined, ExclamationCircleOutlined, EditOutlined, ThunderboltOutlined, RocketOutlined, CheckCircleOutlined, FlagOutlined, UserOutlined, RobotOutlined, ProfileOutlined, StarOutlined, BarChartOutlined, CalendarOutlined } from '@ant-design/icons';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { PieChart } from 'echarts/charts';
import { TooltipComponent, LegendComponent, GraphicComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
// 按需引入：本页只用一个环形饼图(含 tooltip/legend/中心文字 graphic)，
// 避免全量 echarts-for-react 打进 entry(约 500KB raw)。
echarts.use([PieChart, TooltipComponent, LegendComponent, GraphicComponent, CanvasRenderer]);
import { useNavigate } from 'react-router-dom';
import { api, useAuth } from '../hooks/useAuth';
import { can, getCanonicalRole } from '../permissions/ability';
import dayjs from 'dayjs';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import { getStatusStyle, getProgressColor } from '../utils/constants';
import useAIAssistant from '../hooks/useAIAssistant';
import useAIContext from '../hooks/useAIContext';
import { fetchPersonalDigest } from '../services/aiService';
import useSettleNumber from '../components/ui/motion/useSettleNumber';
import ForecastGlance from '../components/ui/ForecastGlance';
import StatusButton from '../components/ui/motion/StatusButton';
import { resolveChartColors } from '../theme/chartColor';

function DashboardPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState('quarter');
  const [staleProjects, setStaleProjects] = useState([]);
  const [dataLoaded, setDataLoaded] = useState(false);
  const [aiDigest, setAiDigest] = useState(null);
  const [aiDigestLoading, setAiDigestLoading] = useState(false);
  const navigate = useNavigate();
  const { user, isAdmin } = useAuth();
  const role = user?.role || 'dept_staff';
  const canonicalRole = getCanonicalRole(role);
  const isMember = canonicalRole === 'department_member';

  // 今日更新 Drawer
  const [todayDrawerVisible, setTodayDrawerVisible] = useState(false);
  const [todayChanges, setTodayChanges] = useState([]);
  const [todayStale, setTodayStale] = useState([]);
  const [todayProjects, setTodayProjects] = useState([]);

  // 只有驾驶舱数据依赖 viewMode(季度/全年)；切换视图时重新拉取。
  useEffect(() => {
    fetchDashboard();
  }, [viewMode]);

  // 长期未更新项目、AI 个人摘要与 viewMode 无关，只在挂载时拉取一次，避免切换视图重复请求。
  useEffect(() => {
    fetchStaleProjects();
    fetchAiDigest();
  }, []);

  const fetchDashboard = async () => {
    setLoading(true);
    setDataLoaded(false);
    try {
      const res = await api.get(`/dashboard?mode=${viewMode}`);
      if (res.code === 0) {
        setData(res.data);
        // 延迟触发动画（数据加载完成后）
        setTimeout(() => setDataLoaded(true), 100);
      }
    } catch (err) {
      message.error('获取仪表盘数据失败');
    } finally {
      setLoading(false);
    }
  };

  const fetchStaleProjects = async () => {
    try {
      const res = await api.get('/projects/stale', { params: { days: 7 } });
      if (res.code === 0) setStaleProjects(res.data);
    } catch (err) { /* 静默 */ }
  };

  const fetchAiDigest = async () => {
    setAiDigestLoading(true);
    try {
      const res = await fetchPersonalDigest();
      if (res.code === 0) setAiDigest(res.data);
    } catch (err) {
      setAiDigest(null);
    } finally {
      setAiDigestLoading(false);
    }
  };

  // 打开今日更新 Drawer 并加载数据
  const openTodayDrawer = async () => {
    setTodayDrawerVisible(true);
    try {
      const [changesRes, staleRes, projectsRes] = await Promise.all([
        api.get('/dashboard/today-changes'),
        api.get('/projects/stale', { params: { days: 3 } }),
        api.get('/projects', { params: { sort: 'priority' } }),
      ]);
      if (changesRes.code === 0) setTodayChanges(changesRes.data);
      if (staleRes.code === 0) setTodayStale(staleRes.data);
      if (projectsRes.code === 0) setTodayProjects(projectsRes.data);
    } catch (err) {
      message.error('加载今日数据失败');
    }
  };

  const handleGenerateReport = async () => {
    try {
      const res = await api.post('/weekly-reports/generate', {});
      if (res.code === 0) {
        message.success('周报生成成功，可在周报与复盘页面查看');
        // 延迟跳转，让 StatusButton 的成功对勾有落定时间
        setTimeout(() => navigate('/weekly-reports'), 900);
      } else {
        message.error(res.message || '生成周报失败');
        throw new Error(res.message || 'fail');
      }
    } catch (err) {
      if (!(err instanceof Error && err.message)) {
        console.error('生成周报失败:', err);
        message.error(typeof err === 'string' ? err : '生成周报失败，请稍后重试');
      }
      throw err; // 让 StatusButton 进入 error 态
    }
  };

  if (loading && !data) return <div style={{ textAlign: 'center', padding: 80, fontSize: 16, color: 'var(--dim)' }}><Spin size="large" /></div>;

  // 兜底：data 为 null 时显示空状态而非卡死
  if (!data) return (
    <div className="app-page">
      <PageHeader help="dashboard" title="总览" subtitle="数据加载异常" extra={[
        <Button key="retry" type="primary" onClick={() => { setData(null); fetchDashboard(); }}>重新加载</Button>
      ]} />
      <div style={{ textAlign: 'center', padding: 80, color: 'var(--faint)' }}>
        <AlertOutlined style={{ fontSize: 40, marginBottom: 16, display: 'block' }} />
        <div>仪表盘数据加载失败，请稍后重试</div>
      </div>
    </div>
  );

  const modeLabel = viewMode === 'year' ? '全年累计' : `${data.current_quarter} 季度`;
  const riskCount = data.kpi_cards?.risk_project_count || 0;
  const showQuarterFallback = data.quarter_fallback && viewMode !== 'year';

  // 长期未更新项目分级
  const getStaleLevel = (days) => {
    if (days >= 14) return { label: `${days}天`, level: 'critical', color: 'var(--up)', bg: 'var(--upWash)' };
    if (days >= 10) return { label: `${days}天`, level: 'warning', color: 'var(--downSoft)', bg: 'var(--downWash)' };
    return { label: `${days}天`, level: 'caution', color: 'var(--downSoft)', bg: 'var(--downWash)' };
  };

  // KPI 指标行 — 分主次两层
  const timeProgress = data.time_progress || 0;
  // 主指标：部门级 GMV + 利润
  const primaryKpiCards = [
    {
      title: '部门 GMV', value: `${data.kpi_cards?.total_gmv_rate || 0}%`, suffix: '完成率',
      hint: `目标 ${(data.kpi_cards?.total_gmv_target || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })} 万 · 实际 ${(data.kpi_cards?.total_gmv_actual || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })} 万 · 时间进度 ${timeProgress.toFixed(0)}%`,
      status: data.kpi_cards?.total_gmv_status || 'error',
      icon: <TeamOutlined style={{ fontSize: 20, color: 'var(--up)' }} />,
    },
    {
      title: '部门利润', value: `${data.kpi_cards?.total_profit_rate || 0}%`, suffix: '完成率',
      hint: `目标 ${(data.kpi_cards?.total_profit_target || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })} 万 · 实际 ${(data.kpi_cards?.total_profit_actual || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })} 万 · 时间进度 ${timeProgress.toFixed(0)}%`,
      status: data.kpi_cards?.total_profit_status || 'error',
      icon: <DollarOutlined style={{ fontSize: 20, color: 'var(--down)' }} />,
    },
  ];
  // 次指标：重点业务指标（CPS / 学习会员 / 私域），替代原「各组指标」
  const bizIconColor = { cps: 'var(--graphite)', study_member: 'var(--graphite)', private: 'var(--graphite)' };
  const fmt = (n) => (Number(n) || 0).toLocaleString(undefined, { maximumFractionDigits: 0 });
  const secondaryKpiCards = (data.kpi_cards?.business_cards || []).map((b) => {
    const isRef = b.reference || b.rate == null; // 参考指标(学习会员)：不背目标，展示实际值而非完成率
    const unit = b.unit || '万元';
    return {
      title: b.title,
      value: isRef ? `${fmt(b.actual)} ${unit}` : `${b.rate}%`,
      suffix: isRef ? '实际·参考' : '完成率',
      hint: isRef
        ? `目标 ${fmt(b.target)} ${unit}（参考） · 实际 ${fmt(b.actual)} ${unit} · 时间进度 ${timeProgress.toFixed(0)}%`
        : `目标 ${fmt(b.target)} ${unit} · 实际 ${fmt(b.actual)} ${unit} · 时间进度 ${timeProgress.toFixed(0)}%`,
      status: b.status || 'error',
      icon: <FundOutlined style={{ fontSize: 18, color: bizIconColor[b.key] || 'var(--graphite)' }} />,
      isSecondary: true,
    };
  });

  // 工作状态分布饼图 — 品牌色系（克制配色）
  // 设计方案 §2.2：完成=达成红、进行中=中性石墨、风险=落后绿、未启动=静默灰
  const CHART_COLORS = {
    completed: 'var(--up)',
    inProgress: 'var(--graphite)',
    risk: 'var(--down)',
    notStarted: 'var(--mute)',
  };
  const totalProjects = (data.project_status_distribution || []).reduce((sum, item) => sum + Number(item.count || 0), 0);

  const statusChartOption = {
    tooltip: { trigger: 'item', formatter: '{b}: {c}个 ({d}%)' },
    legend: { bottom: 0, textStyle: { fontSize: 12, color: 'var(--dim)' } },
    graphic: {
      type: 'text',
      left: 'center',
      top: 'center',
      style: {
        text: `${totalProjects}\n项目总数`,
        textAlign: 'center',
        fill: 'var(--ink)',
        fontSize: 18,
        fontWeight: 700,
        lineHeight: 24,
      },
    },
    series: [{
      name: '状态', type: 'pie', radius: ['42%', '72%'], avoidLabelOverlap: false,
      itemStyle: { borderRadius: 0, borderColor: '#fff', borderWidth: 2 },
      label: { show: true, formatter: '{b}\n{c}个', fontSize: 12, color: 'var(--ink)' },
      emphasis: {
        itemStyle: { shadowBlur: 10, shadowOffsetX: 0, shadowColor: 'rgba(0, 0, 0, 0.1)' },
        scale: true,
        scaleSize: 4,
      },
      data: (data.project_status_distribution || []).map(item => ({
        name: item.status, value: item.count,
        itemStyle: {
          color: item.status === '完成' ? CHART_COLORS.completed
            : item.status === '进行中' ? CHART_COLORS.inProgress
            : item.status === '风险' ? CHART_COLORS.risk
            : CHART_COLORS.notStarted
        }
      }))
    }]
  };

  // 今日变化渲染（Drawer 内复用）
  const renderChangeItem = (c, idx, total) => {
    const tableLabel = { projects: '项目', kpis: '指标', performances: '业绩', monthly_tasks: '月度', achievements: '成果' }[c.table_name] || c.table_name;
    const actionConfig = { create: { label: '新增', color: 'var(--graphite)', tag: 'var(--graphite)' }, update: { label: '更新', color: 'var(--graphite)', tag: 'var(--graphite)' }, delete: { label: '删除', color: 'var(--down)', tag: 'var(--down)' } }[c.action] || { label: c.action, color: 'var(--mute)', tag: 'var(--mute)' };
    return (
      <div key={c.id || idx} className="ledger-item-enter" style={{ '--stagger-index': Math.min(idx, 12), display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 0', borderBottom: idx < total - 1 ? '1px solid var(--sunk)' : 'none' }}>
        <div style={{ width: 6, height: 6, borderRadius: '50%', background: actionConfig.color, marginTop: 7, flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, color: 'var(--ink)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <Tag color={actionConfig.tag} style={{ margin: 0, fontSize: 11, lineHeight: '18px', padding: '0 4px' }}>{actionConfig.label}</Tag>
            <span>{tableLabel}</span>
            {c.operator_name && <span className="subtle-text" style={{ marginLeft: 4 }}>by {c.operator_name}</span>}
          </div>
          <div className="subtle-text" style={{ fontSize: 11, marginTop: 2 }}>{dayjs(c.created_at).format('HH:mm')}</div>
        </div>
      </div>
    );
  };

  const typeLabel = (type) => ({
    project_risk: '风险',
    project_progress: '进度',
    kpi: '指标',
    action_item: '待办',
    closure: '闭环',
  }[type] || '提醒');

  const renderAiDigestCompact = (title = 'AI 提醒') => {
    const items = (aiDigest?.items || []).slice(0, 4);
    if (!aiDigest?.enabled) return null;
    return (
      <Card className="surface-card" styles={{ body: { padding: '10px 14px' } }} style={{ marginBottom: 16, border: '1px solid var(--upWash)', background: 'linear-gradient(180deg,var(--upWash) 0%,var(--panel) 100%)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: items.length ? 8 : 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <RobotOutlined style={{ color: 'var(--up)' }} />
            <span style={{ fontWeight: 700, color: 'var(--ink)' }}>{title}</span>
            {aiDigest.summary && <span style={{ color: 'var(--dim)', fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{aiDigest.summary}</span>}
          </div>
          <Button type="link" size="small" loading={aiDigestLoading} onClick={fetchAiDigest}>刷新</Button>
        </div>
        {items.length === 0 ? <div style={{ fontSize: 12, color: 'var(--faint)' }}>暂无必须处理的提醒</div> : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
            {items.map((item, idx) => (
              <Tooltip key={idx} title={[item.description, item.suggested_action ? `建议：${item.suggested_action}` : ''].filter(Boolean).join('｜')}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, padding: '6px 8px', borderRadius: 0, background: item.priority === 'high' || item.priority === 'urgent' ? 'var(--upWash)' : 'var(--sunk)' }}>
                  <Tag color={item.priority === 'high' || item.priority === 'urgent' ? 'var(--down)' : 'var(--graphite)'} style={{ margin: 0, fontSize: 11, lineHeight: '18px', padding: '0 5px' }}>{typeLabel(item.type)}</Tag>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.title}</span>
                  {item.due_date && <span style={{ fontSize: 11, color: 'var(--faint)' }}>{item.due_date}</span>}
                </div>
              </Tooltip>
            ))}
          </div>
        )}
      </Card>
    );
  };

  // ===== 角色化首页渲染 =====
  // 普通成员首页：自己的项目 + 快捷更新 + 个人待办
  if (isMember) {
    return (
      <div className="app-page">
        <PageHeader
          help="dashboard"
          title="我的工作台"
          subtitle={`${data.current_year}年 · ${modeLabel} · 我负责的项目与待办`}
          extra={[
            <Segmented
              key="mode" value={viewMode} onChange={(v) => setViewMode(v)}
              options={[{ label: `${data.current_quarter} 季度`, value: 'quarter' }, { label: '全年累计', value: 'year' }]}
            />,
            <Button key="forecast" icon={<RiseOutlined />} onClick={() => navigate('/forecast')}>经营预测</Button>,
            <Button key="today" type="primary" ghost icon={<EditOutlined />} onClick={openTodayDrawer}>快速更新</Button>,
          ]}
        />

        {/* 成员区：我的项目概览 */}
        <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
          {(() => {
            const myProjects = (data.recent_projects || []).filter(p => p.owner_name === user?.name);
            const riskCount = myProjects.filter(p => p.is_risk).length;
            const dueCount = myProjects.filter(p => p.is_due_soon).length;
            const completedCount = myProjects.filter(p => p.status === '完成').length;
            const myKpiRate = data.kpi_cards?.total_gmv_rate || 0;
            return [
              { title: '我负责的项目', value: myProjects.length, icon: <RocketOutlined style={{ fontSize: 20, color: 'var(--up)' }} />, color: 'var(--up)' },
              { title: '风险项目', value: riskCount, icon: <WarningOutlined style={{ fontSize: 20, color: 'var(--down)' }} />, color: riskCount > 0 ? 'var(--down)' : 'var(--up)' },
              { title: '即将到期', value: dueCount, icon: <ClockCircleOutlined style={{ fontSize: 20, color: 'var(--downSoft)' }} />, color: dueCount > 0 ? 'var(--downSoft)' : 'var(--down)' },
              { title: '已完成', value: completedCount, icon: <CheckCircleOutlined style={{ fontSize: 20, color: 'var(--down)' }} />, color: 'var(--down)' },
            ].map((card, idx) => (
              <Col xs={12} sm={12} xl={6} key={idx}>
                <Card className="surface-card hover-lift" styles={{ body: { padding: 20 } }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
                    <div className="metric-label">{card.title}</div>
                    <div style={{ width: 36, height: 36, borderRadius: 0, background: 'var(--sunk)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      {card.icon}
                    </div>
                  </div>
                  <div className="metric-value" style={{ color: card.color }}>{card.value}</div>
                </Card>
              </Col>
            ));
          })()}
        </Row>

        {renderAiDigestCompact('我的 AI 提醒')}

        {/* 成员区：我的项目列表 + 快捷更新 */}
        <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
          <Col xs={24} lg={14}>
            <PanelCard
              title={<span><RocketOutlined style={{ color: 'var(--up)', marginRight: 8 }} />我的项目</span>}
              subtitle="我负责的项目 · 点击可快速更新"
              extra={<Button type="link" size="small" onClick={() => navigate('/projects')}>项目推进 →</Button>}
            >
              {(() => {
                const myProjects = (data.recent_projects || []).filter(p => p.owner_name === user?.name);
                if (myProjects.length === 0) {
                  return <Empty description="暂无负责的项目" />;
                }
                return myProjects.map(p => (
                  <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', marginBottom: 8, background: p.status === '风险' ? 'var(--upWash)' : 'var(--sunk)', borderRadius: 0 }}>
                    {p.status === '风险' && <Tag color="var(--down)" style={{ margin: 0, fontSize: 11 }}>风险</Tag>}
                    {p.is_due_soon && <Tag color="var(--downSoft)" style={{ margin: 0, fontSize: 11 }}>临期</Tag>}
                    <span style={{ flex: 1, fontSize: 13, color: 'var(--ink)', fontWeight: 500 }}>{p.name}</span>
                    <Progress type="circle" percent={p.progress_pct} size={32} strokeColor={getProgressColor(p.progress_pct)} />
                    <Button type="link" size="small" icon={<EditOutlined />} onClick={openTodayDrawer}>更新</Button>
                  </div>
                ));
              })()}
            </PanelCard>
          </Col>
          <Col xs={24} lg={10}>
            <PanelCard
              title={<span><ClockCircleOutlined style={{ color: 'var(--downSoft)', marginRight: 8 }} />我的待办</span>}
              subtitle="到期/风险/待更新"
            >
              {(() => {
                const myProjects = (data.recent_projects || []).filter(p => p.owner_name === user?.name);
                const todos = [];
                // 风险
                myProjects.filter(p => p.is_risk).forEach(p => todos.push({ text: `${p.name}`, type: 'risk' }));
                // 临期
                myProjects.filter(p => p.is_due_soon && !p.is_risk).forEach(p => todos.push({ text: `${p.name} 即将到期`, type: 'due' }));
                // 待更新
                const staleItems = staleProjects.filter(p => p.owner_name === user?.name);
                staleItems.forEach(p => todos.push({ text: `${p.name} ${p.days_since_update}天未更新`, type: 'stale' }));
                if (todos.length === 0) {
                  return <Empty description="暂无待办 " image={Empty.PRESENTED_IMAGE_SIMPLE} />;
                }
                return todos.map((t, idx) => (
                  <div key={idx} style={{ padding: '8px 12px', marginBottom: 6, background: t.type === 'risk' ? 'var(--upWash)' : t.type === 'due' ? 'var(--downWash)' : 'var(--sunk)', borderRadius: 0, fontSize: 13 }}>
                    {t.text}
                  </div>
                ));
              })()}
            </PanelCard>
          </Col>
        </Row>

        {/* 成员区：快捷操作 */}
        <Row gutter={[16, 16]}>
          <Col span={24}>
            <PanelCard title="快捷入口" subtitle="常用功能快速到达">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12 }}>
                {[
                  { label: '项目推进', icon: <RocketOutlined />, path: '/projects', color: 'var(--graphite)' },
                  { label: '月度任务', icon: <ProfileOutlined />, path: '/monthly-tasks', color: 'var(--graphite)' },
                  { label: '季度成果', icon: <StarOutlined />, path: '/achievements', color: 'var(--down)' },
                  { label: '周报复盘', icon: <BarChartOutlined />, path: '/weekly-reports', color: 'var(--up)' },
                ].map(item => (
                  <Card key={item.label} className="surface-card hover-lift" styles={{ body: { padding: 16, cursor: 'pointer', textAlign: 'center' } }} onClick={() => navigate(item.path)}>
                    <div style={{ fontSize: 28, marginBottom: 6 }}>{item.icon}</div>
                    <div style={{ fontWeight: 600, fontSize: 14, color: item.color }}>{item.label}</div>
                  </Card>
                ))}
              </div>
            </PanelCard>
          </Col>
        </Row>

        {/* 今日更新 Drawer（成员版） */}
        <Drawer
          title={<span><EditOutlined style={{ color: 'var(--up)', marginRight: 8 }} />快速更新 · {dayjs().format('M月D日')}</span>}
          open={todayDrawerVisible}
          onClose={() => setTodayDrawerVisible(false)}
          width={720}
          extra={<Button onClick={() => setTodayDrawerVisible(false)}>关闭</Button>}
        >
          {/* 今日摘要卡片 */}
          <Row gutter={[12, 12]} style={{ marginBottom: 20 }}>
            <Col span={8}>
              <Card className="surface-card" styles={{ body: { padding: 14 } }}>
                <div className="metric-label">风险项目</div>
                <div className="metric-value" style={{ fontSize: 24, color: todayProjects.filter(p => p.is_risk && p.owner_name === user?.name).length > 0 ? 'var(--down)' : 'var(--up)' }}>{todayProjects.filter(p => p.is_risk && p.owner_name === user?.name).length}</div>
              </Card>
            </Col>
            <Col span={8}>
              <Card className="surface-card" styles={{ body: { padding: 14 } }}>
                <div className="metric-label">待更新</div>
                <div className="metric-value" style={{ fontSize: 24, color: todayStale.filter(p => p.owner_name === user?.name).length > 0 ? 'var(--downSoft)' : 'var(--down)' }}>{todayStale.filter(p => p.owner_name === user?.name).length}</div>
              </Card>
            </Col>
            <Col span={8}>
              <Card className="surface-card" styles={{ body: { padding: 14 } }}>
                <div className="metric-label">今日变更</div>
                <div className="metric-value" style={{ fontSize: 24, color: 'var(--faint)' }}>{todayChanges.length}</div>
              </Card>
            </Col>
          </Row>

          {/* 待更新项目 */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
              待更新项目
            </div>
            {(() => {
              const myStale = todayStale.filter(p => p.owner_name === user?.name);
              if (myStale.length === 0) return <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0 }}>所有项目均近期更新 </div>;
              return myStale.map(p => {
                const sl = getStaleLevel(p.days_since_update);
                return (
                  <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', marginBottom: 8, background: sl.bg, borderRadius: 0 }}>
                    <span style={{ fontSize: 14 }}></span>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--ink)' }}>{p.name}</div>
                    </div>
                    <Tag color={sl.level === 'critical' ? 'var(--down)' : sl.level === 'var(--downSoft)' ? 'var(--downSoft)' : 'var(--downSoft)'} style={{ fontSize: 11 }}>{sl.label}</Tag>
                    <Button type="link" size="small" icon={<EditOutlined />} onClick={() => { setTodayDrawerVisible(false); navigate('/projects'); }}>前往更新</Button>
                  </div>
                );
              });
            })()}
          </div>

          {/* 快捷入口 */}
          <div style={{ background: 'var(--upWash)', borderRadius: 0, padding: 16 }}>
            <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--up)', marginBottom: 8 }}>快捷入口</div>
            <div style={{ fontSize: 12, color: 'var(--dim)', lineHeight: 2 }}>
              <div><strong>项目推进</strong>：维护项目进度、状态、风险 — <Button type="link" size="small" onClick={() => { setTodayDrawerVisible(false); navigate('/projects'); }}>前往 →</Button></div>
              <div><strong>月度任务</strong>：更新月度工作进展 — <Button type="link" size="small" onClick={() => { setTodayDrawerVisible(false); navigate('/monthly-tasks'); }}>前往 →</Button></div>
              <div><strong>季度成果</strong>：录入和更新成果 — <Button type="link" size="small" onClick={() => { setTodayDrawerVisible(false); navigate('/achievements'); }}>前往 →</Button></div>
            </div>
          </div>
        </Drawer>
      </div>
    );
  }

  // ===== 管理员/部门负责人首页（原有仪表盘） =====
  return (
    <div className="app-page">
      <PageHeader
        help="dashboard"
        title={canonicalRole === 'super_admin' ? '管理驾驶舱' : '部门仪表盘'}
        subtitle={`${data.current_year}年 · ${modeLabel} · 本周状态、待办事项与风险一览`}
        extra={[
          <Segmented
            key="mode" value={viewMode} onChange={(v) => setViewMode(v)}
            options={[{ label: `${data.current_quarter} 季度`, value: 'quarter' }, { label: '全年累计', value: 'year' }]}
          />,
          <Button key="forecast" type="primary" ghost icon={<RiseOutlined />} onClick={() => navigate('/forecast')}>经营预测</Button>,
          <Button key="today" type="primary" ghost icon={<ClockCircleOutlined />} onClick={openTodayDrawer}>今日更新</Button>,
          <Button key="ai" icon={<RobotOutlined />} onClick={() => window.__aiAssistant?.openDrawer('today_judgment')}>AI 分析</Button>,
          can(role, 'weekly_report.generate') && <StatusButton key="report" type="primary" icon={<FileTextOutlined />} onClick={handleGenerateReport} successText="已生成" errorText="生成失败">生成周报</StatusButton>,
        ]}
      />

      {renderAiDigestCompact('AI 经营提醒')}

      {/* ===== 区块1：主要指标（部门级 GMV + 利润） ===== */}
      <Row gutter={[16, 16]} style={{ marginBottom: 12 }}>
        {primaryKpiCards.map((card, idx) => {
          const cardColor = card.status === 'success' ? 'var(--up)' : card.status === 'warning' ? 'var(--downSoft)' : 'var(--down)';
          return (
            <Col xs={24} sm={12} key={idx}>
              <Card className="surface-card hover-lift sheen-card" styles={{ body: { padding: 26 } }} style={{ '--stagger-index': idx, position: 'relative', overflow: 'hidden' }}>
                <div style={{
                  position: 'absolute',
                  right: -12,
                  bottom: -34,
                  fontSize: 132,
                  fontWeight: 900,
                  color: `${cardColor}0D`,
                  lineHeight: 1,
                  pointerEvents: 'none',
                }}>
                  {Math.round(parseFloat(card.value) || 0)}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 18, position: 'relative' }}>
                  <div>
                    <div className="metric-label" style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-1)' }}>{card.title}</div>
                    <div className="subtle-text" style={{ fontSize: 12, marginTop: 2 }}>核心目标 · {modeLabel}</div>
                  </div>
                  <div style={{ width: 42, height: 42, borderRadius: 0, background: `${cardColor}14`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    {card.icon}
                  </div>
                </div>
                <KpiValue value={parseFloat(card.value)} loaded={dataLoaded} suffix={card.suffix} />
                <Progress percent={Math.min(parseFloat(card.value), 100)} strokeColor={cardColor} trailColor="var(--sunk)" showInfo={false} size={[undefined, 6]} style={{ marginBottom: 10 }} />
                <div className="subtle-text" style={{ fontSize: 12, position: 'relative' }}>{card.hint}</div>
              </Card>
            </Col>
          );
        })}
      </Row>

      {/* ===== 区块1.5：重点业务指标（次要） ===== */}
      {secondaryKpiCards.length > 0 && (
        <>
          <div style={{ fontSize: 13, color: 'var(--dim)', fontWeight: 600, marginBottom: 8, marginTop: 4, display: 'flex', alignItems: 'center', gap: 6 }}>
            <FlagOutlined style={{ fontSize: 14, color: 'var(--graphite)' }} /> 重点业务指标
          </div>
          <Row gutter={[12, 12]} style={{ marginBottom: 24 }}>
            {secondaryKpiCards.map((card, idx) => (
              <Col xs={24} sm={12} xl={8} key={idx}>
                <Card className="surface-card-secondary hover-lift" styles={{ body: { padding: 16 } }} style={{ '--stagger-index': idx + 2 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
                    <div className="metric-label" style={{ fontSize: 12 }}>{card.title}</div>
                    <div style={{ width: 30, height: 30, borderRadius: 0, background: 'var(--sunk)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      {card.icon}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 6 }}>
                    <span className="metric-value count-up-value" style={{ fontSize: 24 }}>{card.value}</span>
                    <span className="subtle-text" style={{ fontSize: 12 }}>{card.suffix}</span>
                  </div>
                  <Progress percent={Math.min(parseFloat(card.value), 100)} strokeColor={card.status === 'success' ? 'var(--up)' : card.status === 'warning' ? 'var(--downSoft)' : 'var(--down)'} trailColor="var(--sunk)" showInfo={false} size={[undefined, 5]} style={{ marginBottom: 6 }} />
                  <div className="subtle-text" style={{ fontSize: 11 }}>{card.hint}</div>
                </Card>
              </Col>
            ))}
          </Row>
        </>
      )}

      {/* ===== 经营预测速览 ===== */}
      <ForecastGlance />

      {/* 季度回退提示 */}
      {showQuarterFallback && (
        <div style={{ marginBottom: 24, padding: '12px 20px', background: 'var(--downWash)', border: '1px solid var(--downWash)', borderRadius: 0, display: 'flex', alignItems: 'center', gap: 10 }}>
          <AlertOutlined style={{ fontSize: 18, color: 'var(--downSoft)' }} />
          <span style={{ fontSize: 14, color: 'var(--downSoft)' }}>
            当前季度（{data.current_quarter}）暂无数据，已自动切换至 <strong>{data.effective_quarter}</strong> 季度数据
          </span>
        </div>
      )}

      {/* ===== 优先级1：今日风险 ===== */}
      <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--up)', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
        <AlertOutlined style={{ fontSize: 16 }} /> 今日风险
      </div>

      {riskCount > 0 && (
        <div style={{
          marginBottom: 16,
          padding: '14px 20px',
          background: 'linear-gradient(135deg, var(--upWash) 0%, var(--upWash) 100%)',
          border: '1px solid var(--upSoft)',
          borderLeft: '4px solid var(--up)',
          borderRadius: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
        }}>
          <div style={{
            width: 36, height: 36, borderRadius: 0,
            background: 'rgba(220, 38, 38, 0.1)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            flexShrink: 0, position: 'relative',
          }}>
            <AlertOutlined style={{ fontSize: 18, color: 'var(--up)' }} />
            <span className="pulse-dot" style={{ position: 'absolute', top: -2, right: -2 }} />
          </div>
          <div style={{ flex: 1 }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--up)' }}>
              当前有 {riskCount} 个风险项目需要关注
            </span>
          </div>
          <Button type="primary" danger size="small" onClick={() => navigate('/projects')}>
            查看详情 →
          </Button>
        </div>
      )}

      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        <Col xs={24}>
          <PanelCard
            title={<span><AlertOutlined style={{ color: 'var(--up)', marginRight: 8 }} />今日风险与提醒</span>}
            subtitle="到期、风险、偏差、待更新"
            extra={<Button type="link" size="small" onClick={openTodayDrawer}>查看详情 →</Button>}
          >
            {(() => {
              // 合并今日提醒和本周关注，去重
              const reminders = [];
              const seen = new Set();
              const addReminder = (r) => {
                const key = `${r.type}_${r.text}`;
                if (!seen.has(key)) { seen.add(key); reminders.push(r); }
              };
              // 今日到期
              const todayDue = (data.recent_projects || []).filter(p => p.is_due_soon && p.due_date && dayjs().diff(dayjs(p.due_date), 'days') === 0 && p.status !== '完成');
              if (todayDue.length > 0) addReminder({ type: 'due_today', text: `${todayDue.length}个项目今日到期`, count: todayDue.length });
              // 本周到期
              const dueSoon = data.due_soon_projects || [];
              if (dueSoon.length > 0) addReminder({ type: 'due_soon', text: `${dueSoon.length}个项目7天内到期`, count: dueSoon.length });
              // 风险项目
              if (riskCount > 0) addReminder({ type: 'risk', text: `${riskCount}个项目存在风险`, count: riskCount });
              // 本周关注项（去重合并）
              (data.week_focus || []).forEach(f => addReminder(f));
              // 待更新
              const staleCount = staleProjects.length;
              if (staleCount > 0) addReminder({ type: 'stale', text: `${staleCount}个项目超过7天未更新`, count: staleCount });
              // KPI偏差
              const deviationItems = (data.kpi_cards?.dept_cards || [])
                .filter(d => d.gmv_status === 'error')
                .map(d => `${d.dept_name}GMV`);
              if (deviationItems.length > 0) addReminder({ type: 'deviation', text: `${deviationItems.join('、')}完成率偏差较大`, count: deviationItems.length });

              if (reminders.length === 0) {
                return (
                  <div style={{ textAlign: 'center', padding: 32, color: 'var(--faint)' }}>
                    <CheckCircleOutlined style={{ fontSize: 28, marginBottom: 8, display: 'block', opacity: 0.4 }} />
                    <div style={{ fontSize: 13 }}>今日暂无风险或提醒</div>
                  </div>
                );
              }
              const iconMap = { due_today: '', due_soon: '', risk: '', stale: '', deviation: '' };
              const bgMap = { due_today: 'var(--upWash)', due_soon: 'var(--downWash)', risk: 'var(--upWash)', stale: 'var(--sunk)', deviation: 'var(--sunk)' };
              return (
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  {reminders.map((r, idx) => (
                    <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', background: bgMap[r.type] || 'var(--sunk)', borderRadius: 0, fontSize: 13 }}>
                      <span style={{ fontSize: 16, flexShrink: 0 }}>{iconMap[r.type] || ''}</span>
                      <span style={{ color: 'var(--ink)', fontWeight: 500 }}>{r.text}</span>
                      <Tag color={r.type === 'risk' || r.type === 'due_today' ? 'var(--down)' : r.type === 'due_soon' ? 'var(--downSoft)' : 'var(--mute)'} style={{ flexShrink: 0, margin: 0 }}>{r.count}</Tag>
                    </div>
                  ))}
                </div>
              );
            })()}
          </PanelCard>
        </Col>
      </Row>

      {/* ===== 优先级2：目标偏差 ===== */}
      <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--downSoft)', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
        <FlagOutlined style={{ fontSize: 16 }} /> 目标偏差
      </div>

      {/* KPI 偏差概览条 */}
      {(() => {
        const deviatingDepts = (data.kpi_cards?.dept_cards || []).filter(d => d.gmv_status === 'error');
        if (deviatingDepts.length === 0 && primaryKpiCards.every(c => c.status !== 'error')) {
          return <div style={{ marginBottom: 16, padding: '10px 16px', background: 'var(--downWash)', border: '1px solid var(--downSoft)', borderRadius: 0, fontSize: 13, color: 'var(--down)' }}>各项指标均正常，无显著偏差</div>;
        }
        return (
          <Row gutter={[12, 8]} style={{ marginBottom: 16 }}>
            {primaryKpiCards.filter(c => c.status === 'error').map((c, idx) => (
              <Col key={idx}>
                <Tag color="var(--down)" style={{ fontSize: 13, padding: '4px 10px' }}>{c.title} 偏差 ({c.value})</Tag>
              </Col>
            ))}
            {deviatingDepts.map((d, idx) => (
              <Col key={`d${idx}`}>
                <Tag color="var(--downSoft)" style={{ fontSize: 13, padding: '4px 10px' }}>{d.dept_name} GMV {d.gmv_rate}%</Tag>
              </Col>
            ))}
          </Row>
        );
      })()}

      {/* ===== 区块3：重点推进事项 + 长期未更新项目（双列） ===== */}
      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        <Col xs={24} lg={12}>
          <PanelCard
            title={<span><ThunderboltOutlined style={{ color: 'var(--up)', marginRight: 8 }} />重点推进事项</span>}
            subtitle="来源于项目推进 · 系统自动筛选"
            extra={<Button type="link" size="small" onClick={() => navigate('/projects')}>项目推进 →</Button>}
          >
            {(() => {
              const focusProjects = (data.recent_projects || [])
                .filter(p => p.status === '风险' || p.is_due_soon || p.progress_status === 'behind' || p.priority === '高')
                .slice(0, 6);
              if (focusProjects.length === 0) return <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)' }}>暂无重点推进事项</div>;
              return focusProjects.map(p => (
                <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', marginBottom: 8, background: p.status === '风险' ? 'var(--upWash)' : 'var(--sunk)', borderRadius: 0 }}>
                  {p.status === '风险' && <Tag color="var(--down)" style={{ margin: 0, fontSize: 11 }}>风险</Tag>}
                  {p.priority === '高' && p.status !== '风险' && <Tag color="var(--up)" style={{ margin: 0, fontSize: 11 }}>高优先</Tag>}
                  {p.is_due_soon && !p.is_risk && <Tag color="var(--downSoft)" style={{ margin: 0, fontSize: 11 }}>临期</Tag>}
                  {p.progress_status === 'behind' && p.status !== '风险' && !p.is_due_soon && <Tag color="default" style={{ margin: 0, fontSize: 11 }}>落后</Tag>}
                  <span style={{ flex: 1, fontSize: 13, color: 'var(--ink)', fontWeight: 500 }}>{p.name}</span>
                  <span className="subtle-text" style={{ fontSize: 11 }}>{p.owner_name}</span>
                  <Progress type="circle" percent={p.progress_pct} size={32} strokeColor={getProgressColor(p.progress_pct)} />
                </div>
              ));
            })()}
          </PanelCard>
        </Col>
        <Col xs={24} lg={12}>
          <PanelCard
            title={<span><ExclamationCircleOutlined style={{ color: 'var(--downSoft)', marginRight: 8 }} />长期未更新项目</span>}
            subtitle="来源于项目推进 · 系统自动检测"
            extra={<Button type="link" size="small" onClick={openTodayDrawer}>今日更新 →</Button>}
          >
            {staleProjects.length === 0 ? (
              <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)' }}>所有项目近期均有更新 </div>
            ) : (
              staleProjects.slice(0, 6).map(p => {
                const sl = getStaleLevel(p.days_since_update);
                return (
                  <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', marginBottom: 8, background: sl.bg, borderRadius: 0 }}>
                    <span style={{ fontSize: 14 }}></span>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--ink)' }}>{p.name}</div>
                      <div className="subtle-text" style={{ fontSize: 11 }}>{p.Department?.name} · {p.owner_name}</div>
                    </div>
                    <Tag color={sl.level === 'critical' ? 'var(--down)' : sl.level === 'var(--downSoft)' ? 'var(--downSoft)' : 'var(--downSoft)'} style={{ fontSize: 11 }}>{sl.label}</Tag>
                  </div>
                );
              })
            )}
          </PanelCard>
        </Col>
      </Row>

      {/* ===== 优先级3：待闭环事项 ===== */}
      <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--up)', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
        <ThunderboltOutlined style={{ fontSize: 16 }} /> 待闭环事项
      </div>

      {/* ===== 区块5：图表区 ===== */}
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={12}>
          <PanelCard title="重点工作状态分布" subtitle="系统自动统计">
            <ReactEChartsCore echarts={echarts} option={resolveChartColors(statusChartOption)} style={{ height: 260 }} />
          </PanelCard>
        </Col>
        <Col xs={24} lg={12}>
          <PanelCard title="快捷操作" subtitle="日常管理常用入口">
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              {[
                { label: '今日更新', icon: <ClockCircleOutlined />, desc: '查看变更与待办', action: openTodayDrawer, color: 'var(--up)' },
                { label: '项目推进', icon: <RocketOutlined />, desc: '维护项目数据（唯一入口）', path: '/projects', color: 'var(--graphite)' },
                { label: '本周管理', icon: <CalendarOutlined />, desc: '过程管理（自动汇总）', path: '/week', color: 'var(--graphite)' },
                { label: '周报与复盘', icon: <BarChartOutlined />, desc: '结果输出（自动生成）', path: '/weekly-reports', color: 'var(--down)' },
              ].map(item => (
                <Card key={item.label} className="surface-card hover-lift" styles={{ body: { padding: 16, cursor: 'pointer' } }} onClick={() => item.action ? item.action() : navigate(item.path)}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
                    <span style={{ fontSize: 22 }}>{item.icon}</span>
                    <span style={{ fontWeight: 600, fontSize: 14, color: item.color }}>{item.label}</span>
                  </div>
                  <div className="subtle-text" style={{ fontSize: 12 }}>{item.desc}</div>
                </Card>
              ))}
            </div>
          </PanelCard>
        </Col>
      </Row>

      {/* ===== 今日更新 Drawer（从驾驶舱弹出） ===== */}
      <Drawer
        title={<span><ClockCircleOutlined style={{ color: 'var(--up)', marginRight: 8 }} />今日更新 · {dayjs().format('M月D日 dddd')}</span>}
        open={todayDrawerVisible}
        onClose={() => setTodayDrawerVisible(false)}
        width={720}
        extra={<Button onClick={() => setTodayDrawerVisible(false)}>关闭</Button>}
      >
        {/* 今日摘要卡片 */}
        <Row gutter={[12, 12]} style={{ marginBottom: 20 }}>
          <Col span={8}>
            <Card className="surface-card" styles={{ body: { padding: 14 } }}>
              <div className="metric-label">风险项目</div>
              <div className="metric-value" style={{ fontSize: 24, color: todayProjects.filter(p => p.is_risk).length > 0 ? 'var(--down)' : 'var(--up)' }}>{todayProjects.filter(p => p.is_risk).length}</div>
              <div className="subtle-text" style={{ fontSize: 11 }}>{todayProjects.filter(p => p.is_risk).length > 0 ? '需关注' : '无风险'}</div>
            </Card>
          </Col>
          <Col span={8}>
            <Card className="surface-card" styles={{ body: { padding: 14 } }}>
              <div className="metric-label">待更新</div>
              <div className="metric-value" style={{ fontSize: 24, color: todayStale.length > 0 ? 'var(--downSoft)' : 'var(--down)' }}>{todayStale.length}</div>
              <div className="subtle-text" style={{ fontSize: 11 }}>超3天未更新</div>
            </Card>
          </Col>
          <Col span={8}>
            <Card className="surface-card" styles={{ body: { padding: 14 } }}>
              <div className="metric-label">数据变更</div>
              <div className="metric-value" style={{ fontSize: 24, color: 'var(--faint)' }}>{todayChanges.length}</div>
              <div className="subtle-text" style={{ fontSize: 11 }}>条操作记录</div>
            </Card>
          </Col>
        </Row>

        {/* 今日变更流 */}
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
            今日变更
            {todayChanges.length > 0 && <Badge count={todayChanges.length} style={{ backgroundColor: 'var(--up)' }} />}
          </div>
          {todayChanges.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0 }}>
              <ClockCircleOutlined style={{ fontSize: 24, marginBottom: 6, display: 'block', opacity: 0.4 }} />
              <div style={{ fontSize: 12 }}>今日暂无数据变更</div>
            </div>
          ) : (
            <div style={{ maxHeight: 240, overflowY: 'auto', background: 'var(--sunk)', borderRadius: 0, padding: '8px 12px' }}>
              {todayChanges.slice(0, 30).map((c, idx) => renderChangeItem(c, idx, Math.min(todayChanges.length, 30)))}
            </div>
          )}
        </div>

        {/* 待更新项目 */}
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
            待更新项目
            {todayStale.length > 0 && <Badge count={todayStale.length} style={{ backgroundColor: 'var(--downSoft)' }} />}
          </div>
          {todayStale.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0 }}>所有项目均近期更新 </div>
          ) : (
            todayStale.map(p => {
              const sl = getStaleLevel(p.days_since_update);
              return (
                <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', marginBottom: 8, background: sl.bg, borderRadius: 0 }}>
                  <span style={{ fontSize: 14 }}></span>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--ink)' }}>{p.name}</div>
                    <div className="subtle-text" style={{ fontSize: 11 }}>{p.Department?.name} · {p.owner_name}</div>
                  </div>
                  <Tag color={sl.level === 'critical' ? 'var(--down)' : sl.level === 'var(--downSoft)' ? 'var(--downSoft)' : 'var(--downSoft)'} style={{ fontSize: 11 }}>
                    {sl.label}
                  </Tag>
                  <Button type="link" size="small" icon={<EditOutlined />} onClick={() => { setTodayDrawerVisible(false); navigate('/projects'); }}>
                    前往更新
                  </Button>
                </div>
              );
            })
          )}
        </div>

        {/* 快捷录入入口 */}
        <div style={{ background: 'var(--upWash)', borderRadius: 0, padding: 16 }}>
          <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--up)', marginBottom: 8 }}>快捷录入</div>
          <div style={{ fontSize: 12, color: 'var(--dim)', lineHeight: 2 }}>
            <div><strong>项目推进</strong>：维护项目进度、状态、风险（唯一填写入口） — 
              <Button type="link" size="small" onClick={() => { setTodayDrawerVisible(false); navigate('/projects'); }}>前往 →</Button>
            </div>
            <div><strong>本周管理</strong>：查看本周重点与风险汇总（自动生成） — 
              <Button type="link" size="small" onClick={() => { setTodayDrawerVisible(false); navigate('/week'); }}>前往 →</Button>
            </div>
            <div><strong>周报与复盘</strong>：输出本周总结（自动生成，可补充管理评语） — 
              <Button type="link" size="small" onClick={() => { setTodayDrawerVisible(false); navigate('/weekly-reports'); }}>前往 →</Button>
            </div>
          </div>
        </div>
      </Drawer>

    </div>
  );
}

export default DashboardPage;

/**
 * KPI 数字组件 — 数字过冲落定动画（Confidence Settle）
 * 必须是独立组件才能使用 hook
 */
function KpiValue({ value, loaded, suffix }) {
  const settled = useSettleNumber(loaded ? Math.round(value) : 0, { duration: 1000 });
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
      <span className="metric-value count-up-value" style={{ fontSize: 36 }}>{settled}%</span>
      <span className="subtle-text" style={{ fontSize: 14 }}>{suffix}</span>
    </div>
  );
}
