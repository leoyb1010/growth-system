import SurfaceModal from '../components/ui/SurfaceModal';
import React, { useEffect, useState } from 'react';
import { Table, Button, Modal, Form, Input, message, Tag, Popconfirm } from 'antd';
import { notifyFetchError } from '../utils/constants';

import { api, useAuth } from '../hooks/useAuth';
import useSubmitGuard from '../hooks/useSubmitGuard';
import { canUser } from '../permissions/ability';
import PageHeader from '../components/ui/PageHeader';
import LedgerIcon from '../components/ui/LedgerIcon';

function DepartmentPage() {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingRecord, setEditingRecord] = useState(null);
  const [form] = Form.useForm();
  const { user } = useAuth();
  // 三个写按钮各判各的权限点（r7 S-5/M-23）。此前只有「新增」挂了 isAdmin，
  // 表格行里的「编辑 / 删除」对任何进得来的人都渲染 —— 督导有 department.read，
  // 侧栏又放了它进来，于是两个必 403 的按钮就摆在那儿。
  const canCreate = canUser(user, 'department.create');
  const canUpdate = canUser(user, 'department.update');
  const canDelete = canUser(user, 'department.delete');

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    setLoading(true);
    try {
      const res = await api.get('/departments');
      if (res.code === 0) {
        setData(res.data || []);
      }
    } catch (err) {
      notifyFetchError(err, '获取部门列表失败');
    } finally {
      setLoading(false);
    }
  };

  // 建部门没有服务端去重，双击「确定」就是两个同名部门（后续所有数据都会按 dept_id 分岔）。
  // 与项目/月度/成果同款，提交期间上锁。
  const { submit: handleSubmit, isSubmitting } = useSubmitGuard(async (values) => {
    try {
      if (editingRecord) {
        await api.put(`/departments/${editingRecord.id}`, values);
        message.success('更新成功');
      } else {
        await api.post('/departments', values);
        message.success('创建成功');
      }
      setModalVisible(false);
      setEditingRecord(null);
      form.resetFields();
      fetchData();
    } catch (err) {
      notifyFetchError(err, '操作失败');
    }
  });

  const handleEdit = (record) => {
    setEditingRecord(record);
    form.setFieldsValue(record);
    setModalVisible(true);
  };

  const handleDelete = async (id) => {
    try {
      await api.delete(`/departments/${id}`);
      message.success('删除成功');
      fetchData();
    } catch (err) {
      notifyFetchError(err, '删除失败');
    }
  };

  const columns = [
    { title: 'ID', dataIndex: 'id', key: 'id', width: 80 },
    { title: '部门名称', dataIndex: 'name', key: 'name', width: 200 },
    {
      title: '用户数', dataIndex: 'user_count', key: 'user_count', width: 100,
      render: (count) => <Tag>{count}</Tag>
    },
    {
      title: '部门负责人', key: 'managers', width: 200,
      render: (_, record) => {
        const managers = (record.Users || []).filter(u => u.role === 'dept' || u.role === 'dept_manager');
        return managers.length > 0
          ? managers.map(m => <Tag key={m.id}>{m.name}</Tag>)
          : <span style={{ color: 'var(--faint)' }}>未指定</span>;
      }
    },
    {
      title: '操作', key: 'action', width: 150, fixed: 'right',
      render: (_, record) => (
        <span>
          {canUpdate && <Button type="link" icon={<LedgerIcon name="edit" />} onClick={() => handleEdit(record)} className="ui-control">编辑</Button>}
          {canDelete && (
            <Popconfirm
              title="确定删除该部门？"
              description="如果部门下有用户或业务数据，将无法删除"
              onConfirm={() => handleDelete(record.id)}
              okType="danger"
            >
              <Button type="link" danger icon={<LedgerIcon name="trash" />} className="ui-control">删除</Button>
            </Popconfirm>
          )}
        </span>
      )
    }
  ].filter((col) => col.key !== 'action' || canUpdate || canDelete);   // 只读账号不渲染整列

  const totalUsers = data.reduce((s, d) => s + (d.user_count || 0), 0);

  return (
    <div className="ui-page-department">
      <PageHeader help="department"
        title="部门管理"
        subtitle="管理组织架构中的部门，支持新增、编辑和删除"
        extra={[
          <Button key="refresh" onClick={fetchData} className="ui-control">刷新</Button>,
          canCreate && (
            <Button key="add" type="primary" icon={<LedgerIcon name="plus" />} onClick={() => { setEditingRecord(null); form.resetFields(); setModalVisible(true); }} className="ui-control">
              新增部门
            </Button>
          ),
        ]}
      />

      {/* 统计条走 /today 同款 stat-strip：三张 antd Statistic 白卡是全站唯一
          还在用默认样式的地方——数字非等宽、第一张还着了达成红（部门数量是
          中性计数，不是业绩，红=达成的语义不能用在这里）。 */}
      <div className="stat-strip l1">
        {[
          { k: 'dept', label: '部门总数', n: data.length, hint: '个' },
          { k: 'users', label: '总用户数', n: totalUsers, hint: '人' },
          { k: 'avg', label: '平均每部门', n: data.length > 0 ? (totalUsers / data.length).toFixed(1) : 0, hint: '人' },
        ].map((c) => (
          <div className="stat-cell" key={c.k}>
            <span className="stat-label">{c.label}</span>
            <span className="stat-n" style={{ color: 'var(--ink)' }}>{c.n}</span>
            <span className="stat-unit">{c.hint}</span>
          </div>
        ))}
      </div>

      <Table
        dataSource={data}
        columns={columns}
        rowKey="id"
        loading={loading}
        pagination={false}
       className="ui-table"/>

      <SurfaceModal
        title={editingRecord ? '编辑部门' : '新增部门'}
        open={modalVisible}
        onOk={() => form.submit()}
        confirmLoading={isSubmitting}
        onCancel={() => { setModalVisible(false); setEditingRecord(null); }}
        width={480}
      >
        <Form form={form} onFinish={handleSubmit} layout="vertical" className="ui-form">
          <Form.Item name="name" label="部门名称" rules={[{ required: true, message: '请输入部门名称' }]}>
            <Input placeholder="如：拓展组、运营组"  className="ui-field"/>
          </Form.Item>
        </Form>
      </SurfaceModal>
    </div>
  );
}

export default DepartmentPage;
