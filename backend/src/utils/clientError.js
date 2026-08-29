/**
 * 面向客户端的错误文案收敛（2026-08-29 审计 AC-N5 扫尾）。
 * 约定：自家服务显式 throw 的业务提示都是中文（含 aiLLMProvider 包装好的配额/超时文案），
 * 可以原样回传；英文/技术串（Sequelize 列名、ENOENT 路径、TypeError…）一律回固定文案，
 * 细节走 console.error 留在服务端日志里。
 */
function clientErrorMessage(err, fallback) {
  const msg = err && err.message ? String(err.message) : '';
  if (msg && /[一-鿿]/.test(msg)) return msg;
  return fallback;
}

module.exports = { clientErrorMessage };
