import SurfaceModal from '../ui/SurfaceModal';
import EditChangeSummary from '../ui/EditChangeSummary';
import React, { useEffect, useRef, useState } from 'react';
import { Table, Button, Space, Tag, DatePicker, Select, Modal, Form, Input, InputNumber, Popconfirm, message, Row, Col } from 'antd';

import { cpsApi, cpsBus } from '../../services/cpsService';
import { useGuardedClose } from '../ui/PanelModal';
import useSubmitGuard from '../../hooks/useSubmitGuard';
import { useAuth } from '../../hooks/useAuth';
import { can, isCpsChannelUser } from '../../permissions/ability';
import { fmtAmount, fmtInt, fmtRatioPct } from '../../utils/format';
import { refundRateToken } from '../../utils/refundRatePresentation';
import MoneyInput from './MoneyInput';
import dayjs from 'dayjs';
import ImportReview from '../ui/ImportReview';
import LedgerIcon from '../ui/LedgerIcon';
import { notifyFetchError } from '../../utils/constants';
import { useSearchParams, useLocation } from 'react-router-dom';

const EDIT_FIELDS = [
  {key:'new_sign_count',label:'新签数',numeric:true,affectsAmount:true},
  {key:'new_terminate_count',label:'解约数',numeric:true},
  {key:'new_refund_count',label:'新签退款',numeric:true,affectsAmount:true},
  {key:'renewal_count',label:'续费数',numeric:true,affectsAmount:true},
  {key:'renewal_refund_count',label:'续费退款',numeric:true,affectsAmount:true},
  {key:'after_sale_refund_count',label:'售后退款',numeric:true,affectsAmount:true},
  {key:'complaint_count',label:'客诉数',numeric:true},
  {key:'unit_price',label:'单价',numeric:true,affectsAmount:true},
  {key:'remark',label:'备注'},
];

function CpsMetricsTab({ channelId, readOnly = false, countOnly = false }) {
  const { user } = useAuth();
  const role = user?.role || 'dept_staff';
  const cpsRole = user?.cps_role;
  // readOnly 由调用方(只读观察者视图)强制置为只读；否则按权限判断
  // 后端 POST/PUT/DELETE /cps/metrics 只认 cps.write；渠道账号（channel_upload）点了必 403，录入走「日报录入」页签（复审 R3）
  const canWrite = !readOnly && can(role, 'cps.write', cpsRole);
  const isChannelUser = isCpsChannelUser(user) || readOnly;

  const [loading, setLoading] = useState(false);
  const [errorState, setErrorState] = useState(null); // null | 'forbidden' | 'error'
  const [loaded, setLoaded] = useState(null);
  const [duplicate, setDuplicate] = useState(null);
  const duplicateRef = useRef(null);
  const [dirty, setDirty] = useState(false);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 20, total: 0 });
  const [channels, setChannels] = useState([]);
  const [products, setProducts] = useState([]);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingRecord, setEditingRecord] = useState(null);
  const cancelCreate = useGuardedClose(dirty, () => setModalVisible(false));
  const [snapshotVisible, setSnapshotVisible] = useState(false);
  const [snapshots, setSnapshots] = useState([]);
  const [form] = Form.useForm();
  const [searchParams] = useSearchParams();
  const routeLoc = useLocation();
  const initialDate = routeLoc.pathname === '/cps' ? searchParams.get('date') : null;
  const validInitialDate = initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate) ? initialDate : null;
  const [filters, setFilters] = useState({
    ...(channelId ? { channel_ids: String(channelId) } : {}),
    ...(validInitialDate ? { start_date: validInitialDate, end_date: validInitialDate } : {}),
  });

  // 渠道用户自动同步渠道过滤，且不允许前端切换
  useEffect(() => {
    if (isChannelUser && channelId) {
      setFilters(f => f.channel_ids === String(channelId) ? f : { ...f, channel_ids: String(channelId) });
    }
  }, [isChannelUser, channelId]);
  const [importResultModal, setImportResultModal] = useState(null);
  const [importPreview, setImportPreview] = useState([]);

  useEffect(() => { cpsApi.getChannels().then(r => { if (r.code === 0) setChannels(r.data || []); }).catch(() => {}); }, []);
  useEffect(() => { cpsApi.getProducts().then(r => { if (r.code === 0) setProducts(r.data || []); }).catch(() => {}); }, []);

  const updateFilters = (patch) => {
    setFilters(f => ({ ...f, ...patch }));
    setPagination(p => ({ ...p, page: 1 }));
  };

  // 2026-08-29 审计 FE-N1：筛选/翻页连点时旧响应可能后到，只认最后一次请求
  const fetchSeq = useRef(0);

  const params = { ...filters, page: pagination.page, pageSize: pagination.pageSize };
  const scope = JSON.stringify(params);
  // 筛选一变就撤下旧行和总数，失败时不让旧行的编辑或删除入口重新出现。
  const currentRows = loaded?.scope === scope && !errorState ? loaded.rows : [];
  const fetchData = () => {
    const my = ++fetchSeq.current;
    setLoading(true);
    setErrorState(null);
    cpsApi.getMetrics(params)
      .then(res => {
        if (my !== fetchSeq.current) return;
        if (res.code !== 0) throw res;
        setLoaded({ scope, rows: res.data.rows || [] });
        setPagination(p => ({ ...p, total: res.data.total || 0 }));
      })
      .catch(err => {
        if (my !== fetchSeq.current) return;
        setLoaded(null);
        setErrorState(Number(err?.code) === 403 ? 'forbidden' : 'error');
      })
      .finally(() => { if (my === fetchSeq.current) setLoading(false); });
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchData 每次渲染新建，依赖它会每次渲染都重拉；它读的状态就是这里列出的依赖
  useEffect(() => { fetchData(); }, [filters, pagination.page, pagination.pageSize]);
  // 卸载即作废在途请求，防卸载后 setState
  useEffect(() => () => { fetchSeq.current += 1; }, []);

  // 事件总线：只注册一次，但回调要拿到**最新的** fetchData（带当前筛选/分页）——
  // 否则跨页签变更后会按首轮闭包里的初始筛选、第 1 页重拉，列表与分页器脱节（复审 R3）
  const fetchRef = useRef(null);
  useEffect(() => { fetchRef.current = fetchData; });
  useEffect(() => {
    const off = cpsBus.on((event, result, source) => {
      // 本页导入会自动切换至导入范围，只拉新范围。其他写入统一由总线刷新。
      if (source === fetchRef && result?.success && result.affected_dates?.length) return;
      if (event === 'metrics:changed' && fetchRef.current) fetchRef.current();
    });
    return off;
  }, []);

  const columns = [
    { title: '日期', dataIndex: 'stat_date', width: 100, fixed: 'left' },   // sorter 未接 onChange，箭头会亮数据不动 → 去掉（复审 R3）
    { title: '渠道', dataIndex: ['channel', 'name'], width: 90 },
    { title: '产品', dataIndex: ['product', 'name'], width: 90 },
    { title: '单价', dataIndex: 'unit_price', width: 80, render: v => fmtAmount(v, { fixed: true }) },
    { title: '新签', dataIndex: 'new_sign_count', width: 60, render: v => <Tag>{v}</Tag> },
    { title: '新签金额', dataIndex: 'new_sign_amount', width: 90, render: v => fmtAmount(v, { fixed: true }) },
    { title: '解约', dataIndex: 'new_terminate_count', width: 60, render: v => <Tag color="var(--down)">{v}</Tag> },
    { title: '解约率', dataIndex: 'new_terminate_rate', width: 70, render: v => fmtRatioPct(v) },
    { title: '退款', dataIndex: 'new_refund_count', width: 60 },
    // 退款率着色：≥25% 落后绿、≥15% 浅绿、其余中性（与预警阈值一致）
    { title: '退款率', dataIndex: 'new_refund_rate', width: 70, render: v => {
      const color = `var(--${refundRateToken(v)})`;
      return <span style={{ color, fontFamily: 'var(--font-mono)' }}>{fmtRatioPct(v)}</span>;
    } },
    { title: '续费', dataIndex: 'renewal_count', width: 60, render: v => <Tag color="var(--up)">{v}</Tag> },
    { title: '续费金额', dataIndex: 'renewal_amount', width: 90, render: v => fmtAmount(v, { fixed: true }) },
    { title: '续费退款', dataIndex: 'renewal_refund_count', width: 70 },
    { title: '售后', dataIndex: 'after_sale_refund_count', width: 60 },
    { title: '售后率', dataIndex: 'after_sale_refund_rate', width: 70, render: v => fmtRatioPct(v) },
    { title: '有效签约', dataIndex: 'effective_count', width: 70 },
    { title: '有效收入', dataIndex: 'effective_amount', width: 100, render: v => <strong>{fmtAmount(v, { fixed: true })}</strong> },
    { title: '实际订单', dataIndex: 'actual_count', width: 70 },
    { title: '实际金额', dataIndex: 'actual_amount', width: 90, render: v => fmtAmount(v, { fixed: true }) },
    { title: '客诉', dataIndex: 'complaint_count', width: 60, render: v => v > 0 ? <Tag color="var(--down)">{v}</Tag> : v },
    { title: '版本', dataIndex: 'version', width: 50 },
    { title: '来源', dataIndex: 'source', width: 80, render: v => <Tag>{v}</Tag> },
    { title: '操作', key: 'actions', width: 180, fixed: 'right', render: (_, r) => canWrite ? (
      <Space size="small">
        <Button size="small" aria-label="编辑数据" icon={<LedgerIcon name="edit" />} onClick={() => handleEdit(r)}  className="ui-control"/>
        <Button size="small" aria-label="查看修改历史" title="修改历史" icon={<LedgerIcon name="history" />} onClick={() => viewSnapshots(r.id)}  className="ui-control"/>
        <Popconfirm title="确定删除？" onConfirm={() => handleDelete(r.id)}>
          <Button size="small" danger aria-label="删除这条数据" title="删除" icon={<LedgerIcon name="trash" />}  className="ui-control"/>
        </Popconfirm>
      </Space>
    ) : null }
  ].filter(col => {
    // countOnly(渠道只读观察者)：后端已脱敏金额字段，前端同步隐藏金额/单价列与空操作列，
    // 避免出现一整排「-」。保留全部订单数类列。
    if (!countOnly) return true;
    if (col.key === 'actions') return false;
    const key = String(col.dataIndex || '');
    return !/(_amount|unit_price)/.test(key);
  });

  const handleEdit = (record) => {
    setEditingRecord(record);
    setDuplicate(null);
    setDirty(false);
    form.resetFields();
    form.setFieldsValue({ ...record, stat_date: record.stat_date ? dayjs(record.stat_date) : null });
    setModalVisible(true);
  };

  const handleAdd = () => {
    setEditingRecord(null);
    setDuplicate(null);
    setDirty(false);
    form.resetFields();
    form.setFieldsValue({ stat_date: dayjs(), channel_id: channelId || undefined });
    setModalVisible(true);
  };

  const { submit: handleSave, isSubmitting: saving } = useSubmitGuard(async (keepOpen = false) => {
    try {
      const vals = await form.validateFields();
      const payload = {
        ...vals, stat_date: vals.stat_date.format('YYYY-MM-DD'),
        ...(editingRecord ? { version: editingRecord.version } : { create_only: true }),
      };
      const res = editingRecord ? await cpsApi.updateMetric(editingRecord.id, payload) : await cpsApi.upsertMetric(payload);
      if (res.code !== 0) throw res;
      message.success(editingRecord ? '已更新' : '已创建');
      setDirty(false);
      setDuplicate(null);
      if (keepOpen && !editingRecord) {
        form.resetFields();
        form.setFieldsValue({ stat_date: vals.stat_date, channel_id: vals.channel_id });
      } else {
        setModalVisible(false);
      }
    } catch (e) {
      if (e?.errorFields) return;
      if (!editingRecord && (Number(e?.code) === 409 || e?.__status === 409)) {
        setDuplicate(e);
        return;
      }
      notifyFetchError(e, '保存失败');
    }
  });

  // 手机上提交时表单顶部可能已经滚出视口。
  useEffect(() => {
    if (duplicate && !saving) duplicateRef.current?.focus();
  }, [duplicate, saving]);

  // 删除必须自己接住：403/409/500 时不接，用户点了没反应，还会留一条未处理 rejection
  const handleDelete = async (id) => {
    try {
      const res = await cpsApi.deleteMetric(id);
      if (res.code !== 0) throw res;
      message.success('已删除');
    } catch (e) {
      notifyFetchError(e, '删除失败');
    }
  };

  const viewSnapshots = async (id) => {
    // catch 必须带绑定变量：写成 `catch { notifyFetchError(e, …) }` 时 e 未定义，
    // ReferenceError 从 catch 里再抛出去，提示一次都弹不出来（r7 审计 M-21）
    try { const res = await cpsApi.getSnapshots(id); if (res.code === 0) setSnapshots(res.data || []); setSnapshotVisible(true); }
    catch (e) { notifyFetchError(e, '获取快照失败'); }
  };

  const [importChannelId, setImportChannelId] = useState(null);
  const [importDefaultProductId, setImportDefaultProductId] = useState(null);
  const [importModalVisible, setImportModalVisible] = useState(false);

  const handleImport = async () => {
    // 先选渠道再上传文件
    setImportModalVisible(true);
  };

  // 页头「导入日报」直达（2026-09-23）：/cps?tab=metrics&entry=import 打开导入第 1 步，用掉即从地址栏摘除
  const [entryParams, setEntryParams] = useSearchParams();
  const entryLocation = useLocation();
  useEffect(() => {
    if (entryLocation.pathname !== '/cps' || entryParams.get('entry') !== 'import') return;
    if (canWrite && !isChannelUser) setImportModalVisible(true);
    const next = new URLSearchParams(entryParams);
    next.delete('entry');
    setEntryParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryLocation.pathname, entryParams]);

  const doImport = async () => {
    if (!importChannelId) { message.warning('请选择导入渠道'); return; }
    setImportModalVisible(false);
    const input = document.createElement('input'); input.type = 'file'; input.accept = '.xlsx,.csv';
    input.onchange = async (e) => {
      const file = e.target.files[0]; if (!file) return;
      const fd = new FormData(); fd.append('file', file); fd.append('auto_create_dim', 'true');
      fd.append('forced_channel_id', importChannelId);
      if (importDefaultProductId) fd.append('default_product_id', importDefaultProductId);
      try {
        const res = await cpsApi.importMetrics(fd, fetchRef);
        if (res.code !== 0) { message.error(res.message || '导入失败'); return; }

        const result = res.data || {};
        if (result.success && result.affected_dates?.length) {
          updateFilters({
            start_date: result.affected_dates[0],
            end_date: result.affected_dates[result.affected_dates.length - 1],
            channel_ids: String(importChannelId),
            product_ids: undefined,
          });
        }
        let preview = [];
        if (result.affected_dates?.length) {
          try {
            const previewRes = await cpsApi.getMetrics({
              start_date: result.affected_dates[0],
              end_date: result.affected_dates[result.affected_dates.length - 1],
              channel_ids: String(importChannelId),
              source: 'excel_import',
              pageSize: 200,
              page: 1,
            });
            if (previewRes.code !== 0) throw previewRes;
            preview = previewRes.data.rows || [];
          } catch (e) {
            notifyFetchError(e, '导入结果预览加载失败，请在明细中核对');
          }
        }

        setImportPreview(preview);
        setImportResultModal(result);

        if ((result.success || 0) === 0) {
          Modal.error({
            title: '导入未写入任何数据',
            content: (
              <div>
                <p>本次导入成功数为 0，请检查以下可能原因：</p>
                <ul style={{ paddingLeft: 20 }}>
                  <li>Excel 中缺少产品列（可在上传前选择默认产品）</li>
                  <li>日期列格式不识别</li>
                  <li>产品/渠道名称在系统中不存在且无法自动创建</li>
                </ul>
                {(result.errors || []).length > 0 && (
                  <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 120, overflow: 'auto', background: 'var(--upWash)', padding: 8, borderRadius: 0, fontSize: 'var(--fs-5)' }}>
                    {result.errors.slice(0, 10).join('\n')}
                  </pre>
                )}
              </div>
            ),
            width: 520,
          });
          return;
        }
        message.success(`导入完成：成功 ${fmtInt(result.success)} 条，跳过 ${fmtInt(result.skip)} 条`);
      } catch (e) { notifyFetchError(e, '导入失败'); }   // 同上：catch 必须带 (e)
    };
    input.click();
  };

  const handleExport = async () => {
    try { const res = await cpsApi.exportMetrics(filters); const url = window.URL.createObjectURL(new Blob([res])); const a = document.createElement('a'); a.href = url; a.download = `cps_metrics_${dayjs().format('YYYYMMDD')}.xlsx`; a.click(); }
    catch (e) { notifyFetchError(e, '导出失败'); }   // 同上：catch 必须带 (e)
  };

  return (
    <div className="ui-page-cpsmetricstab">
      <Row gutter={8} style={{ marginBottom: 16 }}>
        <Col><DatePicker.RangePicker value={filters.start_date && filters.end_date ? [dayjs(filters.start_date), dayjs(filters.end_date)] : null} onChange={(dates) => {
          if (!dates) return updateFilters({ start_date: undefined, end_date: undefined });
          updateFilters({ start_date: dates[0].format('YYYY-MM-DD'), end_date: dates[1].format('YYYY-MM-DD') });
        }}  className="ui-field"/></Col>
        {!isChannelUser && <Col><Select placeholder="渠道" value={filters.channel_ids ? Number(filters.channel_ids) : undefined} allowClear onChange={v => updateFilters({ channel_ids: v })} style={{ width: 150 }} className="ui-field">{channels.map(c => <Select.Option key={c.id} value={c.id}>{c.name}</Select.Option>)}</Select></Col>}
        <Col><Select placeholder="产品" value={filters.product_ids ? Number(filters.product_ids) : undefined} allowClear onChange={v => updateFilters({ product_ids: v })} style={{ width: 150 }} className="ui-field">{products.map(p => <Select.Option key={p.id} value={p.id}>{p.name}</Select.Option>)}</Select></Col>
        {canWrite && (
          <Col><Space>
            <Button type="primary" icon={<LedgerIcon name="plus" />} onClick={handleAdd} className="ui-control">新增</Button>
            {!isChannelUser && <><Button icon={<LedgerIcon name="upload" />} onClick={handleImport} className="ui-control">导入Excel</Button>
            <Button icon={<LedgerIcon name="download" />} onClick={handleExport} className="ui-control">导出</Button></>}
          </Space></Col>
        )}
      </Row>
      {errorState && (
        <div role="alert" className="alert-strip alert-strip-warn">
          <span className="alert-strip-txt">{errorState === 'forbidden' ? '当前账号无权查看该数据范围，请联系管理员' : '当前筛选范围的数据加载失败'}</span>
          <Button type="link" size="small" onClick={fetchData} className="ui-control">重试</Button>
        </div>
      )}
      <Table columns={columns} dataSource={currentRows} rowKey="id" loading={loading} scroll={{ x: 1300 }}
        // 超阈值行整行底纹（方案 §4.7）
        rowClassName={(r) => (Number(r.new_refund_rate) * 100 >= 25 ? 'row-over-threshold' : '')}
        pagination={{ current: pagination.page, pageSize: pagination.pageSize, total: loaded?.scope === scope ? pagination.total : 0, onChange: (page, pageSize) => setPagination(prev => ({ ...prev, page, pageSize })) }} size="small"  className="ui-table"/>

      <SurfaceModal forceRender title={editingRecord ? '编辑数据' : '新增数据'} open={modalVisible}
        onOk={() => handleSave()} okText="保存" confirmLoading={saving} dirty={dirty}
        onCancel={() => { if (!saving) setModalVisible(false); }} width={editingRecord ? 880 : 600}
        closable={!saving} maskClosable={!saving} keyboard={!saving} cancelButtonProps={{ disabled: saving }}
        footer={editingRecord ? undefined : (
          <Space wrap>
            <Button disabled={saving} onClick={cancelCreate} className="ui-control">取消</Button>
            <Button disabled={saving} onClick={() => handleSave(true)} className="ui-control">保存并继续</Button>
            <Button type="primary" loading={saving} onClick={() => handleSave()} className="ui-control">保存</Button>
          </Space>
        )}>
        {duplicate && (
          <div ref={duplicateRef} role="alert" tabIndex={-1} className="alert-strip alert-strip-warn" style={{ flexWrap: 'wrap' }}>
            <span className="alert-strip-txt">{duplicate.message || '该日期、渠道和产品已有日报，本次未覆盖原记录。'}</span>
            {duplicate.existing?.id && (
              <Button size="small" disabled={saving} onClick={() => handleEdit(duplicate.existing)} className="ui-control">查看并编辑已有记录</Button>
            )}
          </div>
        )}
        <Form form={form} layout="vertical" disabled={saving} className="ui-form"
          onValuesChange={() => { setDirty(true); setDuplicate(null); }}>
          {editingRecord && <dl className="ui-readonly-identity" aria-label="当前记录（只读）">
            <div><dt>日期</dt><dd>{editingRecord.stat_date}</dd></div>
            <div><dt>渠道</dt><dd>{editingRecord.channel?.name || channels.find(c => c.id === editingRecord.channel_id)?.name || '—'}</dd></div>
            <div><dt>产品</dt><dd>{editingRecord.product?.name || products.find(p => p.id === editingRecord.product_id)?.name || '—'}</dd></div>
          </dl>}
          <div className={editingRecord ? 'ui-edit-columns' : ''}>
          <div>
          {editingRecord && <h3 className="ui-edit-group">业务数量</h3>}
          <Row gutter={16}>
            <Col xs={24} sm={12} md={8} style={editingRecord ? {display:'none'} : undefined}><Form.Item hidden={!!editingRecord} name="stat_date" label="日期" rules={[{ required: true }]}><DatePicker disabled={!!editingRecord} style={{ width: '100%' }}  className="ui-field"/></Form.Item></Col>
            {!isChannelUser && <Col xs={24} sm={12} md={8} style={editingRecord ? {display:'none'} : undefined}><Form.Item hidden={!!editingRecord} name="channel_id" label="渠道" rules={[{ required: true }]}><Select disabled={!!editingRecord} className="ui-field">{channels.map(c => <Select.Option key={c.id} value={c.id}>{c.name}</Select.Option>)}</Select></Form.Item></Col>}
            <Col xs={24} sm={12} md={8} style={editingRecord ? {display:'none'} : undefined}><Form.Item hidden={!!editingRecord} name="product_id" label="产品" rules={[{ required: true }]}><Select disabled={!!editingRecord} className="ui-field">{products.map(p => <Select.Option key={p.id} value={p.id}>{p.name}</Select.Option>)}</Select></Form.Item></Col>
            <Col xs={24} sm={12} md={8}><Form.Item name="unit_price" label="单价"><MoneyInput /></Form.Item></Col>
            <Col xs={24} sm={12} md={8}><Form.Item name="new_sign_count" label="新签数"><InputNumber style={{ width: '100%' }}  className="ui-field"/></Form.Item></Col>
            <Col xs={24} sm={12} md={8}><Form.Item name="new_terminate_count" label="解约数"><InputNumber style={{ width: '100%' }}  className="ui-field"/></Form.Item></Col>
            <Col xs={24} sm={12} md={8}><Form.Item name="new_refund_count" label="新签退款"><InputNumber style={{ width: '100%' }}  className="ui-field"/></Form.Item></Col>
            <Col xs={24} sm={12} md={8}><Form.Item name="renewal_count" label="续费数"><InputNumber style={{ width: '100%' }}  className="ui-field"/></Form.Item></Col>
            <Col xs={24} sm={12} md={8}><Form.Item name="renewal_refund_count" label="续费退款"><InputNumber style={{ width: '100%' }}  className="ui-field"/></Form.Item></Col>
            <Col xs={24} sm={12} md={8}><Form.Item name="after_sale_refund_count" label="售后退款"><InputNumber style={{ width: '100%' }}  className="ui-field"/></Form.Item></Col>
            <Col xs={24} sm={12} md={8}><Form.Item name="complaint_count" label="客诉数"><InputNumber style={{ width: '100%' }}  className="ui-field"/></Form.Item></Col>
            <Col xs={24} sm={12} md={8}><Form.Item name="remark" label="备注"><Input  className="ui-field"/></Form.Item></Col>
          </Row>
          {editingRecord && <p className="ui-edit-hint">日期、渠道和产品保持不变；修改数量或单价时才按现有规则重新计算金额。</p>}
          </div>
          {editingRecord && <Form.Item noStyle shouldUpdate>{({getFieldsValue}) => <EditChangeSummary before={editingRecord} after={getFieldsValue(true)} fields={EDIT_FIELDS} />}</Form.Item>}
          </div>
        </Form>
      </SurfaceModal>

      <SurfaceModal forceRender title="版本快照" open={snapshotVisible} onCancel={() => setSnapshotVisible(false)} footer={null} width={700}>
        <Table dataSource={snapshots} rowKey="id" columns={[
          { title: '版本', dataIndex: 'version', width: 70 },
          { title: '修改人', dataIndex: 'changed_by_name', width: 100 },
          { title: '原因', dataIndex: 'change_reason', width: 120 },
          { title: '时间', dataIndex: 'created_at', width: 160 },
        ]} size="small" pagination={false}  className="ui-table"/>
      </SurfaceModal>

      {/* 导入渠道选择 */}
      <SurfaceModal
        title="第 1 步 / 共 2 步：选择导入归属渠道和默认产品"
        open={importModalVisible}
        okText="下一步：选择 Excel 文件"
        onOk={doImport}
        onCancel={() => setImportModalVisible(false)}
      >
        <div style={{ marginBottom: 8, color: 'var(--dim)', fontSize: 'var(--fs-4)' }}>
          系统会强制把本次 Excel 中所有行归属到此渠道，不使用 Excel 中的渠道列。
        </div>
        <div style={{ marginBottom: 16 }}>
          <div style={{ marginBottom: 4, fontWeight: 500 }}>归属渠道 <span style={{ color: 'var(--down)' }}>*</span></div>
          <Select placeholder="请选择数据归属渠道" value={importChannelId} onChange={setImportChannelId} style={{ width: '100%' }} className="ui-field">
            {channels.map(c => <Select.Option key={c.id} value={c.id}>{c.name}</Select.Option>)}
          </Select>
        </div>
        <div>
          <div style={{ marginBottom: 4, fontWeight: 500 }}>默认产品 <span style={{ color: 'var(--faint)', fontWeight: 400 }}>(可选)</span></div>
          <div style={{ marginBottom: 8, color: 'var(--faint)', fontSize: 'var(--fs-5)' }}>
            如果 Excel 中没有产品列，所有行将使用此产品
          </div>
          <Select placeholder="无产品列时使用此产品兜底" allowClear value={importDefaultProductId} onChange={setImportDefaultProductId} style={{ width: '100%' }} className="ui-field">
            {products.map(p => <Select.Option key={p.id} value={p.id}>{p.name}</Select.Option>)}
          </Select>
        </div>
      </SurfaceModal>

      <SurfaceModal
        title={`导入复核 · 本次共 ${fmtInt(importResultModal?.total)} 行（成功 ${fmtInt(importResultModal?.success)} / 跳过 ${fmtInt(importResultModal?.skip)}）`}
        open={!!importResultModal}
        onCancel={() => setImportResultModal(null)}
        footer={null}
        width={1100}
      >
        <ImportReview result={importResultModal} />
        <div style={{ height: 12 }} />
        <div style={{ marginBottom: 8, fontWeight: 500 }}>导入后明细预览（前 200 行）</div>
        <Table
          dataSource={importPreview}
          rowKey="id"
          size="small"
          scroll={{ x: 1100, y: 400 }}
          pagination={false}
          columns={[
            { title: '日期', dataIndex: 'stat_date', width: 100 },
            { title: '渠道', dataIndex: ['channel', 'name'], width: 100 },
            { title: '产品', dataIndex: ['product', 'name'], width: 100 },
            { title: '单价', dataIndex: 'unit_price', width: 80, render: v => fmtAmount(v, { fixed: true }) },
            { title: '新签', dataIndex: 'new_sign_count', width: 70 },
            { title: '续费', dataIndex: 'renewal_count', width: 70 },
            { title: '退款', dataIndex: 'new_refund_count', width: 70 },
            { title: '实际收入', dataIndex: 'actual_amount', width: 110, render: v => <strong>{fmtAmount(v, { fixed: true })}</strong> },
            { title: '版本', dataIndex: 'version', width: 60 },
          ]}
         className="ui-table"/>
      </SurfaceModal>
    </div>
  );
}

export default CpsMetricsTab;
