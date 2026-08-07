/**
 * 邮件服务（通用 SMTP，nodemailer）
 * ------------------------------------------------------------------
 * 设计（与 apnsService 同模式）：
 *  - 凭证全部走环境变量，各机 .env 自维护，代码不内置任何密钥。
 *  - 未配置时 isConfigured()=false，所有发送优雅空跑（落 EmailLog status=skipped），
 *    绝不影响调用方主流程。
 *  - 发送 best-effort：失败只落日志与 EmailLog，不抛出。
 *
 * 需要的环境变量：
 *  SMTP_HOST     SMTP 服务器（如 smtp.exmail.qq.com）
 *  SMTP_PORT     端口（465=SSL / 587=STARTTLS，默认 465）
 *  SMTP_SECURE   'true'|'false'，默认按端口 465 推断
 *  SMTP_USER     登录账号
 *  SMTP_PASS     登录密码/授权码
 *  MAIL_FROM     发件人（默认取 SMTP_USER），如 "增长系统 <ops@example.com>"
 */
const { EmailLog } = require('../models');

const CFG = {
  host: process.env.SMTP_HOST || '',
  port: parseInt(process.env.SMTP_PORT, 10) || 465,
  secure: process.env.SMTP_SECURE != null
    ? String(process.env.SMTP_SECURE).toLowerCase() === 'true'
    : (parseInt(process.env.SMTP_PORT, 10) || 465) === 465,
  user: process.env.SMTP_USER || '',
  pass: process.env.SMTP_PASS || '',
  from: process.env.MAIL_FROM || process.env.SMTP_USER || '',
};

let transporter = null;

function isConfigured() {
  return !!(CFG.host && CFG.user && CFG.pass);
}

function getTransporter() {
  if (transporter) return transporter;
  // 延迟 require：未配置 SMTP 的环境（如测试）即使 node_modules 缺 nodemailer 也不受影响
  const nodemailer = require('nodemailer');
  transporter = nodemailer.createTransport({
    host: CFG.host,
    port: CFG.port,
    secure: CFG.secure,
    auth: { user: CFG.user, pass: CFG.pass },
    connectionTimeout: 10000,
    socketTimeout: 15000,
  });
  return transporter;
}

async function logEmail(to, subject, template, status, error) {
  try {
    await EmailLog.create({
      to_address: String(to).slice(0, 255),
      subject: String(subject).slice(0, 255),
      template: template || null,
      status,
      error: error ? String(error).slice(0, 2000) : null,
    });
  } catch (e) { /* 日志失败不影响主流程 */ }
}

/**
 * 发送一封邮件。best-effort：任何失败都不抛出。
 * @param {{to:string|string[], subject:string, html?:string, text?:string, template?:string}} mail
 * @returns {Promise<{ok:boolean, skipped?:boolean, error?:string}>}
 */
async function sendMail({ to, subject, html, text, template }) {
  const toList = (Array.isArray(to) ? to : [to]).map((s) => String(s || '').trim()).filter(Boolean);
  if (!toList.length) return { ok: false, skipped: true };
  const toStr = toList.join(', ');
  if (!isConfigured()) {
    await logEmail(toStr, subject, template, 'skipped', 'SMTP 未配置');
    return { ok: false, skipped: true };
  }
  try {
    await getTransporter().sendMail({
      from: CFG.from,
      to: toStr,
      subject,
      html: html || undefined,
      text: text || (html ? undefined : ''),
    });
    await logEmail(toStr, subject, template, 'sent', null);
    return { ok: true };
  } catch (err) {
    console.error('[邮件] 发送失败(已忽略):', err.message);
    await logEmail(toStr, subject, template, 'failed', err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * 通用告警/通知邮件 HTML 模板（内联 CSS，兼容主流邮件客户端）。
 * items: [{label, value}]；footerNote 默认引导登录系统。
 */
function renderBasicEmail({ title, level = 'info', paragraphs = [], items = [], footerNote }) {
  const levelColor = level === 'critical' ? '#DC2626' : level === 'warning' ? '#F59E0B' : '#3B5AFB';
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const paras = paragraphs.map((p) => `<p style="margin:0 0 12px;font-size:14px;line-height:1.7;color:#1f2937;">${esc(p)}</p>`).join('');
  const rows = items.map(({ label, value }) => `
    <tr>
      <td style="padding:6px 12px 6px 0;font-size:13px;color:#6b7280;white-space:nowrap;vertical-align:top;">${esc(label)}</td>
      <td style="padding:6px 0;font-size:13px;color:#111827;font-weight:600;">${esc(value)}</td>
    </tr>`).join('');
  return `
  <div style="background:#f3f4f6;padding:24px 12px;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb;">
      <div style="padding:16px 24px;border-left:4px solid ${levelColor};background:#fafafa;">
        <div style="font-size:16px;font-weight:700;color:#111827;">${esc(title)}</div>
      </div>
      <div style="padding:20px 24px;">
        ${paras}
        ${rows ? `<table style="border-collapse:collapse;width:100%;margin-top:4px;">${rows}</table>` : ''}
      </div>
      <div style="padding:12px 24px;background:#fafafa;border-top:1px solid #f3f4f6;font-size:12px;color:#9ca3af;">
        ${esc(footerNote || '此邮件由增长组业务管理系统自动发送，详情请登录系统查看。')}
      </div>
    </div>
  </div>`;
}

module.exports = { isConfigured, sendMail, renderBasicEmail, _config: CFG };
