/**
 * AI 控制器
 * 统一处理 AI 相关接口
 */

const { success, error } = require('../../utils/response');
const { clientErrorMessage } = require('../../utils/clientError');
const orchestrator = require('../services/aiOrchestrator');
const { logAudit } = require('../../services/auditLogService');
const { VALID_AI_ACTIONS } = require('../../middleware/validateAiRequest');
const { ActionItem, RiskRegister, User, Project } = require('../../models');
const { canReadProject } = require('../../controllers/projectController');
const { Op } = require('sequelize');
const { normalizeDate } = require('../utils/aiSchemas');
const { scopedWhere, requestScope } = require('../../utils/scopeWhere');

// 指派/关联校验（AI 生成行动项、风险入台账）。2026-10 M2：统一走 utils/scopeWhere；
// 缺 req.dataScope 一律拒绝（旧写法 `!scope → null` 等于放行），项目可见性与项目列表同口径。
async function validateAssignmentScope(req, payload = {}) {
  let scope;
  try { scope = requestScope(req); } catch (e) { return e.message; }
  if (scope.type === 'all') return null;

  if (scope.type === 'self') {
    if (payload.owner_id && Number(payload.owner_id) !== Number(scope.userId)) {
      return '无权指派给其他负责人';
    }
    if (payload.project_id) {
      const project = await Project.findOne({ where: { id: payload.project_id, ...scopedWhere('project', scope) } });
      if (!project) return '无权关联此项目';
    }
    return null;
  }

  if (scope.type === 'department') {
    if (payload.owner_id) {
      const user = await User.findOne({ where: { id: payload.owner_id, dept_id: scope.deptId } });
      if (!user) return '无权指派给其他部门成员';
    }
    if (payload.project_id) {
      const project = await Project.findOne({ where: { id: payload.project_id, ...scopedWhere('project', scope) } });
      if (!project) return '无权关联其他部门项目';
    }
    return null;
  }

  return '当前账号的数据范围不允许指派或关联';
}

/**
 * Best-effort extraction of source references from LLM text.
 * Matches project names and KPI indicator names from the data context.
 * @param {string} text - LLM output text
 * @param {Object} context - AI context with pageData and derivedSignals
 * @returns {Array<{type: string, id: number|null, title: string}>}
 */
function extractSources(text, context) {
  if (!text || !context) return [];
  try {
    const sources = [];
    const seen = new Set();

    // Match project names
    const projects = (context.pageData && context.pageData.projects) || [];
    for (const p of projects) {
      if (p.name && text.includes(p.name) && !seen.has('project:' + p.name)) {
        seen.add('project:' + p.name);
        sources.push({ type: 'project', id: p.id || null, title: p.name });
      }
    }

    // Match KPI indicator names
    const kpis = (context.pageData && context.pageData.kpis) || [];
    for (const k of kpis) {
      if (k.indicator_name && text.includes(k.indicator_name) && !seen.has('kpi:' + k.indicator_name)) {
        seen.add('kpi:' + k.indicator_name);
        sources.push({ type: 'kpi', id: k.id || null, title: k.indicator_name });
      }
    }

    // Match "XXX完成率" pattern for KPIs
    const completionMatch = text.match(/([\u4e00-\u9fa5A-Za-z]+)完成率/g);
    if (completionMatch) {
      for (const m of completionMatch) {
        const name = m.replace('完成率', '');
        const kpi = kpis.find(k => k.indicator_name && k.indicator_name.includes(name));
        if (kpi && !seen.has('kpi:' + kpi.indicator_name)) {
          seen.add('kpi:' + kpi.indicator_name);
          sources.push({ type: 'kpi', id: kpi.id || null, title: kpi.indicator_name });
        }
      }
    }

    return sources;
  } catch (e) {
    return [];
  }
}

/**
 * POST /api/ai/panel
 * 打开 AI 助手栏时获取结构化内容
 */
async function getPanel(req, res) {
  try {
    const { mode, currentPage, currentObject } = req.body;
    const currentUser = {
      id: req.access?.userId,
      role: req.access?.role,
      deptId: req.access?.deptId,
      dataScopeType: req.access?.dataScopeType,
      dataScopeValue: req.access?.dataScopeValue,
    };

    const result = await orchestrator.handlePanel({
      mode: mode || 'today_judgment',
      currentPage: currentPage || 'dashboard',
      currentObject: currentObject || {},
      currentUser
    });

    return success(res, result);
  } catch (err) {
    console.error('AI panel 错误:', err);
    return error(res, clientErrorMessage(err, 'AI 分析失败'), 1, 500);
  }
}

/**
 * POST /api/ai/analyze
 * 页面内快捷动作
 */
async function analyze(req, res) {
  try {
    const { actionKey, currentPage, currentObject } = req.body;
    if (!actionKey) return error(res, '缺少 actionKey 参数');

    const currentUser = {
      id: req.access?.userId,
      role: req.access?.role,
      deptId: req.access?.deptId,
      dataScopeType: req.access?.dataScopeType,
      dataScopeValue: req.access?.dataScopeValue,
    };

    const result = await orchestrator.handleAnalyze({
      actionKey,
      currentPage: currentPage || 'dashboard',
      currentObject: currentObject || {},
      currentUser
    });

    return success(res, result);
  } catch (err) {
    console.error('AI analyze 错误:', err);
    return error(res, clientErrorMessage(err, 'AI 分析失败'), 1, 500);
  }
}

/**
 * POST /api/ai/chat
 * 自由问答
 */
async function chat(req, res) {
  try {
    const { query, currentPage, currentObject } = req.body;
    if (!query || !query.trim()) return error(res, '请输入问题');

    const currentUser = {
      id: req.access?.userId,
      role: req.access?.role,
      deptId: req.access?.deptId,
      dataScopeType: req.access?.dataScopeType,
      dataScopeValue: req.access?.dataScopeValue,
    };

    const result = await orchestrator.handleChat({
      query: query.trim(),
      currentPage: currentPage || 'dashboard',
      currentObject: currentObject || {},
      currentUser
    });

    // Best-effort: extract source references from answer text using context
    try {
      const aiContextService = require('../services/aiContextService');
      const context = await aiContextService.assembleContext({
        currentPage: currentPage || 'dashboard',
        currentObject: currentObject || {},
        currentUser
      });
      const extractedSources = extractSources(result.answer || '', context);
      if (extractedSources.length > 0) {
        // Merge: keep existing structured sources, add extracted ones not already present
        const existingTitles = new Set((result.sources || []).map(s => s.title || s));
        for (const s of extractedSources) {
          if (!existingTitles.has(s.title)) {
            result.sources = result.sources || [];
            result.sources.push(s);
          }
        }
      }
    } catch (_) {
      // best-effort, don't break response
    }

    return success(res, result);
  } catch (err) {
    console.error('AI chat 错误:', err);
    return error(res, clientErrorMessage(err, 'AI 问答失败'), 1, 500);
  }
}

/**
 * POST /api/ai/briefing
 * 生成简报/周报/周会
 */
async function generateBriefing(req, res) {
  try {
    const { type, currentPage, currentObject } = req.body;

    const currentUser = {
      id: req.access?.userId,
      role: req.access?.role,
      deptId: req.access?.deptId,
      dataScopeType: req.access?.dataScopeType,
      dataScopeValue: req.access?.dataScopeValue,
    };

    const result = await orchestrator.handleBriefing({
      type: type || 'brief',
      currentPage: currentPage || 'dashboard',
      currentObject: currentObject || {},
      currentUser
    });

    return success(res, result);
  } catch (err) {
    console.error('AI briefing 错误:', err);
    return error(res, clientErrorMessage(err, 'AI 简报生成失败'), 1, 500);
  }
}

/**
 * GET /api/ai/badge-summary
 * 悬浮按钮角标数据
 */
async function getBadgeSummary(req, res) {
  try {
    const currentPage = req.query.currentPage || 'dashboard';
    const currentObject = req.query.projectId ? { projectId: req.query.projectId } : {};

    const currentUser = {
      id: req.access?.userId,
      role: req.access?.role,
      deptId: req.access?.deptId,
      dataScopeType: req.access?.dataScopeType,
      dataScopeValue: req.access?.dataScopeValue,
    };

    const result = await orchestrator.handleBadgeSummary({
      currentPage,
      currentObject,
      currentUser
    });

    return success(res, result);
  } catch (err) {
    console.error('AI badge-summary 错误:', err);
    return error(res, clientErrorMessage(err, 'AI 角标获取失败'), 1, 500);
  }
}

async function generateWeeklyOperatingBrief(req, res) {
  try {
    const { currentPage, currentObject } = req.body || {};
    const currentUser = {
      id: req.access?.userId,
      role: req.access?.role,
      deptId: req.access?.deptId,
      dataScopeType: req.access?.dataScopeType,
      dataScopeValue: req.access?.dataScopeValue,
    };

    const result = await orchestrator.handleWeeklyOperatingBrief({
      currentPage: currentPage || 'weekly_reports',
      currentObject: currentObject || {},
      currentUser,
    });
    return success(res, result);
  } catch (err) {
    console.error('AI weekly-operating-brief 错误:', err);
    return error(res, clientErrorMessage(err, 'AI 备会分析生成失败'), 1, 500);
  }
}

async function getPersonalDigest(req, res) {
  try {
    const currentUser = {
      id: req.access?.userId,
      role: req.access?.role,
      deptId: req.access?.deptId,
      dataScopeType: req.access?.dataScopeType,
      dataScopeValue: req.access?.dataScopeValue,
    };

    const result = await orchestrator.handlePersonalDigest({ currentUser });
    return success(res, result);
  } catch (err) {
    console.error('AI personal-digest 错误:', err);
    return error(res, clientErrorMessage(err, 'AI 个人提醒生成失败'), 1, 500);
  }
}

/**
 * POST /api/ai/personal-digest/items/:id/read   单条已读（仅本人条目）
 * POST /api/ai/personal-digest/read-all          本人今天的全部条目已读
 */
async function markPersonalDigestRead(req, res) {
  try {
    const svc = require('../services/aiPersonalDigestService');
    const userId = req.access?.userId || req.user?.id;
    const r = await svc.markRead(userId, req.params.id != null ? req.params.id : null);
    if (r.notFound) return error(res, '提醒不存在', 404, 404);
    return success(res, { marked: r.marked });
  } catch (err) {
    console.error('AI personal-digest 标记已读失败:', err);
    return error(res, '标记已读失败', 1, 500);
  }
}

/**
 * 流式自由问答（SSE）
 * POST /api/ai/chat-stream
 * 安全对齐：复用 orchestrator 的 promptSecurity + outputParser
 */
async function streamChat(req, res) {
  const { query, currentPage } = req.body;

  if (!query || typeof query !== 'string') {
    return error(res, '请输入问题');
  }

  // 设置 SSE 响应头
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  // 复用 promptSecurity（与 chat 端点一致）
  const { sanitizeUserInput } = require('../utils/promptSecurity');
  const { safe: safeQuery, isSuspicious } = sanitizeUserInput(query);

  if (isSuspicious) {
    res.write(`data: ${JSON.stringify({ type: 'warning', message: '检测到疑似指令注入，已自动过滤' })}\n\n`);
  }

  try {
    const llmProvider = require('../services/aiLLMProvider');
    const aiContextService = require('../services/aiContextService');
    const promptBuilder = require('../services/aiPromptBuilder');

    const currentUser = {
      id: req.access?.userId,
      role: req.access?.role,
      deptId: req.access?.deptId,
      dataScopeType: req.access?.dataScopeType,
      dataScopeValue: req.access?.dataScopeValue,
    };

    // 如果 LLM 不可用，降级为规则响应
    if (!llmProvider.isAvailable()) {
      const mockProvider = require('../services/aiMockProvider');
      const context = await aiContextService.assembleContext({
        currentPage: currentPage || 'dashboard',
        currentObject: {},
        currentUser
      });
      const answer = mockProvider.mockChatAnswer(safeQuery, context);
      const text = typeof answer === 'string' ? answer : (answer.answer || answer.content || '');
      const meta = typeof answer === 'object' ? { confidence: answer.confidence, sources: answer.sources } : {};
      res.write(`data: ${JSON.stringify({ type: 'content', text })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: 'done', isMock: true, ...meta })}\n\n`);
      res.end();
      return;
    }

    // 组装上下文和 prompt（复用 promptBuilder，与 chat 端点一致）
    const context = await aiContextService.assembleContext({
      currentPage: currentPage || 'dashboard',
      currentObject: {},
      currentUser
    });

    const dataSummary = promptBuilder.formatDataSummary(context);
    const roleMap = require('../utils/roleMapper');
    const role = roleMap(currentUser.role);

    const { systemPrompt, userPrompt } = promptBuilder.buildPrompt({
      mode: 'free_ask',
      page: currentPage || 'dashboard',
      role,
      dataSummary,
      userQuery: safeQuery
    });

    // 流式调用 LLM，累积文本用于 source 提取
    let fullText = '';
    await llmProvider.callStreamWithLog(systemPrompt, userPrompt, { taskType: 'free_ask_stream', userId: currentUser.id }, (chunk) => {
      fullText += chunk;
      res.write(`data: ${JSON.stringify({ type: 'content', text: chunk })}\n\n`);
    });

    // Best-effort: extract source references from accumulated text
    let extractedSources = [];
    try {
      extractedSources = extractSources(fullText, context);
    } catch (_) {
      // best-effort, ignore
    }

    const llmInfo = llmProvider.getStatus ? llmProvider.getStatus() : {};
    const servedModel = llmInfo.lastServedBy || llmInfo.model || null;
    const isFallback = Boolean(servedModel && llmInfo.model && servedModel !== llmInfo.model);
    res.write(`data: ${JSON.stringify({ type: 'done', isMock: false, model: servedModel, isFallback, sources: extractedSources })}\n\n`);
    res.end();
  } catch (err) {
    console.error('AI Stream Chat 错误:', err);
    try {
      const mockProvider = require('../services/aiMockProvider');
      const aiContextService = require('../services/aiContextService');
      const currentUser = {
        id: req.access?.userId,
        role: req.access?.role,
        deptId: req.access?.deptId,
        dataScopeType: req.access?.dataScopeType,
        dataScopeValue: req.access?.dataScopeValue,
      };
      const context = await aiContextService.assembleContext({
        currentPage: currentPage || 'dashboard',
        currentObject: {},
        currentUser
      });
      const answer = mockProvider.mockChatAnswer(safeQuery, context);
      const text = typeof answer === 'string' ? answer : (answer.answer || answer.content || '');
      const meta = typeof answer === 'object' ? { confidence: answer.confidence, sources: answer.sources } : {};
      res.write(`data: ${JSON.stringify({ type: 'content', text: `${text}\n\n（LLM 不可用，以上为规则分析结果）` })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: 'done', isMock: true, llmReason: err.llmReason || 'unavailable', ...meta })}\n\n`);
    } catch (fallbackErr) {
      console.error('AI Stream fallback 错误:', fallbackErr);
      res.write(`data: ${JSON.stringify({ type: 'error', message: 'AI 服务暂时不可用' })}\n\n`);
    }
    res.end();
  }
}

/**
 * AI 可操作输出
 * POST /api/ai/action
 * 白名单校验 + 二次确认 + 审计日志
 */
async function executeAction(req, res) {
  try {
    const { actionKey, params } = req.body;

    // 白名单二次校验（路由层已校验，controller 层双保险）
    if (!VALID_AI_ACTIONS.includes(actionKey)) {
      return error(res, `操作 ${actionKey} 不在白名单中，已被拒绝`, 1, 403);
    }

    const currentUser = {
      id: req.access?.userId,
      role: req.access?.role,
      deptId: req.access?.deptId,
      username: req.access?.username,
    };

    // 审计日志（operator 必须是 { id, name } 对象；传字符串会导致 operator_id/name 落空、整条审计静默丢失）
    await logAudit('ai_actions', null, 'execute', { id: currentUser.id, name: currentUser.username }, null, {
      actionKey,
      params: params || {},
      ip: req.ip,
    });

    // 执行只读/导航类 Action
    let result;
    switch (actionKey) {
      case 'view_project': {
        const { projectId } = params || {};
        if (!projectId) return error(res, '缺少 projectId');
        // 按 id 读项目必须过数据范围（2026-09-11 审计 M-1）：否则持 ai.use 的部门成员循环 id 就能枚举全公司项目
        const project = await Project.findByPk(projectId);
        if (!project || !canReadProject(project, req)) return error(res, '项目不存在或无权访问');
        result = { actionKey, type: 'navigate', path: `/projects?projectId=${projectId}`, project: { id: project.id, name: project.name, status: project.status } };
        break;
      }
      case 'navigate_to': {
        const { path } = params || {};
        if (!path || typeof path !== 'string') return error(res, '缺少 path 参数');
        // 防止路径绕过：拒绝含 // 的路径（如 /dashboard//evil.com）
        if (path.includes('//')) return error(res, '不合法的路径');
        // 路径安全：只允许白名单内部路径
        const ALLOWED_PATH_PREFIXES = ['/dashboard', '/projects', '/kpis', '/week', '/monthly-tasks', '/achievements', '/weekly-reports', '/settlement', '/today', '/departments'];
        if (!path.startsWith('/')) return error(res, '只允许内部路径');
        const isAllowed = ALLOWED_PATH_PREFIXES.some(prefix => path === prefix || path.startsWith(prefix + '/') || path.startsWith(prefix + '?'));
        if (!isAllowed) return error(res, '不允许导航到该路径');
        result = { actionKey, type: 'navigate', path };
        break;
      }
      case 'flag_risk': {
        const { projectId, reason } = params || {};
        if (!projectId) return error(res, '缺少 projectId');
        const project = await Project.findByPk(projectId);
        if (!project || !canReadProject(project, req)) return error(res, '项目不存在或无权访问');
        result = {
          actionKey,
          type: 'confirm_required',
          message: `确认将「${project.name}」标记为风险项目？`,
          confirmAction: { projectId, newStatus: '风险', reason: reason || '' },
        };
        break;
      }
      case 'create_note': {
        const { content } = params || {};
        if (!content || typeof content !== 'string') return error(res, '缺少笔记内容');
        result = { actionKey, type: 'confirm_required', message: '确认创建此笔记？', confirmAction: { content: content.substring(0, 500) } };
        break;
      }
      case 'set_reminder': {
        const { projectId, date, note } = params || {};
        if (!projectId) return error(res, '缺少 projectId');
        result = { actionKey, type: 'confirm_required', message: '确认设置提醒？', confirmAction: { projectId, date, note: (note || '').substring(0, 200) } };
        break;
      }
      case 'export_summary': {
        const { scope } = params || {};
        result = { actionKey, type: 'download', scope: scope || 'current_page' };
        break;
      }
      default:
        return error(res, `未实现的操作: ${actionKey}`, 1, 400);
    }

    return success(res, result);
  } catch (err) {
    console.error('AI Action 错误:', err);
    // 与本文件其余 8 处出口对齐（审计低危项）：固定文案会把自家 throw 的中文业务提示
    // （配额不足 / 数据范围拒绝 / 目标不存在…）一并吞掉，用户只看到「操作执行失败」无从下手。
    // clientErrorMessage 放行中文提示，英文技术串仍收敛成通用文案。
    return error(res, clientErrorMessage(err, '操作执行失败'), 1, 500);
  }
}

/**
 * 将 AI 建议的行动项一键生成待确认行动项
 * POST /api/ai/materialize-actions
 */
async function materializeActions(req, res) {
  try {
    const { actions, source_type, source_id } = req.body;
    if (!Array.isArray(actions) || actions.length === 0) {
      return error(res, '缺少行动项数据', 1, 400);
    }

    const created = [];
    for (const action of actions) {
      if (!action.title) continue;
      const scopeError = await validateAssignmentScope(req, { owner_id: action.owner_id || null });
      if (scopeError) return error(res, scopeError, 1, 403);
      const item = await ActionItem.create({
        title: String(action.title).slice(0, 200),
        description: String(action.description || action.reason || '').slice(0, 2000),
        owner_id: action.owner_id || null,
        priority: ['low', 'medium', 'high', 'urgent'].includes(action.priority) ? action.priority : 'medium',
        status: 'pending',
        // AI 给的日期不可信：只收合法 YYYY-MM-DD，其余落空（此前原样入库，非法串会让列表排序/逾期判断失真）
        due_date: normalizeDate(action.due_date),
        source_type: source_type || 'ai',
        source_id: source_id || null,
        created_by_ai: true,
        confirmed_by_user: false,
        created_by: req.user?.id,
        updated_by: req.user?.id
      });
      created.push(item);
    }

    await logAudit('action_items', created[0]?.id || 0, 'create', { id: req.user?.id, name: req.user?.name || req.user?.username });
    success(res, { count: created.length }, `已生成 ${created.length} 个待确认行动项`);
  } catch (err) {
    console.error('Materialize Actions 失败:', err);
    error(res, '生成行动项失败', 1, 500);
  }
}

/**
 * 将 AI 识别的风险一键加入风险台账
 * POST /api/ai/materialize-risks
 */
async function materializeRisks(req, res) {
  try {
    const { risks, source_type, source_id, project_id } = req.body;
    if (!Array.isArray(risks) || risks.length === 0) {
      return error(res, '缺少风险数据', 1, 400);
    }

    const created = [];
    for (const risk of risks) {
      if (!risk.title && !risk.description) continue;
      const scopeError = await validateAssignmentScope(req, {
        owner_id: risk.owner_id || null,
        project_id: risk.project_id || project_id || null
      });
      if (scopeError) return error(res, scopeError, 1, 403);
      const item = await RiskRegister.create({
        title: String(risk.title || (risk.description || '')).slice(0, 200),
        description: String(risk.description || '').slice(0, 2000),
        risk_level: ['low', 'medium', 'high', 'critical'].includes(risk.risk_level || risk.level) ? (risk.risk_level || risk.level) : 'medium',
        risk_type: risk.risk_type || risk.type || null,
        impact: String(risk.impact || '').slice(0, 2000),
        probability: ['low', 'medium', 'high'].includes(risk.probability) ? risk.probability : 'medium',
        mitigation_plan: String(risk.mitigation_plan || risk.recommendation || '').slice(0, 2000),
        owner_id: risk.owner_id || null,
        project_id: risk.project_id || project_id || null,
        status: 'open',
        detected_by: 'ai',
        source_type: source_type || 'ai',
        source_id: source_id || null,
        created_by: req.user?.id,
        updated_by: req.user?.id
      });
      created.push(item);
    }

    await logAudit('risk_register', created[0]?.id || 0, 'create', { id: req.user?.id, name: req.user?.name || req.user?.username });
    success(res, { count: created.length }, `已加入 ${created.length} 个风险到台账`);
  } catch (err) {
    console.error('Materialize Risks 失败:', err);
    error(res, '加入风险台账失败', 1, 500);
  }
}

module.exports = {
  getPanel,
  analyze,
  chat,
  generateBriefing,
  generateWeeklyOperatingBrief,
  getBadgeSummary,
  getPersonalDigest,
  markPersonalDigestRead,
  streamChat,
  executeAction,
  materializeActions,
  materializeRisks
};
