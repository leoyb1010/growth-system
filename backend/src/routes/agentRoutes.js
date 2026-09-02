const express = require('express');
const { authenticate, injectAccessContext, requirePermission } = require('../middleware/auth');
const agentController = require('../controllers/agentController');

const router = express.Router();
const auth = [authenticate, injectAccessContext];

// 关于权限：这里的 agent.use 只表示「这个账号能不能使用 Agent 通道」，**不是**写权限。
// 真正的写权限（action_item.create / risk_register.create / project.quick_update）由
// agentExecutorService.assertOperationPermission 按 operation_type 校验，原因是
// /inbound 是公开端点（认证靠 agent_token，没有 req.access），requirePermission 中间件覆盖不到它，
// 只在 /drafts/:id/confirm 上挂中间件会漏掉另一条入口。改这里前先看那个函数的注释。

router.post('/bind/start', ...auth, requirePermission('agent.use'), agentController.startBind);
router.post('/bind/complete', agentController.completeBind);
router.post('/inbound', agentController.inbound);
router.post('/drafts/:id/confirm', ...auth, requirePermission('agent.use'), agentController.confirmDraft);
router.get('/requests', ...auth, requirePermission('agent.use'), agentController.listRequests);
router.get('/drafts', ...auth, requirePermission('agent.use'), agentController.listDrafts);
router.post('/drafts/:id/revert', ...auth, requirePermission('agent.use'), agentController.revert);
router.get('/identities', ...auth, requirePermission('agent.use'), agentController.listIdentities);
router.post('/identities/:id/disable', ...auth, requirePermission('agent.use'), agentController.disableIdentity);

module.exports = router;
