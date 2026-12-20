const incoming = require('../services/popoIncoming');
const bot = require('../services/popoBotService');
const popo = require('../services/popoService');
const ws = require('../services/popoWsService');
const { success } = require('../utils/response');

function webhook(req, res) {
  const cfg = incoming.config();
  if (!cfg.webhook) return res.sendStatus(404);
  if (!cfg.token || (cfg.aesKey && !incoming.aesKeyValid(cfg.aesKey))) return res.sendStatus(503);
  const query = req.query;
  const body = req.body || {};
  const auth = {
    token: cfg.token,
    timestamp: query.timestamp ?? req.get('x-popo-timestamp') ?? body.timestamp,
    nonce: query.nonce ?? req.get('x-popo-nonce') ?? body.nonce,
    signature: query.msg_signature ?? query.signature ?? req.get('x-popo-signature') ?? body.signature,
  };
  const echo = query.echostr ?? body.echostr;
  const challenge = query.challenge ?? body.challenge;
  const verifying = echo != null || challenge != null;
  const cipher = body.encrypt ?? query.encrypt;
  const raw = req.popoRawBody ?? JSON.stringify(body);
  const payload = cipher ?? (verifying ? echo ?? challenge : raw);
  const encryptedEcho = verifying && cfg.aesKey && query.msg_signature;
  const urlCheck = verifying && cipher == null && !encryptedEcho;
  const valid = incoming.verify({ ...auth, payload }) ||
    (urlCheck && (incoming.verify({ ...auth, payload: '' }) || incoming.verify({ ...auth, payload: raw })));
  if (!valid) {
    return res.sendStatus(403);
  }
  try {
    if (verifying && cipher == null) {
      if (typeof payload !== 'string' || payload.length > 4096) return res.sendStatus(400);
      const value = encryptedEcho ? incoming.decrypt(payload, cfg) : payload;
      // 不得把已签名的加密业务事件换成 echostr 回显明文。
      if (encryptedEcho && /^\s*[\[{]/.test(value)) return res.sendStatus(400);
      return echo != null ? res.type('text/plain').send(value) : res.json({ challenge: value });
    }
    if ((cfg.aesKey || cipher != null) && !cipher) return res.sendStatus(403);
    const event = cipher ? JSON.parse(incoming.decrypt(cipher, cfg)) : body;
    if (event && typeof event.challenge === 'string') return res.json({ challenge: event.challenge });
    if (event && typeof event.echostr === 'string') return res.type('text/plain').send(event.echostr);
    if (req.method !== 'POST') return res.sendStatus(400);
    const message = incoming.parseEvent(event);
    res.status(200).type('text/plain').send('OK');
    if (message && !cfg.audit) setImmediate(() => bot.handleIncomingMessage(message).catch(() => {
      console.warn('[POPO] 回调处理失败');
    }));
  } catch (_) {
    return res.sendStatus(400);
  }
}

function callbackUrl() {
  try {
    const base = new URL(process.env.APP_PUBLIC_URL);
    return base.protocol === 'https:' ? base.origin + '/api/popo/webhook' : null;
  } catch (_) { return null; }
}

function status(req, res) {
  const cfg = incoming.config();
  return success(res, {
    configured: popo.isConfigured(), mode: cfg.mode, audit: cfg.audit,
    webhook: {
      path: '/api/popo/webhook', url: callbackUrl(), enabled: cfg.webhook, encrypted: Boolean(cfg.aesKey),
      ready: cfg.webhook && !!cfg.token && (!cfg.aesKey || incoming.aesKeyValid(cfg.aesKey)),
    },
    websocket: ws.status(), interactions: bot.stats(),
  });
}
module.exports = { webhook, status };
