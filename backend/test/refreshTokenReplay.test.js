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

  // ② 真重放：清掉本进程的「刚刚轮转过」记忆后再出示，等价于窗口外的旧 token 被别人使用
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
