const { Op } = require('sequelize');
const { Project } = require('../models');
const { agentHasPermission } = require('./agentIdentityService');

// 真正的「全公司可见」角色只有系统管理员。
// 不能用 roleLevel===0 之外的任何近似：middleware/auth.js 的 authenticate 把 cps_admin 也算成
// roleLevel=1，而 cps_admin 通常没有 dept_id（它的数据范围是 CPS 资源的 all，不是项目的 all）。
const GLOBAL_PROJECT_ROLES = new Set(['admin', 'super_admin']);

// 永不匹配的 where：id 是自增主键非空，`id IS NULL` 恒假 → 空集。
// 用它表达「失败关闭」，语义比 id:-1 更明确。
const NEVER_MATCH_WHERE = Object.freeze({ id: null });

function tokens(text) {
  const s = String(text || '').toLowerCase();
  const parts = s
    .replace(/[「」“”，,。:：；;（）()\[\]【】]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const zh = s.match(/[一-龥A-Za-z0-9]{2,}/g) || [];
  return [...new Set([...parts, ...zh])].filter(t => t.length >= 2);
}

function containsAny(haystack, list) {
  const h = String(haystack || '').toLowerCase();
  return list.filter(t => h.includes(t.toLowerCase())).length;
}

function currentQuarter() {
  const m = new Date().getMonth() + 1;
  return m <= 3 ? 'Q1' : m <= 6 ? 'Q2' : m <= 9 ? 'Q3' : 'Q4';
}

/**
 * Agent 侧的项目可见范围。
 *
 * 旧实现是失败敞开的（2026-09-02 审计 M-11）：roleLevel===1 且 dept_id 为空时，
 * `if (user.dept_id)` 不成立、`if (roleLevel === 2)` 也不成立，函数直接返回 {} ——
 * 等同于「无任何过滤 = 全公司」。cps_admin 正好命中这组条件（roleLevel=1 且通常无部门），
 * 于是经 /agent/inbound 就能把全公司项目名/负责人/进度当候选列表拿走。
 *
 * 改为失败关闭：只有明确的全局角色返回空 where，其余账号没有部门就返回空集。
 */
function buildProjectWhere(user) {
  if (GLOBAL_PROJECT_ROLES.has(user?.role)) return {};
  // 非全局角色而无部门归属 → 无法表达可见范围，返回空集而不是「不过滤」
  if (!user?.dept_id) return { ...NEVER_MATCH_WHERE };

  const where = { dept_id: user.dept_id };
  if (user.roleLevel === 2) {
    const or = [{ owner_user_id: user.id }, { creator_id: user.id }, ...require('../utils/projectMembers').memberLikeClauses(user.id)];
    if (user.name) or.push({ owner_name: user.name });
    where[Op.or] = or;
  }
  return where;
}

function scoreProject(project, hint, fullText, user) {
  const hintTokens = tokens(hint);
  const allTokens = tokens(`${hint} ${fullText}`);
  const fields = [project.name, project.owner_name, project.goal, project.weekly_progress, project.next_week_focus, project.risk_desc, project.next_action].join(' ');
  let score = 0;
  const reasons = [];

  if (hint && project.name && project.name.includes(hint)) { score += 55; reasons.push('项目名包含输入关键词'); }
  if (hint && hint.includes(project.name)) { score += 55; reasons.push('输入包含完整项目名'); }

  const nameHits = containsAny(project.name, hintTokens);
  if (nameHits) { score += Math.min(35, nameHits * 12); reasons.push('项目名关键词匹配'); }

  const fieldHits = containsAny(fields, allTokens);
  if (fieldHits) { score += Math.min(25, fieldHits * 5); reasons.push('项目内容关键词匹配'); }

  if (project.owner_user_id === user.id || project.creator_id === user.id || project.owner_name === user.name) {
    score += 15; reasons.push('当前用户负责/创建');
  }
  if (project.quarter === currentQuarter()) { score += 8; reasons.push('当前季度'); }
  if (project.status !== '完成') { score += 5; reasons.push('未完成项目'); }

  const updatedAt = project.updated_at ? new Date(project.updated_at).getTime() : 0;
  const days = updatedAt ? (Date.now() - updatedAt) / 86400000 : 999;
  if (days <= 7) { score += 5; reasons.push('近期更新'); }

  const confidence = Math.max(0, Math.min(0.99, score / 100));
  return { project, score, confidence, reasons };
}

async function resolveProject({ user, targetHint, rawText }) {
  // 候选回显（名称/负责人/状态/进度）等价于一次项目读取，因此必须先过 project.read。
  // cps_* / aso_* 这类只有 agent.use 没有 project.read 的账号，不该从公开的 /agent/inbound
  // 把项目台账换出来（2026-09-02 审计 M-11 的第二半）。
  if (!agentHasPermission(user, 'project.read')) {
    return { status: 'no_match', confidence: 0, candidates: [], message: '当前账号没有项目查看权限，无法匹配项目' };
  }

  const projects = await Project.findAll({
    where: buildProjectWhere(user),
    order: [['updated_at', 'DESC']],
    limit: 100,
  });
  const scored = projects
    .map(p => scoreProject(p, targetHint, rawText, user))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  const best = scored[0];
  if (!best) {
    return { status: 'no_match', confidence: 0, candidates: [], message: '没有找到你有权限操作的项目' };
  }

  const candidates = scored.map(s => ({
    id: s.project.id,
    name: s.project.name,
    owner_name: s.project.owner_name,
    status: s.project.status,
    progress_pct: s.project.progress_pct,
    confidence: Number(s.confidence.toFixed(2)),
    reasons: s.reasons,
  }));

  if (best.confidence >= 0.85) {
    return { status: 'matched', project: best.project, confidence: best.confidence, candidates };
  }
  if (best.confidence >= 0.6) {
    return { status: 'ambiguous', confidence: best.confidence, candidates, message: '项目匹配不够确定，请选择候选项目' };
  }
  return { status: 'no_match', confidence: best.confidence, candidates, message: '没有把握判断你说的是哪个项目，请补充项目名或负责人' };
}

module.exports = { resolveProject, buildProjectWhere, scoreProject };
