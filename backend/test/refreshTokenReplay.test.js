/**
 * refresh token 重放检测 + 清理保留窗口（2026-09-02 第七轮审计 M-13）
 * ------------------------------------------------------------------
 * 旧行为：已撤销的 token 再次出示只 return null，同用户的其余令牌照常有效；
 * 而 cron 每天把所有已撤销行删光，注释声称的「保留 7 天供重放检测」从未成立。
 *
 * 现在锁死：
 *  1. 已撤销但未过期的 token 被再次出示 = 重放 → 撤销该用户整个令牌族；
 *  2. 多标签并发刷新（同一枚 token 短时间内被提交两次）不算重放，不能误杀；
 *  3. 每日清理不得按 revoked 直接删除，否则检测窗口恒为 0。
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { sequelize, User, RefreshToken } = require('../src/models');
const refreshTokenService = require('../src/services/refreshTokenService');

test('M-13 已撤销未过期的 token 被重放时撤销整个令牌族', async () => {
  await sequelize.sync();
  const user = await User.create({
    username: 'replay_probe', name: '重放测试', role: 'dept_staff',
    password_hash: 'x'.repeat(20), status: 'active',
  });

  const token = await refreshTokenService.generateRefreshToken(user);
  // 另一台设备的令牌：重放发生后它也必须被一起撤销（令牌族整体作废）
  await refreshTokenService.generateRefreshToken(user);

  const rotated = await refreshTokenService.verifyAndRotateRefreshToken(token);
  assert.ok(rotated && rotated.refreshToken, '首次轮转应当成功');

  // ① 并发竞态：宽限窗口内再次出现同一枚 token（多标签同时刷新），只失败不烧令牌族
  const race = await refreshTokenService.verifyAndRotateRefreshToken(token);
  assert.equal(race, null);
  const aliveAfterRace = await RefreshToken.count({ where: { user_id: user.id, revoked: false } });
  assert.equal(aliveAfterRace, 2, '并发刷新不得连累其他有效令牌');

  // ② 真重放：光清内存记忆**不够**了 —— 复审 S-A 之后，落库的 revoked_at 会接住
  //    「刚轮转完就重试」这种情形（那是发版重启的正常现象，不是攻击）。
  //    要构造真正的旧票重放，必须把撤销时刻推到宽限窗口之外。
  //    这不是放宽判据：窗口外照样烧整个令牌族，下面的断言没改。
  const hashedToken = require('node:crypto').createHash('sha256').update(token).digest('hex');
  await RefreshToken.update(
    { revoked_at: new Date(Date.now() - refreshTokenService.__private.ROTATION_GRACE_MS - 60 * 1000) },
    { where: { token: hashedToken } },
  );
  refreshTokenService.__private.recentlyRotated.clear();
  const replay = await refreshTokenService.verifyAndRotateRefreshToken(token);
  assert.equal(replay, null);
  const aliveAfterReplay = await RefreshToken.count({ where: { user_id: user.id, revoked: false } });
  assert.equal(aliveAfterReplay, 0, '重放必须撤销该用户全部 refresh token');
});

test('M-13 过期的 token 只是刷新失败，不触发令牌族撤销', async () => {
  await sequelize.sync();
  const user = await User.create({
    username: 'expired_probe', name: '过期测试', role: 'dept_staff',
    password_hash: 'x'.repeat(20), status: 'active',
  });

  const expiredToken = 'expired_raw_token_value';
  await RefreshToken.create({
    user_id: user.id,
    token: refreshTokenService.hashToken(expiredToken),
    expires_at: new Date(Date.now() - 60 * 1000),
    revoked: true,
  });
  const alive = await refreshTokenService.generateRefreshToken(user);
  assert.ok(alive);

  const result = await refreshTokenService.verifyAndRotateRefreshToken(expiredToken);
  assert.equal(result, null);
  const stillAlive = await RefreshToken.count({ where: { user_id: user.id, revoked: false } });
  assert.equal(stillAlive, 1, '过期票据不是重放，不该把用户全端踢下线');
});

test('M-13 每日清理必须保留「已撤销但未过期」的行，检测窗口才存在', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../src/services/cronService.js'), 'utf8');
  const start = src.indexOf('stats.refresh_tokens');
  const end = src.indexOf('stats.ai_result_cache');
  assert.ok(start > 0 && end > start, '未找到 refresh_tokens 清理语句');
  const block = src.slice(start, end);

  assert.match(block, /expires_at/);
  assert.doesNotMatch(block, /revoked:\s*true/, 'cron 不得再按 revoked 直接删除，否则重放检测证据当天就没了');
});

/**
 * S-A（2026-09-02 复审）：宽限窗口必须跨进程重启依然成立。
 *
 * 复审实测指出的场景：生产发版是 pm2 delete + start，进程内的 recentlyRotated
 * 会被清零。客户端 refresh 成功但响应在重启中丢失、拿同一枚 token 重试时，
 * 旧实现查不到「刚轮转过」，判成重放并撤销该用户全部设备的会话 ——
 * 也就是说这次安全加固会在它自己上线那一刻先伤一批人。
 *
 * 这里用「清空内存记忆」模拟重启，断言落库的 revoked_at 接住了它。
 */
test('S-A 进程重启清空内存记忆后，宽限窗口内的并发轮转仍不得被判为重放', async () => {
  await sequelize.sync();
  const user = await User.create({
    username: 'restart_probe', name: '重启宽限测试', role: 'dept_staff',
    password_hash: 'x'.repeat(20), status: 'active',
  });

  const token = await refreshTokenService.generateRefreshToken(user);
  await refreshTokenService.generateRefreshToken(user); // 另一台设备

  const rotated = await refreshTokenService.verifyAndRotateRefreshToken(token);
  assert.ok(rotated && rotated.refreshToken, '首次轮转应当成功');

  // 撤销时刻必须落库，否则重启后无从判断
  const hashed = require('node:crypto').createHash('sha256').update(token).digest('hex');
  const row = await RefreshToken.findOne({ where: { token: hashed } });
  assert.ok(row, '轮转掉的行应当仍在（供重放检测）');
  assert.ok(row.revoked, '应已标记撤销');
  assert.ok(row.revoked_at, 'revoked_at 必须落库，这是跨重启宽限的唯一依据');

  // 模拟重启：进程内记忆清零
  refreshTokenService.__private.recentlyRotated.clear();
  assert.equal(
    refreshTokenService.__private.isConcurrentRotation(hashed), false,
    '内存已清空，进程内判定必然失效——这正是 S-A 的触发条件',
  );
  // 落库的 revoked_at 必须接住
  assert.equal(
    refreshTokenService.__private.isRecentlyRevoked(row), true,
    'revoked_at 在宽限窗口内，应判为并发轮转而非重放',
  );

  const retry = await refreshTokenService.verifyAndRotateRefreshToken(token);
  assert.equal(retry, null, '重试仍应失败（这枚票确实已作废）');

  // 关键断言：另一台设备的会话不能被误杀
  const alive = await RefreshToken.count({ where: { user_id: user.id, revoked: false } });
  assert.ok(alive >= 1, `重启后的并发重试不得撤销令牌族，当前存活 ${alive} 枚`);
});

test('S-A 宽限窗口之外的已撤销 token 仍按重放处理（别把安全性一起改没了）', async () => {
  await sequelize.sync();
  const user = await User.create({
    username: 'replay_still_works', name: '窗口外重放', role: 'dept_staff',
    password_hash: 'x'.repeat(20), status: 'active',
  });

  const token = await refreshTokenService.generateRefreshToken(user);
  await refreshTokenService.generateRefreshToken(user);
  await refreshTokenService.verifyAndRotateRefreshToken(token);

  const hashed = require('node:crypto').createHash('sha256').update(token).digest('hex');
  // 把撤销时刻推到宽限窗口之外，并清掉内存记忆 = 真正的「旧票再来」
  const past = new Date(Date.now() - refreshTokenService.__private.ROTATION_GRACE_MS - 60 * 1000);
  await RefreshToken.update({ revoked_at: past }, { where: { token: hashed } });
  refreshTokenService.__private.recentlyRotated.clear();

  const replay = await refreshTokenService.verifyAndRotateRefreshToken(token);
  assert.equal(replay, null);

  const alive = await RefreshToken.count({ where: { user_id: user.id, revoked: false } });
  assert.equal(alive, 0, '窗口外重放必须撤销整个令牌族');
});

/**
 * v1.101.0（2026-09-23）：只有「轮转掉的票」再次出现才判重放。
 *
 * 生产日志 9/10–9/21 共 8 条 `[SECURITY] refresh token 重放`、涉及 4 人。复现序列：
 *   设备 A 登出（撤销该用户全部令牌，含设备 B 的）→ A 重新登录拿到新票 →
 *   B 稍后拿自己那枚「被登出连带撤销」的票来刷新 → 旧判据不看撤销原因，判重放 →
 *   再撤一遍全部令牌，把 A 刚登上的会话也踢下线。
 * B 那枚票从没被轮转过，它再出现不是「被盗旧票」的信号，只是一台滞留设备。
 */
test('v1.101 登出连带撤销的票被另一台设备滞留出示：只让它失败，不得踢掉刚重新登录的设备', async () => {
  await sequelize.sync();
  const user = await User.create({
    username: 'logout_relogin_probe', name: '登出重登测试', role: 'dept_staff',
    password_hash: 'x'.repeat(20), status: 'active',
  });

  await refreshTokenService.generateRefreshToken(user);                 // 设备 A
  const deviceB = await refreshTokenService.generateRefreshToken(user); // 设备 B

  await refreshTokenService.revokeAllUserTokens(user.id, 'logout');     // A 登出
  const relogin = await refreshTokenService.generateRefreshToken(user); // A 重新登录
  assert.ok(relogin);

  // B 的票撤销于宽限窗口之外、且尚未自然过期 —— 旧判据正是在这里误判
  const hashedB = refreshTokenService.hashToken(deviceB);
  const past = new Date(Date.now() - refreshTokenService.__private.ROTATION_GRACE_MS - 60 * 1000);
  await RefreshToken.update({ revoked_at: past }, { where: { token: hashedB } });
  refreshTokenService.__private.recentlyRotated.clear();

  const rowB = await RefreshToken.findOne({ where: { token: hashedB } });
  assert.equal(rowB.revoke_reason, 'logout', '登出撤销必须落原因，否则无从区分');

  const result = await refreshTokenService.verifyAndRotateRefreshToken(deviceB);
  assert.equal(result, null, 'B 的旧票照样刷新失败（它确实已作废）');

  const alive = await RefreshToken.count({ where: { user_id: user.id, revoked: false } });
  assert.equal(alive, 1, 'A 刚重新登录的会话不得被连带撤销');
  const newest = await RefreshToken.findOne({ where: { token: refreshTokenService.hashToken(relogin) } });
  assert.equal(newest.revoked, false);
});

test('v1.101 改密 / 禁用 / 存量无原因的已撤销票再出现，都不烧令牌族；轮转掉的票仍按重放处理', async () => {
  await sequelize.sync();
  const { isRotationRevoked } = refreshTokenService.__private;
  assert.equal(isRotationRevoked({ revoke_reason: 'rotated' }), true);
  for (const reason of ['logout', 'password', 'disabled', 'expired', 'replay', null, undefined]) {
    assert.equal(isRotationRevoked({ revoke_reason: reason }), false, `原因 ${reason} 不是重放信号`);
  }

  const user = await User.create({
    username: 'legacy_null_reason_probe', name: '存量行测试', role: 'dept_staff',
    password_hash: 'x'.repeat(20), status: 'active',
  });
  // 迁移 016 之前撤销的存量行：revoke_reason 为 NULL
  const legacy = 'legacy_revoked_raw_token';
  await RefreshToken.create({
    user_id: user.id,
    token: refreshTokenService.hashToken(legacy),
    expires_at: new Date(Date.now() + 3 * 24 * 3600 * 1000),
    revoked: true,
    revoked_at: new Date(Date.now() - 3600 * 1000),
  });
  await refreshTokenService.generateRefreshToken(user);
  assert.equal(await refreshTokenService.verifyAndRotateRefreshToken(legacy), null);
  assert.equal(await RefreshToken.count({ where: { user_id: user.id, revoked: false } }), 1,
    '原因未知的存量行按保守口径处理：不把人全端踢下线');

  // 轮转路径落 rotated，并且窗口外重放照样烧族（安全性不退化）
  const t = await refreshTokenService.generateRefreshToken(user);
  const r = await refreshTokenService.verifyAndRotateRefreshToken(t);
  assert.ok(r && r.refreshToken);
  const rotatedRow = await RefreshToken.findOne({ where: { token: refreshTokenService.hashToken(t) } });
  assert.equal(rotatedRow.revoke_reason, 'rotated');
  await RefreshToken.update(
    { revoked_at: new Date(Date.now() - refreshTokenService.__private.ROTATION_GRACE_MS - 60 * 1000) },
    { where: { id: rotatedRow.id } },
  );
  refreshTokenService.__private.recentlyRotated.clear();
  assert.equal(await refreshTokenService.verifyAndRotateRefreshToken(t), null);
  assert.equal(await RefreshToken.count({ where: { user_id: user.id, revoked: false } }), 0);
  const replayMarked = await RefreshToken.count({ where: { user_id: user.id, revoke_reason: 'replay' } });
  assert.ok(replayMarked >= 1, '重放处置撤销的令牌应标 replay');
});

test('v1.101 所有整族撤销入口都显式写明原因（新增入口不许默默落成 logout）', () => {
  const read = (p) => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8');
  const sources = ['src/controllers/authController.js', 'src/controllers/userController.js', 'src/services/refreshTokenService.js'];
  for (const file of sources) {
    const calls = read(file).match(/revokeAllUserTokens\(([^)]*)\)/g) || [];
    for (const call of calls) {
      if (/async function|function revokeAllUserTokens/.test(call)) continue;
      if (/revokeAllUserTokens\(userId, reason = 'logout'\)/.test(call)) continue;
      assert.match(call, /,\s*'(logout|password|disabled|replay)'\s*\)$/, `${file}: ${call} 缺撤销原因`);
    }
  }
});
