const { createHash } = require('node:crypto');
const { USER_ATTRS } = require('./recipientEligibility');

// 只比较服务端解析后的有效权限。排序后再计算定长摘要，产品顺序变化不应切断会话。
function fingerprintOfAccess(a) {
  if (!a?.userId || !a.role || !Array.isArray(a.permissions)) return '';
  const payload = [
    a.userId, a.role, [...a.permissions].sort(), a.dataScopeType, a.dataScopeValue, a.deptId,
    a.cpsDataScopeType, a.cpsDataScopeValue, !!a.cpsCountOnly, !!a.cpsProductScopeInvalid,
    [...(a.cpsProductIds || [])].sort((x, y) => x - y),
  ];
  return 'v2:' + createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function accessFingerprint(user) {
  if (user?.status !== 'active') return '';
  return fingerprintOfAccess(require('../middleware/auth').buildAccess(user));
}

async function currentFingerprint(userId, transaction) {
  if (!userId) return '';
  const user = await require('../models').User.findByPk(userId, { attributes: USER_ATTRS, raw: true, transaction });
  return accessFingerprint(user);
}

// 受托日报和预测只在对应任期内可读。普通通知仍沿用原签名，不随部门负责人交接消失。
function managedFingerprint(fp, deptId) {
  return 'mgr:' + createHash('sha256').update(JSON.stringify([fp, Number(deptId)])).digest('hex');
}

module.exports = { accessFingerprint, fingerprintOfAccess, currentFingerprint, managedFingerprint };
