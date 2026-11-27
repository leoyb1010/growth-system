const { MonthlyTask, Department, Project } = require('../models');
const { success, error } = require('../utils/response');
const { markScoped } = require('../utils/scopeWhere');
const { Op } = require('sequelize');
const { logAudit } = require('../services/auditLogService');
const { checkArchived } = require('../services/archiveCheckService');
const { reportingYear } = require('../utils/reportingPeriod');

function getOperator(req) {
  return { id: req.user.id, name: req.user.name || req.user.username };
}

/**
 * 由月份（2026-04）推出所属季度（2026-10 界面改版：表单去掉「所属季度」）。
 * 只在调用方没传 quarter 时兜底 —— 旧客户端（含 iOS）照传 quarter 的行为不变。
 */
function quarterOfMonth(month) {
  const m = parseInt(String(month || '').slice(5, 7), 10);
  return m >= 1 && m <= 12 ? `Q${Math.floor((m - 1) / 3) + 1}` : undefined;
}

/**
 * 获取月度工作列表
 * GET /api/monthly-tasks?month=2026-04&quarter=Q2
 */
async function getMonthlyTasks(req, res) {
  try {
    const { month, quarter, year, dept_id, status } = req.query;
    const where = {};
    if (year !== undefined) where.year = reportingYear(year);

    if (month) where.month = month;
    if (quarter) {
      where.quarter = quarter;
      // 只按 quarter 过滤时补 year，避免 2027 起同季度跨年数据混入；month 已含年份则无需再限定。
      if (!month) where.year = reportingYear(year);
    }
    if (status) where.status = status;
    if (dept_id && req.deptFilter && parseInt(dept_id) !== req.deptFilter) {
      return error(res, '无权查看其他部门数据', 403, 403);
    }
    if (req.deptFilter) where.dept_id = req.deptFilter;
    else if (dept_id) where.dept_id = parseInt(dept_id);

    // self 范围：department_member 只能看自己负责或创建的
    if (req.dataScope && req.dataScope.type === 'self') {
      const userId = req.dataScope.userId;
      const userName = req.user?.name || req.user?.username;
      where[Op.or] = [
        { creator_id: userId },
        { owner_name: userName }
      ];
    }

    const tasks = await MonthlyTask.findAll({
      where: markScoped(where),
      // 关联项目只带 id + 名称（列表「关联项目」列与详情顶部的回跳）；required:false 不影响无关联的行
      include: [
        { model: Department, attributes: ['id', 'name'] },
        { model: Project, attributes: ['id', 'name'], required: false },
      ],
      order: [['month', 'DESC'], ['updated_at', 'DESC']]
    });

    // 自动标记：未完成且无下月跟进的事项
    const result = tasks.map(t => {
      const data = t.toJSON();
      data.needs_followup = data.status !== '完成' && (!data.next_month_plan || data.next_month_plan.trim() === '');
      return data;
    });

    success(res, result);
  } catch (err) {
    console.error('获取月度工作失败:', err);
    error(res, err.status === 400 ? err.message : '获取月度工作失败', 1, err.status || 500);
  }
}

/**
 * 创建月度工作
 * POST /api/monthly-tasks
 */
async function createMonthlyTask(req, res) {
  try {
    const data = req.body;

    if (!data.dept_id || !data.month || !data.task) {
      return error(res, '部门、月份和工作事项不能为空');
    }
    // 季度缺省时由月份推出（新表单不再让人选季度）；显式传了就照旧用调用方的值
    if (!data.quarter) {
      const derived = quarterOfMonth(data.month);
      if (!derived) return error(res, '月份格式应为 YYYY-MM');
      data.quarter = derived;
    }

    if (req.deptFilter && req.deptFilter !== parseInt(data.dept_id)) {
      return error(res, '无权为其他部门创建数据', 403, 403);
    }

    // 归档锁（2026-09-02 审计 M-8）：此前只有 update/delete 查归档，create 不查 ——
    // 封了账的季度照样能塞新条目进去，季度复盘的分母就变了。
    // 年份口径与 update 分支保持一致：从 month(2026-04) 前四位取，缺失退当前年。
    const recordYear = data.month ? parseInt(String(data.month).split('-')[0], 10) : new Date().getFullYear();
    const createBlocked = await checkArchived(
      'monthly_tasks', data.quarter, Number.isFinite(recordYear) ? recordYear : new Date().getFullYear(), error, res,
    );
    if (createBlocked) return;

    // 字段白名单
    const allowedFields = ['dept_id', 'project_id', 'month', 'owner_name', 'category', 'task', 'goal', 'actual_result', 'output', 'completion_rate', 'status', 'highlights', 'next_month_plan', 'quarter'];
    const payload = {};
    allowedFields.forEach(f => { if (data[f] !== undefined) payload[f] = data[f]; });
    payload.creator_id = req.user?.id || null;
    payload.updater_id = req.user?.id || null;

    const task = await MonthlyTask.create(payload);
    await logAudit('monthly_tasks', task.id, 'create', getOperator(req), null, task.toJSON());
    success(res, task, '月度工作创建成功');
  } catch (err) {
    console.error('创建月度工作失败:', err);
    error(res, '创建月度工作失败', 1, 500);
  }
}

/**
 * 更新月度工作
 * PUT /api/monthly-tasks/:id
 */
async function updateMonthlyTask(req, res) {
  try {
    const { id } = req.params;
    const task = await MonthlyTask.findByPk(id);

    if (!task) {
      return error(res, '月度工作不存在');
    }

    if (req.deptFilter && req.deptFilter !== task.dept_id) {
      return error(res, '无权修改其他部门数据', 403, 403);
    }

    // self 范围：只能修改自己创建的。creator_id 为空时失败关闭、仅回退 owner_name 匹配——
    // 此前 `creator_id && ...` 写法在 creator_id 为空（Excel 导入行）时整段跳过，读窄写宽（AC-N3）
    if (req.dataScope && req.dataScope.type === 'self') {
      const isMine = task.creator_id
        ? task.creator_id === req.user.id
        : (task.owner_name && task.owner_name === req.user.name);
      if (!isMine) {
        return error(res, '只能修改自己创建的月度工作', 403, 403);
      }
    }

    // 从 month 字段提取年份（格式：2026-04）
    const recordYear = task.month ? parseInt(task.month.split('-')[0]) : new Date().getFullYear();
    const isBlocked = await checkArchived('monthly_tasks', task.quarter, recordYear, error, res);
    if (isBlocked) return;

    // 字段白名单
    const allowedFields = ['dept_id', 'project_id', 'month', 'owner_name', 'category', 'task', 'goal', 'actual_result', 'output', 'completion_rate', 'status', 'highlights', 'next_month_plan', 'quarter'];
    const updateData = {};
    allowedFields.forEach(f => { if (req.body[f] !== undefined) updateData[f] = req.body[f]; });
    // 改了月份却没带季度：按新月份推出季度，避免「10 月的事挂在 Q3」
    if (updateData.month !== undefined && !updateData.quarter) {
      const derived = quarterOfMonth(updateData.month);
      if (derived) updateData.quarter = derived;
    }
    updateData.updater_id = req.user?.id || null;

    // 校验新 dept_id 是否在权限范围内（防止跨部门转移）
    if (updateData.dept_id !== undefined && req.deptFilter && parseInt(updateData.dept_id) !== req.deptFilter) {
      return error(res, '无权将数据转移到其他部门', 403, 403);
    }

    const oldValues = task.toJSON();
    // 乐观锁：口径与 kpiController 一致——前端把读到的 updated_at 原样回传，缺它拒绝，
    // 版本不匹配 409（周会前集中编辑，裸 update 会让后写方静默覆盖先写方）
    const providedUpdatedAt = req.body.updated_at;
    if (!providedUpdatedAt) {
      return error(res, '缺少 updated_at 参数，无法验证数据版本', 400, 400);
    }
    const [affectedRows] = await MonthlyTask.update(updateData, {
      where: { id: task.id, updated_at: providedUpdatedAt },
      individualHooks: false,
    });
    if (affectedRows === 0) {
      return error(res, '这条月度工作已被他人修改，请刷新页面后重试', 409, 409);
    }
    await task.reload();
    await logAudit('monthly_tasks', task.id, 'update', getOperator(req), oldValues, task.toJSON());
    success(res, task, '月度工作更新成功');
  } catch (err) {
    console.error('更新月度工作失败:', err);
    error(res, '更新月度工作失败', 1, 500);
  }
}

/**
 * 删除月度工作
 * DELETE /api/monthly-tasks/:id
 */
async function deleteMonthlyTask(req, res) {
  try {
    const { id } = req.params;
    const task = await MonthlyTask.findByPk(id);

    if (!task) {
      return error(res, '月度工作不存在');
    }

    if (req.deptFilter && req.deptFilter !== task.dept_id) {
      return error(res, '无权删除其他部门数据', 403, 403);
    }

    // self 范围：只能删除自己创建的（creator_id 为空失败关闭，同 update，AC-N3）
    if (req.dataScope && req.dataScope.type === 'self') {
      const isMine = task.creator_id
        ? task.creator_id === req.user.id
        : (task.owner_name && task.owner_name === req.user.name);
      if (!isMine) {
        return error(res, '只能删除自己创建的月度工作', 403, 403);
      }
    }

    // 从 month 字段提取年份（格式：2026-04）
    const recordYear = task.month ? parseInt(task.month.split('-')[0]) : new Date().getFullYear();
    const isBlocked = await checkArchived('monthly_tasks', task.quarter, recordYear, error, res);
    if (isBlocked) return;

    const oldValues = task.toJSON();
    await task.destroy();
    await logAudit('monthly_tasks', id, 'delete', getOperator(req), oldValues, null);
    success(res, null, '月度工作删除成功');
  } catch (err) {
    console.error('删除月度工作失败:', err);
    error(res, '删除月度工作失败', 1, 500);
  }
}

module.exports = { getMonthlyTasks, createMonthlyTask, updateMonthlyTask, deleteMonthlyTask, quarterOfMonth };
