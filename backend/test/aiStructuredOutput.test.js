/**
 * §5.4 AI：zod schema + 一次修复轮、ai_call_logs 结构化状态/trace/prompt_version、token 记录、数字落地校验。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.AI_LLM_API_KEY = 'test-key';
process.env.AI_LLM_MODEL = 'm-primary';
delete process.env.AI_LLM_FALLBACK_MODELS;
delete process.env.AI_LLM_EXTERNAL_FALLBACK_API_KEY;
delete process.env.AUDIT_MODE;

const axios = require('axios');
const { sequelize, AiCallLog } = require('../src/models');
const provider = require('../src/ai/services/aiLLMProvider');
const { normalizeUsage } = require('../src/services/aiCallLogService');
const { groundText, groundStructured, contextNumbers, factNumbers } = require('../src/ai/utils/numberGrounding');
const { normalizeDigestPolish, normalizeAlertSuggestion } = require('../src/ai/utils/aiSchemas');

const origPost = axios.post;
let replies = [];
const bodies = [];
function reply(content, usage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 }) {
  return { data: { choices: [{ message: { content }, finish_reason: 'stop' }], usage } };
}

test.before(async () => {
  await sequelize.sync({ force: true });
  axios.post = async (_url, body) => {
    bodies.push(body);
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(body) : next;
  };
});
test.after(async () => { axios.post = origPost; await sequelize.close(); });
test.beforeEach(async () => { replies = []; bodies.length = 0; await AiCallLog.destroy({ where: {} }); });

const rows = () => AiCallLog.findAll({ order: [['id', 'ASC']], raw: true });
const GOOD = JSON.stringify({ suggestion: '建议本周内复盘拓展组新签节奏，按渠道拆出缺口并指定负责人，周五前给出追赶方案。' });

test('首轮通过 schema：schema_ok，记 token、trace_id、prompt_version', async () => {
  replies = [reply(GOOD)];
  const out = await provider.chatJSON({ systemPrompt: 'S', prompt: '{"x":1}', taskType: 'forecast_alert_suggestion', normalize: normalizeAlertSuggestion });
  assert.ok(out.suggestion.length >= 20);
  const r = await rows();
  assert.equal(r.length, 1);
  assert.equal(r[0].structured_status, 'schema_ok');
  assert.equal(r[0].total_tokens, 18);
  assert.ok(r[0].trace_id && r[0].trace_id.length >= 32);
  assert.match(r[0].prompt_version, /^sp-[0-9a-f]{10}$/);
});

test('首轮不通过 → 回喂 issues 修复一次 → repaired；两行同一个 trace_id', async () => {
  replies = [reply('{"suggestion":"太短"}'), reply(GOOD)];
  const out = await provider.chatJSON({ systemPrompt: 'S', prompt: 'CTX', taskType: 'forecast_alert_suggestion', normalize: normalizeAlertSuggestion, reasoningEffort: 'low', timeout: 90000 });
  assert.ok(out && out.suggestion.length >= 20);
  assert.equal(bodies.length, 2);
  assert.match(bodies[1].messages[1].content, /^CTX\n\n【你上一次的输出未通过格式校验】\n- suggestion: /, '修复轮把精简 issues 回喂');
  // 调用方明确要思考的模型不接受 none：修复轮降到最低档 low；没指定思考档的仍是 none
  assert.equal(bodies[1].reasoning_effort, 'low', '修复轮降到最低思考档');
  const r = await rows();
  assert.deepEqual(r.map((x) => x.structured_status), ['invalid', 'repaired']);
  assert.equal(r[0].trace_id, r[1].trace_id);
  assert.equal(r[0].prompt_version, r[1].prompt_version);
});

test('修复后仍不通过 → 返回调用方 fallback（规则兜底），fell_back；只重试一次', async () => {
  replies = [reply('不是 JSON'), reply('{"suggestion":""}')];
  const out = await provider.chatJSON({ systemPrompt: 'S', prompt: 'CTX', taskType: 'forecast_alert_suggestion', fallback: null, normalize: normalizeAlertSuggestion });
  assert.equal(out, null);
  assert.equal(bodies.length, 2);
  assert.match(bodies[1].messages[1].content, /输出不是合法的 JSON 对象/);
  assert.deepEqual((await rows()).map((x) => x.structured_status), ['invalid', 'fell_back']);
});

test('修复轮本身失败（网络）→ fallback，首轮记 fell_back', async () => {
  replies = [reply('{}'), Object.assign(new Error('boom'), { code: 'ECONNABORTED' })];
  const out = await provider.chatJSON({ systemPrompt: 'S', prompt: 'CTX', taskType: 'forecast_alert_suggestion', fallback: { rule: true } });
  assert.deepEqual(out, { rule: true });
  const r = await rows();
  assert.equal(r[0].structured_status, 'fell_back');
  assert.equal(r[1].success, 0);
});

test('schema 过了但业务规范化判废 / 无 schema 的任务：不修复，行为与原来一致', async () => {
  replies = [reply('{"items":[]}')];
  const out = await provider.chatJSON({ systemPrompt: 'S', prompt: 'P', taskType: 'personal_digest', normalize: () => null, fallback: 'FB' });
  assert.equal(out, 'FB');
  assert.equal(bodies.length, 1);
  assert.equal((await rows())[0].structured_status, 'fell_back');

  await AiCallLog.destroy({ where: {} });
  replies = [reply('{"anything":1}')];
  assert.deepEqual(await provider.chatJSON({ prompt: 'P', taskType: 'cps_daily_insight' }), { anything: 1 });
  assert.equal((await rows())[0].structured_status, 'unchecked');
});

test('token 记录：多种 usage 写法都能落库；缺 total 用两者之和', () => {
  assert.deepEqual(normalizeUsage({ prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 }), { prompt: 3, completion: 4, total: 7 });
  assert.deepEqual(normalizeUsage({ input_tokens: 5, output_tokens: 6 }), { prompt: 5, completion: 6, total: 11 });
  assert.deepEqual(normalizeUsage({ promptTokens: 2, completionTokens: 1 }), { prompt: 2, completion: 1, total: 3 });
  assert.deepEqual(normalizeUsage(null), { prompt: null, completion: null, total: null });
});

test('流式：SSE 末尾带 usage 就落 token；provider 记实际服务的目标；include_usage 默认不发', async () => {
  const sse = [
    'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"好"}}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":9,"completion_tokens":2,"total_tokens":11}}\n\n',
    'data: [DONE]\n\n',
  ];
  replies = [() => ({ data: Readable.from(sse.map((x) => Buffer.from(x))) })];
  const full = await provider.callStreamWithLog('S', 'U', { taskType: 'free_ask_stream', userId: null });
  assert.equal(full, '你好');
  assert.equal(bodies[0].stream_options, undefined);
  const r = await rows();
  assert.equal(r[0].total_tokens, 11);
  assert.equal(r[0].provider, 'openai-compatible');
  assert.ok(r[0].trace_id);
});

test('数字落地：输入里有的（含 万/亿/% 换算与四舍五入）保留，找不到的句子删除；整段删光标「未核实」', () => {
  const ctx = contextNumbers('{"rate":45,"gap":1234567,"p50":0.876,"year":123456789,"done":"2026-10-17"}');
  assert.deepEqual(groundText('完成率 45%。预计缺口 123.5 万。', ctx).removed, 0, '45 与 1234567→123.5 万');
  assert.equal(groundText('全年约 1.23 亿。', ctx).removed, 0, '123456789 → 1.23 亿');
  assert.equal(groundText('达成概率 87.6%。', ctx).removed, 0, '比值 0.876 → 87.6%');
  assert.equal(groundText('10 月 17 日起第 3 周，Q4 共 5 项。', ctx).removed, 0, '日期/季度/周次/小整数不核实');
  const r = groundText('完成率 45%。环比提升 37%，明显好转。请跟进。', ctx);
  assert.equal(r.text, '完成率 45%。请跟进。');
  assert.equal(r.removed, 1);
  assert.deepEqual(r.unverified, ['37%']);
  const one = groundText('环比提升 37%', ctx);
  assert.equal(one.text, '环比提升 37%（未核实）');
  assert.equal(one.flagged, 1);
  assert.deepEqual(factNumbers('2026 年 10/17 共 3 个，W42'), []);
});

test('数字落地接进 chatJSON：个人提醒改写里编出来的数字被删，枚举/ID 字段不动', async () => {
  const items = [{ type: 'kpi', title: 'GMV', description: '完成率45%，低于季度时间进度', source_type: 'kpi', source_id: 7, suggested_action: '补充偏差原因' }];
  const prompt = `请改写：\n${JSON.stringify(items)}`;
  replies = [reply(JSON.stringify({ items: [{ ...items[0], description: '完成率45%，落后时间进度。预计月底可回到 80%。' }] }))];
  const out = await provider.chatJSON({ prompt, taskType: 'personal_digest', normalize: normalizeDigestPolish, groundNumbers: true });
  assert.equal(out.items[0].description, '完成率45%，落后时间进度。');
  assert.equal(out.items[0].source_id, 7);
  const g = groundStructured({ headline: '运营组全年 1.5 亿', attribution_chain: [{ level: 'company', finding: 'x' }] }, '{"p50":12345}');
  assert.equal(g.value.headline, '运营组全年 1.5 亿（未核实）');
  assert.equal(g.value.attribution_chain[0].level, 'company');
});

// 2026-10-17 审计：由输入两两推算的数（完成率、增幅、缺口）算有出处；凭空的数仍删
test('数字落地：输入两两推算出的百分比 / 缺口不被误删，凭空数字仍删', () => {
  const { groundText, contextNumbers } = require('../src/ai/utils/numberGrounding');
  const ctx = contextNumbers('本季 GMV 实际 850 万，目标 1000 万；上周 720 万。');
  const r1 = groundText('完成率 85%。较上周增长 18.1%。缺口 150 万。', ctx);
  assert.equal(r1.removed, 0, JSON.stringify(r1));
  const r2 = groundText('完成率 85%。预计全年 4321 万。', ctx);
  assert.equal(r2.removed, 1);
  assert.deepEqual(r2.unverified, ['4321 万']);
  const r3 = groundText('渗透率 37%。', ctx);
  assert.equal(r3.flagged + r3.removed, 1, '无法由输入推出的百分比仍判未核实');
});
