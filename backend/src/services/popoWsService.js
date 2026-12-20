/**
 * POPO_INTERACTIVE_MODE=websocket 或 both 才连接 Mercury。复用 POPO_APP_KEY /
 * POPO_APP_SECRET 获取 onceToken，加密事件另需 POPO_AES_KEY。默认 webhook 不建连接。
 * 进程退出时 stop() 取消心跳与重连，迟到的令牌响应不得复活已关闭的连接。
 */
const WebSocket = require('ws');
const popo = require('./popoService');
const incoming = require('./popoIncoming');
const bot = require('./popoBotService');

const INTERVAL = 10000;
const MAX_FRAME = 256 * 1024;
let current = null;
let lastWarning = 0;

function frame(command, headers) {
  return [command, ...Object.entries(headers).map(([key, value]) => key + ':' + value), '', '\0'].join('\n');
}

function warn() {
  if (Date.now() - lastWarning > 300000) {
    lastWarning = Date.now();
    console.warn('[POPO] 长连接或事件处理异常，请检查平台授权、连接状态和加密配置');
  }
}

function reconnect(run) {
  if (run !== current || run.retry) return;
  run.connected = false;
  clearInterval(run.heartbeat);
  const delay = Math.min(120000, 1000 * (2 ** Math.min(run.attempt++, 7))) * (0.8 + Math.random() * 0.4);
  run.retry = setTimeout(() => { run.retry = null; void connect(run); }, delay);
  run.retry.unref?.();
  warn();
}

async function connect(run) {
  try {
    const { onceToken, robotUid } = await popo.getOnceToken();
    if (run !== current) return;
    if (/[\r\n\0]/.test(robotUid)) throw new Error('invalid robot uid');
    const url = new URL('wss://nws.popo.netease.com:11012/stomp');
    url.searchParams.set('auth_type', 'ROBOT_ONCE_TOKEN');
    url.searchParams.set('auth_token', onceToken);
    url.searchParams.set('app_id', 'popo');
    const ws = new run.Socket(url, ['v12.stomp', 'v11.stomp'], {
      origin: 'https://popo.netease.com', handshakeTimeout: 10000, maxPayload: MAX_FRAME,
    });
    run.socket = ws;
    let lastSeen = Date.now();
    let subscribedAt = 0;
    let buffer = '';
    ws.on('open', () => {
      if (current !== run) return ws.terminate();
      ws.send(frame('CONNECT', { 'accept-version': '1.0,1.1,1.2', host: 'mercury', 'heart-beat': '10000,10000' }));
      run.heartbeat = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (!run.connected || Date.now() - lastSeen > 3 * INTERVAL) return ws.terminate();
        if (Date.now() - subscribedAt >= 3 * INTERVAL) run.attempt = 0;
        ws.send(frame('SEND', { destination: '/heart-beat' }));
        ws.send('\n');
        ws.ping();
      }, INTERVAL);
      run.heartbeat.unref?.();
    });
    ws.on('pong', () => { lastSeen = Date.now(); });
    ws.on('message', bytes => {
      if (current !== run || run.socket !== ws) return;
      lastSeen = Date.now();
      buffer += bytes.toString();
      if (buffer.length > MAX_FRAME) return ws.terminate();
      const parts = buffer.split('\0');
      buffer = parts.pop().replace(/^[\r\n]+/, '');
      for (const part of parts) {
        const text = part.trimStart().replace(/\r\n/g, '\n');
        const command = text.split('\n', 1)[0];
        if (command === 'ERROR') return ws.terminate();
        if (command === 'CONNECTED' && !run.connected) {
          run.connected = true;
          subscribedAt = Date.now();
          const destination = '/robots/msg/OpenClaw' + (robotUid ? '/' + robotUid : '');
          ws.send(frame('SUBSCRIBE', { id: 'growth', destination, ack: 'auto' }));
        } else if (command === 'MESSAGE' && run.connected && text.includes('\n\n')) {
          try {
            const message = incoming.parseWsEvent(text.slice(text.indexOf('\n\n') + 2), incoming.config());
            if (message && message.senderEmail !== robotUid) bot.handleIncomingMessage(message).catch(warn);
          } catch (_) { warn(); }
        }
      }
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => { if (run.socket === ws) reconnect(run); });
  } catch (_) { reconnect(run); }
}

function start(Socket = WebSocket) {
  const cfg = incoming.config();
  if (current || !cfg.websocket || cfg.audit || !popo.isConfigured()) return false;
  current = { Socket, attempt: 0, connected: false };
  void connect(current);
  return true;
}

function stop() {
  const run = current;
  current = null;
  if (!run) return;
  clearTimeout(run.retry);
  clearInterval(run.heartbeat);
  run.socket?.terminate();
}

function status() {
  return { enabled: incoming.config().websocket, connected: !!current?.connected, reconnecting: !!current?.retry };
}

module.exports = { start, stop, status };
