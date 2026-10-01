const { success, error } = require('../utils/response');
const { AgentIdentity, AgentRequest, AgentOperationDraft, AgentOperationEffect, User, Project } = require('../models');
const { Op } = require('sequelize');
const identityService = require('../services/agentIdentityService');
const { parseIntent } = require('../services/agentIntentService');
const { resolveProject, buildProjectWhere } = require('../services/agentResolverService');
const { executeDraft, assertOperationPermission, __private: executorPrivate } = require('../services/agentExecutorService');
const { revertDraft } = require('../services/agentRollbackService');

function isAgentEnabled() {
  return process.env.AGENT_FEATURE_ENABLED !== 'false';
}

// 自家 agent 服务（identity/executor/rollback）显式 throw 的业务错误全是中文用户文案
// （如「绑定码无效或已过期」「草稿已过期，请重新输入」），照常回传；
// 数据库/fs/网络等未知异常是英文技术信息（列名/约束/路径），不回传给客户端，只落日志。
function clientMessage(err, fallback) {
  const msg = err && err.message;
  return msg && /[一-龥]/.test(msg) ? msg : fallback;
}

function draftTtlMs() {
  const min = Number(process.env.AGENT_DRAFT_TTL_MINUTES) || 30;
  return min * 60 * 1000;
}

function confirmCode() {
  return String(require('crypto').randomInt(1000, 9999));
}

function isAdmin(req) {
  return req.access?.permissions?.includes('agent.admin') || req.user?.roleLevel === 0;
}

function publicDraft(draft) {
  return {
    id: draft.id,
    operation_type: draft.operation_type,
    target_type: draft.target_type,
    target_id: draft.target_id,
    payload: draft.payload,
    preview_text: draft.preview_text,
    status: draft.status,
    expires_at: draft.expires_at,
    executed_at: draft.executed_at,
    created_at: draft.created_at,
  };
}

function isSensitiveOperation(operationType, payload = {}) {
  if (operationType !== 'project.quick_update') return false;
  return payload.progress_pct !== undefined || payload.status !== undefined;
}

async function startBind(req, res) {
  try {
    if (!isAgentEnabled()) return error(res, 'Agent 输入能力未开启', 1, 404);
    const { code, expiresInMinutes } = identityService.createBindCode(req.user);
    success(res, {
      code,
      expires_in_minutes: expiresInMinutes,
      usage: `在 Agent Skill/CLI 中输入：绑定 ${code}`,
      advanced_usage: `如果 Skill 未预置系统地址，输入：绑定 ${req.protocol}://${req.get('host')} ${code}`,
    }, '绑定码已生成');
  } catch (err) {
    console.error('Agent startBind error:', err);
    error(res, '生成绑定码失败', 1, 500);
  }
}

async function completeBind(req, res) {
  try {
    if (!isAgentEnabled()) return error(res, 'Agent 输入能力未开启', 1, 404);
    const { code, provider = 'manual', external_user_id, external_username } = req.body;
    if (!code || !external_user_id) return error(res, '缺少绑定码或外部用户ID', 1, 400);
    const result = await identityService.completeBind({ code, provider, externalUserId: external_user_id, externalUsername: external_username });
    success(res, {
      provider,
      external_user_id,
      agent_token: result.agentToken,
      user: { id: result.user.id, name: result.user.name, username: result.user.username },
    }, '绑定成功，请妥善保存 agent_token');
  } catch (err) {
    console.error('Agent completeBind error:', err);
    error(res, clientMessage(err, '绑定失败'), 1, 400);
  }
}

function buildPreview(operationType, target, payload) {
  if (operationType === 'project.quick_update') {
    const lines = [`将更新项目「${target.name}」`];
    if (payload.progress_pct !== undefined) lines.push(`进度：${payload.progress_pct}%`);
    if (payload.status) lines.push(`状态：${payload.status}`);
    if (payload.weekly_progress) lines.push(`进展：${payload.weekly_progress}`);
    if (payload.risk_desc !== undefined) lines.push(`风险：${payload.risk_desc || '暂无'}`);
    if (payload.next_action) lines.push(`下一步：${payload.next_action}`);
    return lines.join('\n');
  }
  if (operationType === 'action_item.create') {
    return `将创建行动项：${payload.title}\n优先级：${payload.priority || 'medium'}${payload.due_date ? `\n截止：${payload.due_date}` : ''}`;
  }
  if (operationType === 'risk_register.create') {
    return `将记录风险：${payload.title}\n等级：${payload.risk_level || 'medium'}${target?.name ? `\n关联项目：${target.name}` : ''}`;
  }
  return '将执行 Agent 操作';
}

async function createDraft({ request, user, operationType, targetType, targetId, payload, preview }) {
  return AgentOperationDraft.create({
    request_id: request.id,
    user_id: user.id,
    operation_type: operationType,
    target_type: targetType,
    target_id: targetId,
    payload,
    preview_text: preview,
    confirm_code: confirmCode(),
    status: 'pending',
    expires_at: new Date(Date.now() + draftTtlMs()),
  });
}

async function inbound(req, res) {
  let request;
  try {
    if (!isAgentEnabled()) return error(res, 'Agent 输入能力未开启', 1, 404);
    const { provider = 'manual', external_user_id, external_username, message_id, text, agent_token, selected_project_id, execute_confirmed = false } = req.body;
    if (!external_user_id || !text) return error(res, '缺少 external_user_id 或 text', 1, 400);

    // Authenticate before both cached responses and writes. Message IDs are not credentials.
    const identity = await identityService.resolveIdentity({ provider, externalUserId: external_user_id, agentToken: agent_token });
    if (!identity || !identity.User) {
      return error(res, 'Agent 未绑定或 token 无效', 1, 401);
    }
    const userModel = identity.User;
    if (userModel.status !== 'active') {
      return error(res, '系统账号不可用', 1, 403);
    }
    // JWT 链路在 auth.js 里拦「首登必须改密」，agent_token 链路此前绕过了它（2026-09-11 审计 L-6）
    if (userModel.must_change_password) {
      return error(res, '系统账号需先登录网页修改初始密码后才能使用 Agent', 1, 403);
    }

    if (!identityService.agentHasPermission(userModel, 'agent.use')) {
      return error(res, '当前账号无 Agent 使用权限', 1, 403);
    }

    // 幂等保护：同一外部消息（provider + external_user_id + message_id）若已被处理过，
    // 直接返回上次结果，避免外部 agent 重复投递（重试/网络抖动）导致重复建草稿或重复写入。
    // 仅在 message_id 存在时启用；只对"已产生持久结果"的状态去重，rejected/failed/received 允许重试。
    if (message_id) {
      const prior = await AgentRequest.findOne({
        where: {
          provider,
          external_user_id: String(external_user_id),
          message_id: String(message_id),
          user_id: userModel.id,
          status: { [Op.in]: ['parsed', 'needs_clarification', 'ambiguous', 'pending_confirm', 'executed'] },
        },
        include: [{ model: AgentOperationDraft, as: 'Drafts' }],
        order: [['created_at', 'DESC']],
      });
      if (prior) {
        const priorDrafts = prior.Drafts || [];
        const priorDraft = priorDrafts.length ? priorDrafts[priorDrafts.length - 1] : null;
        if (priorDraft && executorPrivate.OPERATION_PERMISSION[priorDraft.operation_type]) {
          try { assertOperationPermission(priorDraft.operation_type, userModel); }
          catch (err) { return error(res, '当前账号无权查看该操作', 1, 403); }
        }
        return success(res, {
          status: prior.status,
          duplicate: true,
          draft: priorDraft ? publicDraft(priorDraft) : null,
          message: '该消息此前已处理，已幂等返回，未重复写入',
        }, '幂等命中：消息已处理');
      }
    }

    request = await AgentRequest.create({
      provider,
      external_user_id: String(external_user_id),
      external_username: external_username || null,
      message_id: message_id || null,
      raw_text: text,
      status: 'received',
      ip: req.ip,
      user_agent: req.get('user-agent') || null,
    });

    const role = userModel.role || 'dept_staff';
    const roleLevel = (role === 'admin' || role === 'super_admin') ? 0 : (role === 'dept_manager' || role === 'dept' || role === 'cps_admin') ? 1 : 2;
    const user = { id: userModel.id, name: userModel.name, username: userModel.username, role, roleLevel, dept_id: userModel.dept_id };
    await request.update({ user_id: user.id });

    const parsed = parseIntent(text);
    await request.update({ parsed_intent: parsed.intent, parsed_payload: parsed.payload, status: 'parsed' });

    if (parsed.intent === 'query') {
      await request.update({ status: 'needs_clarification', match_result: { message: '查询类输入首版先记录，不直接返回业务数据' } });
      return success(res, { status: 'needs_clarification', message: '查询类输入已记录，首版请在系统内查看对应页面' });
    }

    const operationType = parsed.intent;
    // 权限闸门前移到「建草稿 / 回显候选项目」之前：
    // agent.use 只是「能不能用 Agent 说话」，写行动项/风险/项目要各自的权限点（审计 S-1）。
    // 没权限的账号不该拿到 preview_text 与候选项目这类业务信息，更不该在库里留下待确认草稿。
    // executeDraft 里还有同一道闸门兜底，覆盖 confirmDraft 那条入口。
    if (executorPrivate.OPERATION_PERMISSION[operationType]) {
      try {
        assertOperationPermission(operationType, user);
      } catch (permErr) {
        await request.update({ status: 'rejected', error_message: permErr.message });
        return error(res, permErr.message, 1, 403);
      }
    }

    let targetProject = null;
    let matchResult = null;
    if (parsed.intent === 'project.quick_update' || parsed.intent === 'risk_register.create') {
      if (selected_project_id) {
        // 这是公开端点，选定项目必须过与 resolveProject 同款的数据范围收窄：
        // 不收窄就能拿别的部门项目 id 换回项目名（preview_text 会随响应回显），
        // 也能把风险台账挂到别人部门的项目上。
        const projectId = Number(selected_project_id);
        if (Number.isInteger(projectId) && projectId > 0) {
          const scopedWhere = buildProjectWhere(user);
          scopedWhere.id = projectId;
          targetProject = await Project.findOne({ where: scopedWhere });
        }
        matchResult = targetProject
          ? { status: 'matched', selected_project_id }
          : { status: 'no_match', selected_project_id, message: '选定的项目不存在或你无权操作' };
      } else {
        matchResult = await resolveProject({ user, targetHint: parsed.targetHint, rawText: text });
        if (matchResult.status === 'matched') targetProject = matchResult.project;
      }
      await request.update({ match_result: matchResult });
      // 显式指定了项目却没匹配上：不能静默降级成「不关联项目」继续写，必须让对方重选
      if (!targetProject && (parsed.intent === 'project.quick_update' || selected_project_id)) {
        await request.update({ status: matchResult.status === 'ambiguous' ? 'ambiguous' : 'needs_clarification' });
        return success(res, { status: request.status, message: matchResult.message, candidates: matchResult.candidates });
      }
    }

    const draft = await createDraft({
      request,
      user,
      operationType,
      targetType: targetProject ? 'project' : null,
      targetId: targetProject?.id || null,
      payload: parsed.payload,
      preview: buildPreview(operationType, targetProject, parsed.payload),
    });

    if (execute_confirmed === true && !isSensitiveOperation(operationType, parsed.payload)) {
      const result = await executeDraft(draft, user);
      await request.update({ status: 'executed' });
      return success(res, {
        status: 'executed',
        draft: publicDraft(await AgentOperationDraft.findByPk(draft.id)),
        result,
      }, '已根据对话确认直接写入');
    }

    await request.update({ status: 'pending_confirm' });
    return success(res, {
      status: 'pending_confirm',
      draft: publicDraft(draft),
      confirm_code: draft.confirm_code,
      sensitive: isSensitiveOperation(operationType, parsed.payload),
      message: isSensitiveOperation(operationType, parsed.payload)
        ? '该输入包含进度或状态修改，需要二次确认'
        : '已生成待确认操作；如果用户已在对话内确认，可在下次请求带 execute_confirmed=true 直接执行非敏感写入',
    }, '已生成待确认操作');
  } catch (err) {
    console.error('Agent inbound error:', err);
    if (request) await request.update({ status: 'failed', error_message: err.message }).catch(() => {});
    // 兜底：即使权限错误漏到这里（正常应在上面的前置闸门就拦下），也不能报 500
    return error(res, clientMessage(err, 'Agent 输入处理失败'), 1, err.permissionDenied ? 403 : 500);
  }
}

async function confirmDraft(req, res) {
  try {
    const draft = await AgentOperationDraft.findByPk(req.params.id);
    if (!draft) return error(res, '草稿不存在', 1, 404);
    if (!isAdmin(req) && draft.user_id !== req.user.id) return error(res, '无权确认此草稿', 1, 403);
    if (String(req.body.confirm_code || '') !== String(draft.confirm_code)) return error(res, '确认码错误', 1, 400);
    const user = await User.findByPk(draft.user_id);
    if (!user || user.status !== 'active') return error(res, '系统账号不可用', 1, 403);
    if (user.must_change_password) return error(res, '系统账号需先登录网页修改初始密码后才能执行', 1, 403);
    const role = user.role || 'dept_staff';
    const execUser = { id: user.id, name: user.name, username: user.username, role, roleLevel: (role === 'admin' || role === 'super_admin') ? 0 : (role === 'dept_manager' || role === 'dept' || role === 'cps_admin') ? 1 : 2, dept_id: user.dept_id };
    const result = await executeDraft(draft, execUser);
    await AgentRequest.update({ status: 'executed' }, { where: { id: draft.request_id } });
    success(res, { draft: publicDraft(await AgentOperationDraft.findByPk(draft.id)), result }, '执行成功');
  } catch (err) {
    console.error('Agent confirmDraft error:', err);
    // 权限不足是 403 而不是 400：草稿本身没问题，是这个账号不该写（审计 S-1）。
    // 回 400 会让 Skill/CLI 端把它当成输入问题反复重试。
    error(res, clientMessage(err, '确认执行失败'), 1, err.permissionDenied ? 403 : 400);
  }
}

async function listRequests(req, res) {
  try {
    const { status, provider, page = 1, pageSize = 20 } = req.query;
    const where = {};
    if (status) where.status = status;
    if (provider) where.provider = provider;
    if (!isAdmin(req)) where.user_id = req.user.id;
    const limit = Math.min(Math.max(parseInt(pageSize), 1), 100);
    const offset = (Math.max(parseInt(page), 1) - 1) * limit;
    const { count, rows } = await AgentRequest.findAndCountAll({
      where,
      include: [{ model: User, attributes: ['id', 'name', 'username'] }],
      order: [['created_at', 'DESC']],
      limit,
      offset,
    });
    success(res, { data: rows, pagination: { page: parseInt(page), pageSize: limit, total: count } });
  } catch (err) {
    error(res, '获取 Agent 请求日志失败', 1, 500);
  }
}

async function listDrafts(req, res) {
  try {
    const { status, page = 1, pageSize = 20 } = req.query;
    const where = {};
    if (status) where.status = status;
    if (!isAdmin(req)) where.user_id = req.user.id;
    const limit = Math.min(Math.max(parseInt(pageSize), 1), 100);
    const offset = (Math.max(parseInt(page), 1) - 1) * limit;
    const { count, rows } = await AgentOperationDraft.findAndCountAll({
      where,
      include: [{ model: AgentOperationEffect, as: 'Effects' }],
      order: [['created_at', 'DESC']],
      limit,
      offset,
    });
    success(res, { data: rows, pagination: { page: parseInt(page), pageSize: limit, total: count } });
  } catch (err) {
    error(res, '获取 Agent 草稿失败', 1, 500);
  }
}

async function revert(req, res) {
  try {
    const draft = await AgentOperationDraft.findByPk(req.params.id);
    if (!draft) return error(res, '草稿不存在', 1, 404);
    if (!isAdmin(req) && draft.user_id !== req.user.id) return error(res, '无权撤销此操作', 1, 403);
    const effects = await revertDraft(draft, req.user);
    success(res, { count: effects.length }, '已撤销 Agent 输入影响');
  } catch (err) {
    console.error('Agent revert error:', err);
    error(res, clientMessage(err, '撤销失败'), 1, 400);
  }
}

async function listIdentities(req, res) {
  try {
    const where = isAdmin(req) ? {} : { user_id: req.user.id };
    const rows = await AgentIdentity.findAll({ where, include: [{ model: User, attributes: ['id', 'name', 'username'] }], order: [['created_at', 'DESC']] });
    success(res, rows);
  } catch (err) {
    error(res, '获取 Agent 绑定失败', 1, 500);
  }
}

async function disableIdentity(req, res) {
  try {
    const identity = await AgentIdentity.findByPk(req.params.id);
    if (!identity) return error(res, '绑定不存在', 1, 404);
    if (!isAdmin(req) && identity.user_id !== req.user.id) return error(res, '无权禁用此绑定', 1, 403);
    await identity.update({ status: 'disabled' });
    success(res, null, '已禁用绑定');
  } catch (err) {
    error(res, '禁用绑定失败', 1, 500);
  }
}

module.exports = { startBind, completeBind, inbound, confirmDraft, listRequests, listDrafts, revert, listIdentities, disableIdentity };
