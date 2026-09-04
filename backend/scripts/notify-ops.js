#!/usr/bin/env node
// 运维脚本同样经过唯一收件人策略与持久化去重，不自行 curl 外发。
const path = require('path');
const fs = require('fs');
// 只用 Node 内置模块：依赖安装失败、数据库不可达时仍可外发故障告警。
const keys = new Set(['POPO_APP_KEY', 'POPO_APP_SECRET', 'POPO_ADMIN_RECEIVER', 'POPO_BASE_URL', 'POPO_LEDGER_DIR', 'AUDIT_MODE']);
const envPath = process.env.DOTENV_PATH || path.resolve(__dirname, '../.env');
if (fs.existsSync(envPath)) for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
  const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
  if (match && keys.has(match[1])) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
}
const body = process.argv[2] || '';
const title = body.split('\n')[0].slice(0, 180) || '系统故障';
(async () => {
  try {
    const base = (process.env.POPO_BASE_URL || 'https://open.popo.netease.com').replace(/\/+$/, '') + '/open-apis/robots/v1';
    const post = async (url, data, headers = {}) => {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data), signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw Object.assign(new Error('HTTP error'), { code: `http_${r.status}` });
      return r.json();
    };
    const transport = async () => {
      const token = await post(`${base}/token`, { appKey: process.env.POPO_APP_KEY, appSecret: process.env.POPO_APP_SECRET });
      if (token.errcode !== 0 || !token.data?.accessToken) throw Object.assign(new Error('token rejected'), { popoCode: token.errcode || 'missing_token' });
      const response = await post(`${base}/im/send-msg`, { receiver: process.env.POPO_ADMIN_RECEIVER, msgType: 'text', message: { content: body.slice(0, 3000) } }, { 'Open-Access-Token': token.data.accessToken });
      if (response.errcode !== 0) throw Object.assign(new Error('send rejected'), { popoCode: response.errcode });
      return { messageId: Object.values(response.data?.msgInfo || {})[0] || null };
    };
    const result = await require('../src/services/popoDeliveryService').deliver({ receiver: process.env.POPO_ADMIN_RECEIVER, policy: { kind: 'critical_system', key: title }, transport });
    if (!result.skipped) console.log('POPO 运维告警已发送');
    else if (result.reason === 'deduplicated') console.log('POPO 运维告警已去重');
    else process.exitCode = 1;
  } catch (err) { console.error('POPO 运维告警失败:', err.code || 'delivery_error'); process.exitCode = 1; }
})();
