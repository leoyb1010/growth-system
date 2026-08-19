import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { markSeen, shouldShow } from '../utils/seenBadges';
import { Button, Avatar, Dropdown, Tooltip, Drawer, Grid, Input, Modal, List, Tag, Spin, Empty, Form, message } from 'antd';
import BrandMark from './ui/BrandMark';
import {
  DashboardOutlined,
  BellOutlined,
  RobotOutlined,
  BarChartOutlined,
  ProjectOutlined,
  CalendarOutlined,
  StarOutlined,
  TeamOutlined,
  LogoutOutlined,
  UserOutlined,
  MenuUnfoldOutlined,
  HistoryOutlined,
  FormOutlined,
  FileTextOutlined,
  ThunderboltOutlined,
  InboxOutlined,
  SearchOutlined,
  SettingOutlined,
  BankOutlined,
  DollarOutlined,
  AppleOutlined,
  ApiOutlined } from '@ant-design/icons';
import { useTheme } from '../theme/ThemeProvider';
import { NAV_GROUPS, activeKeyOf } from './ui/navConfig';
import Ticker from './ui/Ticker';
import useTickerData from './ui/useTickerData';
import Heartbeat from './ui/Heartbeat';
import Clock from './ui/Clock';
import { useAuth } from '../hooks/useAuth';
import { api } from '../hooks/useAuth';
import { can, canSeeMenu } from '../permissions/ability';
import AIAssistantDrawer from './ai/AIAssistantDrawer';
import NotificationCenter from './NotificationCenter';
import useAIAssistant from '../hooks/useAIAssistant';
import useAIContext from '../hooks/useAIContext';
import packageInfo from '../../package.json';
const appVersion = packageInfo.version;

const { useBreakpoint } = Grid;

/** 主题切换字形（内联 SVG，避免为两个图标引入新依赖） */
const MoonGlyph = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M13.5 10.2A6 6 0 0 1 5.8 2.5a6 6 0 1 0 7.7 7.7z"
      fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
);
const SunGlyph = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
    <circle cx="8" cy="8" r="3.1" fill="none" stroke="currentColor" strokeWidth="1.3" />
    {[0, 45, 90, 135, 180, 225, 270, 315].map((d) => (
      <line key={d} x1="8" y1="1.2" x2="8" y2="2.9" stroke="currentColor" strokeWidth="1.3"
        strokeLinecap="round" transform={`rotate(${d} 8 8)`} />
    ))}
  </svg>
);

function AppLayout() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchVisible, setSearchVisible] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [changePwdForm] = Form.useForm();
  const searchInputRef = useRef(null);
  const screens = useBreakpoint();
  const isMobile = !screens.md;          // < 768px 视为移动端
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const role = user?.role || 'dept_staff';
  const cpsRole = user?.cps_role;
  const asoRole = user?.aso_role;

  // ===== 更新日志弹窗 =====
  const [changelogVisible, setChangelogVisible] = useState(false);
  const [changelogPending, setChangelogPending] = useState(false);
  const [changelogChecked, setChangelogChecked] = useState(false);
  const [changelogData, setChangelogData] = useState(null);

  useEffect(() => {
    // 检查用户是否已看过当前版本的更新日志
    const readVersion = localStorage.getItem('leobms_changelog_read');
    if (readVersion === appVersion) {
      setChangelogChecked(true);
      return; // 已看过，不再弹
    }

    // 拉取 changelog
    api.get('/changelog').then(res => {
      if (res.code === 0 && res.data?.releases?.length > 0) {
        setChangelogData(res.data);
        setChangelogPending(true);
      }
    }).catch(() => { /* 静默 */ }).finally(() => setChangelogChecked(true));
  }, []);

  // ===== 每日提醒弹窗（每日首次打开弹一次，关闭后当天不再弹）=====
  const [reminderData, setReminderData] = useState(null);
  const [reminderVisible, setReminderVisible] = useState(false);
  const [reminderPending, setReminderPending] = useState(false);
  const todayKey = new Date().toLocaleDateString('sv');  // YYYY-MM-DD（本地日历日）

  useEffect(() => {
    if (localStorage.getItem('leobms_reminder_dismissed') === todayKey) return; // 今天已弹过
    api.get('/me/daily-reminders').then(res => {
      if (res.code === 0 && res.data?.count > 0) {
        setReminderData(res.data);
        setReminderPending(true);
      }
    }).catch(() => { /* 静默，提醒失败不打扰 */ });
  }, []);

  // ===== 通知录入引导弹窗（v1.38.0）=====
  // 内部角色未录邮箱(=POPO 账号) → 每次登录都弹,直到录入生效（条件驱动,换设备也不重复弹）。
  // 督导与 CPS 渠道账号豁免;「稍后」只静默本次会话。
  const ONBOARD_EXEMPT_ROLES = ['supervisor', 'cps_channel_user'];
  const [onboardChecked, setOnboardChecked] = useState(false);
  const [onboardPending, setOnboardPending] = useState(false);
  const [onboardVisible, setOnboardVisible] = useState(false);
  const [onboardSaving, setOnboardSaving] = useState(false);
  const [onboardForm] = Form.useForm();

  useEffect(() => {
    if (!user?.role || ONBOARD_EXEMPT_ROLES.includes(user.role) || (user.cps_role === 'channel_user')) {
      setOnboardChecked(true);
      return;
    }
    // 「稍后」以前只静默在 React 内存里：刷新一次页面就又弹，成了"关不掉的提示"。
    // 改为标签页会话级静默（sessionStorage）：本次登录会话内不再弹，下次登录/新标签页再提醒。
    let snoozed = false;
    try { snoozed = sessionStorage.getItem('leobms.onboardSnoozed') === '1'; } catch (e) { /* 忽略 */ }
    if (snoozed) { setOnboardChecked(true); return; }
    api.get('/me/notification-preference').then(res => {
      if (res.code === 0 && !res.data?.effective_email) setOnboardPending(true);
    }).catch(() => { /* 静默 */ }).finally(() => setOnboardChecked(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.role]);

  const handleOnboardSave = async (values) => {
    setOnboardSaving(true);
    try {
      const res = await api.put('/me/notification-preference', { email: values.email });
      if (res.code === 0) {
        if (res.data?.popo_test?.ok) message.success('已录入,POPO 已连通 ✅ 测试消息已发到你的 POPO');
        else if (res.data?.popo_test?.code === 65611) message.warning('邮箱已保存;还需在 POPO 里添加本系统机器人才能收到私聊(邮件通道已生效)');
        else message.success('已录入,通知通道已生效');
        setOnboardVisible(false);
      } else message.error(res.message || '保存失败');
    } catch (err) { message.error(err.message || '保存失败'); }
    setOnboardSaving(false);
  };

  useEffect(() => {
    if (!changelogChecked || !onboardChecked || changelogVisible || onboardVisible || reminderVisible) return;
    if (changelogPending) {
      setChangelogPending(false);
      setChangelogVisible(true);
      return;
    }
    if (onboardPending) {
      setOnboardPending(false);
      setOnboardVisible(true);
      return;
    }
    if (reminderPending) {
      setReminderPending(false);
      setReminderVisible(true);
    }
  }, [changelogChecked, onboardChecked, changelogPending, onboardPending, reminderPending, changelogVisible, onboardVisible, reminderVisible]);

  const dismissReminder = () => {
    localStorage.setItem('leobms_reminder_dismissed', todayKey);
    setReminderVisible(false);
  };

  // ===== AI 助手 =====
  const aiAssistant = useAIAssistant();
  const aiContext = useAIContext();
  const lastBadgeAtRef = useRef(0);   // 角标上次取数时刻，用于跨路由节流

  // 定期刷新角标：后台标签页暂停轮询、回到前台立即刷新一次并恢复。
  // 避免后台标签页每 60s 空跑一次（每次触发后端 4 条无索引表查询）。
  useEffect(() => {
    let timer = null;
    const tick = () => {
      // 这个 effect 依赖 currentPage，切一次页就会重跑一次。若每次都立即打一发，
      // 用户一分钟内点过 20 个页面就会撞上后端 AI 接口 20 次/分的限流，角标报 429。
      // 角标不是实时刚需，这里加一道最小间隔：距上次取数不足 30s 就跳过立即请求，
      // 轮询节奏（3 分钟）不变。
      const now = Date.now();
      if (now - lastBadgeAtRef.current < 30000) return;
      lastBadgeAtRef.current = now;
      aiAssistant.refreshBadge(aiContext.currentPage);
    };
    // 角标(AI 未读)非实时刚需，3 分钟一次即可；配合后端已补的表索引，后台轮询压力大幅下降。
    const start = () => { if (!timer) { tick(); timer = setInterval(tick, 180000); } };
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    const onVisibility = () => { document.hidden ? stop() : start(); };
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => { stop(); document.removeEventListener('visibilitychange', onVisibility); };
  }, [aiContext.currentPage]);

  // 处理 AI 动作
  const handleAIAction = (actionKey, currentPage, currentObject) => {
    aiAssistant.runAction(actionKey, currentPage || aiContext.currentPage, currentObject || aiContext.currentObject);
  };

  // 暴露 AI 助手到 window，供页面内按钮调用
  useEffect(() => {
    window.__aiAssistant = {
      openDrawer: (mode) => {
        aiAssistant.openDrawer(mode || 'free_ask');
        if (mode && mode !== 'free_ask') {
          aiAssistant.loadPanel(mode, aiContext.currentPage, aiContext.currentObject);
        }
      },
      runAction: (actionKey, currentPage, currentObject) => {
        aiAssistant.openDrawer('briefing_meeting');
        aiAssistant.runAction(actionKey, currentPage || aiContext.currentPage, currentObject || aiContext.currentObject);
      },
      generateBriefing: (type, currentPage, currentObject) => {
        aiAssistant.openDrawer('briefing_meeting');
        aiAssistant.generateBriefing(type, currentPage || aiContext.currentPage, currentObject || aiContext.currentObject);
      },
    };
    return () => { delete window.__aiAssistant; };
  }, [aiContext.currentPage, aiContext.currentObject]);

  // 全局搜索
  const handleSearch = async (value) => {
    setSearchQuery(value);
    if (!value || value.trim().length < 1) {
      setSearchResults([]);
      return;
    }
    setSearchLoading(true);
    try {
      const res = await api.get('/search', { params: { q: value.trim() } });
      if (res.code === 0) setSearchResults(res.data);
    } catch (err) { /* 静默 */ }
    setSearchLoading(false);
  };

  const handleSelectResult = (item) => {
    setSearchVisible(false);
    setSearchQuery('');
    setSearchResults([]);
    navigate(item.url);
  };

  useEffect(() => {
    if (searchVisible && searchInputRef.current) {
      setTimeout(() => searchInputRef.current?.focus(), 100);
    }
  }, [searchVisible]);

  // ========== 主导航菜单（业务主线）==========
  const businessMenuItems = [
    { key: '/', icon: <DashboardOutlined />, label: '总览' },
    { key: '/week', icon: <CalendarOutlined />, label: '周｜月｜季度' },
    { key: '/kpis', icon: <BarChartOutlined />, label: '指标与目标' },
    { key: '/projects', icon: <ProjectOutlined />, label: '项目推进' },
    { key: '/weekly-reports', icon: <FileTextOutlined />, label: '周报与复盘' },
    { key: '/cps', icon: <DollarOutlined />, label: '连包投流' },
    { key: '/aso', icon: <AppleOutlined />, label: 'ASO优化' },
    { key: '/agent-admin', icon: <ApiOutlined />, label: 'Agent输入' },
  ].filter(item => canSeeMenu(role, item.key, cpsRole, asoRole));

  // ========== 系统管理菜单（仅 super_admin）==========
  const systemMenuItems = can(role, 'user.read') ? [
    { type: 'divider' },
    { key: 'system-group', label: '系统管理', type: 'group', children: [
      { key: '/departments', icon: <BankOutlined />, label: '部门管理' },
      { key: '/users', icon: <TeamOutlined />, label: '用户管理' },
      { key: '/audit-logs', icon: <HistoryOutlined />, label: '审计日志' },
      { key: '/archives', icon: <InboxOutlined />, label: '归档管理' },
    ]}
  ] : [];

  const menuItems = [...businessMenuItems, ...systemMenuItems];

  // 数据录入快捷下拉项 — department_manager 及以上可见
  const dataEntryItems = [
    { key: '/projects?entry=new', label: '录入项目', icon: <ProjectOutlined /> },
    { key: '/kpis?entry=new', label: '录入指标', icon: <BarChartOutlined /> },
    { key: '/monthly-tasks?entry=new', label: '录入月度重点', icon: <FormOutlined /> },
    { key: '/achievements?entry=new', label: '录入季度成果', icon: <StarOutlined /> },
  ];

  // 修改密码弹窗
  const [changePwdVisible, setChangePwdVisible] = useState(false);
  const [changePwdLoading, setChangePwdLoading] = useState(false);

  useEffect(() => {
    const handler = () => setChangePwdVisible(true);
    window.addEventListener('password-change-required', handler);
    return () => window.removeEventListener('password-change-required', handler);
  }, []);

  useEffect(() => {
    if (user?.must_change_password) {
      setChangePwdVisible(true);
    }
  }, [user?.must_change_password]);

  const handleChangePassword = async (values) => {
    setChangePwdLoading(true);
    try {
      const res = await api.post('/auth/change-password', {
        old_password: values.old_password,
        new_password: values.new_password,
      });
      if (res.code === 0) {
        message.success('密码修改成功，请重新登录');
        setChangePwdVisible(false);
        changePwdForm.resetFields();
        logout();
        navigate('/login');
      } else {
        message.error(res.message || '修改失败');
      }
    } catch (err) {
      message.error(err.message || '修改失败');
    } finally {
      setChangePwdLoading(false);
    }
  };

  // 头像下拉菜单
  const userMenuItems = [
    { key: 'profile', label: user?.name || '用户', icon: <UserOutlined />, disabled: true },
    { type: 'divider' },
    { key: 'change-password', label: '修改密码', icon: <SettingOutlined /> },
    { key: 'logout', label: '退出登录', icon: <LogoutOutlined />, danger: true }
  ];

  // ========== 骨架状态：主题 / 数据条 / 导航角标 ==========
  const { mode, toggle } = useTheme();
  const tickerItems = useTickerData();
  const activeKey = activeKeyOf(location.pathname);

  // 侧栏按权限过滤：整组无可见项时该组连标题一起不渲染
  const navGroups = useMemo(() => NAV_GROUPS
    .map((g) => ({ ...g, items: g.items.filter((i) => canSeeMenu(role, i.key, cpsRole, asoRole)) }))
    .filter((g) => g.items.length > 0), [role, cpsRole, asoRole]);

  // 导航数字角标：复用已取的 dashboard/预警数据，为 0 或取不到时不显示（不显示 0）
  const [navCounts, setNavCounts] = useState({});
  useEffect(() => {
    let alive = true;
    Promise.allSettled([
      api.get('/dashboard'),
      can(role, 'dashboard.read') ? api.get('/forecast/alerts?status=open') : Promise.resolve(null),
    ]).then(([dashRes, alertRes]) => {
      if (!alive) return;
      const next = {};
      const d = dashRes.status === 'fulfilled' && dashRes.value?.code === 0 ? dashRes.value.data : null;
      if (d) {
        next.risk = d.kpi_cards?.risk_project_count || 0;
        const stale = (d.week_focus || []).find((f) => f.type === 'stale');
        next.stale = stale?.count || 0;
      }
      const a = alertRes.status === 'fulfilled' && alertRes.value?.code === 0 ? alertRes.value.data : null;
      if (a) next.alerts = (Array.isArray(a) ? a : a.rows || a.list || []).length;
      setNavCounts(next);
    });
    return () => { alive = false; };
    // 路由一变就重拉：在今日更新页补完进展回到主控台，角标得跟着降
  }, [role, location.pathname]);

  // 「看过即消」：进到对应页面就把当前数记为已读；数没变不再显示，数变了才重新亮
  const BADGE_ROUTE = { stale: '/today', alerts: '/forecast', risk: '/projects' };
  const [seenTick, setSeenTick] = useState(0);
  useEffect(() => {
    const key = Object.keys(BADGE_ROUTE).find((k) => location.pathname === BADGE_ROUTE[k]);
    if (!key || navCounts[key] == null) return;
    markSeen(user?.id, key, navCounts[key]);
    setSeenTick((t) => t + 1);
  }, [location.pathname, navCounts, user?.id]);

  const badgeOf = (key) => {
    if (!key) return 0;
    const n = navCounts[key];
    // seenTick 只是为了让 markSeen 之后重新渲染
    if (!shouldShow(user?.id, key, n) || seenTick < 0) return 0;
    return n > 0 ? (n > 99 ? '99+' : n) : 0;
  };

  const handleMenuClick = ({ key }) => {
    if (key === 'logout') {
      logout();
      navigate('/login');
    } else if (key === 'change-password') {
      changePwdForm.resetFields();
      setChangePwdVisible(true);
    } else if (key.startsWith('/')) {
      const [path, search] = key.split('?');
      navigate(path + (search ? `?${search}` : ''));
    }
    // 移动端关闭 Drawer
    if (isMobile) setMobileMenuOpen(false);
  };

  return (
    <div className="app-shell">
      {/* ═══════════ 顶栏 42px ═══════════ */}
      <header className="topbar">
        <div className="topbar-brand" onClick={() => navigate('/')} role="button" tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter') navigate('/'); }}>
          <BrandMark size={22} className="topbar-mark" />
          <span className="topbar-name">LeoBMS</span>
          <span className="topbar-ver">v{appVersion}</span>
        </div>

        {/* 滚动数据条：取数失败或无权限时整条不渲染 */}
        {!isMobile && <Ticker items={tickerItems} />}

        <div className="topbar-right">
          {isMobile && (
            <button type="button" className="topbar-btn" aria-label="打开导航"
              onClick={() => setMobileMenuOpen(true)}><MenuUnfoldOutlined /></button>
          )}
          <Heartbeat />
          {!isMobile && <Clock />}
          <Tooltip title="全局搜索">
            <button type="button" className="topbar-btn" aria-label="全局搜索"
              onClick={() => setSearchVisible(true)}><SearchOutlined /></button>
          </Tooltip>
          <NotificationCenter attention={[
            { key: 'risk', label: '风险项目', count: badgeOf('risk') || 0, tone: 'down', hint: '需要本周处置', onGo: () => navigate('/projects') },
            { key: 'alerts', label: '预测告警', count: badgeOf('alerts') || 0, tone: 'down', hint: '全年缺口 / 概率变化', onGo: () => navigate('/forecast') },
            { key: 'stale', label: '超 3 天未更新', count: badgeOf('stale') || 0, tone: 'downSoft', hint: '进度已断更', onGo: () => navigate('/today') },
          ]} />
          {/* AI 副驾驶：顶栏胶囊，点击在按钮处弹出（PanelModal），不再是右下角悬浮球 */}
          {!isMobile && (
            <button type="button" className="topbar-ai" onClick={() => aiAssistant.openDrawer('free_ask')} aria-label="打开 AI 副驾驶">
              <RobotOutlined />
              <span>AI 副驾驶</span>
              {aiAssistant.badgeData?.totalBadge > 0 && <i className="topbar-ai-dot" aria-label="有新建议" />}
            </button>
          )}
          <Tooltip title={mode === 'dark' ? '切换到浅色' : '切换到深色'}>
            <button type="button" className="topbar-btn" aria-label="切换主题" onClick={toggle}>
              {mode === 'dark' ? <SunGlyph /> : <MoonGlyph />}
            </button>
          </Tooltip>
          {can(role, 'project.create') && !isMobile && (
            <Dropdown menu={{ items: dataEntryItems, onClick: handleMenuClick }} placement="bottomRight">
              <button type="button" className="topbar-cta">录入</button>
            </Dropdown>
          )}
          <Dropdown menu={{ items: userMenuItems, onClick: handleMenuClick }} placement="bottomRight">
            <div className="topbar-user" role="button" tabIndex={0}>
              <Avatar icon={<UserOutlined />} size={22} />
              {!isMobile && <span className="topbar-username">{user?.name}</span>}
            </div>
          </Dropdown>
        </div>
      </header>

      <div className="app-body">
        {/* ═══════════ 侧栏 186px ═══════════ */}
        {!isMobile && (
          <nav className="siderail" aria-label="主导航">
            <div className="siderail-scroll">
              {navGroups.map((g) => (
                <div className="navgroup" key={g.title}>
                  <div className="navgroup-title">{g.title}</div>
                  {g.items.map((it) => {
                    const on = activeKey === it.key;
                    const n = badgeOf(it.badge);
                    return (
                      <button
                        type="button"
                        key={it.key}
                        className={on ? 'navitem navitem-on' : 'navitem'}
                        aria-current={on ? 'page' : undefined}
                        title={it.desc || it.label}
                        onClick={() => navigate(it.key)}
                      >
                        <span className="navitem-icon">{it.icon}</span>
                        <span className="navitem-label">{it.label}</span>
                        {n ? <span className={`navitem-dot navitem-dot-${it.badge}`} title={`${n} 项待处理，详见顶栏关注中心`} /> : null}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
            {/* 底部固定图例：全站语义色的唯一解释处 */}
            <div className="siderail-legend">
              <div className="legend-row"><i style={{ background: 'var(--up)' }} />达成 / 增长</div>
              <div className="legend-row"><i style={{ background: 'var(--down)' }} />落后 / 下滑</div>
              <div className="legend-note">深浅表示强度</div>
            </div>
          </nav>
        )}

        {/* ═══════════ 移动端导航抽屉 ═══════════ */}
        {isMobile && (
          <Drawer
            title={`LeoBMS v${appVersion}`}
            placement="left"
            onClose={() => setMobileMenuOpen(false)}
            open={mobileMenuOpen}
            width={228}
            styles={{ body: { padding: 0 } }}
          >
            <nav className="siderail siderail-drawer" aria-label="主导航">
              <div className="siderail-scroll">
                {navGroups.map((g) => (
                  <div className="navgroup" key={g.title}>
                    <div className="navgroup-title">{g.title}</div>
                    {g.items.map((it) => {
                      const on = activeKey === it.key;
                      const n = badgeOf(it.badge);
                      return (
                        <button type="button" key={it.key}
                          className={on ? 'navitem navitem-on' : 'navitem'}
                          title={it.desc || it.label}
                          onClick={() => { navigate(it.key); setMobileMenuOpen(false); }}>
                          <span className="navitem-icon">{it.icon}</span>
                          <span className="navitem-label">{it.label}</span>
                          {n ? <span className={`navitem-dot navitem-dot-${it.badge}`} title={`${n} 项待处理，详见顶栏关注中心`} /> : null}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </nav>
          </Drawer>
        )}

        <main className="app-main">
          <Outlet />
        </main>
      </div>


      {/* ===== 全局搜索弹窗 ===== */}
      <Modal
        open={searchVisible}
        onCancel={() => { setSearchVisible(false); setSearchQuery(''); setSearchResults([]); }}
        footer={null}
        title="全局搜索"
        width={isMobile ? '90%' : 600}
        styles={{ body: { padding: '12px 24px 24px' } }}
      >
        <Input.Search
          ref={searchInputRef}
          placeholder="搜索项目、指标、月度工作、季度成果..."
          value={searchQuery}
          onChange={(e) => handleSearch(e.target.value)}
          allowClear
          enterButton
          loading={searchLoading}
          style={{ marginBottom: 16 }}
        />
        {searchLoading ? (
          <div style={{ textAlign: 'center', padding: 40 }}><Spin /></div>
        ) : searchResults.length === 0 ? (
          searchQuery.trim().length > 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未找到相关结果" />
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="输入关键词开始搜索" />
          )
        ) : (
          <List
            dataSource={searchResults}
            renderItem={(item) => (
              <List.Item
                onClick={() => handleSelectResult(item)}
                style={{ cursor: 'pointer', padding: '10px 0', borderBottom: '1px solid var(--line)' }}
                className="search-result-item"
              >
                <List.Item.Meta
                  title={
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontWeight: 600 }}>{item.title}</span>
                      <Tag size="small" color={
                        item.type === 'project' ? 'blue' :
                        item.type === 'kpi' ? 'green' :
                        item.type === 'monthly_task' ? 'orange' : 'purple'
                      }>{item.typeLabel}</Tag>
                    </div>
                  }
                  description={
                    <div>
                      <div style={{ color: 'var(--dim)', fontSize: 14.5 }}>{item.subtitle}</div>
                      <div style={{ color: 'var(--faint)', fontSize: 13, marginTop: 2 }}>{item.meta}</div>
                    </div>
                  }
                />
              </List.Item>
            )}
          />
        )}
      </Modal>

      {/* ===== 修改密码弹窗 ===== */}
      <Modal
        title={user?.must_change_password ? '首次登录必须修改密码' : '修改密码'}
        open={changePwdVisible}
        onCancel={() => {
          if (!user?.must_change_password) setChangePwdVisible(false);
        }}
        onOk={() => changePwdForm.submit()}
        confirmLoading={changePwdLoading}
        okText="确认修改"
        closable={!user?.must_change_password}
        maskClosable={!user?.must_change_password}
        cancelButtonProps={user?.must_change_password ? { style: { display: 'none' } } : undefined}
      >
        <Form form={changePwdForm} onFinish={handleChangePassword} layout="vertical">
          <Form.Item name="old_password" label="当前密码" rules={[{ required: true, message: '请输入当前密码' }]}>
            <Input.Password placeholder="输入当前密码" />
          </Form.Item>
          <Form.Item name="new_password" label="新密码" rules={[
            { required: true, min: 8, message: '新密码不少于8位' },
            { pattern: /^(?=.*[A-Za-z])(?=.*\d).+$/, message: '密码必须同时包含字母和数字' }
          ]}>
            <Input.Password placeholder="输入新密码（不少于8位，包含字母和数字）" />
          </Form.Item>
          <Form.Item
            name="confirm_password"
            label="确认新密码"
            rules={[
              { required: true, message: '请确认新密码' },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue('new_password') === value) return Promise.resolve();
                  return Promise.reject(new Error('两次输入的密码不一致'));
                },
              }),
            ]}
          >
            <Input.Password placeholder="再次输入新密码" />
          </Form.Item>
        </Form>
      </Modal>

      {/* ===== AI 助手：入口已移到顶栏胶囊，此处只保留弹层 ===== */}
      <AIAssistantDrawer
        open={aiAssistant.open}
        onClose={aiAssistant.closeDrawer}
        activeMode={aiAssistant.activeMode}
        loading={aiAssistant.loading}
        data={aiAssistant.data}
        chatHistory={aiAssistant.chatHistory}
        onModeChange={(mode) => {
          aiAssistant.setActiveMode(mode);
          if (mode !== 'free_ask') {
            aiAssistant.loadPanel(mode, aiContext.currentPage, aiContext.currentObject);
          }
        }}
        onAction={handleAIAction}
        onChat={aiAssistant.sendChat}
        onLoadPanel={aiAssistant.loadPanel}
      />

      {/* 更新日志弹窗 */}
      <Modal
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ThunderboltOutlined style={{ color: 'var(--up)' }} />
            <span>LeoBMS 更新日志</span>
            {changelogData?.latestVersion && (
              <Tag style={{ marginLeft: 8 }}>v{changelogData.latestVersion}</Tag>
            )}
          </div>
        }
        open={changelogVisible}
        onCancel={() => {
          setChangelogVisible(false);
          localStorage.setItem('leobms_changelog_read', appVersion);
        }}
        footer={null}
        width={560}
        centered
      >
        {changelogData?.releases?.map((release, idx) => (
          <div key={release.version} style={{
            marginBottom: idx < changelogData.releases.length - 1 ? 20 : 0,
            paddingBottom: idx < changelogData.releases.length - 1 ? 20 : 0,
            borderBottom: idx < changelogData.releases.length - 1 ? '1px solid var(--line)' : 'none'
          }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 17, fontWeight: 600, color: 'var(--ink)' }}>v{release.version}</span>
              <span style={{ fontSize: 13, color: 'var(--faint)' }}>{release.date}</span>
              <span style={{ fontSize: 14.5, color: 'var(--dim)', marginLeft: 4 }}>{release.title}</span>
            </div>
            <div style={{ paddingLeft: 4 }}>
              {release.changes?.map((change, cidx) => {
                const typeConfig = {
                  // 三类靠同色深浅与中性灰区分，不引入第三种色相
                  feature: { color: 'var(--up)', label: '新增' },
                  improve: { color: 'var(--graphite)', label: '优化' },
                  fix:     { color: 'var(--upSoft)', label: '修复' },
                };
                const cfg = typeConfig[change.type] || typeConfig.improve;
                return (
                  <div key={cidx} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 6 }}>
                    <Tag color={cfg.color} style={{ margin: 0, minWidth: 40, textAlign: 'center', fontSize: 11.5, lineHeight: '18px' }}>
                      {cfg.label}
                    </Tag>
                    <span style={{ fontSize: 14.5, color: 'var(--ink)', flex: 1 }}>
                      <span style={{ color: 'var(--faint)', marginRight: 4 }}>[{change.module}]</span>
                      {change.desc}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </Modal>

      {/* 通知录入引导弹窗:未录邮箱的内部用户每次登录弹,录入后条件不满足即永不再弹 */}
      <Modal
        title={<span><BellOutlined style={{ color: 'var(--up)', marginRight: 8 }} />开通工作提醒推送</span>}
        open={onboardVisible}
        onCancel={() => setOnboardVisible(false)}
        footer={[
          <Button key="later" onClick={() => {
            try { sessionStorage.setItem('leobms.onboardSnoozed', '1'); } catch (e) { /* 忽略 */ }
            setOnboardVisible(false);
          }}>稍后（下次登录再提醒）</Button>,
          <Button key="save" type="primary" loading={onboardSaving} onClick={() => onboardForm.submit()}>保存并开通</Button>,
        ]}
        maskClosable={false}
        width={480}
      >
        <div style={{ fontSize: 14.5, color: 'var(--dim)', lineHeight: 1.8, marginBottom: 12 }}>
          录入你的<b>公司邮箱(即 POPO 账号)</b>后,系统会在每个工作日 9:40 把<b>你负责的工作提醒</b>
          (风险项目/进度断更/行动项临期/业务预警)推送到你的 POPO 和邮箱,重要告警实时推送。只需录入一次。
        </div>
        <Form form={onboardForm} onFinish={handleOnboardSave} layout="vertical">
          <Form.Item name="email" label="公司邮箱" rules={[
            { required: true, message: '请输入邮箱' },
            { type: 'email', message: '邮箱格式不正确' },
          ]}>
            <Input placeholder="name@corp.netease.com" autoFocus />
          </Form.Item>
        </Form>
        <div style={{ fontSize: 13, color: 'var(--faint)' }}>
          💡 要收到 POPO 私聊,请先在 POPO 里搜索并添加本系统机器人;未添加也不影响邮件与站内通知。
          保存后可在顶栏铃铛 → ⚙️ 通知偏好中随时调整通道开关。
        </div>
      </Modal>

      <Modal
        title={<span><BellOutlined style={{ color: 'var(--downSoft)', marginRight: 8 }} />今日提醒{reminderData?.count ? ` · ${reminderData.count} 项需关注` : ''}</span>}
        open={reminderVisible}
        onCancel={dismissReminder}
        maskClosable={false}
        footer={[
          <Button key="go" type="primary" onClick={() => { dismissReminder(); navigate('/week'); }}>去本周管理</Button>,
          <Button key="close" onClick={dismissReminder}>知道了</Button>,
        ]}
        width={560}
      >
        <div style={{ fontSize: 13, color: 'var(--faint)', marginBottom: 12 }}>仅展示与你相关的待关注项 · 每日首次打开提醒一次</div>
        {(reminderData?.groups || []).map((g) => {
          const color = { risk: 'var(--down)', stale: 'var(--downSoft)', action_due: 'var(--downSoft)', cps_alert: 'var(--down)' }[g.type] || 'var(--dim)';
          return (
            <div key={g.type} style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 14.5, fontWeight: 600, marginBottom: 6, color: 'var(--ink)' }}>
                <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: color, marginRight: 8 }} />
                {g.title} <span style={{ color: 'var(--faint)', fontWeight: 400 }}>{g.count}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {g.items.slice(0, 6).map((it) => (
                  <div key={`${g.type}-${it.id}`} onClick={() => { dismissReminder(); navigate(it.link || '/'); }}
                    style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: 0, background: 'var(--sunk)' }}>
                    <span style={{ fontSize: 14.5, color: 'var(--ink)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.name}</span>
                    {g.type === 'stale' && <Tag color="var(--downSoft)" style={{ margin: 0 }}>{it.days} 天未更新</Tag>}
                    {g.type === 'action_due' && <Tag color={it.overdue ? 'var(--down)' : 'var(--downSoft)'} style={{ margin: 0 }}>{it.overdue ? '已逾期' : '临期'}</Tag>}
                    {g.type === 'cps_alert' && <Tag color="var(--down)" style={{ margin: 0 }}>{it.level}</Tag>}
                    {g.type === 'risk' && <Tag color="var(--down)" style={{ margin: 0 }}>风险</Tag>}
                    {it.dept && <span style={{ fontSize: 11.5, color: 'var(--faint)' }}>{it.dept}</span>}
                  </div>
                ))}
                {g.count > 6 && <div style={{ fontSize: 11.5, color: 'var(--faint)', paddingLeft: 10 }}>等 {g.count} 项…</div>}
              </div>
            </div>
          );
        })}
      </Modal>
    </div>
  );
}

export default AppLayout;
