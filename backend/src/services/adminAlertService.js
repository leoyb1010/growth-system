/**
 * 管理员告警：把「静默失败」的致命事件（如 LLM 余额不足）主动推给管理员。
 * 复用现有的飞书自定义机器人 webhook（FEISHU_WEBHOOK_URL）。
 * - 节流：同一 key 最多每 30 分钟一条，避免高频失败刷屏。
 * - best-effort：发送失败只记日志，绝不抛出影响主流程。
 */
const axios = require('axios');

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

    if (!FEISHU_WEBHOOK_URL) {
      console.warn(`[管理员告警] 未配置 FEISHU_WEBHOOK_URL，仅记录日志：${title} — ${detail}`);
      return false;
    }
    await axios.post(
      FEISHU_WEBHOOK_URL,
      { msg_type: 'text', content: { text } },
      { timeout: 8000 }
    );
    return true;
  } catch (e) {
    console.error('[管理员告警] 发送失败(已忽略):', e.message);
    return false;
  }
}

module.exports = { notifyAdmin };
