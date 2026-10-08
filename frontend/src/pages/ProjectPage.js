import SurfaceModal from '../components/ui/SurfaceModal';
import ReportingPeriodPicker from '../components/ui/ReportingPeriodPicker';
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { Card, Row, Col, Button, Modal, Form, Input, InputNumber, Select, DatePicker, message, Tag, Badge, Tabs, Tooltip, Checkbox, Grid, Calendar, Popconfirm, Switch, Space } from 'antd';
import PanelModal from '../components/ui/PanelModal';

import { useSearchParams, useLocation } from 'react-router-dom';
import { api, useAuth } from '../hooks/useAuth';
import useSubmitGuard from '../hooks/useSubmitGuard';
import { fetchAIAnalyze } from '../services/aiService';
import { canUser } from '../permissions/ability';
import dayjs from 'dayjs';
import PageHeader from '../components/ui/PageHeader';
import { getStatusStyle, projectBarTone, notifyFetchError } from '../utils/constants';
import { recoverFromConflict } from '../utils/conflict';
import { undoableDelete, withoutPending } from '../utils/undoableDelete';
import DepartmentSelect from '../components/DepartmentSelect';
import { useDepartments } from '../components/DepartmentSelect';

import ProjectKanban from '../components/ui/ProjectKanban';
import ProjectList from '../components/ui/ProjectList';
import ProjectFilterBar, { LENSES, matchLens } from '../components/ui/ProjectFilterBar';
import AllProjectsModal from '../components/ui/AllProjectsModal';
import TodayUpdateDrawer from '../components/ui/TodayUpdateDrawer';
import LedgerIcon from '../components/ui/LedgerIcon';
import OpportunityPanel from '../components/ui/OpportunityPanel';
import OpportunityLedgerModal from '../components/ui/OpportunityLedgerModal';
import useUnsavedGuard from '../hooks/useUnsavedGuard';
import { confirmDiscard } from '../utils/unsavedGuard';

const { Option } = Select;
const { TextArea } = Input;

const { useBreakpoint } = Grid;

// 草稿键必须按账号隔离（同 utils/seenBadges 的 `${userId}:${key}` 约定）：
// 全局键会让 A 账号未提交的草稿（部门、项目名、风险描述）在 B 账号点「新增项目」时被自动恢复。
const PROJECT_DRAFT_KEY_LEGACY = 'growth_project_draft';
const projectDraftKeyOf = (userId) => `${userId || 'anon'}:growth_project_draft`;

function ProjectPage() {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);   // 首屏默认加载中：false 会让空列表先被渲染成「没有项目」
  const [listError, setListError] = useState(null);
  const [modalVisible, setModalVisible] = useState(false);
  // 编辑已有项目时的未保存改动（新增有 localStorage 草稿兜底，编辑没有）：关闭 / 切页前先确认
  const [editDirty, setEditDirty] = useState(false);
  useEffect(() => { if (modalVisible) setEditDirty(false); }, [modalVisible]);
  // 顶栏「录入」下拉走的是 ?entry=new 深链;此前没有任何页面消费它,
  // 四个入口点了只跳转不开表单,看起来像坏了(2026-08-22 对抗审计 M3)。
  const [entryParams, setEntryParams] = useSearchParams();
  const entryLocation = useLocation();
  const entryHandled = useRef(false);
  useEffect(() => {
    // 先确认地址栏就是本页（r7 M-17）：切页那一帧旧页还在屏幕上，
    // useSearchParams 却已经读到新 URL —— 不校验 pathname 的话，
    // 上一页会抢先消费 entry=new 并把参数摘掉，目标页的表单就永远不弹。
    if (entryLocation.pathname !== '/projects') return;
    if (entryParams.get('entry') !== 'new') {
      // 参数消费后重新待命，同页再次从顶栏录入也要打开表单。
      entryHandled.current = false;
      return;
    }
    if (entryHandled.current) return;
    entryHandled.current = true;
    setEditingRecord(null);
    setModalVisible(true);
    // 必须先挂载弹窗内的 Form 再重置,否则触发 useForm 未连接告警
    setTimeout(() => { try { form.resetFields(); } catch (e) { /* 忽略 */ } }, 0);
    // 用掉即从地址栏摘除,避免刷新/返回时又弹一次
    const next = new URLSearchParams(entryParams);
    next.delete('entry');
    setEntryParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryParams, entryLocation.pathname]);
  const [editingRecord, setEditingRecord] = useState(null);
  useUnsavedGuard(modalVisible && !!editingRecord && editDirty, '这个项目的修改还没保存，离开后会丢失。');
  const [detailRecord, setDetailRecord] = useState(null);
  // 延展机会：手动触发，不自动跑、不进周报（业务方要求保持克制）
  const [oppLoading, setOppLoading] = useState(false);
  const [oppResult, setOppResult] = useState(null);
  // 商机罗盘（外部方向验证工具）；未配置地址时不显示入口
  const [compassUrl, setCompassUrl] = useState(null);
  const [drawerVisible, setDrawerVisible] = useState(false);
  // 方案 §4.4：只有列表与看板两态，且必须互斥渲染
  // 视角 / 视图 / 排序都从地址栏恢复、改动写回地址栏（2026-09-23）：刷新、返回、分享链接都停在同一视图
  const [viewMode, setViewMode] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('view') === 'kanban' ? 'kanban' : 'list'; } catch (e) { return 'list'; }
  });   // list | kanban
  // 支持 ?lens=risk|due|low|doing|done 直达某个视角（主控台风险条、导航角标都用它）
  const [lens, setLens] = useState(() => {
    try {
      const v = new URLSearchParams(window.location.search).get('lens');
      return ['all', 'risk', 'due', 'low', 'doing', 'done'].includes(v) ? v : 'all';
    } catch (e) { return 'all'; }
  });
  const [allVisible, setAllVisible] = useState(false);
  const [sortMode, setSortMode] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('sort') === 'time' ? 'time' : 'priority'; } catch (e) { return 'priority'; }
  }); // priority | time
  const [form] = Form.useForm();
  const { user } = useAuth();
  // 写按钮按权限点判（r7 M-23）。旧写法 isDeptManager = roleLevel<=1，而后端把
  // cps_admin 的 roleLevel 也算作 1 —— CPS 管理员因此看到「新增项目 / 编辑 / 删除 /
  // 今日更新」全套按钮，点了全 403；反过来部门成员有 project.quick_update
  // （后端一直放行），却连「今日更新」入口都看不到。
  const canCreateProject = canUser(user, 'project.create');
  const canUpdateProject = canUser(user, 'project.update');
  const canDeleteProject = canUser(user, 'project.delete');
  const canQuickUpdate = canUser(user, 'project.quick_update');
  const canUseAi = canUser(user, 'ai.use');
  const canAdoptOpp = canUser(user, 'action_item.create');
  const PROJECT_DRAFT_KEY = projectDraftKeyOf(user?.id);
  // 旧版全局键里可能残留别的账号的草稿：本次起不再读它，顺手清掉，别把内容留在共用浏览器里
  useEffect(() => {
    try { localStorage.removeItem(PROJECT_DRAFT_KEY_LEGACY); } catch (e) { /* 隐私模式等：静默 */ }
  }, []);
  const screens = useBreakpoint();
  const isMobile = !screens.md;
  // 就地更新状态
  const [editingProgressId, setEditingProgressId] = useState(null);
  const [editingProgressValue, setEditingProgressValue] = useState(0);
  const [quickUpdateItem, setQuickUpdateItem] = useState(null);
  const [quickWeeklyProgress, setQuickWeeklyProgress] = useState('');
  // 每日更新
  const [todayUpdateVisible, setTodayUpdateVisible] = useState(false);
  const [todayUpdateItem, setTodayUpdateItem] = useState(null);
  // 更新日历
  const [updateLogs, setUpdateLogs] = useState([]);
  // 风险与行动项：以前各占一个独立导航页（且生产库里两张表都是 0 条），
  // 现在收进它们真正属于的地方 —— 具体那一项重点工作。
  const [projRisks, setProjRisks] = useState([]);
  const [projActions, setProjActions] = useState([]);
  const [raLoading, setRaLoading] = useState(false);
  // 风险 / 行动项各自的读取失败（2026-09-23 v1.101.0）：此前 .catch(()=>{}) 吞错，
  // 界面照写「这项工作还没有登记风险」——没有风险台账权限的人会以为项目没有风险。
  const [raError, setRaError] = useState({ risks: null, actions: null });
  // 当前打开的项目：所有异步回调落地前都要对它（搜商机要 20–40 秒，期间换项目的结果不能串过来）
  const activeProjectRef = useRef(null);
  const isActiveProject = (pid) => pid != null && activeProjectRef.current === pid;
  // 商机罗盘：外部信息源市场验证。与「延展机会」不同 —— 那个只读我们自己录的项目文本，
  // 这个读公开媒体/政策公共数据/研究招聘市场代理三类外部源。
  const [compassStatus, setCompassStatus] = useState(null);
  // 商机雷达（一期）：项目商机台账 + 跨项目台账弹层
  const [oppRows, setOppRows] = useState([]);
  const [radarLoading, setRadarLoading] = useState(false);
  // 正在搜商机的项目 id：搜索是按项目的，换到别的项目时按钮不该还转圈
  const [oppSearchingPid, setOppSearchingPid] = useState(null);
  const [oppLastRun, setOppLastRun] = useState(null);
  const [oppStatusInfo, setOppStatusInfo] = useState(null);
  const [oppBusyId, setOppBusyId] = useState(null);
  const [ledgerVisible, setLedgerVisible] = useState(false);
  const [scanTask, setScanTask] = useState(null);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState(null);
  const [logModalVisible, setLogModalVisible] = useState(false);
  const [selectedDateLogs, setSelectedDateLogs] = useState([]);
  const [selectedDate, setSelectedDate] = useState(null);
  const [aiDiagnosisLoading, setAiDiagnosisLoading] = useState(false);
  const [aiDiagnosis, setAiDiagnosis] = useState(null);
  const [aiDiagnosisVisible, setAiDiagnosisVisible] = useState(false);

  const now = new Date();
  const currentQuarter = now.getMonth() < 3 ? 'Q1' : now.getMonth() < 6 ? 'Q2' : now.getMonth() < 9 ? 'Q3' : 'Q4';
  const [filters, setFilters] = useState({ quarter: currentQuarter, year: now.getFullYear() });
  const [searchText, setSearchText] = useState('');
  const { departments } = useDepartments();

  const getNextWeekRange = () => {
    const today = dayjs();
    const dayOfWeek = today.isoWeekday();
    const nextMonday = today.clone().add(8 - dayOfWeek, 'days');
    const nextSunday = nextMonday.clone().add(6, 'days');
    return { start: nextMonday.format('YYYY-MM-DD'), end: nextSunday.format('YYYY-MM-DD') };
  };
  const nextWeek = getNextWeekRange();

  useEffect(() => { fetchData(); }, [filters, sortMode, searchText]);

  // 支持 ?focus=<项目id> 直达详情：本周管理、主控台的时间轴与日历带都靠它跳转。
  // 只在数据到位后触发一次，命中后把参数清掉，避免用户关掉抽屉后刷新又弹开。
  const [searchParams, setSearchParams] = useSearchParams();
  // 写回地址栏：replace，不堆浏览历史；默认值不写，保持地址干净；只在本页时写（切页那一帧不动别人的地址）
  useEffect(() => {
    if (window.location.pathname !== '/projects') return;
    const next = new URLSearchParams(window.location.search);
    const put = (k, v, dflt) => { if (v === dflt) next.delete(k); else next.set(k, v); };
    put('lens', lens, 'all'); put('view', viewMode, 'list'); put('sort', sortMode, 'priority');
    if (next.toString() !== window.location.search.replace(/^\?/, '')) setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lens, viewMode, sortMode]);
  // 反向：人已在本页时点关注中心 / 主控台的「风险项目」（/projects?lens=risk），页面不重挂，要跟着地址切视角
  useEffect(() => {
    if (window.location.pathname !== '/projects') return;
    const v = searchParams.get('lens');
    const want = ['all', 'risk', 'due', 'low', 'doing', 'done'].includes(v) ? v : 'all';
    if (want !== lens) setLens(want);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);
  useEffect(() => {
    const focusId = searchParams.get('focus');
    if (!focusId || !data.length) return;
    const hit = data.find((p) => String(p.id) === String(focusId));
    if (hit) {
      showDetail(hit);
      const next = new URLSearchParams(searchParams);
      next.delete('focus');
      setSearchParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, searchParams]);

  // 视角筛选在客户端做：风险/临期/低进度是派生条件，不是 status 字段，
  // 后端的 status 过滤与它正交，两者并存不冲突。
  const lensed = useMemo(() => data.filter((p) => matchLens(p, lens)), [data, lens]);
  const lensCounts = useMemo(() => LENSES.reduce((acc, l) => {
    acc[l.key] = data.filter((p) => matchLens(p, l.key)).length;
    return acc;
  }, {}), [data]);

  // 今日更新保存后：先就地改好这一行（进度/状态立刻到位），再静默重拉对账；数据回来后给这一行一个保存回执
  const [settledId, setSettledId] = useState(null);
  const settleTimerRef = useRef(null);
  useEffect(() => () => clearTimeout(settleTimerRef.current), []);
  const handleQuickSaved = async (item, patch) => {
    if (item && patch) setData((prev) => prev.map((p) => (p.id === item.id ? { ...p, ...patch } : p)));
    await fetchData();
    if (!item) return;
    setSettledId(item.id);
    clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(() => setSettledId(null), 900);
  };

  // 季度/部门/排序/搜索连着改时，慢的旧响应后到会把上一组条件的项目列在新条件下
  const dataSeq = useRef(0);
  const loadedPeriodKey = useRef(null);
  const fetchData = async () => {
    const seq = ++dataSeq.current;
    setLoading(true);
    const periodKey = `${filters.year}:${filters.quarter}`;
    if (loadedPeriodKey.current !== periodKey) { setData([]); loadedPeriodKey.current = periodKey; }
    try {
      const params = { ...filters };
      if (searchText) params.search = searchText;
      if (sortMode === 'priority') {
        params.sort = 'priority';
      }
      const res = await api.get('/projects', { params });
      if (seq !== dataSeq.current) return;
      if (res.code === 0) { setData(withoutPending(Array.isArray(res.data) ? res.data : [], 'project')); setListError(null); }
    } catch (err) {
      if (seq !== dataSeq.current) return;
      setData([]);
      setListError(notifyFetchError(err, '获取数据失败'));
    } finally {
      if (seq === dataSeq.current) setLoading(false);
    }
  };
  // 可撤销删除到点提交 / 撤销后的刷新要用「那时」最新的筛选，不能用点删除那一刻闭包里的旧 fetchData（2026-09-23 复审）
  const fetchDataRef = useRef(fetchData);
  fetchDataRef.current = fetchData;

  const doSubmit = async (values) => {
    try {
      const isNextWeek = values.type === '下周重点';
      const payload = {
        ...values,
        year: editingRecord?.year || filters.year,
        due_date: values.due_date ? values.due_date.format('YYYY-MM-DD') : (isNextWeek ? nextWeek.end : null),
        action_due_date: values.action_due_date ? values.action_due_date.format('YYYY-MM-DD') : null,
        decision_needed: values.decision_needed || false,
        owner_user_id: values.owner_user_id || user?.id,
        sync_to_monthly: values.sync_to_monthly || false,
        sync_to_achievement: values.sync_to_achievement || false,
      };
      if (editingRecord) {
        payload.updated_at = editingRecord.updated_at;
        await api.put(`/projects/${editingRecord.id}`, payload);
        message.success('已更新');
      } else {
        await api.post('/projects', payload);
        message.success('项目创建成功');
      }
      setModalVisible(false);
      setEditingRecord(null);
      form.resetFields();
      localStorage.removeItem(PROJECT_DRAFT_KEY); // 提交成功清除草稿
      // 承接项目仍保留立项季度；普通编辑不能把当前工作视图切回旧季度。
      // 只有新建或用户明确改变归属季度时才跟随切换。
      if (values.quarter && values.quarter !== filters.quarter && (!editingRecord || values.quarter !== editingRecord.quarter)) {
        message.info(`该项目属于 ${values.quarter}，已为你切换到 ${values.quarter} 查看`);
        setFilters(prev => ({ ...prev, quarter: values.quarter })); // 触发重新拉取
      } else {
        fetchData();
      }
    } catch (err) {
      // 409 = 这条项目已被别人改过。此前只弹一句 toast，弹窗里的 editingRecord.updated_at
      // 还停在打开表单那一刻的旧值，于是用户在弹窗内点几次「确定」就 409 几次，
      // 只能关掉重开、内容全丢（r7 M-22，KpiPage/月度/成果已修，这里补齐）。
      // 取回最新版本号后表单内容保留，用户核对完可直接重存（见 utils/conflict）。
      if (await recoverFromConflict(err, {
        editingRecord, setEditingRecord,
        refetch: () => api.get('/projects', { params: { quarter: editingRecord.quarter, year: editingRecord.year } }),
        notice: '这个项目已被他人修改，已取回最新版本——请核对内容后重新保存',
      })) return;
      notifyFetchError(err, '操作失败');
    }
  };

  // 新增项目是「创建」且服务端没有去重：弹窗确定被双击就建两条一模一样的项目。
  // 提交期间上锁 + 弹窗 confirmLoading。
  const { submit: guardedSubmit, isSubmitting } = useSubmitGuard(doSubmit);
  const handleSubmit = (values) => guardedSubmit(values);

  const handleEdit = (record) => {
    setEditingRecord(record);
    // 字段白名单，防止脏数据导致白屏
    const safeMoment = (v) => {
      if (!v) return undefined;
      const m = dayjs(v);
      return m.isValid() ? m : undefined;
    };
    form.setFieldsValue({
      dept_id: record.dept_id,
      quarter: record.quarter,
      type: record.type,
      name: record.name,
      owner_name: record.owner_name,
      goal: record.goal || '',
      weekly_progress: record.weekly_progress || '',
      next_week_focus: record.next_week_focus || '',
      progress_pct: record.progress_pct ?? 0,
      status: record.status || '进行中',
      due_date: safeMoment(record.due_date),
      risk_desc: record.risk_desc || '',
      priority: record.priority || '中',
      decision_needed: !!record.decision_needed,
      action_due_date: safeMoment(record.action_due_date),
      next_action: record.next_action || '',
      sync_to_monthly: !!record.sync_to_monthly,
      sync_to_achievement: !!record.sync_to_achievement,
    });
    setModalVisible(true);
  };

  // 删除：确认后 8 秒内可撤销（2026-09-23 用户拍板）—— 先从列表拿掉，窗口结束才真正调接口
  const handleDelete = (id) => {
    const row = data.find((x) => x.id === id);
    undoableDelete({
      key: `project:${id}`,
      label: row?.name ? `已删除「${row.name}」` : '已删除项目',
      onHide: () => setData((prev) => prev.filter((x) => x.id !== id)),
      onRestore: () => fetchDataRef.current(),
      commit: () => api.delete(`/projects/${id}`),
      onCommitted: () => fetchDataRef.current(),
    });
  };

  // 弹层预览要拉最近更新；与详情抽屉复用同一个接口，避免两处取数口径不一致
  const fetchProjectLogs = async (id) => {
    try {
      const res = await api.get(`/projects/${id}/update-logs`);
      return res.code === 0 ? (res.data || []) : [];
    } catch (e) {
      return [];
    }
  };

  const showDetail = async (record) => {
    // 换项目：先认领「当前项目」，再清掉上一个项目的轮询与残留数据
    if (activeProjectRef.current !== record.id) stopScanPolling();
    activeProjectRef.current = record.id;
    setDetailRecord(record);
    setOppResult(null);
    setUpdateLogs([]);
    setDrawerVisible(true);
    loadRisksAndActions(record.id);
    loadMarketScan(record.id);
    loadOpportunities(record.id);
    // 拉取更新日志
    try {
      const res = await api.get(`/projects/${record.id}/update-logs`);
      if (res.code === 0 && isActiveProject(record.id)) setUpdateLogs(res.data);
    } catch (err) { /* ignore */ }
  };
  const closeDetail = () => {
    stopScanPolling();
    activeProjectRef.current = null;
    setDrawerVisible(false);
    setDetailRecord(null);
  };

  // ---- 商机雷达 ----
  const loadOpportunities = async (projectId) => {
    setOppRows([]); setOppLastRun(null); setRadarLoading(true);
    try {
      const r = await api.get(`/projects/${projectId}/opportunities`);
      if (r.code === 0 && isActiveProject(projectId)) setOppRows(Array.isArray(r.data) ? r.data : []);
    } catch (e) { /* 无 ai.use 或读不到：页签显示空态即可 */ }
    if (isActiveProject(projectId)) setRadarLoading(false);
  };
  const oppSearching = oppSearchingPid != null && oppSearchingPid === detailRecord?.id;
  const searchOpportunities = async () => {
    if (!detailRecord?.id || oppSearching) return;
    const pid = detailRecord.id;
    const pname = detailRecord.name;
    setOppSearchingPid(pid);
    try {
      const r = await api.post(`/projects/${pid}/opportunities/search`, {});
      if (r.code === 0) {
        // 旧写法比较的是闭包里的 detailRecord（恒等于发起时那个），换了项目照样把 A 的结果写进 B 的抽屉
        const stillHere = isActiveProject(pid);
        if (stillHere) { setOppLastRun(r.data); setOppRows(Array.isArray(r.data?.rows) ? r.data.rows : []); }
        message.success(`${stillHere ? '' : `「${pname}」`}搜到 ${r.data?.created ?? 0} 条新商机${r.data?.skipped ? `，${r.data.skipped} 条重复已合并` : ''}`);
      } else {
        message.error(r.message || '搜索失败');
      }
    } catch (e) {
      // 超时/断连时后端多半已经跑完并落库了（实测 20s 左右）：重拉列表把结果亮出来，别让人以为白点了
      const timedOut = e?.code === 'ECONNABORTED' || /timeout|超时|Network/i.test(String(e?.message || ''));
      if (timedOut && isActiveProject(pid)) {
        message.warning('搜索响应超时，正在重新读取结果…');
        await loadOpportunities(pid);
      } else {
        notifyFetchError(e, '搜索失败');
      }
    }
    setOppSearchingPid((cur) => (cur === pid ? null : cur));
  };
  const updateOpportunity = async (row, payload) => {
    setOppBusyId(row.id);
    try {
      const r = await api.patch(`/opportunities/${row.id}`, payload);
      if (r.code === 0) {
        setOppRows((prev) => prev.map((x) => (x.id === row.id ? { ...x, ...r.data } : x)));
        if (payload.status === 'adopted') { message.success('已生成行动项，见「风险与行动」'); if (activeProjectRef.current != null) loadRisksAndActions(activeProjectRef.current); }
        else message.success('已忽略，原因已记录');
      } else {
        message.error(r.message || '更新失败');
      }
    } catch (e) {
      notifyFetchError(e, '更新失败');
    }
    setOppBusyId(null);
  };

  // 商机罗盘轮询句柄。原来 timer 只是 startMarketScan 里的局部变量：
  //   · 连点两次「开始扫描」就并存两条轮询（每条最长 200 秒），返回值互相覆盖；
  //   · 关抽屉/离开页面都不会停，卸载后回调仍在 setScanTask → React 状态更新警告 + 空跑请求。
  // 收进 ref，开新轮询前先清旧的，抽屉关闭与组件卸载时统一清（r7 低危项）。
  const scanTimerRef = useRef(null);
  const stopScanPolling = () => {
    if (scanTimerRef.current) { clearInterval(scanTimerRef.current); scanTimerRef.current = null; }
  };
  useEffect(() => stopScanPolling, []);

  const loadMarketScan = async (projectId) => {
    setScanTask(null); setScanError(null);
    try {
      const r = await api.get(`/projects/${projectId}/market-scan`);
      if (r.code === 0 && isActiveProject(projectId)) setScanTask(r.data?.never_scanned ? null : (r.data?.task || null));
    } catch (e) { /* 外部依赖，读不到不影响其它页签 */ }
  };

  const startMarketScan = async () => {
    if (!detailRecord?.id) return;
    setScanLoading(true); setScanError(null);
    try {
      const r = await api.post(`/projects/${detailRecord.id}/market-scan`, {});
      if (r.code === 0) {
        setScanTask(r.data?.task || null);
        message.success('已提交到商机罗盘，扫描需要一到几分钟，可稍后回来看');
        // 轮询：罗盘是异步任务，每 10 秒拉一次，最多 20 次（约 3 分半）
        stopScanPolling();                 // 连点两次只留最后一条
        let n = 0;
        const scanProjectId = detailRecord.id;   // 轮询期间抽屉可能换项目，锁住发起时那一个
        scanTimerRef.current = setInterval(async () => {
          n += 1;
          try {
            const g = await api.get(`/projects/${scanProjectId}/market-scan`);
            const t = g.data?.task;
            // 抽屉已换到别的项目：这条轮询的结果不属于当前画面，停掉
            if (!isActiveProject(scanProjectId)) { stopScanPolling(); return; }
            if (t) setScanTask(t);
            const finished = t && ['succeeded', 'completed', 'failed', 'cancelled'].includes(t.status);
            if (finished || n >= 20) stopScanPolling();
          } catch (e) { stopScanPolling(); }
        }, 10000);
      } else {
        setScanError(r.message || '发起失败');
      }
    } catch (e) {
      // axios 拦截器 reject 的是响应体本身，文案在 message 上
      setScanError(e?.message || '发起失败');
    }
    setScanLoading(false);
  };

  // 这两条线并行拉，任一失败不拖累另一条（权限不同：风险台账与行动项是两套 permission）
  const loadRisksAndActions = async (projectId) => {
    setRaLoading(true);
    setProjRisks([]); setProjActions([]);
    setRaError({ risks: null, actions: null });
    const pick = (d) => (Array.isArray(d) ? d : (d?.list || d?.rows || []));
    // 失败要说出来：权限不足（403）与服务出错分开讲，都不能渲染成「没有登记风险」
    const why = (e) => (Number(e?.code ?? e?.status) === 403 || /权限|forbidden/i.test(String(e?.message || ''))
      ? '当前账号没有查看权限' : '没能加载');
    const errs = { risks: null, actions: null };
    await Promise.all([
      api.get(`/risk-register?project_id=${projectId}&pageSize=50`)
        .then((r) => { if (r.code === 0) { if (isActiveProject(projectId)) setProjRisks(pick(r.data)); } else errs.risks = r.message || '没能加载'; })
        .catch((e) => { errs.risks = why(e); }),
      api.get(`/action-items?source_type=project&source_id=${projectId}&pageSize=50`)
        .then((r) => { if (r.code === 0) { if (isActiveProject(projectId)) setProjActions(pick(r.data)); } else errs.actions = r.message || '没能加载'; })
        .catch((e) => { errs.actions = why(e); }),
    ]);
    if (!isActiveProject(projectId)) return;
    setRaError(errs);
    setRaLoading(false);
  };

  useEffect(() => {
    if (!canUseAi) return;
    api.get('/opportunities/status').then((r) => { if (r.code === 0) setOppStatusInfo(r.data); }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canUseAi]);

  useEffect(() => {
    api.get('/config/integrations')
      .then(r => { if (r.code === 0) setCompassUrl(r.data?.compass_url || null); })
      .catch(() => {});
    // 罗盘接没接通只查一次：界面要如实说明「未配置」还是「连不上」，不能默默什么都不显示
    api.get('/compass/status')
      .then(r => { if (r.code === 0) setCompassStatus(r.data); })
      .catch(() => {});
  }, []);

  // 去商机罗盘验证市场方向。
  // 只对「探索/拓新」类项目开放：罗盘的六维是「战区 × 生意假设」口径，回答"要不要进这个市场"，
  // 对已在执行的具体合作（如某厂商预装）只会返回宏观读数，看着权威但没有信息量。
  const canVerifyDirection = (r) => !!r && ['新客拓展', '其他'].includes(r.type) && r.status !== '完成';

  const handleCompass = async (record) => {
    if (!compassUrl || !record) return;
    const hypothesis = [record.goal, record.name].filter(Boolean)[0] || record.name;
    try {
      await navigator.clipboard.writeText(hypothesis);
      message.success('业务假设已复制，在罗盘里粘贴即可开始推演');
    } catch (e) {
      message.info('请在罗盘里手动填写业务假设');
    }
    window.open(compassUrl, '_blank', 'noopener');
  };

  const handleOpportunities = async (record) => {
    if (!record?.id) return;
    setOppLoading(true);
    setOppResult(null);
    try {
      const res = await api.post(`/projects/${record.id}/opportunities`, {});
      if (res.code === 0) {
        setOppResult(res.data);
        if (res.data?.insufficient) message.info(res.data.note || '当前信息不足以给出延展建议');
      } else {
        message.error(res.message || '分析失败');
      }
    } catch (e) {
      message.error('分析失败，请稍后重试');
    } finally {
      setOppLoading(false);
    }
  };

  const handleAiDiagnosis = async (record) => {
    setAiDiagnosisLoading(true);
    try {
      const res = await fetchAIAnalyze({
        actionKey: 'diagnose_project',
        currentPage: 'project_detail',
        currentObject: { projectId: record.id }
      });
      if (res.code === 0) {
        setAiDiagnosis(res.data);
        setAiDiagnosisVisible(true);
      } else {
        message.error(res.message || 'AI 诊断失败');
      }
    } catch (err) {
      notifyFetchError(err, 'AI 诊断失败');
    } finally {
      setAiDiagnosisLoading(false);
    }
  };

  // 进度条点击就地更新
  const handleProgressClick = (item) => {
    // 就地改进度走的是 /projects/:id/quick-update，门槛是 project.quick_update
    if (!canQuickUpdate) return;
    setEditingProgressId(item.id);
    setEditingProgressValue(item.progress_pct);
  };

  const handleProgressSave = async (id) => {
    try {
      const item = data.find(i => i.id === id);
      await api.put(`/projects/${id}/quick-update`, { progress_pct: editingProgressValue, updated_at: item?.updated_at });
      message.success('进度更新成功');
      setEditingProgressId(null);
      fetchData();
    } catch (err) {
      // 409 同样要把本地行刷新掉，否则重试拿的还是那个过期的 updated_at（r7 M-22）
      if (err?.__status === 409) {
        fetchData();
        message.error('这个项目已被他人修改，列表已刷新——请重新输入进度');
        return;
      }
      notifyFetchError(err, '更新失败');
    }
  };

  // 快速更新本周进展
  // 打开"每日更新"
  const openTodayUpdate = (item) => {
    setTodayUpdateItem(item);
    setTodayUpdateVisible(true);
  };

  // ===== 卡片视图 — 统一展示本周+下周 =====
  // ===== 表格视图 =====
  return (
    <div className={["app-page", 'ui-page-project'].filter(Boolean).join(' ')}>
      <PageHeader help="projects"
        title="重点工作"
        subtitle={`${filters.year} ${filters.quarter} 项目台账 · 往季未结束项目自动承接，状态为当前而非季度末快照`}
        extra={[
          <ReportingPeriodPicker key="period" year={filters.year} quarter={filters.quarter} onChange={patch => setFilters(prev => ({ ...prev, ...patch }))} />,
          <Select key="sort" value={sortMode} onChange={(v) => setSortMode(v)} style={{ width: 120 }} className="ui-field">
            <Option value="priority">管理优先级</Option>
            <Option value="time">更新时间</Option>
          </Select>,
          canUseAi && (
            <Button key="opps" icon={<LedgerIcon name="intel" />} onClick={() => setLedgerVisible(true)} className="ui-control">商机</Button>
          ),
          <Button key="ai_risk" icon={<LedgerIcon name="agent" />} onClick={() => window.__aiAssistant?.openDrawer('risk_closure')} className="ui-control">AI 风险</Button>,
          canCreateProject && (
            <Button key="add" type="primary" icon={<LedgerIcon name="plus" />} onClick={() => {
              setEditingRecord(null);
              form.resetFields();
              // 恢复草稿
              try {
                const saved = localStorage.getItem(PROJECT_DRAFT_KEY);
                if (saved) {
                  const draft = JSON.parse(saved);
                  const safeMoment = (v) => {
                    if (!v) return undefined;
                    const m = dayjs(v);
                    return m.isValid() ? m : undefined;
                  };
                  form.setFieldsValue({
                    ...draft,
                    due_date: safeMoment(draft.due_date),
                    action_due_date: safeMoment(draft.action_due_date),
                  });
                  message.info('已恢复上次未提交的草稿', 2);
                }
              } catch (e) { /* 草稿损坏则忽略 */ }
              setModalVisible(true);
            }} className="ui-control">
              新增项目
            </Button>
          ),
        ]}
      />

      {/* 筛选行（方案 §4.4；2026-09-04 去堆叠）：六个视角 + 部门/搜索 + 列表/看板 + 全部项目，一行装完。
          原来部门/搜索单开一行，列表上方叠着页头、视角行、筛选行三层。粘顶：滚到深处视角仍在手边。 */}
      <ProjectFilterBar
        lens={lens}
        onLens={setLens}
        counts={lensCounts}
        view={viewMode}
        onView={setViewMode}
        total={data.length}
        onOpenAll={() => setAllVisible(true)}
      >
        <Select
          placeholder="全部部门"
          value={filters.dept_id}
          onChange={(v) => setFilters({ ...filters, dept_id: v })}
          style={{ width: 132 }}
          allowClear
          size="small"
         className="ui-field">
          {(departments || []).map(d => <Option key={d.id} value={d.id}>{d.name}</Option>)}
        </Select>
        <Input.Search
          placeholder="搜索项目 / 负责人"
          allowClear
          size="small"
          onSearch={(v) => setSearchText(v)}
          onChange={(e) => { if (!e.target.value) setSearchText(''); }}
          style={{ width: 200 }}
        />
      </ProjectFilterBar>

      {/* 列表与看板互斥渲染：换视图时整块 120ms 淡入；换视角不再重挂 —— 列表保持挂载，
          还在的行滑到新位置、新行落定（ProjectList 的 FLIP，2026-09-23 动效 ⑥） */}
      <div className="dl-fade" key={viewMode}>
        {viewMode === 'kanban' ? (
          <ProjectKanban items={lensed} onSelect={showDetail} />
        ) : (
          <ProjectList
            loading={loading}
            error={listError}
            onRetry={fetchData}
            items={lensed}
            selectedId={detailRecord?.id}
            settledId={settledId}
            onSelect={showDetail}
            onToday={canQuickUpdate ? openTodayUpdate : undefined}
          />
        )}
      </div>

      {/* 全部项目弹层（方案 §4.4）：全量视图，不受上方视角筛选影响 */}
      <AllProjectsModal
        open={allVisible}
        onClose={() => setAllVisible(false)}
        items={data}
        logsOf={fetchProjectLogs}
        onOpenDetail={showDetail}
        onToday={canQuickUpdate ? openTodayUpdate : undefined}
      />

      <OpportunityLedgerModal
        open={ledgerVisible}
        onClose={() => setLedgerVisible(false)}
        onOpenProject={(p) => { setLedgerVisible(false); const rec = data.find((x) => x.id === p.id) || p; if (rec?.id) showDetail(rec); }}
      />

      {/* 详情抽屉 */}
      <PanelModal
        title={detailRecord?.name || '项目详情'}
        open={drawerVisible}
        onClose={closeDetail}
        width={560}
        extra={detailRecord ? (
          <Space>
            <Button icon={<LedgerIcon name="agent" />} loading={aiDiagnosisLoading} onClick={() => handleAiDiagnosis(detailRecord)} className="ui-control">AI 诊断</Button>
            <Tooltip title="基于本项目已录入的信息，分析可延展的业务机会">
              <Button icon={<LedgerIcon name="bulb" />} loading={oppLoading} onClick={() => handleOpportunities(detailRecord)} className="ui-control">延展机会</Button>
            </Tooltip>
            {canUseAi && (
              <Tooltip title="合并联网检索、商机罗盘与延展机会，搜这项工作的商机线索并落进台账">
                <Button icon={<LedgerIcon name="search" />} loading={oppSearching} onClick={searchOpportunities} className="ui-control">搜商机</Button>
              </Tooltip>
            )}
            {compassUrl && canVerifyDirection(detailRecord) && (
              <Tooltip title="用商机罗盘验证这个方向的市场大盘（外部工具，仅适用于方向未定的拓新项目）">
                <Button icon={<LedgerIcon name="compass" />} onClick={() => handleCompass(detailRecord)} className="ui-control">方向验证</Button>
              </Tooltip>
            )}
            {canQuickUpdate && (
              <Button icon={<LedgerIcon name="form" />} onClick={() => { setDrawerVisible(false); openTodayUpdate(detailRecord); }} className="ui-control">今日更新</Button>
            )}
            {canUpdateProject && <Button type="primary" icon={<LedgerIcon name="edit" />} onClick={() => { setDrawerVisible(false); handleEdit(detailRecord); }} className="ui-control">编辑</Button>}
            {/* 删除入口原本在卡片/表格行上；列表单行化后那两个视图不再渲染，抽屉成为唯一入口 */}
            {canDeleteProject && (
              <Popconfirm title="确定删除该项目？" okText="删除" okType="danger"
                onConfirm={() => { setDrawerVisible(false); handleDelete(detailRecord.id); }}>
                <Button danger icon={<LedgerIcon name="trash" />} className="ui-control">删除</Button>
              </Popconfirm>
            )}
          </Space>
        ) : null}
      >
        {detailRecord && (
          <Tabs
            items={[
              {
                key: 'info',
                label: '项目信息',
                children: (
                  <div>
                    {oppResult && (
                      <div style={{ marginBottom: 20, padding: 14, background: 'var(--sunk, var(--sunk))', borderRadius: 0, border: '1px solid var(--line, var(--line))' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                          <span style={{ fontWeight: 600, fontSize: 'var(--fs-4)' }}>延展机会</span>
                          <span style={{ fontSize: 'var(--fs-5)', color: 'var(--faint, var(--dim))' }}>
                            AI 基于本项目信息生成 · 仅供参考，需人工判断
                          </span>
                        </div>
                        {oppResult.insufficient && !oppResult.opportunities?.length ? (
                          <div style={{ fontSize: 'var(--fs-4)', color: 'var(--faint, var(--dim))' }}>{oppResult.note}</div>
                        ) : (
                          (oppResult.opportunities || []).map((o, i) => (
                            <div key={i} style={{ padding: '10px 0', borderTop: i ? '1px solid var(--line, var(--line))' : 'none' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                                <Tag color={o.confidence === 'high' ? 'var(--up)' : o.confidence === 'medium' ? 'var(--graphite)' : 'var(--mute)'} style={{ margin: 0 }}>
                                  {o.confidence === 'high' ? '依据充分' : o.confidence === 'medium' ? '方向成立' : '仅为线索'}
                                </Tag>
                                <span style={{ fontWeight: 600, fontSize: 'var(--fs-4)' }}>{o.title}</span>
                              </div>
                              <div style={{ fontSize: 'var(--fs-4)', color: 'var(--dim, var(--dim))', lineHeight: 1.7 }}>{o.rationale}</div>
                              {o.action && <div style={{ fontSize: 'var(--fs-4)', marginTop: 4 }}><b>建议动作：</b>{o.action}</div>}
                            </div>
                          ))
                        )}
                      </div>
                    )}
                    {/* 头部：状态 + 归属 + 状态标记，一行读完 */}
                    <div className="pd-top">
                      <span className="pd-status">
                        <i style={{ background: getStatusStyle(detailRecord.status).dot }} />
                        {detailRecord.status}
                      </span>
                      <span style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>
                        {detailRecord.owner_name || '未指派'}
                        {detailRecord.Department?.name ? ` · ${detailRecord.Department.name}` : ''}
                      </span>
                      {detailRecord.is_risk && <span className="pd-flag" style={{ color: 'var(--down)' }}>风险</span>}
                      {detailRecord.is_due_soon && <span className="pd-flag" style={{ color: 'var(--downSoftText)' }}>临期</span>}
                      {detailRecord.severe_warning && <span className="pd-flag" style={{ color: 'var(--down)' }}>严重预警</span>}
                      {detailRecord.decision_needed && <span className="pd-flag" style={{ color: 'var(--downSoftText)' }}>需决策</span>}
                    </div>

                    {/* 进度条与列表同一套语言：条上带时间进度刻度，不用另学一遍 */}
                    {(() => {
                      const pct = Math.max(0, Math.min(100, Number(detailRecord.progress_pct) || 0));
                      const tp = Number.isFinite(Number(detailRecord.time_progress)) ? Number(detailRecord.time_progress) : null;
                      const color = `var(--${projectBarTone(detailRecord)})`;
                      return (
                        <>
                          <div className="pd-bar">
                            <i style={{ width: `${pct}%`, background: color }} />
                            {tp != null && tp > 0 && tp < 100 && detailRecord.status !== '完成'
                              ? <u style={{ left: `${Math.min(100, tp)}%` }} /> : null}
                          </div>
                          <div className="pd-scale">
                            <b>{pct}%</b>
                            <span>{tp != null ? `时间进度 ${Math.round(tp)}%` : ''}</span>
                          </div>
                        </>
                      );
                    })()}

                    {/* 事实压成一行：以前这四条各占一个表格格子，标签比值还长 */}
                    <div className="pd-facts">
                      <span>类型<b>{detailRecord.type || '—'}</b></span>
                      <span>优先级<b>{detailRecord.priority || '中'}</b></span>
                      <span>到期<b>{detailRecord.due_date || '—'}</b>
                        {detailRecord.days_until_due != null && (
                          <b className={detailRecord.days_until_due < 0 ? 'pd-over' : ''}>
                            {detailRecord.days_until_due < 0 ? `（逾期 ${Math.abs(detailRecord.days_until_due)} 天）`
                              : detailRecord.days_until_due === 0 ? '（今天）' : `（还剩 ${detailRecord.days_until_due} 天）`}
                          </b>
                        )}
                      </span>
                      <span>上次更新<b>{detailRecord.updated_at ? dayjs(detailRecord.updated_at).fromNow() : '—'}</b></span>
                    </div>

                    {/* 正文各占一节：这几段本来就是段落，塞进表格才要竖排换行 */}
                    <div className="pd-sec">
                      <h4>工作目标</h4>
                      <p className={detailRecord.goal ? '' : 'pd-none'}>{detailRecord.goal || '未填写'}</p>
                    </div>
                    <div className="pd-sec">
                      <h4>{detailRecord.type === '下周重点' ? '计划 / 进展' : '本周进展'}
                        {detailRecord.updated_at && <em>{dayjs(detailRecord.updated_at).fromNow()}</em>}
                      </h4>
                      <p className={detailRecord.weekly_progress ? '' : 'pd-none'}>{detailRecord.weekly_progress || '尚无进展记录'}</p>
                    </div>
                    <div className="pd-sec">
                      <h4>下周重点</h4>
                      <p className={detailRecord.next_week_focus ? '' : 'pd-none'}>{detailRecord.next_week_focus || '未填写'}</p>
                    </div>
                    {(detailRecord.next_action || detailRecord.block_reason) && (
                      <div className="pd-sec">
                        <h4>{detailRecord.next_action ? '下一步' : '待解决'}</h4>
                        <p>{detailRecord.next_action || detailRecord.block_reason}</p>
                      </div>
                    )}
                    <div className="pd-sec pd-sec-risk">
                      <h4>风险与问题</h4>
                      <p className={detailRecord.risk_desc ? '' : 'pd-none'}>{detailRecord.risk_desc || '无'}</p>
                    </div>
                  </div>
                )
              },
              {
                key: 'ra',
                label: `风险与行动${(projRisks.length + projActions.length) > 0 ? ` (${projRisks.length + projActions.length})` : ''}`,
                children: (
                  <div>
                    {raLoading && <div className="pd-ra-empty">读取中…</div>}
                    {!raLoading && (raError.risks || raError.actions) && (
                      <div className="pd-ra-empty pd-ra-error" role="status">
                        {raError.risks && <>风险登记{raError.risks}，不代表没有风险。<br /></>}
                        {raError.actions && <>行动项{raError.actions}，不代表没有待办。<br /></>}
                        <button type="button" className="link-btn" onClick={() => loadRisksAndActions(detailRecord.id)}>重新读取</button>
                      </div>
                    )}
                    {!raLoading && !raError.risks && !raError.actions && projRisks.length === 0 && projActions.length === 0 && (
                      <div className="pd-ra-empty">
                        这项工作还没有登记风险，也没有待办行动项。<br />
                        用「今日更新」填写风险与问题时勾选「同时登记到风险台账」，这里就会出现。
                      </div>
                    )}
                    {projRisks.length > 0 && (
                      <div className="pd-sec">
                        <h4>风险登记 {projRisks.length} 条</h4>
                        {projRisks.map((rk) => (
                          <div className="pd-ra-item" key={`r${rk.id}`}>
                            <div className="pd-ra-h">
                              <span className="pd-ra-lv" style={{
                                color: rk.risk_level === 'high' ? 'var(--down)'
                                  : rk.risk_level === 'medium' ? 'var(--downSoft)' : 'var(--mute)',
                              }}>
                                {rk.risk_level === 'high' ? '高' : rk.risk_level === 'medium' ? '中' : '低'}
                              </span>
                              <b>{rk.title}</b>
                              <span style={{ fontSize: 'var(--fs-6)', color: rk.status === 'closed' ? 'var(--faint)' : 'var(--down)' }}>
                                {rk.status === 'closed' ? '已关闭' : rk.status === 'mitigating' ? '处置中' : '未处理'}
                              </span>
                            </div>
                            {rk.description && <div className="pd-ra-desc">{rk.description}</div>}
                            <div className="pd-ra-meta">
                              {rk.detected_by === 'ai' ? 'AI 识别' : '人工登记'}
                              {rk.created_at ? ` · ${dayjs(rk.created_at).fromNow()}` : ''}
                              {rk.mitigation_plan ? ` · 处置：${rk.mitigation_plan}` : ''}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    {projActions.length > 0 && (
                      <div className="pd-sec">
                        <h4>行动项 {projActions.length} 条</h4>
                        {projActions.map((ai) => (
                          <div className="pd-ra-item" key={`a${ai.id}`}>
                            <div className="pd-ra-h">
                              <span className="pd-ra-lv" style={{
                                color: ai.priority === 'high' ? 'var(--down)'
                                  : ai.priority === 'medium' ? 'var(--downSoft)' : 'var(--mute)',
                              }}>
                                {ai.priority === 'high' ? '高' : ai.priority === 'medium' ? '中' : '低'}
                              </span>
                              <b>{ai.title}</b>
                              <span style={{ fontSize: 'var(--fs-6)', color: ai.status === 'done' ? 'var(--up)' : 'var(--dim)' }}>
                                {ai.status === 'done' ? '已完成' : ai.status === 'doing' ? '进行中' : '待开始'}
                              </span>
                            </div>
                            {ai.description && <div className="pd-ra-desc">{ai.description}</div>}
                            <div className="pd-ra-meta">
                              {ai.owner_name || ai.Owner?.name || '未指派'}
                              {ai.due_date ? ` · 截止 ${ai.due_date}` : ' · 无截止日'}
                              {ai.created_by_ai ? ' · AI 建议' : ''}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ),
              },
              {
                key: 'market',
                label: `商机${oppRows.filter((r) => r.status === 'new' || r.status === 'seen').length ? ` (${oppRows.filter((r) => r.status === 'new' || r.status === 'seen').length})` : ''}`,
                children: (
                  <div>
                    <OpportunityPanel
                      rows={oppRows} loading={radarLoading} searching={oppSearching} statusInfo={oppStatusInfo} lastRun={oppLastRun}
                      canSearch={canUseAi} canAdopt={canAdoptOpp} busyId={oppBusyId}
                      onSearch={searchOpportunities}
                      onAdopt={(row) => updateOpportunity(row, { status: 'adopted' })}
                      onIgnore={(row, reason) => updateOpportunity(row, { status: 'ignored', ignore_reason: reason })}
                    />
                    <details className="pd-collapse">
                    <summary>方向验证（商机罗盘）</summary>
                    <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', lineHeight: 1.75, margin: '10px 0 14px' }}>
                      把这项工作的目标当作一句业务假设，交给<b>商机罗盘</b>去公开媒体、政策与公共数据、
                      研究招聘与市场代理三类外部信息源做多源扫描，给出带出处的六维读数。
                      <br />
                      <span style={{ color: 'var(--faint)' }}>
                        和左边的「延展机会」不同：那个只读我们自己录进来的项目信息，回答「手上的资产还能往哪儿延展」；
                        这个读外部公开信息，回答「这个方向的市场大盘值不值得进」。
                      </span>
                    </div>

                    {/* 接通状态如实说明：未配置 / 连不上 / 就绪，三种情况文案不同 */}
                    {compassStatus && !compassStatus.reachable && (
                      <div className="pd-ra-empty" style={{ textAlign: 'left', color: 'var(--down)' }}>
                        连不上商机罗盘（{compassStatus.url || '未配置地址'}）：{compassStatus.error || '未知原因'}
                      </div>
                    )}
                    {compassStatus?.reachable && !compassStatus.has_credentials && (
                      <div className="pd-ra-empty" style={{ textAlign: 'left' }}>
                        商机罗盘已连通（契约 {compassStatus.contract_version}），但还没有服务账号。<br />
                        请在 <b>{compassStatus.url}</b> 注册一个账号，再把它填进后端 .env 的
                        <b> COMPASS_USER</b> / <b>COMPASS_PASSWORD</b>，本页即可直接发起扫描。<br />
                        <span style={{ color: 'var(--faint)' }}>
                          在此之前可以点下面的「打开罗盘」手动推演——业务假设会自动复制到剪贴板。
                        </span>
                      </div>
                    )}

                    {compassStatus?.ready && !scanTask && (
                      <div className="pd-ra-empty" style={{ textAlign: 'left' }}>
                        这项工作还没有做过市场验证。点下面「开始扫描」发起一次（会消耗罗盘的检索配额，请按需使用）。
                      </div>
                    )}

                    {scanError && (
                      <div className="pd-ra-empty" style={{ textAlign: 'left', color: 'var(--down)' }}>{scanError}</div>
                    )}

                    {scanTask && (() => {
                      const a = scanTask.analysis || null;
                      const running = !['completed', 'succeeded', 'failed', 'cancelled'].includes(scanTask.status);
                      // 分数越高越好：高分用达成红，低分用风险绿，与全站语义一致
                      const scoreColor = (v) => (v == null ? 'var(--faint)'
                        : v >= 65 ? 'var(--up)' : v >= 45 ? 'var(--upSoft)' : 'var(--down)');
                      return (
                        <div>
                          {running && (
                            <div className="pd-sec">
                              <h4>扫描进行中<em>{scanTask.stage || ''}</em></h4>
                              <div className="pd-bar">
                                <i style={{ width: `${Math.min(100, Number(scanTask.progress) || 0)}%`, background: 'var(--upSoft)' }} />
                              </div>
                              <div className="pd-scale"><b>{Math.round(Number(scanTask.progress) || 0)}%</b>
                                <span>扫描通常需要一到几分钟，可以先去做别的</span></div>
                            </div>
                          )}
                          {scanTask.status === 'failed' && (
                            <div className="pd-ra-empty" style={{ textAlign: 'left', color: 'var(--down)' }}>
                              扫描失败：{scanTask.error?.message || scanTask.error || '未知原因'}
                            </div>
                          )}

                          {/* 结论先行：七维读数和 30 条证据都是支撑，第一眼要回答的是"到底行不行" */}
                          {a?.briefing && (
                            <div className="mk-verdict">
                              <div className="mk-vhead">
                                <h5>{a.briefing.headline}</h5>
                                <span className="mk-score" style={{ color: scoreColor(a.score) }}>{a.score}</span>
                                <span className="mk-conf">分 · 置信 {a.confidence || '—'}</span>
                              </div>
                              {a.briefing.summary && <p>{a.briefing.summary}</p>}
                              <div className="mk-next">
                                {a.briefing.lookAt && <div><b>重点看</b><span>{a.briefing.lookAt}</span></div>}
                                {a.briefing.nextStep && <div><b>下一步</b><span>{a.briefing.nextStep}</span></div>}
                              </div>
                            </div>
                          )}

                          {(a?.scoreDimensions || []).length > 0 && (
                            <div className="pd-sec">
                              <h4>维度读数</h4>
                              {a.coverage && (
                                <div className="mk-cov">
                                  {a.coverage.total} 个维度取到 {a.coverage.measured} 个 · 权重覆盖 {a.coverage.weightCovered}%
                                  {(a.coverage.missing || []).length > 0
                                    ? ` · 未取到：${a.coverage.missing.map((m) => m.label).join('、')}` : ''}
                                  {a.dataMode ? ` · 数据模式 ${a.dataMode}` : ''}
                                </div>
                              )}
                              {a.scoreDimensions.map((d, i) => (
                                <div className="mk-dim" key={i}>
                                  <span className="mk-dname">{d.name}</span>
                                  {/* 没测到的维度写「未取到」，不画成 0 分 —— 那是两回事 */}
                                  {d.value == null ? (
                                    <span className="mk-dnone">未取到读数</span>
                                  ) : (
                                    <>
                                      <span className="mk-dtrack">
                                        <i style={{ width: `${Math.max(0, Math.min(100, d.value))}%`, background: scoreColor(d.value) }} />
                                      </span>
                                      <span className="mk-dval" style={{ color: scoreColor(d.value) }}>{Math.round(d.value)}</span>
                                    </>
                                  )}
                                  <span className="mk-dw">{d.weight != null ? `权重 ${Math.round(d.weight * 100)}%` : ''}</span>
                                  {d.reason && <span className="mk-dreason">{d.reason}</span>}
                                  {(d.gaps || []).length > 0 && (
                                    <span className="mk-dgap">缺口：{d.gaps.slice(0, 2).join('；')}</span>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}

                          {(a?.evidence || []).length > 0 && (
                            <div className="pd-sec">
                              <h4>证据
                                <em>{a.evidence.length} 条
                                  {a.sourceStats ? ` · ${a.sourceStats.connected}/${a.sourceStats.categories} 类信息源接通` : ''}
                                </em>
                              </h4>
                              {a.evidence.slice(0, 8).map((e) => (
                                // 证据链接来自外部罗盘，原样透传：只放行 http(s)，其余协议（javascript: 等）不给链接
                                <a className="mk-ev" key={e.id} href={/^https?:\/\//i.test(String(e.url || '')) ? e.url : undefined}
                                  target="_blank" rel="noopener noreferrer">
                                  <span className="mk-ev-t">{e.title}</span>
                                  <span className="mk-ev-m">
                                    {e.publisher || ''}{e.sourceType ? ` · ${e.sourceType}` : ''}
                                    {e.publishedAt ? ` · ${String(e.publishedAt).slice(0, 10)}` : ''}
                                  </span>
                                </a>
                              ))}
                              {a.evidence.length > 8 && (
                                <div className="mk-cov" style={{ marginTop: 8 }}>
                                  另有 {a.evidence.length - 8} 条证据，完整报告请到罗盘查看
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    <div className="pd-ra-add" style={{ display: 'flex', gap: 8 }}>
                      {compassStatus?.ready && (
                        <Button type="primary" loading={scanLoading} icon={<LedgerIcon name="compass" />}
                          onClick={startMarketScan} className="ui-control">
                          {scanTask ? '重新扫描' : '开始扫描'}
                        </Button>
                      )}
                      {compassUrl && (
                        <Button icon={<LedgerIcon name="compass" />} onClick={() => handleCompass(detailRecord)} className="ui-control">打开罗盘</Button>
                      )}
                    </div>
                    </details>
                  </div>
                ),
              },
              {
                key: 'calendar',
                label: `更新日历${updateLogs.length > 0 ? ` (${updateLogs.length})` : ''}`,
                children: (
                  <div>
                    <Calendar
                      fullscreen={false}
                      dateCellRender={(date) => {
                        const dateStr = date.format('YYYY-MM-DD');
                        const hasLog = updateLogs.some(l => l.update_date === dateStr);
                        return hasLog ? <Badge dot color="var(--up)" style={{ position: 'absolute', top: 4, right: 4 }} /> : null;
                      }}
                      onSelect={(date) => {
                        const dateStr = date.format('YYYY-MM-DD');
                        const logs = updateLogs.filter(l => l.update_date === dateStr);
                        if (logs.length > 0) {
                          setSelectedDate(dateStr);
                          setSelectedDateLogs(logs);
                          setLogModalVisible(true);
                        }
                      }}
                    />
                  </div>
                )
              }
            ]}
           className="ui-tabs"/>
        )}
      </PanelModal>

      <SurfaceModal
        title="项目 AI 诊断"
        open={aiDiagnosisVisible}
        onCancel={() => setAiDiagnosisVisible(false)}
        footer={<Button type="primary" onClick={() => setAiDiagnosisVisible(false)} className="ui-control">关闭</Button>}
        width={720}
      >
        <div style={{ color: 'var(--dim)', marginBottom: 12 }}>以下为只读建议，不会自动修改项目或创建待办。</div>
        <Card size="small" style={{ marginBottom: 12 }} className="ui-card">
          <div style={{ fontWeight: 700, marginBottom: 8 }}>{aiDiagnosis?.headline || '暂无诊断'}</div>
          {aiDiagnosis?.rawAnalysis?.diagnosis_summary && <div>{aiDiagnosis.rawAnalysis.diagnosis_summary}</div>}
        </Card>
        {(aiDiagnosis?.cards || []).map(card => (
          <Card key={card.id || card.title} size="small" title={card.title} style={{ marginBottom: 12 }} className="ui-card">
            <div style={{ whiteSpace: 'pre-wrap' }}>{card.description}</div>
            {(card.meta?.meeting_questions || []).length > 0 && <div style={{ marginTop: 8, color: 'var(--up)' }}>追问：{card.meta.meeting_questions.join('；')}</div>}
          </Card>
        ))}
        {(aiDiagnosis?.suggestedActions || []).length > 0 && (
          <Card size="small" title="可确认生成的建议" className="ui-card">
            {aiDiagnosis.suggestedActions.map(action => (
              <div key={action.key} style={{ marginBottom: 8 }}>
                <Tag>需确认</Tag>{action.label}
              </div>
            ))}
          </Card>
        )}
      </SurfaceModal>

      {/* 编辑弹窗 */}
      <SurfaceModal
        title={editingRecord ? '编辑项目' : '新增项目'}
        open={modalVisible}
        onOk={() => form.submit()}
        confirmLoading={isSubmitting}
        onCancel={() => {
          const values = form.getFieldsValue();
          const hasContent = values.name || values.goal || values.weekly_progress || values.owner_name;
          if (hasContent && !editingRecord) {
            // 新增模式有内容，保存草稿并确认关闭
            Modal.confirm({
              title: '确认关闭？',
              content: '当前填写内容将保存为草稿，下次新增时自动恢复',
              okText: '关闭',
              cancelText: '继续填写',
              onOk: () => {
                // 保存草稿（日期转字符串）
                const draft = { ...values };
                if (draft.due_date && dayjs.isDayjs(draft.due_date)) draft.due_date = draft.due_date.format('YYYY-MM-DD');
                if (draft.action_due_date && dayjs.isDayjs(draft.action_due_date)) draft.action_due_date = draft.action_due_date.format('YYYY-MM-DD');
                localStorage.setItem(PROJECT_DRAFT_KEY, JSON.stringify(draft));
                setModalVisible(false);
                setEditingRecord(null);
              },
            });
          } else if (editingRecord && editDirty) {
            confirmDiscard({ content: '这个项目的修改还没保存，关闭后会丢失。' }).then((leave) => {
              if (!leave) return;
              setModalVisible(false);
              setEditingRecord(null);
            });
          } else {
            setModalVisible(false);
            setEditingRecord(null);
          }
        }}
        maskClosable={false}
        width={700}
      >
        <Form form={form} onFinish={handleSubmit} layout="vertical"
          onValuesChange={(_, allValues) => {
            if (editingRecord) setEditDirty(true);
            // 新增模式下自动保存草稿
            if (!editingRecord) {
              try {
                const draft = { ...allValues };
                if (draft.due_date && dayjs.isDayjs(draft.due_date)) draft.due_date = draft.due_date.format('YYYY-MM-DD');
                if (draft.action_due_date && dayjs.isDayjs(draft.action_due_date)) draft.action_due_date = draft.action_due_date.format('YYYY-MM-DD');
                localStorage.setItem(PROJECT_DRAFT_KEY, JSON.stringify(draft));
              } catch (e) { /* ignore */ }
            }
          }}
         className="ui-form">
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="dept_id" label="部门" rules={[{ required: true }]} initialValue={1}>
                <DepartmentSelect />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="quarter" label="所属季度" rules={[{ required: true }]} initialValue={currentQuarter}>
                <Select className="ui-field"><Option value="Q1">Q1</Option><Option value="Q2">Q2</Option><Option value="Q3">Q3</Option><Option value="Q4">Q4</Option></Select>
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="type" label="项目类型" rules={[{ required: true }]}>
            <Select placeholder="选择类型" className="ui-field">
              <Option value="新客拓展">新客拓展</Option>
              <Option value="渠道合作">渠道合作</Option>
              <Option value="产品迭代">产品迭代</Option>
              <Option value="运营优化">运营优化</Option>
              <Option value="下周重点">下周重点</Option>
              <Option value="其他">其他</Option>
            </Select>
          </Form.Item>
          <Form.Item name="name" label="项目名称" rules={[{ required: true }]}>
            <Input placeholder="项目/工作名称"  className="ui-field"/>
          </Form.Item>
          <Form.Item name="owner_name" label="负责人" rules={[{ required: true }]}>
            <Input  className="ui-field"/>
          </Form.Item>
          <Form.Item name="goal" label="工作目标"><TextArea rows={3} placeholder="预期达成的目标" /></Form.Item>
          <Form.Item name="weekly_progress" label="本周进展">
            <TextArea rows={3} placeholder="本周进展或计划" />
          </Form.Item>
          <Form.Item name="next_week_focus" label="下周重点工作">
            <TextArea rows={3} placeholder="下周计划推进的重点工作" />
          </Form.Item>
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="progress_pct" label="进度%" initialValue={0}>
                <InputNumber min={0} max={100} style={{ width: '100%' }}  className="ui-field"/>
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="status" label="状态" initialValue="进行中">
                <Select className="ui-field">
                  <Option value="未启动">未启动</Option>
                  <Option value="进行中">进行中</Option>
                  <Option value="合作中">合作中</Option>
                  <Option value="风险">风险</Option>
                  <Option value="完成">完成</Option>
                </Select>
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="due_date" label="预计完成时间">
                  <DatePicker style={{ width: '100%' }} placeholder="选择日期"  className="ui-field"/>
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="risk_desc" label="风险与问题"><TextArea rows={3} /></Form.Item>

          {/* V4 闭环字段 */}
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="priority" label="优先级" initialValue="中">
                <Select className="ui-field">
                  <Option value="高">高</Option>
                  <Option value="中">中</Option>
                  <Option value="低">低</Option>
                </Select>
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="decision_needed" label="需决策" valuePropName="checked" initialValue={false}>
                <Switch checkedChildren="是" unCheckedChildren="否" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="action_due_date" label="动作截止日">
                <DatePicker style={{ width: '100%' }} placeholder="选择日期"  className="ui-field"/>
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="next_action" label="下一步/待解决"><TextArea rows={2} placeholder="下一步要做什么、有什么阻塞..." /></Form.Item>

          {/* 同步选项 */}
          <div style={{ background: 'var(--sunk)', borderRadius: 0, padding: 12, marginTop: 8 }}>
            <div style={{ fontWeight: 600, fontSize: 'var(--fs-4)', marginBottom: 8, color: 'var(--ink)' }}>同步选项</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <Form.Item name="sync_to_monthly" valuePropName="checked" initialValue={false} noStyle>
                <Checkbox />
              </Form.Item>
              <span style={{ fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>同步进展到本月月度任务</span>
              <Tooltip title="开启后，项目进展将同步追加到关联的月度任务「实际完成情况」中">
                <LedgerIcon name="help" style={{ color: 'var(--faint)', cursor: 'help' }} />
              </Tooltip>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Form.Item name="sync_to_achievement" valuePropName="checked" initialValue={false} noStyle>
                <Checkbox />
              </Form.Item>
              <span style={{ fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>同步进展到本季季度成果</span>
              <Tooltip title="开启后，项目进展将同步追加到关联的季度成果「成果描述」中">
                <LedgerIcon name="help" style={{ color: 'var(--faint)', cursor: 'help' }} />
              </Tooltip>
            </div>
          </div>
        </Form>
      </SurfaceModal>

      {/* 今日更新抽屉（方案 §4.10 五步）：进度 → 状态 → 进展 → 风险 → 同步去向 */}
      <TodayUpdateDrawer
        open={todayUpdateVisible}
        item={todayUpdateItem}
        queue={lensed}
        onNext={(p) => setTodayUpdateItem(p)}
        onClose={() => { setTodayUpdateVisible(false); setTodayUpdateItem(null); }}
        onSaved={handleQuickSaved}
      />

      {/* 日期更新记录弹卡 */}
      <SurfaceModal
        title={`${selectedDate} 更新记录`}
        open={logModalVisible}
        onCancel={() => setLogModalVisible(false)}
        footer={null}
        width={480}
      >
        {selectedDateLogs.length === 0 && <div style={{ textAlign: 'center', color: 'var(--faint)', padding: 24 }}>当日无更新记录</div>}
        {selectedDateLogs.map((log, idx) => (
          <div key={log.id} style={{ marginBottom: 16, padding: 16, background: 'var(--sunk)', borderRadius: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)', marginBottom: 8 }}>
              第 {idx + 1} 条更新 <span className="subtle-text" style={{ fontWeight: 400 }}>{dayjs(log.created_at).format('HH:mm')}</span>
            </div>
            {log.progress_content && (
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginBottom: 4 }}>进展</div>
                <div style={{ whiteSpace: 'pre-wrap', fontSize: 'var(--fs-4)' }}>{log.progress_content}</div>
              </div>
            )}
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 'var(--fs-5)' }}>
              {log.status && <Tag color={getStatusStyle(log.status).tag}>{log.status}</Tag>}
              {log.progress_pct !== null && <Tag>进度 {log.progress_pct}%</Tag>}
              {log.risk_desc && <Tag color="var(--down)">风险</Tag>}
            </div>
            {/* 风险一律 --down 系：红=达成，把风险描述染成达成红是语义反转（r7 M-20）。
                同一行的「风险」Tag 用的就是 --down，此前两者自相矛盾。 */}
            {log.risk_desc && (
              <div style={{ marginTop: 8, fontSize: 'var(--fs-5)', color: 'var(--down)', whiteSpace: 'pre-wrap' }}>{log.risk_desc}</div>
            )}
            {/* 「下一步」是中性的待办，既不是达成也不是风险，用中性文字色 */}
            {log.next_action && (
              <div style={{ marginTop: 8, fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>➡下一步：{log.next_action}</div>
            )}
          </div>
        ))}
      </SurfaceModal>
    </div>
  );
}

export default ProjectPage;
