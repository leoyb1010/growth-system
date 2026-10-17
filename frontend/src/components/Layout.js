import { dismissOnboarding } from '../utils/onboarding';
import SurfaceModal from './ui/SurfaceModal';
import { notifyFetchError } from '../utils/constants';
import React, { useState, useRef, useEffect, useMemo, lazy, Suspense } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { isRefinedRoute } from './ui/refinedScope';
import { markSeen, shouldShow } from '../utils/seenBadges';
import { readStored, writeStored, removeStored } from '../utils/browserStorage';
import { Button, Avatar, Dropdown, Tooltip, Drawer, Grid, Input, Tag, Form, message } from 'antd';
import BrandMark from './ui/BrandMark';

import { useTheme } from '../theme/ThemeProvider';
import { NAV_GROUPS, activeKeyOf } from './ui/navConfig';
import Ticker from './ui/Ticker';
import useTickerData from './ui/useTickerData';
import Heartbeat from './ui/Heartbeat';
import Clock from './ui/Clock';
import { useAuth } from '../hooks/useAuth';
import { api } from '../hooks/useAuth';
import { can, canSeeMenu } from '../permissions/ability';
import NotificationCenter from './NotificationCenter';
import CommandPalette from './ui/CommandPalette';
import useAIAssistant from '../hooks/useAIAssistant';
import useAIContext from '../hooks/useAIContext';
// 具名导入只把 version 打进包；默认导入会把整份 package.json（脚本、依赖版本）带进入口分包
import { version as appVersion } from '../../package.json';
import LedgerIcon from './ui/LedgerIcon';
import { sharedRequest } from '../utils/sharedRequest';
import WatchRail from './ui/WatchRail';
import useMediaQuery from '../hooks/useMediaQuery';

// AI 助手弹层按需加载（2026-09-23 v1.101.0）：它带着整套 Markdown 渲染（react-markdown / micromark），
// 此前打在入口包里 —— 每个人每次打开任何一页都先下完它，而多数人一次都不点 AI。
// 现在第一次点开才挂载；外壳空闲时预取一次，点开时不必等网络。
// 取包失败（断网 / 刚发版旧哈希失效）不能把整个外壳带崩：退化成一句提示并关掉弹层。
const loadAIDrawer = () => import('./ai/AIAssistantDrawer');
function AIDrawerUnavailable({ open, onClose }) {
  useEffect(() => {
    if (!open) return;
    message.error('AI 助手没能加载（网络中断或刚更新过版本），刷新页面后再试');
    if (onClose) onClose();
  }, [open, onClose]);
  return null;
}
const AIAssistantDrawer = lazy(() => loadAIDrawer().catch(() => ({ default: AIDrawerUnavailable })));

// 本机记住的外壳偏好（隐私模式下读写都可能抛，一律兜住）
// 角标 → 看过即消的页面
const BADGE_ROUTE = { stale: '/today', alerts: '/forecast', risk: '/projects' };

// 存储读写一律走 browserStorage（隐私模式 / 存储被禁时会抛，外壳不能因此崩到顶层）
const readPref = (key, fallback) => { const v = readStored(key); return v == null ? fallback : v === '1'; };
const writePref = (key, on) => writeStored(key, on ? '1' : '0');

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
/** 自动档字形：半日半月（左半太阳描边、右半实心弦月），表示跟随系统 */
const AutoGlyph = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
    <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
    <path d="M8 2.4a5.6 5.6 0 0 1 0 11.2z" fill="currentColor" />
  </svg>
);
// 三档循环的文案与字形：图标显示「当前档」，提示写「点击切到哪」
const THEME_PREF_META = {
  light: { label: '浅色', next: '深色', Glyph: SunGlyph },
  dark: { label: '深色', next: '自动（跟随系统）', Glyph: MoonGlyph },
  auto: { label: '自动（跟随系统）', next: '浅色', Glyph: AutoGlyph },
};

function AppLayout() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchVisible, setSearchVisible] = useState(false);
  const [changePwdForm] = Form.useForm();
  const screens = useBreakpoint();
  const isMobile = !screens.md;          // < 768px 视为移动端
  // 侧栏可收起（2026-09-23，9/3 方案，用户同意本轮做）：收起后只留图标（56px），数据面多出 150px；⌘\ 切换
  const [railCollapsed, setRailCollapsed] = useState(() => readPref('leobms_rail_collapsed', false));
  const toggleRail = () => setRailCollapsed((v) => { writePref('leobms_rail_collapsed', !v); return !v; });
  // 盯盘栏（≥1680 右侧常驻）：⌥W 开关，默认开
  const wideScreen = useMediaQuery('(min-width: 1680px)');
  const [watchOpen, setWatchOpen] = useState(() => readPref('leobms_watchrail', true));
  // 开关时焦点跟着走（2026-09-23 复审）：点「收起」后那颗按钮被卸载，焦点会掉回 <body>，键盘用户得从头 Tab。
  // 只在焦点原本就在盯盘栏里（或键盘快捷键触发）时接管，不去抢别处的焦点。
  const watchFocusRef = useRef(false);
  const toggleWatch = () => {
    const ae = document.activeElement;
    watchFocusRef.current = !!(ae && ae.closest && ae.closest('.watchrail, .wr-reopen'));
    setWatchOpen((v) => { writePref('leobms_watchrail', !v); return !v; });
  };
  useEffect(() => {
    if (!watchFocusRef.current) return;
    watchFocusRef.current = false;
    const el = document.querySelector(watchOpen ? '.watchrail .wr-close' : '.wr-reopen');
    if (el) el.focus({ preventScroll: true });
  }, [watchOpen]);
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const role = user?.role || 'dept_staff';
  const cpsRole = user?.cps_role;
  const asoRole = user?.aso_role;
  const hasAiAccess = can(role, 'ai.use', cpsRole, asoRole);

  // ===== 更新日志弹窗 =====
  const [changelogVisible, setChangelogVisible] = useState(false);
  // 更新弹窗默认只铺最近几版：148 个版本一次全铺出来弹窗高 6 万多像素（审计遗留 12）
  const [changelogShowAll, setChangelogShowAll] = useState(false);
  const CHANGELOG_PREVIEW_COUNT = 5;
  const [changelogPending, setChangelogPending] = useState(false);
  const [changelogChecked, setChangelogChecked] = useState(false);
  const [changelogData, setChangelogData] = useState(null);

  useEffect(() => {
    // 检查用户是否已看过当前版本的更新日志
    const readVersion = readStored('leobms_changelog_read');
    if (readVersion === appVersion) {
      setChangelogChecked(true);
      return; // 已看过，不再弹
    }

    // 拉取 changelog
    api.get('/changelog').then(res => {
      // changelog.latestVersion 与前端版本不一致 = 发版漏更 changelog：不弹旧日志、也不标已读（复审 R3）
      const latest = res.data?.latestVersion;
      if (res.code === 0 && res.data?.releases?.length > 0 && (!latest || latest === appVersion)) {
        setChangelogData(res.data);
        setChangelogPending(true);
      }
    }).catch(() => { /* 静默 */ }).finally(() => setChangelogChecked(true));
  }, []);

  // ===== 每日提醒弹窗（每日首次打开弹一次，关闭后当天不再弹）=====
  const [reminderData, setReminderData] = useState(null);
  const [reminderVisible, setReminderVisible] = useState(false);
  const [reminderPending, setReminderPending] = useState(false);
  // 「今天已弹过」是按人按天的事实：用全局键的话，同一浏览器里当天第二个登录的账号
  // 会被前一个账号的记录挡掉，永远收不到自己的今日提醒（同 utils/seenBadges 的账号隔离约定）。
  const reminderDismissKey = `${user?.id || 'anon'}:leobms_reminder_dismissed`;

  useEffect(() => {
    // 日期在 effect 里现算：挂载时算一次的旧写法，账号信息晚到或换账号时拿的是旧键 / 旧日期
    const todayKey = new Date().toLocaleDateString('sv');  // YYYY-MM-DD（本地日历日）
    // 顺手清掉改造前的全局键，否则它会永久留在每个人的浏览器里当垃圾
    removeStored('leobms_reminder_dismissed');
    if (readStored(reminderDismissKey) === todayKey) return; // 今天已弹过
    api.get('/me/daily-reminders').then(res => {
      if (res.code === 0 && res.data?.count > 0) {
        setReminderData(res.data);
        setReminderPending(true);
      }
    }).catch(() => { /* 静默，提醒失败不打扰 */ });
    // reminderDismissKey 只由 user?.id 决定；api 是稳定单例
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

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
        if (res.data?.popo_test?.ok) message.success('邮箱已保存，外发按通知偏好中的订阅与通道设置执行');
        else if (res.data?.popo_test?.code === 65611) message.warning('邮箱已保存；如需 POPO 摘要，请在通知偏好中订阅，并添加本系统机器人');
        else message.success('邮箱已保存；填写邮箱不会自动订阅，可在通知偏好中选择工作日摘要');
        setOnboardVisible(false);
      } else message.error(res.message || '保存失败');
    } catch (err) { notifyFetchError(err, '保存失败'); }
    setOnboardSaving(false);
  };

  // 启动弹窗每次打开网页只弹一个（2026-09-23）：此前更新说明 → 邮箱引导 → 每日提醒一个关了下一个又弹，
  // 人还没看到页面就连点三次。现在按优先级只弹最要紧的那一个，其余的留到下次打开网页
  // （每日提醒当天没关掉就还会再来；邮箱引导没填就下次登录再提醒；更新说明没看过就一直在）。
  const startupShownRef = useRef(false);
  useEffect(() => {
    if (!changelogChecked || !onboardChecked || changelogVisible || onboardVisible || reminderVisible) return;
    if (startupShownRef.current) return;
    if (changelogPending) {
      startupShownRef.current = true;
      setChangelogPending(false);
      setChangelogVisible(true);
      return;
    }
    if (onboardPending) {
      startupShownRef.current = true;
      setOnboardPending(false);
      setOnboardVisible(true);
      return;
    }
    if (reminderPending) {
      startupShownRef.current = true;
      setReminderPending(false);
      setReminderVisible(true);
    }
  }, [changelogChecked, onboardChecked, changelogPending, onboardPending, reminderPending, changelogVisible, onboardVisible, reminderVisible]);

  const dismissReminder = () => {
    writeStored(reminderDismissKey, new Date().toLocaleDateString('sv'));
    setReminderVisible(false);
  };

  // ===== AI 助手 =====
  const aiAssistant = useAIAssistant();
  const aiContext = useAIContext();
  // 第一次打开后一直挂着：关闭动画要播完，再开也不重新取包
  const [aiMounted, setAiMounted] = useState(false);
  useEffect(() => { if (aiAssistant.open && !aiMounted) setAiMounted(true); }, [aiAssistant.open, aiMounted]);
  // 预取放在首屏稳定之后（3 秒 + 空闲），不和本页的分包、数据请求抢带宽
  useEffect(() => {
    if (!hasAiAccess) return undefined;
    const idle = window.requestIdleCallback || ((cb) => setTimeout(cb, 0));
    const cancelIdle = window.cancelIdleCallback || clearTimeout;
    let idleId = null;
    const timer = setTimeout(() => { idleId = idle(() => { loadAIDrawer().catch(() => {}); }, { timeout: 5000 }); }, 3000);
    return () => { clearTimeout(timer); if (idleId != null) cancelIdle(idleId); };
  }, [hasAiAccess]);
  const lastBadgeAtRef = useRef(0);   // 角标上次取数时刻，用于跨路由节流

  // 定期刷新角标：后台标签页暂停轮询、回到前台立即刷新一次并恢复。
  // 避免后台标签页每 60s 空跑一次（每次触发后端 4 条无索引表查询）。
  useEffect(() => {
    if (!hasAiAccess) return undefined;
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- aiAssistant 是每次渲染新建的对象，放进依赖会每次渲染重挂轮询
  }, [aiContext.currentPage, hasAiAccess]);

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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 同上：aiAssistant 每次渲染新建；方法内部读的是它自己的最新状态
  }, [aiContext.currentPage, aiContext.currentObject]);

  // ⌘K / Ctrl+K 唤起命令面板；⌘\ 收起/展开侧栏；⌥W 开关盯盘栏（Mac 上 ⌥W 输出「∑」，所以按物理键判）
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); setSearchVisible((v) => !v); }
      else if ((e.metaKey || e.ctrlKey) && e.key === '\\') { e.preventDefault(); toggleRail(); }
      else if (e.altKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyW') {
        const el = e.target;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
        e.preventDefault(); toggleWatch();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ========== 主导航 / 系统管理菜单（已删除）==========
  // 2026-09-02 r7 S-5：这里原本算出 businessMenuItems / systemMenuItems / menuItems 三个变量，
  // 全文没有任何地方渲染它们——真正的侧栏与 ⌘K 面板走的都是下面的 navGroups（NAV_GROUPS
  // 经 canSeeMenu 过滤）。那段死代码里写着「系统管理组只对 admin 显示」，于是复查时以为
  // 已经收好了，实际督导侧栏照样列着部门/用户/审计/归档四页。删掉，别再留一份骗人的注释；
  // 系统管理组的真实门槛现在写在 permissions/ability.js 的 MENU_PERMISSIONS + ADMIN_ONLY_MENUS。

  // 数据录入快捷下拉项：逐项按各自的创建权限过滤。
  // 此前整块只由外面的 can(role,'project.create') 一个条件控制，于是
  // 部门成员（有 monthly_task.create / achievement.create、没有 project.create）
  // 连「录入」按钮都看不到；而看得到的人里又混着点了必 403 的条目。
  const dataEntryItems = [
    { key: '/projects?entry=new', label: '录入项目', icon: <LedgerIcon name="project" />, perm: 'project.create' },
    { key: '/kpis?entry=new', label: '录入指标', icon: <LedgerIcon name="dashboard" />, perm: 'kpi.create' },
    { key: '/monthly-tasks?entry=new', label: '录入月度重点', icon: <LedgerIcon name="form" />, perm: 'monthly_task.create' },
    { key: '/achievements?entry=new', label: '录入季度成果', icon: <LedgerIcon name="star" />, perm: 'achievement.create' },
  ].filter((item) => can(role, item.perm, cpsRole, asoRole))
    .map(({ perm, ...item }) => item);   // perm 只用于过滤，不能透给 antd Dropdown
  const canEnterData = dataEntryItems.length > 0;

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
      notifyFetchError(err, '修改失败');
    } finally {
      setChangePwdLoading(false);
    }
  };

  // 头像下拉菜单

  // ========== 骨架状态：主题 / 数据条 / 导航角标 ==========
  const { pref, cycle } = useTheme();
  const themeMeta = THEME_PREF_META[pref] || THEME_PREF_META.light;

  const userMenuItems = [
    { key: 'profile', label: user?.name || '用户', icon: <LedgerIcon name="user" />, disabled: true },
    { type: 'divider' },
    // 手机顶栏放不下「录入」与主题切换，收进这里；桌面它们在顶栏，这里就不重复。
    // 准入必须与桌面顶栏同一个条件（canEnterData），两边分叉就会出现
    // 「手机能录、桌面看不到」这类只在某一端复现的怪 bug。
    ...(isMobile && canEnterData
      ? [{ key: 'entry-mobile', label: '数据录入', icon: <LedgerIcon name="form" /> }] : []),
    ...(isMobile ? [{ key: 'toggle-theme', label: `主题：${themeMeta.label} → ${themeMeta.next}`, icon: <LedgerIcon name="settings" /> }] : []),
    { key: 'change-password', label: '修改密码', icon: <LedgerIcon name="settings" /> },
    { key: 'logout', label: '退出登录', icon: <LedgerIcon name="logout" />, danger: true }
  ];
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
      can(role, 'dashboard.read') ? sharedRequest(`${user?.id}:/dashboard`, () => api.get('/dashboard')) : Promise.resolve(null),
      can(role, 'dashboard.read') ? sharedRequest(`${user?.id}:/forecast/alerts`, () => api.get('/forecast/alerts?status=open')) : Promise.resolve(null),
    ]).then(([dashRes, alertRes]) => {
      if (!alive) return;
      const next = {};
      const d = dashRes.status === 'fulfilled' && dashRes.value?.code === 0 ? dashRes.value.data : null;
      if (d) {
        next.risk = d.kpi_cards?.risk_project_count || 0;
        // 今日到期：与主控台同一口径（后端全量统计），供盯盘栏使用
        next.due = d.due_today_count != null ? Number(d.due_today_count) || 0 : null;
        const stale = (d.week_focus || []).find((f) => f.type === 'stale');
        next.stale = stale?.count || 0;
      }
      const a = alertRes.status === 'fulfilled' && alertRes.value?.code === 0 ? alertRes.value.data : null;
      if (a) next.alerts = (Array.isArray(a) ? a : a.rows || a.list || []).length;
      setNavCounts(next);
    });
    return () => { alive = false; };
    // 路由一变就重拉：在今日更新页补完进展回到主控台，角标得跟着降
  }, [role, location.pathname, user?.id]);

  // 「看过即消」：进到对应页面就把当前数记为已读；数没变不再显示，数变了才重新亮（BADGE_ROUTE 在模块顶部）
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
    } else if (key === 'toggle-theme') {
      cycle();
    } else if (key === 'entry-mobile') {
      // 录入总台自身的门槛是 project.create。部门成员只有月度/成果的创建权，
      // 直接丢到总台会看到一页点不动的卡片——把他送到第一个真正能用的录入入口。
      if (canSeeMenu(role, '/data-entry', cpsRole, asoRole)) {
        navigate('/data-entry');
      } else if (dataEntryItems[0]) {
        const [path, search] = dataEntryItems[0].key.split('?');
        navigate(path + (search ? `?${search}` : ''));
      }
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
    <div className={`app-shell${isRefinedRoute(location.pathname) ? ' ui-refined' : ''}${railCollapsed && !isMobile ? ' rail-collapsed' : ''}`}>
      {/* ═══════════ 顶栏 42px ═══════════ */}
      <header className="topbar">
        <div className="topbar-brand" onClick={() => navigate('/')} role="button" tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate('/'); } }}>
          <BrandMark size={22} className="topbar-mark" />
          <span className="topbar-name">LeoBMS</span>
          <span className="topbar-ver">v{appVersion}</span>
        </div>

        {/* 滚动数据条：取数失败或无权限时整条不渲染 */}
        {!isMobile && <Ticker items={tickerItems} />}

        <div className="topbar-right">
          {isMobile && (
            <button type="button" className="topbar-btn" aria-label="打开导航"
              onClick={() => setMobileMenuOpen(true)}><LedgerIcon name="menu" /></button>
          )}
          <Heartbeat />
          {!isMobile && <Clock />}
          <Tooltip title="全局搜索">
            <button type="button" className="topbar-btn" aria-label="全局搜索"
              onClick={() => setSearchVisible(true)}><LedgerIcon name="search" /></button>
          </Tooltip>
          <NotificationCenter attention={[
            { key: 'risk', label: '风险项目', count: badgeOf('risk') || 0, tone: 'down', hint: '需要本周处置', onGo: () => navigate('/projects?lens=risk') },
            { key: 'alerts', label: '预测告警', count: badgeOf('alerts') || 0, tone: 'down', hint: '全年缺口 / 概率变化', onGo: () => navigate('/forecast') },
            { key: 'stale', label: '超 3 天未更新', count: badgeOf('stale') || 0, tone: 'downSoft', hint: '进度已断更', onGo: () => navigate('/today') },
          ]} />
          {/* AI 副驾驶：桌面是胶囊，手机收成图标（v1.66 曾用 !isMobile 直接隐藏，
              加上浮球已撤 —— 手机用户当时根本打不开副驾驶，这是回归）。点击都走 PanelModal。 */}
          <button type="button" className={isMobile ? 'topbar-btn topbar-ai-sm' : 'topbar-ai'}
            disabled={!hasAiAccess} title={!hasAiAccess ? '当前账号未开放 AI 功能' : undefined}
            onClick={() => aiAssistant.openDrawer('free_ask')} aria-label="打开 AI 副驾驶">
            <LedgerIcon name="agent" />
            {!isMobile && <span>AI 副驾驶</span>}
            {aiAssistant.badgeData?.totalBadge > 0 && <i className="topbar-ai-dot" aria-label="有新建议" />}
          </button>
          {/* 手机顶栏只留 菜单/搜索/关注/AI/头像 五个；主题与录入收进头像菜单 */}
          {!isMobile && (
            <Tooltip title={`主题：${themeMeta.label} · 点击切到${themeMeta.next}`}>
              <button type="button" className="topbar-btn" aria-label={`主题：${themeMeta.label}，点击切到${themeMeta.next}`} onClick={cycle}>
                <themeMeta.Glyph />
              </button>
            </Tooltip>
          )}
          {/* 一条也录不了才隐藏整个入口；能录哪几样由 dataEntryItems 自己过滤 */}
          {canEnterData && !isMobile && (
            <Dropdown menu={{ items: dataEntryItems, onClick: handleMenuClick }} placement="bottomRight">
              <button type="button" className="topbar-cta">录入</button>
            </Dropdown>
          )}
          <Dropdown menu={{ items: userMenuItems, onClick: handleMenuClick }} placement="bottomRight">
            <div className="topbar-user" role="button" tabIndex={0}>
              {/* antd 按 size 给图标头像写内联 font-size: 11px；手机上与字阶地板对齐（原先靠内联样式文本兜底放大） */}
              <Avatar icon={<LedgerIcon name="user" />} size={22} style={isMobile ? { fontSize: 'var(--fs-6)' } : undefined} />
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
            {/* 收起 / 展开侧栏（⌘\）：收起后只留图标，名字留给读屏与悬停提示 */}
            <button type="button" className="rail-toggle" onClick={toggleRail} aria-pressed={railCollapsed}
              aria-label={railCollapsed ? '展开导航（⌘\\）' : '收起导航（⌘\\）'} title={railCollapsed ? '展开导航（⌘\\）' : '收起导航（⌘\\）'}>
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <path d={railCollapsed ? 'M5 3l4 4-4 4' : 'M9 3L5 7l4 4'} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="rail-toggle-l">{railCollapsed ? '展开' : '收起导航'}</span>
            </button>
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
            rootClassName={isRefinedRoute(location.pathname) ? 'ui-refined ui-nav-drawer' : undefined}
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

        {/* 盯盘栏：≥1680、有主控台读权限、不在主控台（它自带右栏）时常驻 */}
        {!isMobile && wideScreen && location.pathname !== '/' && can(role, 'dashboard.read') && (
          watchOpen ? (
            <WatchRail counts={navCounts} onNavigate={(to) => navigate(to)} onClose={toggleWatch} refreshKey={location.pathname} />
          ) : (
            <button type="button" className="wr-reopen" onClick={toggleWatch} aria-label="展开盯盘栏（⌥W）" title="展开盯盘栏（⌥W）">盯盘</button>
          )
        )}
      </div>

      {/* ===== ⌘K 命令面板（替代旧的全局搜索 Modal）===== */}
      <CommandPalette
        open={searchVisible}
        onClose={(to) => { setSearchVisible(false); if (to) navigate(to); }}
        commands={[
          ...navGroups.flatMap((g) => g.items.map((it) => ({ key: it.key, label: it.label, desc: it.desc, keywords: g.title, run: () => it.key }))),
          ...(hasAiAccess ? [{ key: 'ai', label: '打开 AI 副驾驶', desc: '问它本页的问题', keywords: 'ai copilot 助手', run: () => { aiAssistant.openDrawer('free_ask'); return null; } }] : []),
          { key: 'theme', label: `主题：${themeMeta.label} → ${themeMeta.next}`, desc: '主题', keywords: 'theme dark light auto 深色 浅色 自动', run: () => { cycle(); return null; } },
        ]}
      />

      {/* ===== 修改密码弹窗 ===== */}
      <SurfaceModal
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
        // 强制改密时关不掉，不必再问「放弃修改」；平时交给外壳的未保存保护
        dirty={user?.must_change_password ? false : undefined}
        cancelButtonProps={user?.must_change_password ? { style: { display: 'none' } } : undefined}
      >
        <Form form={changePwdForm} onFinish={handleChangePassword} layout="vertical" className="ui-form">
          <Form.Item name="old_password" label="当前密码" rules={[{ required: true, message: '请输入当前密码' }]}>
            <Input.Password placeholder="输入当前密码"  className="ui-field"/>
          </Form.Item>
          <Form.Item name="new_password" label="新密码" rules={[
            { required: true, min: 8, message: '新密码不少于8位' },
            { pattern: /^(?=.*[A-Za-z])(?=.*\d).+$/, message: '密码必须同时包含字母和数字' }
          ]}>
            <Input.Password placeholder="输入新密码（不少于8位，包含字母和数字）"  className="ui-field"/>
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
            <Input.Password placeholder="再次输入新密码"  className="ui-field"/>
          </Form.Item>
        </Form>
      </SurfaceModal>

      {/* ===== AI 助手：入口已移到顶栏胶囊，此处只保留弹层（按需加载，见文件头） ===== */}
      {(aiMounted || aiAssistant.open) && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}

      {/* 更新日志弹窗 */}
      <SurfaceModal
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <LedgerIcon name="bolt" style={{ color: 'var(--graphite)' }} />
            <span>LeoBMS 更新日志</span>
            {changelogData?.latestVersion && (
              <Tag style={{ marginLeft: 8 }}>v{changelogData.latestVersion}</Tag>
            )}
          </div>
        }
        open={changelogVisible}
        onCancel={() => {
          setChangelogVisible(false);
          writeStored('leobms_changelog_read', appVersion);
        }}
        footer={null}
        width={560}
        centered
        styles={{ body: { maxHeight: '62vh', overflowY: 'auto' } }}
      >
        {(changelogShowAll ? (changelogData?.releases || []) : (changelogData?.releases || []).slice(0, CHANGELOG_PREVIEW_COUNT)).map((release, idx) => (
          <div key={release.version} style={{
            marginBottom: idx < changelogData.releases.length - 1 ? 20 : 0,
            paddingBottom: idx < changelogData.releases.length - 1 ? 20 : 0,
            borderBottom: idx < changelogData.releases.length - 1 ? '1px solid var(--line)' : 'none'
          }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 'var(--fs-3)', fontWeight: 600, color: 'var(--ink)' }}>v{release.version}</span>
              <span style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)' }}>{release.date}</span>
              <span style={{ fontSize: 'var(--fs-4)', color: 'var(--dim)', marginLeft: 4 }}>{release.title}</span>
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
                    <Tag color={cfg.color} style={{ margin: 0, minWidth: 40, textAlign: 'center', fontSize: 'var(--fs-6)', lineHeight: '18px' }}>
                      {cfg.label}
                    </Tag>
                    <span style={{ fontSize: 'var(--fs-4)', color: 'var(--ink)', flex: 1 }}>
                      <span style={{ color: 'var(--faint)', marginRight: 4 }}>[{change.module}]</span>
                      {change.desc}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
        {!changelogShowAll && (changelogData?.releases?.length || 0) > CHANGELOG_PREVIEW_COUNT && (
          <div style={{ textAlign: 'center', paddingTop: 4 }}>
            <Button type="link" size="small" onClick={() => setChangelogShowAll(true)} className="ui-control">
              查看更早的 {changelogData.releases.length - CHANGELOG_PREVIEW_COUNT} 个版本 →
            </Button>
          </div>
        )}
      </SurfaceModal>

      {/* 通知录入引导弹窗:未录邮箱的内部用户每次登录弹,录入后条件不满足即永不再弹 */}
      <SurfaceModal
        title={<span><LedgerIcon name="bell" style={{ color: 'var(--graphite)', marginRight: 8 }} />设置通知邮箱</span>}
        open={onboardVisible}
        onCancel={() => dismissOnboarding(setOnboardVisible)}
        // 用默认页脚：「稍后」走 onCancel，填了一半时同样先确认（未保存保护）
        onOk={() => onboardForm.submit()}
        confirmLoading={onboardSaving}
        okText="保存邮箱"
        cancelText="稍后（下次登录再提醒）"
        okButtonProps={{ className: 'ui-control' }}
        cancelButtonProps={{ className: 'ui-control' }}
        maskClosable={false}
        width={480}
      >
        <div style={{ fontSize: 'var(--fs-4)', color: 'var(--dim)', lineHeight: 1.8, marginBottom: 12 }}>
          普通成员默认仅收站内通知。填写<b>公司邮箱（即 POPO 账号）</b>不会自动订阅；如需外发提醒，
          请在<b>通知偏好</b>中订阅工作日摘要并选择接收通道。POPO 工作日 09:00–18:00 最多发送一条摘要，外部渠道还需单独授权。
        </div>
        <Form form={onboardForm} onFinish={handleOnboardSave} layout="vertical" className="ui-form">
          <Form.Item name="email" label="公司邮箱" rules={[
            { required: true, message: '请输入邮箱' },
            { type: 'email', message: '邮箱格式不正确' },
          ]}>
            <Input placeholder="name@corp.netease.com" autoFocus  className="ui-field"/>
          </Form.Item>
        </Form>
        <div style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)' }}>
          保存邮箱不会发送测试或欢迎消息。如需接收 POPO 摘要，请先在 POPO 添加本系统机器人。
          可从顶栏关注中心 → 通知偏好随时调整订阅与通道；站内通知不受邮箱填写影响。
        </div>
      </SurfaceModal>

      <SurfaceModal
        title={<span><LedgerIcon name="bell" style={{ color: 'var(--downSoftText)', marginRight: 8 }} />今日提醒{reminderData?.count ? ` · ${reminderData.count} 项需关注` : ''}</span>}
        open={reminderVisible}
        onCancel={dismissReminder}
        maskClosable={false}
        footer={[
          <Button key="go" type="primary" onClick={() => { dismissReminder(); navigate('/week'); }} className="ui-control">去本周管理</Button>,
          <Button key="close" onClick={dismissReminder} className="ui-control">知道了</Button>,
        ]}
        width={560}
      >
        <div style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)', marginBottom: 12 }}>仅展示与你相关的待关注项 · 每日首次打开提醒一次</div>
        {(reminderData?.groups || []).map((g) => {
          const color = { risk: 'var(--down)', stale: 'var(--downSoft)', action_due: 'var(--downSoft)', cps_alert: 'var(--down)' }[g.type] || 'var(--dim)';
          return (
            <div key={g.type} style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 'var(--fs-4)', fontWeight: 600, marginBottom: 6, color: 'var(--ink)' }}>
                <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: color, marginRight: 8 }} />
                {g.title} <span style={{ color: 'var(--faint)', fontWeight: 400 }}>{g.count}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {g.items.slice(0, 6).map((it) => (
                  // 用 button：原来的 <div onClick> 键盘点不进去（Tab 到不了、回车无效）
                  <button type="button" key={`${g.type}-${it.id}`} onClick={() => { dismissReminder(); navigate(it.link || '/'); }}
                    style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: 0, background: 'var(--sunk)', border: 0, width: '100%', textAlign: 'left', font: 'inherit', color: 'inherit' }}>
                    <span style={{ fontSize: 'var(--fs-4)', color: 'var(--ink)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.name}</span>
                    {g.type === 'stale' && <Tag color="var(--downSoft)" style={{ margin: 0 }}>{it.days} 天未更新</Tag>}
                    {g.type === 'action_due' && <Tag color={it.overdue ? 'var(--down)' : 'var(--downSoft)'} style={{ margin: 0 }}>{it.overdue ? '已逾期' : '临期'}</Tag>}
                    {g.type === 'cps_alert' && <Tag color="var(--down)" style={{ margin: 0 }}>{it.level}</Tag>}
                    {g.type === 'risk' && <Tag color="var(--down)" style={{ margin: 0 }}>风险</Tag>}
                    {it.dept && <span style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)' }}>{it.dept}</span>}
                  </button>
                ))}
                {g.count > 6 && <div style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)', paddingLeft: 10 }}>等 {g.count} 项…</div>}
              </div>
            </div>
          );
        })}
      </SurfaceModal>
    </div>
  );
}

export default AppLayout;
