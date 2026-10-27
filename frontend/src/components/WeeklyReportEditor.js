import React, { useEffect, useState } from 'react';
import { Input, Button, Space, message, Collapse, Tag } from 'antd';
import PanelModal, { useGuardedClose } from './ui/PanelModal';
import { api } from '../hooks/useAuth';
import { notifyFetchError } from '../utils/constants';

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

// [路径, 标签, 是否多行]。路径与 reportDataAdapter 输出的数据契约一一对应。
const FIELD_GROUPS = [
  {
    key: 'meta', title: '标题与页脚', fields: [
      [['meta', 'title'], '报告标题', false],
      [['meta', 'footnoteRight'], '页脚口径说明', true],
    ],
  },
  {
    key: 'summary', title: '本周经营摘要', fields: [
      [['summary', 'text'], '摘要正文', true],
    ],
  },
  {
    key: 'highlights', title: '本周业务表现', repeat: 'highlights', fields: [
      [['title'], '标题', false],
      [['desc'], '说明', true],
      [['tag'], '角标', false],
    ],
  },
  {
    key: 'works', title: '重点工作汇报', repeat: 'works', fields: [
      [['name'], '项目', false],
      [['stage'], '当前阶段', false],
      [['owner'], '负责人', false],
      [['now'], '本周进展', true],
      [['next'], '下周安排', true],
    ],
  },
  {
    key: 'keyChanges', title: '本周关键变化', repeat: 'keyChanges', fields: [
      [['text'], '内容', true],
    ],
  },
  {
    key: 'nextWeekItems', title: '下周重点工作', repeat: 'nextWeekItems', fields: [
      [['name'], '项目', false],
      [['owner'], '负责人', false],
      [['focus'], '下周安排', true],
    ],
  },
  {
    key: 'attentionItems', title: '本周关注与风险', repeat: 'attentionItems', fields: [
      [['name'], '项目', false],
      [['tag'], '标记', false],
      [['desc'], '说明', true],
    ],
  },
  {
    key: 'achievementItems', title: '新增成果', repeat: 'achievementItems', fields: [
      [['name'], '项目', false],
      [['desc'], '成果说明', true],
    ],
  },
  {
    key: 'nextFocus', title: '下周汇报重点', fields: [
      [['nextFocus'], '一行摘要', true],
    ],
  },
];

function getAt(obj, path) {
  return path.reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
function setAt(obj, path, value) {
  const next = Array.isArray(obj) ? [...obj] : { ...(obj || {}) };
  let cur = next;
  for (let i = 0; i < path.length - 1; i++) {
    const k = path[i];
    const child = cur[k];
    cur[k] = Array.isArray(child) ? [...child] : { ...(child || {}) };
    cur = cur[k];
  }
  cur[path[path.length - 1]] = value;
  return next;
}

function WeeklyReportEditor({ open, onClose, reportId, rendered, content, onSaved }) {
  const [draft, setDraft] = useState({});
  const [saving, setSaving] = useState(false);
  // 与打开时的改写对比：有差异才算未保存（2026-09-23 v1.101.0 未保存守卫）
  const dirty = open && JSON.stringify(draft || {}) !== JSON.stringify(content?.png_overrides || {});
  const requestClose = useGuardedClose(dirty && !saving, onClose);

  useEffect(() => {
    if (open) setDraft(content?.png_overrides || {});
  }, [open, content]);

  // 列表条目的改写按稳定键存（如 works["project_progress#31"]，见后端 keyListOverrides），
  // 下标只用来取渲染值；旧数据仍是数组时沿用下标，保存时由后端换成键
  const ovPath = (path) => {
    const item = typeof path[1] === 'number' ? rendered?.[path[0]]?.[path[1]] : null;
    return item && item._key != null && !Array.isArray(draft?.[path[0]])
      ? [path[0], item._key, ...path.slice(2)] : path;
  };

  // 当前生效值：有改写取改写，否则取派生值（让用户看到的就是图上的字）
  const effective = (path) => {
    const ov = getAt(draft, ovPath(path));
    return ov !== undefined && ov !== null ? ov : (getAt(rendered, path) ?? '');
  };

  const onChange = (path, value) => setDraft(prev => setAt(prev, ovPath(path), value));

  const resetField = (rawPath) => {
    const path = ovPath(rawPath);
    setDraft(prev => {
      const next = JSON.parse(JSON.stringify(prev || {}));
      let cur = next;
      for (let i = 0; i < path.length - 1; i++) {
        if (cur == null) return prev;
        cur = cur[path[i]];
      }
      if (cur && typeof cur === 'object') delete cur[path[path.length - 1]];
      return next;
    });
  };

  const handleSave = async () => {
    if (!reportId) return;
    setSaving(true);
    try {
      const nextContent = { ...(content || {}), png_overrides: draft };
      // base_rev：并发编辑乐观锁（与 WeeklyReportPage 各保存路径同款）
      const res = await api.put(`/weekly-reports/${reportId}/content`, { content_json: nextContent, base_rev: Number(content?.content_rev) || 0 });
      if (res.code === 0) {
        nextContent.content_rev = res.data?.content_rev ?? nextContent.content_rev;
        message.success('已保存，预览与导出 PNG 同步更新');
        if (onSaved) onSaved(nextContent);
        onClose();
      } else {
        message.error(res.message || '保存失败');
      }
    } catch (e) {
      notifyFetchError(e, '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const renderField = (basePath, [rel, label, multi]) => {
    const path = [...basePath, ...rel];
    const ov = getAt(draft, ovPath(path));
    const overridden = ov !== undefined && ov !== null;
    const C = multi ? TextArea : Input;
    return (
      <div key={path.join('.')} style={{ marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 5 }}>
          <span style={{ fontSize: 'var(--fs-4)', color: 'var(--dim)' }}>
            {label}
            {overridden && <Tag style={{ marginLeft: 8, transform: 'scale(.9)' }}>已自定义</Tag>}
          </span>
          {overridden && (
            <Button type="link" size="small" onClick={() => resetField(path)} style={{ padding: 0, height: 'auto' }} className="ui-control">
              恢复自动生成
            </Button>
          )}
        </div>
        <C
          value={effective(path)}
          autoSize={multi ? { minRows: 2, maxRows: 16 } : undefined}
          onChange={e => onChange(path, e.target.value)}
        />
      </div>
    );
  };

  const items = FIELD_GROUPS.map(g => {
    let body;
    if (g.repeat) {
      const list = Array.isArray(rendered?.[g.repeat]) ? rendered[g.repeat] : [];
      body = list.length
        ? list.map((item, i) => (
            <div key={i} style={{ padding: '12px 0', borderTop: i ? '1px solid var(--line)' : 'none' }}>
              <div style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)', marginBottom: 8 }}>第 {i + 1} 条</div>
              {g.fields.map(f => renderField([g.repeat, i], f))}
            </div>
          ))
        : <div style={{ color: 'var(--faint)', fontSize: 'var(--fs-4)' }}>该区块当前无内容（可能已在「区块」中关闭）</div>;
    } else {
      body = g.fields.map(f => renderField([], f));
    }
    return { key: g.key, label: g.title, children: body };
  });

  return (
    <PanelModal
      title="自定义周报内容"
      open={open}
      onClose={onClose}
      dirty={dirty && !saving}
      width={560}
      extra={
        <Space>
          <Button onClick={requestClose} className="ui-control">取消</Button>
          <Button type="primary" loading={saving} onClick={handleSave} className="ui-control">保存</Button>
        </Space>
      }
    >
      <div style={{ fontSize: 'var(--fs-4)', color: 'var(--faint)', marginBottom: 16, lineHeight: 1.7 }}>
        这里改的是周报上的<b>文案</b>，保存后预览和导出 PNG 同步生效。
        指标数值由核心指标自动计算、不在此处修改；要改数值请到「核心指标」页改源数据。
      </div>
      <Collapse items={items} defaultActiveKey={['summary', 'works']} />
    </PanelModal>
  );
}

export default WeeklyReportEditor;
