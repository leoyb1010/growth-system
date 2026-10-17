import SurfaceModal from '../components/ui/SurfaceModal';
import ReportingPeriodPicker from '../components/ui/ReportingPeriodPicker';
import { useSearchParams, useLocation, useNavigate } from 'react-router-dom';
import React, { useEffect, useMemo, useState, useRef } from 'react';
import { Row, Col, Button, Modal, Form, Input, Select, DatePicker, Checkbox, message, Table, Popconfirm } from 'antd';
import { notifyFetchError } from '../utils/constants';
import { freshText } from '../utils/projectTime';
import { undoableDelete, withoutPending } from '../utils/undoableDelete';
import { recoverFromConflict } from '../utils/conflict';
import PanelModal from '../components/ui/PanelModal';

import { api, useAuth } from '../hooks/useAuth';
import dayjs from 'dayjs';
import PageHeader from '../components/ui/PageHeader';
import FilterBar, { SearchField } from '../components/ui/FilterBar';
import MoreMenu from '../components/ui/MoreMenu';
import DepartmentSelect from '../components/DepartmentSelect';
import useSubmitGuard from '../hooks/useSubmitGuard';
import LedgerIcon from '../components/ui/LedgerIcon';
import { canUser } from '../permissions/ability';
import EmptyState from '../components/EmptyState';
import PageSkeleton from '../components/ui/PageSkeleton';

const { TextArea } = Input;

/**
 * 季度成果（2026-10 界面改版）
 * ------------------------------------------------------------------
 * 卡片墙 + 手写表格 → 统一 .dl 列表：名称 / 类型 / 负责人 / 量化结果（一行）/ 完成时间 / 草稿·下季标记。
 * 整行点开详情（pd-sec 版式，有源项目时顶部可跳回去）。
 * 语义：红只留给「达成」—— 优先级「高」改为加粗石墨描边，「下季」改为中性描边（以前都是达成红）。
 * 「季度归档」收进「···」；空态只留一个。
 */
const LENSES = [
  { key: 'all', label: '全部' },
  { key: 'confirmed', label: '已确认' },
  { key: 'draft', label: '草稿', hint: '项目完成时自动生成，待补充' },
  { key: 'next', label: '纳入下季' },
];
const matchLens = (a, lens) => {
  if (lens === 'confirmed') return a.achievement_status !== '草稿';
  if (lens === 'draft') return a.achievement_status === '草稿';
  if (lens === 'next') return !!a.include_next_quarter;
  return true;
};
const oneLine = (t) => String(t || '').replace(/\s+/g, ' ').trim();

function AchievementPage() {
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
    if (entryLocation.pathname !== '/achievements') return;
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
  const [searchText, setSearchText] = useState('');
  const [archiveModalVisible, setArchiveModalVisible] = useState(false);
  const [archives, setArchives] = useState([]);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const { user } = useAuth();
  // 写按钮按权限点判（r7 M-23）
  const canCreateAch = canUser(user, 'achievement.create');
  const canUpdateAch = canUser(user, 'achievement.update');
  const canDeleteAch = canUser(user, 'achievement.delete');
  // 季度归档走 /archives 系列接口（archive.read/create/delete，仅超管），与成果的增删改是两套权限
  const canReadArchive = canUser(user, 'archive.read');
  const canCreateArchive = canUser(user, 'archive.create');
  const canDeleteArchive = canUser(user, 'archive.delete');

  const now = new Date();
  const currentQuarter = now.getMonth() < 3 ? 'Q1' : now.getMonth() < 6 ? 'Q2' : now.getMonth() < 9 ? 'Q3' : 'Q4';
  const [filters, setFilters] = useState({ year: now.getFullYear(), quarter: '', priority: '' });

  // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchData 每次渲染新建，依赖它会每次渲染都重拉；它读的状态就是这里列出的依赖
  useEffect(() => { fetchData(); }, [filters]);

  // 季度/优先级连着改时，慢的旧响应后到会把上一组筛选的成果列在新条件下，只认最后一次
  const dataSeq = useRef(0);
  const loadedPeriodKey = useRef(null);
  const [loadError, setLoadError] = useState(null);
  const fetchData = async () => {
    const seq = ++dataSeq.current;
    setLoading(true);
    const periodKey = `${filters.year}:${filters.quarter}`;
    if (loadedPeriodKey.current !== periodKey) { setData([]); loadedPeriodKey.current = periodKey; }
    try {
      const params = { year: filters.year };
      if (filters.quarter) params.quarter = filters.quarter;
      if (filters.priority) params.priority = filters.priority;
      const res = await api.get('/achievements', { params });
      if (seq !== dataSeq.current) return;
      if (res.code === 0) setData(withoutPending(res.data, 'achievement'));
    } catch (err) {
      if (seq !== dataSeq.current) return;
      setData([]);
      setLoadError(notifyFetchError(err, '获取数据失败'));
      return;
    }
    finally { if (seq === dataSeq.current) setLoading(false); }
    setLoadError(null);
  };
  const fetchDataRef = useRef(fetchData);
  fetchDataRef.current = fetchData;

  // 创建接口后端无去重，双击就是两条重复成果——必须上提交锁（审计 FE-N2）
  const { submit: handleSubmit, isSubmitting } = useSubmitGuard(async (values) => {
    try {
      const payload = { ...values, completed_at: values.completed_at ? values.completed_at.format('YYYY-MM-DD') : null };
      if (editingRecord) {
        await api.put(`/achievements/${editingRecord.id}`, { ...payload, updated_at: editingRecord.updated_at });
        message.success('已更新');
      } else { await api.post('/achievements', payload); message.success('已创建'); }
      setModalVisible(false); setEditingRecord(null); setDetailRecord(null); form.resetFields(); fetchData();
    } catch (err) {
      if (await recoverFromConflict(err, {
        editingRecord, setEditingRecord, refetch: () => api.get('/achievements'),
        notice: '这条成果已被他人修改，已取回最新版本——请核对内容后重新保存',
      })) return;
      notifyFetchError(err, '操作失败');
    }
  });

  const handleEdit = (record) => {
    setEditingRecord(record);
    form.setFieldsValue({ ...record, completed_at: record.completed_at ? dayjs(record.completed_at) : null });
    setModalVisible(true);
  };
  const openCreate = () => { setEditingRecord(null); form.resetFields(); setModalVisible(true); };

  // 删除：确认后 8 秒内可撤销（2026-09-23）
  const handleDelete = (id) => {
    const row = data.find((x) => x.id === id);
    const short = (t) => { const v = String(t || '').replace(/\s+/g, ' ').trim(); return v.length > 16 ? `${v.slice(0, 16)}…` : v; };
    undoableDelete({
      key: `achievement:${id}`,
      label: row?.project_name ? `已删除「${short(row.project_name)}」` : '已删除季度成果',
      onHide: () => setData((prev) => prev.filter((x) => x.id !== id)),
      onRestore: () => fetchDataRef.current(),
      commit: () => api.delete(`/achievements/${id}`),
      onCommitted: () => fetchDataRef.current(),
    });
  };
  const confirmDelete = (record) => Modal.confirm({
    title: '删除这条成果？', content: '删除后 8 秒内可以撤销。', okText: '删除', okType: 'danger', cancelText: '取消',
    onOk: () => { setDetailRecord(null); handleDelete(record.id); },
  });

  // 季度归档
  const fetchArchives = async () => {
    setArchiveLoading(true);
    try {
      const res = await api.get('/archives');
      if (res.code === 0) setArchives(res.data);
    } catch (err) { notifyFetchError(err, '获取归档列表失败'); }
    finally { setArchiveLoading(false); }
  };
  const handleCreateArchive = async () => {
    try {
      // 后端 createArchive 要求 module/quarter/year 三个字段齐全；季度取当前筛选值（未筛选时取本季）
      const res = await api.post('/archives', { module: 'achievements', quarter: filters.quarter || currentQuarter, year: filters.year });
      if (res.code === 0) { message.success('归档创建成功'); fetchArchives(); }
    } catch (err) {
      notifyFetchError(err, '归档失败');
    }
  };
  const handleDeleteArchive = async (id) => {
    try {
      await api.delete(`/archives/${id}`);
      message.success('归档删除成功');
      fetchArchives();
    } catch (err) { notifyFetchError(err, '删除失败'); }
  };
  const openArchiveModal = () => { setArchiveModalVisible(true); fetchArchives(); };

  const owners = useMemo(() => [...new Set(data.map((a) => a.owner_name).filter(Boolean))], [data]);
  const scoped = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    return data.filter((a) => (ownerFilter == null || a.owner_name === ownerFilter)
      && (!kw || `${a.project_name || ''} ${a.achievement_type || ''} ${a.quantified_result || ''}`.toLowerCase().includes(kw)));
  }, [data, ownerFilter, searchText]);
  const counts = useMemo(() => LENSES.reduce((acc, l) => { acc[l.key] = scoped.filter((a) => matchLens(a, l.key)).length; return acc; }, {}), [scoped]);
  const rows = scoped.filter((a) => matchLens(a, lens));
  const sourceLink = (a) => (a.project_id ? `/projects?focus=${a.project_id}&year=${a.year || filters.year}&quarter=${a.quarter || ''}` : null);

  const renderList = () => {
    if (loading && !data.length) return <PageSkeleton variant="list" />;
    if (!data.length) {
      return (
        loadError
          ? <EmptyState compact boxed variant="error" title="季度成果没能加载出来" reason="不代表本季没有。点上方「重试」再读一次。" />
          : <EmptyState compact boxed variant="report" title={`${filters.quarter || `${filters.year} 年`}还没有季度成果`}
              reason="项目完成时会自动生成草稿，也可以手动新增。"
              extra={canCreateAch ? <button type="button" className="link-btn" onClick={openCreate}>新增成果</button> : null} />
      );
    }
    if (!rows.length) return <EmptyState compact boxed variant="search" title="当前视角下没有成果" reason="换个视角或筛选条件看看。" />;
    return (
      <div className="dl dl-v2 dl-ach" id="achievement-ledger" role="region" aria-label="季度成果列表">
        <div className="dl-head" aria-hidden="true">
          <span>名称</span><span>类型</span><span>负责人</span><span>量化结果</span><span>完成时间</span><span>标记</span>
        </div>
        {rows.map((a) => (
          <div className="dl-row" key={a.id}
            onClick={(e) => { if (e.target.closest && e.target.closest('button, a')) return; setDetailRecord(a); }}>
            <div className="dl-c-main">
              <div className="dl-nm">
                <button type="button" className="dl-open" title={a.project_name} onClick={() => setDetailRecord(a)}>{a.project_name}</button>
                {a.priority === '高' && <span className="dl-chip dl-chip-strong" title="高优先级">高</span>}
              </div>
              {a.description && <div className="dl-nm-sub" title={oneLine(a.description)}>{oneLine(a.description)}</div>}
            </div>
            <div className="dl-cat" title={a.achievement_type}>{a.achievement_type || '—'}</div>
            <div className="dl-who"><span>{a.owner_name || '—'}</span>{a.Department?.name ? <small>{a.Department.name}</small> : null}</div>
            <div className="dl-qr" title={oneLine(a.quantified_result)}>{oneLine(a.quantified_result) || <span className="dl-faint">—</span>}</div>
            <div className="dl-date">{a.completed_at ? dayjs(a.completed_at).format('MM/DD') : '—'}</div>
            <div className="dl-marks">
              {a.achievement_status === '草稿' && <span className="dl-chip">草稿</span>}
              {a.include_next_quarter && <span className="dl-chip">下季</span>}
            </div>
          </div>
        ))}
      </div>
    );
  };

  const d = detailRecord;
  const detailMenu = d ? [{ key: 'delete', label: '删除', danger: true, hidden: !canDeleteAch, onClick: () => confirmDelete(d) }] : [];

  return (
    <div className={["app-page", 'ui-page-achievement'].filter(Boolean).join(' ')}>
      {loadError && (
        <div className="alert-strip" style={{ marginBottom: 12 }}>
          季度成果没能加载出来：{loadError}。下方列表此刻不可信。
          <button type="button" className="link-btn" onClick={fetchData} style={{ marginLeft: 8 }}>重试</button>
        </div>
      )}
      <PageHeader help="achievement"
        title="季度成果"
        subtitle={`${filters.year} ${filters.quarter || '全年'} · ${data.length} 项`}
        extra={[
          <ReportingPeriodPicker key="period" year={filters.year} quarter={filters.quarter} allowAllQuarters onChange={patch => setFilters(prev => ({ ...prev, ...patch }))} />,
          <MoreMenu key="more" items={[{ key: 'archive', label: '季度归档', hidden: !canReadArchive, onClick: openArchiveModal }]} />,
          canCreateAch && (
            <Button key="add" type="primary" icon={<LedgerIcon name="plus" />} onClick={openCreate} className="ui-control">新增成果</Button>
          ),
        ]}
      />

      <FilterBar lenses={LENSES} lens={lens} onLens={setLens} counts={counts} label="成果视角" panelId="achievement-ledger">
        <Select placeholder="优先级" allowClear value={filters.priority || undefined} onChange={(v) => setFilters({ ...filters, priority: v || '' })}
          style={{ width: 120 }} className="ui-field" aria-label="优先级" options={['高', '中', '低'].map((v) => ({ value: v, label: `优先级 ${v}` }))} />
        <Select placeholder="负责人" value={ownerFilter} onChange={setOwnerFilter} allowClear showSearch style={{ width: 120 }} className="ui-field" aria-label="负责人"
          options={owners.map((o) => ({ value: o, label: o }))} />
        <SearchField placeholder="搜索成果" onSearch={setSearchText} live width={160} />
      </FilterBar>

      {renderList()}

      {/* 详情：pd-sec 版式；有源项目时顶部可跳回 */}
      <PanelModal
        title={d ? <span className="pd-title"><span className="pd-title-n">{d.project_name}</span>{d.achievement_status === '草稿' && <span className="dl-chip">草稿</span>}</span> : '季度成果'}
        subtitle={d ? [d.owner_name, d.Department?.name, `${d.year || ''} ${d.quarter || ''}`.trim(), d.achievement_type, d.priority ? `优先级 ${d.priority}` : null].filter(Boolean).join(' · ') : ''}
        open={!!d}
        onClose={() => setDetailRecord(null)}
        width={560}
        className="pd-modal"
        footer={d ? (
          <div className="pm-foot pd-foot">
            <span />
            <div className="pd-foot-r">
              <MoreMenu items={detailMenu} placement="topRight" />
              {canUpdateAch && <Button type="primary" className="ui-control" onClick={() => { const r = d; setDetailRecord(null); handleEdit(r); }}>编辑</Button>}
            </div>
          </div>
        ) : null}
      >
        {d && (
          <div className="pd-ov">
            {d.project_id && (
              <button type="button" className="pd-src" onClick={() => navigate(sourceLink(d))}>
                <LedgerIcon name="project" /> 来自项目<LedgerIcon name="arrowRight" />
              </button>
            )}
            <div className="pd-facts">
              <span>完成时间<b>{d.completed_at || '—'}</b></span>
              {d.include_next_quarter && <span>纳入下季<b>是</b></span>}
              <span>沉淀负责人<b>{d.archive_owner || '—'}</b></span>
              <span>更新于<b>{freshText(d.updated_at)}</b></span>
            </div>
            {[
              ['量化结果', d.quantified_result], ['成果描述', d.description], ['业务价值', d.business_value], ['可复用内容', d.reusable_content],
            ].map(([h, v]) => (
              <div className="pd-sec" key={h}>
                <h4>{h}</h4>
                <p className={v ? '' : 'pd-none'}>{v || '未填写'}</p>
              </div>
            ))}
          </div>
        )}
      </PanelModal>

      <SurfaceModal
        title={editingRecord ? '编辑成果' : '新增成果'}
        open={modalVisible}
        onOk={() => form.submit()}
        confirmLoading={isSubmitting}
        onCancel={() => { setModalVisible(false); setEditingRecord(null); }}
        width={640}
      >
        <Form form={form} onFinish={handleSubmit} layout="vertical" className="ui-form">
          <Row gutter={16}>
            <Col xs={24} sm={8}>
              <Form.Item name="dept_id" label="部门" rules={[{ required: true }]} initialValue={1}>
                <DepartmentSelect />
              </Form.Item>
            </Col>
            <Col xs={12} sm={8}>
              <Form.Item name="quarter" label="季度" rules={[{ required: true }]} initialValue={currentQuarter}>
                <Select className="ui-field" options={['Q1', 'Q2', 'Q3', 'Q4'].map((q) => ({ value: q, label: q }))} />
              </Form.Item>
            </Col>
            <Col xs={12} sm={8}>
              <Form.Item name="priority" label="优先级" rules={[{ required: true }]} initialValue="中">
                <Select className="ui-field" options={['高', '中', '低'].map((v) => ({ value: v, label: v }))} />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col xs={24} sm={12}><Form.Item name="owner_name" label="负责人" rules={[{ required: true }]}><Input className="ui-field" /></Form.Item></Col>
            <Col xs={24} sm={12}><Form.Item name="achievement_type" label="成果类型" rules={[{ required: true }]}><Input placeholder="如：流程优化、工具开发、方法论" className="ui-field" /></Form.Item></Col>
          </Row>
          <Form.Item name="project_name" label="名称" rules={[{ required: true }]}><Input className="ui-field" /></Form.Item>
          <Form.Item name="quantified_result" label="量化结果"><TextArea autoSize={{ minRows: 2, maxRows: 4 }} placeholder="如：签约周期缩短 40%" /></Form.Item>
          <Form.Item name="description" label="成果描述"><TextArea autoSize={{ minRows: 2, maxRows: 8 }} /></Form.Item>
          <Form.Item name="business_value" label="业务价值"><TextArea autoSize={{ minRows: 2, maxRows: 6 }} /></Form.Item>
          <Form.Item name="reusable_content" label="沉淀 / 可复用内容"><TextArea autoSize={{ minRows: 2, maxRows: 6 }} /></Form.Item>
          <Row gutter={16} align="bottom">
            <Col xs={24} sm={12}>
              <Form.Item name="completed_at" label="完成时间"><DatePicker style={{ width: '100%' }} className="ui-field" /></Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="include_next_quarter" valuePropName="checked" initialValue={false}>
                <Checkbox>纳入下季计划</Checkbox>
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="archive_owner" label="沉淀负责人"><Input className="ui-field" /></Form.Item>
        </Form>
      </SurfaceModal>

      {/* 季度归档弹窗（入口在「···」） */}
      <SurfaceModal
        title="季度归档"
        open={archiveModalVisible}
        onCancel={() => setArchiveModalVisible(false)}
        footer={[
          <Button key="close" onClick={() => setArchiveModalVisible(false)} className="ui-control">关闭</Button>,
          // 建归档需要 archive.create（仅超管）
          canCreateArchive && (
            <Button key="create" type="primary" icon={<LedgerIcon name="shield" />} onClick={handleCreateArchive} className="ui-control">创建归档</Button>
          ),
        ].filter(Boolean)}
        width={680}
      >
        <div style={{ marginBottom: 16, color: 'var(--dim)', fontSize: 'var(--fs-4)' }}>
          归档会把 {filters.quarter || currentQuarter} 的成果存成快照，之后这一季的成果不能再改。
        </div>
        <Table
          dataSource={archives}
          rowKey="id"
          loading={archiveLoading}
          size="small"
          pagination={false}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: '模块', dataIndex: 'module', key: 'module', render: (v) => (v === 'achievements' ? '季度成果' : v) },
            { title: '归档季度', dataIndex: 'quarter', key: 'quarter' },
            { title: '年份', dataIndex: 'year', key: 'year' },
            { title: '归档时间', dataIndex: 'archived_at', key: 'archived_at', render: (v) => (v ? dayjs(v).format('YYYY-MM-DD HH:mm') : '—') },
            ...(canDeleteArchive ? [{
              title: '操作',
              key: 'action',
              render: (_, record) => (
                <Popconfirm title="确定取消该归档？取消后该季度数据可再次编辑" okType="danger" onConfirm={() => handleDeleteArchive(record.id)}>
                  <Button size="small" type="link" danger>取消归档</Button>
                </Popconfirm>
              ),
            }] : []),
          ]}
        />
      </SurfaceModal>
    </div>
  );
}

export default AchievementPage;
