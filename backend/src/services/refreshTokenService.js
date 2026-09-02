const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { RefreshToken, sequelize } = require('../models');
const { JWT_SECRET } = require('../utils/jwt');
const ACCESS_EXPIRES_IN = process.env.JWT_ACCESS_EXPIRES_IN || '15m';
const REFRESH_EXPIRES_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// 互斥锁：防止同一用户的 refresh token 并发轮转竞态
const refreshLocks = new Map();
function acquireRefreshLock(userId) {
  if (refreshLocks.has(userId)) return { promise: refreshLocks.get(userId), release: () => {} };
  let release;
  const lock = new Promise(resolve => { release = resolve; });
  refreshLocks.set(userId, lock);
  return { promise: lock, release: () => { refreshLocks.delete(userId); release(); } };
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// ==================== refresh token 重放检测（2026-09-02 审计 M-13） ====================
// 一枚已经轮转掉（revoked）但尚未自然过期的 token 又被出示，只有两种可能：
//   a) 它被别人拿到了（旧 token 泄露 → 重放）；
//   b) 同一个客户端把同一枚 token 并发提交了两次（多标签/双端同时刷新的正常竞态）。
// 旧实现对两者一视同仁地 return null：攻击者手上的整个令牌族照样活着，下一枚接着用。
// 现在按 OAuth refresh-token-rotation 的惯例处理 (a)：撤销该用户的全部 refresh token，逼全端重登录。
//
// 区分 (a)(b) 需要「这一行是什么时候被撤销的」，但 refresh_tokens 表没有 revoked_at
// （models/index.js 里 updatedAt:false），所以用本进程的短期记忆兜：刚被我们自己轮转掉的 token
// 在宽限窗口内再次出现，判定为并发竞态，不烧令牌族。窗口外一律按重放处理。
const ROTATION_GRACE_MS = Number(process.env.REFRESH_ROTATION_GRACE_MS) || 30 * 1000;
const recentlyRotated = new Map(); // tokenHash → 宽限截止时间戳

function markRotated(tokenHash) {
  const now = Date.now();
  for (const [key, until] of recentlyRotated.entries()) {
    if (until <= now) recentlyRotated.delete(key); // 顺手清理，避免 Map 无限增长
  }
  recentlyRotated.set(tokenHash, now + ROTATION_GRACE_MS);
}

function isConcurrentRotation(tokenHash) {
  const until = recentlyRotated.get(tokenHash);
  if (!until) return false;
  if (until <= Date.now()) {
    recentlyRotated.delete(tokenHash);
    return false;
  }
  return true;
}

function getRoleLevel(role) {
  return (role === 'admin' || role === 'super_admin')
    ? 0
    : (role === 'dept_manager' || role === 'dept' || role === 'cps_admin')
      ? 1
      : 2;
}

function generateAccessToken(user) {
  return jwt.sign(
    {
      id: user.id,
      username: user.username,
      name: user.name,
      role: user.role,
      dept_id: user.dept_id,
      roleLevel: getRoleLevel(user.role),
      token_version: user.token_version || 0
    },
    JWT_SECRET,
    { expiresIn: ACCESS_EXPIRES_IN }
  );
}

async function generateRefreshToken(user) {
  const token = crypto.randomBytes(64).toString('hex');
  await RefreshToken.create({
    user_id: user.id,
    token: hashToken(token),
    expires_at: new Date(Date.now() + REFRESH_EXPIRES_MS),
    revoked: false
  });
  return token;
}

/**
 * 已撤销 token 被再次出示时的处置：撤销该用户的整个令牌族并留审计。
 * 只有「已撤销且尚未过期」才算重放——拿着自然过期的票来刷新是正常失败，不该把人全端踢下线。
 */
async function handleRefreshTokenReplay(stored) {
  try {
    // 该用户已经没有任何有效令牌了（登出 / 改密 / 被禁用之后的滞留请求）：
    // 没有「族」可烧，也不是攻击信号，按普通刷新失败处理即可，别刷审计噪音。
    // 注意 logout 与 changePassword 走的就是 revokeAllUserTokens，这种滞留请求很常见。
    const aliveCount = await RefreshToken.count({ where: { user_id: stored.user_id, revoked: false } });
    if (aliveCount === 0) return;

    await revokeAllUserTokens(stored.user_id);
    const { logAudit } = require('./auditLogService');
    await logAudit(
      'refresh_tokens', stored.id, 'update',
      { id: stored.user_id, name: 'system' },
      { revoked: true, replayed: false },
      { revoked: true, replayed: true, action_taken: 'revoke_all_user_tokens' }
    );
    console.error(`[SECURITY] refresh token 重放：user_id=${stored.user_id} token_id=${stored.id}，已撤销该用户全部 refresh token`);
  } catch (e) {
    // 处置失败也绝不能把重放当成功放过去：调用方拿到的仍是 null
    console.error('refresh token 重放处置失败:', e.message);
  }
}

async function verifyAndRotateRefreshToken(token) {
  const tokenHash = hashToken(token);
  // 先不带 revoked 条件地查：已撤销的行正是重放检测要看的证据。
  // 旧写法带了 `revoked: false`，命中不了就直接 return null，等于把证据当作「查无此票」丢掉。
  let stored = await RefreshToken.findOne({ where: { token: tokenHash } });
  if (!stored) {
    // Legacy compatibility: older rows stored refresh tokens in plaintext.
    stored = await RefreshToken.findOne({ where: { token } });
  }
  if (!stored) return null;

  if (stored.revoked) {
    const stillValid = new Date(stored.expires_at) >= new Date();
    if (stillValid && !isConcurrentRotation(tokenHash)) {
      await handleRefreshTokenReplay(stored);
    }
    return null;
  }

  if (new Date(stored.expires_at) < new Date()) {
    await stored.update({ revoked: true });
    return null;
  }

  // 并发安全：按 userId 加锁，防止同一用户并发刷新导致竞态
  const userId = stored.user_id;
  const existing = refreshLocks.get(userId);
  if (existing) {
    // 已有进行中的轮转：等它完成后「重试本请求」，而不是直接拒绝。
    // 直接 return null 会误杀「双端登录各自持有的另一枚有效 token」——
    // 前一个轮转只撤销了它自己那枚 token，本请求持有的 token 可能仍有效。
    await existing;
    return verifyAndRotateRefreshToken(token);
  }
  const lock = acquireRefreshLock(userId);
  try {
    // 重新查询本请求对应的那一行(按主键，兼容 hash / legacy 明文两种存储)：
    // 只有该行确实已被前一个并发请求轮转(revoked)时才拒绝。
    const recheck = await RefreshToken.findOne({ where: { id: stored.id, revoked: false } });
    if (!recheck) return null;
    if (new Date(recheck.expires_at) < new Date()) {
      await recheck.update({ revoked: true });
      return null;
    }

    const { User } = require('../models');
    const user = await User.findByPk(userId);
    if (!user || user.status !== 'active') return null;

    // 轮转：旧 token 失效，生成新的。用事务包住撤销与创建，
    // 避免中途抛错烧掉用户唯一有效的 refresh token。
    const newToken = crypto.randomBytes(64).toString('hex');
    await sequelize.transaction(async (t) => {
      await recheck.update({ revoked: true }, { transaction: t });
      await RefreshToken.create({
        user_id: user.id,
        token: hashToken(newToken),
        expires_at: new Date(Date.now() + REFRESH_EXPIRES_MS),
        revoked: false
      }, { transaction: t });
    });

    // 记下「这枚是我们自己刚轮转掉的」，供上面的重放判定区分并发竞态与真重放
    markRotated(tokenHash);

    return { user, refreshToken: newToken };
  } finally {
    lock.release();
  }
}

async function revokeAllUserTokens(userId) {
  await RefreshToken.update(
    { revoked: true },
    { where: { user_id: userId, revoked: false } }
  );
}

module.exports = {
  generateAccessToken,
  generateRefreshToken,
  verifyAndRotateRefreshToken,
  revokeAllUserTokens,
  hashToken,
  __private: { recentlyRotated, markRotated, isConcurrentRotation, ROTATION_GRACE_MS },
};
