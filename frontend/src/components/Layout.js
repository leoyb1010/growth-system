import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { Layout, Menu, Button, Avatar, Dropdown, Badge, Tooltip, Drawer, Grid, Input, Modal, List, Tag, Spin, Empty, Form, message } from 'antd';
import brandMark from '../assets/brand/brand-mark.png';
import {
  DashboardOutlined,
  BellOutlined,
  RiseOutlined,
  BarChartOutlined,
  ProjectOutlined,
  CalendarOutlined,
  StarOutlined,
  TeamOutlined,
  LogoutOutlined,
  UserOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  HistoryOutlined,
  FormOutlined,
  FileTextOutlined,
  ContainerOutlined,
  ThunderboltOutlined,
  ClockCircleOutlined,
  InboxOutlined,
  SearchOutlined,
  SettingOutlined,
  ImportOutlined,
  FileProtectOutlined,
  BankOutlined,
  CheckCircleOutlined,
  AlertOutlined,
  DollarOutlined,
  AppleOutlined,
  ApiOutlined,
} from '@ant-design/icons';
import { useAuth } from '../hooks/useAuth';
import { api } from '../hooks/useAuth';
import { can, canSeeMenu } from '../permissions/ability';
import AIFloatingButton from './ai/AIFloatingButton';
import AIAssistantDrawer from './ai/AIAssistantDrawer';
import NotificationCenter from './NotificationCenter';
import useAIAssistant from '../hooks/useAIAssistant';
import useAIContext from '../hooks/useAIContext';
import packageInfo from '../../package.json';
const appVersion = packageInfo.version;

const { Header, Sider, Content } = Layout;
const { useBreakpoint } = Grid;

function AppLayout() {
  const [collapsed, setCollapsed] = useState(false);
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

  // 定期刷新角标：后台标签页暂停轮询、回到前台立即刷新一次并恢复。
  // 避免后台标签页每 60s 空跑一次（每次触发后端 4 条无索引表查询）。
  useEffect(() => {
    let timer = null;
    const tick = () => aiAssistant.refreshBadge(aiContext.currentPage);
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
    <Layout style={{ minHeight: '100vh' }}>
      {/* ===== 桌面端侧边栏 ===== */}
      {!isMobile && (
        <Sider trigger={null} collapsible collapsed={collapsed} theme="dark" width={200}
          style={{ overflow: 'auto', height: '100vh', position: 'sticky', top: 0 }}>
          <div style={{ height: 64, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
            <img src={brandMark} alt="LeoBms" style={{ width: 26, height: 26, borderRadius: 6, flexShrink: 0 }} />
            {!collapsed && (
              <h3 style={{ margin: 0, fontSize: 14, color: '#fff', whiteSpace: 'nowrap', lineHeight: 1.3, fontWeight: 600, letterSpacing: '0.5px' }}>
                LeoBMS <span style={{ opacity: 0.5, fontWeight: 400, fontSize: 12 }}>v{appVersion}</span>
              </h3>
            )}
          </div>
          <Menu
            mode="inline"
            theme="dark"
            selectedKeys={[location.pathname === '/settlement' ? '/monthly-tasks' : location.pathname]}
            items={menuItems}
            onClick={({ key }) => navigate(key)}
            style={{ borderRight: 0 }}
          />
        </Sider>
      )}

      {/* ===== 移动端 Drawer 菜单 ===== */}
      {isMobile && (
        <Drawer
          title={`LeoBMS-(v${appVersion})`}
          placement="left"
          onClose={() => setMobileMenuOpen(false)}
          open={mobileMenuOpen}
          width={220}
          bodyStyle={{ padding: 0 }}
        >
          <Menu
            mode="inline"
            selectedKeys={[location.pathname === '/settlement' ? '/monthly-tasks' : location.pathname]}
            items={menuItems}
            onClick={({ key }) => handleMenuClick({ key })}
            style={{ borderRight: 0 }}
          />
        </Drawer>
      )}

      <Layout>
        <Header style={{
          background: '#fff',
          padding: isMobile ? '0 12px' : '0 24px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          boxShadow: '0 1px 4px rgba(0,0,0,0.1)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {/* 移动端汉堡菜单 */}
            {isMobile && (
              <Button
                type="text"
                icon={<MenuUnfoldOutlined />}
                onClick={() => setMobileMenuOpen(true)}
              />
            )}
            {/* 桌面端折叠按钮 */}
            {!isMobile && (
              <Button
                type="text"
                icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
                onClick={() => setCollapsed(!collapsed)}
              />
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 8 : 12 }}>
            {/* 全局搜索入口 */}
            <Tooltip title="全局搜索">
              <Button
                type="text"
                icon={<SearchOutlined />}
                onClick={() => setSearchVisible(true)}
                style={{ fontSize: 16 }}
              />
            </Tooltip>

            {/* 通知中心（铃铛 + 未读角标 + 抽屉） */}
            <NotificationCenter />

            {/* 录入指引 — department_manager 及以上可见 */}
            {can(role, 'project.create') && (
              <Dropdown menu={{ items: dataEntryItems, onClick: handleMenuClick }} placement="bottomRight">
                <Button type="primary" icon={<FormOutlined />} style={{ fontWeight: 600, fontSize: isMobile ? 12 : 14, padding: isMobile ? '0 8px' : undefined }}>
                  录入指引
                </Button>
              </Dropdown>
            )}
            <Dropdown menu={{ items: userMenuItems, onClick: handleMenuClick }} placement="bottomRight">
              <div style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: isMobile ? 6 : 8 }}>
                <Avatar icon={<UserOutlined />} size={isMobile ? 'small' : 'default'} />
                {!isMobile && <span>{user?.name}</span>}
                <Badge status={can(role, 'user.read') ? 'error' : 'processing'} />
              </div>
            </Dropdown>
          </div>
        </Header>

        <Content style={{
          margin: isMobile ? 8 : 20,
          padding: 0,
          background: 'var(--bg-muted, #F5F7FB)',
          minHeight: 280
        }}>
          <Outlet />
        </Content>
      </Layout>

      {/* ===== 全局搜索弹窗 ===== */}
      <Modal
        open={searchVisible}
        onCancel={() => { setSearchVisible(false); setSearchQuery(''); setSearchResults([]); }}
        footer={null}
        title="全局搜索"
        width={isMobile ? '90%' : 600}
        bodyStyle={{ padding: '12px 24px 24px' }}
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
            <Empty description="未找到相关结果" />
          ) : (
            <Empty description="输入关键词开始搜索" />
          )
        ) : (
          <List
            dataSource={searchResults}
            renderItem={(item) => (
              <List.Item
                onClick={() => handleSelectResult(item)}
                style={{ cursor: 'pointer', padding: '10px 0', borderBottom: '1px solid #f0f0f0' }}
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
                      <div style={{ color: '#666', fontSize: 13 }}>{item.subtitle}</div>
                      <div style={{ color: '#999', fontSize: 12, marginTop: 2 }}>{item.meta}</div>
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

      {/* ===== AI 助手 ===== */}
      <AIFloatingButton
        badgeData={aiAssistant.badgeData}
        onClick={() => aiAssistant.openDrawer('free_ask')}
        compact={isMobile && location.pathname.startsWith('/weekly-reports')}
      />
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
            <ThunderboltOutlined style={{ color: '#3B5AFB' }} />
            <span>LeoBMS 更新日志</span>
            {changelogData?.latestVersion && (
              <Tag color="blue" style={{ marginLeft: 8 }}>v{changelogData.latestVersion}</Tag>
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
            borderBottom: idx < changelogData.releases.length - 1 ? '1px solid #f0f0f0' : 'none'
          }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 16, fontWeight: 600, color: '#1f1f1f' }}>v{release.version}</span>
              <span style={{ fontSize: 12, color: '#999' }}>{release.date}</span>
              <span style={{ fontSize: 13, color: '#666', marginLeft: 4 }}>{release.title}</span>
            </div>
            <div style={{ paddingLeft: 4 }}>
              {release.changes?.map((change, cidx) => {
                const typeConfig = {
                  feature: { color: '#3B5AFB', label: '新增' },
                  improve: { color: '#0891B2', label: '优化' },
                  fix:     { color: '#DC2626', label: '修复' },
                };
                const cfg = typeConfig[change.type] || typeConfig.improve;
                return (
                  <div key={cidx} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 6 }}>
                    <Tag color={cfg.color} style={{ margin: 0, minWidth: 40, textAlign: 'center', fontSize: 11, lineHeight: '18px' }}>
                      {cfg.label}
                    </Tag>
                    <span style={{ fontSize: 13, color: '#333', flex: 1 }}>
                      <span style={{ color: '#999', marginRight: 4 }}>[{change.module}]</span>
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
        title={<span><BellOutlined style={{ color: '#3B5AFB', marginRight: 8 }} />开通工作提醒推送</span>}
        open={onboardVisible}
        onCancel={() => setOnboardVisible(false)}
        footer={[
          <Button key="later" onClick={() => setOnboardVisible(false)}>稍后(下次登录再提醒)</Button>,
          <Button key="save" type="primary" loading={onboardSaving} onClick={() => onboardForm.submit()}>保存并开通</Button>,
        ]}
        maskClosable={false}
        width={480}
      >
        <div style={{ fontSize: 13, color: '#4B5563', lineHeight: 1.8, marginBottom: 12 }}>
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
        <div style={{ fontSize: 12, color: '#9CA3AF' }}>
          💡 要收到 POPO 私聊,请先在 POPO 里搜索并添加本系统机器人;未添加也不影响邮件与站内通知。
          保存后可在顶栏铃铛 → ⚙️ 通知偏好中随时调整通道开关。
        </div>
      </Modal>

      <Modal
        title={<span><BellOutlined style={{ color: '#F59E0B', marginRight: 8 }} />今日提醒{reminderData?.count ? ` · ${reminderData.count} 项需关注` : ''}</span>}
        open={reminderVisible}
        onCancel={dismissReminder}
        maskClosable={false}
        footer={[
          <Button key="go" type="primary" onClick={() => { dismissReminder(); navigate('/week'); }}>去本周管理</Button>,
          <Button key="close" onClick={dismissReminder}>知道了</Button>,
        ]}
        width={560}
      >
        <div style={{ fontSize: 12, color: '#9CA3AF', marginBottom: 12 }}>仅展示与你相关的待关注项 · 每日首次打开提醒一次</div>
        {(reminderData?.groups || []).map((g) => {
          const color = { risk: '#DC2626', stale: '#F59E0B', action_due: '#3B5AFB', cps_alert: '#8B5CF6' }[g.type] || '#6B7280';
          return (
            <div key={g.type} style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, color: '#111827' }}>
                <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: color, marginRight: 8 }} />
                {g.title} <span style={{ color: '#9CA3AF', fontWeight: 400 }}>{g.count}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {g.items.slice(0, 6).map((it) => (
                  <div key={`${g.type}-${it.id}`} onClick={() => { dismissReminder(); navigate(it.link || '/'); }}
                    style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: 6, background: '#F9FAFB' }}>
                    <span style={{ fontSize: 13, color: '#111827', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.name}</span>
                    {g.type === 'stale' && <Tag color="warning" style={{ margin: 0 }}>{it.days}天未更新</Tag>}
                    {g.type === 'action_due' && <Tag color={it.overdue ? 'error' : 'warning'} style={{ margin: 0 }}>{it.overdue ? '已逾期' : '临期'}</Tag>}
                    {g.type === 'cps_alert' && <Tag color="purple" style={{ margin: 0 }}>{it.level}</Tag>}
                    {g.type === 'risk' && <Tag color="error" style={{ margin: 0 }}>风险</Tag>}
                    {it.dept && <span style={{ fontSize: 11, color: '#9CA3AF' }}>{it.dept}</span>}
                  </div>
                ))}
                {g.count > 6 && <div style={{ fontSize: 11, color: '#9CA3AF', paddingLeft: 10 }}>等 {g.count} 项…</div>}
              </div>
            </div>
          );
        })}
      </Modal>
    </Layout>
  );
}

export default AppLayout;
