import SurfaceModal from './SurfaceModal';
import React, { useState } from 'react';
import { Space, Modal, Popover } from 'antd';

import { getPageHelp } from './pageHelp';
import LedgerIcon from './LedgerIcon';

/**
 * 页头
 * ------------------------------------------------------------------
 * 统一挂载点：标题 / 口径副标 / 主操作 / 本页帮助。
 * 传 help="<pageHelp 里的 key>" 即在标题旁出现问号：
 *   · 鼠标悬停 → 直接看到本页指引（不用点，扫一眼就知道这页干什么）
 *   · 点击     → 弹层完整版（步骤 + 口径与边界，可停留细读）
 * 手机没有 hover，点击是唯一入口，所以两者都要留。
 * 帮助内容集中在 ui/pageHelp.js，与系统实际行为一一对应，不写做不到的事。
 */
const PageHeader = ({ title, subtitle, extra, help }) => {
  const [open, setOpen] = useState(false);
  const doc = help ? getPageHelp(help) : null;

  return (
    <div className="page-header-block">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 16,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>{title}</span>
            {doc && (
              <Popover
                placement="bottomLeft"
                overlayClassName="ph-help-pop"
                title={<span className="ph-help-title">{doc.title}</span>}
                content={
                  <div className="ph-help">
                    <ol>{doc.steps.slice(0, 4).map((x, i) => <li key={i}>{x}</li>)}</ol>
                    {(doc.steps.length > 4 || doc.notes?.length > 0) && (
                      <div className="ph-help-more">点问号看完整说明（含口径与边界）</div>
                    )}
                  </div>
                }
              >
                <button
                  type="button"
                  className="ph-help-btn"
                  aria-label="本页操作说明"
                  onClick={() => setOpen(true)}
                >
                  <LedgerIcon name="help" />
                </button>
              </Popover>
            )}
          </h1>
          {subtitle ? <div className="page-subtitle">{subtitle}</div> : null}
        </div>
        {extra ? <Space className="page-header-actions" wrap>{extra}</Space> : null}
      </div>

      {doc && (
        <SurfaceModal
          title={doc.title}
          open={open}
          onCancel={() => setOpen(false)}
          footer={null}
          width={560}
        >
          <ol style={{ paddingLeft: 20, margin: '4px 0 0', lineHeight: 1.9, fontSize: 'var(--fs-4)' }}>
            {doc.steps.map((s, i) => <li key={i}>{s}</li>)}
          </ol>
          {doc.notes?.length > 0 && (
            <div style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--line)' }}>
              <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginBottom: 6 }}>口径与边界</div>
              <ul style={{ paddingLeft: 20, margin: 0, lineHeight: 1.85, fontSize: 'var(--fs-4)', color: 'var(--dim)' }}>
                {doc.notes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            </div>
          )}
        </SurfaceModal>
      )}
    </div>
  );
};

export default PageHeader;
