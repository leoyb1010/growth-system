import CycleGoalFields from '../components/ui/CycleGoalFields';
import { isContinuous, operatingStatusOf } from '../utils/projectManagement';
import SurfaceModal from '../components/ui/SurfaceModal';
import ReportingPeriodPicker from '../components/ui/ReportingPeriodPicker';
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { Row, Col, Button, Modal, Form, Input, InputNumber, Select, DatePicker, message, Tooltip, Checkbox, Switch, Collapse } from 'antd';

import { useSearchParams, useLocation } from 'react-router-dom';
import { api, useAuth } from '../hooks/useAuth';
import useSubmitGuard from '../hooks/useSubmitGuard';
import { canUser } from '../permissions/ability';
import dayjs from 'dayjs';
import PageHeader from '../components/ui/PageHeader';
import { notifyFetchError } from '../utils/constants';
import { recoverFromConflict } from '../utils/conflict';
import { undoableDelete, withoutPending } from '../utils/undoableDelete';
import DepartmentSelect from '../components/DepartmentSelect';
import { useDepartments } from '../components/DepartmentSelect';

import ProjectKanban from '../components/ui/ProjectKanban';
import ProjectList from '../components/ui/ProjectList';
import ProjectFilterBar, { LENSES, LENS_KEYS, matchLens } from '../components/ui/ProjectFilterBar';
import { SearchField } from '../components/ui/FilterBar';
import AllProjectsModal from '../components/ui/AllProjectsModal';
import TodayUpdateDrawer from '../components/ui/TodayUpdateDrawer';
import ProjectDetailModal from '../components/ui/ProjectDetailModal';
import MoreMenu from '../components/ui/MoreMenu';
import LedgerIcon from '../components/ui/LedgerIcon';
import OpportunityLedgerModal from '../components/ui/OpportunityLedgerModal';
import useUnsavedGuard from '../hooks/useUnsavedGuard';
import { confirmDiscard } from '../utils/unsavedGuard';
import { writeStored, removeStored } from '../utils/browserStorage';
import { NEXT_WEEK_TYPE, PROJECT_TYPES, PROJECT_STATUSES, typeForSubmit, typeFieldsOf } from '../utils/projectForm';

const { Option } = Select;
const { TextArea } = Input;

// 草稿键必须按账号隔离（同 utils/seenBadges 的 `${userId}:${key}` 约定）：
// 全局键会让 A 账号未提交的草稿（部门、项目名、风险描述）在 B 账号点「新增项目」时被自动恢复。
const PROJECT_DRAFT_KEY_LEGACY = 'growth_project_draft';
const projectDraftKeyOf = (userId) => `${userId || 'anon'}:growth_project_draft`;

const QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4'];
const SORTS = [{ value: 'priority', label: '管理优先级' }, { value: 'time', label: '最近更新' }];

const FORM_GROUP_FIELDS = {
  basic: ['management_mode', 'dept_id', 'quarter', 'type', 'is_next_week', 'name', 'owner_user_id', 'owner_name', 'priority', 'due_date', 'member_user_ids'],
  progress: ['progress_pct', 'status', 'cycle_goal', 'goal', 'weekly_progress', 'next_week_focus', 'risk_desc', 'next_action'],
  loop: ['decision_needed', 'action_due_date', 'sync_to_monthly', 'sync_to_achievement'],
};

function linkedPeriod(params) {
  const year = Number(params.get('year'));
  const quarter = params.get('quarter');
  return {
    ...(Number.isInteger(year) && year >= 2000 && year <= 2199 ? { year } : {}),
    ...(QUARTERS.includes(quarter) ? { quarter } : {}),
  };
}

function ProjectPage() {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);   // 首屏默认加载中：false 会让空列表先被渲染成「没有项目」
  const [listError, setListError] = useState(null);
  const [modalVisible, setModalVisible] = useState(false);
  // 编辑已有项目时的未保存改动（新增有 localStorage 草稿兜底，编辑没有）：关闭 / 切页前先确认
  const [editDirty, setEditDirty] = useState(false);
  // 表单三组的展开状态：每次打开表单回到默认（基本 + 进展），校验失败时自动展开出错的那组
  const [formGroups, setFormGroups] = useState(['basic', 'progress']);
  useEffect(() => { if (modalVisible) { setEditDirty(false); setFormGroups(['basic', 'progress']); } }, [modalVisible]);
  // 顶栏「录入」下拉走的是 ?entry=new 深链（2026-08-22 对抗审计 M3）
  const [entryParams, setEntryParams] = useSearchParams();
  const entryLocation = useLocation();
  const entryHandled = useRef(false);
  const [form] = Form.useForm();
  const errorScroll = useRef(null);
  useEffect(() => () => cancelAnimationFrame(errorScroll.current), [modalVisible]);

  const revealFirstError = ({ errorFields }) => {
    cancelAnimationFrame(errorScroll.current);
    if (!errorFields?.length) return;
    const groups = Object.keys(FORM_GROUP_FIELDS).filter((group) =>
      errorFields.some(({ name }) => FORM_GROUP_FIELDS[group].includes(name[0])));
    const opening = groups.filter((group) => !formGroups.includes(group));
    if (opening.length) setFormGroups((current) => [...new Set([...current, ...opening])]);
    // 减弱动效下折叠组也可能跨帧展开。等字段有布局且组已展开，再按完整 NamePath 定位。
    const first = errorFields[0].name;
    const deadline = performance.now() + 1000;
    const reveal = () => {
      const field = form.getFieldInstance(first)?.nativeElement || document.getElementById(first.join('_'));
      if (!field) return;
      const group = field.closest('.ant-collapse-content');
      if (group && (!group.offsetHeight || !field.getClientRects().length || group.classList.contains('ant-motion-collapse'))) {
        if (performance.now() < deadline) errorScroll.current = requestAnimationFrame(reveal);
        return;
      }
      form.scrollToField(first, { block: 'center' });
    };
    errorScroll.current = requestAnimationFrame(reveal);
  };

  useEffect(() => {
    // 先确认地址栏就是本页（r7 M-17）：切页那一帧旧页还在屏幕上，useSearchParams 却已经读到新 URL
    if (entryLocation.pathname !== '/projects') return;
    if (entryParams.get('entry') !== 'new') {
      entryHandled.current = false;
      return;
    }
    if (entryHandled.current) return;
    entryHandled.current = true;
    setEditingRecord(null);
    setModalVisible(true);
    // 与普通新增一样先重置，弹窗挂载后统一恢复草稿。
    form.resetFields();
    const next = new URLSearchParams(entryParams);
    next.delete('entry');
    setEntryParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryParams, entryLocation.pathname]);
  const [editingRecord, setEditingRecord] = useState(null);
  useUnsavedGuard(modalVisible && !!editingRecord && editDirty, '这个项目的修改还没保存，离开后会丢失。');
  // 详情：存 id + 打开那一刻的快照；数据重拉后以列表里的最新一行为准（保存更新后详情跟着刷新）
  const [detailId, setDetailId] = useState(null);
  const [detailSnap, setDetailSnap] = useState(null);
  const [detailOpen, setDetailOpen] = useState(false);
  // 视角 / 视图 / 排序都从地址栏恢复、改动写回地址栏（2026-09-23）：刷新、返回、分享链接都停在同一视图
  const [viewMode, setViewMode] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('view') === 'kanban' ? 'kanban' : 'list'; } catch (e) { return 'list'; }
  });
  // ?lens=risk|stale|due|low|doing|done 直达某个视角（主控台风险条、导航角标都用它）
  const [lens, setLens] = useState(() => {
    try {
      const v = new URLSearchParams(window.location.search).get('lens');
      return LENS_KEYS.includes(v) ? v : 'all';
    } catch (e) { return 'all'; }
  });
  const [allVisible, setAllVisible] = useState(false);
  const [ledgerVisible, setLedgerVisible] = useState(false);
  const [sortMode, setSortMode] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('sort') === 'time' ? 'time' : 'priority'; } catch (e) { return 'priority'; }
  });
  const [managementMode, setManagementMode] = useState('all');
  const [operatingFilter, setOperatingFilter] = useState(undefined);
  const watchedMode = Form.useWatch('management_mode', form);
  const watchedQuarter = Form.useWatch('quarter', form);
  const [ownerFilter, setOwnerFilter] = useState(undefined);
  const { user } = useAuth();
  // 负责人 / 协作人候选（/users/options：管理员全量、部门账号本部门；渠道账号不参与项目）
  const [userOpts, setUserOpts] = useState([]);
  useEffect(() => {
    if (!modalVisible || userOpts.length) return;
    api.get('/users/options').then((res) => {
      if (res.code === 0) setUserOpts((res.data || []).filter((u) => !['cps_channel_user', 'cps_channel_viewer'].includes(u.role)));
    }).catch(() => {});
  }, [modalVisible, userOpts.length]);
  // 写按钮按权限点判（r7 M-23）
  const canCreateProject = canUser(user, 'project.create');
  const canUpdateProject = canUser(user, 'project.update');
  const canDeleteProject = canUser(user, 'project.delete');
  const canQuickUpdate = canUser(user, 'project.quick_update');
  const canUseAi = canUser(user, 'ai.use');
  const canAdoptOpp = canUser(user, 'action_item.create');
  const PROJECT_DRAFT_KEY = projectDraftKeyOf(user?.id);
  useEffect(() => {
    try { localStorage.removeItem(PROJECT_DRAFT_KEY_LEGACY); } catch (e) { /* 隐私模式等：静默 */ }
  }, []);
  // 今日更新弹层；fromDetail = 从详情页脚打开，保存 / 取消后回到详情
  const [todayUpdateItem, setTodayUpdateItem] = useState(null);
  const returnToDetailRef = useRef(false);

  const now = new Date();
  const currentQuarter = QUARTERS[Math.floor(now.getMonth() / 3)];
  // ?year=&quarter= 配合 ?focus= 使用：月度重点等页面跳回往季项目时，先切到它的季度
  const [filters, setFilters] = useState(() => ({
    quarter: currentQuarter, year: now.getFullYear(), ...linkedPeriod(entryParams),
  }));
  const [loadedKey, setLoadedKey] = useState(null);
  const [searchText, setSearchText] = useState('');
  const { departments } = useDepartments();
  const listKey = JSON.stringify([filters.year, filters.quarter, filters.dept_id, sortMode, searchText]);

  const getNextWeekRange = () => {
    const today = dayjs();
    const dayOfWeek = today.isoWeekday();
    const nextMonday = today.clone().add(8 - dayOfWeek, 'days');
    const nextSunday = nextMonday.clone().add(6, 'days');
    return { start: nextMonday.format('YYYY-MM-DD'), end: nextSunday.format('YYYY-MM-DD') };
  };
  const nextWeek = getNextWeekRange();

  // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchData 每次渲染新建，依赖它会每次渲染都重拉；它读的状态就是这里列出的依赖
  useEffect(() => { fetchData(); }, [filters, sortMode, searchText]);

  const searchParams = entryParams;
  const setSearchParams = setEntryParams;
  // 写回地址栏：replace，不堆浏览历史；默认值不写；只在本页时写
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
    const want = LENS_KEYS.includes(v) ? v : 'all';
    if (want !== lens) setLens(want);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);
  // 仅在 URL 中的周期或定位目标改变时同步，不能把用户手动选择的季度切回去。
  const { year: linkYear, quarter: linkQuarter } = linkedPeriod(searchParams);
  const focusId = searchParams.get('focus');
  useEffect(() => {
    if (entryLocation.pathname !== '/projects') return;
    setFilters((prev) => {
      const year = linkYear ?? prev.year;
      const quarter = linkQuarter ?? prev.quarter;
      const dept_id = focusId ? undefined : prev.dept_id;
      if (year === prev.year && quarter === prev.quarter && dept_id === prev.dept_id) return prev;
      return { ...prev, year, quarter, dept_id };
    });
    if (focusId) {
      setSearchText('');
      setDetailOpen(false);
    }
  }, [linkYear, linkQuarter, focusId, entryLocation.pathname]);

  // ?focus=<项目id> 直达详情：只在数据到位后触发一次，命中后把参数清掉
  useEffect(() => {
    if (entryLocation.pathname !== '/projects') return;
    if (!focusId || filters.dept_id != null || searchText) return;
    if ((linkYear && linkYear !== filters.year) || (linkQuarter && linkQuarter !== filters.quarter)) return;
    // 持续运营项目可能跨季同 ID。只有目标条件成功返回，才能消费深链（含空列表）。
    if (loading || listError || loadedKey !== listKey) return;
    const hit = data.find((p) => String(p.id) === String(focusId));
    const next = new URLSearchParams(searchParams);
    next.delete('focus'); next.delete('year'); next.delete('quarter'); next.delete('edit');
    if (hit && !(searchParams.get('edit') === '1' && canUpdateProject)) {
      showDetail(hit, next);
      return;
    }
    if (hit) handleEdit(hit);
    else message.info('这个项目不在当前季度的台账里，可切换季度后再找');
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, searchParams, entryLocation.pathname, focusId, linkYear, linkQuarter, listKey, loadedKey, loading, listError]);

  // 负责人筛选（客户端）：候选来自当前季度的台账
  // 负责人/协作人下拉：候选账号 + 正在编辑的项目现有负责人/协作人（跨部门或已不在候选里时也能正常显示）
  const ownerOptions = useMemo(() => {
    // 同名账号（如袁博的 admin / yuanbo）带上登录名区分
    const dupNames = new Set(userOpts.map((u) => u.name).filter((n, i, a) => a.indexOf(n) !== i));
    const opts = userOpts.map((u) => ({ value: u.id, label: dupNames.has(u.name) ? `${u.name}（${u.username}）` : u.name, name: u.name }));
    const have = new Set(opts.map((o) => o.value));
    const extra = [];
    if (editingRecord?.owner_user_id && !have.has(editingRecord.owner_user_id)) {
      extra.push({ value: editingRecord.owner_user_id, label: editingRecord.owner_name || `#${editingRecord.owner_user_id}`, name: editingRecord.owner_name });
    }
    (editingRecord?.members || []).forEach((m) => {
      if (m?.id && !have.has(m.id) && !extra.some((x) => x.value === m.id)) extra.push({ value: m.id, label: m.name || `#${m.id}`, name: m.name });
    });
    if (user?.id && !have.has(user.id) && !extra.some((x) => x.value === user.id)) extra.push({ value: user.id, label: user.name || '我', name: user.name });
    return [...opts, ...extra];
  }, [userOpts, editingRecord, user]);
  const owners = useMemo(() => [...new Set(data.map((p) => p.owner_name).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')), [data]);
  const scoped = useMemo(() => data.filter((p) => (!ownerFilter || p.owner_name === ownerFilter) && (managementMode === 'all' || (managementMode === 'continuous' ? isContinuous(p) : !isContinuous(p))) && (!operatingFilter || operatingStatusOf(p) === operatingFilter)), [data, ownerFilter, managementMode, operatingFilter]);
  // 视角筛选在客户端做：风险/断更/临期/低进度是派生条件，与后端的 status 过滤正交
  const lensed = useMemo(() => scoped.filter((p) => matchLens(p, lens)), [scoped, lens]);
  const lensCounts = useMemo(() => LENSES.reduce((acc, l) => {
    acc[l.key] = scoped.filter((p) => matchLens(p, l.key)).length;
    return acc;
  }, {}), [scoped]);
  const updateRecord = useMemo(() => todayUpdateItem ? { ...todayUpdateItem, goal_period: { year: filters.year, quarter: filters.quarter } } : null, [todayUpdateItem, filters.year, filters.quarter]);
  const detailRecord = useMemo(() => (detailId == null ? null : (data.find((p) => p.id === detailId) || detailSnap)), [data, detailId, detailSnap]);

  // 今日更新保存后：先就地改好这一行，再静默重拉对账；数据回来后给这一行一个保存回执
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
      if (sortMode === 'priority') params.sort = 'priority';
      const res = await api.get('/projects', { params });
      if (seq !== dataSeq.current) return;
      if (res.code !== 0) throw new Error(res.message || '获取数据失败');
      setData(withoutPending(Array.isArray(res.data) ? res.data : [], 'project'));
      setLoadedKey(listKey);
      setListError(null);
    } catch (err) {
      if (seq !== dataSeq.current) return;
      setData([]);
      setListError(notifyFetchError(err, '获取数据失败'));
    } finally {
      if (seq === dataSeq.current) setLoading(false);
    }
  };
  // 可撤销删除到点提交 / 撤销后的刷新要用「那时」最新的筛选（2026-09-23 复审）
  const fetchDataRef = useRef(fetchData);
  fetchDataRef.current = fetchData;

  const doSubmit = async (values) => {
    try {
      const type = typeForSubmit(values);
      const isNextWeek = type === NEXT_WEEK_TYPE;
      const { is_next_week: _drop, ...rest } = values;
      const payload = {
        ...rest,
        type,
        year: editingRecord?.year || filters.year,
        due_date: values.management_mode === 'continuous' && editingRecord ? editingRecord.due_date : values.due_date ? values.due_date.format('YYYY-MM-DD') : (isNextWeek ? nextWeek.end : null),
        action_due_date: values.action_due_date ? values.action_due_date.format('YYYY-MM-DD') : null,
        decision_needed: values.decision_needed || false,
        owner_user_id: values.owner_user_id || user?.id,
        // 负责人姓名跟随账号（后端同样按账号回写），避免姓名与关联账号错位
        owner_name: ownerOptions.find((o) => o.value === (values.owner_user_id || user?.id))?.name || values.owner_name || user?.name,
        member_user_ids: values.member_user_ids || [],
        sync_to_monthly: values.sync_to_monthly || false,
        sync_to_achievement: values.sync_to_achievement || false,
      };
      if (values.management_mode === 'continuous') delete payload.progress_pct;
      const cycle = values.cycle_goal;
      if (values.management_mode === 'continuous' && cycle && (cycle.metric_name || cycle.target_value != null)) {
        payload.cycle_goal = { ...cycle, year: filters.year, quarter: editingRecord ? filters.quarter : values.quarter || filters.quarter, checkpoint_date: cycle.checkpoint_date ? cycle.checkpoint_date.format('YYYY-MM-DD') : null };
      } else delete payload.cycle_goal;
      payload.goal_period = { year: filters.year, quarter: editingRecord ? filters.quarter : values.quarter || filters.quarter };
      if (editingRecord) {
        payload.updated_at = editingRecord.updated_at;
        await api.put(`/projects/${editingRecord.id}`, payload);
        message.success('已更新');
      } else {
        const res = await api.post('/projects', payload);
        if (res.code !== 0) throw new Error(res.message || '项目创建失败');
        removeStored(PROJECT_DRAFT_KEY);
        message.success('项目创建成功');
      }
      setModalVisible(false);
      setEditingRecord(null);
      form.resetFields();
      // 承接项目仍保留立项季度；普通编辑不能把当前工作视图切回旧季度
      if (values.quarter && values.quarter !== filters.quarter && (!editingRecord || values.quarter !== editingRecord.quarter)) {
        message.info(`该项目属于 ${values.quarter}，已为你切换到 ${values.quarter} 查看`);
        setFilters(prev => ({ ...prev, quarter: values.quarter }));
      } else {
        fetchData();
      }
    } catch (err) {
      // 409 = 这条项目已被别人改过：取回最新版本号，表单内容保留（r7 M-22）
      if (await recoverFromConflict(err, {
        editingRecord, setEditingRecord,
        refetch: () => api.get('/projects', { params: { quarter: editingRecord.quarter, year: editingRecord.year } }),
        notice: '这个项目已被他人修改，已取回最新版本——请核对内容后重新保存',
      })) return;
      notifyFetchError(err, '操作失败');
    }
  };

  // 新增项目服务端没有去重：提交期间上锁 + 弹窗 confirmLoading
  const { submit: guardedSubmit, isSubmitting } = useSubmitGuard(doSubmit);
  const handleSubmit = (values) => guardedSubmit(values);

  const safeMoment = (v) => {
    if (!v) return undefined;
    const m = dayjs(v);
    return m.isValid() ? m : undefined;
  };
  const handleEdit = (record) => {
    setEditingRecord(record);
    form.resetFields();
    // 字段白名单，防止脏数据导致白屏
    form.setFieldsValue({
      management_mode: record.management_mode || 'delivery',
      cycle_goal: record.cycle_goal ? { ...record.cycle_goal, checkpoint_date: safeMoment(record.cycle_goal.checkpoint_date) } : undefined,
      dept_id: record.dept_id,
      quarter: record.quarter,
      ...typeFieldsOf(record),
      name: record.name,
      owner_name: record.owner_name,
      owner_user_id: record.owner_user_id || undefined,
      member_user_ids: Array.isArray(record.member_user_ids) ? record.member_user_ids : [],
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

  const openCreate = () => {
    setEditingRecord(null);
    setModalVisible(true);
    form.resetFields();
  };

  useEffect(() => {
    if (!modalVisible || editingRecord) return;
    try {
      const saved = localStorage.getItem(PROJECT_DRAFT_KEY);
      if (saved) {
        const draft = JSON.parse(saved);
        form.setFieldsValue({ ...draft, cycle_goal: draft.cycle_goal ? { ...draft.cycle_goal, checkpoint_date: safeMoment(draft.cycle_goal.checkpoint_date) } : undefined, due_date: safeMoment(draft.due_date), action_due_date: safeMoment(draft.action_due_date) });
        message.info('已恢复上次未提交的草稿', 2);
      }
    } catch (e) { /* 草稿损坏则忽略 */ }
    if (!form.getFieldValue('owner_user_id') && user?.id) form.setFieldsValue({ owner_user_id: user.id });
  }, [modalVisible, editingRecord, form, PROJECT_DRAFT_KEY, user?.id]);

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

  // 弹层预览要拉最近更新（全部项目弹层用）
  const fetchProjectLogs = async (id) => {
    try {
      const res = await api.get(`/projects/${id}/update-logs`);
      return res.code === 0 ? (res.data || []) : [];
    } catch (e) {
      return [];
    }
  };

  // 消费 focus 后，详情仍然是副驾驶当前对象；只放在本次路由状态，不生成二次跳转。
  const showDetail = (record, params = searchParams) => {
    const aiProject = { projectId: record.id, year: filters.year, quarter: filters.quarter };
    setSearchParams(params, { replace: true, state: { ...entryLocation.state, aiProject } });
    setDetailId(record.id);
    setDetailSnap(record);
    setDetailOpen(true);
  };
  const closeDetail = () => {
    setDetailOpen(false); setDetailId(null); setDetailSnap(null);
    if (entryLocation.state?.aiProject && entryLocation.pathname === '/projects') {
      const { aiProject: _closedProject, ...state } = entryLocation.state;
      setSearchParams(searchParams, { replace: true, state });
    }
  };

  // 今日更新：从行内打开 → 单条「保存」；从详情打开 → 先收起详情，保存或取消后回到详情
  const openTodayUpdate = (item, { fromDetail = false } = {}) => {
    returnToDetailRef.current = fromDetail;
    if (fromDetail) setDetailOpen(false);
    setTodayUpdateItem(item);
  };
  const closeTodayUpdate = () => {
    setTodayUpdateItem(null);
    if (returnToDetailRef.current && detailId != null) setDetailOpen(true);
    returnToDetailRef.current = false;
  };

  const operatingProjects = data.filter(isContinuous);
  const quarterStart = new Date(filters.year, QUARTERS.indexOf(filters.quarter) * 3, 1).getTime();
  const quarterEnd = new Date(filters.year, QUARTERS.indexOf(filters.quarter) * 3 + 3, 1).getTime();
  const quarterTimePct = Math.round(Math.max(0, Math.min(100, (Date.now() - quarterStart) / (quarterEnd - quarterStart) * 100)));

  const headerMenu = [
    { key: 'ledger', label: '商机台账', hidden: !canUseAi, onClick: () => setLedgerVisible(true) },
    { key: 'closure', label: '风险闭环', onClick: () => window.__aiAssistant?.openDrawer('risk_closure') },
    { key: 'all', label: `全部项目 ${data.length}`, onClick: () => setAllVisible(true) },
  ];

  return (
    <div className={["app-page", 'ui-page-project'].filter(Boolean).join(' ')}>
      <PageHeader help="projects"
        title="重点工作"
        subtitle={`${filters.year} ${filters.quarter} · 持续运营按周期复盘，交付项目按节点管理`}
        extra={[
          <ReportingPeriodPicker key="period" year={filters.year} quarter={filters.quarter} onChange={patch => setFilters(prev => ({ ...prev, ...patch }))} />,
          <MoreMenu key="more" items={headerMenu} label="更多操作" />,
          canCreateProject && (
            <Button key="add" type="primary" icon={<LedgerIcon name="plus" />} onClick={openCreate} className="ui-control">
              新增项目
            </Button>
          ),
        ]}
      />

      {operatingProjects.length > 0 && <section className="op-summary" aria-label="运营概览"><div><b>{operatingProjects.length}</b><span>持续运营</span></div><div><b>{operatingProjects.filter((p) => operatingStatusOf(p) === '需关注').length}</b><span>需关注</span></div><div><b>{operatingProjects.filter((p) => operatingStatusOf(p) === '阻塞中').length}</b><span>阻塞中</span></div><div className="op-quarter-time"><span>{filters.quarter} 季度时间 <b>{quarterTimePct}%</b></span><i><u style={{ width: `${quarterTimePct}%` }} /></i><small>周期参考，不代表项目完成率</small></div></section>}
      <div className="op-mode-bar" role="group" aria-label="管理模式">{[{ key: 'all', label: '全部项目' }, { key: 'continuous', label: '持续运营' }, { key: 'delivery', label: '一次性交付' }].map((m) => <button type="button" key={m.key} aria-pressed={managementMode === m.key} onClick={() => { setManagementMode(m.key); setOperatingFilter(undefined); }}>{m.label}<small>{data.filter((p) => m.key === 'all' || (m.key === 'continuous' ? isContinuous(p) : !isContinuous(p))).length}</small></button>)}</div>
      {data.some(isContinuous) && <div className="op-scope-note"><b>运营管理口径</b><span>目标达成与季度时间分别记录；按约定检查点、风险和具体动作评估。本季结束后保留结果，项目继续运营。</span></div>}
      {/* 筛选行（粘顶）：左视角，右 部门 / 负责人 / 搜索 / 排序 / 视图 */}
      <ProjectFilterBar lens={lens} onLens={setLens} counts={lensCounts} view={viewMode} onView={setViewMode} panelId="project-ledger">
        {managementMode !== 'delivery' && <Select aria-label="运营状态" placeholder="运营状态" value={operatingFilter} onChange={setOperatingFilter} allowClear options={['正常运营', '需关注', '阻塞中', '待评估', '已结束'].map((v) => ({ value: v, label: v }))} />}
        <Select placeholder="部门" value={filters.dept_id} onChange={(v) => setFilters({ ...filters, dept_id: v })}
          allowClear className="ui-field" aria-label="部门">
          {(departments || []).map(d => <Option key={d.id} value={d.id}>{d.name}</Option>)}
        </Select>
        <Select placeholder="负责人" value={ownerFilter} onChange={setOwnerFilter} allowClear showSearch
          className="ui-field" aria-label="负责人"
          options={owners.map((o) => ({ value: o, label: o }))} />
        <SearchField key={searchParams.get('focus') || 'ledger'} placeholder="搜索项目" onSearch={setSearchText} width="100%" />
        <Select value={sortMode} onChange={setSortMode} className="ui-field" aria-label="排序" options={SORTS} />
      </ProjectFilterBar>

      {/* 列表与看板互斥渲染：换视图时整块 120ms 淡入；换视角不重挂 —— 列表保持挂载（FLIP） */}
      <div className="dl-fade" style={{ fontVariantNumeric: 'tabular-nums' }} key={viewMode} role="tabpanel" aria-labelledby={`project-ledger-tab-${lens}`}>
        {viewMode === 'kanban' ? (
          <ProjectKanban id="project-ledger" items={lensed} onSelect={showDetail} onToday={canQuickUpdate ? openTodayUpdate : undefined} />
        ) : (
          <ProjectList
            id="project-ledger"
            loading={loading}
            error={listError}
            onRetry={fetchData}
            items={lensed}
            selectedId={detailOpen ? detailRecord?.id : null}
            settledId={settledId}
            onSelect={showDetail}
            onToday={canQuickUpdate ? openTodayUpdate : undefined}
            emptyText={data.length ? '当前视角下没有项目。换个视角或负责人看看。' : '这个季度还没有项目。换个季度看看，或点右上角「新增项目」。'}
          />
        )}
      </div>

      {/* 全部项目弹层：全量视图，不受上方视角筛选影响（入口在「···」） */}
      <AllProjectsModal
        open={allVisible}
        onClose={() => setAllVisible(false)}
        items={data}
        logsOf={fetchProjectLogs}
        onOpenDetail={(p) => { setAllVisible(false); showDetail(p); }}
        onToday={canQuickUpdate ? (p) => { setAllVisible(false); openTodayUpdate(p); } : undefined}
      />

      <OpportunityLedgerModal
        open={ledgerVisible}
        onClose={() => setLedgerVisible(false)}
        onOpenProject={(p) => { setLedgerVisible(false); const rec = data.find((x) => x.id === p.id) || p; if (rec?.id) showDetail(rec); }}
      />

      <ProjectDetailModal
        open={detailOpen}
        record={detailRecord}
        onClose={closeDetail}
        onEdit={(r) => { closeDetail(); handleEdit(r); }}
        onToday={(r) => openTodayUpdate(r, { fromDetail: true })}
        onDelete={(r) => { closeDetail(); handleDelete(r.id); }}
        canUpdate={canUpdateProject}
        canDelete={canDeleteProject}
        canQuickUpdate={canQuickUpdate}
        canUseAi={canUseAi}
        canAdoptOpp={canAdoptOpp}
      />

      {/* 编辑弹窗：三组 —— 基本 / 进展 / 闭环与同步 */}
      <SurfaceModal
        className="project-editor"
        title={editingRecord ? '编辑项目' : '新增项目'}
        open={modalVisible}
        onOk={() => form.submit()}
        confirmLoading={isSubmitting}
        onCancel={() => {
          const values = form.getFieldsValue();
          const hasContent = values.name || values.goal || values.weekly_progress;
          if (hasContent && !editingRecord) {
            Modal.confirm({
              title: '确认关闭？',
              content: '当前填写内容将保存为草稿，下次新增时自动恢复',
              okText: '关闭',
              cancelText: '继续填写',
              onOk: () => {
                const draft = { ...values };
                if (draft.cycle_goal?.checkpoint_date && dayjs.isDayjs(draft.cycle_goal.checkpoint_date)) draft.cycle_goal = { ...draft.cycle_goal, checkpoint_date: draft.cycle_goal.checkpoint_date.format('YYYY-MM-DD') };
                if (draft.due_date && dayjs.isDayjs(draft.due_date)) draft.due_date = draft.due_date.format('YYYY-MM-DD');
                if (draft.action_due_date && dayjs.isDayjs(draft.action_due_date)) draft.action_due_date = draft.action_due_date.format('YYYY-MM-DD');
                writeStored(PROJECT_DRAFT_KEY, JSON.stringify(draft));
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
        // 本弹层自管未保存：新增存草稿、编辑走 editDirty + useUnsavedGuard，外壳不再重复询问
        dirty={false}
        width={680}
      >
        <Form form={form} onFinish={handleSubmit} layout="vertical" onFinishFailed={revealFirstError}
          onValuesChange={(_, allValues) => {
            if (editingRecord) setEditDirty(true);
            // 新增模式下自动保存草稿
            if (!editingRecord) {
              try {
                const draft = { ...allValues };
                if (draft.cycle_goal?.checkpoint_date && dayjs.isDayjs(draft.cycle_goal.checkpoint_date)) draft.cycle_goal = { ...draft.cycle_goal, checkpoint_date: draft.cycle_goal.checkpoint_date.format('YYYY-MM-DD') };
                if (draft.due_date && dayjs.isDayjs(draft.due_date)) draft.due_date = draft.due_date.format('YYYY-MM-DD');
                if (draft.action_due_date && dayjs.isDayjs(draft.action_due_date)) draft.action_due_date = draft.action_due_date.format('YYYY-MM-DD');
                localStorage.setItem(PROJECT_DRAFT_KEY, JSON.stringify(draft));
              } catch (e) { /* ignore */ }
            }
          }}
          className="ui-form pf-form">
          <Collapse
            className="pf-groups"
            activeKey={formGroups}
            onChange={(k) => {
              cancelAnimationFrame(errorScroll.current);
              setFormGroups(Array.isArray(k) ? k : [k]);
            }}
            bordered={false}
            items={[
              {
                key: 'basic', label: '基本', forceRender: true,
                children: (
                  <>
                    <Form.Item name="management_mode" label="管理模式" initialValue="continuous"><Select options={[{ value: 'continuous', label: '持续运营 · 按周期目标与行动管理' }, { value: 'delivery', label: '一次性交付 · 按完成率与交付日期管理' }]} /></Form.Item>
                    <Row gutter={16}>
                      <Col xs={24} sm={12}>
                        <Form.Item name="dept_id" label="部门" rules={[{ required: true }]} initialValue={1}>
                          <DepartmentSelect />
                        </Form.Item>
                      </Col>
                      <Col xs={24} sm={12}>
                        <Form.Item name="quarter" label="立项季度" rules={[{ required: true }]} initialValue={filters.quarter}>
                          <Select className="ui-field" disabled={!!editingRecord && isContinuous(editingRecord)} options={QUARTERS.map((q) => ({ value: q, label: q }))} />
                        </Form.Item>
                      </Col>
                    </Row>
                    <Row gutter={16} align="bottom">
                      <Col xs={24} sm={12}>
                        <Form.Item noStyle shouldUpdate={(a, b) => a.is_next_week !== b.is_next_week}>
                          {({ getFieldValue }) => {
                            const nw = !!getFieldValue('is_next_week');
                            return (
                              <Form.Item name="type" label="项目类型" rules={nw ? [] : [{ required: true, message: '请选择项目类型' }]}>
                                <Select placeholder={nw ? '下周重点不分类型' : '选择类型'} disabled={nw} className="ui-field" allowClear
                                  options={PROJECT_TYPES.map((t) => ({ value: t, label: t }))} />
                              </Form.Item>
                            );
                          }}
                        </Form.Item>
                      </Col>
                      <Col xs={24} sm={12}>
                        <Form.Item name="is_next_week" label="下周重点" valuePropName="checked" initialValue={false}
                          tooltip="短期计划：出现在本周管理的「下周重点」里；不填到期日时默认下周日">
                          <Switch checkedChildren="是" unCheckedChildren="否" />
                        </Form.Item>
                      </Col>
                    </Row>
                    <Form.Item name="name" label="项目名称" rules={[{ required: true }]}>
                      <Input placeholder="项目 / 工作名称" className="ui-field" />
                    </Form.Item>
                    <Row gutter={16}>
                      <Col xs={24} sm={8}>
                        <Form.Item name="owner_user_id" label="负责人" rules={[{ required: true, message: '请选择负责人' }]}>
                          <Select className="ui-field" showSearch optionFilterProp="label" placeholder="选择负责人" options={ownerOptions} />
                        </Form.Item>
                        <Form.Item name="owner_name" hidden><Input /></Form.Item>
                      </Col>
                      <Col xs={12} sm={8}>
                        <Form.Item name="priority" label="优先级" initialValue="中">
                          <Select className="ui-field" options={['高', '中', '低'].map((v) => ({ value: v, label: v }))} />
                        </Form.Item>
                      </Col>
                      {watchedMode !== 'continuous' && <Col xs={12} sm={8}>
                        <Form.Item name="due_date" label="交付到期">
                          <DatePicker style={{ width: '100%' }} placeholder="选择日期" className="ui-field" />
                        </Form.Item>
                      </Col>}
                    </Row>
                    <Form.Item name="member_user_ids" label="协作人" extra="提醒会同时发给负责人和协作人">
                      <Select className="ui-field" mode="multiple" allowClear showSearch optionFilterProp="label" maxCount={10}
                        placeholder="可选，例如负责执行的专员" options={ownerOptions} />
                    </Form.Item>
                  </>
                ),
              },
              {
                key: 'progress', label: '进展', forceRender: true,
                children: (
                  <>
                    <Row gutter={16}>
                      {watchedMode !== 'continuous' && <Col xs={12} sm={8}>
                        <Form.Item name="progress_pct" label="进度 %" initialValue={0}>
                          <InputNumber min={0} max={100} precision={0} style={{ width: '100%' }} className="ui-field" />
                        </Form.Item>
                      </Col>}
                      <Col xs={12} sm={8}>
                        <Form.Item name="status" label={watchedMode === 'continuous' ? '业务状态' : '状态'} initialValue="进行中">
                          <Select className="ui-field" options={PROJECT_STATUSES.map((s) => ({ value: s, label: watchedMode === 'continuous' ? ({ 进行中: '正常推进', 合作中: '合作推进', 风险: '需关注', 完成: '终止运营' }[s] || s) : s }))} />
                        </Form.Item>
                      </Col>
                    </Row>
                    {watchedMode === 'continuous' && <CycleGoalFields year={filters.year} quarter={editingRecord ? filters.quarter : watchedQuarter || filters.quarter} />}
                    <Form.Item name="goal" label="工作目标"><TextArea autoSize={{ minRows: 2, maxRows: 6 }} placeholder="预期达成的目标" /></Form.Item>
                    <Form.Item name="weekly_progress" label="本周进展"><TextArea autoSize={{ minRows: 2, maxRows: 8 }} placeholder="本周进展或计划" /></Form.Item>
                    <Form.Item name="next_week_focus" label="下周重点工作"><TextArea autoSize={{ minRows: 2, maxRows: 6 }} placeholder="下周计划推进的重点工作" /></Form.Item>
                    <Form.Item name="risk_desc" label="风险与问题"><TextArea autoSize={{ minRows: 2, maxRows: 6 }} /></Form.Item>
                    <Form.Item name="next_action" label="下一步 / 待解决"><TextArea autoSize={{ minRows: 2, maxRows: 6 }} placeholder="下一步要做什么、有什么阻塞" /></Form.Item>
                  </>
                ),
              },
              {
                key: 'loop', label: '闭环与同步', forceRender: true,
                children: (
                  <>
                    <Row gutter={16}>
                      <Col xs={12} sm={8}>
                        <Form.Item name="decision_needed" label="需决策" valuePropName="checked" initialValue={false}>
                          <Switch checkedChildren="是" unCheckedChildren="否" />
                        </Form.Item>
                      </Col>
                      <Col xs={12} sm={8}>
                        <Form.Item name="action_due_date" label="动作截止日">
                          <DatePicker style={{ width: '100%' }} placeholder="选择日期" className="ui-field" />
                        </Form.Item>
                      </Col>
                    </Row>
                    <div className="pf-sync">
                      <div className="pf-sync-row">
                        <Form.Item name="sync_to_monthly" valuePropName="checked" initialValue={false} noStyle>
                          <Checkbox>同步进展到本月「月度重点」</Checkbox>
                        </Form.Item>
                        <Tooltip title="项目进展会追加到关联的月度重点「实际完成情况」">
                          <LedgerIcon name="help" style={{ color: 'var(--faint)', cursor: 'help' }} />
                        </Tooltip>
                      </div>
                      <div className="pf-sync-row">
                        <Form.Item name="sync_to_achievement" valuePropName="checked" initialValue={false} noStyle>
                          <Checkbox>同步进展到本季「季度成果」</Checkbox>
                        </Form.Item>
                        <Tooltip title="项目进展会追加到关联的季度成果「成果描述」">
                          <LedgerIcon name="help" style={{ color: 'var(--faint)', cursor: 'help' }} />
                        </Tooltip>
                      </div>
                    </div>
                  </>
                ),
              },
            ]}
          />
        </Form>
      </SurfaceModal>

      {/* 今日更新：行内 / 详情打开都是单条（只有「保存」）；本页没有队列入口 */}
      <TodayUpdateDrawer
        open={!!todayUpdateItem}
        item={updateRecord}
        onClose={closeTodayUpdate}
        onSaved={handleQuickSaved}
      />
    </div>
  );
}

export default ProjectPage;
