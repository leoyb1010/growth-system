const { markScoped } = require('../../utils/scopeWhere');
/**
 * AI 个人提醒（驾驶舱卡片）
 * ------------------------------------------------------------------
 * 2026-10 主动能力 P0-4 重做生成节奏：
 *  - 每人每天**一行** ai_user_digests（按 user_id + digest_date upsert），不再每次缓存未命中新增一行
 *    （此前 30 天 5 人 76 行）；条目重建时保留已读状态。
 *  - LLM 润色每人每天最多一次：09:40 日报批次里预生成（batch），或当天第一次打开时；
 *    之后规则输入变了（新风险/归属变化）只按规则重建，并沿用当天已润色过的措辞。
 *  - 缓存到当天结束（键含日期与全部规则输入，输入变即换键）。
 *  - 润色 maxTokens 2048、不开思考；摘要句不再向模型索取（此前拿到即丢弃），由规则按真实条数生成。
 *  - 条目带 id / is_read，前端点开即调 POST /ai/personal-digest/items/:id/read。
 * 规则版兜底保持不变：LLM 不可用/失败/编造来源 → 原样用规则条目。
 */
const moment = require('moment');
const { Op } = require('sequelize');
const {
  AiUserDigest,
  AiUserDigestItem,
  ActionItem,
} = require('../../models');
const aiContextService = require('./aiContextService');
const llmProvider = require('./aiLLMProvider');
const { createCacheKey, getCached, setCached } = require('../../services/aiCacheService');
const { normalizeDigestPolish } = require('../utils/aiSchemas');
const { todayString } = require('../../utils/businessDate');

function isEnabled() {
  return process.env.AI_SIDE_CAR_ENABLED !== 'false' && process.env.AI_PERSONAL_DIGEST_ENABLED !== 'false';
}

/** 距业务时区当天结束的秒数（至少 60 秒） */
function secondsUntilEndOfDay(now = new Date()) {
  const today = todayString();
  const end = Date.parse(`${today}T23:59:59+08:00`);
  return Math.max(60, Math.round((end - now.getTime()) / 1000));
}

const itemKey = (i) => `${i.source_type}:${i.source_id}:${i.type}`;

/**
 * 由用户行构造与 injectAccessContext 同口径的 currentUser（批量预生成用）。
 * 没有 ai.use 权限的账号（渠道账号等）返回 null —— 他们本就打不开这张卡。
 */
function accessContextForUser(u) {
  if (!u) return null;
  const { buildAccess } = require('../../middleware/auth');
  const a = buildAccess(u);
  if (!a.permissions.includes('ai.use')) return null;
  // 与 req.access 同口径（权限 + 范围 + CPS 专用范围）：aiContextService 按 permissions 判断能不能读
  return {
    id: u.id, role: a.role, deptId: u.dept_id, dataScopeType: a.dataScopeType, dataScopeValue: a.dataScopeValue,
    permissions: a.permissions,
    cpsDataScopeType: a.cpsDataScopeType, cpsDataScopeValue: a.cpsDataScopeValue,
    cpsProductIds: a.cpsProductIds, cpsCountOnly: a.cpsCountOnly, cpsProductScopeInvalid: a.cpsProductScopeInvalid,
  };
}

async function generateForUser(currentUser, opts = {}) {
  if (!isEnabled()) {
    return { enabled: false, summary: 'AI 个人提醒未开启', items: [] };
  }

  const today = todayString();
  const context = await aiContextService.assembleContext({
    currentPage: 'dashboard',
    currentObject: {},
    currentUser,
  });

  const ruleItems = await buildRuleItems(context, currentUser);
  // Always reauthorize/rebuild rule inputs before a cache hit: ownership may have changed
  // without changing the user's role or scope configuration.
  const cacheKey = createCacheKey('personal_digest', {
    version: 4, userId: currentUser.id, date: today, role: currentUser.role,
    deptId: currentUser.deptId, scopeType: currentUser.dataScopeType,
    scopeValue: currentUser.dataScopeValue, rules: ruleItems,
  });
  const cached = await getCached(cacheKey);
  if (cached) return attachReadState(currentUser.id, cached);

  const todayRow = await findTodayDigest(currentUser.id, today);
  // LLM 预算：每人每天最多尝试一次（当天行 status='polished' 即已尝试过，无论成败）。
  // 当天第一份若没有条目（不需要润色）不占预算，之后出现条目时仍可润色一次。
  const llmAllowed = ruleItems.length > 0 && !(todayRow && todayRow.status === 'polished');
  let items = ruleItems;
  let generatedBy = 'rule';
  let polishTried = false;
  if (llmAllowed) {
    polishTried = llmProvider.isAvailable();
    const polished = await polishItems(ruleItems, currentUser);
    const normalized = Array.isArray(polished?.items) ? normalizeItems(polished.items, ruleItems) : [];
    if (normalized.length > 0) { items = normalized; generatedBy = 'ai'; }
  } else if (todayRow && todayRow.generated_by === 'ai') {
    // 当天已润色过：同一来源的条目沿用上午的措辞，新增条目用规则原文
    const reused = await reuseTodayWording(todayRow, ruleItems);
    items = reused.items;
    if (reused.hits > 0) generatedBy = 'ai';
  }

  // Counts must describe accepted items, never an unsupported model-generated summary.
  const result = {
    enabled: true,
    digest_date: today,
    summary: buildSummary(items),
    risk_count: items.filter(i => i.type === 'project_risk').length,
    action_count: items.filter(i => i.type === 'action_item' || i.type === 'closure').length,
    kpi_count: items.filter(i => i.type === 'kpi').length,
    items,
    generated_by: generatedBy,
  };

  const persisted = await persistDigest(currentUser.id, { ...result, polish_tried: polishTried }, todayRow);
  const final = { ...result, id: persisted.id, items: persisted.items };
  await setCached(cacheKey, 'personal_digest', final, secondsUntilEndOfDay());
  return final;
}

async function findTodayDigest(userId, today) {
  if (typeof AiUserDigest.findOne !== 'function') return null;
  return AiUserDigest.findOne({ where: { user_id: userId, digest_date: today }, order: [['id', 'DESC']] });
}

/** 缓存命中时按库里的最新已读状态回填（已读不应因为缓存而「复活」） */
async function attachReadState(userId, cached) {
  if (!cached || !cached.id || typeof AiUserDigestItem.findAll !== 'function') return cached;
  try {
    const rows = await AiUserDigestItem.findAll({ where: { digest_id: cached.id, user_id: userId }, attributes: ['id', 'is_read'], raw: true });
    const read = new Map(rows.map(r => [r.id, !!r.is_read]));
    return { ...cached, items: (cached.items || []).map(i => (i.id && read.has(i.id) ? { ...i, is_read: read.get(i.id) } : i)) };
  } catch (e) {
    return cached;
  }
}

async function reuseTodayWording(todayRow, ruleItems) {
  let hits = 0;
  if (typeof AiUserDigestItem.findAll !== 'function') return { items: ruleItems, hits };
  const rows = await AiUserDigestItem.findAll({ where: { digest_id: todayRow.id }, raw: true });
  const byKey = new Map(rows.map(r => [itemKey(r), r]));
  const items = ruleItems.map(rule => {
    const prev = byKey.get(itemKey(rule));
    if (!prev || rule.management_mode === 'continuous') return rule;
    hits += 1;
    return { ...rule, title: prev.title || rule.title, description: prev.description || rule.description, suggested_action: prev.suggested_action || rule.suggested_action };
  });
  return { items, hits };
}

async function buildRuleItems(context, currentUser) {
  const items = [];
  const projectMap = new Map((context.pageData.projects || []).map(p => [p.id, p]));

  (context.derivedSignals.projectSignals || []).forEach(signal => {
    const project = projectMap.get(signal.projectId) || {};
    if (signal.riskLevel === 'high' || signal.riskLevel === 'medium') {
      items.push({
        type: 'project_risk',
        management_mode: project.management_mode,
        title: project.name || signal.name,
        description: signal.riskSources?.map(r => r.desc).join('；') || '项目存在风险信号',
        priority: signal.riskLevel === 'high' ? 'high' : 'medium',
        source_type: 'project',
        source_id: signal.projectId,
        suggested_action: project.next_action || '补充风险原因和下一步动作',
        due_date: (project.management_mode === 'continuous' ? project.action_due_date : project.due_date) || null,
      });
    }

    if (signal.staleDays >= 3) {
      items.push({
        type: 'project_progress',
        title: project.name || signal.name,
        description: `已${signal.staleDays}天未更新进展`,
        priority: signal.staleDays >= 7 ? 'high' : 'medium',
        source_type: 'project',
        source_id: signal.projectId,
        suggested_action: '更新本周进展、风险和下一步动作',
        due_date: null,
      });
    }
  });

  (context.derivedSignals.kpiSignals || []).filter(k => k.isWarning).forEach(kpi => {
    items.push({
      type: 'kpi',
      title: kpi.name,
      description: `完成率${kpi.completionRate}%，低于季度时间进度`,
      priority: kpi.completionRate < 50 ? 'high' : 'medium',
      source_type: 'kpi',
      source_id: kpi.id,
      suggested_action: '补充偏差原因和追赶动作',
      due_date: null,
    });
  });

  (context.derivedSignals.closureGaps || []).slice(0, 8).forEach(gap => {
    items.push({
      type: 'closure',
      title: gap.project,
      description: gap.gaps.map(g => g.desc).join('；'),
      priority: 'medium',
      source_type: 'project',
      source_id: gap.projectId,
      suggested_action: '补齐闭环字段或明确责任人/截止日',
      due_date: null,
    });
  });

  const dueLimit = moment().add(3, 'days').format('YYYY-MM-DD');
  // 没有 action_item.read 的账号（渠道商、ASO 专项等）不给行动项：标题里常带项目名、人名与经营数字
  const canReadActions = Array.isArray(currentUser.permissions)
    && (currentUser.permissions.includes('*') || currentUser.permissions.includes('action_item.read'));
  const actions = canReadActions ? await ActionItem.findAll({
    where: markScoped({
      owner_id: currentUser.id,
      status: { [Op.in]: ['pending', 'in_progress'] },
      due_date: { [Op.lte]: dueLimit },
    }),
    raw: true,
    limit: 10,
  }) : [];
  const external = await require('../../services/actionSourceService').externalActionSources(actions);
  actions.forEach(action => {
    items.push({
      type: 'action_item',
      // 邮件、周报和结构化润色只把内部数据当成数字证据，保留截止日与行动项链接。
      title: external(action) ? '跟进外部商机' : action.title,
      description: action.due_date ? `截止日 ${action.due_date}` : '待办未设置截止日',
      priority: action.priority || 'medium',
      source_type: 'action_item',
      source_id: action.id,
      suggested_action: '推进并更新待办状态',
      due_date: action.due_date || null,
    });
  });

  return items.slice(0, 20);
}

async function polishItems(ruleItems, currentUser) {
  if (!llmProvider.isAvailable() || ruleItems.length === 0) return null;

  try {
    return await llmProvider.chatJSON({
      systemPrompt: '持续运营项目按周期目标、检查点和运营状态评估；季度时间只参考，目标或检查点不足保持待评估，不得改写为进度落后或正常。你是增长业务个人提醒助手。只基于输入提醒做去重、排序和改写，不新增事实。',
      prompt: `请把以下提醒压缩成最多8条，输出 JSON：{"items":[{"type":"原type","title":"标题","description":"50字内描述","source_type":"原source_type","source_id":原source_id,"suggested_action":"建议动作"}]}

${JSON.stringify(ruleItems)}`,
      user: currentUser,
      taskType: 'personal_digest',
      fallback: null,
      normalize: normalizeDigestPolish,
      // 数字落地校验（§5.4 b）：改写里出现输入没有的数字 → 该句删除；整段删光的字段由 normalizeItems 回落规则原文
      groundNumbers: true,
      // 2026-10：网关模型关思考 ~11s，8 条改写 2048 足够；截断按失败处理（chatJSON 默认），回落规则版
      maxTokens: 2048,
      reasoningEffort: 'none',
      timeout: 60000,
    });
  } catch (err) {
    console.error('AI 个人提醒润色失败:', err.message);
    return null;
  }
}

function normalizeItems(aiItems, fallbackItems) {
  const fallbackBySource = new Map(fallbackItems.map(i => [itemKey(i), i]));
  const seen = new Set();
  return aiItems.filter(item => {
    if (!item || typeof item !== 'object') return false;
    const key = itemKey(item);
    if (!fallbackBySource.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 8).map(item => {
    const fallback = fallbackBySource.get(itemKey(item));
    return {
      type: fallback.type,
      title: String(item.title || fallback.title || '').slice(0, 200),
      description: String(item.description || fallback.description || '').slice(0, 1000),
      priority: fallback.priority,
      source_type: fallback.source_type,
      source_id: fallback.source_id,
      suggested_action: item.suggested_action || fallback.suggested_action || '',
      due_date: fallback.due_date || null,
    };
  }).filter(i => i.title);
}

function buildSummary(items) {
  if (items.length === 0) return '今天暂无必须处理的 AI 提醒';
  const high = items.filter(i => i.priority === 'high' || i.priority === 'urgent').length;
  return `今天有${items.length}条提醒，其中${high}条高优先级`;
}

/**
 * 每人每天一行：有当天行就原地更新并重建条目（按来源键保留已读），没有才新建。
 * @returns {{id:number|null, items:Array}}
 */
async function persistDigest(userId, digestResult, todayRow = null) {
  const fields = {
    summary: digestResult.summary,
    risk_count: digestResult.risk_count,
    action_count: digestResult.action_count,
    kpi_count: digestResult.kpi_count,
    generated_by: digestResult.generated_by,
    // status 记「当天是否已尝试过 LLM 润色」：polished = 已用掉当天预算
    status: digestResult.polish_tried || (todayRow && todayRow.status === 'polished') ? 'polished' : 'draft',
  };
  let digest = todayRow;
  let readByKey = new Map();
  if (digest) {
    if (typeof AiUserDigestItem.findAll === 'function') {
      const prev = await AiUserDigestItem.findAll({ where: { digest_id: digest.id }, attributes: ['type', 'source_type', 'source_id', 'is_read'], raw: true });
      readByKey = new Map(prev.map(r => [itemKey(r), !!r.is_read]));
      await AiUserDigestItem.destroy({ where: { digest_id: digest.id } });
    }
    await digest.update(fields);
  } else {
    digest = await AiUserDigest.create({ user_id: userId, digest_date: digestResult.digest_date, status: 'draft', ...fields });
  }

  if (digestResult.items.length > 0) {
    await AiUserDigestItem.bulkCreate(digestResult.items.map(item => ({
      digest_id: digest.id,
      user_id: userId,
      type: item.type,
      title: item.title,
      description: item.description,
      priority: item.priority,
      source_type: item.source_type,
      source_id: item.source_id,
      suggested_action: item.suggested_action,
      due_date: item.due_date,
      is_read: readByKey.get(itemKey(item)) || false,
    })));
  }
  if (typeof AiUserDigestItem.findAll !== 'function') {
    return { id: digest.id || null, items: digestResult.items };
  }
  const rows = await AiUserDigestItem.findAll({ where: { digest_id: digest.id }, order: [['id', 'ASC']], raw: true });
  const idByKey = new Map(rows.map(r => [itemKey(r), r]));
  return {
    id: digest.id,
    items: digestResult.items.map(i => {
      const row = idByKey.get(itemKey(i));
      return row ? { ...i, id: row.id, is_read: !!row.is_read } : i;
    }),
  };
}

/** 标记已读（仅本人条目）。itemId 为空 = 本人今天的全部条目 */
async function markRead(userId, itemId = null) {
  if (itemId != null) {
    const id = Number(itemId);
    if (!Number.isInteger(id) || id <= 0) return { marked: 0, notFound: true };
    const [n] = await AiUserDigestItem.update({ is_read: true }, { where: { id, user_id: userId } });
    return { marked: n, notFound: n === 0 };
  }
  const row = await findTodayDigest(userId, todayString());
  if (!row) return { marked: 0 };
  const [n] = await AiUserDigestItem.update({ is_read: true }, { where: { digest_id: row.id, user_id: userId, is_read: false } });
  return { marked: n };
}

module.exports = {
  generateForUser, isEnabled, accessContextForUser, markRead,
  _internal: { secondsUntilEndOfDay, normalizeItems, persistDigest },
};
