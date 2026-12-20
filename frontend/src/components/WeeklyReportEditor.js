import React, { useState } from 'react';
import { Input, Button, Space, Collapse, Tag } from 'antd';
import PanelModal, { useGuardedClose } from './ui/PanelModal';
import { FIELD_GROUPS, countChanges, fieldValue, getAt, overridePath, writeField } from './weeklyReportDraft';

const { TextArea } = Input;

/**
 * 周报内容自定义面板
 * ------------------------------------------------------------------
 * 编辑的是「渲染结果的文案」，写入 content_json.png_overrides，由后端适配层叠加在
 * 派生数据之上。因此：改完保存 → 预览与导出 PNG 同步生效，两者永远一致。
 *
 * 只开放文案类字段。指标数值一律由 KPI 派生、不给手改 —— GMV 口径已因手改出过多次事故，
 * 数值要改请去「核心指标」页改源数据，周报会自动跟着变。
 */

// 三个保存入口共用。老接口把规范化内容平铺在 data 中，不能用提交前的下标草稿回填。
export function savedReportContent(data) {
  const { id, content_json, ...flat } = data || {};
  const content = content_json || flat;
  const revision = data?.content_rev ?? content.content_rev;
  if (revision == null) throw new Error('未收到周报版本，请刷新后核对');
  return { ...content, content_rev: revision };
}

// 每次打开时从画布取快照。取消只放弃本轮面板输入，应用后整批可在画布撤销。
function WeeklyReportEditor({ onClose, rendered, baseData, initial, saved, sections, onApply, saving, inline }) {
  const [draft, setDraft] = useState(initial);
  const changes = countChanges(initial, draft);
  const requestClose = useGuardedClose(changes > 0, onClose);

  const renderField = (basePath, [rel, label, multi]) => {
    const path = [...basePath, ...rel];
    const target = overridePath(rendered, path);
    const ov = getAt(draft, target);
    const { reset: resetting, text: value } = fieldValue(rendered, baseData, path, draft, saved);
    const C = multi ? TextArea : Input;
    const id = 'weekly-field-' + path.join('-');
    const change = (text) => setDraft(prev => writeField(prev, rendered, path, text, saved, baseData));
    return (
      <div key={id} style={{ marginBottom: 14 }}>
        <div className="weekly-field-label">
          <label htmlFor={id}>{label}</label>
          {ov != null && <Tag>已改写</Tag>}
          {resetting && <Tag>自动生成</Tag>}
          {ov != null && (
            <Button type="link" size="small" disabled={saving} onClick={() => change(undefined)} className="ui-control">
              恢复自动生成
            </Button>
          )}
          {resetting && (
            <Button type="link" size="small" disabled={saving} onClick={() => change(getAt(saved, target))} className="ui-control">
              撤销恢复
            </Button>
          )}
        </div>
        <C
          id={id}
          disabled={saving}
          value={value}
          placeholder="点击补充…"
          {...(multi ? { autoSize: { minRows: 2, maxRows: 16 } } : {})}
          onChange={e => change(e.target.value)}
        />
      </div>
    );
  };

  // 与区块开关保持同序，数值栏目只读。
  const groups = new Map(FIELD_GROUPS.map(group => [group.key, group]));
  const items = [FIELD_GROUPS[0], ...sections.map(s => ({
    ...groups.get(s.key), key: s.key, title: s.label, hidden: s.hidden,
  }))].map(g => {
    let body;
    if (g.hidden) {
      body = '此栏已隐藏，可在「区块」中恢复。';
    } else if (!g.fields) {
      body = '数值由源数据自动计算，不能在周报中改写。';
    } else if (g.repeat) {
      const list = Array.isArray(rendered?.[g.repeat]) ? rendered[g.repeat] : [];
      body = list.length
        ? list.map((item, i) => (
            <div key={item._key ?? i} style={{ padding: '12px 0', borderTop: i ? '1px solid var(--line)' : 'none' }}>
              <div className="weekly-field-label">第 {i + 1} 条　{item.kind || item.name}</div>
              {g.fields.map(f => renderField([g.repeat, i], f))}
            </div>
          ))
        : '该区块暂无可编辑条目。';
    } else {
      body = g.fields.map(f => renderField([], f));
    }
    return { key: g.key, label: g.title + (g.hidden ? ' · 已隐藏' : !g.fields ? ' · 只读' : ''), children: body };
  });

  return (
    <PanelModal
      title="批量编辑周报"
      open
      onClose={() => { if (!saving) onClose(); }}
      closable={!saving} keyboard={!saving} maskClosable={!saving}
      dirty={changes > 0}
      width={580}
      note={`本次已修改 ${changes} 处`}
      extra={
        <Space>
          <Button disabled={saving} onClick={requestClose} className="ui-control">取消</Button>
          <Button type="primary" loading={saving} disabled={!changes} onClick={() => onApply(draft)} className="ui-control">
            {inline ? '应用到画布' : '保存'}
          </Button>
        </Space>
      }
    >
      <div className="weekly-panel-note">
        {inline ? '应用后可继续在画布上修改，点工具栏「保存」后生效。' : '保存后同步更新预览、投屏和 PNG。'}
        指标数值请在源数据中修改。
      </div>
      <Collapse items={items} defaultActiveKey={['summary', 'works']} />
    </PanelModal>
  );
}

export default WeeklyReportEditor;
