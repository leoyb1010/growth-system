const test = require('node:test');
const assert = require('node:assert/strict');
const { validateAiRequest } = require('../src/middleware/validateAiRequest');
const ai = require('../src/ai/controllers/aiController');
const context = require('../src/ai/services/aiContextService');
const llm = require('../src/ai/services/aiLLMProvider');
const mock = require('../src/ai/services/aiMockProvider');

for (const available of [true, false]) {
  test(`流式问答保留页面和周期，限定对象字段及访问范围（模型可用 ${available}）`, async t => {
    const object = { page: 'cps', year: 2026, quarter: 'Q4', channelId: 9, productId: 11, projectId: 2 };
    const req = {
      body: { query: '当前对象有何变化', currentPage: 'dashboard', currentObject: { ...object, dataScopeType: 'all', productIds: '不应进入提示' } },
      access: { userId: 7, role: 'dept_manager', deptId: 3, dataScopeType: 'department' },
    };
    const chunks = [];
    const res = { setHeader() {}, write: s => chunks.push(s), end() {} };
    let allowed = false;
    validateAiRequest('chat-stream')(req, res, () => { allowed = true; });
    assert.equal(allowed, true);
    let received;
    t.mock.method(context, 'assembleContext', async options => {
      received = options;
      return { ...options, pageData: { projects: [{ id: 2, name: '已授权项目' }] }, derivedSignals: {} };
    });
    t.mock.method(llm, 'isAvailable', () => available);
    let prompt;
    t.mock.method(llm, 'callStreamWithLog', async (_, userPrompt, options, write) => {
      prompt = userPrompt;
      write('已授权项目');
    });
    t.mock.method(mock, 'mockChatAnswer', () => '规则回复');
    await ai.streamChat(req, res);
    assert.deepEqual(received.currentObject, object);
    assert.equal(received.currentUser.dataScopeType, 'department');
    assert.equal(received.currentUser.deptId, 3);
    if (available) {
      assert.match(prompt, /当前页面：cps/);
      assert.match(prompt, /2026 · Q4/);
      assert.match(prompt, /渠道 #9/);
      assert.match(prompt, /产品 #11/);
      assert.match(prompt, /项目 #2 已授权项目/);
    }
    assert.match(chunks.join(''), available ? /已授权项目/ : /规则回复/);
    assert.match(chunks.join(''), /"type":"done"/);
  });
}
