/**
 * POPO 双向查询。POPO_INTERACTIVE_MODE=webhook（默认）|websocket|both。
 * 回调配置为 HTTPS 站点的 /api/popo/webhook，POPO_WEBHOOK_TOKEN 必填。
 * signature/msg_signature = SHA1(字典序拼接 token、timestamp、nonce、encrypt 或原始 JSON)。
 * POPO_AES_KEY 可选，43 位不带等号的 Base64，AES-256-CBC，IV 为密钥前 16 字节。
 * APP_PUBLIC_URL 可选，管理员状态页据此展示 HTTPS 回调地址。
 * 两种模式均用既有 POPO_APP_KEY / POPO_APP_SECRET 回复，AUDIT_MODE=1 禁止外发。
 * 群聊默认仅提示私聊。POPO_GROUP_READERS 可按已审批群和查询人授权，例如
 * {"sessionId":["alice@example.org"]}，配置前应确认群成员都可见该用户范围内的数据。
 * 不记录请求正文、令牌、邮箱或会话 ID。每次查询都重新读账号状态与权限。
 */
const { Op, fn, col, where } = require('sequelize');
const { User } = require('../models');
const { injectAccessContext } = require('../middleware/auth');
const incoming = require('./popoIncoming');
const popo = require('./popoService');
const { query, allowed, permissionDenied } = require('./popoBotQueries');

const HELP = [
  '【增长业务助手】',
  '看大盘　当季 GMV、净利润与时间进度',
  '今日待办　谁没更新 / 风险项目 / 阻塞项目',
  '查项目 Echo　查看进度、下一步和更新时间',
  '昨日 CPS　实收、新签、续费、退款和渠道预警',
  'ASO 数据　最近到榜率、量级与关键词排名',
  '全年预测　预计收官与预测告警',
  '最新周报　本期周期与经营摘要',
  '', '也可以直接提问，例如「本周有哪些工作值得优先推进？」',
  '仅展示你的账号有权查看的数据。',
].join('\n');

const recent = new Map();
const aiRequests = new Map();
const senderRequests = new Map();

function claimRateWindow(bucket, key, limit, now = Date.now()) {
  for (const [k, win] of bucket) {
    if (win.expires > now) break;
    bucket.delete(k);
  }
  const window = bucket.get(key);
  if (!window || window.expires <= now) {
    if (bucket.size >= 5000) bucket.delete(bucket.keys().next().value);
    bucket.set(key, { expires: now + 60000, count: 1 });
    return true;
  }
  return ++window.count <= limit;
}

// 与站内问答同为每分钟 20 次。按系统账号计数，群聊和两条接入通道共享额度。
function claimAiRequest(userId) {
  return claimRateWindow(aiRequests, userId, 20);
}

// 单发送者总限流（每分钟 60 次），同时覆盖 Webhook 与 WebSocket 通道及所有快捷指令。
function claimSenderRequest(email) {
  return claimRateWindow(senderRequests, String(email || '').toLowerCase(), 60);
}

const TTL = 10 * 60 * 1000;
const counters = { received: 0, duplicates: 0, sent: 0, failed: 0, queryErrors: 0, lastReceivedAt: null, lastSentAt: null };

function claim(id, now = Date.now()) {
  for (const [key, expiry] of recent) {
    if (expiry > now) break;
    recent.delete(key);
  }
  if (recent.has(id)) return false;
  if (recent.size >= 10000) recent.delete(recent.keys().next().value);
  recent.set(id, now + TTL);
  return true;
}

function plainText(value) {
  const text = String(value || '').replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s*[-*]\s+/gm, '· ').replace(/^\s*#+\s*/gm, '')
    .replace(/\*+|#{2,}|`+|__|~~/g, '').replace(/\n{3,}/g, '\n\n').trim();
  return text.length <= 3000 ? text : text.slice(0, 2999).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

function route(text) {
  const compact = text.replace(/\s+/g, '').toLowerCase();
  if (/^(帮助|指令|菜单|help|[?？])$/.test(compact)) return { name: 'help' };
  const project = text.match(/^(?:查(?:询)?项目|项目)\s*[:：]?\s*(.+)$/i);
  if (project && !/^项目(风险|阻塞|待办|未更新)$/.test(compact)) return { name: 'projects', keyword: project[1].trim() };
  if (/周报/.test(compact)) return { name: 'weekly' };
  if (/预测|预计收官|全年收官/.test(compact)) return { name: 'forecast' };
  if (/cps|连包|昨日实收|渠道预警/.test(compact)) return { name: 'cps' };
  if (/aso|关键词|到榜/.test(compact)) return { name: 'aso' };
  if (/大盘|gmv|利润|本季(?:度)?(?:进度|业绩)|当季进度/.test(compact)) return { name: 'overview' };
  if (/阻塞|卡住/.test(compact)) return { name: 'projects', filter: 'blocked' };
  if (/风险|需关注/.test(compact)) return { name: 'projects', filter: 'risk' };
  if (/(?:待|未|没|没有)更新/.test(compact)) return { name: 'projects', filter: 'stale' };
  if (/待办/.test(compact)) return { name: 'projects' };
  return { name: 'ask' };
}

async function identity(email) {
  const matches = await User.findAll({
    where: { status: 'active', [Op.and]: [where(fn('LOWER', col('email')), email.toLowerCase())] },
    attributes: ['id', 'name', 'username', 'role', 'dept_id', 'status', 'must_change_password',
      'cps_role', 'aso_role', 'cps_channel_id', 'cps_product_ids', 'cps_import_create_product'], raw: true, limit: 2,
  });
  if (matches.length !== 1) return null;
  return matches[0];
}

async function ask(req, text, message = {}) {
  const { userId, role, deptId, dataScopeType, dataScopeValue, permissions,
    cpsDataScopeType, cpsDataScopeValue, cpsProductIds, cpsCountOnly, cpsProductScopeInvalid } = req.access;
  const has = permission => permissions.includes(permission);
  const { validateAiRequest } = require('../middleware/validateAiRequest');
  if (!await allowed({ body: { query: text } }, validateAiRequest('chat'))) return '请将问题控制在 2000 字以内。';
  if (has('ai.use') && !claimAiRequest(userId)) return '问答请求过于频繁，请一分钟后再试。快捷查询仍可使用。';
  // 通用 AI 会加载项目、KPI 和业绩。单独授权 CPS / ASO 的账号即使有 ai.use 也不得进入该上下文。
  if (['ai.use', 'dashboard.read', 'project.read', 'kpi.read', 'performance.read'].every(has)) {
    // 优先走 AI 助理 2.0（只读工具 + 多轮会话）；不可用或失败再回落旧单轮链路
    try {
      const reply = await require('../ai/services/aiPopoChatService').ask(req, text, message);
      if (reply) return reply;
    } catch (_) { /* 回落旧链路 */ }
    try {
      const result = await require('../ai/services/aiOrchestrator').handleChat({
        query: text, currentPage: 'dashboard', currentObject: {},
        // 权限清单必须带上：aiContextService 按它判断能不能读，缺了就默认拒绝
        currentUser: {
          id: userId, role, deptId, dataScopeType, dataScopeValue, permissions,
          cpsDataScopeType, cpsDataScopeValue, cpsProductIds, cpsCountOnly, cpsProductScopeInvalid,
        },
      });
      if (result?.answer && !result.isMock) return result.answer;
    } catch (_) { /* 只降级到已授权的真实数据 */ }
  }
  const name = has('project.read') && /工作|推进|项目|进展/.test(text) ? 'projects'
    : has('dashboard.read') ? 'overview' : has('cps.read') ? 'cps' : has('aso.read') ? 'aso' : null;
  if (!name) return permissionDenied;
  const summary = await query(req, { name });
  if (summary === permissionDenied) return summary;
  if (has('ai.use') && ['aso', 'cps'].includes(name)) {
    // 专项角色只有当前已脱敏的快捷摘要，不能加载 dashboard 问答的全局项目上下文。
    const llm = require('../ai/services/aiLLMProvider');
    const { safe, isSuspicious } = require('../ai/utils/promptSecurity').sanitizeUserInput(text);
    if (!isSuspicious && llm.isAvailable()) {
      try {
        const answer = await llm.chatText({ taskType: 'free_ask', userId,
          systemPrompt: '仅根据提供的业务摘要回答问题。没有数据时明确说明，不得推断其他账号信息。直接输出简短纯文本。',
          userPrompt: '可见摘要\n' + summary + '\n问题\n' + safe });
        if (answer) return require('../ai/utils/numberGrounding').verifiedAnswer(answer, summary);
      } catch (_) { /* 供应商不可用时返回同一摘要 */ }
    }
  }
  return '暂时无法使用自由问答，以下为可见数据摘要。\n\n' + summary + '\n\n发送「帮助」查看快捷指令。';
}

function groupApproved(raw, session, email) {
  try {
    const readers = JSON.parse(raw)?.[session];
    return Array.isArray(readers) && readers.some(s => typeof s === 'string' && s.toLowerCase() === email.toLowerCase());
  } catch (_) { return false; }
}

async function answer(message, cfg) {
  const intent = route(message.text);
  if (intent.name === 'help') return HELP;
  if (message.chatType === 'group' && !groupApproved(cfg.groups, message.receiver, message.senderEmail)) {
    return '此群尚未授权展示你的业务数据，请私聊机器人查询。';
  }
  const user = await identity(message.senderEmail);
  if (!user) return '该邮箱尚未唯一绑定启用中的系统账号，请联系管理员核对邮箱与账号状态。';
  if (user.must_change_password) return '请先登录系统修改初始密码，再使用机器人查询。';
  const req = { user, path: '/popo/interactive' };
  if (!await allowed(req, injectAccessContext)) return permissionDenied;
  return intent.name === 'ask' ? ask(req, message.text, message) : query(req, intent);
}

async function handleIncomingMessage({ senderEmail, receiver, chatType = 'private', text, messageId, _parsed = false }) {
  const cfg = incoming.config();
  if (cfg.audit) return { skipped: true, reason: 'audit' };
  // 私聊收件人只能取认证事件的发件人，拒绝任意指定回信地址。
  const message = incoming.parseEvent({ senderEmail, chatType, sessionId: receiver, text, messageId, _parsed });
  if (!message?.text) return { skipped: true, reason: 'invalid' };
  counters.received++;
  counters.lastReceivedAt = new Date().toISOString();
  if (!claim(message.messageId)) {
    counters.duplicates++;
    return { skipped: true, reason: 'duplicate' };
  }
  if (!claimSenderRequest(message.senderEmail)) {
    return { skipped: true, reason: 'rate_limited' };
  }
  let content;
  try {
    content = plainText(await answer(message, cfg));
  } catch (err) {
    counters.queryErrors++;
    content = err.scopeError ? permissionDenied : '暂时无法读取数据，请稍后重试或发送「帮助」。';
  }
  const result = await popo.sendTextSafe({
    receiver: message.receiver, content,
    policy: { kind: 'interactive_reply', key: message.messageId, target: message.receiver },
  });
  if (result.ok) {
    counters.sent++;
    counters.lastSentAt = new Date().toISOString();
  } else counters.failed++;
  return result;
}

module.exports = { handleIncomingMessage, stats: () => ({ ...counters }), _internal: { route, plainText, claim } };
