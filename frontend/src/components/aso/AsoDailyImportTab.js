import SurfaceModal from '../ui/SurfaceModal';
import React, { useEffect, useState } from 'react';
import { Button, Card, message, Table, Tag, Space, Typography, Select, Grid } from 'antd';

import { asoApi, asoBus } from '../../services/asoService';
import { useAuth } from '../../hooks/useAuth';
import { can } from '../../permissions/ability';
import LedgerIcon from '../ui/LedgerIcon';
import { notifyFetchError } from '../../utils/constants';
import { fmtInt, num0 } from '../../utils/format';

const { Text, Paragraph } = Typography;

/** 弹窗里最多逐条列出的问题条数，超出只报总数——列一屏错误没人看得完 */
const MAX_LISTED = 8;

/**
 * ASO 日报导入
 * ------------------------------------------------------------------
 * 流程（2026-09-02 改版）：选文件 → 自动预检 → 干净就直接导入；
 * 预检发现问题才弹确认框，把服务端原文的错误摆出来让用户决定。
 *
 * 为什么不再有独立的「预检」按钮：预检从来不是用户想做的事，
 * 他想做的是导入。两段式点击只是把系统的内部步骤转嫁给了用户。
 *
 * 为什么 can_commit === false 时不给「仍然继续」：服务端一定会拒绝整批，
 * 给一个必然失败的按钮是骗人。这时唯一的出口就是回去改表格。
 */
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
  const [confirmVisible, setConfirmVisible] = useState(false);
  const [checking, setChecking] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [products, setProducts] = useState([]);
  const [selProductId, setSelProductId] = useState(null);

  useEffect(() => {
    const loadProducts = () => asoApi.getProducts().then(res => { if (res.code === 0) setProducts(res.data || []); })
      .catch((error) => notifyFetchError(error, '加载产品失败'));
    loadProducts();
    const off = asoBus.on((event) => { if (event === 'products:changed') loadProducts(); });
    return off;
  }, []);

  const ignoredRows = preview?.ignored_rows || [];
  const blockingErrors = preview?.errors || [];
  const canCommit = preview?.can_commit === true;
  const actionableRows = (preview?.create || 0) + (preview?.update || 0);

  if (!canWrite) {
    return <Text type="secondary">当前账号无写入权限，仅管理员和运营可操作导入</Text>;
  }

  const buildForm = (file) => {
    const fd = new FormData();
    fd.append('file', file);
    if (selProductId) fd.append('default_product_id', selProductId);
    return fd;
  };

  const closeConfirm = () => {
    if (committing) return;
    setConfirmVisible(false);
    setPreview(null);
    setPendingFile(null);
  };

  // 真正写库：预检干净时直接调用，有问题时由用户在确认弹窗里点「仍然继续」调用。
  const runImport = async (file) => {
    if (!file) return;
    setCommitting(true);
    try {
      const res = await asoApi.importDailyMetrics(buildForm(file));
      if (res.code !== 0) throw new Error(res.message || '导入失败');
      const result = res.data || {};
      setImportResult(result);
      setConfirmVisible(false);
      setPreview(null);
      setPendingFile(null);
      message.success(`导入完成：成功 ${fmtInt(result.success)} 条；本批次已原子提交`);
    } catch (error) {
      notifyFetchError(error, '导入提交失败');
    } finally {
      setCommitting(false);
    }
  };

  // 选择文件 → 自动预检 → 没问题直接导入，有问题才打断用户
  const pickFileAndImport = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.xlsx,.csv';
    input.onchange = async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      setChecking(true);
      try {
        const res = await asoApi.previewDailyMetricsImport(buildForm(file));
        if (res.code !== 0) { message.error(res.message || '预检失败'); return; }
        const data = res.data || {};
        const errs = data.errors || [];
        const ignored = data.ignored_rows || [];
        const clean = data.can_commit === true && errs.length === 0 && ignored.length === 0;
        if (clean) {
          setPreview(null);
          setPendingFile(null);
          await runImport(file);
          return;
        }
        setPreview(data);
        setPendingFile(file);
        setConfirmVisible(true);
      } catch (error) {
        notifyFetchError(error, '导入预检失败');
      } finally {
        setChecking(false);
      }
    };
    input.click();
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

  const confirmTitle = !canCommit
    ? '这份文件无法导入'
    : blockingErrors.length > 0
      ? `预检发现 ${blockingErrors.length} 处数据问题，是否继续导入？`
      : `预检发现 ${ignoredRows.length} 行会被忽略，是否继续导入？`;

  return (
    <div className="ui-page-asodailyimporttab">
      <Card size="small" style={{ marginBottom: 16 }} className="ui-card">
        <Paragraph type="secondary">
          <LedgerIcon name="info" style={{ marginRight: 4 }} />
          支持导入标准 ASO 日报模板。选好文件后系统会自动预检并导入；只有预检发现问题时才会停下来问你。
          系统会自动匹配产品和关键词，不存在时自动创建；同日同产品同关键词重复导入将更新数据并保留快照。
        </Paragraph>
        <Space wrap>
          <div>
            <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginBottom: 4 }}>必须先选择产品（避免导入错乱）</div>
            <Select placeholder="请选择要导入的产品" allowClear value={selProductId} onChange={setSelProductId} style={{ width: 220 }} className="ui-field">
              {products.map(p => <Select.Option key={p.id} value={p.id}>{p.name}</Select.Option>)}
            </Select>
          </div>
          <Button
            type="primary"
            icon={<LedgerIcon name="upload" />}
            loading={checking || committing}
            onClick={pickFileAndImport}
           className="ui-control">{checking ? '预检中' : committing ? '导入中' : '选择文件并导入'}</Button>
          <Button icon={<LedgerIcon name="download" />} onClick={handleDownloadTemplate} className="ui-control">下载标准模板</Button>
        </Space>
      </Card>

      <SurfaceModal
        className="aso-import-preview-modal"
        title={confirmTitle}
        open={confirmVisible}
        onCancel={closeConfirm}
        width={820}
        maskClosable={!committing}
        // 关闭即销毁：rc-dialog 在隐藏时会冻结上一次的内容，不销毁的话
        // 下次选文件的瞬间会闪出上一份文件的预检结果
        destroyOnHidden
        footer={canCommit ? [
          <Button key="cancel" onClick={closeConfirm} disabled={committing} className="ui-control">取消，我去改表格</Button>,
          <Button key="go" type="primary" loading={committing} onClick={() => runImport(pendingFile)} className="ui-control">仍然继续导入</Button>,
        ] : [
          <Button key="cancel" type="primary" onClick={closeConfirm} className="ui-control">取消，我去改表格</Button>,
        ]}
      >
        <Paragraph>
          共 {fmtInt(preview?.total)} 行：将写入 <strong>{actionableRows}</strong>（新增 <strong>{fmtInt(preview?.create)}</strong>、更新 <strong>{fmtInt(preview?.update)}</strong>）；
          忽略 <strong>{fmtInt(ignoredRows.length || num0(preview?.ignored_count))}</strong>；需修复 <strong>{blockingErrors.length}</strong>。
          {(preview?.new_products?.length || preview?.new_keywords)
            ? <> 将新建产品 {fmtInt(preview?.new_products?.length)} 个、关键词 {fmtInt(preview?.new_keywords)} 个。</>
            : null}
          <br />
          <Text type="secondary">此刻数据库仍是零变化，取消不会写入任何数据。</Text>
        </Paragraph>

        {blockingErrors.length > 0 && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 'var(--fs-5)', fontWeight: 600, color: 'var(--downSoftText)', marginBottom: 4 }}>
              预检报出的问题（服务端原文，行号对应 Excel 行）：
            </div>
            <pre role="alert" style={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflow: 'auto', background: 'var(--downWash)', padding: 8, borderRadius: 0, fontSize: 'var(--fs-5)' }}>
              {blockingErrors.slice(0, MAX_LISTED).join('\n')}
              {blockingErrors.length > MAX_LISTED ? `\n……等 ${blockingErrors.length} 条` : ''}
            </pre>
          </div>
        )}

        {ignoredRows.length > 0 && (
          <Paragraph style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>
            以下 {ignoredRows.length} 行会被安全忽略（表头、小计等结构行，不写入）：
            {ignoredRows.slice(0, MAX_LISTED).map(item => `第 ${item.row} 行（${item.reason}）`).join('、')}
            {ignoredRows.length > MAX_LISTED ? ` ……等 ${ignoredRows.length} 条` : ''}
          </Paragraph>
        )}

        {!canCommit && (
          <Paragraph role="alert" style={{ fontSize: 'var(--fs-5)', color: 'var(--downSoftText)' }}>
            {blockingErrors.length > 0
              ? '这些是阻断性错误：服务端会拒绝整批文件，所以这里不提供「仍然继续」——继续也一定失败。请按上面的行号修改表格后，重新选择文件导入。'
              : '本次预检没有可新增或更新的数据行，服务端不会接受这批文件。请检查表格内容后重新选择文件。'}
          </Paragraph>
        )}

        {canCommit && (preview?.sample || []).length > 0 && (
          <>
            <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', margin: '8px 0 4px' }}>继续导入将写入以下数据（示例）：</div>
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
              <Table dataSource={preview?.sample || []} rowKey="row" size="small" pagination={false} scroll={{ x: 'max-content', y: 300 }}
                columns={[
                  { title: 'Excel 行', dataIndex: 'row', width: 80 },
                  { title: '日期', dataIndex: 'date', width: 110 },
                  { title: '产品', dataIndex: 'product', width: 120 },
                  { title: '关键词', dataIndex: 'keyword' },
                  { title: '动作', dataIndex: 'action', width: 80, render: (value) => <Tag color={value === '新增' ? 'var(--up)' : 'var(--graphite)'}>{value}</Tag> },
                ]}  className="ui-table"/>
            )}
          </>
        )}
      </SurfaceModal>

      <Card size="small" title="导入模板说明" className="ui-card">
        <Paragraph>
          模板包含以下列（第一行为表头，系统自动扫描匹配）：<br />
          <Text code>日期, 分类, 关键词, 关键词状态, 搜索指数, 流行度, 初始排名, 昨日量级, 今日计划量级, 实际完成量级, 昨日排名, 今日排名, 波动情况, 消耗金额, 分类榜排名</Text>
        </Paragraph>
        <Paragraph type="secondary">
          <strong>必须先在上方选择产品</strong>。量级和金额为空时默认为0。排名支持"未覆盖"。系统根据提供的标准模版自动匹配相关信息。
        </Paragraph>
        <Paragraph type="secondary">
          <strong>日期列必须能被识别</strong>：表头需含「日期」。识别不出来会直接报错并列出行号，不会再默默按导入当天写入。
        </Paragraph>
      </Card>

      {importResult && (
        <SurfaceModal
          title={`导入回执 · 共 ${fmtInt(importResult.total)} 行（成功 ${fmtInt(importResult.success)} / 跳过 ${fmtInt(importResult.skip)}）`}
          open={!!importResult}
          onCancel={() => setImportResult(null)}
          footer={<Button type="primary" onClick={() => setImportResult(null)} className="ui-control">知道了</Button>}
          width={900}
        >
          {importResult.errors?.length > 0 && (
            <div style={{ marginBottom: 12, color: 'var(--up)' }}>
              失败 {importResult.errors.length} 行：
              <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 120, overflow: 'auto', background: 'var(--upWash)', padding: 8, borderRadius: 0, fontSize: 'var(--fs-5)' }}>
                {importResult.errors.join('\n')}
              </pre>
            </div>
          )}
          <Paragraph>本批次已由服务端单事务提交；若任一行失败，整批不会落库。</Paragraph>
        </SurfaceModal>
      )}
    </div>
  );
}

export default AsoDailyImportTab;
