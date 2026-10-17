import SurfaceModal from '../components/ui/SurfaceModal';
import { useSearchParams, useLocation, useNavigate } from 'react-router-dom';
import React, { useEffect, useMemo, useState, useRef } from 'react';
import { Row, Col, Button, Form, Input, InputNumber, Select, DatePicker, Modal, message } from 'antd';
import PanelModal from '../components/ui/PanelModal';

import { api, useAuth } from '../hooks/useAuth';
import useSubmitGuard from '../hooks/useSubmitGuard';
import dayjs from 'dayjs';
import PageHeader from '../components/ui/PageHeader';
import FilterBar, { SearchField } from '../components/ui/FilterBar';
import MoreMenu from '../components/ui/MoreMenu';
import { getStatusStyle, projectBarTone, notifyFetchError } from '../utils/constants';
import { freshText } from '../utils/projectTime';
import { quarterOfMonth } from '../utils/projectForm';
import { recoverFromConflict } from '../utils/conflict';
import { undoableDelete, withoutPending } from '../utils/undoableDelete';
import DepartmentSelect, { useDepartments } from '../components/DepartmentSelect';
import LedgerIcon from '../components/ui/LedgerIcon';
import { canUser } from '../permissions/ability';
import EmptyState from '../components/EmptyState';
import PageSkeleton from '../components/ui/PageSkeleton';

const { TextArea } = Input;

/**
 * 月度重点（2026-10 界面改版）
 * ------------------------------------------------------------------
 * 卡片墙 + 手写表格两套写法 → 统一 .dl 列表（与重点工作同一套行结构）：
 *   事项 / 负责人·部门 / 类别 / 状态（点 + 文字）/ 完成度条 / 关联项目（可点回源项目）/ 更新于
 * 整行点开详情（pd-sec 版式，顶部可跳回源项目）。完成度条与项目进度条同一套语言：
 * 颜色走 projectBarTone（按状态），本月在看时带一根「本月时间进度」刻度，不再用 80/60 的绝对阈值。
 * 表单去掉「所属季度」（由月份推出，后端也会兜底推导），文本框 2 行起自动增高。
 */
const LENSES = [
  { key: 'all', label: '全部' },
  { key: 'open', label: '未完成' },
  { key: 'risk', label: '风险' },
  { key: 'followup', label: '需跟进', hint: '未完成且没写下月跟进' },
  { key: 'done', label: '完成' },
];
const matchLens = (t, lens) => {
  if (lens === 'open') return t.status !== '完成';
  if (lens === 'risk') return t.status === '风险';
  if (lens === 'followup') return !!t.needs_followup;
  if (lens === 'done') return t.status === '完成';
  return true;
};
const oneLine = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const STATUSES = ['未启动', '进行中', '风险', '完成'];

function MonthlyTaskPage() {
  const navigate = useNavigate();
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [form] = Form.useForm();
  // 顶栏「录入」下拉走的是 ?entry=new 深链（2026-08-22 对抗审计 M3）
  const [entryParams, setEntryParams] = useSearchParams();
  const entryLocation = useLocation();
  const entryHandled = useRef(false);
  useEffect(() => {
    if (entryLocation.pathname !== '/monthly-tasks') return;
    if (entryParams.get('entry') !== 'new') {
      entryHandled.current = false;
      return;
    }
    if (entryHandled.current) return;
    entryHandled.current = true;
    setEditingRecord(null);
    setModalVisible(true);
    setTimeout(() => { try { form.resetFields(); } catch (e) { /* 忽略 */ } }, 0);
    const next = new URLSearchParams(entryParams);
    next.delete('entry');
    setEntryParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryParams, entryLocation.pathname]);
  const [editingRecord, setEditingRecord] = useState(null);
  const [detailRecord, setDetailRecord] = useState(null);
  const [lens, setLens] = useState('all');
  const [ownerFilter, setOwnerFilter] = useState(undefined);
  const [deptFilter, setDeptFilter] = useState(undefined);
  const [searchText, setSearchText] = useState('');
  const { departments } = useDepartments();
  const { user } = useAuth();
  // 写按钮按权限点判（r7 M-23）
  const canCreateTask = canUser(user, 'monthly_task.create');
  const canUpdateTask = canUser(user, 'monthly_task.update');
  const canDeleteTask = canUser(user, 'monthly_task.delete');

  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const [filters, setFilters] = useState({ month: currentMonth });

  // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchData 每次渲染新建，依赖它会每次渲染都重拉；它读的状态就是这里列出的依赖
  useEffect(() => { fetchData(); }, [filters]);

  // 本月为空时，告诉用户最近哪个月有记录，一键切过去
  const [latestMonth, setLatestMonth] = useState(null);
  // 切月份时慢的旧响应后到会把上一个月的清单钉在新月份标题下，只认最后一次筛选
  const dataSeq = useRef(0);
  const loadedMonth = useRef(null);
  const [loadError, setLoadError] = useState(null);
  const fetchData = async () => {
    const seq = ++dataSeq.current;
    setLoading(true);
    if (loadedMonth.current !== filters.month) { setData([]); setLatestMonth(null); loadedMonth.current = filters.month; }
    try {
      const res = await api.get('/monthly-tasks', { params: filters });
      if (seq !== dataSeq.current) return;
      if (res.code === 0) {
        setData(withoutPending(res.data, 'monthly'));
        if (Array.isArray(res.data) && res.data.length === 0 && filters.month) {
          const yr = Number(String(filters.month).slice(0, 4));
          const years = await Promise.all([yr, yr - 1].map(year => api.get('/monthly-tasks', { params: { year } }).catch(() => null)));
          if (seq !== dataSeq.current) return;
          const rows = years.flatMap(result => Array.isArray(result?.data) ? result.data : []);
          const months = [...new Set(rows.map((r) => r.month).filter(Boolean))].sort().reverse();
          setLatestMonth(months.find((m) => m < filters.month) || null);
        } else {
          setLatestMonth(null);
        }
      }
    } catch (err) {
      if (seq !== dataSeq.current) return;
      // 失败必须清旧行 + 常驻错误态（审计 M-5）
      setData([]);
      setLatestMonth(null);
      setLoadError(notifyFetchError(err, '获取数据失败'));
      return;
    } finally {
      if (seq === dataSeq.current) setLoading(false);
    }
    setLoadError(null);
  };
  const fetchDataRef = useRef(fetchData);
  fetchDataRef.current = fetchData;

  // 新增是「创建」且服务端没有去重：提交期间上锁 + 弹窗 confirmLoading
  const { submit: guardedSubmit, isSubmitting } = useSubmitGuard(async (values) => {
    try {
      const month = values.month ? (dayjs.isDayjs(values.month) ? values.month.format('YYYY-MM') : values.month) : undefined;
      // 季度由月份推出：表单不再让人选（两项都必填时常常对不上）
      const payload = { ...values, month, quarter: quarterOfMonth(month) };
      if (editingRecord) {
        await api.put(`/monthly-tasks/${editingRecord.id}`, { ...payload, updated_at: editingRecord.updated_at });
        message.success('已更新');
      } else { await api.post('/monthly-tasks', payload); message.success('已创建'); }
      setModalVisible(false); setEditingRecord(null); setDetailRecord(null); form.resetFields(); fetchData();
    } catch (err) {
      if (await recoverFromConflict(err, {
        editingRecord, setEditingRecord, refetch: () => api.get('/monthly-tasks'),
        notice: '这条月度重点已被他人修改，已取回最新版本——请核对内容后重新保存',
      })) return;
      notifyFetchError(err, '操作失败');
    }
  });
  const handleSubmit = (values) => guardedSubmit(values);

  const handleEdit = (record) => {
    setEditingRecord(record);
    form.setFieldsValue({
      dept_id: record.dept_id,
      owner_name: record.owner_name,
      category: record.category,
      task: record.task,
      goal: record.goal,
      actual_result: record.actual_result,
      output: record.output,
      completion_rate: record.completion_rate,
      status: record.status,
      highlights: record.highlights,
      next_month_plan: record.next_month_plan,
      month: record.month ? dayjs(record.month, 'YYYY-MM') : undefined,
    });
    setModalVisible(true);
  };

  // 删除：确认后 8 秒内可撤销（2026-09-23）
  const handleDelete = (id) => {
    const row = data.find((x) => x.id === id);
    const short = (t) => { const v = String(t || '').replace(/\s+/g, ' ').trim(); return v.length > 16 ? `${v.slice(0, 16)}…` : v; };
    undoableDelete({
      key: `monthly:${id}`,
      label: row?.task ? `已删除「${short(row.task)}」` : '已删除月度重点',
      onHide: () => setData((prev) => prev.filter((x) => x.id !== id)),
      onRestore: () => fetchDataRef.current(),
      commit: () => api.delete(`/monthly-tasks/${id}`),
      onCommitted: () => fetchDataRef.current(),
    });
  };
  const confirmDelete = (record) => Modal.confirm({
    title: '删除这条月度重点？', content: '删除后 8 秒内可以撤销。', okText: '删除', okType: 'danger', cancelText: '取消',
    onOk: () => { setDetailRecord(null); handleDelete(record.id); },
  });

  const owners = useMemo(() => [...new Set(data.map((t) => t.owner_name).filter(Boolean))], [data]);
  const scoped = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    return data.filter((t) => (ownerFilter == null || t.owner_name === ownerFilter)
      && (deptFilter == null || t.dept_id === deptFilter)
      && (!kw || `${t.task || ''} ${t.category || ''} ${t.owner_name || ''}`.toLowerCase().includes(kw)));
  }, [data, ownerFilter, deptFilter, searchText]);
  const counts = useMemo(() => LENSES.reduce((acc, l) => { acc[l.key] = scoped.filter((t) => matchLens(t, l.key)).length; return acc; }, {}), [scoped]);
  const rows = scoped.filter((t) => matchLens(t, lens));

  // 本月时间进度刻度：只在看当月时画（往月已经走完，刻度没有信息量）
  const monthTp = filters.month === currentMonth ? Math.round((now.getDate() / dayjs(currentMonth, 'YYYY-MM').daysInMonth()) * 100) : null;
  const projectLink = (t) => (t.project_id ? `/projects?focus=${t.project_id}&year=${String(t.month || '').slice(0, 4)}&quarter=${t.quarter || quarterOfMonth(t.month) || ''}` : null);
  const goProject = (t) => { const href = projectLink(t); if (href) navigate(href); };

  const renderList = () => {
    if (loading && !data.length) return <PageSkeleton variant="list" />;
    if (!data.length) {
      return (
        loadError
          ? <EmptyState compact boxed variant="error" title="月度重点没能加载出来" reason="不代表这个月没有。点上方「重试」再读一次。" />
          : <EmptyState compact boxed variant="report" title={`${filters.month} 还没有月度重点`}
              reason={<>{canCreateTask ? '点右上「新增月度重点」立项' : ''}{latestMonth ? <>{canCreateTask ? '，或' : ''}查看最近有记录的 <button type="button" className="link-btn" onClick={() => setFilters({ ...filters, month: latestMonth })}>{latestMonth}</button></> : `${canCreateTask ? '，或' : ''}切换月份查看历史`}</>} />
      );
    }
    if (!rows.length) return <EmptyState compact boxed variant="search" title="当前视角下没有月度重点" reason="换个视角或筛选条件看看。" />;
    return (
      <div className="dl dl-v2 dl-mt" id="monthly-ledger" role="region" aria-label="月度重点列表">
        <div className="dl-head" aria-hidden="true">
          <span>事项</span><span>负责人 · 部门</span><span>类别</span><span>状态</span>
          <span>完成度{monthTp != null && <em className="dl-head-note">竖线 = 本月时间</em>}</span>
          <span className="dl-r">%</span><span>关联项目</span><span>更新于</span>
        </div>
        {rows.map((t) => {
          const pct = Math.max(0, Math.min(100, Number(t.completion_rate) || 0));
          const sub = oneLine(t.actual_result || t.goal);
          return (
            <div className="dl-row" key={t.id}
              onClick={(e) => { if (e.target.closest && e.target.closest('button, a')) return; setDetailRecord(t); }}>
              <div className="dl-c-main">
                <div className="dl-nm">
                  <button type="button" className="dl-open" title={oneLine(t.task)} onClick={() => setDetailRecord(t)}>{oneLine(t.task)}</button>
                  {t.needs_followup && <span className="dl-chip dl-chip-due" title="未完成且没写下月跟进">需跟进</span>}
                </div>
                {sub && <div className="dl-nm-sub" title={sub}>{sub}</div>}
              </div>
              <div className="dl-who"><span>{t.owner_name || '—'}</span>{t.Department?.name ? <small>{t.Department.name}</small> : null}</div>
              <div className="dl-cat" title={t.category}>{t.category || '—'}</div>
              <div className="dl-st"><i style={{ background: getStatusStyle(t.status).dot }} />{t.status}</div>
              <div className="dl-bar" title={`完成度 ${pct}%`}>
                <b style={{ width: `${pct}%`, background: `var(--${projectBarTone({ status: t.status })})` }} />
                {monthTp != null && monthTp > 0 && monthTp < 100 && t.status !== '完成' ? <u style={{ left: `${monthTp}%` }} /> : null}
              </div>
              <div className="dl-pct">{pct}%</div>
              <div className="dl-link">
                {t.project_id ? (
                  <button type="button" className="link-btn" title={t.Project?.name || '打开源项目'} onClick={() => goProject(t)}>
                    {t.Project?.name || '源项目'}
                  </button>
                ) : <span className="dl-faint">—</span>}
              </div>
              <div className="dl-fresh"><span>{freshText(t.updated_at)}</span></div>
            </div>
          );
        })}
      </div>
    );
  };

  const d = detailRecord;
  const detailMenu = d ? [
    { key: 'delete', label: '删除', danger: true, hidden: !canDeleteTask, onClick: () => confirmDelete(d) },
  ] : [];

  return (
    <div className={["app-page", 'ui-page-monthlytask'].filter(Boolean).join(' ')}>
      {loadError && (
        <div className="alert-strip" style={{ marginBottom: 12 }}>
          月度重点没能加载出来：{loadError}。下方列表此刻不可信。
          <button type="button" className="link-btn" onClick={fetchData} style={{ marginLeft: 8 }}>重试</button>
        </div>
      )}
      <PageHeader help="monthlyTask"
        title="月度重点"
        subtitle={`${filters.month} · ${data.length} 项`}
        extra={[
          <DatePicker
            key="month"
            picker="month"
            value={filters.month ? dayjs(filters.month, 'YYYY-MM') : null}
            onChange={(_, dateString) => setFilters({ ...filters, month: dateString || currentMonth })}
            format="YYYY-MM"
            placeholder="选择月份"
            style={{ width: 120 }}
            allowClear={false}
            aria-label="月份"
            className="ui-field" />,
          canCreateTask && (
            <Button key="add" type="primary" icon={<LedgerIcon name="plus" />} onClick={() => { setEditingRecord(null); form.resetFields(); setModalVisible(true); }} className="ui-control">
              新增月度重点
            </Button>
          ),
        ]}
      />

      <FilterBar lenses={LENSES} lens={lens} onLens={setLens} counts={counts} label="月度重点视角" panelId="monthly-ledger">
        <Select placeholder="部门" value={deptFilter} onChange={setDeptFilter} allowClear style={{ width: 120 }} className="ui-field" aria-label="部门"
          options={(departments || []).map((x) => ({ value: x.id, label: x.name }))} />
        <Select placeholder="负责人" value={ownerFilter} onChange={setOwnerFilter} allowClear showSearch style={{ width: 120 }} className="ui-field" aria-label="负责人"
          options={owners.map((o) => ({ value: o, label: o }))} />
        <SearchField placeholder="搜索事项" onSearch={setSearchText} live width={160} />
      </FilterBar>

      {renderList()}

      {/* 详情：pd-sec 版式（与项目详情一致），顶部可跳回源项目 */}
      <PanelModal
        title={d ? <span className="pd-title"><span className="pd-title-n">{oneLine(d.task)}</span><span className="pd-status-sm"><i style={{ background: getStatusStyle(d.status).dot }} />{d.status}</span></span> : '月度重点'}
        subtitle={d ? [d.owner_name, d.Department?.name, d.month, d.category].filter(Boolean).join(' · ') : ''}
        open={!!d}
        onClose={() => setDetailRecord(null)}
        width={560}
        className="pd-modal"
        footer={d ? (
          <div className="pm-foot pd-foot">
            <span />
            <div className="pd-foot-r">
              <MoreMenu items={detailMenu} placement="topRight" />
              {canUpdateTask && <Button type="primary" className="ui-control" onClick={() => { const r = d; setDetailRecord(null); handleEdit(r); }}>编辑</Button>}
            </div>
          </div>
        ) : null}
      >
        {d && (
          <div className="pd-ov">
            {d.project_id && (
              <button type="button" className="pd-src" onClick={() => goProject(d)}>
                <LedgerIcon name="project" /> 来自项目：<b>{d.Project?.name || `#${d.project_id}`}</b><LedgerIcon name="arrowRight" />
              </button>
            )}
            <div className="pd-bar">
              <i style={{ width: `${Math.max(0, Math.min(100, Number(d.completion_rate) || 0))}%`, background: `var(--${projectBarTone({ status: d.status })})` }} />
            </div>
            <div className="pd-scale"><b>{d.completion_rate ?? 0}%</b><span>{d.needs_followup ? '需跟进：还没写下月跟进' : `更新于 ${freshText(d.updated_at)}`}</span></div>
            {[
              ['工作目标', d.goal], ['实际完成', d.actual_result], ['成果 / 产出', d.output],
              ['亮点与问题', d.highlights], ['下月跟进', d.next_month_plan],
            ].map(([h, v]) => (
              <div className="pd-sec" key={h}>
                <h4>{h}</h4>
                <p className={v ? '' : 'pd-none'}>{v || '未填写'}</p>
              </div>
            ))}
          </div>
        )}
      </PanelModal>

      {/* 编辑弹窗：去掉「所属季度」（由月份推出），文本框 2 行起自动增高 */}
      <SurfaceModal
        title={editingRecord ? '编辑月度重点' : '新增月度重点'}
        open={modalVisible}
        onOk={() => form.submit()}
        onCancel={() => { setModalVisible(false); setEditingRecord(null); }}
        confirmLoading={isSubmitting}
        width={640}
      >
        <Form form={form} onFinish={handleSubmit} layout="vertical" className="ui-form">
          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <Form.Item name="dept_id" label="部门" rules={[{ required: true }]} initialValue={1}>
                <DepartmentSelect />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="month" label="月份" rules={[{ required: true }]} initialValue={dayjs(currentMonth, 'YYYY-MM')}
                extra={<Form.Item noStyle shouldUpdate={(a, b) => a.month !== b.month}>
                  {({ getFieldValue }) => { const m = getFieldValue('month'); const q = quarterOfMonth(m && dayjs.isDayjs(m) ? m.format('YYYY-MM') : m); return q ? `归属 ${q}` : null; }}
                </Form.Item>}>
                <DatePicker picker="month" format="YYYY-MM" style={{ width: '100%' }} className="ui-field" />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col xs={24} sm={12}><Form.Item name="owner_name" label="负责人" rules={[{ required: true }]}><Input className="ui-field" /></Form.Item></Col>
            <Col xs={24} sm={12}><Form.Item name="category" label="类别" rules={[{ required: true }]}><Input placeholder="如：客户拓展、内容运营" className="ui-field" /></Form.Item></Col>
          </Row>
          <Form.Item name="task" label="事项" rules={[{ required: true }]}><TextArea autoSize={{ minRows: 2, maxRows: 6 }} /></Form.Item>
          <Row gutter={16}>
            <Col xs={12} sm={8}>
              <Form.Item name="completion_rate" label="完成度 %" rules={[{ required: true }]} initialValue={0}>
                <InputNumber min={0} max={100} precision={0} style={{ width: '100%' }} className="ui-field" />
              </Form.Item>
            </Col>
            <Col xs={12} sm={8}>
              <Form.Item name="status" label="状态" rules={[{ required: true }]} initialValue="未启动">
                <Select className="ui-field" options={STATUSES.map((s) => ({ value: s, label: s }))} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="goal" label="工作目标"><TextArea autoSize={{ minRows: 2, maxRows: 6 }} /></Form.Item>
          <Form.Item name="actual_result" label="实际完成"><TextArea autoSize={{ minRows: 2, maxRows: 8 }} /></Form.Item>
          <Form.Item name="output" label="成果 / 产出"><TextArea autoSize={{ minRows: 2, maxRows: 6 }} /></Form.Item>
          <Form.Item name="highlights" label="亮点与问题"><TextArea autoSize={{ minRows: 2, maxRows: 6 }} /></Form.Item>
          <Form.Item name="next_month_plan" label="下月跟进"><TextArea autoSize={{ minRows: 2, maxRows: 6 }} /></Form.Item>
        </Form>
      </SurfaceModal>
    </div>
  );
}

export default MonthlyTaskPage;
