/**
 * POPO 机器人消息推送（网易 POPO 开放平台）
 * ------------------------------------------------------------------
 * 接口契约来自 moltbot-popo 2.1.13 的静态分析（对接文档 2026-08-07）：
 *   POST {base}/open-apis/robots/v1/token        {appKey, appSecret} → data.accessToken / accessExpiredAt(ms)
 *   POST {base}/open-apis/robots/v1/im/send-msg  头 Open-Access-Token；体 {receiver, msgType:'text', message:{content, atUids?, isAtAll?}}
 * receiver 规则：私聊=用户邮箱原文；群聊=群 sessionId（均不加 user:/group: 前缀）。
 *
 * 设计（与 apnsService/emailService 同模式）：
 *  - 凭证走 env（POPO_APP_KEY / POPO_APP_SECRET），未配置时 isConfigured()=false，全部优雅空跑；
 *  - Access Token 内存缓存，过期前 5 分钟刷新；并发刷新单飞（共享同一 Promise）；
 *  - 42001(Token过期)/40014(Token无效) 清缓存刷新后只重试一次；
 *  - 文本超 3000 字符自动截断（POPO 硬限制，65338 不可重试）；
 *  - 永不打印 appSecret / accessToken / 消息正文；日志只含掩码后的 receiver 与错误码。
 *
 * 已知风险（上线前需 PoC）：65611=对方未添加机器人或机器人无权限（冷启动主动触达
 * 不保证可达），视为不可重试的送达失败，只记日志。
 */
const axios = require('axios');

const CFG = {
  appKey: process.env.POPO_APP_KEY || '',
  appSecret: process.env.POPO_APP_SECRET || '',
  baseUrl: (process.env.POPO_BASE_URL || 'https://open.popo.netease.com').replace(/\/+$/, ''),
  // 管理员通知的收件目标：建议填机器人已加入的群 sessionId，或管理员邮箱
  adminReceiver: process.env.POPO_ADMIN_RECEIVER || '',
};
const API = () => `${CFG.baseUrl}/open-apis/robots/v1`;

const TOKEN_EXPIRED = 42001;
const TOKEN_INVALID = 40014;
const MAX_TEXT = 3000;

let tokenCache = null;      // { accessToken, accessExpiredAt }
let refreshPromise = null;  // 单飞

function isConfigured() {
  return !!(CFG.appKey && CFG.appSecret);
}

// 日志用 receiver 掩码：a***@corp.netease.com / 群ID 首尾各留 3 位
function maskReceiver(r) {
  const s = String(r || '');
  if (s.includes('@')) {
    const [name, domain] = s.split('@');
    return `${name.slice(0, 1)}***@${domain}`;
  }
  return s.length > 8 ? `${s.slice(0, 3)}...${s.slice(-3)}` : '***';
}

function truncateText(content) {
  const s = String(content || '');
  return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT - 1)}…` : s;
}

function tokenUsable() {
  return tokenCache && Date.now() < tokenCache.accessExpiredAt - 5 * 60 * 1000;
}

async function refreshToken() {
  const resp = await axios.post(`${API()}/token`, { appKey: CFG.appKey, appSecret: CFG.appSecret }, {
    headers: { 'Content-Type': 'application/json' },
    timeout: 10000,
  });
  const body = resp.data || {};
  if (body.errcode !== 0 || !body.data?.accessToken) {
    const err = new Error(`POPO 获取 token 失败(errcode=${body.errcode})`);
    err.popoCode = body.errcode;
    throw err;
  }
  const expiredAt = Number(body.data.accessExpiredAt);
  tokenCache = {
    accessToken: body.data.accessToken,
    // accessExpiredAt 异常时按 30 分钟兜底，避免 NaN 导致每次都刷新
    accessExpiredAt: Number.isFinite(expiredAt) ? expiredAt : Date.now() + 30 * 60 * 1000,
  };
  return tokenCache.accessToken;
}

async function getAccessToken() {
  if (tokenUsable()) return tokenCache.accessToken;
  if (!refreshPromise) {
    refreshPromise = refreshToken().finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

// Mercury 只使用一次性令牌，不将长期凭证或 accessToken 放进连接 URL。
async function getOnceToken(retry = true) {
  if (!isConfigured()) throw new Error('POPO 未配置');
  const accessToken = await getAccessToken();
  const { data } = await axios.post(`${API()}/im/onceToken/get`, {}, {
    headers: { 'Open-Access-Token': accessToken }, timeout: 10000,
  });
  if (retry && [TOKEN_EXPIRED, TOKEN_INVALID].includes(data?.errcode)) {
    tokenCache = null;
    return getOnceToken(false);
  }
  if (data?.errcode !== 0 || !data.data?.onceToken) throw new Error('POPO 一次性令牌不可用');
  return { onceToken: data.data.onceToken, robotUid: data.data.robotUid || '' };
}

/**
 * 发送文本消息（抛错版）。receiver：私聊传邮箱，群聊传 sessionId。
 * @returns {Promise<{errcode:number, messageId:string|null}>}
 */
async function sendText(args) {
  const { deliver } = require('./popoDeliveryService');
  return deliver({ receiver: args.receiver, policy: args.policy, transport: () => sendTextTransport(args) });
}
async function sendTextTransport({ receiver, content, atUids, isAtAll = false }, retryOnTokenError = true) {
  if (!isConfigured()) { const e = new Error('POPO 未配置'); e.skipped = true; throw e; }
  const to = String(receiver || '').trim();
  if (!to) throw new TypeError('receiver 必填');

  const accessToken = await getAccessToken();
  const resp = await axios.post(`${API()}/im/send-msg`, {
    receiver: to,
    msgType: 'text',
    message: {
      content: truncateText(content),
      ...(Array.isArray(atUids) && atUids.length ? { atUids } : {}),
      ...(isAtAll ? { isAtAll: true } : {}),
    },
  }, {
    headers: { 'Content-Type': 'application/json', 'Open-Access-Token': accessToken },
    timeout: 10000,
  });
  const body = resp.data || {};

  if (retryOnTokenError && (body.errcode === TOKEN_EXPIRED || body.errcode === TOKEN_INVALID)) {
    tokenCache = null;
    return sendTextTransport({ receiver, content, atUids, isAtAll }, false);
  }
  if (body.errcode !== 0) {
    const err = new Error(`POPO 发送失败(errcode=${body.errcode})`);
    err.popoCode = body.errcode;
    throw err;
  }
  const msgInfo = body.data?.msgInfo || {};
  return { errcode: 0, messageId: Object.values(msgInfo)[0] || null };
}

/**
 * best-effort 版：任何失败（含未配置/65611 冷启动不可达）只记脱敏日志，绝不抛出。
 * @returns {Promise<{ok:boolean, skipped?:boolean, code?:number}>}
 */
async function sendTextSafe(args) {
  if (!isConfigured()) return { ok: false, skipped: true };
  try {
    const result = await sendText(args);
    return { ...result, ok: !result.skipped };
  } catch (e) {
    // 65611=对方未添加机器人/无权限：预期内的送达失败，降级 info 级日志
    const code = e.popoCode;
    const msg = `[POPO] 发送失败 receiver=${maskReceiver(args?.receiver)} code=${code ?? e.message}`;
    if (code === 65611) console.log(msg + '（对方未添加机器人，跳过）');
    else console.error(msg);
    return { ok: false, code };
  }
}

/** 管理员通知（POPO_ADMIN_RECEIVER：群 sessionId 或管理员邮箱）。best-effort。 */
async function sendToAdmin(title, detail) {
  if (!isConfigured() || !CFG.adminReceiver) return { ok: false, skipped: true };
  return sendTextSafe({ receiver: CFG.adminReceiver, content: `【${title}】\n${detail || ''}`, policy: { kind: 'critical_system', key: title } });
}

/**
 * 卡片消息（2026-08-10 实测契约）：msgType='card'，message={templateUuid, variables?}。
 * 模板需在 POPO 开放平台后台创建，uuid 由运维配置；variables 的字段名以真实模板为准
 * （探测时服务端接受 variables 键，未见字段名报错，待首个真实模板联调确认）。
 * 未配置模板时调用方应回退 sendTextSafe。
 */
async function sendCard(args) {
  return require('./popoDeliveryService').deliver({ receiver: args.receiver, policy: args.policy, transport: () => sendCardTransport(args) });
}
async function sendCardTransport({ receiver, templateUuid, variables }, retryOnTokenError = true) {
  if (!isConfigured()) { const e = new Error('POPO 未配置'); e.skipped = true; throw e; }
  const to = String(receiver || '').trim();
  if (!to) throw new TypeError('receiver 必填');
  if (!templateUuid) throw new TypeError('templateUuid 必填');

  const accessToken = await getAccessToken();
  const resp = await axios.post(`${API()}/im/send-msg`, {
    receiver: to,
    msgType: 'card',
    message: { templateUuid, ...(variables ? { variables } : {}) },
  }, {
    headers: { 'Content-Type': 'application/json', 'Open-Access-Token': accessToken },
    timeout: 10000,
  });
  const body = resp.data || {};
  if (retryOnTokenError && (body.errcode === TOKEN_EXPIRED || body.errcode === TOKEN_INVALID)) {
    tokenCache = null;
    return sendCardTransport({ receiver, templateUuid, variables }, false);
  }
  if (body.errcode !== 0) {
    const err = new Error(`POPO 卡片发送失败(errcode=${body.errcode})`);
    err.popoCode = body.errcode;
    throw err;
  }
  return { errcode: 0 };
}

/** 卡片 best-effort 版：失败脱敏记日志不抛出，调用方可据 ok=false 回退文本。 */
async function sendCardSafe(args) {
  if (!isConfigured()) return { ok: false, skipped: true };
  try {
    const result = await sendCard(args);
    return { ...result, ok: !result.skipped };
  } catch (e) {
    console.error(`[POPO] 卡片发送失败 receiver=${maskReceiver(args?.receiver)} code=${e.popoCode ?? e.message}`);
    return { ok: false, code: e.popoCode };
  }
}

module.exports = {
  isConfigured, getOnceToken,
  sendText,
  sendTextSafe,
  sendCard,
  sendCardSafe,
  sendToAdmin,
  _internal: { truncateText, maskReceiver, _resetTokenCache: () => { tokenCache = null; } },
  _config: CFG,
};
