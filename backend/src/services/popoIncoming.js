/** 两种传输只在此解包，业务层只接收经验证的文本消息。 */
const crypto = require('node:crypto');

function config(env = process.env) {
  const mode = (env.POPO_INTERACTIVE_MODE || 'webhook').trim().toLowerCase();
  return {
    mode: ['webhook', 'websocket', 'both'].includes(mode) ? mode : 'disabled',
    webhook: mode === 'webhook' || mode === 'both',
    websocket: mode === 'websocket' || mode === 'both',
    token: (env.POPO_WEBHOOK_TOKEN || '').trim(),
    aesKey: (env.POPO_AES_KEY || '').trim(),
    appKey: env.POPO_APP_KEY || '',
    audit: env.AUDIT_MODE === '1',
    groups: env.POPO_GROUP_READERS || '{}',
  };
}

// 43 位 Base64（长连接/回调通用）或 POPO 机器人后台「事件订阅 → aesKey」的 32 位字符串。
function aesKeyValid(key) {
  if (typeof key !== 'string') return false;
  if (/^[A-Za-z0-9+/]{43}$/.test(key) && Buffer.from(key + '=', 'base64').toString('base64') === key + '=') return true;
  return /^[A-Za-z0-9+/=_-]{32}$/.test(key);
}

function base64Bytes(encrypt) {
  const bytes = Buffer.from(encrypt, 'base64');
  const canonical = bytes.toString('base64');
  if (canonical !== encrypt && canonical !== encrypt.replace(/-/g, '+').replace(/_/g, '/')) throw new Error('invalid ciphertext');
  if (bytes.length % 16) throw new Error('invalid ciphertext');
  return bytes;
}

// 支持直接加密的 UTF-8 JSON 和 random(16) + uint32BE + JSON + appKey 封装。
// 后者使用 32 字节 PKCS#7 填充，不能只让 OpenSSL 按 16 字节去填充。
function decrypt(encrypt, { aesKey, appKey }) {
  if (!aesKeyValid(aesKey) || typeof encrypt !== 'string' || !encrypt || encrypt.length > 131072) throw new Error('invalid envelope');
  const bytes = base64Bytes(encrypt);
  if (!/^[A-Za-z0-9+/]{43}$/.test(aesKey)) {
    // POPO 后台 32 位 aesKey：前 16 位作 key、后 16 位作 IV，AES-128-CBC + PKCS#7。
    const raw = Buffer.from(aesKey, 'utf8');
    const decipher = crypto.createDecipheriv('aes-128-cbc', raw.subarray(0, 16), raw.subarray(16, 32));
    return Buffer.concat([decipher.update(bytes), decipher.final()]).toString();
  }
  const key = Buffer.from(aesKey + '=', 'base64');
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, key.subarray(0, 16));
  decipher.setAutoPadding(false);
  const padded = Buffer.concat([decipher.update(bytes), decipher.final()]);
  const pad = padded.at(-1);
  if (!pad || pad > 32 || !padded.subarray(-pad).equals(Buffer.alloc(pad, pad))) throw new Error('invalid padding');
  const plain = padded.subarray(0, -pad);
  if (plain.length >= 20) {
    const end = 20 + plain.readUInt32BE(16);
    if (end <= plain.length) {
      if (end !== plain.length && (!appKey || plain.subarray(end).toString() !== appKey)) throw new Error('wrong audience');
      return plain.subarray(20, end).toString();
    }
  }
  return plain.toString();
}

function fresh(timestamp) {
  const value = String(timestamp);
  if (!/^(?:\d{10}|\d{13})$/.test(value)) return false;
  return Math.abs(Date.now() - Number(value) * (value.length === 10 ? 1000 : 1)) <= 300000;
}

// 明文事件也必须签入正文，三参数签名只可验证 URL，不能用来提交业务事件。
function verify({ token, timestamp, nonce, signature, payload }) {
  if (!token || !['number', 'string'].includes(typeof timestamp) || !fresh(timestamp) || typeof nonce !== 'string' || !nonce || nonce.length > 256 ||
      typeof signature !== 'string' || !/^[0-9a-f]{40}$/i.test(signature) || typeof payload !== 'string') return false;
  const digest = crypto.createHash('sha1').update([token, String(timestamp), nonce, payload].sort().join('')).digest();
  return crypto.timingSafeEqual(digest, Buffer.from(signature, 'hex'));
}

const validEmail = s => typeof s === 'string' && s.length <= 100 && /^[^\s@,;<>]+@[^\s@,;<>]+$/.test(s);
function parseEvent(event, envelopeId) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
  const type = event.eventType;
  if (type && !['IM_P2P_TO_ROBOT_MSG', 'IM_P2P_USER_TO_ROBOT_MSG', 'IM_CHAT_TO_ROBOT_AT_MSG', 'message'].includes(type)) return null;
  const d = event.eventData || event.data || event;
  if (d.msgType != null && !['text', '1', '211', '213'].includes(String(d.msgType))) return null;
  if (d.isRobot || d.fromRobot || d.senderType === 'robot') return null;
  const senderEmail = d.senderEmail || d.from || d.sender?.email || d.sender;
  const group = type === 'IM_CHAT_TO_ROBOT_AT_MSG' || ['group', 'chat', '2'].includes(String(d.chatType).toLowerCase());
  if (group && !['string', 'number'].includes(typeof d.sessionId)) return null;
  const receiver = group ? d.sessionId : senderEmail;
  const raw = d.quoteInfo?.replyText || d.notify || d.text?.content || d.text || d.message?.content || d.content;
  const id = d.uuid || d.messageId || d.msgId || event.messageId || envelopeId;
  if (!validEmail(senderEmail) || typeof raw !== 'string' || !raw.trim() || raw.length > 4000 ||
      !['string', 'number'].includes(typeof id) || !String(id).trim() || String(id).length > 256 ||
      (group && !/^[^\s@,;<>]{1,200}$/.test(String(receiver || '')))) return null;
  const text = group && !event._parsed
    ? (raw.replace(/^\s*@\S+(?:\s+|$)/, '').trim() || '帮助')
    : raw.trim();
  return { senderEmail, receiver: String(receiver), chatType: group ? 'group' : 'private', text, messageId: String(id), _parsed: true };
}

function parseWsEvent(body, cfg) {
  const frame = JSON.parse(body);
  if (frame.messageType !== 'ROBOT_EVENT' || (frame.timestamp && !fresh(frame.timestamp))) return null;
  let data = frame.data;
  if (typeof data === 'string' && data.trim().startsWith('{')) data = JSON.parse(data);
  const cipher = typeof data === 'string' ? data : data?.encrypt;
  if (cipher) data = JSON.parse(decrypt(cipher, cfg));
  return parseEvent(data, frame.messageId);
}

module.exports = { config, verify, decrypt, aesKeyValid, parseEvent, parseWsEvent, validEmail };
