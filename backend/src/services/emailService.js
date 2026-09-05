/**
 * 邮件服务（双提供方：Claw 智能体邮箱 API / 通用 SMTP）
 * ------------------------------------------------------------------
 * 设计（与 apnsService 同模式）：
 *  - 凭证全部走环境变量，各机 .env 自维护，代码不内置任何密钥。
 *  - 未配置时 isConfigured()=false，所有发送优雅空跑（落 EmailLog status=skipped），
 *    绝不影响调用方主流程。
 *  - 发送 best-effort：失败只落日志与 EmailLog，不抛出。
 *
 * 提供方选择（claw 优先）：
 *  1) Claw（网易智能体邮箱 @clawemail/node-sdk，HTTPS API，只连 claw.163.com；
 *     WS 型账号无 SMTP 授权码，只能走此 API。SDK 已做供应链审查：仅 axios/form-data 依赖）
 *     CLAW_MAIL_APIKEY  ck_live_... API Key
 *     CLAW_MAIL_USER    发信账号，如 bot@claw.163.com
 *  2) SMTP（nodemailer，任意支持授权码的邮箱）
 *     SMTP_HOST / SMTP_PORT（465=SSL，默认）/ SMTP_SECURE / SMTP_USER / SMTP_PASS
 *     MAIL_FROM 发件人（默认取 SMTP_USER）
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
  clawApiKey: process.env.CLAW_MAIL_APIKEY || '',
  clawUser: process.env.CLAW_MAIL_USER || '',
};

let transporter = null;
let clawClient = null;

function clawConfigured() {
  return !!(CFG.clawApiKey && CFG.clawUser);
}
function smtpConfigured() {
  return !!(CFG.host && CFG.user && CFG.pass);
}
function isConfigured() {
  return clawConfigured() || smtpConfigured();
}
// 当前生效的提供方（供测试与状态排查）
function provider() {
  return clawConfigured() ? 'claw' : smtpConfigured() ? 'smtp' : null;
}

function getClawClient() {
  if (clawClient) return clawClient;
  // 延迟 require：未配置 claw 的环境不加载 SDK
  const { MailClient } = require('@clawemail/node-sdk');
  clawClient = new MailClient({
    apiKey: CFG.clawApiKey,
    user: CFG.clawUser,
    timeout: 15000,
    logger: null, // 只用 HTTP 发信，不开 WS 日志
  });
  return clawClient;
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
    await logEmail(toStr, subject, template, 'skipped', '邮件提供方未配置(claw/SMTP 均缺凭证)');
    return { ok: false, skipped: true };
  }
  try {
    if (clawConfigured()) {
      // Claw HTTPS API：from 恒为 CLAW_MAIL_USER 账号自身
      await getClawClient().mail.send({
        to: toList,
        subject,
        body: html || text || '',
        html: !!html,
      });
    } else {
      await getTransporter().sendMail({
        from: CFG.from,
        to: toStr,
        subject,
        html: html || undefined,
        text: text || (html ? undefined : ''),
      });
    }
    await logEmail(toStr, subject, `${provider()}:${template || ''}`, 'sent', null);
    return { ok: true };
  } catch (err) {
    console.error('[邮件] 发送失败(已忽略):', err.message);
    await logEmail(toStr, subject, `${provider()}:${template || ''}`, 'failed', err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * 通用告警/通知邮件 HTML 模板（内联 CSS，兼容主流邮件客户端）。
 * paragraphs: 段落（内部 \n 渲染为换行）；items: [{label, value}] 键值表；
 * sections: [{heading, color?, items: [string|{text, note?}]}] 分区列表（工作提醒/周报用）；
 * ctaUrl/ctaText: 可选按钮（未配 APP_PUBLIC_URL 时调用方不传即可）。
 */
function renderBasicEmail({ title, level = 'info', paragraphs = [], items = [], sections = [], ctaUrl, ctaText, footerNote }) {
  // 行情台语义（与产品一致，红=达成绿=风险）：critical/warning 是坏消息 → 绿系；
  // info 用交互墨。此前是 Tailwind 红/橙/蓝，和产品语义正好相反（红=紧急）——
  // 同一个人上午在产品里学会「绿=要处理」，下午收到邮件又是「红=要处理」。
  const levelColor = level === 'critical' ? '#1B6F49' : level === 'warning' ? '#397356' : '#2A2E35';
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // 段落内换行必须转 <br/>：HTML 会把 \n 压平成空格,多行正文会糊成一坨
  const escNl = (s) => esc(s).replace(/\n/g, '<br/>');
  const paras = paragraphs.filter(Boolean).map((p) => `<p style="margin:0 0 12px;font-size:14.5px;line-height:1.7;color:#1D2024;">${escNl(p)}</p>`).join('');
  const rows = items.map(({ label, value }) => `
    <tr>
      <td style="padding:12px 16px 12px 0;border-bottom:1px solid #E1E3E6;font-size:13px;color:#64696F;white-space:nowrap;vertical-align:top;">${esc(label)}</td>
      <td style="padding:12px 0;border-bottom:1px solid #E1E3E6;font-size:14.5px;color:#1D2024;font-weight:600;font-variant-numeric:tabular-nums;">${escNl(value)}</td>
    </tr>`).join('');
  const sectionHtml = sections.filter((s) => s && (s.items || []).length).map((s) => {
    const color = s.color || levelColor;
    const lis = s.items.map((it) => {
      const text = typeof it === 'string' ? it : it.text;
      const note = typeof it === 'object' && it.note ? ` <span style="color:#64696F;font-weight:400;">${esc(it.note)}</span>` : '';
      return `<li style="margin:4px 0;font-size:13px;color:#3A4048;line-height:1.6;">${esc(text)}${note}</li>`;
    }).join('');
    return `
      <div style="margin:14px 0 0;">
        <div style="font-size:13px;font-weight:700;color:#1D2024;margin-bottom:4px;">
          <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${color};margin-right:6px;"></span>${esc(s.heading)}
        </div>
        <ul style="margin:0;padding-left:18px;">${lis}</ul>
      </div>`;
  }).join('');
  const cta = ctaUrl ? `
      <div style="margin-top:18px;">
        <a href="${esc(ctaUrl)}" style="display:inline-block;padding:12px 24px;background:#2A2E35;color:#ffffff;font-size:13px;font-weight:600;border-radius:4px;text-decoration:none;">${esc(ctaText || '打开系统处理')}</a>
      </div>` : '';
  return `
  <div style="background:#F2F3F4;padding:24px 12px;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;">
    <div style="max-width:640px;margin:0 auto;background:#ffffff;border-radius:6px;overflow:hidden;border:1px solid #E1E3E6;">
      <div style="padding:24px;border-left:4px solid ${levelColor};border-bottom:1px solid #E1E3E6;background:#ffffff;">
        <div style="font-size:22px;line-height:1.3;font-weight:600;color:#1D2024;">${esc(title)}</div>
      </div>
      <div style="padding:20px 24px;">
        ${paras}
        ${rows ? `<table style="border-collapse:collapse;width:100%;margin-top:4px;">${rows}</table>` : ''}
        ${sectionHtml}
        ${cta}
      </div>
      <div style="padding:12px 24px;background:#F8F9FA;border-top:1px solid #F2F3F4;font-size:13px;color:#64696F;">
        ${esc(footerNote || '此邮件由增长组业务管理系统自动发送，详情请登录系统查看。')}
      </div>
    </div>
  </div>`;
}

module.exports = { isConfigured, provider, sendMail, renderBasicEmail, _config: CFG };
