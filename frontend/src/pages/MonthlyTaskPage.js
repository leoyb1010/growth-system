import SurfaceModal from '../components/ui/SurfaceModal';
import { useSearchParams, useLocation } from 'react-router-dom';
import React, { useEffect, useState, useRef } from 'react';
import { Card, Row, Col, Button, Form, Input, InputNumber, Select, DatePicker, message, Tag, Progress, Descriptions, Popconfirm, Empty } from 'antd';
import PanelModal from '../components/ui/PanelModal';

import { api, useAuth } from '../hooks/useAuth';
import useSubmitGuard from '../hooks/useSubmitGuard';
import dayjs from 'dayjs';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import { getStatusStyle, getProgressColor, notifyFetchError } from '../utils/constants';
import { recoverFromConflict } from '../utils/conflict';
import { undoableDelete, withoutPending } from '../utils/undoableDelete';
import DepartmentSelect from '../components/DepartmentSelect';
import LedgerIcon from '../components/ui/LedgerIcon';
import { canUser } from '../permissions/ability';

const { Option } = Select;
const { TextArea } = Input;

function MonthlyTaskPage() {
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
    if (entryLocation.pathname !== '/monthly-tasks') return;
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
  const [form] = Form.useForm();
  const { user } = useAuth();
  // 写按钮按权限点判（r7 M-23）：
  //  · 正向漂移 —— cps_admin 的 roleLevel 也是 1，isDeptManager 为真，于是它看到
  //    「新增工作 / 编辑 / 删除」三个必 403 的按钮；
  //  · 反向漂移 —— 部门成员后端有 monthly_task.create/update，前端却一律隐藏。
  const canCreateTask = canUser(user, 'monthly_task.create');
  const canUpdateTask = canUser(user, 'monthly_task.update');
  const canDeleteTask = canUser(user, 'monthly_task.delete');

  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const currentQuarter = now.getMonth() < 3 ? 'Q1' : now.getMonth() < 6 ? 'Q2' : now.getMonth() < 9 ? 'Q3' : 'Q4';
  const [filters, setFilters] = useState({ month: currentMonth });

  useEffect(() => { fetchData(); }, [filters]);

  // 本月为空时，告诉用户最近哪个月有记录，一键切过去——不能每月初都先见整页空态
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
          // 只查当前和上一年；历史入口不能指向未来月份。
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
      // 失败必须清旧行 + 常驻错误态：旧筛选的数据挂在新标题下比空白更危险（审计 M-5）
      setData([]);
      setLatestMonth(null);
      setLoadError(notifyFetchError(err, '获取数据失败'));
      return;
    } finally {
      if (seq === dataSeq.current) setLoading(false);
    }
    setLoadError(null);
  };
  // 可撤销删除到点提交 / 撤销后的刷新要用「那时」最新的筛选，不能用点删除那一刻闭包里的旧 fetchData（2026-09-23 复审）
  const fetchDataRef = useRef(fetchData);
  fetchDataRef.current = fetchData;

  // 新增走的是「创建」且服务端没有去重：双击弹窗确定就多一条一模一样的月度工作。
  // 提交期间上锁 + 弹窗 confirmLoading，把重复挡在源头。
  const { submit: guardedSubmit, isSubmitting } = useSubmitGuard(async (values) => {
    try {
      // 月份字段：DatePicker 返回 dayjs 对象，转为 YYYY-MM 字符串
      const payload = {
        ...values,
        month: values.month ? (dayjs.isDayjs(values.month) ? values.month.format('YYYY-MM') : values.month) : undefined,
      };
      if (editingRecord) {
        // 乐观锁：把读到的 updated_at 原样回传，后端版本不符回 409（与 KPI 同款）
        await api.put(`/monthly-tasks/${editingRecord.id}`, { ...payload, updated_at: editingRecord.updated_at });
        message.success('已更新');
      } else { await api.post('/monthly-tasks', payload); message.success('已创建'); }
      setModalVisible(false); setEditingRecord(null); form.resetFields(); fetchData();
    } catch (err) {
      // 409 = 别人先改了：取回最新版本号，表单内容保留（见 utils/conflict）
      if (await recoverFromConflict(err, {
        editingRecord, setEditingRecord, refetch: () => api.get('/monthly-tasks'),
        notice: '这条工作已被他人修改，已取回最新版本——请核对内容后重新保存',
      })) return;
      notifyFetchError(err, '操作失败');
    }
  });
  const handleSubmit = (values) => guardedSubmit(values);

  const handleEdit = (record) => {
    setEditingRecord(record);
    form.setFieldsValue({
      ...record,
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

  const showDetail = (record) => { setDetailRecord(record); setDrawerVisible(true); };

  const getStatusColor = (status) => getStatusStyle(status).tag;
  const getCompletionColor = (rate) => getProgressColor(rate);

  // 卡片视图
  const renderCardView = () => (
    <Row gutter={[16, 16]}>
      {data.length === 0 && (
        <Col span={24}>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={
            <span>
              {filters.month || '本月'} 还没有月度重点。点右上「新增工作」立项
              {latestMonth ? <>，或查看最近有记录的 <button type="button" className="link-btn" onClick={() => setFilters({ ...filters, month: latestMonth })}>{latestMonth}</button></> : '，或切换月份查看历史'}
            </span>
          } />
        </Col>
      )}
      {data.map(item => (
        <Col xs={24} sm={12} lg={8} key={item.id}>
          <Card
            className={["surface-card hover-lift", 'ui-card'].filter(Boolean).join(' ')}
            style={{ borderLeft: `4px solid ${getStatusStyle(item.status).border}` }}
            styles={{ body: { padding: 20 } }}
            actions={[
              // 卡片底部操作做成真按钮（2026-09-23）：此前是裸 SVG 图标，键盘聚焦不到、读屏读不出是什么
              <button type="button" className="card-act" key="view" aria-label="查看月度任务详情" title="查看" onClick={() => showDetail(item)}><LedgerIcon name="eye" /></button>,
              ...(canUpdateTask ? [
                <button type="button" className="card-act" key="edit" aria-label="编辑月度任务" title="编辑" onClick={() => handleEdit(item)}><LedgerIcon name="edit" /></button>,
              ] : []),
              ...(canDeleteTask ? [
                <Popconfirm key="del" title="确定删除该月度任务？" onConfirm={() => handleDelete(item.id)} okType="danger"><button type="button" className="card-act card-act-danger" aria-label="删除月度任务" title="删除"><LedgerIcon name="trash" /></button></Popconfirm>
              ] : [])
            ]}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
              <div style={{ flex: 1, marginRight: 8 }}>
                <div style={{ fontSize: 'var(--fs-4)', fontWeight: 600, color: 'var(--ink)', marginBottom: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {item.task}
                </div>
                <div className="subtle-text" style={{ fontSize: 'var(--fs-5)' }}>{item.category}</div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                <Tag color={getStatusColor(item.status)}>{item.status}</Tag>
                {item.needs_followup && <Tag color="var(--down)">需跟进</Tag>}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
              <Tag style={{ margin: 0 }}>{item.Department?.name || '-'}</Tag>
              <Tag style={{ margin: 0 }}>{item.owner_name}</Tag>
            </div>

            <Progress percent={item.completion_rate} strokeColor={getCompletionColor(item.completion_rate)} size="small" style={{ marginBottom: 8 }} />

            {item.output && (
              <div className="subtle-text" style={{ fontSize: 'var(--fs-5)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {item.output}
              </div>
            )}
          </Card>
        </Col>
      ))}
    </Row>
  );

  return (
    <div className={["app-page", 'ui-page-monthlytask'].filter(Boolean).join(' ')}>
      {loadError && (
        <div className="alert-strip" style={{ marginBottom: 12 }}>
          月度工作没能加载出来：{loadError}。下方列表此刻不可信。
          <button type="button" className="link-btn" onClick={fetchData} style={{ marginLeft: 8 }}>重试</button>
        </div>
      )}
      <PageHeader help="monthlyTask"
        title="月度重点"
        subtitle={`${filters.month} · 来源于项目推进的月度重点事项`}
        extra={[
          <DatePicker
            key="month"
            picker="month"
            value={filters.month ? dayjs(filters.month, 'YYYY-MM') : null}
            onChange={(_, dateString) => setFilters({ ...filters, month: dateString || currentMonth })}
            format="YYYY-MM"
            placeholder="选择月份"
            style={{ width: 140 }}
            allowClear={false}
           className="ui-field"/>,
          <Button
            key="view"
            icon={viewMode === 'card' ? <LedgerIcon name="list" /> : <LedgerIcon name="appstore" />}
            onClick={() => setViewMode(viewMode === 'card' ? 'table' : 'card')}
           className="ui-control">
            {viewMode === 'card' ? '列表' : '卡片'}
          </Button>,
          canCreateTask && (
            <Button key="add" type="primary" icon={<LedgerIcon name="plus" />} onClick={() => { setEditingRecord(null); form.resetFields(); setModalVisible(true); }} className="ui-control">
              新增工作
            </Button>
          ),
        ]}
      />

      {viewMode === 'card' ? renderCardView() : (
        <PanelCard className="surface-card ui-card">
          <div className="ant-table-wrapper">
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>部门</th>
                  <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>月份</th>
                  <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>负责人</th>
                  <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>类别</th>
                  <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>工作事项</th>
                  <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>完成度</th>
                  <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>状态</th>
                  <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>标记</th>
                  <th style={{ padding: '12px 8px', textAlign: 'left', borderBottom: '1px solid var(--sunk)', fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {data.map(item => (
                  <tr key={item.id} style={{ borderBottom: '1px solid var(--sunk)' }}>
                    <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)' }}>{item.Department?.name}</td>
                    <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)' }}>{item.month}</td>
                    <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)' }}>{item.owner_name}</td>
                    <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)' }}>{item.category}</td>
                    <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.task}</td>
                    <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)' }}>{item.completion_rate}%</td>
                    <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)' }}><Tag color={getStatusColor(item.status)}>{item.status}</Tag></td>
                    <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)' }}>
                      {item.needs_followup && <Tag color="var(--down)">需跟进</Tag>}
                    </td>
                    <td style={{ padding: '10px 8px', fontSize: 'var(--fs-4)' }}>
                      <Button type="link" icon={<LedgerIcon name="eye" />} onClick={() => showDetail(item)} className="ui-control">详情</Button>
                      {canUpdateTask && <Button type="link" icon={<LedgerIcon name="edit" />} onClick={() => handleEdit(item)} className="ui-control">编辑</Button>}
                      {canDeleteTask && <Popconfirm title="确定删除该月度任务？" onConfirm={() => handleDelete(item.id)} okType="danger"><Button type="link" danger icon={<LedgerIcon name="trash" />} className="ui-control">删除</Button></Popconfirm>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </PanelCard>
      )}

      {/* 详情抽屉 */}
      <PanelModal
        title={detailRecord?.task || '工作详情'}
        open={drawerVisible}
        onClose={() => { setDrawerVisible(false); setDetailRecord(null); }}
        width={560}
        extra={canUpdateTask && detailRecord ? (
          <Button type="primary" icon={<LedgerIcon name="edit" />} onClick={() => { setDrawerVisible(false); handleEdit(detailRecord); }} className="ui-control">编辑</Button>
        ) : null}
      >
        {detailRecord && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20, flexWrap: 'wrap' }}>
              <Tag color={getStatusColor(detailRecord.status)} style={{ fontSize: 'var(--fs-4)', padding: '2px 12px' }}>{detailRecord.status}</Tag>
              {detailRecord.needs_followup && <Tag color="var(--down)" style={{ fontSize: 'var(--fs-4)', padding: '2px 12px' }}>需跟进</Tag>}
              <Tag>{detailRecord.Department?.name}</Tag>
              <span className="subtle-text">{detailRecord.owner_name}</span>
              <span className="subtle-text" style={{ fontSize: 'var(--fs-5)' }}>{detailRecord.month}</span>
            </div>

            <Progress percent={detailRecord.completion_rate} strokeColor={getCompletionColor(detailRecord.completion_rate)} style={{ marginBottom: 24 }} />

            <Descriptions column={1} bordered size="small" styles={{ label: { fontWeight: 600, background: 'var(--sunk)', width: 120 } }}>
              <Descriptions.Item label="工作类别">{detailRecord.category}</Descriptions.Item>
              <Descriptions.Item label="工作目标"><div style={{ whiteSpace: 'pre-wrap' }}>{detailRecord.goal || '-'}</div></Descriptions.Item>
              <Descriptions.Item label="实际完成"><div style={{ whiteSpace: 'pre-wrap' }}>{detailRecord.actual_result || '-'}</div></Descriptions.Item>
              <Descriptions.Item label="成果/产出"><div style={{ whiteSpace: 'pre-wrap' }}>{detailRecord.output || '-'}</div></Descriptions.Item>
              <Descriptions.Item label="亮点与问题"><div style={{ whiteSpace: 'pre-wrap' }}>{detailRecord.highlights || '-'}</div></Descriptions.Item>
              <Descriptions.Item label="下月跟进"><div style={{ whiteSpace: 'pre-wrap' }}>{detailRecord.next_month_plan || '-'}</div></Descriptions.Item>
            </Descriptions>
          </div>
        )}
      </PanelModal>

      {/* 编辑弹窗 */}
      <SurfaceModal
        title={editingRecord ? '编辑工作' : '新增工作'}
        open={modalVisible}
        onOk={() => form.submit()}
        onCancel={() => { setModalVisible(false); setEditingRecord(null); }}
        confirmLoading={isSubmitting}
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
              <Form.Item name="month" label="月份" rules={[{ required: true }]} initialValue={dayjs(currentMonth, 'YYYY-MM')}>
                <DatePicker picker="month" format="YYYY-MM" style={{ width: '100%' }} onChange={(_, dateString) => form.setFieldsValue({ month: dateString ? dayjs(dateString, 'YYYY-MM') : undefined })}  className="ui-field"/>
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="quarter" label="所属季度" rules={[{ required: true }]} initialValue={currentQuarter}>
                <Select className="ui-field"><Option value="Q1">Q1</Option><Option value="Q2">Q2</Option><Option value="Q3">Q3</Option><Option value="Q4">Q4</Option></Select>
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="owner_name" label="负责人" rules={[{ required: true }]}><Input  className="ui-field"/></Form.Item>
          <Form.Item name="category" label="工作类别" rules={[{ required: true }]}><Input placeholder="如：客户拓展、内容运营"  className="ui-field"/></Form.Item>
          <Form.Item name="task" label="工作事项" rules={[{ required: true }]}><TextArea rows={4} /></Form.Item>
          <Form.Item name="goal" label="工作目标"><TextArea rows={4} /></Form.Item>
          <Form.Item name="actual_result" label="实际完成情况"><TextArea rows={4} /></Form.Item>
          <Form.Item name="output" label="成果/产出"><TextArea rows={4} /></Form.Item>
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="completion_rate" label="完成度" rules={[{ required: true }]} initialValue={0}>
                <InputNumber min={0} max={100} style={{ width: '100%' }}  className="ui-field"/>
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="status" label="状态" rules={[{ required: true }]} initialValue="未启动">
                <Select className="ui-field"><Option value="未启动">未启动</Option><Option value="进行中">进行中</Option><Option value="风险">风险</Option><Option value="完成">完成</Option></Select>
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="highlights" label="亮点与问题"><TextArea rows={4} /></Form.Item>
          <Form.Item name="next_month_plan" label="下月跟进"><TextArea rows={4} /></Form.Item>
        </Form>
      </SurfaceModal>
    </div>
  );
}

export default MonthlyTaskPage;
