import React, { useEffect, useState } from 'react';
import { Button, Card, message, Table, Tag, Space, Modal, Typography, Select, Grid } from 'antd';

import { asoApi, asoBus } from '../../services/asoService';
import { useAuth } from '../../hooks/useAuth';
import { can } from '../../permissions/ability';
import StatusButton from '../ui/motion/StatusButton';
import LedgerIcon from '../ui/LedgerIcon';
import { notifyFetchError } from '../../utils/constants';

const { Text, Paragraph } = Typography;

function AsoDailyImportTab() {
  const screens = Grid.useBreakpoint();
  const compactPreview = !screens.sm;
  const { user } = useAuth();
  const role = user?.role || 'dept_staff';
  const asoRole = user?.aso_role;
  const canWrite = can(role, 'aso.write', null, asoRole);

  const [importResult, setImportResult] = useState(null);
  const [preview, setPreview] = useState(null);
  const [pendingFile, setPendingFile] = useState(null);
  const [previewVisible, setPreviewVisible] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [products, setProducts] = useState([]);
  const [selProductId, setSelProductId] = useState(null);

  const ignoredRows = preview?.ignored_rows || [];
  const blockingErrors = preview?.errors || [];
  const canCommit = preview?.can_commit === true;
  const actionableRows = (preview?.create || 0) + (preview?.update || 0);
  const commitBlockReason = blockingErrors.length > 0
    ? `提交已锁定：请先修复下方 ${blockingErrors.length} 行真实数据错误，再重新预检。`
    : actionableRows <= 0
      ? '提交已锁定：本次预检没有可新增或更新的数据行。'
      : '提交已锁定：预检未返回可提交状态，请重新选择文件预检。';

  useEffect(() => {
    const loadProducts = () => asoApi.getProducts().then(res => { if (res.code === 0) setProducts(res.data || []); })
      .catch((error) => notifyFetchError(error, '加载产品失败'));
    loadProducts();
    const off = asoBus.on((event) => { if (event === 'products:changed') loadProducts(); });
    return off;
  }, []);

  if (!canWrite) {
    return <Text type="secondary">当前账号无写入权限，仅管理员和运营可操作导入</Text>;
  }

  // 选择文件只做预检，确认前数据库保持零变化。
  const handleImport = () => new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.xlsx,.csv';
    let picked = false;
    input.onchange = async (e) => {
      picked = true;
      const file = e.target.files[0];
      if (!file) { resolve(); return; }
      const fd = new FormData();
      fd.append('file', file);
      if (selProductId) fd.append('default_product_id', selProductId);
      try {
        const res = await asoApi.previewDailyMetricsImport(fd);
        if (res.code !== 0) { reject(new Error(res.message || '预检失败')); return; }
        setPendingFile(file);
        setPreview(res.data || null);
        setPreviewVisible(true);
        resolve();
      } catch (error) { notifyFetchError(error, '导入预检失败'); reject(error); }
    };
    // 用户直接关掉文件选择框时 onchange 不触发：焦点回来后若未选文件则静默 resolve
    window.addEventListener('focus', () => { setTimeout(() => { if (!picked) resolve(); }, 300); }, { once: true });
    input.click();
  });

  const commitImport = async () => {
    if (!pendingFile || !preview?.can_commit) return;
    setCommitting(true);
    try {
      const fd = new FormData();
      fd.append('file', pendingFile);
      if (selProductId) fd.append('default_product_id', selProductId);
      const res = await asoApi.importDailyMetrics(fd);
      if (res.code !== 0) throw new Error(res.message || '导入失败');
      const result = res.data || {};
      setImportResult(result);
      setPreviewVisible(false);
      setPreview(null);
      setPendingFile(null);
      message.success(`导入完成：成功 ${result.success || 0} 条；本批次已原子提交`);
    } catch (error) {
      notifyFetchError(error, '导入提交失败');
    } finally {
      setCommitting(false);
    }
  };

  const handleDownloadTemplate = async () => {
    try {
      const res = await asoApi.downloadDailyTemplate();
      const url = window.URL.createObjectURL(new Blob([res]));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'ASO日报导入模板.xlsx';
      a.click();
      window.URL.revokeObjectURL(url);
    } catch (error) { notifyFetchError(error, '模板下载失败'); }
  };

  return (
    <div>
      <Card size="small" style={{ marginBottom: 16 }}>
        <Paragraph type="secondary">
          <LedgerIcon name="info" style={{ marginRight: 4 }} />
          支持导入标准 ASO 日报模板。系统会自动匹配产品和关键词，不存在时自动创建。同日同产品同关键词重复导入将更新数据并保留快照。
        </Paragraph>
        <Space wrap>
          <div>
            <div style={{ fontSize: 13, color: 'var(--dim)', marginBottom: 4 }}>必须先选择产品（避免导入错乱）</div>
            <Select placeholder="请选择要导入的产品" allowClear value={selProductId} onChange={setSelProductId} style={{ width: 220 }}>
              {products.map(p => <Select.Option key={p.id} value={p.id}>{p.name}</Select.Option>)}
            </Select>
          </div>
          <StatusButton type="primary" icon={<LedgerIcon name="upload" />} onClick={handleImport} successText="预检完成" errorText="预检失败">选择文件并预检</StatusButton>
          <Button icon={<LedgerIcon name="download" />} onClick={handleDownloadTemplate}>下载标准模板</Button>
        </Space>
      </Card>

      <Modal
        className="aso-import-preview-modal"
        title="导入预检 · 尚未写入数据"
        open={previewVisible}
        onCancel={() => { if (!committing) { setPreviewVisible(false); setPreview(null); setPendingFile(null); } }}
        onOk={commitImport}
        okText="确认并原子提交"
        cancelText="取消，不写入"
        okButtonProps={{
          disabled: !canCommit,
          loading: committing,
          title: !canCommit ? commitBlockReason : undefined,
          'aria-describedby': 'aso-import-commit-status',
        }}
        width={820}
      >
        <Paragraph>
          共 {preview?.total || 0} 行：可提交 <strong>{actionableRows}</strong>（预计新增 <strong>{preview?.create || 0}</strong>、更新 <strong>{preview?.update || 0}</strong>）；
          安全忽略 <strong>{preview?.ignored_count || 0}</strong>；需修复 <strong>{blockingErrors.length}</strong>。<br />
          新产品 {preview?.new_products?.length || 0} 个，新关键词 {preview?.new_keywords || 0} 个。
        </Paragraph>
        <Paragraph
          id="aso-import-commit-status"
          role={canCommit ? 'status' : 'alert'}
          style={{ color: canCommit ? 'var(--dim)' : 'var(--downSoftText)' }}
        >
          {canCommit
            ? (ignoredRows.length > 0
              ? `预检通过。已识别并安全忽略 ${ignoredRows.length} 行结构行：${ignoredRows.slice(0, 8).map(item => `第 ${item.row} 行（${item.reason}）`).join('、')}${ignoredRows.length > 8 ? '……' : ''}`
              : '预检通过，可以原子提交。')
            : commitBlockReason}
        </Paragraph>
        {blockingErrors.length > 0 && (
          <pre role="alert" style={{ whiteSpace: 'pre-wrap', maxHeight: 150, overflow: 'auto', background: 'var(--downWash)', padding: 8, borderRadius: 0, fontSize: 13 }}>
            {blockingErrors.join('\n')}
          </pre>
        )}
        {compactPreview ? (
          <div className="aso-import-preview-list">
            {(preview?.sample || []).map((item) => (
              <div className="aso-import-preview-item" key={item.row}>
                <span className="aso-import-preview-main"><b>{item.keyword}</b><em>{item.product} · {item.date}</em></span>
                <Tag color={item.action === '新增' ? 'var(--up)' : 'var(--graphite)'}>{item.action}</Tag>
              </div>
            ))}
          </div>
        ) : (
          <Table dataSource={preview?.sample || []} rowKey="row" size="small" pagination={false} scroll={{ y: 360 }}
            columns={[
              { title: 'Excel 行', dataIndex: 'row', width: 80 },
              { title: '日期', dataIndex: 'date', width: 110 },
              { title: '产品', dataIndex: 'product', width: 120 },
              { title: '关键词', dataIndex: 'keyword' },
              { title: '动作', dataIndex: 'action', width: 80, render: (value) => <Tag color={value === '新增' ? 'var(--up)' : 'var(--graphite)'}>{value}</Tag> },
            ]} />
        )}
      </Modal>

      <Card size="small" title="导入模板说明">
        <Paragraph>
          模板包含以下列（第一行为表头，系统自动扫描匹配）：<br />
          <Text code>日期, 分类, 关键词, 关键词状态, 搜索指数, 流行度, 初始排名, 昨日量级, 今日计划量级, 实际完成量级, 昨日排名, 今日排名, 波动情况, 消耗金额, 分类榜排名</Text>
        </Paragraph>
        <Paragraph type="secondary">
          <strong>必须先在上方选择产品</strong>。量级和金额为空时默认为0。排名支持"未覆盖"。系统根据提供的标准模版自动匹配相关信息。
        </Paragraph>
      </Card>

      {importResult && (
        <Modal
          title={`导入回执 · 共 ${importResult.total || 0} 行（成功 ${importResult.success || 0} / 跳过 ${importResult.skip || 0}）`}
          open={!!importResult}
          onCancel={() => setImportResult(null)}
          footer={null}
          width={900}
        >
          {importResult.errors?.length > 0 && (
            <div style={{ marginBottom: 12, color: 'var(--up)' }}>
              失败 {importResult.errors.length} 行：
              <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 120, overflow: 'auto', background: 'var(--upWash)', padding: 8, borderRadius: 0, fontSize: 13 }}>
                {importResult.errors.join('\n')}
              </pre>
            </div>
          )}
          <Paragraph>本批次已由服务端单事务提交；若任一行失败，整批不会落库。</Paragraph>
        </Modal>
      )}
    </div>
  );
}

export default AsoDailyImportTab;
