/**
 * 项目体检 2.0 接口（契约见 docs / 前端 Stream C 卡片）
 *  GET  /projects/:id/health-check/latest                    最近一次体检（无则 data:null）
 *  POST /projects/:id/health-check                           立即体检（每人每日上限 429；同项目进行中 409）
 *  POST /projects/:id/health-check/:checkId/feedback         {useful:boolean} → ai_feedback
 *  POST /projects/:id/health-check/:checkId/actions          {suggestion_index:number} → 行动项（source_type=health_check）
 * 权限：路由层 auth + 权限点 + applyDataScope('project')；这里每条再按共享 projectWhere 收窄项目。
 */
const { Op } = require('sequelize');
const { Project, ProjectHealthCheck } = require('../models');
const { success, error } = require('../utils/response');
const { clientErrorMessage } = require('../utils/clientError');
const { logAudit } = require('../services/auditLogService');
const { scopeFromRequest, projectWhere } = require('../utils/projectAnalysisScope');
const { markScoped } = require('../utils/scopeWhere');
const svc = require('../services/projectHealthCheckService');

const op = (req) => ({ id: req.user?.id, name: req.user?.name || req.user?.username });

async function loadProject(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { error(res, '项目不存在或无权访问', 403, 403); return null; }
  const p = await Project.findOne({ where: markScoped({ [Op.and]: [{ id }, projectWhere(scopeFromRequest(req))] }) });
  if (!p) { error(res, '项目不存在或无权访问', 403, 403); return null; }
  return p;
}

async function loadCheck(req, res, project) {
  const id = Number(req.params.checkId);
  const row = Number.isInteger(id) && id > 0 ? await ProjectHealthCheck.findOne({ where: { id, project_id: project.id } }) : null;
  if (!row) { error(res, '体检记录不存在', 404, 404); return null; }
  // 体检推理用到的项目必须都在调用人范围内，否则按「不存在」处理（不能靠 id 读到范围外的内容）
  if (!(await svc.readable(row, scopeFromRequest(req)))) { error(res, '体检记录不存在', 404, 404); return null; }
  return row;
}

const scopeFail = (res, e) => (e && e.scopeError ? error(res, '数据范围配置异常，请联系管理员', 403, 403) : null);

async function latest(req, res) {
  try {
    const project = await loadProject(req, res); if (!project) return;
    return success(res, await svc.latestFor(project, scopeFromRequest(req)));
  } catch (e) {
    if (scopeFail(res, e)) return;
    console.error('读取项目体检失败:', e);
    return error(res, '读取体检结果失败', 1, 500);
  }
}

async function run(req, res) {
  try {
    const project = await loadProject(req, res); if (!project) return;
    const r = await svc.runForUser(project, { scope: scopeFromRequest(req), user: req.user, trigger: 'manual' });
    if (!r.ok) return error(res, r.message, r.status, r.status);
    await logAudit('project_health_checks', r.data.id, 'create', op(req), null, { project_id: project.id, confidence: r.data.confidence, generated_by: r.data.generated_by });
    return success(res, r.data);
  } catch (e) {
    if (scopeFail(res, e)) return;
    console.error('项目体检失败:', e);
    return error(res, clientErrorMessage(e, '体检失败，请稍后重试'), 1, 500);
  }
}

async function feedback(req, res) {
  try {
    const project = await loadProject(req, res); if (!project) return;
    const row = await loadCheck(req, res, project); if (!row) return;
    if (typeof req.body?.useful !== 'boolean') return error(res, 'useful 必须是 true/false', 400, 400);
    await svc.recordFeedback(row, { userId: req.user.id, useful: req.body.useful });
    return success(res, await svc.present(row, project, scopeFromRequest(req)));
  } catch (e) {
    if (scopeFail(res, e)) return;
    console.error('体检反馈失败:', e);
    return error(res, '提交反馈失败', 1, 500);
  }
}

async function adopt(req, res) {
  try {
    const project = await loadProject(req, res); if (!project) return;
    const row = await loadCheck(req, res, project); if (!row) return;
    const index = Number(req.body?.suggestion_index);
    if (!Number.isInteger(index) || index < 0) return error(res, 'suggestion_index 不合法', 400, 400);
    const r = await svc.adoptSuggestion(row, project, { index, req });
    if (!r.ok) return error(res, r.message, r.status, r.status);
    if (!r.existed) await logAudit('action_items', r.data.id, 'create', op(req), null, { title: r.data.title, source_type: 'health_check', source_id: row.id });
    return success(res, r.data, r.existed ? '该建议已转为行动项' : '已生成行动项');
  } catch (e) {
    if (scopeFail(res, e)) return;
    console.error('体检建议转行动项失败:', e);
    return error(res, clientErrorMessage(e, '生成行动项失败'), 1, 500);
  }
}

module.exports = { latest, run, feedback, adopt };
