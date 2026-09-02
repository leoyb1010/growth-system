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
