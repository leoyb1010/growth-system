import SurfaceModal from '../components/ui/SurfaceModal';
import React, { useEffect, useState } from 'react';
import PageHeader from '../components/ui/PageHeader';
import { Table, Button, Modal, Form, Input, Select, message, Tag, Row, Col, Popconfirm, Space } from 'antd';
import { notifyFetchError } from '../utils/constants';

import { api, useAuth } from '../hooks/useAuth';
import useSubmitGuard from '../hooks/useSubmitGuard';
import { canUser } from '../permissions/ability';
import DepartmentSelect from '../components/DepartmentSelect';
import PermissionMatrix from '../components/ui/PermissionMatrix';
import LedgerIcon from '../components/ui/LedgerIcon';
import dayjs from 'dayjs';

const { Option } = Select;

// 后端以 JSON 数组字符串存储（如 "[20,21,23]"），表单用数组。空值一律回落为空数组=不限制。
function parseProductIds(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

const ROLE_MAP = {
  admin: { label: '超级管理员', color: undefined },
  super_admin: { label: '超级管理员', color: undefined },
  dept_manager: { label: '部门负责人', color: undefined },
  dept: { label: '部门负责人', color: undefined },
  dept_staff: { label: '普通成员', color: 'var(--mute)' },
  department_member: { label: '普通成员', color: 'var(--mute)' },
  cps_admin: { label: 'CPS管理员', color: undefined },
  cps_ops: { label: 'CPS运营', color: undefined },
  cps_channel_user: { label: 'CPS渠道录入', color: undefined },
  cps_channel_viewer: { label: 'CPS渠道只读', color: undefined },
  aso_admin: { label: 'ASO管理员', color: undefined },
  aso_ops: { label: 'ASO运营', color: undefined },
  aso_viewer: { label: 'ASO查看者', color: undefined },
  supervisor: { label: '督导', color: undefined },
};

const STATUS_MAP = {
  // 账号状态是"分类"，不是好坏：启用中性、停用静默、待激活浅绿（待办）
  active: { label: '启用', color: undefined },
  disabled: { label: '停用', color: 'var(--mute)' },
  pending: { label: '待激活', color: 'var(--downSoft)' },
};

function UserPage() {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [resetPwdModalVisible, setResetPwdModalVisible] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [resetPwdUser, setResetPwdUser] = useState(null);
  const [form] = Form.useForm();
  const [resetPwdForm] = Form.useForm();
  const [cpsChannels, setCpsChannels] = useState([]);
  const [cpsProducts, setCpsProducts] = useState([]);
  const { user: currentUser } = useAuth();
  // 页内写操作门槛（r7 S-5）。这一页此前完全没有权限判断：督导有 user.read，
  // 侧栏又把它放进来了，于是进来就是「新增用户 / 编辑 / 重置密码 / 禁用 / 删除」
  // 五个必 403 的按钮（实测确认）。侧栏入口已按 user.create 收窄，但路由没有守卫，
  // 直接敲地址仍进得来 —— 所以每个按钮都必须自带门槛，不能只靠菜单藏。
  // 权限点对齐后端 routes/index.js：DELETE /users/:id 要的是 user.update，不是独立的删除权限。
  const canCreate = canUser(currentUser, 'user.create');
  const canUpdate = canUser(currentUser, 'user.update');
  const canResetPwd = canUser(currentUser, 'user.reset_password');
  const canDisable = canUser(currentUser, 'user.disable');
  const canAnyWrite = canUpdate || canResetPwd || canDisable;

  useEffect(() => {
    fetchUsers();
    loadCpsChannels();
    loadCpsProducts();
  }, []);

  const loadCpsChannels = async () => {
    try {
      const res = await api.get('/cps/channels');
      if (res.code === 0) setCpsChannels(res.data || []);
    } catch {}
  };

  const loadCpsProducts = async () => {
    try {
      const res = await api.get('/cps/products');
      if (res.code === 0) setCpsProducts(res.data || []);
    } catch {}
  };

  const fetchUsers = async () => {
    setLoading(true);
    try {
      const res = await api.get('/users');
      if (res.code === 0) setUsers(res.data);
    } catch (err) {
      notifyFetchError(err, '获取用户列表失败');
    } finally {
      setLoading(false);
    }
  };

  // 创建用户没有服务端去重：弹窗「确定」被双击就会建出两个同名账号（第二个多半以
  // 用户名冲突失败，但网络慢时两条都能落库）。与项目/月度/成果同款，提交期间上锁。
  const { submit: handleSubmit, isSubmitting } = useSubmitGuard(async (values) => {
    try {
      if (editingUser) {
        await api.put(`/users/${editingUser.id}`, values);
        message.success('用户更新成功');
      } else {
        await api.post('/users', values);
        message.success('用户创建成功');
      }
      setModalVisible(false);
      setEditingUser(null);
      form.resetFields();
      fetchUsers();
    } catch (err) {
      notifyFetchError(err, '操作失败');
    }
  });

  const handleDelete = async (id) => {
    try {
      await api.delete(`/users/${id}`);
      message.success('用户删除成功');
      fetchUsers();
    } catch (err) {
      notifyFetchError(err, '删除失败');
    }
  };

  const handleResetPassword = async (values) => {
    try {
      await api.post(`/users/${resetPwdUser.id}/reset-password`, { new_password: values.new_password });
      message.success('密码重置成功');
      setResetPwdModalVisible(false);
      setResetPwdUser(null);
      resetPwdForm.resetFields();
    } catch (err) {
      notifyFetchError(err, '密码重置失败');
    }
  };

  const { submit: guardedResetPassword, isSubmitting: resettingPwd } = useSubmitGuard(handleResetPassword);

  const handleToggleStatus = async (user) => {
    try {
      const action = user.status === 'disabled' ? 'enable' : 'disable';
      await api.post(`/users/${user.id}/${action}`);
      message.success(user.status === 'disabled' ? '用户已启用' : '用户已禁用');
      fetchUsers();
    } catch (err) {
      notifyFetchError(err, '操作失败');
    }
  };

  // 统计数据
  const totalUsers = users.length;
  const activeUsers = users.filter(u => (u.status || 'active') === 'active').length;
  const adminUsers = users.filter(u => ['admin', 'super_admin'].includes(u.role)).length;

  const columns = [
    { title: 'ID', dataIndex: 'id', key: 'id', width: 60 },
    { title: '用户名', dataIndex: 'username', key: 'username', width: 100 },
    { title: '姓名', dataIndex: 'name', key: 'name', width: 100 },
    {
      title: '角色',
      dataIndex: 'role',
      key: 'role',
      width: 120,
      render: (role) => {
        const info = ROLE_MAP[role] || { label: role, color: undefined };
        return <Tag color={info.color}>{info.label}</Tag>;
      }
    },
    {
      title: '部门',
      dataIndex: ['Department', 'name'],
      key: 'dept',
      width: 100,
      render: (dept) => dept || '-'
    },
    {
      title: '邮箱',
      dataIndex: 'email',
      key: 'email',
      width: 140,
      render: (v) => v || '-'
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 80,
      render: (status) => {
        const s = status || 'active';
        const info = STATUS_MAP[s] || { label: s, color: 'var(--mute)' };
        return <Tag color={info.color}>{info.label}</Tag>;
      }
    },
    {
      title: '最后登录',
      dataIndex: 'last_login_at',
      key: 'last_login',
      width: 150,
      // 与审计日志同格式（MM-DD HH:mm）。toLocaleString 给的 2026/5/29 17:53:23
      // 是全站唯一一处斜杠日期，且秒级精度在这里没有信息量。
      render: (v) => v ? dayjs(v).format('MM-DD HH:mm') : '—'
    },
    {
      title: '操作',
      key: 'action',
      // fixed:'right' 让操作列常驻右侧。表格已有 scroll={{x:'max-content'}}，但 macOS 的
      // 覆盖式滚动条平时不显示，用户看到的是「删除」被切成半个「删」字，像渲染坏了，
      // 而被切掉的恰好是破坏性操作、紧邻的是「禁用」，很容易误点。
      fixed: 'right',
      width: 320,   // 四个带图标的按钮需要 ~310px；260 时 flex 把图标压到 1px
      render: (_, record) => (
        <Space size="small">
          {canUpdate && (
            <Button type="link" size="small" icon={<LedgerIcon name="edit" />} onClick={() => { setEditingUser(record); form.setFieldsValue({ ...record, cps_product_ids: parseProductIds(record.cps_product_ids) }); setModalVisible(true); }} className="ui-control">
              编辑
            </Button>
          )}
          {canResetPwd && (
            <Button type="link" size="small" icon={<LedgerIcon name="key" />} onClick={() => { setResetPwdUser(record); resetPwdForm.resetFields(); setResetPwdModalVisible(true); }} className="ui-control">
              重置密码
            </Button>
          )}
          {canDisable && record.username !== 'admin' && (
            record.status === 'disabled' ? (
              <Button type="link" size="small" icon={<LedgerIcon name="checkCircle" />} style={{ color: 'var(--dim)' }} onClick={() => handleToggleStatus(record)} className="ui-control">
                启用
              </Button>
            ) : (
              <Popconfirm title={`确定禁用 ${record.name}？`} onConfirm={() => handleToggleStatus(record)}>
                <Button type="link" size="small" danger icon={<LedgerIcon name="stop" />} className="ui-control">禁用</Button>
              </Popconfirm>
            )
          )}
          {canUpdate && record.username !== 'admin' && (
            <Popconfirm title={`确定删除 ${record.name}？此操作不可恢复`} onConfirm={() => handleDelete(record.id)}>
              <Button type="link" size="small" danger icon={<LedgerIcon name="trash" />} className="ui-control">删除</Button>
            </Popconfirm>
          )}
        </Space>
      )
    }
  ].filter((col) => col.key !== 'action' || canAnyWrite);   // 一个写权限都没有就整列不渲染

  return (
    <div className="ui-page-user">
      {/* 统计卡 */}
      <PageHeader
        help="users"
        title="用户管理"
        subtitle="账号、角色与叠加权限维护"
        extra={canCreate ? (
          <Button type="primary" icon={<LedgerIcon name="plus" />} onClick={() => { setEditingUser(null); form.resetFields(); setModalVisible(true); }} className="ui-control">
            新增用户
          </Button>
        ) : null}
      />
      {/* 统计条走 /today 同款 stat-strip（与部门管理一致），
          替换四张 antd Statistic 默认白卡：数字非等宽、四卡抢戏。 */}
      <div className="stat-strip l1">
        {[
          { k: 'total', label: '总用户数', n: totalUsers, hint: '人' },
          { k: 'active', label: '启用中', n: activeUsers, hint: '人' },
          { k: 'admin', label: '高权限账号', n: adminUsers, hint: '个' },
          { k: 'off', label: '停用账号', n: totalUsers - activeUsers, hint: '个' },
        ].map((c) => (
          <div className="stat-cell" key={c.k}>
            <span className="stat-label">{c.label}</span>
            <span className="stat-n" style={{ color: 'var(--ink)' }}>{c.n}</span>
            <span className="stat-unit">{c.hint}</span>
          </div>
        ))}
      </div>

      <Table dataSource={users} columns={columns} rowKey="id" loading={loading} scroll={{ x: 'max-content' }} size="small"  className="ui-table"/>

      {/* 权限矩阵（方案 §4.9）：三色方块，由权限表推导，与实际判定同源 */}
      <div className="section-title">
        角色权限矩阵
        <span className="section-title-sub">开账号前先看这张表：给什么角色，就等于给了哪些模块的读写</span>
      </div>
      <PermissionMatrix />

      {/* 用户编辑/创建弹窗 */}
      <SurfaceModal
        title={editingUser ? '编辑用户' : '新增用户'}
        open={modalVisible}
        onOk={() => form.submit()}
        confirmLoading={isSubmitting}
        onCancel={() => { setModalVisible(false); setEditingUser(null); }}
        width={560}
      >
        <Form form={form} onFinish={handleSubmit} layout="vertical" className="ui-form">
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="username" label="用户名" rules={[{ required: true }]}>
                <Input disabled={!!editingUser}  className="ui-field"/>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="name" label="姓名" rules={[{ required: true }]}>
                <Input  className="ui-field"/>
              </Form.Item>
            </Col>
          </Row>
          {!editingUser && (
            <Form.Item name="password" label="密码" rules={[
              { required: true, min: 8, message: '密码不少于8位' },
              { pattern: /^(?=.*[A-Za-z])(?=.*\d).+$/, message: '密码必须同时包含字母和数字' }
            ]}>
              <Input.Password placeholder="不少于8位，包含字母和数字"  className="ui-field"/>
            </Form.Item>
          )}
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="email" label="邮箱">
                <Input placeholder="user@example.com"  className="ui-field"/>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="mobile" label="手机号">
                <Input placeholder="13800138000"  className="ui-field"/>
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="role" label="角色" rules={[{ required: true }]} initialValue="dept_manager">
                <Select className="ui-field">
                  <Option value="admin">超级管理员</Option>
                  <Option value="dept_manager">部门负责人</Option>
                  <Option value="dept_staff">普通成员</Option>
                  <Option value="cps_admin">CPS管理员</Option>
                  <Option value="cps_ops">CPS运营</Option>
                  <Option value="cps_channel_user">CPS渠道录入</Option>
                  <Option value="cps_channel_viewer">CPS渠道只读</Option>
                  <Option value="aso_admin">ASO管理员</Option>
                  <Option value="aso_ops">ASO运营</Option>
                  <Option value="aso_viewer">ASO查看者</Option>
                  <Option value="supervisor">督导</Option>
                </Select>
              </Form.Item>
            </Col>
            <Col span={12}>
              {/* 部门角色的数据范围完全由 dept_id 决定：留空会让该账号绕过部门隔离，
                  后端已拒绝这种组合，这里同步成必填，别让人填完一屏才被打回。 */}
              <Form.Item
                noStyle
                shouldUpdate={(prev, cur) => prev.role !== cur.role}
              >
                {({ getFieldValue }) => {
                  const role = getFieldValue('role');
                  const deptRequired = ['dept', 'dept_manager', 'dept_staff'].includes(role);
                  return (
                    <Form.Item
                      name="dept_id"
                      label="所属部门"
                      rules={deptRequired ? [{ required: true, message: '部门角色必须指定所属部门' }] : []}
                    >
                      <DepartmentSelect
                        allowClear={!deptRequired}
                        placeholder={deptRequired ? '部门角色必填' : '管理员可不选'}
                      />
                    </Form.Item>
                  );
                }}
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="cps_role" label="CPS权限叠加">
                <Select allowClear placeholder="不叠加CPS权限" className="ui-field">
                  <Option value="admin">CPS管理员</Option>
                  <Option value="ops">CPS运营</Option>
                  <Option value="channel_user">CPS渠道录入</Option>
                </Select>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="cps_channel_id" label="绑定CPS渠道">
                <Select allowClear placeholder="选择渠道" className="ui-field">
                  {(cpsChannels || []).map(c => <Option key={c.id} value={c.id}>{c.name}</Option>)}
                </Select>
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={24}>
              <Form.Item
                name="cps_product_ids"
                label="CPS产品白名单"
                tooltip="仅对绑定了CPS渠道的账号生效。留空 = 可见该渠道全部产品；选定后该账号只能查询所选产品的数据"
              >
                <Select mode="multiple" allowClear placeholder="留空表示不限制（该渠道全部产品）" optionFilterProp="children" className="ui-field">
                  {(cpsProducts || []).map(p => <Option key={p.id} value={p.id}>{p.name}</Option>)}
                </Select>
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="aso_role" label="ASO权限叠加">
                <Select allowClear placeholder="不叠加ASO权限" className="ui-field">
                  <Option value="admin">ASO管理员</Option>
                  <Option value="ops">ASO运营</Option>
                  <Option value="viewer">ASO查看者</Option>
                </Select>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="status" label="账号状态" initialValue="active">
                <Select className="ui-field">
                  <Option value="active">启用</Option>
                  <Option value="disabled">停用</Option>
                  <Option value="pending">待激活</Option>
                </Select>
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="must_change_password" label="首次登录改密" initialValue={true}>
                <Select className="ui-field">
                  <Option value={false}>否</Option>
                  <Option value={true}>是</Option>
                </Select>
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </SurfaceModal>

      {/* 重置密码弹窗（管理员重置他人密码，不需要旧密码） */}
      <SurfaceModal
        title={`重置密码 - ${resetPwdUser?.name || ''}`}
        open={resetPwdModalVisible}
        onOk={() => resetPwdForm.submit()}
        confirmLoading={resettingPwd}
        onCancel={() => { setResetPwdModalVisible(false); setResetPwdUser(null); }}
      >
        <div className="alert-strip alert-strip-warn"><span className="alert-strip-txt">管理员重置密码操作将被审计日志记录。重置后请通知用户尽快修改密码。</span></div>
        <Form form={resetPwdForm} onFinish={guardedResetPassword} layout="vertical" className="ui-form">
          <Form.Item name="new_password" label="新密码" rules={[
            { required: true, min: 8, message: '密码不少于8位' },
            { pattern: /^(?=.*[A-Za-z])(?=.*\d).+$/, message: '密码必须同时包含字母和数字' }
          ]}>
            <Input.Password placeholder="输入新密码（不少于8位，包含字母和数字）"  className="ui-field"/>
          </Form.Item>
          <Form.Item
            name="confirm_password"
            label="确认密码"
            rules={[
              { required: true, message: '请确认密码' },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue('new_password') === value) return Promise.resolve();
                  return Promise.reject(new Error('两次输入的密码不一致'));
                },
              }),
            ]}
          >
            <Input.Password placeholder="再次输入新密码"  className="ui-field"/>
          </Form.Item>
        </Form>
      </SurfaceModal>
    </div>
  );
}

export default UserPage;
