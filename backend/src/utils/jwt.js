const jwt = require('jsonwebtoken');

const DEFAULT_JWT_SECRET = 'growth-secret-key-2026';
const JWT_SECRET = process.env.JWT_SECRET || DEFAULT_JWT_SECRET;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';

// 安全拦截：只有显式声明 development/test 环境才允许使用默认弱密钥。
// 之前只在 NODE_ENV==='production' 时拦截 —— 若 NODE_ENV 未设置(直接 pm2/node 起进程、
// 隧道调试等绕过 start-prod.sh 的启动方式)会静默用公开默认密钥签发生产 token。
// 默认密钥已随历史提交公开过，任何非 dev/test 场景都必须拒绝。
const ENV = process.env.NODE_ENV;
const IS_DEV_OR_TEST = ENV === 'development' || ENV === 'test';
if (JWT_SECRET === DEFAULT_JWT_SECRET && !IS_DEV_OR_TEST) {
  throw new Error(
    '❌ 安全拦截：JWT_SECRET 使用了默认弱密钥(仅允许 NODE_ENV=development/test)。\n' +
    '   请设置强随机密钥。生成命令：openssl rand -hex 32\n' +
    '   在 backend/.env 中设置：JWT_SECRET=<生成的密钥>'
  );
}

// 开发/测试环境使用默认值时打印警告
if (JWT_SECRET === DEFAULT_JWT_SECRET && IS_DEV_OR_TEST) {
  console.warn('⚠️  警告：JWT_SECRET 使用默认值，请在生产环境中更换为强随机密钥');
}

function generateToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

function verifyToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch (err) {
    return null;
  }
}

module.exports = { generateToken, verifyToken, JWT_SECRET };
