const crypto = require('crypto');

function normalizeAscii(input) {
  return String(input || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function randomSuffix() {
  return crypto.randomBytes(3).toString('hex');
}

function safeCode(input, prefix = 'cps') {
  const normalized = normalizeAscii(input);
  if (normalized) return normalized;
  return `${prefix}_${Date.now().toString(36)}_${randomSuffix()}`;
}

// 生成唯一 code：safeCode 会把中文/小数点/连字符等剥掉，导致不同产品名(如「新号-echo49.9」与
// 「Echo49.9」)归一成同一个 code(echo499) 触发 UNIQUE 冲突。此处在基础 code 已被占用时追加 _2/_3…
// 直到空位。exists 为 async 判定函数 (code)=>bool，由调用方按对应表(cps_products / cps_channels)查库。
async function uniqueCode(input, prefix, exists) {
  const base = safeCode(input, prefix);
  if (!(await exists(base))) return base;
  for (let i = 2; i < 10000; i++) {
    const candidate = `${base}_${i}`;
    if (!(await exists(candidate))) return candidate;
  }
  return `${base}_${Date.now().toString(36)}_${randomSuffix()}`;
}

function isUniqueConstraintError(err) {
  return err && (
    err.name === 'SequelizeUniqueConstraintError' ||
    err.name === 'SequelizeDatabaseError' && /unique|UNIQUE/i.test(err.message || '')
  );
}

module.exports = { normalizeAscii, safeCode, uniqueCode, isUniqueConstraintError };
