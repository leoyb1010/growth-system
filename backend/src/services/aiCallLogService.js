const { AiCallLog } = require('../models');

/**
 * 上游 usage 的几种写法：OpenAI 兼容（prompt_tokens/completion_tokens/total_tokens）、
 * 驼峰（promptTokens…）、Anthropic/Gemini 风格（input_tokens/output_tokens）。total 缺失时用两者之和。
 */
function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return { prompt: null, completion: null, total: null };
  const pick = (...keys) => {
    for (const k of keys) {
      const v = Number(usage[k]);
      if (Number.isFinite(v) && v > 0) return Math.round(v);
    }
    return null;
  };
  const prompt = pick('prompt_tokens', 'promptTokens', 'input_tokens', 'inputTokens');
  const completion = pick('completion_tokens', 'completionTokens', 'output_tokens', 'outputTokens');
  const total = pick('total_tokens', 'totalTokens') || (prompt != null || completion != null ? (prompt || 0) + (completion || 0) : null);
  return { prompt, completion, total };
}

/**
 * 记录 AI 调用日志；返回新行 id（失败返回 null，绝不抛出）。
 */
async function logAICall({ userId, taskType, provider, success, latencyMs, usage, errorMessage, requestHash, structuredStatus, traceId, promptVersion }) {
  try {
    const u = normalizeUsage(usage);
    const row = await AiCallLog.create({
      user_id: userId || null,
      task_type: taskType,
      provider,
      success: !!success,
      latency_ms: latencyMs || null,
      prompt_tokens: u.prompt,
      completion_tokens: u.completion,
      total_tokens: u.total,
      error_message: errorMessage ? String(errorMessage).slice(0, 1000) : null,
      request_hash: requestHash || null,
      structured_status: structuredStatus ? String(structuredStatus).slice(0, 16) : null,
      trace_id: traceId ? String(traceId).slice(0, 40) : null,
      prompt_version: promptVersion ? String(promptVersion).slice(0, 20) : null,
    });
    return row && row.id != null ? row.id : null;
  } catch (err) {
    console.error('AI 调用日志记录失败:', err.message);
    return null;
  }
}

/** 结构化解析完成后回填该行的 structured_status（best-effort） */
async function setStructuredStatus(id, status) {
  if (!id || !status) return;
  try {
    await AiCallLog.update({ structured_status: String(status).slice(0, 16) }, { where: { id } });
  } catch (err) {
    console.error('AI 调用日志状态回填失败:', err.message);
  }
}

module.exports = { logAICall, setStructuredStatus, normalizeUsage };
