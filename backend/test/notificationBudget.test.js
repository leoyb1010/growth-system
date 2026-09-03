/**
 * 通知预算测试：每人每天最多「一封邮件 + 一条 POPO」
 * ------------------------------------------------------------------
 * 2026-08-18 早晨管理者收到 14 条站内 + 多封邮件/POPO：预测告警逐条实时外发 × 两个账号 × 三通道。
 * 锁死：
 *  1. notify() 支持 channels 白名单，未列出的通道一律不发；
 *  2. 预测告警实时路径只允许站内；
 *  3. 预测周报不再单独 POPO 广播。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '../src/services', f), 'utf8');

test('notify() 具备通道白名单，且四条外发通道都受其约束', () => {
  const src = read('notificationService.js');
  assert.ok(/const allow = \(ch\) =>/.test(src), '应有 allow(ch) 白名单判定');
  // 外发三通道走 allowOut = 白名单 ∧ 非 AUDIT_MODE（隔离验收兜底），比裸 allow 更严；站内不受 AUDIT_MODE 影响
  assert.ok(/const allowOut = \(ch\) => !audit && allow\(ch\)/.test(src), '外发通道应叠加 AUDIT_MODE 兜底');
  assert.ok(/allowOut\('push'\)/.test(src), 'push 通道应受白名单约束');
  assert.ok(/allowOut\('popo'\)/.test(src), 'popo 通道应受白名单约束');
  assert.ok(/allowOut\('email'\)/.test(src), 'email 通道应受白名单约束');
});

test('预测告警实时只落站内，不再逐条外发', () => {
  const src = read('forecastAlertService.js');
  // 锚定完整签名：只写 'async function notifyEvent' 会被同前缀的新函数
  // （如 notifyEventsGrouped）抢先命中，切出来的片段里没有 channels 行，
  // 守卫会在「其实没问题」的改动上误红（2026-09-03 踩过一次）。
  const at = src.indexOf('async function notifyEvent(evt');
  assert.ok(at >= 0, '找不到 notifyEvent(evt 定义');
  const seg = src.slice(at, at + 1200);
  assert.ok(/channels:\s*\['inapp'\]/.test(seg), 'notifyEvent 必须限制为 inapp');
});

test('预测周报不再单独 POPO 广播（并入周一日报）', () => {
  const src = read('forecastDigestService.js');
  const seg = src.slice(src.indexOf('async function sendWeeklyDigest'));
  assert.ok(!/notifyAdmin\(/.test(seg), '周报发送路径不得再调用 notifyAdmin 做 IM 广播');
  assert.ok(/channels:\s*\['inapp',\s*'email'\]/.test(seg), '周报应限制为 站内+邮件');
});

test('工作日报按「人」去重外发：同一个人多个账号只外发一次', () => {
  const src = read('workReminderService.js');
  const seg = src.slice(src.indexOf('async function pushDailyWorkReminders'));
  assert.ok(/sentPerson/.test(seg) && /personKey/.test(seg), '应按人去重');
  assert.ok(/channels:\s*externalAllowed\s*\?\s*undefined\s*:\s*\['inapp'\]/.test(seg), '第二个账号只落站内');
});

test('工作日报包含当日预测告警块，且按指标去重', () => {
  const src = read('workReminderService.js');
  assert.ok(/async function forecastAlertsBlock/.test(src));
  const seg = src.slice(src.indexOf('async function forecastAlertsBlock'), src.indexOf('async function buildDailyReport'));
  assert.ok(/byInd\.set\(a\.indicator/.test(seg), '应按指标去重');
});
