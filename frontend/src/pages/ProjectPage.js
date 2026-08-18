import React, { useEffect, useState } from 'react';
import { Card, Row, Col, Button, Modal, Form, Input, InputNumber, Select, DatePicker, message, Tag, Progress, Drawer, Descriptions, Badge, Tabs, Tooltip, Checkbox, Dropdown, Grid, Calendar, Popconfirm, Switch, Empty, Space } from 'antd';
import { PlusOutlined, EditOutlined, DeleteOutlined, WarningOutlined, EyeOutlined, UnorderedListOutlined, AppstoreOutlined, FormOutlined, MoreOutlined, ColumnWidthOutlined, QuestionCircleOutlined, SearchOutlined } from '@ant-design/icons';
import { useSearchParams } from 'react-router-dom';
import { api, useAuth } from '../hooks/useAuth';
import { fetchAIAnalyze } from '../services/aiService';
import { can } from '../permissions/ability';
import dayjs from 'dayjs';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import EmptyState from '../components/EmptyState';
import { STATUS_COLORS, defaultStatusColor, getStatusStyle, getProgressColor } from '../utils/constants';
import DepartmentSelect from '../components/DepartmentSelect';
import { useDepartments } from '../components/DepartmentSelect';
import { RobotOutlined, BulbOutlined, CompassOutlined } from '@ant-design/icons';

const { Option } = Select;
const { TextArea } = Input;

const { useBreakpoint } = Grid;

const PROJECT_DRAFT_KEY = 'growth_project_draft';

function ProjectPage() {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingRecord, setEditingRecord] = useState(null);
  const [detailRecord, setDetailRecord] = useState(null);
  // 延展机会：手动触发，不自动跑、不进周报（业务方要求保持克制）
  const [oppLoading, setOppLoading] = useState(false);
  const [oppResult, setOppResult] = useState(null);
  // 商机罗盘（外部方向验证工具）；未配置地址时不显示入口
  const [compassUrl, setCompassUrl] = useState(null);
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [viewMode, setViewMode] = useState('card'); // card | table | kanban
  const [sortMode, setSortMode] = useState('priority'); // priority | time
  const [form] = Form.useForm();
  const { isAdmin, isDeptManager, user } = useAuth();
  const screens = useBreakpoint();
  const isMobile = !screens.md;
  // 就地更新状态
  const [editingProgressId, setEditingProgressId] = useState(null);
  const [editingProgressValue, setEditingProgressValue] = useState(0);
  const [quickUpdateVisible, setQuickUpdateVisible] = useState(false);
  const [quickUpdateItem, setQuickUpdateItem] = useState(null);
  const [quickWeeklyProgress, setQuickWeeklyProgress] = useState('');
  // 每日更新
  const [todayUpdateVisible, setTodayUpdateVisible] = useState(false);
  const [todayUpdateItem, setTodayUpdateItem] = useState(null);
  const [todayDailyInput, setTodayDailyInput] = useState('');
  const [todaySyncMonthly, setTodaySyncMonthly] = useState(false);
  const [todaySyncAchievement, setTodaySyncAchievement] = useState(false);
  // 更新日历
  const [updateLogs, setUpdateLogs] = useState([]);
  const [logModalVisible, setLogModalVisible] = useState(false);
  const [selectedDateLogs, setSelectedDateLogs] = useState([]);
  const [selectedDate, setSelectedDate] = useState(null);
  const [aiDiagnosisLoading, setAiDiagnosisLoading] = useState(false);
  const [aiDiagnosis, setAiDiagnosis] = useState(null);
  const [aiDiagnosisVisible, setAiDiagnosisVisible] = useState(false);

  const now = new Date();
  const currentQuarter = now.getMonth() < 3 ? 'Q1' : now.getMonth() < 6 ? 'Q2' : now.getMonth() < 9 ? 'Q3' : 'Q4';
  const [filters, setFilters] = useState({ quarter: currentQuarter });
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

  const fetchData = async () => {
    setLoading(true);
    try {
      const params = { ...filters };
      if (searchText) params.search = searchText;
      if (sortMode === 'priority') {
        params.sort = 'priority';
      }
      const res = await api.get('/projects', { params });
      if (res.code === 0) setData(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      setData([]);
      message.error('获取数据失败');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (values) => {
    try {
      const isNextWeek = values.type === '下周重点';
      const payload = {
        ...values,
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
        message.success('更新成功');
      } else {
        await api.post('/projects', payload);
        message.success('项目创建成功');
      }
      setModalVisible(false);
      setEditingRecord(null);
      form.resetFields();
      localStorage.removeItem(PROJECT_DRAFT_KEY); // 提交成功清除草稿
      // 若保存到的季度 ≠ 当前筛选季度，自动切到该季度——否则项目会被季度过滤掉、看起来"保存后消失了"
      if (values.quarter && values.quarter !== filters.quarter) {
        message.info(`该项目属于 ${values.quarter}，已为你切换到 ${values.quarter} 查看`);
        setFilters(prev => ({ ...prev, quarter: values.quarter })); // 触发重新拉取
      } else {
        fetchData();
      }
    } catch (err) { message.error(err?.response?.data?.message || err?.message || '操作失败'); }
  };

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

  const handleDelete = async (id) => {
    try { await api.delete(`/projects/${id}`); message.success('删除成功'); fetchData(); }
    catch (err) { message.error(err?.response?.data?.message || err?.message || '删除失败'); }
  };

  const showDetail = async (record) => {
    setDetailRecord(record);
    setOppResult(null);
    setDrawerVisible(true);
    // 拉取更新日志
    try {
      const res = await api.get(`/projects/${record.id}/update-logs`);
      if (res.code === 0) setUpdateLogs(res.data);
    } catch (err) { /* ignore */ }
  };

  useEffect(() => {
    api.get('/config/integrations')
      .then(r => { if (r.code === 0) setCompassUrl(r.data?.compass_url || null); })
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
      message.error('AI 诊断失败');
    } finally {
      setAiDiagnosisLoading(false);
    }
  };

  // 进度条点击就地更新
  const handleProgressClick = (item) => {
    if (!isDeptManager) return;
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
      message.error(err?.response?.data?.message || err?.message || '更新失败');
    }
  };

  // 快速更新本周进展
  const handleQuickUpdate = async () => {
    if (!quickUpdateItem || !quickWeeklyProgress.trim()) return;
    try {
      await api.put(`/projects/${quickUpdateItem.id}/quick-update`, { weekly_progress: quickWeeklyProgress, updated_at: quickUpdateItem.updated_at });
      message.success('本周进展更新成功');
      setQuickUpdateVisible(false);
      setQuickUpdateItem(null);
      setQuickWeeklyProgress('');
      fetchData();
    } catch (err) {
      message.error(err?.response?.data?.message || err?.message || '更新失败');
    }
  };

  // 打开"每日更新"
  const openTodayUpdate = (item) => {
    setTodayUpdateItem(item);
    setTodayDailyInput('');
    setTodaySyncMonthly(false);
    setTodaySyncAchievement(false);
    setTodayUpdateVisible(true);
  };

  // 提交"每日更新" — 追加模式，不覆盖
  const handleTodayUpdate = async () => {
    if (!todayUpdateItem || !todayDailyInput.trim()) return;
    try {
      // 后端 quickUpdate 会自动追加 [MM/DD] 前缀，前端只需传纯内容
      await api.put(`/projects/${todayUpdateItem.id}/quick-update`, {
        weekly_progress: todayDailyInput.trim(),
        sync_to_monthly: todaySyncMonthly,
        sync_to_achievement: todaySyncAchievement,
        updated_at: todayUpdateItem.updated_at,
      });
      message.success('每日更新成功');
      setTodayUpdateVisible(false);
      setTodayUpdateItem(null);
      setTodayDailyInput('');
      setTodaySyncMonthly(false);
      setTodaySyncAchievement(false);
      fetchData();
    } catch (err) {
      message.error(err?.response?.data?.message || err?.message || '更新失败');
    }
  };

  // ===== 看板视图 — 按状态分组 =====
  const renderKanbanView = () => {
    const safeData = Array.isArray(data) ? data : [];
    const columns = [
      // 设计方案 §2.2 的状态映射
      { key: '未启动', label: '未启动', color: 'var(--mute)',     bg: 'var(--sunk)' },
      { key: '进行中', label: '进行中', color: 'var(--graphite)', bg: 'var(--sunk)' },
      { key: '合作中', label: '合作中', color: 'var(--graphite)', bg: 'var(--sunk)' },
      { key: '风险',   label: '风险',   color: 'var(--down)',     bg: 'var(--downWash)' },
      { key: '完成',   label: '完成',   color: 'var(--up)',       bg: 'var(--upWash)' },
    ];
    return (
      <Row gutter={[12, 0]} style={{ overflowX: 'auto' }}>
        {columns.map(col => {
          const items = data.filter(p => p.status === col.key);
          return (
            <Col key={col.key} style={{ minWidth: 220, flex: '1 1 0' }}>
              <div style={{ background: col.bg, borderRadius: 0, padding: '12px 10px', minHeight: 300 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, padding: '0 4px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div style={{ width: 8, height: 8, borderRadius: '50%', background: col.color }} />
                    <span style={{ fontWeight: 600, fontSize: 13, color: col.color }}>{col.label}</span>
                  </div>
                  <Tag style={{ margin: 0, fontSize: 11 }}>{items.length}</Tag>
                </div>
                {items.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: 24, color: 'var(--faint)', fontSize: 12 }}>暂无</div>
                ) : items.map(item => {
                  const sc = getStatusStyle(item.status);
                  return (
                    <Card
                      key={item.id}
                      className="surface-card"
                      style={{ marginBottom: 8, borderLeft: `3px solid ${sc.border}` }}
                      styles={{ body: { padding: 12 } }}
                    >
                      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)', marginBottom: 6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                        <span className="subtle-text" style={{ fontSize: 11 }}>{item.owner_name}</span>
                        {item.priority && item.priority !== '中' && <Tag color={item.priority === '高' ? 'var(--up)' : 'var(--mute)'} style={{ fontSize: 10, lineHeight: '16px', padding: '0 4px', margin: 0 }}>{item.priority}</Tag>}
                      </div>
                      <Progress percent={item.progress_pct} strokeColor={getProgressColor(item.progress_pct)} size="small" style={{ marginBottom: 4 }} />
                      {/* 闭环字段 */}
                      {(item.next_action || item.block_reason) && <div style={{ fontSize: 11, color: 'var(--up)', marginTop: 4 }}>➡{item.next_action || item.block_reason}</div>}
                      {item.decision_needed && <Tag color="var(--graphite)" style={{ fontSize: 10, margin: 0, marginTop: 4 }}>需决策</Tag>}
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4, marginTop: 8 }}>
                        <Tooltip title="查看"><EyeOutlined style={{ cursor: 'pointer', color: 'var(--dim)' }} onClick={() => showDetail(item)} /></Tooltip>
                        {isDeptManager && <Tooltip title="更新"><FormOutlined style={{ cursor: 'pointer', color: 'var(--up)' }} onClick={() => openTodayUpdate(item)} /></Tooltip>}
                      </div>
                    </Card>
                  );
                })}
              </div>
            </Col>
          );
        })}
      </Row>
    );
  };

  // ===== 卡片视图 — 统一展示本周+下周 =====
  const renderCardView = () => (
    <Row gutter={[16, 16]}>
      {data.length === 0 && (
        <Col span={24}>
          <EmptyState variant="projects" description="暂无项目数据" />
        </Col>
      )}
      {data.map(item => {
        const sc = getStatusStyle(item.status);
        return (
          <Col xs={24} sm={12} lg={8} xl={6} key={item.id}>
            <Card
              className="surface-card hover-lift"
              style={{ borderLeft: `3px solid ${sc.border}`, height: '100%' }}
              styles={{ body: { padding: 20 } }}
              actions={[
                <Tooltip key="view" title="查看"><EyeOutlined onClick={() => showDetail(item)} /></Tooltip>,
                ...(isDeptManager ? [
                  <Tooltip key="today" title="今日更新"><FormOutlined onClick={() => openTodayUpdate(item)} /></Tooltip>,
                  ...(isMobile ? [
                    <Dropdown key="more" menu={{ items: [
                      { key: 'edit', label: '编辑', icon: <EditOutlined />, onClick: () => handleEdit(item) },
                      { key: 'del', label: '删除', icon: <DeleteOutlined style={{ color: 'var(--up)' }} />, danger: true, onClick: () => { Modal.confirm({ title: '确认删除', content: `确定删除项目「${item.name}」？`, okType: 'danger', onOk: () => handleDelete(item.id) }); } }
                    ] }}>
                      <MoreOutlined />
                    </Dropdown>
                  ] : [
                    <Tooltip key="edit" title="编辑"><EditOutlined onClick={() => handleEdit(item)} /></Tooltip>,
                    <Popconfirm key="del" title="确定删除该项目？" onConfirm={() => handleDelete(item.id)} okType="danger"><DeleteOutlined style={{ color: 'var(--up)', cursor: 'pointer' }} /></Popconfirm>
                  ])
                ] : [])
              ]}
            >
              {/* 项目名 + 类型 + 状态 */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 }}>
                <div style={{ flex: 1, marginRight: 8 }}>
                  <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</div>
                </div>
                <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                  {item.type === '下周重点' && <Tag color="var(--graphite)" style={{ fontSize: 11 }}>下周</Tag>}
                  <Tag color={sc.tag}>{item.status}</Tag>
                </div>
              </div>

              {/* 负责人 + 截止 — 2个核心信息 */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, fontSize: 13 }}>
                <span className="subtle-text">{item.owner_name || '-'}</span>
                {item.due_date && (
                  <span className="subtle-text" style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
                    截止 {item.due_date}
                    {item.days_until_due !== undefined && (
                      <Tag color={item.days_until_due < 0 ? 'var(--down)' : item.days_until_due <= 3 ? 'var(--downSoft)' : 'var(--mute)'} style={{ fontSize: 10, lineHeight: '16px', padding: '0 4px', margin: 0 }}>
                        {item.days_until_due < 0 ? `逾期${Math.abs(item.days_until_due)}天` : item.days_until_due === 0 ? '今天到期' : `剩${item.days_until_due}天`}
                      </Tag>
                    )}
                  </span>
                )}
              </div>

              {/* V4 闭环字段：优先级 + 需决策 */}
              {(item.priority !== '中' || item.decision_needed) && (
                <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
                  {item.priority && item.priority !== '中' && <Tag color={item.priority === '高' ? 'var(--up)' : 'var(--mute)'} style={{ fontSize: 11, lineHeight: '16px', padding: '0 6px', margin: 0 }}>{item.priority}优先</Tag>}
                  {item.decision_needed && <Tag color="var(--graphite)" style={{ fontSize: 11, lineHeight: '16px', padding: '0 6px', margin: 0 }}>需决策</Tag>}
                </div>
              )}

              {/* 进度条 — 点击可就地编辑 */}
              {editingProgressId === item.id ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10 }}>
                    <InputNumber
                      min={0} max={100}
                      value={editingProgressValue}
                      onChange={(v) => setEditingProgressValue(v)}
                      size="small"
                      style={{ width: 70 }}
                      onPressEnter={() => handleProgressSave(item.id)}
                    />
                    <span style={{ fontSize: 12, color: 'var(--dim)' }}>%</span>
                    <Button type="link" size="small" onClick={() => handleProgressSave(item.id)}>保存</Button>
                    <Button type="link" size="small" onClick={() => setEditingProgressId(null)}>取消</Button>
                  </div>
                ) : (
                  <Tooltip title={isDeptManager ? '点击编辑进度' : ''}>
                    <div onClick={() => handleProgressClick(item)} style={{ cursor: isDeptManager ? 'pointer' : 'default' }}>
                      <Progress
                        percent={item.progress_pct}
                        strokeColor={getProgressColor(item.progress_pct)}
                        trailColor="var(--sunk)"
                        size="small"
                        style={{ marginBottom: 10 }}
                      />
                    </div>
                  </Tooltip>
                )}

              {/* 本周进展摘要 — 点击可快速更新 */}
              {item.weekly_progress && (
                <Tooltip title={isDeptManager ? '点击每日更新' : ''}>
                  <div
                    onClick={() => isDeptManager && openTodayUpdate(item)}
                    style={{ background: 'var(--sunk)', padding: '6px 10px', borderRadius: 0, fontSize: 12, color: 'var(--dim)', marginBottom: 8, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', cursor: isDeptManager ? 'pointer' : 'default' }}
                  >
                    {item.weekly_progress}
                  </div>
                </Tooltip>
              )}
              {!item.weekly_progress && isDeptManager && (
                <Button type="dashed" size="small" block style={{ marginBottom: 8, fontSize: 12 }} onClick={() => openTodayUpdate(item)}>
                  + 补充进展
                </Button>
              )}

              {/* 下周重点工作摘要 */}
              {item.next_week_focus && (
                <div style={{ background: 'var(--upWash)', padding: '6px 10px', borderRadius: 0, fontSize: 12, color: 'var(--up)', marginBottom: 8, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                  {item.next_week_focus}
                </div>
              )}

              {/* 目标 — 一行概括 */}
              {item.goal && (
                <div className="subtle-text" style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {item.goal}
                </div>
              )}

              {/* V4 闭环字段：下一步动作/待解决 */}
              {(item.next_action || item.block_reason) && (
                <div style={{ background: 'var(--upWash)', padding: '6px 10px', borderRadius: 0, fontSize: 12, color: 'var(--up)', marginTop: 8, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                  ➡{item.next_action || item.block_reason}
                </div>
              )}

              {/* 底部时间标签行 */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--sunk)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  {item.updated_at && (
                    <span className="subtle-text" style={{ fontSize: 11 }}>
                      {dayjs(item.updated_at).fromNow()}
                    </span>
                  )}
                  {/* 长期未更新提醒 — 替代纯"7天内到期"逻辑 */}
                  {item.updated_at && (() => {
                    const daysSince = dayjs().diff(dayjs(item.updated_at), 'days');
                    if (daysSince >= 14 && item.status !== '完成') return <Tag color="var(--down)" style={{ margin: 0, fontSize: 10, lineHeight: '16px', padding: '0 4px' }}>{daysSince}天未更新</Tag>;
                    if (daysSince >= 10 && item.status !== '完成') return <Tag color="var(--graphite)" style={{ margin: 0, fontSize: 10, lineHeight: '16px', padding: '0 4px' }}>{daysSince}天未更新</Tag>;
                    if (daysSince >= 7 && item.status !== '完成') return <Tag color="default" style={{ margin: 0, fontSize: 10, lineHeight: '16px', padding: '0 4px' }}>{daysSince}天未更新</Tag>;
                    return null;
                  })()}
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  {item.is_risk && <Tag color="var(--down)" style={{ margin: 0, fontSize: 11 }}><WarningOutlined /> 风险</Tag>}
                  {item.is_due_soon && !item.is_risk && <Tag color="var(--downSoft)" style={{ margin: 0, fontSize: 11 }}>临期</Tag>}
                </div>
              </div>
            </Card>
          </Col>
        );
      })}
    </Row>
  );

  // ===== 表格视图 =====
  const columns = [
    { title: '部门', dataIndex: ['Department', 'name'], key: 'dept', width: 90 },
    { title: '类型', dataIndex: 'type', key: 'type', width: 110, render: (t) => t === '下周重点' ? <Tag color="var(--graphite)">下周</Tag> : t },
    { title: '项目名称', dataIndex: 'name', key: 'name', width: 180 },
    { title: '负责人', dataIndex: 'owner_name', key: 'owner', width: 80 },
    { title: '进度', dataIndex: 'progress_pct', key: 'progress', width: 140, render: (pct) => <Progress percent={pct} strokeColor={getProgressColor(pct)} size="small" /> },
    { title: '状态', dataIndex: 'status', key: 'status', width: 80, render: (s) => <Tag color={getStatusStyle(s).tag}>{s}</Tag> },
    { title: '截止', dataIndex: 'due_date', key: 'due', width: 120, render: (due, r) => {
      if (!due) return '-';
      const daysLeft = r.days_until_due;
      const tag = daysLeft !== undefined
        ? <Tag color={daysLeft < 0 ? 'var(--down)' : daysLeft <= 3 ? 'var(--downSoft)' : 'var(--mute)'} style={{ fontSize: 10, lineHeight: '16px', padding: '0 4px', marginLeft: 4 }}>
            {daysLeft < 0 ? `逾期${Math.abs(daysLeft)}天` : daysLeft === 0 ? '今天' : `剩${daysLeft}天`}
          </Tag>
        : null;
      return <span>{due}{tag}</span>;
    }},
    {
      title: '操作', key: 'action', width: 180, fixed: 'right',
      render: (_, r) => (
        <span>
          <Button type="link" icon={<EyeOutlined />} onClick={() => showDetail(r)}>详情</Button>
          {isDeptManager && <Button type="link" icon={<EditOutlined />} onClick={() => handleEdit(r)}>编辑</Button>}
          {isDeptManager && <Popconfirm title={`确定删除该项目？`} onConfirm={() => handleDelete(r.id)} okType="danger"><Button type="link" danger icon={<DeleteOutlined />}>删除</Button></Popconfirm>}
        </span>
      )
    }
  ];

  return (
    <div className="app-page">
      <PageHeader help="projects"
        title="项目推进"
        subtitle="项目数据的唯一维护入口 · 其他页面的项目信息均自动引用此处数据"
        extra={[
          <Select key="q" value={filters.quarter} onChange={(v) => setFilters({ ...filters, quarter: v })} style={{ width: 100 }}>
            <Option value="Q1">Q1</Option><Option value="Q2">Q2</Option><Option value="Q3">Q3</Option><Option value="Q4">Q4</Option>
          </Select>,
          <Select key="sort" value={sortMode} onChange={(v) => setSortMode(v)} style={{ width: 120 }}>
            <Option value="priority">管理优先级</Option>
            <Option value="time">更新时间</Option>
          </Select>,
          <Button
            key="view"
            icon={viewMode === 'card' ? <UnorderedListOutlined /> : viewMode === 'table' ? <ColumnWidthOutlined /> : <AppstoreOutlined />}
            onClick={() => setViewMode(viewMode === 'card' ? 'table' : viewMode === 'table' ? 'kanban' : 'card')}
          >
            {viewMode === 'card' ? '列表' : viewMode === 'table' ? '看板' : '卡片'}
          </Button>,
          <Button key="ai_risk" icon={<RobotOutlined />} onClick={() => window.__aiAssistant?.openDrawer('risk_closure')}>AI 风险</Button>,
          isDeptManager && (
            <Button key="add" type="primary" icon={<PlusOutlined />} onClick={() => {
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
            }}>
              新增项目
            </Button>
          ),
        ]}
      />

      {/* 筛选栏：部门 + 状态标签 + 搜索 */}
      <Card className="surface-card" styles={{ body: { padding: '12px 16px' } }} style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <Select
          placeholder="选择部门"
          value={filters.dept_id}
          onChange={(v) => setFilters({ ...filters, dept_id: v })}
          style={{ width: 140 }}
          allowClear
        >
          {(departments || []).map(d => (
            <Option key={d.id} value={d.id}>{d.name}</Option>
          ))}
        </Select>
        {['未启动', '进行中', '合作中', '风险', '完成'].map(s => (
          <Tag.CheckableTag
            key={s}
            checked={filters.status === s}
            onChange={(checked) => setFilters({ ...filters, status: checked ? s : undefined })}
            style={{ padding: '2px 10px', borderRadius: 0, border: '1px solid var(--line)', fontSize: 12 }}
          >
            {s}
          </Tag.CheckableTag>
        ))}
        <Input.Search
          placeholder="搜索项目/负责人"
          allowClear
          onSearch={(v) => setSearchText(v)}
          onChange={(e) => { if (!e.target.value) setSearchText(''); }}
          style={{ width: 200 }}
        />
      </div>
      </Card>

      {viewMode === 'card' ? renderCardView() : viewMode === 'kanban' ? renderKanbanView() : (
        <PanelCard>
          <div className="ant-table-wrapper">
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>{columns.map(c => <th key={c.key} style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 13, color: 'var(--ink)' }}>{c.title}</th>)}</tr>
              </thead>
              <tbody>
                {data.map(item => (
                  <tr key={item.id} style={{ borderBottom: '1px solid var(--sunk)' }}>
                    {columns.map(c => (
                      <td key={c.key} style={{ padding: '10px 8px', fontSize: 13 }}>
                        {c.render ? c.render(item[c.dataIndex], item) : (c.dataIndex instanceof Array ? item[c.dataIndex[0]]?.[c.dataIndex[1]] : item[c.dataIndex])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </PanelCard>
      )}

      {/* 详情抽屉 */}
      <Drawer
        title={detailRecord?.name || '项目详情'}
        open={drawerVisible}
        onClose={() => { setDrawerVisible(false); setDetailRecord(null); }}
        width={560}
        extra={detailRecord ? (
          <Space>
            <Button icon={<RobotOutlined />} loading={aiDiagnosisLoading} onClick={() => handleAiDiagnosis(detailRecord)}>AI 诊断</Button>
            <Tooltip title="基于本项目已录入的信息，分析可延展的业务机会">
              <Button icon={<BulbOutlined />} loading={oppLoading} onClick={() => handleOpportunities(detailRecord)}>延展机会</Button>
            </Tooltip>
            {compassUrl && canVerifyDirection(detailRecord) && (
              <Tooltip title="用商机罗盘验证这个方向的市场大盘（外部工具，仅适用于方向未定的拓新项目）">
                <Button icon={<CompassOutlined />} onClick={() => handleCompass(detailRecord)}>方向验证</Button>
              </Tooltip>
            )}
            {isDeptManager && <Button type="primary" icon={<EditOutlined />} onClick={() => { setDrawerVisible(false); handleEdit(detailRecord); }}>编辑</Button>}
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
                      <div style={{ marginBottom: 20, padding: 14, background: 'var(--bg-muted, var(--sunk))', borderRadius: 0, border: '1px solid var(--border-1, var(--line))' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                          <span style={{ fontWeight: 600, fontSize: 14 }}>延展机会</span>
                          <span style={{ fontSize: 12, color: 'var(--text-3, var(--dim))' }}>
                            AI 基于本项目信息生成 · 仅供参考，需人工判断
                          </span>
                        </div>
                        {oppResult.insufficient && !oppResult.opportunities?.length ? (
                          <div style={{ fontSize: 13, color: 'var(--text-3, var(--dim))' }}>{oppResult.note}</div>
                        ) : (
                          (oppResult.opportunities || []).map((o, i) => (
                            <div key={i} style={{ padding: '10px 0', borderTop: i ? '1px solid var(--border-1, var(--line))' : 'none' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                                <Tag color={o.confidence === 'high' ? 'var(--up)' : o.confidence === 'medium' ? 'var(--graphite)' : 'var(--mute)'} style={{ margin: 0 }}>
                                  {o.confidence === 'high' ? '依据充分' : o.confidence === 'medium' ? '方向成立' : '仅为线索'}
                                </Tag>
                                <span style={{ fontWeight: 600, fontSize: 14 }}>{o.title}</span>
                              </div>
                              <div style={{ fontSize: 13, color: 'var(--text-2, var(--dim))', lineHeight: 1.7 }}>{o.rationale}</div>
                              {o.action && <div style={{ fontSize: 13, marginTop: 4 }}><b>建议动作：</b>{o.action}</div>}
                            </div>
                          ))
                        )}
                      </div>
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 24 }}>
                      <Badge color={getStatusStyle(detailRecord.status).dot} />
                      <Tag color={getStatusStyle(detailRecord.status).tag} style={{ fontSize: 14, padding: '2px 12px' }}>{detailRecord.status}</Tag>
                      <Tag>{detailRecord.Department?.name}</Tag>
                      <span className="subtle-text">{detailRecord.owner_name}</span>
                    </div>
                    <Progress percent={detailRecord.progress_pct} strokeColor={getProgressColor(detailRecord.progress_pct)} style={{ marginBottom: 24 }} />
                    <Descriptions column={2} bordered size="small" styles={{ label: { fontWeight: 600, background: 'var(--sunk)', color: 'var(--ink)' } }}>
                      <Descriptions.Item label="项目类型" span={1}>{detailRecord.type}</Descriptions.Item>
                      <Descriptions.Item label="预计完成" span={1}>
                        {detailRecord.due_date || '-'}
                        {detailRecord.days_until_due !== undefined && (
                          <Tag color={detailRecord.days_until_due < 0 ? 'var(--down)' : detailRecord.days_until_due <= 3 ? 'var(--downSoft)' : 'var(--mute)'} style={{ marginLeft: 8, fontSize: 11 }}>
                            {detailRecord.days_until_due < 0 ? `逾期${Math.abs(detailRecord.days_until_due)}天` : detailRecord.days_until_due === 0 ? '今天到期' : `剩${detailRecord.days_until_due}天`}
                          </Tag>
                        )}
                      </Descriptions.Item>
                      <Descriptions.Item label="工作目标" span={2}>
                        <div style={{ whiteSpace: 'pre-wrap' }}>{detailRecord.goal || '-'}</div>
                      </Descriptions.Item>
                      <Descriptions.Item label={detailRecord.type === '下周重点' ? '计划/进展' : '本周进展'} span={2}>
                        <div style={{ whiteSpace: 'pre-wrap' }}>{detailRecord.weekly_progress || '-'}</div>
                      </Descriptions.Item>
                      <Descriptions.Item label="下周重点工作" span={2}>
                        <div style={{ whiteSpace: 'pre-wrap' }}>{detailRecord.next_week_focus || '-'}</div>
                      </Descriptions.Item>
                      <Descriptions.Item label="风险与问题" span={2}>
                        <div style={{ whiteSpace: 'pre-wrap', color: detailRecord.risk_desc ? 'var(--down)' : 'var(--faint)' }}>
                          {detailRecord.risk_desc || '无'}
                        </div>
                      </Descriptions.Item>
                      {/* V4 闭环字段 */}
                      <Descriptions.Item label="优先级" span={1}>
                        <Tag color={detailRecord.priority === '高' ? 'var(--up)' : detailRecord.priority === '低' ? 'var(--mute)' : 'var(--graphite)'}>{detailRecord.priority || '中'}</Tag>
                      </Descriptions.Item>
                      <Descriptions.Item label="需决策" span={1}>
                        <Tag color={detailRecord.decision_needed ? 'var(--downSoft)' : 'var(--mute)'}>{detailRecord.decision_needed ? '是' : '否'}</Tag>
                      </Descriptions.Item>
                      {(detailRecord.next_action || detailRecord.block_reason) && (
                        <Descriptions.Item label="下一步/待解决" span={2}>
                          <div style={{ whiteSpace: 'pre-wrap', color: 'var(--up)' }}>{detailRecord.next_action || detailRecord.block_reason}</div>
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label="上次更新" span={1}>
                        <span style={{ fontSize: 12, color: 'var(--dim)' }}>{detailRecord.updated_at ? dayjs(detailRecord.updated_at).fromNow() : '-'}</span>
                      </Descriptions.Item>
                      <Descriptions.Item label="状态标记" span={1}>
                        <span>
                          {detailRecord.is_risk && <Tag color="var(--down)" style={{ marginRight: 4 }}>风险</Tag>}
                          {detailRecord.is_due_soon && <Tag color="var(--downSoft)" style={{ marginRight: 4 }}>临期</Tag>}
                          {detailRecord.severe_warning && <Tag color="var(--down)">严重预警</Tag>}
                          {!detailRecord.is_risk && !detailRecord.is_due_soon && !detailRecord.severe_warning && <Tag>正常</Tag>}
                        </span>
                      </Descriptions.Item>
                    </Descriptions>
                  </div>
                )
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
          />
        )}
      </Drawer>

      <Modal
        title="项目 AI 诊断"
        open={aiDiagnosisVisible}
        onCancel={() => setAiDiagnosisVisible(false)}
        footer={<Button type="primary" onClick={() => setAiDiagnosisVisible(false)}>关闭</Button>}
        width={720}
      >
        <div style={{ color: 'var(--dim)', marginBottom: 12 }}>以下为只读建议，不会自动修改项目或创建待办。</div>
        <Card size="small" style={{ marginBottom: 12 }}>
          <div style={{ fontWeight: 700, marginBottom: 8 }}>{aiDiagnosis?.headline || '暂无诊断'}</div>
          {aiDiagnosis?.rawAnalysis?.diagnosis_summary && <div>{aiDiagnosis.rawAnalysis.diagnosis_summary}</div>}
        </Card>
        {(aiDiagnosis?.cards || []).map(card => (
          <Card key={card.id || card.title} size="small" title={card.title} style={{ marginBottom: 12 }}>
            <div style={{ whiteSpace: 'pre-wrap' }}>{card.description}</div>
            {(card.meta?.meeting_questions || []).length > 0 && <div style={{ marginTop: 8, color: 'var(--up)' }}>追问：{card.meta.meeting_questions.join('；')}</div>}
          </Card>
        ))}
        {(aiDiagnosis?.suggestedActions || []).length > 0 && (
          <Card size="small" title="可确认生成的建议">
            {aiDiagnosis.suggestedActions.map(action => (
              <div key={action.key} style={{ marginBottom: 8 }}>
                <Tag color="var(--graphite)">需确认</Tag>{action.label}
              </div>
            ))}
          </Card>
        )}
      </Modal>

      {/* 编辑弹窗 */}
      <Modal
        title={editingRecord ? '编辑项目' : '新增项目'}
        open={modalVisible}
        onOk={() => form.submit()}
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
        >
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="dept_id" label="部门" rules={[{ required: true }]} initialValue={1}>
                <DepartmentSelect />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="quarter" label="所属季度" rules={[{ required: true }]} initialValue={currentQuarter}>
                <Select><Option value="Q1">Q1</Option><Option value="Q2">Q2</Option><Option value="Q3">Q3</Option><Option value="Q4">Q4</Option></Select>
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="type" label="项目类型" rules={[{ required: true }]}>
            <Select placeholder="选择类型">
              <Option value="新客拓展">新客拓展</Option>
              <Option value="渠道合作">渠道合作</Option>
              <Option value="产品迭代">产品迭代</Option>
              <Option value="运营优化">运营优化</Option>
              <Option value="下周重点">下周重点</Option>
              <Option value="其他">其他</Option>
            </Select>
          </Form.Item>
          <Form.Item name="name" label="项目名称" rules={[{ required: true }]}>
            <Input placeholder="项目/工作名称" />
          </Form.Item>
          <Form.Item name="owner_name" label="负责人" rules={[{ required: true }]}>
            <Input />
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
                <InputNumber min={0} max={100} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="status" label="状态" initialValue="进行中">
                <Select>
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
                  <DatePicker style={{ width: '100%' }} placeholder="选择日期" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="risk_desc" label="风险与问题"><TextArea rows={3} /></Form.Item>

          {/* V4 闭环字段 */}
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="priority" label="优先级" initialValue="中">
                <Select>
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
                <DatePicker style={{ width: '100%' }} placeholder="选择日期" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="next_action" label="下一步/待解决"><TextArea rows={2} placeholder="下一步要做什么、有什么阻塞..." /></Form.Item>

          {/* 同步选项 */}
          <div style={{ background: 'var(--sunk)', borderRadius: 0, padding: 12, marginTop: 8 }}>
            <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8, color: 'var(--ink)' }}>同步选项</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <Form.Item name="sync_to_monthly" valuePropName="checked" initialValue={false} noStyle>
                <Checkbox />
              </Form.Item>
              <span style={{ fontSize: 13, color: 'var(--ink)' }}>同步进展到本月月度任务</span>
              <Tooltip title="开启后，项目进展将同步追加到关联的月度任务「实际完成情况」中">
                <QuestionCircleOutlined style={{ color: 'var(--faint)', cursor: 'help' }} />
              </Tooltip>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Form.Item name="sync_to_achievement" valuePropName="checked" initialValue={false} noStyle>
                <Checkbox />
              </Form.Item>
              <span style={{ fontSize: 13, color: 'var(--ink)' }}>同步进展到本季季度成果</span>
              <Tooltip title="开启后，项目进展将同步追加到关联的季度成果「成果描述」中">
                <QuestionCircleOutlined style={{ color: 'var(--faint)', cursor: 'help' }} />
              </Tooltip>
            </div>
          </div>
        </Form>
      </Modal>

      {/* ===== 每日更新 Drawer ===== */}
      <Drawer
        title={todayUpdateItem ? `每日更新：${todayUpdateItem.name}` : '每日更新'}
        open={todayUpdateVisible}
        onClose={() => { setTodayUpdateVisible(false); setTodayUpdateItem(null); setTodayDailyInput(''); setTodaySyncMonthly(false); setTodaySyncAchievement(false); }}
        width={520}
        extra={<Button type="primary" onClick={handleTodayUpdate} disabled={!todayDailyInput.trim()}>保存更新</Button>}
      >
        {todayUpdateItem && (
          <div>
            {/* 项目基本信息（只读） */}
            <div style={{ marginBottom: 20, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Tag color={getStatusStyle(todayUpdateItem.status).tag}>{todayUpdateItem.status}</Tag>
              <Tag>{todayUpdateItem.Department?.name}</Tag>
              <span className="subtle-text">{todayUpdateItem.owner_name}</span>
              {todayUpdateItem.due_date && (
                <span className="subtle-text" style={{ fontSize: 12 }}>截止 {todayUpdateItem.due_date}</span>
              )}
            </div>

            {/* 进度（只读） */}
            <div style={{ marginBottom: 16 }}>
              <Progress percent={todayUpdateItem.progress_pct} strokeColor={getProgressColor(todayUpdateItem.progress_pct)} />
            </div>

            {/* 本周进展（只读） */}
            {todayUpdateItem.weekly_progress && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6, color: 'var(--ink)' }}>本周进展</div>
                <div style={{ background: 'var(--sunk)', padding: '10px 12px', borderRadius: 0, fontSize: 13, color: 'var(--ink)', whiteSpace: 'pre-wrap', maxHeight: 120, overflow: 'auto' }}>
                  {todayUpdateItem.weekly_progress}
                </div>
              </div>
            )}

            {/* 风险与问题（只读） */}
            {todayUpdateItem.risk_desc && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6, color: 'var(--up)' }}>风险与问题</div>
                <div style={{ background: 'var(--upWash)', padding: '10px 12px', borderRadius: 0, fontSize: 13, color: 'var(--up)', whiteSpace: 'pre-wrap' }}>
                  {todayUpdateItem.risk_desc}
                </div>
              </div>
            )}

            {/* 下周重点工作（只读） */}
            {todayUpdateItem.next_week_focus && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6, color: 'var(--up)' }}>下周重点工作</div>
                <div style={{ background: 'var(--upWash)', padding: '10px 12px', borderRadius: 0, fontSize: 13, color: 'var(--upSoft)', whiteSpace: 'pre-wrap' }}>
                  {todayUpdateItem.next_week_focus}
                </div>
              </div>
            )}

            {/* 下一步/待解决（只读） */}
            {(todayUpdateItem.next_action || todayUpdateItem.block_reason) && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6, color: 'var(--up)' }}>➡下一步/待解决</div>
                <div style={{ background: 'var(--upWash)', padding: '10px 12px', borderRadius: 0, fontSize: 13, color: 'var(--upSoft)', whiteSpace: 'pre-wrap' }}>
                  {todayUpdateItem.next_action || todayUpdateItem.block_reason}
                </div>
              </div>
            )}

            {/* 分隔线 */}
            <div style={{ borderTop: '2px solid var(--line)', margin: '16px 0', paddingTop: 16 }}>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 10, color: 'var(--ink)' }}>
                ➕ 每日更新
                <span className="subtle-text" style={{ fontWeight: 400, fontSize: 12, marginLeft: 8 }}>追加模式，不会覆盖已有内容</span>
              </div>
              <Input.TextArea
                rows={4}
                value={todayDailyInput}
                onChange={(e) => setTodayDailyInput(e.target.value)}
                placeholder="输入今日进展，保存时自动追加 [日期] 前缀..."
                autoFocus
              />
            </div>

            {/* 同步选项 */}
            <div style={{ background: 'var(--sunk)', borderRadius: 0, padding: 12, marginTop: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <Checkbox
                  checked={todaySyncMonthly}
                  onChange={(e) => setTodaySyncMonthly(e.target.checked)}
                />
                <span style={{ fontSize: 13, color: 'var(--ink)' }}>同步进展到本月月度任务</span>
                <Tooltip title="开启后，本次进展内容将追加到该项目关联的月度任务「实际完成情况」中">
                  <QuestionCircleOutlined style={{ color: 'var(--faint)', cursor: 'help' }} />
                </Tooltip>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Checkbox
                  checked={todaySyncAchievement}
                  onChange={(e) => setTodaySyncAchievement(e.target.checked)}
                />
                <span style={{ fontSize: 13, color: 'var(--ink)' }}>同步进展到本季季度成果</span>
                <Tooltip title="开启后，本次进展内容将追加到该项目关联的季度成果「成果描述」中">
                  <QuestionCircleOutlined style={{ color: 'var(--faint)', cursor: 'help' }} />
                </Tooltip>
              </div>
            </div>

            {/* 工作目标（只读参考） */}
            {todayUpdateItem.goal && (
              <div style={{ background: 'var(--sunk)', borderRadius: 0, padding: 12, marginTop: 12, fontSize: 12 }}>
                <span style={{ fontWeight: 600, color: 'var(--ink)' }}>工作目标：</span>
                <span style={{ color: 'var(--dim)' }}>{todayUpdateItem.goal}</span>
              </div>
            )}
          </div>
        )}
      </Drawer>

      {/* 日期更新记录弹卡 */}
      <Modal
        title={`${selectedDate} 更新记录`}
        open={logModalVisible}
        onCancel={() => setLogModalVisible(false)}
        footer={null}
        width={480}
      >
        {selectedDateLogs.length === 0 && <div style={{ textAlign: 'center', color: 'var(--faint)', padding: 24 }}>当日无更新记录</div>}
        {selectedDateLogs.map((log, idx) => (
          <div key={log.id} style={{ marginBottom: 16, padding: 16, background: 'var(--sunk)', borderRadius: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--ink)', marginBottom: 8 }}>
              第 {idx + 1} 条更新 <span className="subtle-text" style={{ fontWeight: 400 }}>{dayjs(log.created_at).format('HH:mm')}</span>
            </div>
            {log.progress_content && (
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 12, color: 'var(--dim)', marginBottom: 4 }}>进展</div>
                <div style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{log.progress_content}</div>
              </div>
            )}
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12 }}>
              {log.status && <Tag color={getStatusStyle(log.status).tag}>{log.status}</Tag>}
              {log.progress_pct !== null && <Tag>进度 {log.progress_pct}%</Tag>}
              {log.risk_desc && <Tag color="var(--down)">风险</Tag>}
            </div>
            {log.risk_desc && (
              <div style={{ marginTop: 8, fontSize: 12, color: 'var(--up)', whiteSpace: 'pre-wrap' }}>{log.risk_desc}</div>
            )}
            {log.next_action && (
              <div style={{ marginTop: 8, fontSize: 12, color: 'var(--up)' }}>➡下一步：{log.next_action}</div>
            )}
          </div>
        ))}
      </Modal>
    </div>
  );
}

export default ProjectPage;
