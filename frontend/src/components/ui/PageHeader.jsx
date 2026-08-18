import React, { useState } from 'react';
import { Space, Modal, Tooltip } from 'antd';
import { QuestionCircleOutlined } from '@ant-design/icons';
import { getPageHelp } from './pageHelp';

/**
 * 页头
 * ------------------------------------------------------------------
 * 统一挂载点：标题 / 口径副标 / 主操作 / 本页帮助。
 * 传 help="<pageHelp 里的 key>" 即在标题旁出现问号，点开说明本页怎么用。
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
              <Tooltip title="本页怎么用">
                <button
                  type="button"
                  aria-label="本页操作说明"
                  onClick={() => setOpen(true)}
                  style={{
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                    width: 20, height: 20, padding: 0, cursor: 'pointer',
                    border: '1px solid var(--line)', background: 'var(--panel)',
                    color: 'var(--dim)', lineHeight: 1, fontSize: 12,
                  }}
                >
                  <QuestionCircleOutlined />
                </button>
              </Tooltip>
            )}
          </h1>
          {subtitle ? <div className="page-subtitle">{subtitle}</div> : null}
        </div>
        {extra ? <Space className="page-header-actions" wrap>{extra}</Space> : null}
      </div>

      {doc && (
        <Modal
          title={doc.title}
          open={open}
          onCancel={() => setOpen(false)}
          footer={null}
          width={560}
        >
          <ol style={{ paddingLeft: 20, margin: '4px 0 0', lineHeight: 1.9, fontSize: 14 }}>
            {doc.steps.map((s, i) => <li key={i}>{s}</li>)}
          </ol>
          {doc.notes?.length > 0 && (
            <div style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--line)' }}>
              <div style={{ fontSize: 12.5, color: 'var(--dim)', marginBottom: 6 }}>口径与边界</div>
              <ul style={{ paddingLeft: 20, margin: 0, lineHeight: 1.85, fontSize: 13.5, color: 'var(--dim)' }}>
                {doc.notes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
};

export default PageHeader;
