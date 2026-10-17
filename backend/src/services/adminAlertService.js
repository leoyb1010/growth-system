/**
 * 管理员告警：把「静默失败」的致命事件（如 LLM 余额不足、周报 cron 失败）主动推给管理员。
 * 通道：POPO 机器人（主，办公 IM；POPO_ADMIN_RECEIVER=群 sessionId 或管理员邮箱）
 *      + 飞书自定义机器人 webhook（兜底，FEISHU_WEBHOOK_URL，配了才走）。
 * - 节流：同一 key 最多每 30 分钟一条，避免高频失败刷屏（两通道共享同一节流窗口）。
 *   2026-10 起节流戳落库（notification_deliveries，category=throttle:admin），pm2 重启后
 *   不再把刚报过的故障再报一遍；数据库不可用时退回进程内节流（见 notificationThrottle）。
 * - best-effort：发送失败只记日志，绝不抛出影响主流程。
 */
const axios = require('axios');
const popoService = require('./popoService');

const FEISHU_WEBHOOK_URL = process.env.FEISHU_WEBHOOK_URL || '';
const ALERT_THROTTLE_MS = 30 * 60 * 1000; // 每种告警最多 30 分钟一条
const ALERT_RETRY_MS = 5 * 60 * 1000;     // 外发失败时的退避，远短于成功后的节流
const throttle = require('./notificationThrottle').createThrottle('admin');

async function notifyAdmin(key, title, detail) {
  // 隔离验收兜底：只记日志，不外发（cron 不注册 + mkenv 不带凭证是前两道，这是最后一道）
  if (process.env.AUDIT_MODE === '1') {
    console.log(`[隔离验收] 管理员告警仅记录不外发: ${key} · ${title}`);
    return false;
  }
  let claimed = false;
  try {
    // 先占坑防止并发重复发送；发送失败会在下面回退成 5 分钟退避。
    // 不能「失败也占满 30 分钟」：告警发不出去的那一刻往往正是最需要它的时候。
    if (!(await throttle.claim(key, ALERT_THROTTLE_MS))) return false; // 节流窗口内，跳过
    claimed = true;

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
      // 回退节流戳：5 分钟后允许重试，而不是白白静默半小时
      await throttle.setWindow(key, ALERT_RETRY_MS, 'failed');
    } else {
      await throttle.markSent(key);
    }
    return sent;
  } catch (e) {
    console.error('[管理员告警] 发送失败(已忽略):', e.message);
    if (claimed) await throttle.setWindow(key, ALERT_RETRY_MS, 'failed').catch(() => {});
    return false;
  }
}

module.exports = { notifyAdmin, _internal: { throttle, ALERT_THROTTLE_MS, ALERT_RETRY_MS } };
