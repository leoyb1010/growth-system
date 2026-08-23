/**
 * 审计变更的可读化
 * ------------------------------------------------------------------
 * 「今日变更」时间轴要显示「旧值 → 新值」。audit_logs.changed_fields 本身就是
 * {字段: {old, new}}，但里面混着 created_at/updated_at 这类噪声，
 * 长文本字段（本周进展、下一步）也塞不进一行。
 *
 * 这里做三件事：
 *  1. 白名单过滤 —— 只放业务上真正会被追问"改了什么"的字段
 *  2. 长文本只报"已更新"，不把整段正文抛到时间轴上
 *  3. 数值/枚举给出 old → new，并带上单位
 */
const FIELD_LABEL = {
  progress_pct:     { label: '进度', unit: '%' },
  status:           { label: '状态' },
  priority:         { label: '优先级' },
  due_date:         { label: '到期' },
  owner_name:       { label: '负责人' },
  actual:           { label: '实际' },
  target:           { label: '目标' },
  indicator_name:   { label: '指标' },
  decision_needed:  { label: '需决策' },
  // 长文本：只报"已更新"
  weekly_progress:  { label: '本周进展', longText: true },
  next_step:        { label: '下一步', longText: true },
  risk_desc:        { label: '风险说明', longText: true },
  goal:             { label: '目标描述', longText: true },
  actual_result:    { label: '完成情况', longText: true },
  content:          { label: '内容', longText: true },
};

const MAX_DIFFS = 3;

function short(v) {
  if (v === null || v === undefined || v === '') return '空';
  // 数字压到两位小数：录入时的浮点尾巴（568.4051、840.4548）原样进时间轴
  // 没有信息量，只让人误以为口径变了。整数与两位以内保持原样。
  const n = Number(v);
  if (Number.isFinite(n) && String(v).trim() !== '' && /^-?\d+(\.\d+)?$/.test(String(v).trim())) {
    const r = Math.round(n * 100) / 100;
    return String(r);
  }
  const s = String(v);
  return s.length > 18 ? `${s.slice(0, 18)}…` : s;
}

/** changed_fields → [{ field, label, from, to, longText }]，最多 MAX_DIFFS 条 */
function readableDiffs(changedFields) {
  if (!changedFields || typeof changedFields !== 'object') return [];
  const out = [];
  for (const [field, chg] of Object.entries(changedFields)) {
    const meta = FIELD_LABEL[field];
    if (!meta) continue;                              // 非白名单字段一律不出现
    if (!chg || typeof chg !== 'object') continue;
    const from = chg.old;
    const to = chg.new;
    if (String(from ?? '') === String(to ?? '')) continue;   // 值没变的不算变更
    if (meta.longText) {
      out.push({ field, label: meta.label, longText: true });
    } else {
      out.push({
        field,
        label: meta.label,
        from: short(from) + (meta.unit && from != null && from !== '' ? meta.unit : ''),
        to: short(to) + (meta.unit && to != null && to !== '' ? meta.unit : ''),
      });
    }
    if (out.length >= MAX_DIFFS) break;
  }
  return out;
}

module.exports = { readableDiffs, FIELD_LABEL };
