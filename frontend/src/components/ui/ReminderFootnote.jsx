import React from 'react';
import { Tooltip } from 'antd';
import { fmtPct } from '../../utils/format';

/**
 * 周报脚注 · 提醒效果（2026-10，管理员视角）
 * 后端只在公司视角的周报内容里带 reminder_effectiveness，部门视角按白名单剔除，
 * 所以这里拿得到就渲染，拿不到（部门视角 / 旧周报）就不渲染。
 * 主数字只给「已读率」，送达 / 反馈 / 采纳收进悬停（次要数字收悬停）。
 */
const pct = (v) => fmtPct(v, 1, { trim: true });

export default function ReminderFootnote({ data }) {
  const rows = data && Array.isArray(data.rows) ? data.rows : [];
  if (!rows.length) return null;
  return (
    <div className="rf-foot" role="note">
      <span className="rf-title">提醒效果</span>
      {rows.map((r) => (
        <Tooltip key={r.type} title={`送达 ${r.sent} · 已读 ${pct(r.read_rate)} · 反馈 ${pct(r.feedback_rate)} · 采纳 ${pct(r.adoption_rate)}`}>
          <span className="rf-item">{r.label} <b>{pct(r.read_rate)}</b></span>
        </Tooltip>
      ))}
      <span className="rf-note">已读率 · 以送达为分母</span>
    </div>
  );
}
