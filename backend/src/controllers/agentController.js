const { success, error } = require('../utils/response');
const { AgentIdentity, AgentRequest, AgentOperationDraft, AgentOperationEffect, User, Project } = require('../models');
const { Op } = require('sequelize');
const identityService = require('../services/agentIdentityService');
const { resolveIntent } = require('../services/agentIntentService');
const { resolveProject, buildProjectWhere } = require('../services/agentResolverService');
const { executeDraft, assertOperationPermission, __private: executorPrivate } = require('../services/agentExecutorService');
const { revertDraft } = require('../services/agentRollbackService');
const { accessFingerprint, currentFingerprint } = require('../utils/accessFingerprint');

/** 与 injectAccessContext 同口径的权限上下文：直接用 auth.js 的单一构造源（Agent 入口没有 req.access） */
function agentAccess(userModel) {
  const { buildAccess } = require('../middleware/auth');
  return buildAccess(userModel);
}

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

// ===== 只读意图（2026-10）=====
const READ_INTENTS = ['project.diagnose', 'opportunity.search', 'risk.weekly'];

function hasPerm(userModel, perm) {
  return agentAccess(userModel).permissions.includes(perm);
}

/** 与 injectAccessContext 同口径的项目范围（失败关闭：拿不到范围就当 self） */
function projectScopeOf(userModel) {
  const a = agentAccess(userModel);
  return { type: a.dataScopeType || 'self', value: a.dataScopeValue ?? null, deptId: userModel.dept_id || -1, userId: userModel.id, userName: userModel.name || null };
}

async function resolveReadTarget(parsed, { user, userModel, text, selected_project_id }) {
  const { projectWhere } = require('../utils/projectAnalysisScope');
  const scope = projectScopeOf(userModel);
  let project = null;
  let matchResult = null;
  if (selected_project_id) {
    const id = Number(selected_project_id);
    if (Number.isInteger(id) && id > 0) {
      // 范围条件与 id 取交集：不能先建范围 where 再用 where.id 覆盖掉（无部门账号的「空集」会被绕过）
      project = await Project.findOne({ where: { [Op.and]: [buildProjectWhere(user), { id }] } });
    }
    matchResult = project ? { status: 'matched', selected_project_id } : { status: 'no_match', selected_project_id, message: '选定的项目不存在或你无权操作' };
  } else {
    matchResult = await resolveProject({ user, targetHint: parsed.targetHint, rawText: text });
    if (matchResult.status === 'matched') project = matchResult.project;
  }
  // 再过一遍与网页端一致的数据范围（双闸门）
  if (project) {
    const ok = await Project.findOne({ where: { [Op.and]: [{ id: project.id }, projectWhere(scope)] }, attributes: ['id'] });
    if (!ok) { project = null; matchResult = { status: 'no_match', message: '该项目不在你的数据范围内' }; }
  }
  return { project, matchResult, scope };
}

async function answerReadIntent(parsed, { user, userModel, text, selected_project_id }) {
  if (parsed.intent === 'risk.weekly') {
    if (!hasPerm(userModel, 'project.read')) return { status: 'rejected', httpStatus: 403, message: '当前账号无项目查看权限', error: 'no project.read' };
    const moment = require('moment');
    const where = buildProjectWhere(user);
    const staleBefore = moment().subtract(7, 'days').toDate();
    const rows = await Project.findAll({
      where: { [Op.and]: [where, { status: { [Op.ne]: '完成' } }, { [Op.or]: [{ status: { [Op.in]: ['风险', '阻塞中'] } }, { updated_at: { [Op.lt]: staleBefore } }] }] },
      attributes: ['id', 'name', 'status', 'progress_pct', 'updated_at', 'block_reason', 'risk_desc'],
      order: [['updated_at', 'ASC']], limit: 10,
    });
    const items = rows.map((p) => ({
      id: p.id, name: p.name, status: p.status, progress_pct: p.progress_pct,
      reason: String(p.block_reason || p.risk_desc || '').slice(0, 60) || (moment().diff(moment(p.updated_at), 'days') >= 7 ? `${moment().diff(moment(p.updated_at), 'days')} 天未更新` : ''),
    }));
    const message = items.length
      ? `本周需要关注 ${items.length} 个项目：\n${items.map((i, n) => `${n + 1}. ${i.name}（${i.status}）${i.reason ? `：${i.reason}` : ''}`).join('\n')}`
      : '你负责的范围内本周没有风险或停滞项目';
    return { status: 'executed', message, data: { items } };
  }

  if (!hasPerm(userModel, 'ai.use')) return { status: 'rejected', httpStatus: 403, message: '当前账号无 AI 使用权限', error: 'no ai.use' };
  // 体检与搜商机都是项目分析：统一要 project.read（指定项目 ID 也要过这道门）
  if (!hasPerm(userModel, 'project.read')) return { status: 'rejected', httpStatus: 403, message: '当前账号无项目查看权限', error: 'no project.read' };
  const { project, matchResult, scope } = await resolveReadTarget(parsed, { user, userModel, text, selected_project_id });
  if (!project) {
    // 明确指定了项目 ID 却读不到：是越权，直接 403（不是「没找到，请说具体些」）
    if (selected_project_id) return { status: 'rejected', httpStatus: 403, message: matchResult?.message || '项目不存在或无权访问', error: 'project out of scope', match_result: matchResult };
    return { status: matchResult?.status === 'ambiguous' ? 'ambiguous' : 'needs_clarification', message: matchResult?.message || '没找到对应项目，请说得更具体些', candidates: matchResult?.candidates, match_result: matchResult };
  }

  if (parsed.intent === 'project.diagnose') {
    const svc = require('../services/projectHealthCheckService');
    const r = await svc.runForUser(project, { scope, user: { id: userModel.id }, trigger: 'agent' });
    if (!r.ok) return { status: 'rejected', httpStatus: r.status, message: r.message, error: r.message };
    const d = r.data;
    const lines = [
      `「${project.name}」体检（置信 ${d.confidence}）`,
      `根因：${d.root_cause}`,
      d.followthrough.last_next_action ? `上周的下一步：${d.followthrough.last_next_action}（${d.followthrough.fulfilled === true ? '已兑现' : d.followthrough.fulfilled === false ? '未兑现' : '无法判断'}）` : '',
      ...d.suggestions.map((s, i) => `建议${i + 1}：${s.title}${s.owner_name ? ` · ${s.owner_name}` : ''}${s.due_date ? ` · ${s.due_date}` : ''}`),
    ].filter(Boolean);
    return { status: 'executed', message: lines.join('\n'), data: d, match_result: { status: 'matched', project_id: project.id } };
  }

  // opportunity.search
  const opp = require('../services/opportunitySearchService');
  let r;
  try {
    // 传调用人的权限：没有 CPS 内部经营权限就不该把研究台情报搜进来
    r = await opp.searchForProject({ project, user: { id: userModel.id }, scope, access: agentAccess(userModel) });
  } catch (e) {
    // 越权 / 撞锁 / 超额都不是成功：各自按状态码如实回绝（此前一律 500）
    if (e && e.dailyLimit) return { status: 'rejected', httpStatus: 429, message: e.message, error: 'daily limit' };
    if (e && e.busy) return { status: 'rejected', httpStatus: 409, message: e.message, error: 'busy' };
    if (e && e.scopeError) return { status: 'rejected', httpStatus: 403, message: '项目不存在或无权访问', error: 'scope' };
    throw e;
  }
  const { ProjectOpportunity } = require('../models');
  const fresh = await ProjectOpportunity.findAll({ where: { project_id: project.id, run_id: r.run_id }, attributes: ['id', 'title', 'confidence', 'source_type', 'project_id', 'context_project_ids'], order: [['id', 'ASC']], raw: true });
  // 返回前按统一可见性过滤（intel 要内部经营角色；本次搜索的内部来源上下文只含其可见项目）
  const oppVis = require('../services/opportunityVisibility');
  // 可见性按完整可见项目集合判（与商机台账、日报同一口径）：内部商机会引用同范围的其他项目，
  // 只放行目标项目自身会把本来可见的商机全过滤掉
  const { projectWhere } = require('../utils/projectAnalysisScope');
  const allowedIds = new Set((await Project.findAll({ where: projectWhere(scope), attributes: ['id'], raw: true })).map((p) => Number(p.id)));
  const visible = oppVis.filterVisible(fresh, { allScope: scope.type === 'all', allowedIds, cpsInternal: oppVis.isCpsInternal(agentAccess(userModel)) }).slice(0, 5);
  const message = r.created
    ? `为「${project.name}」找到 ${r.created} 条新商机${visible.length ? `：\n${visible.map((o, i) => `${i + 1}. ${o.title}`).join('\n')}` : ''}\n请到商机台账采纳或忽略`
    : `「${project.name}」这次没有新商机${r.skipped ? `（${r.skipped} 条与已有重复）` : ''}`;
  return { status: 'executed', message, data: { created: r.created, skipped: r.skipped, items: visible }, match_result: { status: 'matched', project_id: project.id } };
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
    // 部门 / 本人范围却没有部门：与 injectAccessContext 同口径直接拒绝（Agent 链路不走那套中间件）
    const inboundAccess = agentAccess(userModel);
    if ((inboundAccess.dataScopeType === 'department' || inboundAccess.dataScopeType === 'self') && !userModel.dept_id) {
      return error(res, '账号尚未分配部门，无法确定可见的数据范围，请联系管理员分配部门后再使用', 1, 403);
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
    const fingerprint = accessFingerprint(userModel);
    if (!fingerprint) return error(res, '系统账号不可用', 1, 403);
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
        if (prior.access_fingerprint !== fingerprint) return error(res, '权限已变化，请重新输入', 1, 403);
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
      access_fingerprint: fingerprint,
      user_id: userModel.id,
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
    const user = { id: userModel.id, name: userModel.name, username: userModel.username, role, roleLevel,
      dept_id: userModel.dept_id, status: userModel.status, cps_role: userModel.cps_role, aso_role: userModel.aso_role };

    // 正则优先；兜不住时模型分类（2026-10，不开思考）
    const parsed = await resolveIntent(text, { user });
    await request.update({ parsed_intent: parsed.intent, parsed_payload: parsed.payload, status: 'parsed' });

    // 只读意图（诊断项目 / 找商机 / 本周风险）：不建草稿，直接按账号权限与数据范围作答
    if (READ_INTENTS.includes(parsed.intent)) {
      const answer = await answerReadIntent(parsed, { user, userModel, text, selected_project_id });
      await request.update({ status: answer.status, match_result: answer.match_result || null, error_message: answer.error || null });
      if (answer.httpStatus) return error(res, answer.message, 1, answer.httpStatus);
      return success(res, { status: answer.status, intent: parsed.intent, message: answer.message, data: answer.data || null, candidates: answer.candidates });
    }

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
        if (operationType === 'action_item.create' || operationType === 'risk_register.create') {
          const perm = operationType === 'action_item.create' ? 'action_item.read' : 'risk_register.read';
          if (!await require('../utils/recipientEligibility').findAssignableOwner(parsed.payload?.owner_id || user.id, perm)) {
            throw new Error('负责人没有对应业务的查看权限');
          }
        }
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
          // 范围条件与 id 取交集：不能先建范围 where 再用 where.id 覆盖掉（空集哨兵会被绕过）
          targetProject = await Project.findOne({ where: { [Op.and]: [buildProjectWhere(user), { id: projectId }] } });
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
      if (!targetProject && selected_project_id) {
        // 明确指定了项目却读不到：是越权，403（不是「请重选」）
        await request.update({ status: 'rejected', error_message: matchResult.message });
        return error(res, matchResult.message || '项目不存在或无权操作', 1, 403);
      }
      if (!targetProject && parsed.intent === 'project.quick_update') {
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
    if (!await draftInScope(draft, user.id)) return error(res, '权限已变化，请重新输入', 1, 403);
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

async function draftInScope(draft, userId) {
  const fp = await currentFingerprint(userId);
  return !!fp && !!await AgentRequest.findOne({
    where: { id: draft.request_id, user_id: userId, access_fingerprint: fp }, attributes: ['id'],
  });
}

async function listRequests(req, res) {
  try {
    const { status, provider, page = 1, pageSize = 20 } = req.query;
    const where = {};
    if (status) where.status = status;
    if (provider) where.provider = provider;
    if (!isAdmin(req)) {
      where.user_id = req.user.id;
      where.access_fingerprint = await currentFingerprint(req.user.id) || 'inactive';
    }
    const limit = Math.min(Math.max(parseInt(pageSize), 1), 100);
    const offset = (Math.max(parseInt(page), 1) - 1) * limit;
    const { count, rows } = await AgentRequest.findAndCountAll({
      where,
      attributes: { exclude: ['access_fingerprint'] },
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
    const include = [{ model: AgentOperationEffect, as: 'Effects', attributes: { exclude: ['old_values', 'new_values'] } }];
    if (!isAdmin(req)) include.push({
      model: AgentRequest, required: true, attributes: [],
      where: { user_id: req.user.id, access_fingerprint: await currentFingerprint(req.user.id) || 'inactive' },
    });
    const { count, rows } = await AgentOperationDraft.findAndCountAll({
      where,
      include, distinct: true,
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
    if (!isAdmin(req) && !await draftInScope(draft, req.user.id)) return error(res, '当前权限无法撤销此操作', 1, 403);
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
