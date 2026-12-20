import React, { useEffect, useRef, useState } from 'react';
import { Form, InputNumber, Select, DatePicker, Button, message, Card, Space, Typography, Upload } from 'antd';

import { cpsApi } from '../../services/cpsService';
import { useAuth } from '../../hooks/useAuth';
import { fmtAmount, fmtCount, fmtInt } from '../../utils/format';
import MoneyInput from './MoneyInput';
import dayjs from 'dayjs';
import ImportReview from '../ui/ImportReview';
import LedgerIcon from '../ui/LedgerIcon';
import { notifyFetchError } from '../../utils/constants';

const { Title } = Typography;

// 成功提交后清空的「数量」字段：换到新日期再提交时，上一条的数字不会原样带进新日期
// （审计 R4 新发现 #7 / P0-3 残留）。日期、产品、单价保留，方便同产品连续录入。
const QUANTITY_FIELDS = [
  'new_sign_count', 'new_terminate_count', 'new_refund_count',
  'renewal_count', 'renewal_refund_count', 'after_sale_refund_count', 'complaint_count',
];

function duplicateSummary(existing) {
  if (!existing) return '';
  const parts = [
    ['新签', existing.new_sign_count],
    ['解约', existing.new_terminate_count],
    ['退款', existing.new_refund_count],
    ['续费', existing.renewal_count],
    ['续费退款', existing.renewal_refund_count],
    ['售后', existing.after_sale_refund_count],
    ['客诉', existing.complaint_count],
  ].filter(([, v]) => v !== undefined && v !== null)
    .map(([label, v]) => `${label} ${fmtCount(v)}`);
  return parts.join(' · ');
}

function CpsChannelEntryTab() {
  const { user } = useAuth();
  const [products, setProducts] = useState([]);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);   // 真锁：同一 tick 双击只放行一次（见 handleSubmit 注释）
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [duplicate, setDuplicate] = useState(null);   // 409：该日期已有日报，展示原记录（不覆盖）
  const [form] = Form.useForm();
  const channelId = user?.cps_channel_id;

  useEffect(() => {
    cpsApi.getProducts().then(r => { if (r.code === 0) setProducts(r.data || []); }).catch(() => {});
  }, []);

  const handleSubmit = async () => {
    // 锁必须在 await 之前置位。原来 setSaving 排在 validateFields() 之后，
    // 同一 tick 的两次点击拿到的都是 saving=false 的闭包，双双放行 → 录两条重复日报。
    // 用 ref 当真锁（state 要等下一次渲染才更新，只驱动按钮 loading），同 useSubmitGuard 的做法。
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const vals = await form.validateFields();
      if (!channelId) { message.error('未绑定渠道，请联系管理员'); return; }
      const res = await cpsApi.channelEntry({
        stat_date: vals.stat_date.format('YYYY-MM-DD'),
        channel_id: channelId,
        product_id: vals.product_id,
        // 留空就不传：后端按字典单价；传 0 会被当成「单价 0」把整行金额算成 0（2026-09-04 热修）
        unit_price: vals.unit_price || undefined,
        new_sign_count: vals.new_sign_count || 0,
        new_terminate_count: vals.new_terminate_count || 0,
        new_refund_count: vals.new_refund_count || 0,
        renewal_count: vals.renewal_count || 0,
        renewal_refund_count: vals.renewal_refund_count || 0,
        after_sale_refund_count: vals.after_sale_refund_count || 0,
        complaint_count: vals.complaint_count || 0,
        source: 'channel_entry',
        create_only: true,
      });
      if (res.code === 0) {
        message.success(`数据已提交！有效签约 ${fmtCount(res.data?.effective_count)}，有效收入 ${res.data?.effective_amount == null ? '—' : `${fmtAmount(res.data.effective_amount, { fixed: true })} 元`}`);
        setDuplicate(null);
        // 清空数量字段（保留日期/产品/单价）：避免「改个日期点提交」把上一条的数字写进新日期
        form.resetFields(QUANTITY_FIELDS);
        form.setFieldValue('stat_date', dayjs().subtract(1, 'day'));
      } else {
        message.error(res.message || '提交失败');
      }
    } catch (e) {
      if (e?.errorFields) return;
      // 409 create_only：该日期、渠道、产品已有日报。展示服务端回传的原记录，不覆盖；
      // 渠道账号没有编辑权限，需联系管理员在原数据上修改。
      if (Number(e?.code) === 409 || e?.__status === 409) {
        setDuplicate(e);
        return;
      }
      notifyFetchError(e, '提交失败');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleImport = async (file) => {
    if (!channelId) { message.error('未绑定渠道'); return false; }
    setImporting(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await cpsApi.channelImportMetrics(formData);
      if (res.code === 0) {
        const d = res.data;
        // 结果落到页面上的复核块，逐行原因可以对着 Excel 改；不再靠几秒就消失的 message
        setImportResult(d);
        if (d.created_products?.length) {
          try {
            const dictionary = await cpsApi.getProducts();
            if (dictionary.code === 0) setProducts(dictionary.data || []);
            else message.warning('导入已完成，产品选项刷新失败，请刷新页面');
          } catch { message.warning('导入已完成，产品选项刷新失败，请刷新页面'); }
        }
        if ((d.success || 0) === 0) {
          message.error('导入未写入任何数据，见下方复核', 5);
        } else {
          message.success(`导入完成：成功 ${fmtInt(d.success)} 行`);
        }
      } else {
        message.error(res.message || '导入失败');
      }
    } catch (e) {
      notifyFetchError(e, '导入请求失败');
    } finally {
      setImporting(false);
    }
    // 文件已由 channelImportMetrics 提交，禁止 Upload 再向当前页面地址默认提交一次。
    return false;
  };

  return (
    <Card style={{ maxWidth: 600 }} className="ui-card">
      <Title level={5}>渠道日报录入</Title>
      <ImportReview result={importResult} onClose={() => setImportResult(null)} />
      {duplicate && (
        <div role="alert" className="alert-strip alert-strip-warn" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
          <span className="alert-strip-txt">
            {duplicate.message || '该日期、渠道和产品已有日报，本次未覆盖原记录。'}
            {duplicate.existing ? ` 原记录${duplicate.existing.stat_date ? `（${duplicate.existing.stat_date}）` : ''}：${duplicateSummary(duplicate.existing) || '—'}` : ''}
            {' '}如需修改请联系管理员在原记录上编辑。
          </span>
        </div>
      )}
      <Form form={form} layout="vertical" initialValues={{ stat_date: dayjs().subtract(1, 'day') }} className="ui-form" onValuesChange={() => { if (duplicate) setDuplicate(null); }}>
        <Form.Item name="stat_date" label="数据日期" rules={[{ required: true }]}>
          <DatePicker style={{ width: '100%' }}  className="ui-field"/>
        </Form.Item>
        <Form.Item name="product_id" label="产品" rules={[{ required: true }]}>
          <Select placeholder="选择产品" className="ui-field">
            {products.map(p => <Select.Option key={p.id} value={p.id}>{p.name}（{fmtAmount(p.unit_price, { fixed: true })} 元）</Select.Option>)}
          </Select>
        </Form.Item>
        <Form.Item name="unit_price" label="产品金额" extra="留空按字典单价；字典单价为 0 时才用这里填的"><MoneyInput /></Form.Item>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', columnGap: 8 }}>
          <Form.Item name="new_sign_count" label="新签数"><InputNumber style={{ width: '100%' }} className="ui-field"/></Form.Item>
          <Form.Item name="new_terminate_count" label="解约数"><InputNumber style={{ width: '100%' }} className="ui-field"/></Form.Item>
          <Form.Item name="new_refund_count" label="退款数"><InputNumber style={{ width: '100%' }} className="ui-field"/></Form.Item>
          <Form.Item name="renewal_count" label="续费数"><InputNumber style={{ width: '100%' }} className="ui-field"/></Form.Item>
          <Form.Item name="renewal_refund_count" label="续费退款"><InputNumber style={{ width: '100%' }} className="ui-field"/></Form.Item>
          <Form.Item name="after_sale_refund_count" label="售后"><InputNumber style={{ width: '100%' }} className="ui-field"/></Form.Item>
        </div>
        <Form.Item name="complaint_count" label="客诉数"><InputNumber style={{ width: 120 }}  className="ui-field"/></Form.Item>
        <Space direction="vertical" style={{ width: '100%' }}>
          <Button type="primary" icon={<LedgerIcon name="save" />} onClick={handleSubmit} loading={saving} size="large" block className="ui-control">
            提交数据
          </Button>
          <Upload accept=".xlsx,.csv" showUploadList={false} beforeUpload={handleImport} disabled={importing}>
            <Button icon={<LedgerIcon name="upload" />} loading={importing} block className="ui-control">Excel 批量导入</Button>
          </Upload>
        </Space>
      </Form>
    </Card>
  );
}

export default CpsChannelEntryTab;
