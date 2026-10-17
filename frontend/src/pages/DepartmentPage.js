import SurfaceModal from '../components/ui/SurfaceModal';
import React, { useEffect, useState } from 'react';
import { Table, Button, Form, Input, Select, message, Tag, Popconfirm } from 'antd';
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

  // 部门负责人候选：在职内部账号（可为管理员角色，如运营组负责人）
  const [userOpts, setUserOpts] = useState([]);
  useEffect(() => {
    if (!canUpdate) return;
    api.get('/users/options').then((res) => {
      if (res.code === 0) {
        const list = (res.data || []).filter((u) => !['cps_channel_user', 'cps_channel_viewer'].includes(u.role));
        const dup = new Set(list.map((u) => u.name).filter((n, i, a) => a.indexOf(n) !== i));
        setUserOpts(list.map((u) => ({ value: u.id, label: dup.has(u.name) ? `${u.name}（${u.username}）` : u.name })));
      }
    }).catch(() => {});
  }, [canUpdate]);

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
        await api.put(`/departments/${editingRecord.id}`, { ...values, manager_user_id: values.manager_user_id ?? null });
        message.success('已更新');
      } else {
        await api.post('/departments', values);
        message.success('已创建');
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
    form.setFieldsValue({ name: record.name, manager_user_id: record.manager_user_id ?? null });
    setModalVisible(true);
  };

  const handleDelete = async (id) => {
    try {
      await api.delete(`/departments/${id}`);
      message.success('已删除');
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
        // 显式配置的负责人在前，其余是部门经理角色的账号；提醒按这两者发送
        const managers = (record.Users || []).filter(u => (u.role === 'dept' || u.role === 'dept_manager') && u.id !== record.manager_user_id);
        const configured = record.manager_user_id ? [{ id: record.manager_user_id, name: record.manager_name || `#${record.manager_user_id}` }] : [];
        const all = [...configured, ...managers];
        return all.length > 0
          ? all.map(m => <Tag key={m.id}>{m.name}</Tag>)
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
        scroll={{ x: 'max-content' }}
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
          {editingRecord && (
            <Form.Item name="manager_user_id" label="部门负责人" extra="该部门的提醒和预警会发给负责人">
              <Select className="ui-field" allowClear showSearch optionFilterProp="label" placeholder="选择负责人" options={userOpts} />
            </Form.Item>
          )}
        </Form>
      </SurfaceModal>
    </div>
  );
}

export default DepartmentPage;
