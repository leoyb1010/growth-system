import SurfaceModal from '../components/ui/SurfaceModal';
import ReportingPeriodPicker from '../components/ui/ReportingPeriodPicker';
import { useSearchParams, useLocation } from 'react-router-dom';
import React, { useEffect, useState, useRef } from 'react';
import { Card, Row, Col, Button, Modal, Form, Input, Select, DatePicker, Checkbox, message, Tag, Descriptions, Table, Popconfirm, Empty } from 'antd';
import { notifyFetchError } from '../utils/constants';
import { undoableDelete, withoutPending } from '../utils/undoableDelete';
import { recoverFromConflict } from '../utils/conflict';
import PanelModal from '../components/ui/PanelModal';

import { api, useAuth } from '../hooks/useAuth';
import dayjs from 'dayjs';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import DepartmentSelect from '../components/DepartmentSelect';
import useSubmitGuard from '../hooks/useSubmitGuard';
import LedgerIcon from '../components/ui/LedgerIcon';
import { canUser } from '../permissions/ability';

const { Option } = Select;
const { TextArea } = Input;

function AchievementPage() {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  // 顶栏「录入」下拉走的是 ?entry=new 深链;此前没有任何页面消费它,
  // 四个入口点了只跳转不开表单,看起来像坏了(2026-08-22 对抗审计 M3)。
  const [entryParams, setEntryParams] = useSearchParams();
  const entryLocation = useLocation();
  const entryHandled = useRef(false);
  useEffect(() => {
    // 先确认地址栏就是本页（r7 M-17）：切页那一帧旧页还在屏幕上，
    // useSearchParams 却已经读到新 URL —— 不校验 pathname 的话，
    // 上一页会抢先消费 entry=new 并把参数摘掉，目标页的表单就永远不弹。
    if (entryLocation.pathname !== '/achievements') return;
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
  const [detailRecord, setDetailRecord] = useState(null);
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [viewMode, setViewMode] = useState('card');
  const [archiveModalVisible, setArchiveModalVisible] = useState(false);
  const [archives, setArchives] = useState([]);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [form] = Form.useForm();
  const { user } = useAuth();
  // 写按钮按权限点判（r7 M-23）：部门成员后端本来就有 achievement.create/update，
  // 而 cps_admin 虽然 roleLevel=1（旧 isDeptManager 判真）却一个成果权限都没有。
  const canCreateAch = canUser(user, 'achievement.create');
  const canUpdateAch = canUser(user, 'achievement.update');
  const canDeleteAch = canUser(user, 'achievement.delete');
  // 季度归档走的是 /archives 系列接口（archive.read/create/delete，仅超管），
  // 与成果的增删改完全是两套权限——此前一起挂在 isDeptManager 上，部门负责人点开必 403。
  const canReadArchive = canUser(user, 'archive.read');
  const canCreateArchive = canUser(user, 'archive.create');
  const canDeleteArchive = canUser(user, 'archive.delete');

  const now = new Date();
  const currentQuarter = now.getMonth() < 3 ? 'Q1' : now.getMonth() < 6 ? 'Q2' : now.getMonth() < 9 ? 'Q3' : 'Q4';
  const [filters, setFilters] = useState({ year: now.getFullYear(), quarter: '', priority: '', owner_name: '' });

  useEffect(() => { fetchData(); }, [filters]);

  // 季度/优先级/负责人连着改时，慢的旧响应后到会把上一组筛选的成果列在新条件下，只认最后一次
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
      if (filters.owner_name) params.owner_name = filters.owner_name;
      const res = await api.get('/achievements', { params });
      if (seq !== dataSeq.current) return;
      if (res.code === 0) setData(withoutPending(res.data, 'achievement'));
    } catch (err) {
      if (seq !== dataSeq.current) return;
      // 失败必须清旧行 + 常驻错误态（审计 M-5）
      setData([]);
      setLoadError(notifyFetchError(err, '获取数据失败'));
      return;
    }
    finally { if (seq === dataSeq.current) setLoading(false); }
    setLoadError(null);
  };
  // 可撤销删除到点提交 / 撤销后的刷新要用「那时」最新的筛选，不能用点删除那一刻闭包里的旧 fetchData（2026-09-23 复审）
  const fetchDataRef = useRef(fetchData);
  fetchDataRef.current = fetchData;

  // 创建接口后端无去重，双击就是两条重复成果——必须上提交锁（审计 FE-N2）
  const { submit: handleSubmit, isSubmitting } = useSubmitGuard(async (values) => {
    try {
      const payload = { ...values, completed_at: values.completed_at ? values.completed_at.format('YYYY-MM-DD') : null };
      if (editingRecord) {
        // 乐观锁：回传读到的 updated_at，版本不符 409（与 KPI/月度同款）
        await api.put(`/achievements/${editingRecord.id}`, { ...payload, updated_at: editingRecord.updated_at });
        message.success('已更新');
      } else { await api.post('/achievements', payload); message.success('已创建'); }
      setModalVisible(false); setEditingRecord(null); form.resetFields(); fetchData();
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

  const showDetail = (record) => { setDetailRecord(record); setDrawerVisible(true); };

  // 季度归档
  const fetchArchives = async () => {
    setArchiveLoading(true);
    try {
      const res = await api.get('/archives');
      if (res.code === 0) setArchives(res.data);
    } catch (err) { message.error(notifyFetchError(err, '获取归档列表失败')); }
    finally { setArchiveLoading(false); }
  };

  const handleCreateArchive = async () => {
    try {
      // 后端 createArchive 要求 module/quarter/year 三个字段齐全，缺一个直接 400。
      // 这里原来发的是空对象 `{}`，也就是说这个按钮从上线起就没成功过一次。
      // 本页只归档「季度成果」，季度取当前筛选值（未筛选时取本季）。
      const res = await api.post('/archives', {
        module: 'achievements',
        quarter: filters.quarter || currentQuarter,
        year: filters.year,
      });
      if (res.code === 0) {
        message.success('归档创建成功');
        fetchArchives();
      }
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

  const openArchiveModal = () => {
    setArchiveModalVisible(true);
    fetchArchives();
  };

  // 优先级不是好坏：高 = 要盯（达成红），中 = 中性石墨，低 = 静默。
  // 以前 '中' 用了 downSoft(风险绿)、Tag 用了 antd 预设名 error/warning，主题把 error 映成绿，
  // 结果「高优先级」显示成深绿实心——语义正好反了。
  const getPriorityColor = (p) => p === '高' ? 'var(--up)' : p === '中' ? 'var(--graphite)' : 'var(--mute)';
  const getPriorityTag = (p) => (p === '高' ? 'var(--up)' : undefined); // 中/低不上色，避免石墨实心块

  // 卡片视图
  const renderCardView = () => (
    <Row gutter={[16, 16]}>
      {data.length === 0 && (
        <Col span={24}><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="本季还没有录入季度成果。成果是季度复盘与周报的素材来源，建议每完成一项就补一条。" /></Col>
      )}
      {data.map(item => (
        <Col xs={24} sm={12} lg={8} key={item.id}>
          <Card
            className={["surface-card hover-lift", 'ui-card'].filter(Boolean).join(' ')}
            style={{ borderLeft: `4px solid ${getPriorityColor(item.priority)}` }}
            styles={{ body: { padding: 20 } }}
            actions={[
              // 卡片底部操作做成真按钮（2026-09-23）：此前是裸 SVG 图标，键盘聚焦不到、读屏读不出是什么
              <button type="button" className="card-act" key="view" aria-label="查看成果详情" title="查看" onClick={() => showDetail(item)}><LedgerIcon name="eye" /></button>,
              ...(canUpdateAch ? [
                <button type="button" className="card-act" key="edit" aria-label="编辑成果" title="编辑" onClick={() => handleEdit(item)}><LedgerIcon name="edit" /></button>,
              ] : []),
              ...(canDeleteAch ? [
                <Popconfirm key="del" title="确定删除该成果？" onConfirm={() => handleDelete(item.id)} okType="danger"><button type="button" className="card-act card-act-danger" aria-label="删除成果" title="删除"><LedgerIcon name="trash" /></button></Popconfirm>
              ] : [])
            ]}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
              <div style={{ flex: 1, marginRight: 8 }}>
                <div style={{ fontSize: 'var(--fs-4)', fontWeight: 600, color: 'var(--ink)', marginBottom: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {item.project_name}
                </div>
                <div className="subtle-text" style={{ fontSize: 'var(--fs-5)' }}>{item.achievement_type}</div>
              </div>
              <Tag color={getPriorityTag(item.priority)}>{item.priority}</Tag>
              {item.achievement_status === '草稿' && <Tag>草稿</Tag>}
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
              <Tag style={{ margin: 0 }}>{item.Department?.name || '-'}</Tag>
              <Tag style={{ margin: 0 }}>{item.owner_name}</Tag>
              {item.include_next_quarter && <Tag color="var(--up)" style={{ margin: 0 }}>→ 下季</Tag>}
            </div>

            {item.quantified_result && (
              <div className="subtle-text" style={{ fontSize: 'var(--fs-5)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {item.quantified_result}
              </div>
            )}

            {item.completed_at && (
              <div className="subtle-text" style={{ fontSize: 'var(--fs-6)', marginTop: 6 }}>
                完成：{item.completed_at}
              </div>
            )}
          </Card>
        </Col>
      ))}
    </Row>
  );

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
        subtitle={`${filters.year}年 · ${filters.quarter || '全部季度'}成果记录`}
        extra={[
          <ReportingPeriodPicker key="period" year={filters.year} quarter={filters.quarter} allowAllQuarters onChange={patch => setFilters(prev => ({ ...prev, ...patch }))} />,
          <Select key="p" placeholder="优先级" allowClear value={filters.priority || undefined} onChange={(v) => setFilters({ ...filters, priority: v || '' })} style={{ width: 100 }} className="ui-field">
            <Option value="高">高</Option><Option value="中">中</Option><Option value="低">低</Option>
          </Select>,
          <Button key="view" icon={viewMode === 'card' ? <LedgerIcon name="list" /> : <LedgerIcon name="appstore" />} onClick={() => setViewMode(viewMode === 'card' ? 'table' : 'card')} className="ui-control">
            {viewMode === 'card' ? '列表' : '卡片'}
          </Button>,
          canCreateAch && (
            <Button key="add" type="primary" icon={<LedgerIcon name="plus" />} onClick={() => { setEditingRecord(null); form.resetFields(); setModalVisible(true); }} className="ui-control">
              新增成果
            </Button>
          ),
          canReadArchive && (
            <Button key="archive" icon={<LedgerIcon name="shield" />} onClick={openArchiveModal}>
              季度归档
            </Button>
          ),
        ]}
      />

      {/* 成果录入引导 */}
      {data.length === 0 && (
        <div className="alert-strip alert-strip-info">
          <span className="alert-strip-txt">当前季度暂无成果记录。项目完成时会自动生成成果草稿，您也可以手动新增成果进行沉淀。</span>
          {canCreateAch && (
            <Button type="link" size="small" onClick={() => { setEditingRecord(null); form.resetFields(); setModalVisible(true); }} className="ui-control">
              立即新增 →
            </Button>
          )}
        </div>
      )}

      {viewMode === 'card' ? renderCardView() : (
        <PanelCard className="surface-card ui-card">
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>部门</th>
                <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>项目</th>
                <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>负责人</th>
                <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>优先级</th>
                <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>量化结果</th>
                <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {data.map(item => (
                <tr key={item.id} style={{ borderBottom: '1px solid var(--sunk)' }}>
                  <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)' }}>{item.Department?.name}</td>
                  <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)' }}>{item.project_name}</td>
                  <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)' }}>{item.owner_name}</td>
                  <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)' }}><Tag color={getPriorityTag(item.priority)}>{item.priority}</Tag></td>
                  <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.quantified_result}</td>
                  <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)' }}>
                    <Button type="link" icon={<LedgerIcon name="eye" />} onClick={() => showDetail(item)} className="ui-control">详情</Button>
                    {canUpdateAch && <Button type="link" icon={<LedgerIcon name="edit" />} onClick={() => handleEdit(item)} className="ui-control">编辑</Button>}
                    {canDeleteAch && <Popconfirm title="确定删除该成果？" onConfirm={() => handleDelete(item.id)} okType="danger"><Button type="link" danger icon={<LedgerIcon name="trash" />} className="ui-control">删除</Button></Popconfirm>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </PanelCard>
      )}

      {/* 详情抽屉 */}
      <PanelModal
        title={detailRecord?.project_name || '成果详情'}
        open={drawerVisible}
        onClose={() => { setDrawerVisible(false); setDetailRecord(null); }}
        width={560}
        extra={canUpdateAch && detailRecord ? (
          <Button type="primary" icon={<LedgerIcon name="edit" />} onClick={() => { setDrawerVisible(false); handleEdit(detailRecord); }} className="ui-control">编辑</Button>
        ) : null}
      >
        {detailRecord && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20 }}>
              <Tag color={getPriorityTag(detailRecord.priority)} style={{ fontSize: 'var(--fs-4)', padding: '2px 12px' }}>{detailRecord.priority}优先级</Tag>
              <Tag>{detailRecord.Department?.name}</Tag>
              <span className="subtle-text">{detailRecord.owner_name}</span>
              {detailRecord.include_next_quarter && <Tag color="var(--up)">纳入下季</Tag>}
            </div>

            <Descriptions column={1} bordered size="small" styles={{ label: { fontWeight: 600, background: 'var(--sunk)', width: 120 } }}>
              <Descriptions.Item label="成果类型">{detailRecord.achievement_type}</Descriptions.Item>
              <Descriptions.Item label="季度">{detailRecord.quarter}</Descriptions.Item>
              <Descriptions.Item label="完成时间">{detailRecord.completed_at || '-'}</Descriptions.Item>
              <Descriptions.Item label="成果描述"><div style={{ whiteSpace: 'pre-wrap' }}>{detailRecord.description || '-'}</div></Descriptions.Item>
              <Descriptions.Item label="量化结果"><div style={{ whiteSpace: 'pre-wrap', color: 'var(--up)', fontWeight: 500 }}>{detailRecord.quantified_result || '-'}</div></Descriptions.Item>
              <Descriptions.Item label="业务价值"><div style={{ whiteSpace: 'pre-wrap' }}>{detailRecord.business_value || '-'}</div></Descriptions.Item>
              <Descriptions.Item label="可复用内容"><div style={{ whiteSpace: 'pre-wrap' }}>{detailRecord.reusable_content || '-'}</div></Descriptions.Item>
              <Descriptions.Item label="沉淀负责人">{detailRecord.archive_owner || '-'}</Descriptions.Item>
            </Descriptions>
          </div>
        )}
      </PanelModal>

      {/* 编辑弹窗 */}
      <SurfaceModal
        title={editingRecord ? '编辑成果' : '新增成果'}
        open={modalVisible}
        onOk={() => form.submit()}
        confirmLoading={isSubmitting}
        onCancel={() => { setModalVisible(false); setEditingRecord(null); }}
        width={700}
      >
        <Form form={form} onFinish={handleSubmit} layout="vertical" className="ui-form">
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="dept_id" label="部门" rules={[{ required: true }]} initialValue={1}>
                <DepartmentSelect />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="quarter" label="季度" rules={[{ required: true }]} initialValue={currentQuarter}>
                <Select className="ui-field"><Option value="Q1">Q1</Option><Option value="Q2">Q2</Option><Option value="Q3">Q3</Option><Option value="Q4">Q4</Option></Select>
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="priority" label="优先级" rules={[{ required: true }]} initialValue="中">
                <Select className="ui-field"><Option value="高">高</Option><Option value="中">中</Option><Option value="低">低</Option></Select>
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="owner_name" label="负责人" rules={[{ required: true }]}><Input  className="ui-field"/></Form.Item>
          <Form.Item name="achievement_type" label="成果类型" rules={[{ required: true }]}><Input placeholder="如：流程优化、工具开发、方法论"  className="ui-field"/></Form.Item>
          <Form.Item name="project_name" label="项目/工作名称" rules={[{ required: true }]}><Input  className="ui-field"/></Form.Item>
          <Form.Item name="description" label="成果描述"><TextArea rows={3} /></Form.Item>
          <Form.Item name="quantified_result" label="量化结果"><TextArea rows={2} placeholder="如：签约周期缩短40%" /></Form.Item>
          <Form.Item name="business_value" label="业务价值"><TextArea rows={2} /></Form.Item>
          <Form.Item name="reusable_content" label="沉淀/可复用内容"><TextArea rows={2} /></Form.Item>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="include_next_quarter" valuePropName="checked" initialValue={false}>
                <Checkbox>纳入下季计划</Checkbox>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="completed_at" label="完成时间"><DatePicker style={{ width: '100%' }}  className="ui-field"/></Form.Item>
            </Col>
          </Row>
          <Form.Item name="archive_owner" label="沉淀负责人"><Input  className="ui-field"/></Form.Item>
        </Form>
      </SurfaceModal>

      {/* 季度归档弹窗 */}
      <Modal
        title="季度归档管理"
        open={archiveModalVisible}
        onCancel={() => setArchiveModalVisible(false)}
        footer={[
          <Button key="close" onClick={() => setArchiveModalVisible(false)}>关闭</Button>,
          // 建归档需要 archive.create（仅超管）：没这个权限的人看到按钮也只会吃 403
          canCreateArchive && (
            <Button key="create" type="primary" icon={<LedgerIcon name="shield" />} onClick={handleCreateArchive}>
              创建归档
            </Button>
          ),
        ].filter(Boolean)}
        width={700}
      >
        <div style={{ marginBottom: 16, color: 'var(--dim)', fontSize: 'var(--fs-4)' }}>
          归档会将当前季度的成果数据快照保存，方便后续回顾和对比。
        </div>
        <Table
          dataSource={archives}
          rowKey="id"
          loading={archiveLoading}
          size="small"
          pagination={false}
          scroll={{ x: 'max-content' }}
          columns={[
            // 列名对齐 quarter_archives 表的真实字段：archive_name / created_at 这两列
            // 后端从来没返回过，整张表在页面上一直是三列「-」。年份统一读 year 列。
            { title: '模块', dataIndex: 'module', key: 'module', render: (v) => (v === 'achievements' ? '季度成果' : v) },
            { title: '归档季度', dataIndex: 'quarter', key: 'quarter' },
            { title: '年份', dataIndex: 'year', key: 'year' },
            { title: '归档时间', dataIndex: 'archived_at', key: 'archived_at', render: (v) => (v ? dayjs(v).format('YYYY-MM-DD HH:mm') : '—') },
            ...(canDeleteArchive ? [{
              title: '操作',
              key: 'action',
              render: (_, record) => (
                <Popconfirm title="确定取消该归档？取消后该季度数据可再次编辑" okType="danger"
                  onConfirm={() => handleDeleteArchive(record.id)}>
                  <Button size="small" type="link" danger>取消归档</Button>
                </Popconfirm>
              )
            }] : []),
          ]}
        />
      </Modal>
    </div>
  );
}

export default AchievementPage;
