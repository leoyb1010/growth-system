const { Op } = require('sequelize');
const { readWorkbook, sheetToJson } = require('../utils/safeExcel');
const { sequelize, AsoProduct, AsoKeyword, AsoDailyKeywordMetric, AsoSnapshot, AsoImportLog } = require('../models');
const { writeTx } = require('../utils/writeTx'); // 写事务统一 IMMEDIATE（M3）
const asoCalc = require('./asoCalcService');
const { safeCode } = require('../utils/asoCode');
const { parseBusinessDate, todayString } = require('../utils/businessDate');

function norm(v) {
  return String(v || '').trim().toLowerCase();
}

// 表头归一：去掉零宽字符/BOM、反引号、星号、括号注释、冒号、空白。
//
// 为什么要做这件事（2026-09-02 ASO 需求同批修复）：用户的真实日报模板里，
// 日期列表头写的是「日期`」（尾部多一个反引号，多半是从别处粘贴带出来的）。
// getCell 原本是**精确匹配**，匹配不上就返回空，日期于是走了兜底 → 被替换成
// 「导入操作当天」。9 月 1 日的数据在 9 月 2 日导入，全被记成 9 月 2 日。
// 已复现：表头「日期」正常，「日期`」「统计日期」「日期(必填)」全部落成当天。
function normalizeHeaderKey(key) {
  return String(key || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')       // 零宽字符与 BOM
    .replace(/[`'"*]/g, '')                       // 粘贴常带出来的引号/星号
    .replace(/[（(【\[].*?[）)】\]]/g, '')          // 「日期(必填)」这类括号注释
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

// 日期列的所有可能写法。归一化之后「日期`」「日期(必填)」「统计日期」都会落到这里。
const DATE_KEYS = ['stat_date', '日期', '统计日期', '数据日期', 'date'];

/**
 * 解析行内日期。**取不到就返回空串让调用方报错，绝不兜底成今天**。
 *
 * 原实现是 parseBusinessDate(值, todayString())：值为空时静默返回当天。
 * 对「日报导入」这个场景这个兜底是错的——日报的日期就是数据的身份，
 * 猜错了会把昨天的数据写进今天，而且没有任何提示。宁可让这一行导入失败。
 * opts.stat_date（调用方显式指定的日期）仍可作为兜底，那是人明确给的。
 */
function resolveRowDate(raw, opts) {
  const cell = getCell(raw, DATE_KEYS);
  const explicit = cell === '' ? (opts && opts.stat_date) : cell;
  if (explicit === undefined || explicit === null || String(explicit).trim() === '') return '';
  return parseBusinessDate(explicit, '');
}

const DAILY_METRIC_VALUE_KEYS = [
  'search_index', '搜索指数', '热度',
  'popularity', '流行度',
  'initial_rank', '初始排名',
  'yesterday_rank', '昨日排名',
  'current_rank', '今日排名', '当前排名',
  'best_rank', '优化后最高', '最高排名',
  'yesterday_volume', '昨日量级',
  'today_volume', '今日量级', '量级', '实际完成量级',
  'cost_amount', '消耗金额', '消耗',
  'category_rank', '分类榜排名',
];

// —— 审计 R4 P0-4：预检与提交共用的严格数值/日期/重复校验 ——
// 以前 toInt/money 把非数字（bad/q/1,234）静默变 0，2026-02-30 通过「YYYY-MM-DD」正则后在
// Sequelize DATEONLY 里落成 'Invalid date'，同文件重复行一条新增一条更新却被记成功 2 条。
const DAILY_VALUE_FIELDS = [
  { key: 'search_index', label: '搜索指数', aliases: ['search_index', '搜索指数', '热度'], kind: 'int' },
  { key: 'popularity', label: '流行度', aliases: ['popularity', '流行度'], kind: 'int' },
  { key: 'yesterday_volume', label: '昨日量级', aliases: ['yesterday_volume', '昨日量级'], kind: 'int' },
  { key: 'today_volume', label: '今日量级', aliases: ['today_volume', '今日量级', '量级', '实际完成量级'], kind: 'int' },
  { key: 'cost_amount', label: '消耗金额', aliases: ['cost_amount', '消耗金额', '消耗'], kind: 'money' },
];
const DAILY_RANK_FIELDS = [
  { key: 'initial_rank', label: '初始排名', aliases: ['initial_rank', '初始排名'] },
  { key: 'yesterday_rank', label: '昨日排名', aliases: ['yesterday_rank', '昨日排名'] },
  { key: 'current_rank', label: '今日排名', aliases: ['current_rank', '今日排名', '当前排名'] },
  { key: 'best_rank', label: '优化后最高', aliases: ['best_rank', '优化后最高', '最高排名'] },
];
const NON_NUMERIC_RANK_MARKERS = new Set(['未覆盖', '无', '-', '--', 'N/A', 'n/a', 'NA', 'null']);

/** 真实日历日期：格式 YYYY-MM-DD 且年月日真实存在（拒 2026-02-30 / 2026-13-01 / 2026-00-10）。 */
function isRealYmd(statDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(statDate || ''))) return false;
  const [y, m, d] = statDate.split('-').map(Number);
  if (y < 2000 || y > 2199) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * 严格数字解析。返回 { ok, value, reason }：
 *  - 空值 → ok, null（列缺省）；数字/纯数字串 → ok, number；
 *  - 千分位逗号（1,234）、非数字（bad/q）、负数 → 不 ok，带原因供中文报错。
 */
function parseStrictNumber(rawValue) {
  if (rawValue === undefined || rawValue === null) return { ok: true, value: null };
  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) return { ok: false, reason: 'not_number' };
    if (rawValue < 0) return { ok: false, reason: 'negative' };
    return { ok: true, value: rawValue };
  }
  if (typeof rawValue === 'boolean') return { ok: false, reason: 'not_number' };
  const s = String(rawValue).trim();
  if (s === '') return { ok: true, value: null };
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return { ok: false, reason: 'comma' };
  if (!/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(s)) return { ok: false, reason: 'not_number' };
  const n = Number(s);
  if (!Number.isFinite(n)) return { ok: false, reason: 'not_number' };
  if (n < 0) return { ok: false, reason: 'negative' };
  return { ok: true, value: n };
}

function numberErrorMessage(label, raw, reason) {
  const shown = String(raw).slice(0, 20);
  if (reason === 'comma') return `${label}含千分位逗号（「${shown}」），请改为纯数字`;
  if (reason === 'negative') return `${label}不能为负数（「${shown}」）`;
  return `${label}不是有效数字（「${shown}」）`;
}

/**
 * 逐行校验指标数值。返回 { errors: string[], payload }。
 * payload 与提交时写入的 sanitized 字段一一对应（无效值已被拒绝，不会再静默变 0）。
 */
function validateDailyMetricValues(raw) {
  const errors = [];
  const payload = {};
  for (const f of DAILY_VALUE_FIELDS) {
    const rawValue = getCell(raw, f.aliases);
    const parsed = parseStrictNumber(rawValue);
    if (!parsed.ok) {
      errors.push(numberErrorMessage(f.label, rawValue, parsed.reason));
      payload[f.key] = 0;
      continue;
    }
    if (f.kind === 'int') {
      payload[f.key] = parsed.value === null ? 0 : Math.max(0, Math.round(parsed.value));
    } else {
      payload[f.key] = parsed.value === null ? 0 : Number(parsed.value.toFixed(2));
    }
  }
  for (const f of DAILY_RANK_FIELDS) {
    const rawValue = getCell(raw, f.aliases);
    if (rawValue === undefined || rawValue === null) { payload[f.key] = null; continue; }
    const s = String(rawValue).trim();
    if (s === '' || NON_NUMERIC_RANK_MARKERS.has(s)) { payload[f.key] = null; continue; }
    const parsed = parseStrictNumber(rawValue);
    if (!parsed.ok) {
      errors.push(numberErrorMessage(f.label, rawValue, parsed.reason));
      payload[f.key] = null;
      continue;
    }
    // 排名为 0 视作未上榜（与既有 parseRank 一致）；正数取整
    payload[f.key] = parsed.value > 0 ? Math.round(parsed.value) : null;
  }
  return { errors, payload };
}

const STRUCTURE_MARKER_RE = /^(?:总计|合计|汇总|小计|subtotal|total)$/i;
const HEADER_MARKER_RE = /^(?:日期|统计日期|stat_date|产品|产品名称|product_name|关键词|关键字|keyword|今日排名|当前排名|实际完成量级|消耗金额)$/i;

/**
 * 标准日报经常按产品分段，每段之间会夹重复表头、汇总行或只保留日期/产品的空分隔行。
 * 这些行没有可写入的关键词指标，应该安全跳过；但只要带任何排名/量级/金额，缺关键词仍是
 * 真数据错误，必须阻断原子提交，不能为了“能导入”而静默吞掉业务数值。
 */
function classifyDailyMetricRow(raw) {
  const values = Object.values(raw || {})
    .map((value) => String(value ?? '').trim())
    .filter(Boolean);
  const keywordText = String(getCell(raw, ['keyword', '关键词']) || '').trim();
  const headerMarkers = values.filter((value) => HEADER_MARKER_RE.test(value)).length;
  if (headerMarkers >= 2) return { ignored: true, reason: '重复表头' };
  if (values.some((value) => STRUCTURE_MARKER_RE.test(value))
    && (!keywordText || STRUCTURE_MARKER_RE.test(keywordText))) {
    return { ignored: true, reason: '汇总行' };
  }

  const hasMetricPayload = DAILY_METRIC_VALUE_KEYS.some((key) => {
    const value = getCell(raw, [key]);
    return value !== undefined && value !== null && String(value).trim() !== '';
  });
  if (!keywordText && !hasMetricPayload) return { ignored: true, reason: '空分隔行' };
  return { ignored: false, reason: null };
}

function formatDate(v) {
  return parseBusinessDate(v, todayString());
}

// 中文产品名称标准化映射，防止重复创建
const ASO_PRODUCT_CODE_MAP = {
  '词典': 'dict',
  '网易有道词典': 'dict',
  '有道词典': 'dict',
  'echo': 'echo',
  'Echo': 'echo',
  '翻译官': 'translator',
  '有道翻译官': 'translator',
};

function normalizeAsoProductName(name) {
  const s = String(name || '').trim();
  if (['网易有道词典', '有道词典'].includes(s)) return '词典';
  if (['有道翻译官'].includes(s)) return '翻译官';
  if (s.toLowerCase() === 'echo') return 'echo';
  return s;
}

function stableAsoCode(name) {
  return ASO_PRODUCT_CODE_MAP[String(name || '').trim()] || ASO_PRODUCT_CODE_MAP[normalizeAsoProductName(name)] || safeCode(name, 'aso_pr');
}

async function ensureProduct(name, code, transaction = null) {
  if (!name) return null;
  const normalizedName = normalizeAsoProductName(name);
  const finalCode = code || stableAsoCode(normalizedName);

  // 严格按名称查找
  let product = await AsoProduct.findOne({ where: { name: normalizedName }, transaction });
  if (product) {
    if (code && product.code !== code) await product.update({ code }, { transaction });
    return product;
  }

  // 降级按编码查找
  product = await AsoProduct.findOne({ where: { code: finalCode }, transaction });
  if (product) {
    if (product.name !== normalizedName) await product.update({ name: normalizedName }, { transaction });
    return product;
  }

  return AsoProduct.create({ code: finalCode, name: normalizedName, status: 'active' }, { transaction })
    .then(p => {
      // 成功创建产品后通知前端更新列表
      // 注意：这里由于是后端Service，无法直接操作前端Bus，但在导入结束返回后，前端会收到res
      return p;
    });
}

async function ensureKeyword(productId, keyword, keywordType, transaction = null) {
  if (!keyword || !productId) return null;
  const [kw] = await AsoKeyword.findOrCreate({
    where: { product_id: productId, keyword: String(keyword).trim() },
    defaults: { product_id: productId, keyword: String(keyword).trim(), keyword_type: keywordType || null, status: 'active' },
    transaction,
  });
  return kw;
}

// 同一解析器用于预检与提交；显式产品身份优先，缺省时才使用默认产品。
function resolveDailyProduct(raw, products, defaultId) {
  const name = normalizeAsoProductName(getCell(raw, ['product_name', '产品', '产品名称', 'App', '应用']));
  const code = String(getCell(raw, ['product_code', '产品编码', 'code'])).trim();
  const byName = name && products.find((p) => norm(normalizeAsoProductName(p.name)) === norm(name));
  const byCode = code && products.find((p) => norm(p.code) === norm(code));
  if ((byName && byCode && byName.id !== byCode.id) || (byCode && name && norm(normalizeAsoProductName(byCode.name)) !== norm(name))) throw new Error('产品名称与编码不一致，请核对产品');
  if (byName || byCode) return byName || byCode;
  if (name) return { id: null, name, code: code || stableAsoCode(name) };
  if (code) throw new Error(`无法识别产品编码：${code}`);
  return products.find((p) => Number(p.id) === Number(defaultId)) || null;
}

async function previewDailyMetrics(filePath, opts = {}) {
  const wb = await readWorkbook(filePath);
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = sheetToJson(sheet, { defval: '' });
  if (!rows.length) return {
    total: 0, create: 0, update: 0, skip: 0,
    ignored_count: 0, ignored_rows: [], errors: ['空文件'], sample: [], can_commit: false,
  };

  const [products, keywords] = await Promise.all([
    AsoProduct.findAll({ raw: true }),
    AsoKeyword.findAll({ raw: true }),
  ]);
  const byKeyword = new Map(keywords.map((item) => [`${item.product_id}|${String(item.keyword).trim()}`, item]));

  const parsed = [];
  const errors = [];
  const ignoredRows = [];
  const newProducts = new Set();
  const newKeywords = new Set();
  const seenRowKeys = new Map();   // 同文件重复行：key → 首次出现的行号（审计 R4 P0-4）
  for (let index = 0; index < rows.length; index++) {
    const raw = rows[index];
    const rowNumber = raw.__rowNum__ || index + 2;
    const structure = classifyDailyMetricRow(raw);
    if (structure.ignored) {
      ignoredRows.push({ row: rowNumber, reason: structure.reason });
      continue;
    }
    let plannedProduct;
    try { plannedProduct = resolveDailyProduct(raw, products, opts.default_product_id); }
    catch (err) { errors.push(`第 ${rowNumber} 行：${err.message}`); continue; }
    const product = plannedProduct?.id ? plannedProduct : null;
    const keywordText = String(getCell(raw, ['keyword', '关键词']) || '').trim();
    const statDate = resolveRowDate(raw, opts);
    if (!plannedProduct) { errors.push(`第 ${rowNumber} 行：无法识别产品`); continue; }
    if (!keywordText) { errors.push(`第 ${rowNumber} 行：缺少关键词`); continue; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(statDate) || !isRealYmd(statDate)) {
      // 分清三种失败：表头没认出来（整列都取不到）、格式识别不了、以及格式对但日历上不存在（2026-02-30）
      // 前者是模板问题、一改全好；后者只是个别行。提示必须让人看得出是哪一种。
      const rawCell = getCell(raw, DATE_KEYS);
      if (rawCell === '') {
        errors.push(`第 ${rowNumber} 行：没找到日期列（表头需含「日期」；当前表头：${Object.keys(raw).slice(0, 8).join('、') || '空'}）`);
      } else if (/^\d{4}-\d{2}-\d{2}$/.test(statDate)) {
        errors.push(`第 ${rowNumber} 行：日期不存在（${statDate}，请核对年月日）`);
      } else {
        errors.push(`第 ${rowNumber} 行：日期无法识别（${String(rawCell).slice(0, 20)}）`);
      }
      continue;
    }

    if (!product) newProducts.add(plannedProduct.name);
    const keyword = product ? byKeyword.get(`${product.id}|${keywordText}`) : null;
    if (!keyword) newKeywords.add(`${plannedProduct.name}|${keywordText}`);

    // 同文件重复行：同一 (日期, 产品, 关键词) 出现两次 → 阻断提交，
    // 否则提交时两条会互相覆盖，成功计数与实际落库行数不一致。
    const rowKey = `${statDate}|${product ? `id:${product.id}` : `name:${norm(plannedProduct.name)}`}|${keyword ? `kid:${keyword.id}` : `kw:${keywordText}`}`;
    if (seenRowKeys.has(rowKey)) {
      errors.push(`第 ${rowNumber} 行：与第 ${seenRowKeys.get(rowKey)} 行重复（同日期、同产品、同关键词）`);
      continue;
    }
    seenRowKeys.set(rowKey, rowNumber);

    // 数值格式严格校验（1,234 / bad / q / 负数不再是静默 0）
    const values = validateDailyMetricValues(raw);
    if (values.errors.length) {
      errors.push(`第 ${rowNumber} 行：${values.errors.join('；')}`);
      continue;
    }

    parsed.push({ index, rowNumber, statDate, product: plannedProduct, keywordText, keyword });
  }

  const existingMetrics = await AsoDailyKeywordMetric.findAll({
    where: parsed.length ? {
      stat_date: { [Op.in]: [...new Set(parsed.map((item) => item.statDate))] },
      product_id: { [Op.in]: [...new Set(parsed.map((item) => item.product.id).filter(Boolean))] },
      keyword_id: { [Op.in]: [...new Set(parsed.map((item) => item.keyword?.id).filter(Boolean))] },
    } : { id: -1 },
    attributes: ['stat_date', 'product_id', 'keyword_id'],
    raw: true,
  });
  const existingKeys = new Set(existingMetrics.map((item) => `${item.stat_date}|${item.product_id}|${item.keyword_id}`));
  const withAction = parsed.map((item) => {
    const key = `${item.statDate}|${item.product.id}|${item.keyword?.id}`;
    const action = item.product.id && item.keyword?.id && existingKeys.has(key) ? '更新' : '新增';
    return { row: item.rowNumber, date: item.statDate, product: item.product.name, keyword: item.keywordText, action };
  });
  const sample = withAction.slice(0, 50);
  const update = withAction.filter((item) => item.action === '更新').length;
  return {
    total: rows.length,
    create: parsed.length - update,
    update,
    skip: rows.length - parsed.length,
    new_products: [...newProducts],
    new_keywords: newKeywords.size,
    ignored_count: ignoredRows.length,
    ignored_rows: ignoredRows.slice(0, 50),
    errors: errors.slice(0, 20),
    sample,
    can_commit: errors.length === 0 && parsed.length > 0,
  };
}

async function importDailyMetrics(filePath, opts = {}) {
  const wb = await readWorkbook(filePath);
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = sheetToJson(sheet, { defval: '' });
  if (!rows.length) return { success: 0, skip: 0, error: 1, total: 0, errors: ['空文件'] };

  const transaction = await writeTx();
  try {
  let success = 0, skip = 0, ignored = 0;
  const errors = [];
  const seenRowKeys = new Map();   // 同文件重复行：key → 首次出现的行号（审计 R4 P0-4）
  const productList = await AsoProduct.findAll({ raw: true, transaction });
  const productById = new Map(productList.map((p) => [p.id, p]));

  // 事务内批量预取关键词（审计 R4 新#3）：原实现每行 AsoKeyword.findOrCreate，
  // 1000 行导入实测 5 SQL/行（约 5000 条）。这里一次取回现有词表，缺的新词才 create。
  const keywordCache = new Map();
  const existingKeywords = await AsoKeyword.findAll({
    attributes: ['id', 'product_id', 'keyword'], raw: true, transaction,
  });
  for (const k of existingKeywords) {
    keywordCache.set(`${k.product_id}|${String(k.keyword).trim()}`, { id: k.id, product_id: k.product_id });
  }

  // 第一遍：逐行校验并收集待写项（与旧实现同一套错误文案/顺序；校验失败的行不进入写入阶段）。
  const prepared = [];
  for (let index = 0; index < rows.length; index++) {
    const raw = rows[index];
    const rowNumber = raw.__rowNum__ || index + 2;
    try {
      const structure = classifyDailyMetricRow(raw);
      if (structure.ignored) {
        ignored++;
        skip++;
        continue;
      }
      const planned = resolveDailyProduct(raw, productList, opts.default_product_id);
      let product = null;
      if (planned) {
        if (planned.id && productById.has(planned.id)) {
          product = productById.get(planned.id);
        } else if (planned.id) {
          product = await AsoProduct.findByPk(planned.id, { transaction });
          if (product) productById.set(product.id, product);
        } else {
          product = await ensureProduct(planned.name, planned.code, transaction);
          if (product && !productById.has(product.id)) {
            const plain = product.get ? product.get({ plain: true }) : product;
            productList.push(plain);
            productById.set(plain.id, product);
          }
        }
      }
      if (!product) {
        errors.push(`行 ${rowNumber}: 无法识别产品，请填写产品名称/编码或选择默认产品`);
        skip++; continue;
      }

      const keywordStr = String(getCell(raw, ['keyword', '关键词'])).trim();
      if (!keywordStr) { errors.push(`行 ${rowNumber}: 缺少关键词`); skip++; continue; }

      const statDate = resolveRowDate(raw, opts);
      // 校验日期合法：parseBusinessDate 对「总计/汇总」等非日期行会返回 'Invalid date'，
      // 不拦截会写入 stat_date='Invalid date' 脏行并占用唯一索引槽(历史上已产生 5 行脏数据)。
      // 此外必须是真实日历日期：2026-02-30 能过 YYYY-MM-DD 正则，但 DATEONLY 会落成 'Invalid date'。
      if (!/^\d{4}-\d{2}-\d{2}$/.test(statDate) || !isRealYmd(statDate)) {
        const rawCell = getCell(raw, DATE_KEYS) || (opts && opts.stat_date) || '';
        if (rawCell === '') {
          errors.push(`行 ${rowNumber}: 没找到日期列（表头需含「日期」），已跳过`);
        } else if (/^\d{4}-\d{2}-\d{2}$/.test(statDate)) {
          errors.push(`行 ${rowNumber}: 日期不存在（${statDate}），已跳过`);
        } else {
          errors.push(`行 ${rowNumber}: 日期无法识别(${String(rawCell).slice(0, 20)})，已跳过`);
        }
        skip++; continue;
      }
      // 移除日期晚于今天的限制（系统调整 3.0）
      // if (statDate > todayString()) { errors.push(`${keywordStr}: 日期不能晚于今天`); skip++; continue; }

      // 同文件重复行：同一 (日期, 产品, 关键词) 出现两次 → 阻断提交。
      // 否则第二条会覆盖第一条，返回的 success 数量大于实际落库行数（审计 R4 P0-4）。
      const rowKey = `${statDate}|${product.id}|${keywordStr}`;
      if (seenRowKeys.has(rowKey)) {
        errors.push(`行 ${rowNumber}: 与第 ${seenRowKeys.get(rowKey)} 行重复（同日期、同产品、同关键词），已跳过`);
        skip++; continue;
      }
      seenRowKeys.set(rowKey, rowNumber);

      // 数值严格校验（1,234 / bad / q / 负数不再被静默写成 0）
      const values = validateDailyMetricValues(raw);
      if (values.errors.length) {
        errors.push(`行 ${rowNumber}: ${values.errors.join('；')}`);
        skip++; continue;
      }

      const keywordType = getCell(raw, ['keyword_type', '关键词类型', '分类']);
      const kwKey = `${product.id}|${keywordStr}`;
      let keyword = keywordCache.get(kwKey);
      if (!keyword) {
        // 新词：与原 ensureKeyword 的 findOrCreate 默认值一致（keyword_type 为空时 null，status active）
        const created = await AsoKeyword.create({
          product_id: product.id, keyword: keywordStr, keyword_type: keywordType || null, status: 'active',
        }, { transaction });
        keyword = { id: created.id, product_id: product.id };
        keywordCache.set(kwKey, keyword);
      }

      const sanitized = {
        keyword_status: getCell(raw, ['keyword_status', '关键词状态', '状态']) || null,
        ...values.payload,
      };
      const derived = asoCalc.buildDerivedDailyFields(sanitized);
      prepared.push({ statDate, product, keywordId: keyword.id, sanitized, derived });
    } catch (e) {
      errors.push(`行: ${e.message}`);
      skip++;
    }
  }

  // 事务内一次（按关键词分块）预取已存在的日报行（含软删）：原来是每行 findOne + create/update。
  const existingRowByKey = new Map();
  if (prepared.length) {
    const statDates = [...new Set(prepared.map((item) => item.statDate))];
    const productIds = [...new Set(prepared.map((item) => item.product.id))];
    const keywordIds = [...new Set(prepared.map((item) => item.keywordId))];
    const neededKeys = new Set(prepared.map((item) => `${item.statDate}|${item.product.id}|${item.keywordId}`));
    const CHUNK = 400; // 控制 SQLite 绑定变量个数
    for (let offset = 0; offset < keywordIds.length; offset += CHUNK) {
      const chunk = keywordIds.slice(offset, offset + CHUNK);
      // eslint-disable-next-line no-await-in-loop
      const found = await AsoDailyKeywordMetric.findAll({
        where: {
          stat_date: { [Op.in]: statDates },
          product_id: { [Op.in]: productIds },
          keyword_id: { [Op.in]: chunk },
        },
        paranoid: false, transaction,
      });
      for (const r of found) {
        const key = `${r.stat_date}|${r.product_id}|${r.keyword_id}`;
        if (neededKeys.has(key)) existingRowByKey.set(key, r);
      }
    }
  }

  // 第二遍：按原顺序写入（软删行先快照硬删再重建；已有行先快照再 update 版本 +1；其余 create）。
  for (const item of prepared) {
    const { statDate, product, keywordId, sanitized, derived } = item;
    try {
      const where = { stat_date: statDate, product_id: product.id, keyword_id: keywordId };
      const rowKey = `${statDate}|${product.id}|${keywordId}`;
      let row = existingRowByKey.get(rowKey) || null;

      if (row && row.deleted_at) {
        // 管理员已删除的错误数据：快照留痕 → 硬删除 → 重建（避免 restore 复活旧数据）
        await AsoSnapshot.create({
          record_type: 'aso_daily_keyword_metric',
          record_id: row.id,
          version: row.version,
          payload_json: JSON.stringify(row.toJSON()),
          changed_by: opts.uploader_id,
          changed_by_name: opts.uploader_name,
          change_reason: 'hard_delete_before_reimport',
        }, { transaction });
        await row.destroy({ force: true, transaction });
        row = null;
      }

      if (row) {
        await AsoSnapshot.create({
          record_type: 'aso_daily_keyword_metric',
          record_id: row.id,
          version: row.version,
          payload_json: JSON.stringify(row.toJSON()),
          changed_by: opts.uploader_id,
          changed_by_name: opts.uploader_name,
          change_reason: 'excel_import',
        }, { transaction });
        await row.update({
          ...sanitized, ...derived,
          source: 'excel_import',
          status: 'confirmed',
          uploader_id: opts.uploader_id,
          uploader_name: opts.uploader_name,
          version: row.version + 1,
        }, { transaction });
      } else {
        const created = await AsoDailyKeywordMetric.create({
          ...where, ...sanitized, ...derived,
          source: 'excel_import',
          status: 'confirmed',
          uploader_id: opts.uploader_id,
          uploader_name: opts.uploader_name,
          version: 1,
        }, { transaction });
        existingRowByKey.set(rowKey, created);
      }
      success++;
    } catch (e) {
      errors.push(`行: ${e.message}`);
      skip++;
    }
  }

  if (errors.length) {
    const validationError = new Error(`导入已取消：${errors[0]}`);
    validationError.importErrors = errors;
    throw validationError;
  }

  await AsoImportLog.create({
    import_type: 'daily_metrics',
    product_id: null,
    file_name: opts.file_name || 'unknown',
    status: errors.length ? 'partial' : 'success',
    row_count: rows.length,
    success_count: success,
    error_count: errors.length,
    error_message: errors.length ? errors.slice(0, 20).join('\n') : null,
    uploaded_by: opts.uploader_id,
    uploaded_by_name: opts.uploader_name,
  }, { transaction });

  await transaction.commit();
  return {
    success, skip, ignored_count: ignored,
    error: errors.length ? 1 : 0, total: rows.length, errors: errors.slice(0, 20),
  };
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    throw error;
  }
}

async function importKeywords(filePath, opts = {}) {
  const wb = await readWorkbook(filePath);
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = sheetToJson(sheet, { defval: '' });
  if (!rows.length) return { success: 0, error: 1, errors: ['空文件'] };

  let success = 0;
  const errors = [];
  for (const raw of rows) {
    try {
      const productName = getCell(raw, ['product_name', '产品', '产品名称']);
      let product = null;
      if (productName) {
        product = await ensureProduct(productName);
      } else if (opts.default_product_id) {
        product = await AsoProduct.findByPk(opts.default_product_id);
      }

      if (!product) {
        errors.push(`无法识别产品: ${productName || '未指定'}`);
        continue;
      }

      const keywordStr = String(getCell(raw, ['keyword', '关键词'])).trim();
      if (!keywordStr) continue;

      const [kw, created] = await AsoKeyword.findOrCreate({
        where: { product_id: product.id, keyword: keywordStr },
        defaults: {
          product_id: product.id,
          keyword: keywordStr,
          keyword_type: getCell(raw, ['keyword_type', '类型', '分类']) || 'custom',
          search_index: asoCalc.toInt(getCell(raw, ['search_index', '搜索指数'])),
          popularity: asoCalc.toInt(getCell(raw, ['popularity', '流行度'])),
          status: 'active'
        }
      });

      if (!created) {
        await kw.update({
          keyword_type: getCell(raw, ['keyword_type', '类型', '分类']) || kw.keyword_type,
          search_index: asoCalc.toInt(getCell(raw, ['search_index', '搜索指数'])) || kw.search_index,
          popularity: asoCalc.toInt(getCell(raw, ['popularity', '流行度'])) || kw.popularity,
        });
      }
      success++;
    } catch (e) {
      errors.push(`导入失败: ${e.message}`);
    }
  }
  return { success, total: rows.length, errors };
}

async function importBaselineMetrics(filePath, opts = {}) {
  const wb = await readWorkbook(filePath);
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = sheetToJson(sheet, { defval: '' });
  if (!rows.length) return { success: 0, error: 1, errors: ['空文件'] };

  let success = 0;
  const errors = [];
  const { AsoProductBaselineMetric } = require('../models');

  for (const raw of rows) {
    try {
      const productName = getCell(raw, ['product_name', '产品', '产品名称']);
      let product = null;
      if (productName) {
        product = await ensureProduct(productName);
      } else if (opts.default_product_id) {
        product = await AsoProduct.findByPk(opts.default_product_id);
      }

      if (!product) {
        errors.push(`无法识别产品: ${productName || '未指定'}`);
        continue;
      }

      const statDate = resolveRowDate(raw, {});
      // 移除日期晚于今天的限制（系统调整 3.0）
      // if (statDate > todayString()) { errors.push(`${keywordStr}: 日期不能晚于今天`); skip++; continue; }
      const payload = {
        product_id: product.id,
        stat_date: statDate,
        keyword_coverage: asoCalc.toInt(getCell(raw, ['keyword_coverage', '关键词覆盖数', '覆盖数'])),
        effective_keyword_coverage: asoCalc.toInt(getCell(raw, ['effective_keyword_coverage', '有效关键词覆盖数'])),
        effective_t3_keywords: asoCalc.toInt(getCell(raw, ['effective_t3_keywords', '有效 T3 关键词数', '有效T3'])),
        effective_t10_keywords: asoCalc.toInt(getCell(raw, ['effective_t10_keywords', '有效 T10 关键词数', '有效T10'])),
        overall_rank: asoCalc.toInt(getCell(raw, ['overall_rank', '总榜排名'])),
        category_rank: asoCalc.toInt(getCell(raw, ['category_rank', '分类榜排名'])),
        source: 'excel_import'
      };

      await AsoProductBaselineMetric.upsert(payload);
      success++;
    } catch (e) {
      errors.push(`导入失败: ${e.message}`);
    }
  }
  return { success, total: rows.length, errors };
}

module.exports = {
  previewDailyMetrics, importDailyMetrics, importKeywords, importBaselineMetrics,
  // 供单测直接验「表头识别 / 日期解析 / 数值与日期严格校验」这几件最容易静默出错的事
  __private: { normalizeHeaderKey, getCell, resolveRowDate, DATE_KEYS, isRealYmd, parseStrictNumber, validateDailyMetricValues },
};
