const { readWorkbook, sheetToJson } = require('../utils/safeExcel');
const { Op } = require('sequelize');
const {
  CpsChannel, CpsProduct, CpsDailyMetric, CpsDailyMetricSnapshot, CpsUploadLog,
  CpsPayChannel, CpsRenewalCohort,
} = require('../models');
const cpsCalc = require('./cpsCalcService');
const { writeTx } = require('../utils/writeTx');
const { uniqueCode, isUniqueConstraintError } = require('../utils/cpsCode');

// 并发防护：两个同时含相同新维度的上传可能都探测到同一空闲 code(TOCTOU)，
// create 冲突时重新探测再试，最多 2 次，仍冲突才抛给上层。
async function createWithUniqueCode(Model, name, prefix, buildRow) {
  for (let attempt = 0; ; attempt++) {
    const code = await uniqueCode(name, prefix, async (c) => !!(await Model.findOne({ where: { code: c } })));
    try {
      return await Model.create(buildRow(code));
    } catch (e) {
      if (!isUniqueConstraintError(e) || attempt >= 2) throw e;
    }
  }
}
const { parseBusinessDate, excelSerialToDateString } = require('../utils/businessDate');
const { priceFromName, resolveUnitPrice } = require('../utils/cpsPrice');

function norm(v) {
  return String(v || '').trim().toLowerCase();
}

/**
 * 表头归一：去掉零宽字符/BOM、反引号、星号、括号注释、冒号、空白。
 *
 * 与 asoImportService.normalizeHeaderKey 同一套规则（2026-09-02 ASO 那边先踩的坑）：
 * 用户真实模板里写的是「日期`」「期数(必填)」「支付通道：」这类表头，精确匹配一律落空。
 * ASO 那次的后果是日期兜底成了导入当天，整批数据记错日子还没有任何提示；
 * CPS 这边新增的「期数 / 签约月 / 支付通道」三列从第一天起就走归一化匹配，不再重蹈。
 */
function normalizeHeaderKey(key) {
  return String(key || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')       // 零宽字符与 BOM
    .replace(/[`'"*]/g, '')                       // 粘贴常带出来的引号/星号
    .replace(/[（(【\[].*?[）)】\]]/g, '')          // 「期数(必填)」这类括号注释
    .replace(/[:：\s]/g, '')                       // 冒号与所有空白
    .toLowerCase();
}

function getCell(raw, keys) {
  // 先精确匹配（最快也最不容易误伤），再归一化匹配
  for (const key of keys) {
    if (raw[key] !== undefined && raw[key] !== null && String(raw[key]).trim() !== '') return raw[key];
  }
  const wanted = new Set(keys.map(normalizeHeaderKey).filter(Boolean));
  for (const actualKey of Object.keys(raw)) {
    if (!wanted.has(normalizeHeaderKey(actualKey))) continue;
    const v = raw[actualKey];
    if (v !== undefined && v !== null && String(v).trim() !== '') return v;
  }
  return '';
}

// ── 2026-09-03 一期新增的三组列（全部走归一化匹配，不用精确匹配）──
/** 数值列：空 → null（保留「文件里没有这列」与「填了 0」的区别），其余转 Number */
function numCell(raw, keys) {
  const v = getCell(raw, keys);
  return v === '' ? null : Number(v);
}

const PERIOD_KEYS = ['period_no', '期数', '第几期', '续费期数', '扣费期数'];
const COHORT_MONTH_KEYS = ['cohort_month', '签约月', '队列月', '签约月份', '首签月'];
const PAY_CHANNEL_KEYS = ['pay_channel', 'pay_channel_name', '支付通道', '通道', '收单通道', '支付渠道'];
const COHORT_DUE_KEYS = ['due_count', '应扣数', '应扣笔数', '待扣数'];
const COHORT_PAID_KEYS = ['paid_count', '扣费成功数', '成功数', '扣款成功数', '续费成功数'];
const COHORT_AMOUNT_KEYS = ['paid_amount', '扣费成功金额', '成功金额', '续费金额'];
const COHORT_TERMINATE_KEYS = ['terminate_count', '解约数', '退订数'];
const COHORT_REFUND_KEYS = ['refund_count', '退款数', '续费退款数'];

/** 'YYYY-MM'：接受 2026-05 / 2026/5 / 202605 / 2026年5月 几种常见写法 */
function parseCohortMonth(value) {
  const text = String(value === undefined || value === null ? '' : value).trim();
  if (!text) return '';
  let m = text.match(/^(\d{4})[-/年.]?\s*(\d{1,2})/);
  if (!m) m = text.match(/^(\d{4})(\d{2})$/);
  if (!m) return '';
  const month = Number(m[2]);
  if (!(month >= 1 && month <= 12)) return '';
  return `${m[1]}-${String(month).padStart(2, '0')}`;
}

function toIntOrNull(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.round(n));
}
function toAmountOrNull(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

function extractRowDim(raw) {
  return {
    channelCode: norm(getCell(raw, ['channel_code', '渠道编码'])),
    channelName: String(getCell(raw, ['channel_name', '渠道名称', '渠道'])).trim(),
    productCode: norm(getCell(raw, ['product_code', '产品编码', 'sku', 'sku_code', 'SKU编码', 'SKU编号', '商品编码'])),
    productName: String(getCell(raw, ['product_name', '产品名称', '产品', 'sku_name', 'SKU名称', '商品名称'])).trim(),
  };
}

const STRICT_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_KEYS = ['stat_date', '日期', '统计日期', '数据日期', '月份'];

/**
 * 严格日期解析（2026-09-04 M2）：解析不出来一律返回 ''，由调用方按行报错。
 *
 * 此前走 parseBusinessDate 的宽松兜底：取不到 → 今天；「9.1」→ 2001-09-01；
 * 「总计」这类非日期 → 'Invalid date' 直接落库。与 ASO 2026-09-02 那次事故同源——
 * 日期是日报行的身份，猜错了就是把数据写到别的日子且毫无提示。
 * 只认：Date 对象 / Excel 序列号 / 带年月日的文本（2026-09-01、2026/9/1、2026.9.1、2026年9月1日、20260901，
 * 可带时间尾巴）。没有年份、只有年月、日历不合法（2 月 30 日）的一律拒绝。
 */
function formatDate(v) {
  if (v === undefined || v === null || v === '') return '';
  if (v instanceof Date) {
    const s = parseBusinessDate(v, '');
    return STRICT_DATE_RE.test(String(s)) ? s : '';
  }
  if (typeof v === 'number') {
    return (v > 40000 && v < 60000) ? excelSerialToDateString(v) : '';
  }
  const text = String(v).trim();
  let m = text.match(/^(\d{4})[-/.年]\s*(\d{1,2})[-/.月]\s*(\d{1,2})\s*[日号]?(?:[T\s].*)?$/);
  if (!m) m = text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return '';
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * 调用方是否有资格「建字典 + 定单价」（2026-09-02 审计 M-10）。
 *
 * 问题：auto_create_dim 默认 true，于是只有 cps.channel_upload 的渠道账号一次导入就能
 * 自动创建 cps_channels / cps_products 字典行——而 POST /cps/products 本身要求 cps.admin
 * （routes/index.js）。同一件事换个入口就不要权限了。每行的「单价/产品金额」列还会直接
 * 参与 buildDerivedFields 派生金额，等于让渠道自己定义我方收入口径。
 *
 * 判定顺序（默认安全）：
 *  1. 调用方显式传 can_admin_dim（控制器可由 req.access.permissions.includes('cps.admin') 得出）——最准，优先；
 *  2. 传了 caller_permissions 数组就自己查 cps.admin；
 *  3. 都没传时按已有上下文推断：cpsController.importMetrics 对渠道范围账号强制
 *     source='channel_excel_import'（客户端字段覆盖不了），这是渠道侧唯一可靠的存量信号。
 *     这一步是过渡措施，控制器补传 can_admin_dim 后即可去掉。
 */
function callerCanManageDim(opts) {
  if (opts.can_admin_dim !== undefined) return opts.can_admin_dim === true;
  if (Array.isArray(opts.caller_permissions)) return opts.caller_permissions.includes('cps.admin');
  return String(opts.source || '') !== 'channel_excel_import';
}

// 渠道侧遇到未知维度时的提示：告诉他们该找谁，而不是留一句「未知产品」让人反复重传
const UNKNOWN_DIM_HINT = '（当前账号无权自动创建字典，请联系管理员先在 CPS 管理中建好渠道/产品再导入）';

async function importFromExcel(filePath, opts = {}) {
  const wb = await readWorkbook(filePath);
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = sheetToJson(sheet, { defval: '' });
  if (!rows.length) {
    return {
      success: 0,
      skip: 0,
      error: 1,
      total: 0,
      errors: ['空文件'],
      created_channels: [],
      created_products: [],
      affected_dates: [],
      affected_channel_ids: [],
    };
  }

  const canManageDim = callerCanManageDim(opts);
  const autoCreateChannels = canManageDim && opts.auto_create_dim !== false;
  // 控制器只从服务端权限上下文传入此开关；必须绑定渠道，产品白名单仍优先。
  const canCreateProducts = canManageDim || (opts.can_create_products === true && Number(opts.forced_channel_id) > 0);
  const autoCreateProducts = canCreateProducts && opts.auto_create_dim !== false;
  const forcedChannelId = opts.forced_channel_id ? Number(opts.forced_channel_id) : null;
  const allowedProductIds = Array.isArray(opts.allowed_product_ids)
    ? opts.allowed_product_ids.map(Number).filter(Number.isFinite)
    : null;
  // 上传时显式指定的日期是人给的，可作为「行里没有日期列」的兜底，但它自己也必须是合法日期。
  // 不再拿首行日期当全表兜底（2026-09-04 M2）：第二行起的空日期会静默继承首行，
  // 与 ASO「整批记成导入当天」是同一类事故；行里取不到日期就按行报错。
  let statDate = '';
  if (opts.stat_date !== undefined && opts.stat_date !== null && String(opts.stat_date).trim() !== '') {
    statDate = formatDate(opts.stat_date);
    if (!statDate) {
      return {
        success: 0, skip: rows.length, error: 1, total: rows.length,
        errors: [`上传指定的日期无法识别(${String(opts.stat_date).slice(0, 20)})，请用 YYYY-MM-DD`],
        created_channels: [], created_products: [], affected_dates: [], affected_channel_ids: [],
      };
    }
  }

  let channels = await CpsChannel.findAll({ where: { status: 'active' } });
  let products = await CpsProduct.findAll({ where: { status: 'active' } });
  // 支付通道：只匹配已建档的通道，**绝不自动创建**。红线是按支付通道算的，
  // 让上报方随手造一个通道名等于把红线的分母交给对方定义（与 pickFlowDims 同一条约束）。
  const payChannels = await CpsPayChannel.findAll({ where: { status: 'active' } });
  const payByName = new Map(payChannels.map(p => [norm(p.name), p]));
  const payByCode = new Map(payChannels.map(p => [norm(p.code), p]));
  const resolvePayChannel = (raw) => {
    const text = norm(getCell(raw, PAY_CHANNEL_KEYS));
    if (!text) return { id: null, raw: '' };
    const hit = payByName.get(text) || payByCode.get(text);
    return { id: hit ? hit.id : null, raw: text };
  };

  const rebuildMaps = () => {
    const channelByCode = new Map(channels.map(c => [norm(c.code), c]));
    const channelByName = new Map(channels.map(c => [norm(c.name), c]));
    const productByCode = new Map(products.map(p => [norm(p.code), p]));
    const productByName = new Map(products.map(p => [norm(p.name), p]));
    return { channelByCode, channelByName, productByCode, productByName };
  };

  let maps = rebuildMaps();
  const needChannels = new Map();
  const needProducts = new Map();

  for (const raw of rows) {
    const dim = extractRowDim(raw);
    const hasChannel = (dim.channelCode && maps.channelByCode.has(dim.channelCode)) || (dim.channelName && maps.channelByName.has(norm(dim.channelName)));
    const hasProduct = (dim.productCode && maps.productByCode.has(dim.productCode)) || maps.productByName.has(norm(dim.productName || dim.productCode));
    if (!forcedChannelId && !hasChannel && dim.channelName) needChannels.set(norm(dim.channelName), dim.channelName);
    const rowDateCell = getCell(raw, DATE_KEYS);
    const usableRow = canManageDim || (STRICT_DATE_RE.test(rowDateCell !== '' ? formatDate(rowDateCell) : statDate) && getCell(raw, PERIOD_KEYS) === '');
    if (usableRow && !allowedProductIds?.length && !hasProduct && (dim.productName || dim.productCode)) {
      needProducts.set(dim.productCode ? `code:${dim.productCode}` : `name:${norm(dim.productName)}`, dim);
    }
  }

  const created_channels = [];
  const created_products = [];

  if (autoCreateChannels) {
    for (const name of needChannels.values()) {
      const ch = await createWithUniqueCode(CpsChannel, name, 'ch', (code) => ({ code, name, status: 'active' }));
      channels.push(ch);
      created_channels.push({ id: ch.id, code: ch.code, name: ch.name });
    }
  }
  if (autoCreateProducts && (!forcedChannelId || channels.some(c => Number(c.id) === forcedChannelId))) {
    for (const dim of needProducts.values()) {
      const name = dim.productName || dim.productCode;
      // 多行同 SKU / 名称只建一次；显式 SKU 编码保留，只有名称时沿用自动编码。
      if (products.some(p => (dim.productCode && norm(p.code) === dim.productCode) || norm(p.name) === norm(name))) continue;
      const values = { name, unit_price: dim.productName ? priceFromName(name) || 0 : 0, status: 'active' };
      let pr, created = true;
      if (dim.productCode) {
        if (dim.productCode.length > 64 || name.length > 100) continue;
        [pr, created] = await CpsProduct.findOrCreate({ where: { code: dim.productCode }, defaults: values });
      } else {
        pr = await createWithUniqueCode(CpsProduct, name, 'pr', code => ({ code, ...values }));
      }
      if (pr.status !== 'active') continue;
      products.push(pr);
      if (created) created_products.push({ id: pr.id, code: pr.code, name: pr.name });
    }
  }
  if (autoCreateChannels || autoCreateProducts) maps = rebuildMaps();

  let success = 0, skip = 0;
  const errors = [];
  // 字典缺价的产品：每个产品只提醒一次，随导入结果回显给上传者
  const priceNotes = new Map();
  const notePrice = (pr, priced) => {
    if (priceNotes.has(pr.id)) return;
    const how = priced.source === 'name' ? `按名称推断 ¥${priced.price}`
      : priced.source === 'given_fallback' ? `按文件里的单价 ¥${priced.price}`
        : '按 0 计算';
    priceNotes.set(pr.id, `产品「${pr.name}」字典单价为 0，本次金额${how} —— 请管理员到 CPS 管理 → 产品 补上单价${priced.source === 'none' ? '后重传' : ''}`);
  };
  let lastChannelName = '';
  let lastChannelCode = '';
  const affectedDates = new Set();
  const affectedChannelIds = new Set();
  // 队列台账（带「期数」的行）单独计数：它们不是日报行，不该混进 success
  let cohortRows = 0;
  const payChannelMatched = new Set();
  const payChannelUnknown = new Set();

  for (const raw of rows) {
    try {
      const dim = extractRowDim(raw);
      if (forcedChannelId) {
        if (!dim.productName && !dim.productCode) {
          if (opts.default_product_id) {
            dim.productId = Number(opts.default_product_id);
          } else {
            skip++; continue;
          }
        }
      } else {
        // 合并行：如果当前行没有渠道信息，沿用上一行
        if (!dim.channelName && !dim.channelCode) {
          dim.channelName = lastChannelName;
          dim.channelCode = lastChannelCode;
        } else {
          lastChannelName = dim.channelName;
          lastChannelCode = dim.channelCode;
        }
        // 跳过完全空行
        if (!dim.channelName && !dim.channelCode && !dim.productName && !dim.productCode) { skip++; continue; }
      }

      const ch = forcedChannelId
        ? channels.find(c => Number(c.id) === forcedChannelId)
        : maps.channelByCode.get(dim.channelCode) || maps.channelByName.get(norm(dim.channelName));
      const pr = dim.productId
        ? products.find(p => Number(p.id) === dim.productId)
        : maps.productByCode.get(dim.productCode) || maps.productByName.get(norm(dim.productName || dim.productCode));

      const dimHint = canManageDim ? '' : UNKNOWN_DIM_HINT;
      if (!ch) { errors.push(`行 ${raw.__rowNum__ || '?'}: 未知渠道 ${dim.channelCode || dim.channelName || '(空)'}${dimHint}`); skip++; continue; }
      const productHint = canCreateProducts ? '（请检查 SKU 编码/名称、日期和产品授权范围）' : dimHint;
      if (!pr) { errors.push(`行 ${raw.__rowNum__ || '?'}: 未知产品 ${dim.productCode || dim.productName || '(空)'}${productHint}`); skip++; continue; }
      if (allowedProductIds?.length && !allowedProductIds.includes(Number(pr.id))) {
        errors.push(`行 ${raw.__rowNum__ || '?'}: 产品不在当前账号授权范围`);
        skip++;
        continue;
      }

      // 行日期（2026-09-04 M2）：每行独立解析；取不到就用上传时显式指定的日期，两者都没有或解析不出
      // → 日报行报错跳过（见下方校验），绝不兜底成今天/首行。队列行只在缺「签约月」时才需要它。
      const rowDateCell = getCell(raw, DATE_KEYS);
      const rowDate = rowDateCell !== '' ? formatDate(rowDateCell) : statDate;

      // ── 期数列（2026-09-03 一期）：带「期数」的行是**续费队列台账**，不是日报行 ──
      // 为什么必须分流而不是写进 cps_daily_metrics：日报表的唯一键是 (日期,渠道,产品)，
      // 同一天同一产品的第 1/2/3 期会互相覆盖，最后只剩一行还看不出少了什么。
      // 队列台账有自己的唯一键 (签约月,渠道,产品,支付通道,期数)，两边互不干扰。
      const periodRaw = getCell(raw, PERIOD_KEYS);
      if (String(periodRaw).trim() !== '') {
        const periodNo = Number(periodRaw);
        if (!Number.isInteger(periodNo) || periodNo < 1 || periodNo > 60) {
          errors.push(`行 ${raw.__rowNum__ || '?'}: 期数需为 1-60 的整数（填的是 ${periodRaw}）`);
          skip++; continue;
        }
        if (!canManageDim) {
          // 队列台账属于内部研究台，渠道账号一律不可写（与 cpsResearchController 同一条边界）
          errors.push(`行 ${raw.__rowNum__ || '?'}: 当前账号无权写入续费队列台账（期数列）`);
          skip++; continue;
        }
        // 签约月：优先显式列；缺省按「扣费月 − 期数」反推 —— 第 k 期发生在签约后第 k 个月
        let cohortMonth = parseCohortMonth(getCell(raw, COHORT_MONTH_KEYS));
        if (!cohortMonth && STRICT_DATE_RE.test(String(rowDate))) {
          const [yy, mm] = String(rowDate).slice(0, 7).split('-').map(Number);
          const d = new Date(Date.UTC(yy, mm - 1 - periodNo, 1));
          cohortMonth = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
        }
        if (!cohortMonth) {
          errors.push(`行 ${raw.__rowNum__ || '?'}: 有期数但推不出签约月（请补「签约月」列或「日期」列）`);
          skip++; continue;
        }
        const pay = resolvePayChannel(raw);
        if (pay.raw && !pay.id) {
          // 通道写了但没建档：这行不能落成 pay_channel_id=NULL——建档后重导会以另一把键再落一行，
          // 队列曲线直接翻倍且肉眼看不出（2026-09-03 复审 S2）。报错跳过，先去研究台建档再导。
          payChannelUnknown.add(pay.raw);
          errors.push(`行 ${raw.__rowNum__ || '?'}: 支付通道「${pay.raw}」未建档，队列行已跳过`);
          skip++; continue;
        }
        if (pay.id) payChannelMatched.add(pay.id);
        const key = {
          cohort_month: cohortMonth,
          channel_id: ch.id,
          product_id: pr.id,
          pay_channel_id: pay.id,
          period_no: periodNo,
        };
        const values = {
          due_count: toIntOrNull(getCell(raw, COHORT_DUE_KEYS)),
          paid_count: toIntOrNull(getCell(raw, COHORT_PAID_KEYS)),
          paid_amount: toAmountOrNull(getCell(raw, COHORT_AMOUNT_KEYS)),
          terminate_count: toIntOrNull(getCell(raw, COHORT_TERMINATE_KEYS)),
          refund_count: toIntOrNull(getCell(raw, COHORT_REFUND_KEYS)),
        };
        const existing = await CpsRenewalCohort.findOne({ where: key });
        if (existing) await existing.update(values);
        else await CpsRenewalCohort.create({ ...key, ...values });
        cohortRows++;
        continue;   // 队列行到此为止，绝不落 cps_daily_metrics
      }

      // 日报行的日期必须是合法的 YYYY-MM-DD（与 ASO 导入同一条守卫）：落库前校验，宁可少一行也不写错日子
      if (!STRICT_DATE_RE.test(String(rowDate))) {
        errors.push(rowDateCell === ''
          ? `行 ${raw.__rowNum__ || '?'}: 没找到日期列（表头需含「日期」）且上传时未指定日期，已跳过`
          : `行 ${raw.__rowNum__ || '?'}: 日期无法识别(${String(rowDateCell).slice(0, 20)})，请用 YYYY-MM-DD，已跳过`);
        skip++; continue;
      }

      const parseStrictCount = (keys, colLabel) => {
        const v = getCell(raw, keys);
        if (v === '' || v === null || v === undefined) return 0;
        const cleaned = typeof v === 'string' ? v.trim().replace(/,/g, '') : v;
        if (cleaned === '') return 0;
        const n = Number(cleaned);
        if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
          throw new Error(`列「${colLabel}」含非法计数值(${String(v).slice(0, 20)})`);
        }
        return n;
      };
      const payload = {
        // 计数列也走 getCell：表头带括号/反引号/星号时精确匹配会静默落成 0（复审 R2 实证）
        new_sign_count: parseStrictCount(['new_sign_count', '新签数', '新签约数'], '新签数'),
        new_terminate_count: parseStrictCount(['new_terminate_count', '解约数', '新签解约数'], '解约数'),
        new_refund_count: parseStrictCount(['new_refund_count', '新签退款数'], '新签退款数'),
        renewal_count: parseStrictCount(['renewal_count', '续费数', '续费订单'], '续费数'),
        renewal_refund_count: parseStrictCount(['renewal_refund_count', '续费退款数', '续费退款'], '续费退款数'),
        after_sale_refund_count: parseStrictCount(['after_sale_refund_count', '售后退款数'], '售后退款数'),
        complaint_count: parseStrictCount(['complaint_count', '客诉数'], '客诉数'),
      };

      const importSource = opts.source || 'admin_excel_import';
      const input = cpsCalc.sanitizeInput(payload);
      // 单价直接进 buildDerivedFields 派生出全部金额口径，等同于「定价权」，
      // 因此只有 cps.admin 才能用 Excel 列覆盖；渠道侧一律以产品字典里的单价为准。
      // 字典价为 0 时不能再让整行金额归零（2026-09-04 热修）：渠道侧先用文件里的单价兜底、
      // 再按名称推断，并把「字典缺价」记进 price_notes 提醒管理员去补。
      const givenPrice = Number(getCell(raw, ['unit_price', '单价', '产品金额', '产品单价']) || 0);
      const priced = resolveUnitPrice({ dictPrice: pr.unit_price, givenPrice, name: pr.name, canOverride: canManageDim });
      const unitPrice = priced.price;
      if (priced.source !== 'given' && priced.source !== 'dict') notePrice(pr, priced);
      const derived = cpsCalc.buildDerivedFields({ ...input, unit_price: unitPrice });

      // Excel 中可能包含原始的"实际订单数/金额"和"有效签约数/金额"，优先使用原始值
      const excelActualCount = numCell(raw, ['actual_count', '实际订单数']);
      const excelActualAmount = numCell(raw, ['actual_amount', '实际订单金额']);
      const excelEffectiveCount = numCell(raw, ['effective_count', '有效签约数']);
      const excelEffectiveAmount = numCell(raw, ['effective_amount', '有效收入']);
      const excelNewSignAmount = numCell(raw, ['new_sign_amount', '新签约金额']);
      const excelNewRefundAmount = numCell(raw, ['new_refund_amount', '新签退款金额']);
      const excelRenewalAmount = numCell(raw, ['renewal_amount', '续费金额']);
      const excelRenewalRefundAmount = numCell(raw, ['renewal_refund_amount', '续费退款金额']);

      // B03 安全边界：仅管理员(canManageDim)允许用 Excel 原始金额/实际有效数覆盖派生口径，与手工录入(cpsController)保持一致；渠道用户一律走单价×计数的派生公式
      if (canManageDim) {
        if (excelActualCount !== null && Number.isFinite(excelActualCount)) { derived.actual_count = excelActualCount; }
        if (excelActualAmount !== null && Number.isFinite(excelActualAmount)) { derived.actual_amount = excelActualAmount; }
        if (excelEffectiveCount !== null && Number.isFinite(excelEffectiveCount)) { derived.effective_count = excelEffectiveCount; }
        if (excelEffectiveAmount !== null && Number.isFinite(excelEffectiveAmount)) { derived.effective_amount = excelEffectiveAmount; }
        if (excelNewSignAmount !== null && Number.isFinite(excelNewSignAmount)) { derived.new_sign_amount = excelNewSignAmount; }
        if (excelNewRefundAmount !== null && Number.isFinite(excelNewRefundAmount)) { derived.new_refund_amount = excelNewRefundAmount; }
        if (excelRenewalAmount !== null && Number.isFinite(excelRenewalAmount)) { derived.renewal_amount = excelRenewalAmount; }
        if (excelRenewalRefundAmount !== null && Number.isFinite(excelRenewalRefundAmount)) { derived.renewal_refund_amount = excelRenewalRefundAmount; }
      }
      // 支付通道列（2026-09-03 一期）：cps_daily_metrics.pay_channel_id 生产全 NULL，
      // 于是 8 月「支付通道风控」这个根因维度在系统里根本不存在。补上导入通路。
      // 只有 cps.admin 能写：红线按支付通道算，分母维度不能由上报方自报（同 pickFlowDims）。
      const flowDims = {};
      if (canManageDim) {
        const pay = resolvePayChannel(raw);
        if (pay.raw && !pay.id) payChannelUnknown.add(pay.raw);
        if (pay.id) { flowDims.pay_channel_id = pay.id; payChannelMatched.add(pay.id); }
      }

      // rowDate 已在上方按行解析并校验，支持多日期导入
      const where = { stat_date: rowDate, channel_id: ch.id, product_id: pr.id };
      const tx = await writeTx();
      try {
        let row = await CpsDailyMetric.findOne({ where, paranoid: false, transaction: tx, systemBypass: 'cpsImportService：已校验渠道写权限后的唯一键查重' });
        if (row) {
          if (row.deleted_at) {
            await CpsDailyMetricSnapshot.create({
              metric_id: row.id, stat_date: row.stat_date, channel_id: row.channel_id, product_id: row.product_id,
              version: row.version, payload_json: JSON.stringify(row.toJSON()),
              changed_by: opts.uploader_id, changed_by_name: opts.uploader_name, change_reason: 'hard_delete_before_reimport',
            }, { transaction: tx });
            await row.destroy({ force: true, transaction: tx });
            row = await CpsDailyMetric.create({ ...where, ...input, ...derived, ...flowDims, unit_price: unitPrice, source: importSource, uploader_id: opts.uploader_id, uploader_name: opts.uploader_name, version: 1 }, { transaction: tx });
          } else {
            await CpsDailyMetricSnapshot.create({
              metric_id: row.id, stat_date: row.stat_date, channel_id: row.channel_id, product_id: row.product_id,
              version: row.version, payload_json: JSON.stringify(row.toJSON()),
              changed_by: opts.uploader_id, changed_by_name: opts.uploader_name, change_reason: importSource,
            }, { transaction: tx });
            await row.update({ ...input, ...derived, ...flowDims, unit_price: unitPrice, source: importSource, uploader_id: opts.uploader_id, uploader_name: opts.uploader_name, version: row.version + 1 }, { transaction: tx });
          }
        } else {
          await CpsDailyMetric.create({ ...where, ...input, ...derived, ...flowDims, unit_price: unitPrice, source: importSource, uploader_id: opts.uploader_id, uploader_name: opts.uploader_name, version: 1 }, { transaction: tx });
        }
        await tx.commit();
      } catch (txErr) {
        await tx.rollback();
        throw txErr;
      }
      affectedDates.add(where.stat_date);
      affectedChannelIds.add(ch.id);
      success++;
    } catch (e) {
      errors.push(`行 ${raw.__rowNum__ || '?'}: ${e.message}`);
      skip++;
    }
  }

  // 支付通道名匹配不上时必须说出来：静默丢弃 = 红线维度继续全 NULL，
  // 而这正是 8 月「支付通道风控」看不见的直接原因。
  if (payChannelUnknown.size) {
    errors.push(`支付通道未匹配（需先在研究台建档）：${Array.from(payChannelUnknown).slice(0, 5).join('、')}`);
  }

  return {
    success,
    skip,
    error: errors.length ? 1 : 0,
    total: rows.length,
    errors: errors.slice(0, 20),
    created_channels,
    created_products,
    price_notes: [...priceNotes.values()],
    affected_dates: Array.from(affectedDates).sort(),
    affected_channel_ids: Array.from(affectedChannelIds),
    // 新增：队列台账行数与支付通道匹配情况（前端导入结果里要能看见）
    cohort_rows: cohortRows,
    pay_channel_matched: Array.from(payChannelMatched),
    pay_channel_unknown: Array.from(payChannelUnknown),
  };
}

module.exports = {
  importFromExcel,
  __private: {
    formatDate, callerCanManageDim, normalizeHeaderKey, getCell,
    parseCohortMonth, PERIOD_KEYS, COHORT_MONTH_KEYS, PAY_CHANNEL_KEYS, DATE_KEYS, STRICT_DATE_RE,
  },
};
