import React, { useState, useEffect } from 'react';
import { Table, Card, Button, Tag, Form, Select, Input, message, Popconfirm } from 'antd';
import dayjs from 'dayjs';
import EmptyState from '../components/EmptyState';
import SurfaceModal from '../components/ui/SurfaceModal';
import { notifyFetchError } from '../utils/constants';
import PageHeader from '../components/ui/PageHeader';
import { useAuth } from '../hooks/useAuth';
import useSubmitGuard from '../hooks/useSubmitGuard';
import { canUser } from '../permissions/ability';
import LedgerIcon from '../components/ui/LedgerIcon';

const MODULE_OPTIONS = [
  { value: 'kpis', label: '核心指标' },
  { value: 'projects', label: '重点工作' },
  // 业务线业绩已摘出（2026-08-29 产品决策）：业绩表无季度维度，归档锁对它无效
  { value: 'monthly_tasks', label: '月度工作' },
  { value: 'achievements', label: '季度成果' }
];

// 年份按当年 ±1 动态生成：写死 2025–2027 时，2028 年起就归档不了（第九轮修过别处同类的「写死 2026」）
const yearOptions = (y = dayjs().year()) => [y - 1, y, y + 1].map((v) => ({ value: v, label: String(v) }));

const QUARTER_OPTIONS = [
  { value: 'Q1', label: 'Q1' },
  { value: 'Q2', label: 'Q2' },
  { value: 'Q3', label: 'Q3' },
  { value: 'Q4', label: 'Q4' }
];

function ArchivePage() {
  const { api, user } = useAuth();
  // 归档是「把一个季度锁成只读」的破坏性动作，权限点是 archive.create / archive.delete
  // （只有超管有）。督导只有 archive.read，此前这一页对它照样渲染「新建归档 / 取消归档」（r7 S-5）。
  const canCreate = canUser(user, 'archive.create');
  const canDelete = canUser(user, 'archive.delete');
  const [archives, setArchives] = useState([]);
  const [loading, setLoading] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [form] = Form.useForm();

  const fetchArchives = async () => {
    setLoading(true);
    try {
      const res = await api.get('/archives');
      if (res.code === 0) {
        setArchives(res.data);
      }
    } catch (err) {
      message.error(notifyFetchError(err, '获取归档列表失败'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchArchives();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 归档是 findOrCreate 语义，双击「确定」第二次会返回「该模块季度已归档」的报错，
  // 用户看到的是一个既成功又失败的弹窗。提交期间上锁，与其它创建入口一致。
  const { submit: handleCreate, isSubmitting } = useSubmitGuard(async (values) => {
    try {
      const res = await api.post('/archives', {
        ...values,
        year: parseInt(values.year)
      });
      if (res.code === 0) {
        message.success('归档成功');
        setModalVisible(false);
        form.resetFields();
        fetchArchives();
      } else {
        message.error(res.message || '归档失败');
      }
    } catch (err) {
      notifyFetchError(err, '归档失败');
    }
  });

  const handleDelete = async (id) => {
    try {
      const res = await api.delete(`/archives/${id}`);
      if (res.code === 0) {
        message.success('已取消归档');
        fetchArchives();
      }
    } catch (err) {
      notifyFetchError(err, '取消归档失败');
    }
  };

  const columns = [
    {
      title: '模块',
      dataIndex: 'module',
      render: (v) => MODULE_OPTIONS.find(m => m.value === v)?.label || v
    },
    {
      title: '季度',
      dataIndex: 'quarter',
      render: (v) => <Tag>{v}</Tag>
    },
    {
      title: '年份',
      dataIndex: 'year'
    },
    {
      title: '归档时间',
      dataIndex: 'archived_at',
      render: (v) => new Date(v).toLocaleString('zh-CN')
    },
    {
      title: '备注',
      dataIndex: 'note',
      ellipsis: true
    },
    ...(canDelete ? [{
      title: '操作',
      width: 120,
      render: (_, record) => (
        <Popconfirm
          title="确定取消归档？"
          description="取消后该季度数据可再次编辑"
          onConfirm={() => handleDelete(record.id)}
          okText="确定"
          cancelText="取消"
        >
          <Button type="link" danger icon={<LedgerIcon name="unlock" />}>取消归档</Button>
        </Popconfirm>
      )
    }] : []),
  ];

  return (
    <div className="app-page">
      {/* 主操作进页头右侧：全站规范（新增部门/新增用户都在页头），
          原来塞在卡片内左上角，是唯一一个不合位的主按钮。 */}
      <PageHeader
        help="archive" title="归档管理" subtitle="季度结束后锁定数据为只读，防止事后改数"
        extra={canCreate ? (
          <Button type="primary" icon={<LedgerIcon name="lock" />} onClick={() => setModalVisible(true)}>
            新建归档
          </Button>
        ) : null}
      />
      <Card style={{ marginTop: 16 }}>
        <Table
          rowKey="id"
          columns={columns}
          dataSource={archives}
          loading={loading}
          pagination={{ pageSize: 10 }}
          size="small"
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: loading ? ' ' : (
            <EmptyState compact variant="inbox" title="还没有任何归档"
              reason="季度结束后在这里锁定该季数据：归档后重点工作、指标、月度重点、季度成果都变为只读，防止事后改数。" />
          ) }}
        />
      </Card>

      {/* destroyOnHidden：关闭即销毁表单实例。不然重开时上次的红色校验文案
          和 500 字备注还在，与 /users /departments /achievements 的行为也对不上。
          2026-10：改走 SurfaceModal 统一外壳（提交锁、首字段聚焦、精修弹层样式），不再直用 antd Modal。 */}
      <SurfaceModal
        title="新建季度归档"
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        onOk={() => form.submit()}
        confirmLoading={isSubmitting}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" onFinish={handleCreate}>
          <Form.Item name="module" label="模块" rules={[{ required: true }]}>
            <Select placeholder="选择业务模块" options={MODULE_OPTIONS} />
          </Form.Item>
          <Form.Item name="quarter" label="季度" rules={[{ required: true }]}>
            <Select placeholder="选择季度" options={QUARTER_OPTIONS} />
          </Form.Item>
          <Form.Item name="year" label="年份" rules={[{ required: true }]} initialValue={dayjs().year()}>
            <Select placeholder="选择年份" options={yearOptions()} />
          </Form.Item>
          <Form.Item name="note" label="备注">
            <Input.TextArea rows={2} placeholder="可选：填写归档说明" />
          </Form.Item>
        </Form>
      </SurfaceModal>
    </div>
  );
}

export default ArchivePage;
