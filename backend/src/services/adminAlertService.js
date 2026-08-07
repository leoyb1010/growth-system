/**
 * 管理员告警：把「静默失败」的致命事件（如 LLM 余额不足、周报 cron 失败）主动推给管理员。
 * 通道：POPO 机器人（主，办公 IM；POPO_ADMIN_RECEIVER=群 sessionId 或管理员邮箱）
 *      + 飞书自定义机器人 webhook（兜底，FEISHU_WEBHOOK_URL，配了才走）。
 * - 节流：同一 key 最多每 30 分钟一条，避免高频失败刷屏（两通道共享同一节流窗口）。
 * - best-effort：发送失败只记日志，绝不抛出影响主流程。
 */
const axios = require('axios');
const popoService = require('./popoService');

const FEISHU_WEBHOOK_URL = process.env.FEISHU_WEBHOOK_URL || '';
const ALERT_THROTTLE_MS = 30 * 60 * 1000; // 每种告警最多 30 分钟一条
const lastSentAt = new Map();

async function notifyAdmin(key, title, detail) {
  try {
    const now = Date.now();
    const last = lastSentAt.get(key) || 0;
    if (now - last < ALERT_THROTTLE_MS) return false; // 节流窗口内，跳过
    lastSentAt.set(key, now);

    const stamp = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
    const text = `【增长系统告警】${title}\n${detail}\n时间：${stamp}`;

    let sent = false;

    // 1) POPO（主通道）
    const popoRes = await popoService.sendToAdmin(`增长系统告警：${title}`, `${detail}\n时间：${stamp}`);
    if (popoRes.ok) sent = true;

    // 2) 飞书 webhook（兜底，配了才走）
    if (FEISHU_WEBHOOK_URL) {
      try {
        await axios.post(
          FEISHU_WEBHOOK_URL,
          { msg_type: 'text', content: { text } },
          { timeout: 8000 }
        );
        sent = true;
      } catch (e) {
        console.error('[管理员告警] 飞书发送失败(已忽略):', e.message);
      }
    }

    if (!sent) {
      console.warn(`[管理员告警] POPO/飞书均未配置或发送失败，仅记录日志：${title} — ${detail}`);
    }
    return sent;
  } catch (e) {
    console.error('[管理员告警] 发送失败(已忽略):', e.message);
    return false;
  }
}

module.exports = { notifyAdmin };
