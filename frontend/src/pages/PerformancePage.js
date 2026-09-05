import SurfaceModal from '../components/ui/SurfaceModal';
import React, { useEffect, useState } from 'react';
import { Table, Button, Modal, Form, Input, InputNumber, Select, message, Tag, Row, Col, Popconfirm } from 'antd';
import { notifyFetchError } from '../utils/constants';

import { api, useAuth } from '../hooks/useAuth';
import { canUser } from '../permissions/ability';
import DepartmentSelect from '../components/DepartmentSelect';
import useSubmitGuard from '../hooks/useSubmitGuard';
import LedgerIcon from '../components/ui/LedgerIcon';
import { paceTokenName } from '../theme/tokens';

const { Option } = Select;

function PerformancePage() {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingRecord, setEditingRecord] = useState(null);
  const [form] = Form.useForm();
  // 权限点判定（2026-09-02 第七轮审计 M-23）：
  // isDeptManager 判的是 roleLevel，而后端 cps_admin 的 roleLevel 恰好也是 1 却没有
  // 任何 performance 写权限 —— 于是这几个按钮对它渲染出来、点了必 403；
  // 反向上，后端给了写权限的角色也可能因为 roleLevel 不够被这里藏掉。
  // 与其他页面一致，改为直接判后端那份权限点。
  const { user } = useAuth();
  const canCreatePerf = canUser(user, 'performance.create');
  const canUpdatePerf = canUser(user, 'performance.update');
  const canDeletePerf = canUser(user, 'performance.delete');

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    setLoading(true);
    try {
      const res = await api.get('/performances');
      if (res.code === 0) {
        setData(res.data);
      }
    } catch (err) {
      notifyFetchError(err, '获取数据失败');
    } finally {
      setLoading(false);
    }
  };

  // 创建接口后端无去重，双击就是两条重复业绩——必须上提交锁（审计 FE-N2）
  const { submit: handleSubmit, isSubmitting } = useSubmitGuard(async (values) => {
    try {
      if (editingRecord) {
        await api.put(`/performances/${editingRecord.id}`, values);
        message.success('更新成功');
      } else {
        await api.post('/performances', values);
        message.success('创建成功');
      }
      setModalVisible(false);
      setEditingRecord(null);
      form.resetFields();
      fetchData();
    } catch (err) {
      message.error(err?.message || '操作失败');
    }
  });

  const handleEdit = (record) => {
    setEditingRecord(record);
    form.setFieldsValue(record);
    setModalVisible(true);
  };

  const handleDelete = async (id) => {
    try {
      await api.delete(`/performances/${id}`);
      message.success('删除成功');
      fetchData();
    } catch (err) {
      message.error(err?.message || '删除失败');
    }
  };

  const getWarningColor = (status) => {
    switch (status) {
      case '正常': return 'success';
      case '预警': return 'warning';
      case '严重': return 'error';
      default: return 'default';
    }
  };

  const columns = [
    { title: '部门', dataIndex: ['Department', 'name'], key: 'dept', width: 100 },
    { title: '业务类型', dataIndex: 'business_type', key: 'type', width: 150 },
    { title: '指标', dataIndex: 'indicator', key: 'indicator', width: 150 },
    { title: '单位', dataIndex: 'unit', key: 'unit', width: 80 },
    { title: 'Q1目标', dataIndex: 'q1_target', key: 'q1t', width: 100 },
    { title: 'Q1完成', dataIndex: 'q1_actual', key: 'q1a', width: 100 },
    { title: 'Q2目标', dataIndex: 'q2_target', key: 'q2t', width: 100 },
    { title: 'Q2完成', dataIndex: 'q2_actual', key: 'q2a', width: 100 },
    { title: 'Q3目标', dataIndex: 'q3_target', key: 'q3t', width: 100 },
    { title: 'Q3完成', dataIndex: 'q3_actual', key: 'q3a', width: 100 },
    { title: 'Q4目标', dataIndex: 'q4_target', key: 'q4t', width: 100 },
    { title: 'Q4完成', dataIndex: 'q4_actual', key: 'q4a', width: 100 },
    {
      title: '累计完成率',
      key: 'rate',
      width: 120,
      render: (_, record) => {
        const tone = paceTokenName(record.completion_rate, record.time_progress);
        const textTone = tone === 'upSoft' ? 'upSoftText' : tone;
        return <span style={{ fontWeight: 600, color: `var(--${textTone})` }}>{record.completion_rate}%</span>;
      }
    },
    {
      title: '预警状态',
      dataIndex: 'warning_status',
      key: 'warning',
      width: 100,
      render: (status) => <Tag color={getWarningColor(status)}>{status}</Tag>
    },
    // 编辑与删除是两个权限点，不能一个条件管两个（部门负责人有 update 无 delete 的情形存在）
    ...((canUpdatePerf || canDeletePerf) ? [{
      title: '操作',
      key: 'action',
      width: 150,
      fixed: 'right',
      render: (_, record) => (
        <span>
          {canUpdatePerf && <Button type="link" icon={<LedgerIcon name="edit" />} onClick={() => handleEdit(record)} className="ui-control">编辑</Button>}
          {canDeletePerf && (
            <Popconfirm title="确定删除该业绩记录？" onConfirm={() => handleDelete(record.id)} okType="danger"><Button type="link" danger icon={<LedgerIcon name="trash" />} className="ui-control">删除</Button></Popconfirm>
          )}
        </span>
      )
    }] : [])
  ];

  return (
    <div className="ui-page-performance">
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16 }}>
        <h2>业务线业绩追踪</h2>
        {canCreatePerf && (
          <Button type="primary" icon={<LedgerIcon name="plus" />} onClick={() => { setEditingRecord(null); form.resetFields(); setModalVisible(true); }} className="ui-control">
            新增业绩
          </Button>
        )}
      </div>

      <Table
        dataSource={data}
        columns={columns}
        rowKey="id"
        loading={loading}
        scroll={{ x: 'max-content' }}
       className="ui-table"/>

      <SurfaceModal
        title={editingRecord ? '编辑业绩' : '新增业绩'}
        open={modalVisible}
        onOk={() => form.submit()}
        confirmLoading={isSubmitting}
        onCancel={() => { setModalVisible(false); setEditingRecord(null); }}
        width={800}
      >
        <Form form={form} onFinish={handleSubmit} layout="vertical" className="ui-form">
          <Form.Item name="dept_id" label="部门" rules={[{ required: true }]}>
            <DepartmentSelect />
          </Form.Item>
          <Form.Item name="business_type" label="业务类型" rules={[{ required: true }]}>
            <Input placeholder="如：SaaS订阅、广告收入"  className="ui-field"/>
          </Form.Item>
          <Form.Item name="indicator" label="指标" rules={[{ required: true }]}>
            <Input placeholder="如：订阅收入、广告营收"  className="ui-field"/>
          </Form.Item>
          <Form.Item name="unit" label="单位" initialValue="万元">
            <Input  className="ui-field"/>
          </Form.Item>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="q1_target" label="Q1目标" initialValue={0}>
                <InputNumber style={{ width: '100%' }}  className="ui-field"/>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="q1_actual" label="Q1完成" initialValue={0}>
                <InputNumber style={{ width: '100%' }}  className="ui-field"/>
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="q2_target" label="Q2目标" initialValue={0}>
                <InputNumber style={{ width: '100%' }}  className="ui-field"/>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="q2_actual" label="Q2完成" initialValue={0}>
                <InputNumber style={{ width: '100%' }}  className="ui-field"/>
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="q3_target" label="Q3目标" initialValue={0}>
                <InputNumber style={{ width: '100%' }}  className="ui-field"/>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="q3_actual" label="Q3完成" initialValue={0}>
                <InputNumber style={{ width: '100%' }}  className="ui-field"/>
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="q4_target" label="Q4目标" initialValue={0}>
                <InputNumber style={{ width: '100%' }}  className="ui-field"/>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="q4_actual" label="Q4完成" initialValue={0}>
                <InputNumber style={{ width: '100%' }}  className="ui-field"/>
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </SurfaceModal>
    </div>
  );
}

export default PerformancePage;
