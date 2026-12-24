const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const { authenticate, injectAccessContext, requirePermission, applyDataScope, requireAdmin } = require('../middleware/auth');
const { error } = require('../utils/response');
const { projectWhere, scopeFromRequest } = require('../utils/projectAnalysisScope');
// 面向客户端的错误文案收敛：中文业务提示原样回传，英文技术串（ECONNREFUSED、堆栈、路径）只进日志
const { clientErrorMessage } = require('../utils/clientError');

const authController = require('../controllers/authController');
const userController = require('../controllers/userController');
const departmentController = require('../controllers/departmentController');
const kpiController = require('../controllers/kpiController');
const projectController = require('../controllers/projectController');
const performanceController = require('../controllers/performanceController');
const monthlyTaskController = require('../controllers/monthlyTaskController');
const achievementController = require('../controllers/achievementController');
const dashboardController = require('../controllers/dashboardController');
const weeklyReportController = require('../controllers/weeklyReportController');
const projectOpportunityController = require('../controllers/projectOpportunityController');
const projectHealthCheckController = require('../controllers/projectHealthCheckController');
const insightController = require('../controllers/insightController');
const reportAssetController = require('../controllers/reportAssetController');
const importController = require('../controllers/importController');
const exportController = require('../controllers/exportController');
const archiveController = require('../controllers/archiveController');
const auditLogController = require('../controllers/auditLogController');
const searchController = require('../controllers/searchController');
const actionItemController = require('../controllers/actionItemController');
const riskRegisterController = require('../controllers/riskRegisterController');
const systemController = require('../controllers/systemController');
const cpsController = require('../controllers/cpsController');
const cpsSentinelController = require('../controllers/cpsSentinelController');
const cpsResearchController = require('../controllers/cpsResearchController');
const cpsRedlineController = require('../controllers/cpsRedlineController');
const cpsResearchDerivedController = require('../controllers/cpsResearchDerivedController');
const cpsAdminController = require('../controllers/cpsAdminController');
const cpsWarRoomController = require('../controllers/cpsWarRoomController');
const pushController = require('../controllers/pushController');
const reminderController = require('../controllers/reminderController');
const notificationController = require('../controllers/notificationController');
const forecastAlertController = require('../controllers/forecastAlertController');
const clientErrorController = require('../controllers/clientErrorController');
const aiRoutes = require('../ai/routes/aiRoutes');
const agentRoutes = require('./agentRoutes');
const cpsAiController = require('../ai/controllers/cpsAiController');
const asoAiController = require('../ai/controllers/asoAiController');
const forecastAiController = require('../ai/controllers/forecastAiController');
const fileRoutes = require('./fileRoutes');
const asoController = require('../controllers/asoController');
const asoAdminController = require('../controllers/asoAdminController');
const uploadLimits = { fileSize: 10 * 1024 * 1024, files: 1 };
const rateLimit = require('express-rate-limit');
// 表格上传限流（2026-09-23 v1.101.0）：此前只有 /import/excel 挂了 importLimiter，
// CPS / ASO 的 6 个导入口（含渠道外部账号可用的 channel-import）一个都没挂。
// 挂在鉴权之后、按账号计数：同一办公室出口 IP 共用时不会互相挤占，单个账号也刷不动。
const xlsxUploadLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: process.env.AUDIT_MODE === '1' ? 100000 : 20,
  keyGenerator: (req) => `xlsx-upload:${req.user && req.user.id != null ? req.user.id : req.ip}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { code: 429, data: null, message: '上传过于频繁，请稍等一分钟再试' },
});
// 前端错误上报：每人每分钟 10 条足够排障，再多就是某个循环在刷（前端本身也限了每页 5 条）
const clientErrorLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: process.env.AUDIT_MODE === '1' ? 100000 : 10,
  keyGenerator: (req) => `client-error:${req.user && req.user.id != null ? req.user.id : req.ip}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { code: 429, data: null, message: '上报过于频繁' },
});
const cpsUpload = multer({ dest: path.join(__dirname, '../../uploads/temp/cps/'), limits: uploadLimits });
const asoUpload = multer({ dest: path.join(__dirname, '../../uploads/temp/aso/'), limits: uploadLimits });

const router = express.Router();

// 接收精细化限流器
module.exports = function({ loginLimiter, registerLimiter, aiLimiter, aiStreamLimiter, importLimiter, agentPublicLimiter } = {}) {

// 文件上传配置
const upload = multer({
  dest: path.join(__dirname, '../../uploads/temp/'),
  limits: uploadLimits // 10MB
});

function cleanupUploadedFile(file) {
  if (file?.path) fs.unlink(file.path, () => {});
}

function ensureExcelFile(req, res, next) {
  if (!req.file) {
    return error(res, '请上传 Excel 文件', 1, 400);
  }

  const ext = path.extname(req.file.originalname || '').toLowerCase();
  const allowed = new Set(['.xlsx', '.csv']);
  if (!allowed.has(ext)) {
    cleanupUploadedFile(req.file);
    return error(res, '仅支持 .xlsx 或 .csv 文件', 1, 400);
  }

  next();
}

// 公共中间件链：所有需认证的接口统一注入访问上下文
const auth = [authenticate, injectAccessContext];

// ==================== 更新日志（无需认证 · 内存缓存） ====================
let changelogCache = null;
router.get('/changelog', (req, res) => {
  const fallback = { code: 0, data: { latestVersion: '0.0.0', releases: [] }, message: 'ok' };
  try {
    if (changelogCache) return res.json({ code: 0, data: changelogCache, message: 'ok' });
    const fs = require('fs');
    const changelogPath = path.join(__dirname, '../../data/changelog.json');
    const data = JSON.parse(fs.readFileSync(changelogPath, 'utf8'));
    changelogCache = data;
    res.json({ code: 0, data, message: 'ok' });
  } catch (err) {
    res.json(fallback);
  }
});

// ==================== 认证路由 ====================
router.post('/auth/login', loginLimiter || [], authController.login);
router.post('/auth/register', registerLimiter || [], authController.register);  // 用户注册（公开，含限流）
router.get('/auth/me', authenticate, authController.getCurrentUser);
router.get('/me/daily-reminders', ...auth, reminderController.getDailyReminders);
router.post('/auth/change-password', authenticate, authController.changePassword);
router.post('/auth/refresh', authController.refreshToken);                      // 刷新 Token
router.post('/auth/logout', authenticate, authController.logout);               // 登出

// ==================== 部门管理（super_admin） ====================
router.get('/departments', ...auth, requirePermission('department.read'), departmentController.getDepartments);
router.post('/departments', ...auth, requirePermission('department.create'), departmentController.createDepartment);
router.put('/departments/:id', ...auth, requirePermission('department.update'), departmentController.updateDepartment);
router.delete('/departments/:id', ...auth, requirePermission('department.delete'), departmentController.deleteDepartment);

// ==================== 用户管理（super_admin） ====================
router.get('/users', ...auth, requirePermission('user.read'), userController.getUsers);
router.post('/users', ...auth, requirePermission('user.create'), userController.createUser);
router.put('/users/:id', ...auth, requirePermission('user.update'), userController.updateUser);
router.delete('/users/:id', ...auth, requirePermission('user.update'), userController.deleteUser);
router.post('/users/:id/reset-password', ...auth, requirePermission('user.reset_password'), userController.resetPassword);
router.post('/users/:id/enable', ...auth, requirePermission('user.disable'), userController.enableUser);
router.post('/users/:id/disable', ...auth, requirePermission('user.disable'), userController.disableUser);

// ==================== A表：核心指标 ====================
router.get('/kpis', ...auth, requirePermission('kpi.read'), applyDataScope('kpi'), kpiController.getKpis);
router.get('/kpis/dashboard', ...auth, requirePermission('kpi.read'), applyDataScope('kpi'), kpiController.getDashboardKpis);
router.get('/kpis/quarter-gmv-summary', ...auth, requirePermission('kpi.read'), applyDataScope('kpi'), kpiController.getQuarterGmvSummary);
router.get('/kpis/weekly-delta', ...auth, requirePermission('kpi.read'), applyDataScope('kpi'), kpiController.getWeeklyDelta);
router.post('/kpis', ...auth, requirePermission('kpi.create'), applyDataScope('kpi'), kpiController.createKpi);
router.post('/kpis/annual', ...auth, requirePermission('kpi.create'), applyDataScope('kpi'), kpiController.createAnnualKpis);
router.put('/kpis/:id', ...auth, requirePermission('kpi.update'), applyDataScope('kpi'), kpiController.updateKpi);
router.delete('/kpis/:id', ...auth, requirePermission('kpi.delete'), kpiController.deleteKpi);

// ==================== Agent 输入助手 ====================
// 公开端点（无需登录）需额外限流：防绑定码暴力枚举 + 匿名刷库
if (agentPublicLimiter) {
  router.use('/agent/inbound', agentPublicLimiter);
  router.use('/agent/bind/complete', agentPublicLimiter);
}
router.use('/agent', agentRoutes);

// ==================== B表：重点工作 ====================
router.get('/projects', ...auth, requirePermission('project.read'), applyDataScope('project'), projectController.getProjects);
router.get('/projects/dashboard', ...auth, requirePermission('project.read'), applyDataScope('project'), projectController.getProjectStats);
router.get('/projects/stale', ...auth, requirePermission('project.read'), applyDataScope('project'), projectController.getStaleProjects);
router.post('/projects', ...auth, requirePermission('project.create'), applyDataScope('project'), projectController.createProject);
router.put('/projects/:id', ...auth, requirePermission('project.update'), applyDataScope('project'), projectController.updateProject);
router.put('/projects/:id/quick-update', ...auth, requirePermission('project.quick_update'), applyDataScope('project'), projectController.quickUpdateProject);
router.get('/projects/:id/update-logs', ...auth, requirePermission('project.read'), applyDataScope('project'), projectController.getProjectUpdateLogs);
router.get('/projects/:id/cycle-goals', ...auth, requirePermission('project.read'), applyDataScope('project'), projectController.getProjectCycleGoals);
router.get('/projects/:id/relations', ...auth, requirePermission('project.read'), applyDataScope('project'), projectController.getProjectRelations);
router.delete('/projects/:id', ...auth, requirePermission('project.delete'), projectController.deleteProject);

// ==================== C表：业务线业绩 ====================
router.get('/performances', ...auth, requirePermission('performance.read'), applyDataScope('performance'), performanceController.getPerformances);
router.get('/performances/dashboard', ...auth, requirePermission('performance.read'), applyDataScope('performance'), performanceController.getPerformanceStats);
router.post('/performances', ...auth, requirePermission('performance.create'), applyDataScope('performance'), performanceController.createPerformance);
router.put('/performances/:id', ...auth, requirePermission('performance.update'), applyDataScope('performance'), performanceController.updatePerformance);
router.delete('/performances/:id', ...auth, requirePermission('performance.delete'), performanceController.deletePerformance);

// ==================== D表：月度工作 ====================
router.get('/monthly-tasks', ...auth, requirePermission('monthly_task.read'), applyDataScope('monthly_task'), monthlyTaskController.getMonthlyTasks);
router.post('/monthly-tasks', ...auth, requirePermission('monthly_task.create'), applyDataScope('monthly_task'), monthlyTaskController.createMonthlyTask);
router.put('/monthly-tasks/:id', ...auth, requirePermission('monthly_task.update'), applyDataScope('monthly_task'), monthlyTaskController.updateMonthlyTask);
// 删除同样要挂 applyDataScope：控制器里的 self 收窄读的是 req.dataScope，不挂就恒不生效（闸门静默失效）
router.delete('/monthly-tasks/:id', ...auth, requirePermission('monthly_task.delete'), applyDataScope('monthly_task'), monthlyTaskController.deleteMonthlyTask);

// ==================== E表：季度成果 ====================
router.get('/achievements', ...auth, requirePermission('achievement.read'), applyDataScope('achievement'), achievementController.getAchievements);
router.post('/achievements', ...auth, requirePermission('achievement.create'), applyDataScope('achievement'), achievementController.createAchievement);
router.put('/achievements/:id', ...auth, requirePermission('achievement.update'), applyDataScope('achievement'), achievementController.updateAchievement);
// 同上：不挂 applyDataScope 的话 achievementController 里的 self 收窄形同虚设
router.delete('/achievements/:id', ...auth, requirePermission('achievement.delete'), applyDataScope('achievement'), achievementController.deleteAchievement);

// ==================== 仪表盘 ====================
router.get('/dashboard', ...auth, requirePermission('dashboard.read'), applyDataScope('dashboard'), dashboardController.getDashboard);
router.post('/dashboard/forecast', ...auth, requirePermission('dashboard.read'), applyDataScope('dashboard'), dashboardController.getForecast);
router.get('/dashboard/today-changes', ...auth, requirePermission('dashboard.read'), applyDataScope('dashboard'), dashboardController.getTodayChanges);
router.get('/dashboard/proactive-pulse', ...auth, requirePermission('dashboard.read'), applyDataScope('dashboard'), dashboardController.getProactivePulse);
router.get('/dashboard/trend', ...auth, requirePermission('dashboard.read'), applyDataScope('dashboard'), dashboardController.getTrend);
router.get('/dashboard/week-focus', ...auth, requirePermission('dashboard.read'), applyDataScope('dashboard'), dashboardController.getWeekFocus);
router.get('/dashboard/week-summary', ...auth, requirePermission('dashboard.read'), applyDataScope('dashboard'), dashboardController.getWeekSummary);

// ==================== 周报 ====================
router.post('/weekly-reports/generate', ...auth, requirePermission('weekly_report.generate'), applyDataScope('weekly_report'), weeklyReportController.generateReport);
router.get('/weekly-reports', ...auth, requirePermission('weekly_report.read'), applyDataScope('weekly_report'), weeklyReportController.getReports);
router.get('/weekly-reports/latest', ...auth, requirePermission('weekly_report.read'), applyDataScope('weekly_report'), weeklyReportController.getLatestReport);
router.get('/weekly-reports/:id', ...auth, requirePermission('weekly_report.read'), applyDataScope('weekly_report'), weeklyReportController.getReportById);
router.put('/weekly-reports/:id/content', ...auth, requirePermission('weekly_report.update'), applyDataScope('weekly_report'), weeklyReportController.saveReportContent);
router.put('/weekly-reports/:id/html', ...auth, requirePermission('weekly_report.update'), applyDataScope('weekly_report'), weeklyReportController.saveReportHtml);
// 预览：返回与导出 PNG 完全一致的渲染 HTML，前端塞进 iframe 做所见即所得
// 外部集成配置（前端读取；只暴露公开地址，不含任何密钥）
router.get('/config/integrations', ...auth, (req, res) => {
  const { success } = require('../utils/response');
  return success(res, {
    // 商机罗盘：独立部署的市场方向验证工具。未配置时前端隐藏入口。
    compass_url: (process.env.COMPASS_URL || '').replace(/\/+$/, '') || null,
  });
});

// ── 商机罗盘：外部信息源市场验证 ────────────────────────────────────────
// 与上面的「延展机会」是两件事，不重复：
//   · 延展机会 只读我们自己录进来的项目文本，回答"手上的资产还能往哪儿延展"；
//   · 罗盘     读外部公开信息源(公开媒体/政策与公共数据/研究招聘市场代理)，
//     回答"这个方向的市场大盘值不值得进"。
// 罗盘是外部依赖且要烧它的检索配额，所以：手动触发、结果落缓存、失败一律降级不影响主流程。
const compassWarnAt = new Map();
router.get('/compass/status', ...auth, requirePermission('dashboard.read'), async (req, res) => {
  const { success } = require('../utils/response');
  const compass = require('../services/compassService');
  const force = req.query?.force === '1' || req.query?.force === 'true';
  const probe = await compass.healthProbe({ force });
  const out = {
    ...compass.configStatus(),
    reachable: probe.reachable,
    capabilities: probe.capabilities,
    contract_version: probe.contract_version,
    checked_at: probe.checked_at,
    cached: probe.cached,
    rate_limited: probe.rate_limited,
    error: null,
  };
  if (!probe.reachable && probe.error) {
    // 审计 M-14 + 2026-11 降噪：原文留服务端单行节流日志（持续超时每 30 分钟一条，其他故障每 5 分钟一条），客户端只拿中文状态
    const code = probe.error_code || 'COMPASS_UNREACHABLE';
    const now = Date.now();
    const quietMinutes = code === 'COMPASS_TIMEOUT' ? 30 : 5;
    if (!probe.cached && !probe.transient && now - (compassWarnAt.get(code) || 0) >= quietMinutes * 60 * 1000) {
      compassWarnAt.set(code, now);
      console.warn(`[商机罗盘] 健康检查失败(${code}): ${probe.error.message || "unknown"}`);
    }
    out.error = clientErrorMessage(probe.error, '商机罗盘暂时不可用');
  }
  return success(res, out);
});

// 发起市场验证。业务假设优先用项目目标(goal)——它写的就是"要做成什么"，
// 正是罗盘要的那句假设；没填目标才退回项目名。
router.post('/projects/:id/market-scan', ...auth, requirePermission('project.read'), requirePermission('ai.use'), applyDataScope('project'), async (req, res) => {
  const { success, error } = require('../utils/response');
  const compass = require('../services/compassService');
  const { Project } = require('../models');
  try {
    // self 范围收窄到本人项目（2026-08-29 产品决策）：与 /projects 列表同口径，
    // dept_staff 不能对同事的项目发起商机验证。canReadProject 对 all/department/self 分别判。
    const { canReadProject } = require('../controllers/projectController');
    const p = await Project.findOne({ where: { id: Number(req.params.id), ...projectWhere(scopeFromRequest(req)) } });
    if (!p || !canReadProject(p, req)) return error(res, '项目不存在或无权访问', 403, 403);

    const task = await compass.startScan({
      hypothesis: (req.body?.hypothesis || p.goal || p.name || '').trim(),
      profile: req.body?.profile || {},
      projectId: p.id,
    });
    if (task?.id) {
      const { createCacheKey, setCached } = require('../services/aiCacheService');
      // 记住"这个项目最近一次扫描是哪个任务"，刷新页面后还能接着看，不用重扫再烧一次配额
      await setCached(createCacheKey('compass_task', { projectId: p.id }), 'compass_task',
        { taskId: task.id, startedAt: new Date().toISOString() }, 30 * 24 * 3600);
    }
    return success(res, { task });
  } catch (e) {
    // 审计 M-14：e.message 有两个来源都不能直出 ——
    // ① fetch/axios 的网络错（connect ECONNREFUSED 127.0.0.1:xxxx，暴露内网端口）；
    // ② 罗盘服务端回传的 error.message（外部系统的英文原文，我们不背书）。
    // clientErrorMessage 只放行中文业务提示（如「缺少任务 id」「商机罗盘返回 HTTP 502」）。
    console.error('市场验证发起失败:', e);
    if (e.code) return error(res, clientErrorMessage(e, '商机罗盘暂时不可用，请稍后重试'), e.code, e.status || 502);
    return error(res, '市场验证发起失败，请稍后重试', 1, 500);
  }
});

// 读取扫描结果。不传 task_id 时取该项目最近一次扫描。
router.get('/projects/:id/market-scan', ...auth, requirePermission('project.read'), applyDataScope('project'), async (req, res) => {
  const { success, error } = require('../utils/response');
  const compass = require('../services/compassService');
  const { createCacheKey, getCached, setCached } = require('../services/aiCacheService');
  const { Project } = require('../models');
  try {
    const projectId = Number(req.params.id);
    // 与 POST 同款前置校验：这里返回的 analysis 里 hypothesis 就是项目 goal/name 原文，
    // 只把 id 当缓存键而不校验归属，等于任何持 ai.use 的人都能读别的部门项目的商机验证结果。
    // 与 POST 同款：self 范围收窄到本人项目（2026-08-29 产品决策）
    const { canReadProject } = require('../controllers/projectController');
    const project = await Project.findOne({ where: { id: projectId, ...projectWhere(scopeFromRequest(req)) } });
    if (!project || !canReadProject(project, req)) return error(res, '项目不存在或无权访问', 403, 403);

    const last = await getCached(createCacheKey('compass_task', { projectId }));
    // task_id 由客户端传入时必须属于这个项目，否则项目校验会被绕过：
    // 换一个别人项目的 task_id 照样能读到那份结果（前端本身从不传 task_id）。
    let taskId = req.query.task_id || null;
    if (taskId && String(taskId) !== String(last?.taskId || '')) {
      return error(res, '该任务不属于此项目', 403, 403);
    }
    if (!taskId) taskId = last?.taskId || null;
    if (!taskId) return success(res, { task: null, never_scanned: true });

    // 已完成的任务结果不再回源，直接吃缓存（罗盘按用户算配额，重复拉没必要）
    const doneKey = createCacheKey('compass_result', { taskId });
    const done = await getCached(doneKey);
    if (done) return success(res, { task: done, cached: true });

    const task = await compass.getTask(taskId);
    if (task && (task.status === 'succeeded' || task.status === 'completed' || task.analysis)) {
      await setCached(doneKey, 'compass_result', task, 30 * 24 * 3600);
    }
    return success(res, { task });
  } catch (e) {
    // 同上（审计 M-14）：技术串与外部系统原文一律收敛，细节只进服务端日志
    console.error('市场验证读取失败:', e);
    if (e.code) return error(res, clientErrorMessage(e, '商机罗盘暂时不可用，请稍后重试'), e.code, e.status || 502);
    return error(res, '市场验证读取失败', 1, 500);
  }
});

// 项目延展机会（手动触发；沿用项目的数据范围，跨部门关联仅对无部门限制者开放）
router.post('/projects/:id/opportunities', ...auth, requirePermission('project.read'), requirePermission('ai.use'), applyDataScope('project'), async (req, res) => {
  const { success, error } = require('../utils/response');
  try {
    // self 范围收窄到本人项目，与 market-scan 同口径（2026-08-29 产品决策）
    const { canReadProject } = require('../controllers/projectController');
    const { Project } = require('../models');
    const proj = await Project.findOne({ where: { id: Number(req.params.id), ...projectWhere(scopeFromRequest(req)) } });
    if (!proj || !canReadProject(proj, req)) return error(res, '项目不存在或无权访问', 403, 403);
    const svc = require('../ai/services/aiOpportunityService');
    const r = await svc.suggestOpportunities(Number(req.params.id), scopeFromRequest(req));
    if (!r.ok) return error(res, r.message || '分析失败', r.status || 1, r.status || 500);
    return success(res, r);
  } catch (e) {
    console.error('项目机会分析失败:', e);
    if (e.scopeError) return error(res, '项目不存在或无权分析', 403, 403);
    return error(res, '分析失败，请稍后重试', 1, 500);
  }
});

// 商机雷达一期（2026-09-15）：搜索落台账 / 项目内列表 / 跨项目台账 / 状态机。
// 读写都挂 ai.use + 项目数据范围；控制器内每条再过 canReadProject，采纳还要 action_item.create。
// /opportunities/status 必须排在 /opportunities/:id 前面，否则 "status" 会被当成 id。
router.get('/opportunities/status', ...auth, requirePermission('project.read'), projectOpportunityController.status);
// 读商机要 project.read（只有 ai.use 的专项账号——如 aso_viewer / cps_ops——不能借这些接口读全公司商机）；
// 改状态另需 action_item.create（控制器内校验）。
router.get('/opportunities', ...auth, requirePermission('project.read'), applyDataScope('project'), projectOpportunityController.listAll);
router.patch('/opportunities/:id', ...auth, requirePermission('project.read'), applyDataScope('project'), projectOpportunityController.update);
router.post('/projects/:id/opportunities/search', aiLimiter || [], ...auth, requirePermission('project.read'), requirePermission('ai.use'), applyDataScope('project'), projectOpportunityController.search);
router.get('/projects/:id/opportunities', ...auth, requirePermission('project.read'), applyDataScope('project'), projectOpportunityController.listForProject);

// 项目体检 2.0（2026-10 主动能力）：读要 project.read；跑与反馈要 ai.use；转行动项要 action_item.create。
// 控制器内每条再按共享 projectWhere 收窄（失败关闭）。
router.get('/projects/:id/health-check/latest', ...auth, requirePermission('project.read'), applyDataScope('project'), projectHealthCheckController.latest);
router.post('/projects/:id/health-check', aiLimiter || [], ...auth, requirePermission('project.read'), requirePermission('ai.use'), applyDataScope('project'), projectHealthCheckController.run);
router.post('/projects/:id/health-check/:checkId/feedback', ...auth, requirePermission('project.read'), requirePermission('ai.use'), applyDataScope('project'), projectHealthCheckController.feedback);
router.post('/projects/:id/health-check/:checkId/actions', ...auth, requirePermission('project.read'), requirePermission('ai.use'), requirePermission('action_item.create'), applyDataScope('project'), projectHealthCheckController.adopt);

// 闭环页（2026-10）：洞察 → 行动项 → 完成 → 指标变化；提醒效果；周度洞察待确认。
// 读：管理员 + 部门经理（经理只看本部门口径，控制器内按 dataScope 收窄）；确认/驳回/手动生成：仅管理员。
router.get('/insights/loop', ...auth, requirePermission('ai.use'), applyDataScope('project'), insightController.loop);
router.get('/insights/reminder-stats', ...auth, requirePermission('ai.use'), applyDataScope('project'), insightController.reminderStats);
// 数据范围守卫计数（2026-10 M2，只读，管理员）
router.get('/system/scope-guard', ...auth, requireAdmin, systemController.getScopeGuard);
router.get('/insights/weekly', ...auth, requireAdmin, insightController.listWeekly);
router.post('/insights/weekly/run', aiLimiter || [], ...auth, requireAdmin, insightController.runWeekly);
router.post('/insights/weekly/:id/confirm', ...auth, requireAdmin, insightController.confirmWeekly);
router.post('/insights/weekly/:id/dismiss', ...auth, requireAdmin, insightController.dismissWeekly);
router.get('/weekly-reports/:id/preview', ...auth, requirePermission('weekly_report.read'), applyDataScope('weekly_report'), weeklyReportController.previewReport);
router.get('/weekly-reports/:id/png', ...auth, requirePermission('weekly_report.read'), applyDataScope('weekly_report'), weeklyReportController.exportReportPng);
router.put('/weekly-reports/:id/files', ...auth, requirePermission('weekly_report.update'), applyDataScope('weekly_report'), weeklyReportController.saveReportFiles);

// 周报附件/插图（按项目插图）。读用 weekly_report.read，增删改用 weekly_report.update。
router.get('/weekly-reports/:id/assets', ...auth, requirePermission('weekly_report.read'), applyDataScope('weekly_report'), reportAssetController.listAssets);
router.get('/weekly-reports/:id/assets/:assetId/raw', ...auth, requirePermission('weekly_report.read'), applyDataScope('weekly_report'), reportAssetController.getAssetRaw);
router.post('/weekly-reports/:id/assets', ...auth, requirePermission('weekly_report.update'), applyDataScope('weekly_report'), reportAssetController.uploadAsset);
router.put('/weekly-reports/:id/assets/:assetId', ...auth, requirePermission('weekly_report.update'), applyDataScope('weekly_report'), reportAssetController.updateAsset);
router.delete('/weekly-reports/:id/assets/:assetId', ...auth, requirePermission('weekly_report.update'), applyDataScope('weekly_report'), reportAssetController.deleteAsset);

// ==================== 导入导出 ====================
router.post('/import/excel', importLimiter || [], ...auth, xlsxUploadLimiter, requirePermission('import.excel'), applyDataScope('import'), upload.single('file'), ensureExcelFile, importController.importExcel);
router.get('/export/:module', ...auth, requirePermission('export.data'), applyDataScope('export'), exportController.exportModule);

// ==================== 季度归档 ====================
router.get('/archives', ...auth, requirePermission('archive.read'), archiveController.getArchives);
router.post('/archives', ...auth, requirePermission('archive.create'), archiveController.createArchive);
router.delete('/archives/:id', ...auth, requirePermission('archive.delete'), archiveController.deleteArchive);
router.get('/archives/check', ...auth, archiveController.checkArchiveStatus);

// ==================== 审计日志 ====================
router.get('/audit-logs', ...auth, requirePermission('audit.read'), auditLogController.getAuditLogs);
router.get('/audit-logs/:table_name/:record_id', ...auth, requirePermission('audit.read'), auditLogController.getRecordHistory);

// ==================== 全局搜索 ====================
router.get('/search', ...auth, requirePermission('search.use'), applyDataScope('search'), searchController.globalSearch);

// ==================== 行动项 ====================
router.get('/action-items', ...auth, requirePermission('action_item.read'), applyDataScope('action_item'), actionItemController.list);
router.post('/action-items', ...auth, requirePermission('action_item.create'), applyDataScope('action_item'), actionItemController.create);
router.patch('/action-items/:id', ...auth, requirePermission('action_item.update'), applyDataScope('action_item'), actionItemController.update);
router.delete('/action-items/:id', ...auth, requirePermission('action_item.delete'), applyDataScope('action_item'), actionItemController.remove);

// ==================== 风险台账 ====================
router.get('/risk-register', ...auth, requirePermission('risk_register.read'), applyDataScope('risk_register'), riskRegisterController.list);
router.post('/risk-register', ...auth, requirePermission('risk_register.create'), applyDataScope('risk_register'), riskRegisterController.create);
router.patch('/risk-register/:id', ...auth, requirePermission('risk_register.update'), applyDataScope('risk_register'), riskRegisterController.update);

// ==================== 轻量用户选项（部门内可见用户，供行动项/风险选择负责人） ====================
// 用途就是行动项/风险的负责人下拉，因此按 action_item.read 收口：
// CPS/ASO 及外部渠道账号本就碰不到这两个模块，不该拿到内部通讯录。
router.get('/users/options', ...auth, requirePermission('action_item.read'), userController.getUserOptions);

// ==================== Dashboard 增强 ====================
router.get('/dashboard/top3', ...auth, requirePermission('dashboard.read'), applyDataScope('dashboard'), dashboardController.getTop3Priorities);

// ==================== CPS 连包投流模块 ====================
// 字典查询 (cps.read 即可读渠道/产品列表，cps.admin 才能管理)
router.get('/cps/channels', ...auth, requirePermission('cps.read'), applyDataScope('cps'), cpsAdminController.getChannels);
router.post('/cps/channels', ...auth, requirePermission('cps.admin'), cpsAdminController.createChannel);
router.put('/cps/channels/:id', ...auth, requirePermission('cps.admin'), cpsAdminController.updateChannel);
router.get('/cps/products', ...auth, requirePermission('cps.read'), applyDataScope('cps'), cpsAdminController.getProducts);
router.post('/cps/products', ...auth, requirePermission('cps.admin'), cpsAdminController.createProduct);
router.put('/cps/products/:id', ...auth, requirePermission('cps.admin'), cpsAdminController.updateProduct);
// 预警规则（含内部通知邮箱与阈值口径，读也要 cps.admin；前端入口本就只对 cps.admin 显示）
router.get('/cps/alert-rules', ...auth, requirePermission('cps.admin'), cpsAdminController.getAlertRules);
router.post('/cps/alert-rules', ...auth, requirePermission('cps.admin'), cpsAdminController.upsertAlertRule);
router.delete('/cps/alert-rules/:id', ...auth, requirePermission('cps.admin'), cpsAdminController.deleteAlertRule);
// 看板 & 明细 (cps.read + 数据范围)
router.get('/cps/dashboard', ...auth, requirePermission('cps.read'), applyDataScope('cps'), cpsController.getDashboard);
router.get('/cps/daily-heat', ...auth, requirePermission('cps.read'), applyDataScope('cps'), cpsController.getDailyHeat);
router.get('/cps/forecast', ...auth, requirePermission('cps.read'), applyDataScope('cps'), cpsController.getForecast);
// 月度队列预测（2026-09-03 一期）：与日流速模型并列，权限/数据范围完全一致
router.get('/cps/forecast/cohort', ...auth, requirePermission('cps.read'), applyDataScope('cps'), cpsController.getCohortForecast);
router.get('/cps/metrics', ...auth, requirePermission('cps.read'), applyDataScope('cps_metric'), cpsController.getMetrics);
router.post('/cps/metrics', ...auth, requirePermission('cps.write'), applyDataScope('cps_metric'), cpsController.upsertMetric);
router.patch('/cps/metrics/:id/flow-dims', ...auth, requirePermission('cps.write'), applyDataScope('cps_metric'), cpsController.updateFlowDims);
router.put('/cps/metrics/:id', ...auth, requirePermission('cps.write'), applyDataScope('cps_metric'), cpsController.updateMetric);
router.delete('/cps/metrics/:id', ...auth, requirePermission('cps.write'), applyDataScope('cps_metric'), cpsController.deleteMetric);
router.get('/cps/metrics/:id/snapshots', ...auth, requirePermission('cps.read'), applyDataScope('cps_metric'), cpsController.getMetricSnapshots);
router.post('/cps/import', ...auth, xlsxUploadLimiter, requirePermission('cps.write'), applyDataScope('cps_metric'), cpsUpload.single('file'), ensureExcelFile, cpsController.importMetrics);
router.get('/cps/export', ...auth, requirePermission('cps.read'), applyDataScope('cps_metric'), cpsController.exportMetrics);
// 预警
// 连包投流异动哨兵（只读，不落库；数据范围沿用 cps 收窄）
// 连包投流研究台台账（七张新表的读写；敏感列在控制器内按人抹除）
// 研究台派生视图：数据源就是现有 cps_daily_metrics，不需要任何新表
router.get('/cps/research-view/flow-daily', ...auth, requirePermission('cps.read'), cpsResearchDerivedController.flowDaily);
router.get('/cps/research-view/scorecard', ...auth, requirePermission('cps.read'), cpsResearchDerivedController.scorecard);
router.get('/cps/research-view/economics', ...auth, requirePermission('cps.read'), cpsResearchDerivedController.economics);
router.get('/cps/research-view/renewal', ...auth, requirePermission('cps.read'), cpsResearchDerivedController.renewalOverview);
router.get('/cps/redline', ...auth, requirePermission('cps.read'), cpsRedlineController.getRedline);
router.get('/cps/research/meta', ...auth, requirePermission('cps.read'), cpsResearchController.meta);
router.get('/cps/research/:resource', ...auth, requirePermission('cps.read'), cpsResearchController.list);
router.post('/cps/research/:resource', ...auth, requirePermission('cps.write'), cpsResearchController.create);
router.put('/cps/research/:resource/:id', ...auth, requirePermission('cps.write'), cpsResearchController.update);
router.delete('/cps/research/:resource/:id', ...auth, requirePermission('cps.write'), cpsResearchController.remove);
router.get('/cps/sentinel', ...auth, requirePermission('cps.read'), applyDataScope('cps_metric'), cpsSentinelController.getSentinel);
// CPS 活系统一期 · 今日作战室（2026-11-06）：只给内部经营角色，渠道账号在控制器第一句 403。
// 整组路由 + cpsWarRoomController 可整体摘掉，不影响上面任何 CPS 接口。
router.get('/cps/war-room', ...auth, requirePermission('cps.read'), cpsWarRoomController.getWarRoom);
router.get('/cps/war-room/scenario', ...auth, requirePermission('cps.read'), cpsWarRoomController.getScenario);
router.patch('/cps/war-room/insights/:id', ...auth, requirePermission('cps.write'), cpsWarRoomController.updateInsight);
router.post('/cps/war-room/insights/:id/convert', ...auth, requirePermission('cps.write'), cpsWarRoomController.convertInsight);
router.get('/cps/war-room/actions', ...auth, requirePermission('cps.read'), cpsWarRoomController.listActions);
router.post('/cps/war-room/actions', ...auth, requirePermission('cps.write'), cpsWarRoomController.createAction);
router.put('/cps/war-room/actions/:id', ...auth, requirePermission('cps.write'), cpsWarRoomController.updateAction);
router.post('/cps/war-room/feed/parse', aiLimiter || [], ...auth, requirePermission('cps.write'), cpsWarRoomController.parseFeed);
router.post('/cps/war-room/feed/confirm', ...auth, requirePermission('cps.write'), cpsWarRoomController.confirmFeed);
router.post('/cps/war-room/run', aiLimiter || [], ...auth, requirePermission('cps.admin'), cpsWarRoomController.runNow);
router.get('/cps/alerts', ...auth, requirePermission('cps.read'), applyDataScope('cps_alert'), cpsController.getAlerts);
router.post('/cps/alerts/:id/ack', ...auth, requirePermission('cps.write'), applyDataScope('cps_alert'), cpsController.ackAlert);
	router.post('/cps/alerts/check', ...auth, requirePermission('cps.admin'), cpsController.checkAlertsNow);
// CPS AI 洞察
// CPS AI 洞察要 cps.read：只有 ai.use 的账号（部门成员 / ASO 专项）拿不到渠道数据
router.post('/cps/ai/daily-insight', ...auth, requirePermission('cps.read'), requirePermission('ai.use'), applyDataScope('cps_metric'), cpsAiController.dailyInsight);
router.post('/cps/ai/period-analysis', ...auth, requirePermission('cps.read'), requirePermission('ai.use'), applyDataScope('cps_metric'), cpsAiController.periodAnalysis);
router.post('/cps/ai/forecast-insight', ...auth, requirePermission('cps.read'), requirePermission('ai.use'), applyDataScope('cps_metric'), cpsAiController.forecastInsight);
// 经营预测 AI 诊断(二期):结论+归因+可落地行动(可 materialize 成行动项);dashboard 数据范围收窄
router.post('/ai/forecast-diagnosis', ...auth, requirePermission('dashboard.read'), requirePermission('ai.use'), applyDataScope('dashboard'), forecastAiController.forecastDiagnosis);

// 设备推送（APNs）：登录用户注册/注销自己的设备 token；test 仅给自己发
router.post('/push/devices', ...auth, pushController.registerDevice);
router.delete('/push/devices', ...auth, pushController.unregisterDevice);
router.post('/push/test', ...auth, pushController.testPush);

// ==================== 通知中枢（本人资源，无需额外权限） ====================
router.get('/notifications', ...auth, notificationController.getNotifications);
router.get('/notifications/unread-count', ...auth, notificationController.getUnreadCount);
router.post('/notifications/:id/read', ...auth, notificationController.markRead);
router.post('/notifications/read-all', ...auth, notificationController.markAllRead);
router.post('/notifications/:id/feedback', ...auth, notificationController.submitFeedback);
router.get('/notifications/feedback-summary', ...auth, requireAdmin, notificationController.getFeedbackSummary);
router.get('/notifications/effectiveness', ...auth, requireAdmin, notificationController.getEffectiveness);
router.post('/notifications/:id/snooze', ...auth, notificationController.snooze);
router.post('/notifications/:id/archive', ...auth, notificationController.archive);
router.post('/notifications/:id/unarchive', ...auth, notificationController.unarchive);
router.get('/me/notification-preference', ...auth, notificationController.getPreference);
router.put('/me/notification-preference', ...auth, notificationController.updatePreference);
router.post('/notifications/work-reminders/push-now', ...auth, requireAdmin, notificationController.pushWorkRemindersNow);

// ==================== 预测告警与快照 ====================
// 事件/快照：登录即可读，控制器内按 admin/部门收窄数据范围（防越权）
// 前端运行时错误上报（只写服务日志，见 clientErrorController）：登录即可报，不另设权限
router.post('/client-errors', ...auth, clientErrorLimiter, clientErrorController.report);

router.get('/forecast/alerts', ...auth, requirePermission('dashboard.read'), forecastAlertController.getAlerts);
router.post('/forecast/alerts/:id/ack', ...auth, requirePermission('dashboard.read'), forecastAlertController.ackAlert);
router.get('/forecast/snapshots', ...auth, requirePermission('dashboard.read'), forecastAlertController.getSnapshots);
router.get('/forecast/accuracy', ...auth, requirePermission('dashboard.read'), forecastAlertController.getAccuracy);
router.get('/forecast/backtest', ...auth, requirePermission('dashboard.read'), forecastAlertController.getBacktest);
router.post('/forecast/backtest/run', ...auth, requireAdmin, forecastAlertController.runBacktestNow);
// 规则管理与手动触发：仅管理员
router.get('/forecast/alert-rules', ...auth, requireAdmin, forecastAlertController.getRules);
router.post('/forecast/alert-rules', ...auth, requireAdmin, forecastAlertController.upsertRule);
router.delete('/forecast/alert-rules/:id', ...auth, requireAdmin, forecastAlertController.deleteRule);
router.post('/forecast/alerts/check-now', ...auth, requireAdmin, forecastAlertController.checkNow);
router.post('/forecast/digest/send-now', ...auth, requireAdmin, forecastAlertController.sendDigestNow);

// 渠道录入接口 (cps_channel_user 专属，只操作自己渠道)
router.post('/cps/channel-entry', ...auth, requirePermission('cps.channel_upload'), applyDataScope('cps_metric'), cpsController.upsertMetric);
// 渠道 Excel 导入 (cps_channel_user 专属，自动锁定自己渠道)
// 注意：渠道锁/来源标记由 cpsController.importMetrics 在 multer 解析后按 dataScope 强制，
// 不在此处预写 req.body（会被 multer 重建 multipart body 抹掉，且给客户端留了越权可乘之机）。
router.post('/cps/channel-import', ...auth, xlsxUploadLimiter, requirePermission('cps.channel_upload'), applyDataScope('cps_metric'), cpsUpload.single('file'), ensureExcelFile, cpsController.importMetrics);

// ==================== AI 助手 ====================
// 流式接口额外限流必须在 aiRoutes 之前挂载，否则被 aiRoutes 先拦截
if (aiStreamLimiter) {
  router.use('/ai/chat-stream', aiStreamLimiter);
}
router.use('/ai', aiLimiter || [], aiRoutes);

// ==================== 文件下载（鉴权） ====================
router.use('/files', fileRoutes);

	// ==================== ASO 苹果商店优化模块 ====================
	router.get('/aso/products', ...auth, requirePermission('aso.read'), asoAdminController.getProducts);
	router.post('/aso/products', ...auth, requirePermission('aso.admin'), asoAdminController.createProduct);
	router.put('/aso/products/:id', ...auth, requirePermission('aso.admin'), asoAdminController.updateProduct);
	router.get('/aso/keywords', ...auth, requirePermission('aso.read'), asoAdminController.getKeywords);
	router.post('/aso/keywords', ...auth, requirePermission('aso.admin'), asoAdminController.createKeyword);
	router.put('/aso/keywords/:id', ...auth, requirePermission('aso.admin'), asoAdminController.updateKeyword);
	router.post('/aso/admin/keywords/import', ...auth, xlsxUploadLimiter, requirePermission('aso.admin'), asoUpload.single('file'), ensureExcelFile, asoAdminController.importKeywords);
	router.get('/aso/dashboard', ...auth, requirePermission('aso.read'), asoController.getDashboard);
	router.get('/aso/daily-metrics', ...auth, requirePermission('aso.read'), asoController.getDailyMetrics);
	router.post('/aso/daily-metrics', ...auth, requirePermission('aso.write'), asoController.upsertDailyMetric);
	router.put('/aso/daily-metrics/:id', ...auth, requirePermission('aso.write'), asoController.updateDailyMetric);
	router.delete('/aso/daily-metrics/:id', ...auth, requirePermission('aso.write'), asoController.deleteDailyMetric);
	// 批量删除走 POST（body 带 ids 数组；DELETE 带 body 在部分代理/网关上会被丢掉）
	router.post('/aso/daily-metrics/batch-delete', ...auth, requirePermission('aso.write'), asoController.batchDeleteDailyMetrics);
	router.get('/aso/daily-metrics/:id/snapshots', ...auth, requirePermission('aso.read'), asoController.getMetricSnapshots);
	// 关键词优化分析 / 覆盖分析（只读，aso.read 即可）
	router.get('/aso/analysis/keywords', ...auth, requirePermission('aso.read'), asoController.getKeywordAnalysis);
	router.get('/aso/analysis/keyword-history', ...auth, requirePermission('aso.read'), asoController.getKeywordRankHistory);
	router.get('/aso/analysis/coverage', ...auth, requirePermission('aso.read'), asoController.getCoverageAnalysis);
	router.post('/aso/import/daily-metrics', ...auth, xlsxUploadLimiter, requirePermission('aso.write'), asoUpload.single('file'), ensureExcelFile, asoController.importDailyMetrics);
	router.post('/aso/import/daily-metrics/preview', ...auth, xlsxUploadLimiter, requirePermission('aso.write'), asoUpload.single('file'), ensureExcelFile, asoController.previewDailyMetricsImport);
	router.get('/aso/export/daily-metrics', ...auth, requirePermission('aso.read'), asoController.exportDailyMetrics);
	router.get('/aso/campaigns', ...auth, requirePermission('aso.read'), asoController.getCampaigns);
	router.post('/aso/campaigns', ...auth, requirePermission('aso.write'), asoController.createCampaign);
	router.put('/aso/campaigns/:id', ...auth, requirePermission('aso.write'), asoController.updateCampaign);
	router.delete('/aso/campaigns/:id', ...auth, requirePermission('aso.write'), asoController.deleteCampaign);
	router.get('/aso/metadata-versions', ...auth, requirePermission('aso.read'), asoController.getMetadataVersions);
	router.post('/aso/metadata-versions', ...auth, requirePermission('aso.write'), asoController.createMetadataVersion);
	router.put('/aso/metadata-versions/:id', ...auth, requirePermission('aso.write'), asoController.updateMetadataVersion);
	router.get('/aso/baseline-metrics', ...auth, requirePermission('aso.read'), asoController.getBaselineMetrics);
	router.post('/aso/baseline-metrics', ...auth, requirePermission('aso.write'), asoController.upsertBaselineMetric);
	router.post('/aso/baseline-metrics/import', ...auth, xlsxUploadLimiter, requirePermission('aso.write'), asoUpload.single('file'), ensureExcelFile, asoController.importBaselineMetrics);
		// ASO AI 洞察
		router.post('/aso/ai/daily-insight', ...auth, requirePermission('ai.use'), asoAiController.dailyInsight);
		// ASO daily import template download (XLSX)
		router.get('/aso/template/daily-import', ...auth, requirePermission('aso.write'), async (req, res) => {
		  const { xlsx } = require('../utils/safeExcel');
		  const headers = ['日期', '分类', '关键词', '关键词状态', '搜索指数', '流行度', '初始排名', '昨日量级', '今日计划量级', '实际完成量级', '昨日排名', '今日排名', '波动情况', '消耗金额', '分类榜排名'];
		  const example = ['2026-05-08', '品牌词', '英文口语', '权重较弱', '4605', '3', '', '50', '100', '120', '10', '5', '上升', '500', '3'];
		  const ws = xlsx.utils.aoa_to_sheet([headers, example]);
		  ws['!cols'] = headers.map(() => ({ wch: 14 }));
		  const wb = xlsx.utils.book_new();
		  xlsx.utils.book_append_sheet(wb, ws, 'ASO_Daily_Import_Template');
		  try {
		    const buf = await xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
		    res.setHeader('Content-Disposition', 'attachment; filename=ASO_Daily_Import_Template.xlsx');
		    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
		    res.send(buf);
		  } catch (err) {
		    // Express 4 不接管 async 抛错，这里不兜住就是整个进程退出
		    console.error('[ASO模板] 生成失败:', err.message);
		    res.status(500).json({ code: 500, message: '模板生成失败', data: null });
		  }
		});

router.get('/system/scheduled-runs', ...auth, requireAdmin, require('../controllers/scheduledRunController').list);
return router;
};
