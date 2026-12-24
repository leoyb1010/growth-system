/**
 * LLM Provider 抽象层
 * OpenAI 兼容接口（本机 ai-gateway 的 cn/ 模型）
 */

const axios = require('axios');
const crypto = require('crypto');
const callLog = require('../../services/aiCallLogService');
const { logAICall } = callLog;
const { parseStructuredJSON, extractJSON } = require('../utils/aiOutputParser');
const { schemaFor, formatIssues } = require('../utils/aiZodSchemas');
const { groundStructured } = require('../utils/numberGrounding');
const { notifyAdmin } = require('../../services/adminAlertService');

// 2026-10-12:全站统一切到本机 ai-gateway(cli-proxy,launchd: com.leo.ai-gateway.cliproxy)
// 暴露的 OpenAI 兼容接口。BASE_URL 带不带 /v1 都可以。
const LLM_CONFIG = {
  provider: process.env.AI_LLM_PROVIDER || 'openai-compatible',
  apiKey: process.env.AI_LLM_API_KEY || '',
  model: process.env.AI_LLM_MODEL || 'cn/deepseek-v4.1-flash',
  baseUrl: (process.env.AI_LLM_BASE_URL || 'http://127.0.0.1:8319').replace(/\/+$/, '').replace(/\/v1$/, ''),
  // 推理模型的 reasoning token 可能计入 max_tokens,结构化 JSON 易截断,默认给 2048
  maxTokens: parseInt(process.env.AI_LLM_MAX_TOKENS) || 2048,
  temperature: parseFloat(process.env.AI_LLM_TEMPERATURE) || 0.5,
  // Gemini 4 不支持关闭思考；请求构建时将 none/minimal 映射为 low，
  // 其他模型保留原有行为。需要深度推理时可设 default/medium/high 或单次覆盖。
  reasoningEffort: process.env.AI_LLM_REASONING_EFFORT || 'none',
};

// 开启思考时,单次调用耗时约翻倍:超时下限抬到 90s,避免调用方的 15~30s 短超时误杀
const REASONING_TIMEOUT_FLOOR_MS = 90000;
function resolveTimeout(requested, effort, fallback) {
  const t = requested || fallback;
  return effort && effort !== 'none' ? Math.max(t, REASONING_TIMEOUT_FLOOR_MS) : t;
}

function normalizeBaseUrl(url) {
  return String(url || '').replace(/\/+$/, '').replace(/\/v1$/, '');
}

// 兜底链(2026-10-12):主模型失败(网络/超时/5xx/限流/鉴权/余额/空内容)时按顺序切换。
// AI_LLM_FALLBACK_MODELS:同一网关上的备选模型,逗号分隔,可用 @effort 指定思考档
//   (例 go/glm-5.3@low —— GLM-5.3 只支持思考模式,不接受 reasoning_effort=none)。
// AI_LLM_EXTERNAL_FALLBACK_*:网关整体挂掉时的最后一道,直连 DeepSeek 官方 API。
function parseFallbackModels(raw) {
  return String(raw || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
    .map((item) => {
      const [model, effort] = item.split('@');
      return { model: model.trim(), effort: (effort || '').trim() || null };
    });
}

// ai_call_logs.provider 是 VARCHAR(20)
const shortLabel = (prefix, model) => `${prefix}${String(model).replace(/^go\//, '')}`.slice(0, 20);

const LLM_TARGETS = [
  {
    label: LLM_CONFIG.provider,
    model: LLM_CONFIG.model,
    baseUrl: LLM_CONFIG.baseUrl,
    apiKey: LLM_CONFIG.apiKey,
    effort: null,
    primary: true,
  },
  ...parseFallbackModels(process.env.AI_LLM_FALLBACK_MODELS).map(({ model, effort }) => ({
    label: shortLabel('fb:', model),
    model,
    baseUrl: LLM_CONFIG.baseUrl,
    apiKey: LLM_CONFIG.apiKey,
    effort,
  })),
  ...(process.env.AI_LLM_EXTERNAL_FALLBACK_API_KEY ? [{
    label: 'fb:deepseek-api',
    model: process.env.AI_LLM_EXTERNAL_FALLBACK_MODEL || 'deepseek-v4-flash',
    baseUrl: normalizeBaseUrl(process.env.AI_LLM_EXTERNAL_FALLBACK_BASE_URL || 'https://api.deepseek.com'),
    apiKey: process.env.AI_LLM_EXTERNAL_FALLBACK_API_KEY,
    effort: process.env.AI_LLM_EXTERNAL_FALLBACK_REASONING_EFFORT || null,
  }] : []),
]
  .filter((t) => t.apiKey && t.model)
  .map((t) => ({ ...t, disabledUntil: 0 }));

// 鉴权失败的模型暂停 10 分钟再试(网关 key 偶发抖动不至于永久降级)
const AUTH_FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
const PRIMARY_FAILURE_WINDOW_MS = 10 * 60 * 1000;
const PRIMARY_FAILURE_THRESHOLD = 3;
let primaryFailures = 0;
let lastPrimaryFailureAt = 0;
let primaryFailureTimes = [];

// lastStatus 反映主模型;兜底情况见 getStatus().fallbacks / lastServedBy
const lastStatus = {
  configured: !!LLM_CONFIG.apiKey,
  available: !!LLM_CONFIG.apiKey,
  provider: LLM_CONFIG.provider,
  model: LLM_CONFIG.model,
  baseUrl: LLM_CONFIG.baseUrl,
  lastCheckedAt: null,
  lastError: LLM_CONFIG.apiKey ? null : 'config_missing',
  lastHttpStatus: null,
  lastServedBy: null,
};

function markSuccess(target, options = null) {
  if (target) target.disabledUntil = 0;
  lastStatus.lastServedBy = target ? target.model : LLM_CONFIG.model;
  // 调用方临时指定的模型成功，不等于默认主模型恢复：不能清空默认主模型的失败计数
  if (target && target.primary && options && options.model && options.model !== target.model) return;
  if (target && !target.primary) return;
  primaryFailures = 0;
  lastPrimaryFailureAt = 0;
  primaryFailureTimes = [];
  lastStatus.available = true;
  lastStatus.lastCheckedAt = new Date().toISOString();
  lastStatus.lastError = null;
  lastStatus.lastHttpStatus = null;
}

function classifyError(err) {
  const status = err.response?.status || null;
  if (status === 401 || status === 403) return { reason: 'auth_failed', status, available: false };
  // 402 余额不足：保持 available:true（充值后下次调用会 markSuccess 自动恢复；标记不可用则无自动恢复路径会永久降级）
  if (status === 402) return { reason: 'insufficient_balance', status, available: true };
  if (status === 429) return { reason: 'rate_limited', status, available: true };
  if (status >= 500) return { reason: 'upstream_error', status, available: true };
  if (status) return { reason: 'http_error', status, available: true };
  if (err.code === 'ECONNABORTED') return { reason: 'timeout', status: null, available: true };
  return { reason: 'network_error', status: null, available: true };
}

function friendlyReason(reason, status) {
  const suffix = status ? ` (${status})` : '';
  switch (reason) {
    case 'auth_failed':
      return `LLM API Key 鉴权失败${suffix}，请更换 AI_LLM_API_KEY`;
    case 'insufficient_balance':
      return `LLM 账户余额不足${suffix}，请充值后恢复 AI 功能`;
    case 'rate_limited':
      return `LLM 请求被限流${suffix}`;
    case 'upstream_error':
      return `LLM 上游服务异常${suffix}`;
    case 'timeout':
      return 'LLM 请求超时';
    case 'network_error':
      return 'LLM 网络请求失败';
    default:
      return `LLM API 错误${suffix}`;
  }
}

function markFailure(err, target = LLM_TARGETS[0], options = null) {
  const failure = classifyError(err);
  // 调用方临时指定的模型（options.model）与默认主模型不是一回事：它的失败不能把全站默认主模型熔断
  const override = !!(target && target.primary && options && options.model && options.model !== target.model);
  if (target && !failure.available && !override) target.disabledUntil = Date.now() + AUTH_FAILURE_COOLDOWN_MS;

  // 致命计费/鉴权错误：主动告警（节流+best-effort），避免 AI 在生产静默烧失败无人知晓。
  // 临时指定的模型同样要告警——它不会熔断，不告警就是每次调用都静默失败。
  if (failure.reason === 'insufficient_balance' || failure.reason === 'auth_failed') {
    const model = override ? options.model : (target ? target.model : LLM_CONFIG.model);
    const title = failure.reason === 'insufficient_balance'
      ? `[${model}] LLM 账户余额不足 (${failure.status})`
      : `[${model}] LLM API Key 鉴权失败 (${failure.status})`;
    notifyAdmin(
      `llm_${failure.reason}_${override ? `override:${model}` : (target ? target.label : 'primary')}`,
      title,
      override
        ? '本次调用临时指定的模型鉴权失败或余额不足；未因此停用默认主模型。请检查账户与该模型的网关配置。'
        : LLM_TARGETS.length > 1
          ? '该模型已暂停使用，AI 请求自动切到兜底模型。请尽快充值 / 更换 API Key。'
          : 'AI 功能正在生产环境静默失败，已降级为规则分析。请尽快充值 / 更换 API Key。'
    ).catch(() => {});
  }
  if (override) { lastStatus.lastCheckedAt = new Date().toISOString(); return failure; }
  if (!target || target.primary) {
    const now = Date.now();
    primaryFailureTimes = primaryFailureTimes.filter(at => now - at <= PRIMARY_FAILURE_WINDOW_MS);
    primaryFailureTimes.push(now);
    primaryFailures = primaryFailureTimes.length;
    lastPrimaryFailureAt = now;
    lastStatus.available = failure.available;
    lastStatus.lastCheckedAt = new Date().toISOString();
    lastStatus.lastError = failure.reason;
    lastStatus.lastHttpStatus = failure.status;
  }
  return failure;
}

function toLLMError(err, prefix, target, options = null) {
  const failure = markFailure(err, target, options);
  const wrapped = new Error(`${prefix}: ${friendlyReason(failure.reason, failure.status)}`);
  wrapped.cause = err;
  wrapped.llmReason = failure.reason;
  wrapped.httpStatus = failure.status;
  return wrapped;
}

function usableTargets() {
  const now = Date.now();
  return LLM_TARGETS.filter((t) => t.disabledUntil <= now);
}

function noteFallbackServed(target, primaryErr) {
  const why = primaryErr?.message || '主模型无有效输出';
  console.warn(`[LLM] 本次主模型请求未完成(${why})，备用 ${target.model} 已完成请求`);
  // 单次超时并不等于服务宕机。主模型成功后重置；间隔超过窗口也重新计数。
  // 鉴权/余额问题已在 markFailure 立即告警，不在这里重复发送。
  if (!primaryErr || ['auth_failed', 'insufficient_balance'].includes(primaryErr.llmReason)
      || primaryFailures < PRIMARY_FAILURE_THRESHOLD
      || Date.now() - lastPrimaryFailureAt > PRIMARY_FAILURE_WINDOW_MS) return;
  notifyAdmin(
    'llm_fallback_active',
    `AI 主模型 ${LLM_CONFIG.model} 连续请求失败，备用模型可用`,
    `10 分钟窗口内主模型已连续失败 ${primaryFailures} 次；本次由 ${target.model} 成功返回，业务未因本次调用中断。最近错误：${why}`
  ).catch(() => {});
}

function noteAllTargetsFailed(error, options) {
  notifyAdmin('llm_all_targets_failed', 'AI 本次调用失败：所有可用模型均未返回结果',
    `任务 ${options.taskType || 'general'} 未取得模型结果，将交由调用方处理降级。最近错误：${error.message}`
  ).catch(() => {});
}

/**
 * 检查 LLM 是否可用(主模型或任一兜底可用即可)
 */
function isAvailable() {
  return usableTargets().length > 0;
}

function getStatus() {
  const now = Date.now();
  return {
    ...lastStatus,
    configured: !!LLM_CONFIG.apiKey,
    available: isAvailable(),
    fallbacks: LLM_TARGETS.slice(1).map((t) => ({ label: t.label, model: t.model, available: t.disabledUntil <= now })),
  };
}

function buildMessages(systemPrompt, userPrompt) {
  const messages = [];
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  messages.push({ role: 'user', content: userPrompt });
  return messages;
}

function buildRequestBody(target, messages, options, extra = {}) {
  const model = (target.primary && options.model) || target.model;
  const gemini4 = /(?:^|\/)gemini-4-/.test(model);
  const requestedEffort = target.effort || options.reasoningEffort || LLM_CONFIG.reasoningEffort;
  const effort = gemini4 && ['none', 'minimal'].includes(requestedEffort) ? 'low' : requestedEffort;
  const body = {
    model,
    messages,
    // Gemini 4 的预算同时包含思考与正文；沿用短 JSON 的小预算可能截断正文。
    max_tokens: gemini4 ? 65536 : (options.maxTokens || LLM_CONFIG.maxTokens),
    ...(!gemini4 ? { temperature: options.temperature !== undefined ? options.temperature : LLM_CONFIG.temperature } : {}),
    ...extra,
  };
  if (effort && effort !== 'default') body.reasoning_effort = effort;
  // 工具调用：OpenAI 兼容协议透传 tools / tool_choice（网关不支持时由上层降级）
  if (Array.isArray(options.tools) && options.tools.length) {
    body.tools = options.tools;
    if (options.toolChoice) body.tool_choice = options.toolChoice;
  }
  return { body, effort };
}

/**
 * 调用 LLM
 * @param {string} systemPrompt - 系统提示词
 * @param {string} userPrompt - 用户提示词
 * @param {Object} options - 可选参数
 * @returns {Promise<string>} LLM 回复内容
 */
async function call(systemPrompt, userPrompt, options = {}) {
  const targets = usableTargets();
  if (!targets.length) {
    throw new Error('LLM API Key 未配置');
  }

  const messages = buildMessages(systemPrompt, userPrompt);
  let primaryErr = null;
  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    const isLast = i === targets.length - 1;
    try {
      const content = await callOnce(target, messages, options);
      // 空内容:还有兜底就继续换,最后一个则原样返回(由调用方降级)
      if (!content && !isLast) {
        primaryErr = primaryErr || new Error(`${target.model} 返回空内容`);
        continue;
      }
      if (!target.primary) noteFallbackServed(target, primaryErr);
      if (options && typeof options === 'object') {
        options.__servedBy = target.label;
        options.__servedModel = (target.primary && options.model) || target.model;
      }
      return content;
    } catch (err) {
      if ((options && options.signal?.aborted) || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') {
        const abortErr = new Error('客户端已断开，中止上游请求');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      // 首轮探测网关不支持 tools：不切兜底、不发全挂告警，直接交上层走旧链路
      if (err && err.toolsUnsupported) throw err;
      primaryErr = primaryErr || err;
      if (isLast) {
        if (options && typeof options === 'object') options.__servedBy = target.label;
        noteAllTargetsFailed(err, options);
        throw err;
      }
      console.warn(`[LLM] ${target.model} 失败(${err.message})，切换下一个兜底`);
    }
  }
  throw primaryErr;
}

async function callOnce(target, messages, options) {
  const { body: requestBody, effort } = buildRequestBody(target, messages, options);

  if (options.responseFormat) {
    requestBody.response_format = options.responseFormat;
  }
  if (options && typeof options === 'object') {
    delete options.__truncated;
    options.__usage = null;
  }

  const url = `${target.baseUrl}/v1/chat/completions`;

  try {
    const response = await axios.post(url, requestBody, {
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${target.apiKey}`,
      },
      timeout: resolveTimeout(options.timeout, effort, 30000),
    });

    const choice = response.data?.choices?.[0];
    if (!choice) throw new Error('LLM 返回空结果');

    // 推理模型返回 reasoning_content + content,只取 content
    const content = choice.message?.content || '';
    // 把用量(token)写回 options，供 callWithLog 落库对账（不改变返回值，字符串调用方不受影响）
    if (options && typeof options === 'object') options.__usage = response.data?.usage || null;
    // HTTP 200 但内容为空 / 被 max_tokens 截断(推理模型先耗尽 reasoning_content token)：
    // 这类"成功状态的静默失败"此前无任何告警。记录并告警(节流)，但不改变返回行为，避免回归。
    if (!content || choice.finish_reason === 'length') {
      const usage = response.data?.usage || {};
      const detail = `[${target.model}] HTTP 200 但 content ${content ? '被截断' : '为空'}(finish_reason=${choice.finish_reason}, prompt_tokens=${usage.prompt_tokens ?? '?'}, completion_tokens=${usage.completion_tokens ?? '?'})。疑似 max_tokens 不足/推理模型截断。`;
      console.warn('[LLM] ' + detail);
      // 写回标记，callWithLog 据此把「空内容」落库为失败(此前记 success=1，监控口径失明)
      if (options && typeof options === 'object') options.__truncated = detail;
      notifyAdmin('llm_empty_content', 'LLM 返回空/截断内容', detail).catch(() => {});
    }
    markSuccess(target, options);
    if (choice.finish_reason === 'length' && options && typeof options === 'object') options.__truncated = `[${target.model}] 输出被 max_tokens 截断（finish_reason=length）`;
    return content;
  } catch (err) {
    if (err.llmReason) throw err;
    if (err.response) {
      console.error(`LLM API 错误 [${target.model}]:`, err.response.status, err.response.data);
      throw toLLMError(err, 'LLM API 错误', target, options);
    }
    throw toLLMError(err, 'LLM 请求失败', target, options);
  }
}

function parseToolCalls(message) {
  const raw = Array.isArray(message && message.tool_calls) ? message.tool_calls : [];
  return raw.map((tc) => {
    const fn = tc.function || {};
    let args = {};
    if (typeof fn.arguments === 'string' && fn.arguments.trim()) {
      try { args = JSON.parse(fn.arguments); } catch (_) { args = { __invalidJson: true }; }
    } else if (fn.arguments && typeof fn.arguments === 'object') {
      args = fn.arguments;
    }
    return {
      id: tc.id || `call_${Math.random().toString(36).slice(2, 10)}`,
      name: fn.name || tc.name || '',
      arguments: args && typeof args === 'object' && !Array.isArray(args) ? args : {},
    };
  }).filter((t) => t.name);
}

async function callOnceMessage(target, messages, options) {
  const { body: requestBody, effort } = buildRequestBody(target, messages, options);
  if (options && typeof options === 'object') { delete options.__truncated; options.__usage = null; }
  const url = `${target.baseUrl}/v1/chat/completions`;
  try {
    const response = await axios.post(url, requestBody, {
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${target.apiKey}` },
      timeout: resolveTimeout(options.timeout, effort, 30000),
      ...(options && options.signal ? { signal: options.signal } : {}),
    });
    const choice = response.data && response.data.choices && response.data.choices[0];
    if (!choice) throw new Error('LLM 返回空结果');
    const message = choice.message || {};
    const content = message.content || '';
    // 思考模型的推理过程（reasoning_content）只回传给需要展示的调用方，不参与结构化解析
    const reasoning = message.reasoning_content || '';
    const toolCalls = parseToolCalls(message);
    if (options && typeof options === 'object') options.__usage = (response.data && response.data.usage) || null;
    markSuccess(target, options);
    return { content, reasoning, toolCalls, finishReason: choice.finish_reason || null };
  } catch (err) {
    if (options && (options.signal?.aborted || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED')) {
      const abortErr = new Error('客户端已断开，中止上游请求');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    if (err.llmReason) throw err;
    const wrapped = toLLMError(err, err.response ? 'LLM API 错误' : 'LLM 请求失败', target, options);
    if (options && options.toolsProbe === true && Array.isArray(options.tools) && options.tools.length && err.response && [400, 404, 422].includes(err.response.status)) {
      let bodyText = '';
      try { bodyText = JSON.stringify(err.response.data || ''); } catch (_) { /* ignore */ }
      // 只有首轮探测且错误明确指向 tool/function 才判为网关不支持工具（避免把参数/长度超限误判成降级）
      if (err.response.status !== 400 || /tool|function/i.test(bodyText)) wrapped.toolsUnsupported = true;
    }
    throw wrapped;
  }
}

async function callMessages(messages, options = {}) {
  const targets = usableTargets();
  if (!targets.length) throw new Error('LLM API Key 未配置');
  let primaryErr = null;
  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    const isLast = i === targets.length - 1;
    try {
      const result = await callOnceMessage(target, messages, options);
      const hasOutput = !!(result.content || (result.toolCalls && result.toolCalls.length));
      if (!hasOutput && !isLast) {
        primaryErr = primaryErr || new Error(`${target.model} 返回空内容`);
        continue;
      }
      if (!target.primary) noteFallbackServed(target, primaryErr);
      if (options && typeof options === 'object') {
        options.__servedBy = target.label;
        options.__servedModel = (target.primary && options.model) || target.model;
      }
      return result;
    } catch (err) {
      if ((options && options.signal?.aborted) || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') {
        const abortErr = new Error('客户端已断开，中止上游请求');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      // 首轮探测网关不支持 tools：不切兜底、不发全挂告警，直接交上层走旧链路
      if (err && err.toolsUnsupported) throw err;
      primaryErr = primaryErr || err;
      if (isLast) {
        if (options && typeof options === 'object') options.__servedBy = target.label;
        noteAllTargetsFailed(err, options);
        throw err;
      }
      console.warn(`[LLM] ${target.model} 失败(${err.message})，切换下一个兜底`);
    }
  }
  throw primaryErr;
}

async function callMessagesWithLog(messages, options = {}) {
  const startedAt = Date.now();
  const taskType = options.taskType || 'agent_tool_step';
  const systemText = (messages.find((m) => m.role === 'system') || {}).content || '';
  const requestHash = createRequestHash(taskType, systemText, JSON.stringify(messages.filter((m) => m.role !== 'system')));
  const traceId = options.traceId || newTraceId();
  const promptVersion = options.promptVersion || promptVersionOf(systemText);
  try {
    const result = await callMessages(messages, options);
    await logAICall({
      userId: options.userId, taskType, provider: options.__servedBy || LLM_CONFIG.provider,
      success: !!(result.content || (result.toolCalls && result.toolCalls.length)),
      latencyMs: Date.now() - startedAt, usage: options.__usage, requestHash, traceId, promptVersion,
    });
    return result;
  } catch (err) {
    await logAICall({
      userId: options.userId, taskType, provider: options.__servedBy || LLM_CONFIG.provider,
      success: false, latencyMs: Date.now() - startedAt, usage: options.__usage,
      errorMessage: err.message, requestHash, traceId, promptVersion,
    });
    throw err;
  }
}

async function callStreamMessages(messages, options = {}, onChunk = null) {
  const targets = usableTargets();
  if (!targets.length) throw new Error('LLM API Key 未配置');
  let primaryErr = null;
  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    let emitted = false;
    const relay = (delta) => { emitted = true; if (onChunk) onChunk(delta); };
    try {
      const full = await streamOnce(target, messages, options, relay);
      if (!full && !emitted && i < targets.length - 1) {
        primaryErr = primaryErr || new Error(`${target.model} 流式返回空内容`);
        continue;
      }
      if (!target.primary) noteFallbackServed(target, primaryErr);
      if (options && typeof options === 'object') {
        options.__servedBy = target.label;
        options.__servedModel = (target.primary && options.model) || target.model;
      }
      return full;
    } catch (err) {
      if ((options && options.signal?.aborted) || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') {
        const abortErr = new Error('客户端已断开，中止上游流式生成');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      primaryErr = primaryErr || err;
      if (emitted || i === targets.length - 1) {
        if (options && typeof options === 'object') options.__servedBy = target.label;
        if (!emitted) noteAllTargetsFailed(err, options);
        throw err;
      }
      console.warn(`[LLM流式] ${target.model} 失败(${err.message})，切换下一个兜底`);
    }
  }
  throw primaryErr;
}

async function streamMessagesWithLog(messages, options = {}, onChunk = null) {
  const startedAt = Date.now();
  const taskType = options.taskType || 'agent_stream';
  const systemText = (messages.find((m) => m.role === 'system') || {}).content || '';
  const requestHash = createRequestHash(taskType, systemText, JSON.stringify(messages.filter((m) => m.role !== 'system')));
  const traceId = options.traceId || newTraceId();
  const promptVersion = options.promptVersion || promptVersionOf(systemText);
  options.__usage = null;
  try {
    const full = await callStreamMessages(messages, options, onChunk);
    await logAICall({
      userId: options.userId, taskType, provider: options.__servedBy || LLM_CONFIG.provider,
      success: !!full, latencyMs: Date.now() - startedAt, usage: options.__usage,
      errorMessage: full ? undefined : '流式返回空内容', requestHash, traceId, promptVersion,
    });
    return full;
  } catch (err) {
    await logAICall({
      userId: options.userId, taskType, provider: options.__servedBy || LLM_CONFIG.provider,
      success: false, latencyMs: Date.now() - startedAt, usage: options.__usage, errorMessage: err.message, requestHash,
      traceId, promptVersion,
    });
    throw err;
  }
}

function createRequestHash(taskType, systemPrompt, userPrompt) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ taskType, systemPrompt, userPrompt }))
    .digest('hex');
}

function newTraceId() {
  return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

/** 系统提示词指纹：提示词一改，prompt_version 就变（调用方也可显式传 options.promptVersion） */
function promptVersionOf(systemPrompt) {
  return `sp-${crypto.createHash('sha256').update(String(systemPrompt || '')).digest('hex').slice(0, 10)}`;
}

async function callWithLog(systemPrompt, userPrompt, options = {}) {
  const startedAt = Date.now();
  const taskType = options.taskType || 'general';
  const requestHash = options.requestHash || createRequestHash(taskType, systemPrompt, userPrompt);
  const traceId = options.traceId || newTraceId();
  const promptVersion = options.promptVersion || promptVersionOf(systemPrompt);
  options.__logId = null;

  let truncatedFailure = false;
  try {
    const content = await call(systemPrompt, userPrompt, options);
    // 空内容=实际失败(截断到空/推理耗尽)，落库 success=0 让统计可见；
    // 非空但被截断的：自由文本记 success=1 并带 errorMessage 标注；
    // 结构化任务(failOnTruncate)截断 = 失败——半截 JSON 被贪婪提取后会"看起来能用"。
    const emptyContent = !content;
    truncatedFailure = !!(options.failOnTruncate && content && options.__truncated);
    options.__logId = await logAICall({
      userId: options.userId,
      taskType,
      provider: options.__servedBy || LLM_CONFIG.provider,
      success: !emptyContent && !truncatedFailure,
      latencyMs: Date.now() - startedAt,
      usage: options.__usage, // 上游返回的 token 用量，落库供账单对账
      errorMessage: options.__truncated || undefined,
      requestHash,
      structuredStatus: truncatedFailure ? 'fell_back' : undefined,
      traceId,
      promptVersion,
    });
    if (!truncatedFailure) return content;
  } catch (err) {
    await logAICall({
      userId: options.userId,
      taskType,
      provider: options.__servedBy || LLM_CONFIG.provider,
      success: false,
      latencyMs: Date.now() - startedAt,
      // 失败路径通常没有 usage（上游没返回），有就照记——超时前已计费的部分不能丢
      usage: options.__usage,
      errorMessage: err.message,
      requestHash,
      traceId,
      promptVersion,
    });
    throw err;
  }
  const truncErr = new Error('LLM 输出被截断（finish_reason=length），结构化结果不可用');
  truncErr.llmReason = 'truncated';
  throw truncErr;
}

async function chatText({ systemPrompt = '', prompt = '', userPrompt = '', user = null, taskType = 'chat', ...options }) {
  return callWithLog(systemPrompt, userPrompt || prompt, {
    ...options,
    taskType,
    userId: user?.id || options.userId,
  });
}

/**
 * 结构化 JSON 调用。
 * - 截断(finish_reason=length)默认按失败处理并抛错（failOnTruncate:false 可关）；
 * - options.normalize(parsed) => 规范化对象 | null：按任务 schema 白名单字段/校验枚举与日期，
 *   返回 null 视为不合格，回落 fallback（见 ai/utils/aiSchemas.js）。
 * - 2026-10 §5.4：任务有 zod schema（ai/utils/aiZodSchemas.js，或 options.schema 显式给）时先 safeParse；
 *   第一次不通过 → 把精简 issues 回喂模型再请求**一次**；仍不通过 → 返回 fallback（调用方的规则兜底）。
 *   ai_call_logs.structured_status：首轮 schema_ok / invalid，修复轮 repaired / fell_back；无 schema 的任务记 unchecked / fell_back。
 *   options.repair=false 关闭修复轮。
 * - options.groundNumbers=true：规范化之后做数字落地校验（ai/utils/numberGrounding.js），输入里找不到的数字所在句删除或标「未核实」。
 */
function evaluateStructured(output, schema, normalize, fallback) {
  const raw = extractJSON(output);
  if (schema) {
    const parsed = schema.safeParse(raw && typeof raw === 'object' ? raw : undefined);
    if (!parsed.success) {
      const issues = raw && typeof raw === 'object' ? formatIssues(parsed.error.issues) : ['(根): 输出不是合法的 JSON 对象'];
      return { ok: false, issues };
    }
  } else if (!raw || typeof raw !== 'object') {
    return { ok: false, issues: ['(根): 输出不是合法的 JSON 对象'], value: fallback };
  }
  const value = parseStructuredJSON(JSON.stringify(raw), fallback, normalize);
  return { ok: value !== fallback, value, issues: value === fallback ? ['(根): 业务校验未通过'] : [] };
}

function applyGrounding(value, taskType, contextText) {
  if (!value || typeof value !== 'object') return value;
  const g = groundStructured(value, contextText);
  if (g.removed || g.flagged) {
    console.warn(`[AI 数字核验] ${taskType} 删除 ${g.removed} 句、标注未核实 ${g.flagged} 处（输入中找不到：${[...new Set(g.unverified)].slice(0, 6).join('、')}）`);
  }
  return g.value;
}

async function chatJSON({ systemPrompt = '', prompt = '', userPrompt = '', user = null, taskType = 'structured_json', fallback = null, normalize = null, schema, repair = true, groundNumbers = false, ...options }) {
  const jsonSystemPrompt = [
    systemPrompt,
    '只输出合法 JSON，不要 Markdown，不要解释，不要使用代码块。'
  ].filter(Boolean).join('\n');

  const requestOptions = { ...options };
  // 默认**不再**强制 response_format=json_object:v4-flash 推理模型 + json_object 会偶发
  // "思考螺旋"——把 max_tokens(实测 8192 也不够)全部烧在 reasoning 上,content 为空
  // (2026-08-10 两次生产告警,personal_digest)。CPS 系列调用一直显式关闭该参数,历史零故障。
  // JSON 约束靠系统提示词 + parseStructuredJSON 的容错提取;调用方仍可显式传 responseFormat 开启。
  if (requestOptions.responseFormat === false) delete requestOptions.responseFormat;

  const zSchema = schema === undefined ? schemaFor(taskType) : schema;
  const basePrompt = userPrompt || prompt;
  const traceId = options.traceId || newTraceId();
  const promptVersion = options.promptVersion || promptVersionOf(jsonSystemPrompt);
  const firstOpts = {
    ...requestOptions,
    taskType,
    userId: user?.id || options.userId,
    temperature: options.temperature !== undefined ? options.temperature : 0.2,
    failOnTruncate: options.failOnTruncate !== false,
    traceId,
    promptVersion,
  };
  const output = await callWithLog(jsonSystemPrompt, basePrompt, firstOpts);
  // 实际服务模型（兜底时与请求的不同）回传给调用方，供落库记录
  if (typeof options.onServed === 'function') options.onServed(firstOpts.__servedModel || null, firstOpts.__servedBy || null);
  const finish = (value) => (groundNumbers && value !== fallback ? applyGrounding(value, taskType, basePrompt) : value);

  const first = evaluateStructured(output, zSchema, normalize, fallback);
  if (first.ok) {
    callLog.setStructuredStatus && await callLog.setStructuredStatus(firstOpts.__logId, zSchema ? 'schema_ok' : 'unchecked');
    return finish(first.value);
  }
  // 没有 schema、或 schema 过了但业务规范化判废：不修复，直接兜底（与原行为一致）
  if (!zSchema || first.value !== undefined || !repair) {
    callLog.setStructuredStatus && await callLog.setStructuredStatus(firstOpts.__logId, 'fell_back');
    return first.value !== undefined ? first.value : fallback;
  }

  // 修复轮：只一次。关思考、限时 30s——这是格式修正，不该再花一轮完整推理。
  callLog.setStructuredStatus && await callLog.setStructuredStatus(firstOpts.__logId, 'invalid');
  console.warn(`[AI 结构化] ${taskType} 首轮未通过 schema，回喂修正一次：${first.issues.join('；')}`);
  const repairPrompt = `${basePrompt}\n\n【你上一次的输出未通过格式校验】\n${first.issues.map((i) => `- ${i}`).join('\n')}\n请按原要求只输出修正后的完整 JSON，不要解释。`;
  const repairOpts = {
    ...firstOpts,
    // 调用方明确要思考的模型不接受 none：修复轮用最低档
    reasoningEffort: options.reasoningEffort && options.reasoningEffort !== 'none' ? 'low' : 'none',
    timeout: Math.min(Number(options.timeout) || 30000, 30000),
    __logId: null,
  };
  let second;
  try {
    const out2 = await callWithLog(jsonSystemPrompt, repairPrompt, repairOpts);
    if (typeof options.onServed === 'function') options.onServed(repairOpts.__servedModel || null, repairOpts.__servedBy || null);
    second = evaluateStructured(out2, zSchema, normalize, fallback);
  } catch (err) {
    console.warn(`[AI 结构化] ${taskType} 修复轮失败，走规则兜底：${err.message}`);
    callLog.setStructuredStatus && await callLog.setStructuredStatus(firstOpts.__logId, 'fell_back');
    return fallback;
  }
  if (second.ok) {
    callLog.setStructuredStatus && await callLog.setStructuredStatus(repairOpts.__logId, 'repaired');
    return finish(second.value);
  }
  callLog.setStructuredStatus && await callLog.setStructuredStatus(repairOpts.__logId, 'fell_back');
  console.warn(`[AI 结构化] ${taskType} 修复后仍未通过，走规则兜底：${second.issues.join('；')}`);
  return fallback;
}

async function chat({ systemPrompt = '', prompt = '', userPrompt = '', user = null, taskType = 'chat', json = true, fallback = null, ...options }) {
  if (json) {
    return chatJSON({ systemPrompt, prompt, userPrompt, user, taskType, fallback, ...options });
  }
  return chatText({ systemPrompt, prompt, userPrompt, user, taskType, ...options });
}

/**
 * 流式调用 LLM（SSE）
 * @param {string} systemPrompt
 * @param {string} userPrompt
 * @param {Object} options
 * @param {Function} onChunk - 每收到一个 chunk 调用 onChunk(text)
 * @returns {Promise<string>} 完整的 LLM 回复
 */
async function callStream(systemPrompt, userPrompt, options = {}, onChunk = null) {
  const targets = usableTargets();
  if (!targets.length) {
    throw new Error('LLM API Key 未配置');
  }

  const messages = buildMessages(systemPrompt, userPrompt);
  let primaryErr = null;
  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    // 已经向前端吐过字就不能再换模型(会拼出两段话),只有"一个字都还没出"才切兜底
    let emitted = false;
    const relay = (delta) => { emitted = true; if (onChunk) onChunk(delta); };
    try {
      const full = await streamOnce(target, messages, options, relay);
      if (!full && !emitted && i < targets.length - 1) {
        primaryErr = primaryErr || new Error(`${target.model} 流式返回空内容`);
        continue;
      }
      if (!target.primary) noteFallbackServed(target, primaryErr);
      if (options && typeof options === 'object') options.__servedBy = target.label;
      return full;
    } catch (err) {
      if ((options && options.signal?.aborted) || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') {
        const abortErr = new Error('客户端已断开，中止上游流式生成');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      primaryErr = primaryErr || err;
      if (emitted || i === targets.length - 1) {
        if (options && typeof options === 'object') options.__servedBy = target.label;
        if (!emitted) noteAllTargetsFailed(err, options);
        throw err;
      }
      console.warn(`[LLM流式] ${target.model} 失败(${err.message})，切换下一个兜底`);
    }
  }
  throw primaryErr;
}

/**
 * 流式调用 + 调用日志：流结束(或失败)后落一行 ai_call_logs。
 * token：上游在 SSE 里带了 usage（最后一个 chunk）就记；OpenAI 兼容接口要请求里带
 * stream_options.include_usage 才给，默认不带（个别网关不认这个参数会 400），AI_LLM_STREAM_USAGE=1 开启。
 * provider 记实际服务的那个目标（兜底链切换后不再一律写主模型标签）。成功判据 = 拿到非空全文。
 */
async function callStreamWithLog(systemPrompt, userPrompt, options = {}, onChunk = null) {
  const startedAt = Date.now();
  const taskType = options.taskType || 'chat_stream';
  const requestHash = options.requestHash || createRequestHash(taskType, systemPrompt, userPrompt);
  const traceId = options.traceId || newTraceId();
  const promptVersion = options.promptVersion || promptVersionOf(systemPrompt);
  options.__usage = null;
  try {
    const full = await callStream(systemPrompt, userPrompt, options, onChunk);
    await logAICall({
      userId: options.userId, taskType, provider: options.__servedBy || LLM_CONFIG.provider,
      success: !!full, latencyMs: Date.now() - startedAt, usage: options.__usage,
      errorMessage: full ? undefined : '流式返回空内容', requestHash, traceId, promptVersion,
    });
    return full;
  } catch (err) {
    await logAICall({
      userId: options.userId, taskType, provider: options.__servedBy || LLM_CONFIG.provider,
      success: false, latencyMs: Date.now() - startedAt, usage: options.__usage, errorMessage: err.message, requestHash,
      traceId, promptVersion,
    });
    throw err;
  }
}

async function streamOnce(target, messages, options, onChunk) {
  const { body: requestBody, effort: streamEffort } = buildRequestBody(target, messages, options, { stream: true });
  if (process.env.AI_LLM_STREAM_USAGE === '1') requestBody.stream_options = { include_usage: true };

  const url = `${target.baseUrl}/v1/chat/completions`;

  try {
    const response = await axios.post(url, requestBody, {
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${target.apiKey}`,
      },
      timeout: resolveTimeout(null, streamEffort, 60000), // 流式调用 timeout 更长
      responseType: 'stream',
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    markSuccess(target, options);

    return new Promise((resolve, reject) => {
      let fullContent = '';
      let fullReasoning = '';
      // 终态信号（审计 R4 P1-14）：上游必须给出 data: [DONE] 或某个 chunk 的 finish_reason，
      // 否则视为流被中断（网关掐断/上游崩溃时流会直接 end）。此前 'end' 无条件 resolve，
      // 控制器随后照样发 done，半截回答被当成完整成功。
      let sawDone = false;
      let finishReason = null;
      let upstreamError = null;
      let sseEventName = '';
      const stream = response.data;

      // chunk 级空闲超时：axios 的 timeout 只覆盖「建立响应」，不管建立后 SSE 中途停滞。
      // 每收到一个 chunk 就重置计时；超过 IDLE_MS 无数据则销毁流并 reject，避免请求无限挂起。
      const IDLE_MS = 45000;
      let idleTimer = null;
      let settled = false;
      const signal = options?.signal;
      const clearTimer = () => {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      };
      let onAbort = null;
      const clearIdle = () => {
        clearTimer();
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      };
      onAbort = () => {
        if (settled) return;
        settled = true;
        clearIdle();
        try { stream.destroy(); } catch (_) { /* ignore */ }
        const abortErr = new Error('客户端已断开，中止上游流式生成');
        abortErr.name = 'AbortError';
        reject(abortErr);
      };
      if (signal) {
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const resetIdle = () => {
        clearTimer();
        idleTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          clearIdle();
          try { stream.destroy(); } catch (_) { /* ignore */ }
          reject(new Error('LLM 流式响应空闲超时（上游中途停滞）'));
        }, IDLE_MS);
      };
      resetIdle();

      // SSE 必须跨 chunk 缓冲行。按 chunk 边界直接 split('\n') 会把一个事件切成两半：
      // 前半段仍以 'data: ' 开头但 JSON.parse 失败被 catch 吞掉，后半段不以 'data: ' 开头被 filter 掉，
      // 两半都丢——丢的是句子中间的字，读起来依然通顺，用户和日志都察觉不到。
      // 随机分片压测实测：200 次里 199 次输出被破坏，平均每次丢 5.3 个字符。
      // StringDecoder 另外解决多字节 UTF-8 汉字被切在 chunk 边界上的问题（chunk.toString() 会吐出替换符）。
      const { StringDecoder } = require('string_decoder');
      const decoder = new StringDecoder('utf8');
      let sseBuffer = '';

      const handleSseLine = (rawLine) => {
        const line = rawLine.replace(/\r$/, '');
        if (line.startsWith('event:')) { sseEventName = line.slice(6).trim(); return; }
        if (line === '') { sseEventName = ''; return; }
        if (!line.startsWith('data: ')) return;
        const data = line.slice(6).trim();
        const eventName = sseEventName;
        sseEventName = '';
        if (!data) return;
        if (data === '[DONE]') { sawDone = true; return; }
        try {
          const parsed = JSON.parse(data);
          // 最后一个 chunk 可能只带 usage、choices 为空（include_usage）；带了就记下来供落库
          if (parsed.usage && options && typeof options === 'object') options.__usage = parsed.usage;
          // 上游在 SSE 里报错：OpenAI 兼容写法 {"error":{...}} 或 event: error
          if (parsed && parsed.error) {
            const e = parsed.error;
            upstreamError = typeof e === 'string' ? e : (e.message || e.msg || JSON.stringify(e));
            return;
          }
          if (eventName === 'error') {
            upstreamError = parsed?.message || data.slice(0, 200);
            return;
          }
          const choice = parsed.choices?.[0];
          if (choice && choice.finish_reason) finishReason = choice.finish_reason;
          const reasoningDelta = choice?.delta?.reasoning_content || '';
          if (reasoningDelta) {
            fullReasoning += reasoningDelta;
            if (options && typeof options.onReasoning === 'function') options.onReasoning(reasoningDelta);
          }
          const delta = choice?.delta?.content || '';
          if (delta) {
            fullContent += delta;
            if (onChunk) onChunk(delta);
          }
        } catch (e) {
          // 到这里才是真正的畸形事件（已排除"被切成两半"这一类），记一笔便于排查
          console.warn('[LLM流式] 丢弃无法解析的 SSE 事件:', data.slice(0, 120));
        }
      };

      stream.on('data', (chunk) => {
        resetIdle();
        sseBuffer += decoder.write(chunk);
        const lines = sseBuffer.split('\n');
        // 最后一段可能是被切断的半行，留在缓冲里等下一个 chunk
        sseBuffer = lines.pop() ?? '';
        for (const line of lines) handleSseLine(line);
      });

      stream.on('end', () => {
        if (settled) return;
        settled = true;
        clearIdle();
        // 冲掉解码器与缓冲里的残留：末尾事件常常没有结尾换行，不 flush 就整条丢掉
        sseBuffer += decoder.end();
        if (sseBuffer) { handleSseLine(sseBuffer); sseBuffer = ''; }
        if (upstreamError) {
          reject(new Error(`LLM 流式返回错误：${String(upstreamError).slice(0, 200)}`));
          return;
        }
        if (!sawDone && !finishReason) {
          reject(new Error('LLM 流式响应提前中断（未收到 [DONE] 或 finish_reason）'));
          return;
        }
        // 被 max_tokens 截断：不是完整回答，标记出来由调用方处理
        if (finishReason === 'length' && options && typeof options === 'object') options.__truncated = `[${target.model}] 流式输出被 max_tokens 截断（finish_reason=length）`;
        resolve(fullContent);
      });

      stream.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearIdle();
        reject(err);
      });
    });
  } catch (err) {
    if ((options && options.signal?.aborted) || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') {
      const abortErr = new Error('客户端已断开，中止上游流式生成');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    if (err.response) {
      console.error(`LLM Stream API 错误 [${target.model}]:`, err.response.status);
      throw toLLMError(err, 'LLM Stream API 错误', target, options);
    }
    throw toLLMError(err, 'LLM Stream 请求失败', target, options);
  }
}

module.exports = {
  isAvailable,
  getStatus,
  call,
  callWithLog,
  callMessages,
  callMessagesWithLog,
  callStreamMessages,
  streamMessagesWithLog,
  chatText,
  chatJSON,
  chat,
  callStream,
  callStreamWithLog,
  LLM_CONFIG,
  _internal: { evaluateStructured, promptVersionOf },
  LLM_TARGETS,
};
