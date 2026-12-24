const { RiskRegister, Project, User, sequelize } = require('../models');
const { success, error } = require('../utils/response');
const { Op } = require('sequelize');
const { logAudit } = require('../services/auditLogService');
const { scopedWhere, requestScope } = require('../utils/scopeWhere');

function getOperator(req) {
  return { id: req.user?.id, name: req.user?.name || req.user?.username };
}

// 数据范围：统一走 utils/scopeWhere（形态 B：无 dept_id 列，部门范围 = 本部门人建/负责的 + 挂在本部门项目下的）。
// 2026-10 M2：旧写法 `!scope → {}` 在 req.dataScope 缺失时等于不过滤；现在缺失即抛 scopeError → 403（失败关闭）。
async function riskScope(req) {
  const scope = requestScope(req);
  if (scope.type === 'department') {
    const [users, projects] = await Promise.all([
      User.findAll({ where: { dept_id: scope.deptId }, attributes: ['id'], raw: true }),
      Project.findAll({ where: { dept_id: scope.deptId }, attributes: ['id'], raw: true, systemBypass: '解析部门范围：本部门项目 id 集合' }),
    ]);
    scope.deptUserIds = users.map((u) => u.id);
    scope.deptProjectIds = projects.map((p) => p.id);
  }
  return scope;
}

async function buildRiskScopeWhere(req) {
  return scopedWhere('risk_register', await riskScope(req));
}

async function canAccessRisk(req, risk) {
  const scope = await riskScope(req);
  if (scope.type === 'all') return true;
  const count = await RiskRegister.count({ where: { id: risk.id, ...scopedWhere('risk_register', scope) } });
  return count > 0;
}

/**
 * 写入时的指派/关联校验：负责人必须在范围内，关联项目必须是本人（self）/本部门（department）可见的项目。
 * 项目可见性与项目列表同一口径（buildScopeWhere('project')：本人 = 负责/创建/协作/历史 owner_name）。
 * 缺范围 → 拒绝（失败关闭）。
 */
async function validateRiskPayloadScope(req, payload) {
  let scope;
  try { scope = requestScope(req); } catch (e) { return e.message; }
  if (payload.owner_id && !await require('../utils/recipientEligibility').findAssignableOwner(payload.owner_id, 'risk_register.read')) {
    return '负责人没有风险台账查看权限';
  }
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

  // 其余范围（cps_channel 等）没有风险台账权限，到这里一律拒绝
  return '当前账号的数据范围不允许操作风险台账';
}

function scopeDenied(res, err) {
  return error(res, err.message || '数据范围配置异常，请联系管理员', 403, 403);
}

/**
 * GET /api/risk-register
 */
async function list(req, res) {
  try {
    const { status, risk_level, project_id, page = 1, pageSize = 20, aggregate } = req.query;
    const where = {};
    if (status) where.status = status;
    if (risk_level) where.risk_level = risk_level;
    if (project_id) where.project_id = parseInt(project_id);

    Object.assign(where, await buildRiskScopeWhere(req));

    // aggregate 模式：返回总量统计
    if (aggregate === 'true') {
      const rows = await RiskRegister.findAll({ where, attributes: ['status', 'risk_level'], raw: true });
      return success(res, {
        aggregate: {
          total: rows.length,
          open_count: rows.filter(r => r.status === 'open').length,
          monitoring: rows.filter(r => r.status === 'monitoring').length,
          resolved: rows.filter(r => ['mitigated', 'closed'].includes(r.status)).length,
          critical: rows.filter(r => r.risk_level === 'critical').length
        }
      });
    }

    const limit = Math.min(Math.max(parseInt(pageSize), 1), 100);
    const offset = (Math.max(parseInt(page), 1) - 1) * limit;

    const { count, rows } = await RiskRegister.findAndCountAll({
      where,
      include: [
        { model: Project, attributes: ['id', 'name'] },
        { model: User, as: 'Owner', attributes: ['id', 'name', 'username'] }
      ],
      order: [
        [sequelize.literal(`CASE risk_level WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END`)],
        ['created_at', 'DESC']
      ],
      limit,
      offset
    });

    success(res, { data: rows, pagination: { page: parseInt(page), pageSize: limit, total: count } });
  } catch (err) {
    if (err && err.scopeError) return scopeDenied(res, err);
    console.error('获取风险台账失败:', err);
    error(res, '获取风险台账失败', 1, 500);
  }
}

/**
 * POST /api/risk-register
 */
async function create(req, res) {
  try {
    const { title, description, risk_level, risk_type, impact, probability, mitigation_plan, owner_id, project_id, detected_by, source_type, source_id } = req.body;

    if (!title || String(title).trim().length < 2) {
      return error(res, '风险标题不能为空', 1, 400);
    }

    const scopeError = await validateRiskPayloadScope(req, { owner_id, project_id });
    if (scopeError) return error(res, scopeError, 1, 403);

    const operator = getOperator(req);
    const risk = await RiskRegister.create({
      title: title.trim(),
      description: description || null,
      risk_level: risk_level || 'medium',
      risk_type: risk_type || null,
      impact: impact || null,
      probability: probability || 'medium',
      mitigation_plan: mitigation_plan || null,
      owner_id: owner_id || null,
      project_id: project_id || null,
      status: 'open',
      detected_by: detected_by || 'manual',
      source_type: source_type || null,
      source_id: source_id || null,
      created_by: operator.id,
      updated_by: operator.id
    });

    await logAudit('risk_register', risk.id, 'create', operator);

    const result = await RiskRegister.findByPk(risk.id, {
      include: [
        { model: Project, attributes: ['id', 'name'] },
        { model: User, as: 'Owner', attributes: ['id', 'name', 'username'] }
      ]
    });

    success(res, result, '创建成功');
  } catch (err) {
    if (err && err.scopeError) return scopeDenied(res, err);
    console.error('创建风险失败:', err);
    error(res, '创建风险失败', 1, 500);
  }
}

/**
 * PATCH /api/risk-register/:id
 */
async function update(req, res) {
  try {
    const { id } = req.params;
    const risk = await RiskRegister.findByPk(id);
    if (!risk) return error(res, '风险不存在', 1, 404);
    if (!(await canAccessRisk(req, risk))) {
      return error(res, '无权修改此风险', 1, 403);
    }

    const operator = getOperator(req);
    const updateData = { updated_by: operator.id };
    const fields = ['title', 'description', 'risk_level', 'risk_type', 'impact', 'probability', 'mitigation_plan', 'owner_id', 'project_id', 'status'];
    for (const f of fields) {
      if (req.body[f] !== undefined) updateData[f] = req.body[f];
    }

    const scopeError = await validateRiskPayloadScope(req, updateData);
    if (scopeError) return error(res, scopeError, 1, 403);

    if (['mitigated', 'closed'].includes(req.body.status) && !['mitigated', 'closed'].includes(risk.status)) {
      updateData.resolved_at = new Date();
    }

    await risk.update(updateData);
    await logAudit('risk_register', risk.id, 'update', operator);

    const result = await RiskRegister.findByPk(risk.id, {
      include: [
        { model: Project, attributes: ['id', 'name'] },
        { model: User, as: 'Owner', attributes: ['id', 'name', 'username'] }
      ]
    });

    success(res, result, '更新成功');
  } catch (err) {
    if (err && err.scopeError) return scopeDenied(res, err);
    console.error('更新风险失败:', err);
    error(res, '更新风险失败', 1, 500);
  }
}

module.exports = { list, create, update };
