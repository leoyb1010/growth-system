import React from 'react';

/**
 * 周报右栏（设计方案 §4.6）
 * ------------------------------------------------------------------
 * 328px：导出与分发 / 生成信息 / 历史周报。
 * 只是把已有的出口（PNG / Word / Markdown / 配图 / 区块 / 编辑）收拢到一处，
 * 全部复用页面既有的处理函数——周报的生成逻辑与输出内容一行不动。
 *
 * 生成信息只写系统真实有的字段：生成时间、结论来源（规则引擎）、区块与条目状态。
 * 设计稿里的「表达润色 = 大模型 + 置信度」本系统没有对应数据，不编。
 */
const fmtTime = (v) => {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export default function ReportSideRail({
  report, actions = {}, exporting = false, editing = false,
  hiddenCount = 0, sectionsOff = 0, history = [], onOpenHistory,
}) {
  const has = !!report?.id;
  const rows = [
    { key: 'png', label: '导出图片（PNG）', hint: '按当前编辑与区块设置渲染', fn: actions.png, need: has, busy: exporting },
    { key: 'word', label: '导出 Word', hint: '可继续在文档里改', fn: actions.word },
    { key: 'md', label: '导出 Markdown', hint: '粘进 IM / 文档工具', fn: actions.md },
    { key: 'images', label: '管理配图', hint: '为区块补充截图或图表', fn: actions.images, need: has },
    { key: 'sections', label: '选择导出区块', hint: sectionsOff ? `已隐藏 ${sectionsOff} 个区块` : '全部区块参与导出', fn: actions.sections, need: has },
    { key: 'edit', label: editing ? '正在编辑内容…' : '编辑内容', hint: '在报告上直接点文字修改', fn: actions.edit, need: has && !editing },
  ];

  return (
    <aside className="rsr">
      <div className="rsr-block">
        <div className="rsr-title">导出与分发</div>
        {rows.map((r) => (
          <button type="button" key={r.key} className="rsr-row"
            disabled={r.need === false || r.busy || !r.fn}
            onClick={() => r.fn && r.fn()}>
            <span className="rsr-row-l">{r.busy ? '导出中…' : r.label}</span>
            <span className="rsr-row-h">{r.hint}</span>
          </button>
        ))}
      </div>

      <div className="rsr-block">
        <div className="rsr-title">生成信息</div>
        <div className="rsr-kv"><span>周期</span><b>{report ? `${report.week_start} 至 ${report.week_end}` : '—'}</b></div>
        <div className="rsr-kv"><span>生成时间</span><b>{fmtTime(report?.generated_at)}</b></div>
        <div className="rsr-kv"><span>结论来源</span><b>规则引擎 · 项目 / 指标 / CPS 数据</b></div>
        <div className="rsr-kv"><span>环比来源</span><b>指标历史回放，非历史周报</b></div>
        <div className="rsr-kv">
          <span>编辑状态</span>
          <b>{hiddenCount ? `${hiddenCount} 条已隐藏` : '无手工隐藏'}{editing ? ' · 编辑中' : ''}</b>
        </div>
      </div>

      <div className="rsr-block">
        <div className="rsr-title">
          历史周报
          <em>{history.length ? `${history.length} 期` : ''}</em>
        </div>
        {history.length === 0 ? <div className="rsr-none">尚无历史周报</div>
          : history.slice(0, 8).map((h) => (
            <button type="button" key={h.id} className="rsr-hist"
              onClick={() => onOpenHistory && onOpenHistory(h)}>
              <span>{h.week_start} 至 {h.week_end}</span>
              <em>{fmtTime(h.generated_at)}</em>
            </button>
          ))}
      </div>
    </aside>
  );
}
