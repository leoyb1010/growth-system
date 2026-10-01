const crypto = require('crypto');
const { AgentIdentity, User, Department } = require('../models');
const { ROLE_PERMISSIONS, ROLE_COMPAT } = require('../middleware/auth');

const bindCodes = new Map();

// ==================== Agent 链路的权限计算（单一出处） ====================
// 为什么需要它：/agent/inbound 是公开端点，认证靠 agent_token 而不是 JWT，请求上没有
// injectAccessContext 注入的 req.access，于是 requirePermission 这套中间件根本覆盖不到它。
// 结果整条 Agent 执行链此前只被 agent.use 挡了一道，而 agent.use 的语义是「能不能用 Agent 说话」，
// 不是「能不能写行动项 / 风险台账 / 改项目」——supervisor、cps_*、aso_* 全都持有 agent.use 却没有写权限
// （2026-09-02 审计 S-1）。这里把权限判定收敛成一个函数，让 Agent 侧和 HTTP 侧共用
// middleware/auth 的同一张角色矩阵，杜绝两边各自维护造成漂移。
function getAgentPermissions(user) {
  // 已经过 injectAccessContext 的调用方（如 /agent/drafts/:id/confirm）可以直接把算好的
  // permissions 传进来，优先采信，避免同一请求出现两套判定结果。
  if (Array.isArray(user?.permissions)) return user.permissions;
  const canonical = ROLE_COMPAT[user?.role] || user?.role;
  // 注：CPS/ASO 叠加权限(cps_role/aso_role)只会追加 cps.* / aso.* 权限点，
  // 不可能授予 action_item.create / risk_register.create / project.quick_update，
  // 所以这里不复制那两张叠加表——复制才会制造新的漂移点。
  return ROLE_PERMISSIONS[canonical] || [];
}

function agentHasPermission(user, permission) {
  return getAgentPermissions(user).includes(permission);
}

function minutes(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function makeCode() {
  return String(crypto.randomInt(100000, 999999));
}

function makeAgentToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function cleanupExpiredCodes() {
  const now = Date.now();
  for (const [code, item] of bindCodes.entries()) {
    if (item.expiresAt <= now) bindCodes.delete(code);
  }
}

function createBindCode(user) {
  cleanupExpiredCodes();
  let code;
  do { code = makeCode(); } while (bindCodes.has(code));
  const ttlMinutes = minutes('AGENT_BIND_CODE_TTL_MINUTES', 10);
  bindCodes.set(code, {
    userId: user.id,
    expiresAt: Date.now() + ttlMinutes * 60 * 1000,
  });
  return { code, expiresInMinutes: ttlMinutes };
}

async function completeBind({ code, provider, externalUserId, externalUsername }) {
  cleanupExpiredCodes();
  const item = bindCodes.get(String(code));
  if (!item) {
    throw new Error('绑定码无效或已过期');
  }

  // Consume synchronously before any await: two requests must never spend one authorization.
  // Failure is closed; generate a fresh code if the database or account check fails.
  bindCodes.delete(String(code));
  const user = await User.findByPk(item.userId);
  if (!user || user.status !== 'active' || user.must_change_password || !agentHasPermission(user, 'agent.use')) {
    throw new Error('绑定的系统账号不可用');
  }

  const agentToken = makeAgentToken();
  const [identity, created] = await AgentIdentity.findOrCreate({
    where: { provider, external_user_id: String(externalUserId) },
    defaults: {
      provider,
      external_user_id: String(externalUserId),
      external_username: externalUsername || null,
      user_id: user.id,
      status: 'active',
      agent_token_hash: hashToken(agentToken),
    }
  });

  if (!created) {
    // 已绑到别的系统账号且仍启用的外部身份不许被「改绑」（2026-09-11 审计 L-1）：
    // 外部 user_id 随消息明文流转，知道同事的 id 就能把对方的 agent_token 顶掉（对方静默失联）、
    // 并让之后该身份的输入落到自己名下。要换人，原账号先 disable 这条身份。
    if (identity.status === 'active' && Number(identity.user_id) !== Number(user.id)) {
      const err = new Error('该外部身份已绑定其他系统账号，请先在原账号停用后再绑定');
      err.status = 409;
      throw err;
    }
    const [updated] = await AgentIdentity.update({
      external_username: externalUsername || identity.external_username,
      user_id: user.id,
      status: 'active',
      agent_token_hash: hashToken(agentToken),
    }, { where: { id: identity.id, status: identity.status, user_id: identity.user_id, agent_token_hash: identity.agent_token_hash } });
    if (updated !== 1) throw new Error('该外部身份刚被其他请求修改，请重新生成绑定码');
    await identity.reload();
  }

  bindCodes.delete(String(code));
  return { identity, agentToken, user };
}

async function resolveIdentity({ provider, externalUserId, agentToken }) {
  const identity = await AgentIdentity.findOne({
    where: { provider, external_user_id: String(externalUserId), status: 'active' },
    include: [{ model: User, include: [{ model: Department, attributes: ['id', 'name'] }] }]
  });
  if (!identity) return null;
  // 失败关闭：没有 token hash 的绑定行一律拒绝（2026-09-02 审计 L-1）。
  // 旧写法是「hash 为空就跳过校验」——provider + external_user_id 随外部消息明文流转，
  // 任何拿到这两个值的人都能冒名调 /agent/inbound 写数据。历史脏行只能重新绑定，不能放行。
  if (!identity.agent_token_hash) return null;
  if (hashToken(agentToken || '') !== identity.agent_token_hash) {
    return null;
  }
  await identity.update({ last_used_at: new Date() });
  return identity;
}

module.exports = {
  createBindCode,
  completeBind,
  resolveIdentity,
  hashToken,
  getAgentPermissions,
  agentHasPermission,
};
