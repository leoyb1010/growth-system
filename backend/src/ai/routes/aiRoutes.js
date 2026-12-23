/**
 * AI 路由
 */

const express = require('express');
const { authenticate, injectAccessContext, requirePermission, applyDataScope } = require('../../middleware/auth');
const aiController = require('../controllers/aiController');

const router = express.Router();

// 公共中间件：认证 + 上下文注入 + **数据范围**。
// applyDataScope 是 req.dataScope 在全仓唯一的赋值点。此前这里没挂它，
// 于是 aiController.validateAssignmentScope 里的 `if (!scope || scope.type === 'all') return null`
// 恒走第一分支——整段 self/department 归属校验是死代码，两个调用点永远返回 null。
// 后果：持 ai.use 的部门成员可以把风险挂进别部门的项目台账。
const auth = [authenticate, injectAccessContext, applyDataScope('project')];

// 所有 AI 接口需要 ai.use 权限（实际执行，非仅声明）
const aiPermission = requirePermission('ai.use');

// 输入校验中间件
const { validateAiRequest } = require('../../middleware/validateAiRequest');

// POST /api/ai/panel - 打开助手栏时获取结构化内容
router.post('/panel', ...auth, aiPermission, validateAiRequest('panel'), aiController.getPanel);

// POST /api/ai/analyze - 页面内快捷动作
router.post('/analyze', ...auth, aiPermission, validateAiRequest('analyze'), aiController.analyze);

// POST /api/ai/chat - 自由问答
router.post('/chat', ...auth, aiPermission, validateAiRequest('chat'), aiController.chat);

// POST /api/ai/briefing - 生成简报
router.post('/briefing', ...auth, aiPermission, validateAiRequest('briefing'), aiController.generateBriefing);

// POST /api/ai/weekly-operating-brief - 独立 AI 备会分析，不覆盖正式周报
router.post('/weekly-operating-brief', ...auth, aiPermission, aiController.generateWeeklyOperatingBrief);

// GET /api/ai/personal-digest - 我的 AI 提醒（内部展示，不发邮件）
router.get('/personal-digest', ...auth, aiPermission, aiController.getPersonalDigest);
// 已读回写（2026-10）：此前 is_read 永远 0，没有任何接口能改
router.post('/personal-digest/read-all', ...auth, aiPermission, aiController.markPersonalDigestRead);
router.post('/personal-digest/items/:id/read', ...auth, aiPermission, aiController.markPersonalDigestRead);

// GET /api/ai/badge-summary - 角标数据（轻量接口，无需严格校验）
router.get('/badge-summary', ...auth, aiPermission, aiController.getBadgeSummary);

// POST /api/ai/chat-stream - 流式自由问答（SSE）
router.post('/chat-stream', ...auth, aiPermission, validateAiRequest('chat-stream'), aiController.streamChat);

// 多轮会话（仅本人可见）
router.get('/conversations', ...auth, aiPermission, aiController.listConversations);
router.get('/conversations/:id/messages', ...auth, aiPermission, aiController.getConversationMessages);
router.delete('/conversations/:id', ...auth, aiPermission, aiController.deleteConversation);

// POST /api/ai/action - AI 可操作输出（白名单+审计）
router.post('/action', ...auth, aiPermission, validateAiRequest('action'), aiController.executeAction);

// POST /api/ai/materialize-actions - AI 建议一键生成行动项
// 这条会真的写 action_items，所以除了 ai.use 还必须要 action_item.create ——
// 否则「AI 面板一键加入」就成了绕过权限矩阵的旁路（部门成员与督导都被显式拒绝过写权限）。
router.post('/materialize-actions', ...auth, aiPermission, requirePermission('action_item.create'), aiController.materializeActions);

// POST /api/ai/materialize-risks - AI 识别风险一键加入台账（同上，写 risk_register）
router.post('/materialize-risks', ...auth, aiPermission, requirePermission('risk_register.create'), aiController.materializeRisks);

module.exports = router;
