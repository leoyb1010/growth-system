// 旧缓存可能没有 sectionDefs，或只有早期的八栏。优先保留服务端的顺序、标签和新增栏。
const FALLBACK = {
  headline: '顶部季度概览', summary: '本周经营摘要', primary: '核心业务指标',
  secondary: '其他业务指标', highlights: '本周业务表现', cps: 'CPS 业务速览',
  keyChanges: '本周关键变化', works: '重点工作汇报', achievementItems: '新增成果',
  attentionItems: '本周关注与风险', nextWeekItems: '下周重点工作', nextFocus: '下周汇报重点',
};

export function sectionDefinitions(defs) {
  const result = new Map();
  for (const item of Array.isArray(defs) ? defs : []) {
    if (item?.key && item.label) result.set(item.key, item.label);
  }
  for (const [key, label] of Object.entries(FALLBACK)) {
    if (!result.has(key)) result.set(key, label);
  }
  return Array.from(result, ([key, label]) => ({ key, label }));
}

// [路径, 标签, 是否多行]。路径与 reportDataAdapter 输出的数据契约一一对应。
export const FIELD_GROUPS = [
  {
    key: 'meta', title: '标题与页脚', fields: [
      [['meta', 'title'], '报告标题', false],
      [['meta', 'footnoteRight'], '页脚口径说明', true],
    ],
  },
  {
    key: 'summary', fields: [
      [['summary', 'text'], '摘要正文', true],
    ],
  },
  {
    key: 'highlights', repeat: 'highlights', fields: [
      [['title'], '标题', false],
      [['desc'], '说明', true],
      [['tag'], '角标', false],
    ],
  },
  {
    key: 'works', repeat: 'works', fields: [
      [['name'], '项目', false],
      [['stage'], '当前阶段', false],
      [['owner'], '负责人', false],
      [['now'], '本周进展', true],
      [['next'], '下周安排', true],
    ],
  },
  {
    key: 'keyChanges', repeat: 'keyChanges', fields: [
      [['text'], '内容', true],
    ],
  },
  {
    key: 'nextWeekItems', repeat: 'nextWeekItems', fields: [
      [['name'], '项目', false],
      [['owner'], '负责人', false],
      [['focus'], '下周安排', true],
    ],
  },
  {
    key: 'attentionItems', repeat: 'attentionItems', fields: [
      [['name'], '项目', false],
      [['owner'], '负责人', false],
      [['tag'], '标记', false],
      [['desc'], '说明', true],
    ],
  },
  {
    key: 'achievementItems', repeat: 'achievementItems', fields: [
      [['name'], '项目', false],
      [['owner'], '负责人', false],
      [['desc'], '成果说明', true],
    ],
  },
  {
    key: 'nextFocus', fields: [
      [['nextFocus'], '重点摘要', true],
    ],
  },
];

export function fieldLabel(path) {
  const [group, index, name] = path;
  const def = FIELD_GROUPS.find(item => item.key === group);
  const field = def?.fields.find(([keys]) => keys.at(-1) === path.at(-1));
  const label = field?.[1] || '周报文案';
  return name ? `${FALLBACK[group]}第 ${Number(index) + 1} 条，${label}` : label;
}

export function getAt(obj, path) {
  return path.reduce((value, key) => value?.[key], obj);
}

export function plainText(value) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n');
  return text.trim() === '—' ? '' : text;
}

// 路径只在模板边界拆分一次。条目键自身可能有点号，例如 risk_and_warnings.risk_projects#3。
export function overridePath(rendered, path) {
  const [group, index, field] = path;
  const key = field && rendered?.[group]?.[index]?._key;
  return key == null ? path : [group, key, field];
}

export function keyedOverrides(raw, rendered) {
  const result = { ...raw };
  for (const [group, values] of Object.entries(result)) {
    if (!Array.isArray(rendered?.[group]) || !values || typeof values !== 'object') continue;
    const keyed = { ...values };
    for (const [index, fields] of Object.entries(values)) {
      if (!/^\d+$/.test(index)) continue;
      const key = rendered[group][index]?._key;
      if (key == null) continue;
      delete keyed[index];
      if (fields) keyed[key] = { ...fields, ...keyed[key] };
    }
    result[group] = keyed;
  }
  return result;
}

function updateAt(obj, [key, ...rest], value) {
  const next = { ...obj };
  const child = rest.length ? updateAt(next[key], rest, value) : value;
  if (child === undefined || (rest.length && !Object.keys(child).length)) delete next[key];
  else next[key] = child;
  return next;
}

export function fieldValue(rendered, baseData, path, overrides, saved) {
  const target = overridePath(rendered, path);
  const current = getAt(overrides, target);
  const source = getAt(saved, target);
  const reset = source != null && current == null;
  const data = reset && baseData ? baseData : rendered;
  return { text: plainText(current ?? getAt(data, path)), changed: current !== source, reset };
}

export function writeField(overrides, rendered, path, text, saved, baseData) {
  const target = overridePath(rendered, path);
  // 改回预览原文时取消本次改动，避免把自动生成的值钉成手动文案。
  const automatic = baseData && text === plainText(getAt(baseData, path));
  const value = automatic ? undefined : text === plainText(getAt(rendered, path)) ? getAt(saved, target) : text;
  return updateAt(overrides, target, value);
}

// 只在用户明确选择合并后，把本地相对旧版修改的字段逐个套到新版。
// 整个分组被重置时也逐叶删除，不能一并删除别人刚补录的字段。
export function mergeDraft(before, local, latest) {
  let merged = latest;
  function visit(a, b, path) {
    if (a === b) return;
    if ((a && typeof a === 'object') || (b && typeof b === 'object')) {
      const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
      for (const key of keys) visit(a?.[key], b?.[key], [...path, key]);
    } else {
      merged = updateAt(merged, path, b);
    }
  }
  visit(before, local, []);
  return { overrides: {}, sections: {}, hidden: {}, ...merged };
}

export function countChanges(before, after) {
  if (before === after) return 0;
  if ((before && typeof before === 'object') || (after && typeof after === 'object')) {
    const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
    return [...keys].reduce((sum, key) => sum + countChanges(before?.[key], after?.[key]), 0);
  }
  return before == null && after == null ? 0 : 1;
}

// 可隐藏条目的来源与 reportDataAdapter.srcKey 相同。恢复已保存条目时不能依赖已过滤的预览。
const SOURCES = ['project_progress', 'key_changes', 'new_achievements', 'week_attention',
  'risk_and_warnings.risk_projects', 'risk_and_warnings.severe_warnings', 'next_week_key_work'];

export function hiddenItems(content) {
  const rows = [];
  for (const source of SOURCES) {
    const list = getAt(content, source.split('.'));
    if (!Array.isArray(list)) continue;
    list.forEach((entry, index) => {
      if (!entry?._hidden) return;
      const key = source + (entry.id == null ? '@' + index : '#' + entry.id);
      rows.push({ key, label: entry.name || entry.project_name || entry.indicator || entry.text || key });
    });
  }
  return rows;
}

export function applyDraft(content, { overrides, sections, hidden }) {
  // 不凭空新增空配置，否则服务端会把未碰过的栏目标为人工维护。
  let next = { ...content };
  if (content.png_overrides || Object.keys(overrides).length) next.png_overrides = overrides;
  if (content.png_sections || Object.keys(sections).length) next.png_sections = sections;
  for (const [key, hide] of Object.entries(hidden)) {
    const [, source, kind, ref] = key.match(/^([\w.]+)([#@])(.+)$/) || [];
    if (!SOURCES.includes(source)) throw new Error('条目来源已变化，请刷新周报');
    const path = source.split('.');
    const list = getAt(next, path);
    const index = kind === '#' ? list?.findIndex(item => String(item?.id) === ref) : Number(ref);
    if (!list?.[index]) throw new Error('条目已变化，请刷新周报');
    const copy = [...list];
    copy[index] = { ...copy[index], _hidden: hide };
    next = updateAt(next, path, copy);
  }
  return next;
}
