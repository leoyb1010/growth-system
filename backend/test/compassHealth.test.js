const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

function harness(envOverrides = {}) {
  let clock = 100000;
  let calls = 0;
  let status = 200;
  let hang = false;
  let lastTimeout = null;
  const timers = new Map();
  const env = { COMPASS_URL: "https://example.invalid", ...envOverrides };
  const FakeDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  };
  const box = {
    require,
    module: { exports: {} },
    process: { env },
    Date: FakeDate,
    AbortController,
    setTimeout: (fn, ms) => {
      const id = {};
      lastTimeout = ms;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    fetch: async (_url, init) => {
      calls++;
      if (hang) {
        return new Promise((_resolve, reject) => {
          const onAbort = () => {
            const e = new Error("aborted");
            e.name = "AbortError";
            reject(e);
          };
          if (init.signal.aborted) return onAbort();
          init.signal.addEventListener("abort", onAbort, { once: true });
        });
      }
      return { status, json: async () => ({ ok: true, contractVersion: "1.0" }), headers: { get: () => null } };
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/services/compassService.js"), "utf8"), box);
  return {
    service: box.module.exports,
    env,
    timers,
    calls: () => calls,
    lastTimeout: () => lastTimeout,
    advance: (n) => { clock += n; },
    setStatus: (s) => { status = s; hang = false; },
    setHang: () => { hang = true; },
    fireTimers: () => { for (const [id, t] of [...timers.entries()]) { timers.delete(id); t.fn(); } },
  };
}

test("公共健康检查合并并发请求，60 秒内复用，硬超时 800ms，过期后重新查询并清理计时器", async () => {
  const h = harness();
  await Promise.all([h.service.health(), h.service.health(), h.service.health()]);
  assert.equal(h.calls(), 1);
  assert.equal(h.lastTimeout(), 800);
  const probe = await h.service.healthProbe();
  assert.equal(probe.reachable, true);
  assert.equal(probe.cached, true);
  assert.ok(probe.checked_at);
  assert.equal(h.calls(), 1);
  h.advance(60001);
  await h.service.health();
  assert.equal(h.calls(), 2);
  assert.equal(h.timers.size, 0);
});

test("健康检查失败不伪装成旧成功，且失败结果缓存 45 秒阻断慢请求风暴", async () => {
  const h = harness();
  await h.service.health();
  h.advance(60001);
  h.setStatus(503);
  await assert.rejects(h.service.health(), { code: "COMPASS_UNHEALTHY" });
  assert.equal(h.calls(), 2);
  // 45 秒内再次请求直接命中失败缓存，不再外联
  await assert.rejects(h.service.health(), (e) => e.code === "COMPASS_UNHEALTHY" && e.cached === true);
  assert.equal(h.calls(), 2);
  // 超过 45 秒后重新探测
  h.advance(45001);
  h.setStatus(200);
  const v = await h.service.health();
  assert.equal(v.ok, true);
  assert.equal(h.calls(), 3);
  assert.equal(h.timers.size, 0);
});

test("硬超时 800ms 中止并缓存失败；force=true 受 15 秒冷却保护；配置变更立即失效缓存", async () => {
  const h = harness();
  h.setHang();
  const p = h.service.healthProbe();
  await Promise.resolve();
  h.fireTimers();
  const r1 = await p;
  assert.equal(r1.reachable, false);
  assert.equal(r1.error_code, "COMPASS_TIMEOUT");
  assert.equal(r1.cached, false);
  assert.equal(h.calls(), 1);

  // 15 秒内 force=true 被限流返回缓存
  const r2 = await h.service.healthProbe({ force: true });
  assert.equal(r2.cached, true);
  assert.equal(r2.rate_limited, true);
  assert.equal(h.calls(), 1);

  // 超过 15 秒允许 force=true 绕过 45 秒失败缓存
  h.advance(15001);
  h.setStatus(200);
  const r3 = await h.service.healthProbe({ force: true });
  assert.equal(r3.reachable, true);
  assert.equal(r3.cached, false);
  assert.equal(r3.rate_limited, false);
  assert.equal(h.calls(), 2);

  // URL 或凭证变化导致配置指纹变化，缓存立即失效
  h.env.COMPASS_URL = "https://other.invalid";
  const r4 = await h.service.healthProbe();
  assert.equal(r4.cached, false);
  assert.equal(h.calls(), 3);
});

test("配置指纹已哈希脱敏且超时中止后 pending 必在 finally 清理", async () => {
  const h = harness({ COMPASS_URL: "https://secret-compass.internal.local" });
  h.setHang();
  const p = h.service.healthProbe();
  await Promise.resolve();
  assert.equal(h.service._internal.getHealthState().pending, true);
  h.fireTimers();
  const r = await p;
  assert.equal(r.error_code, "COMPASS_TIMEOUT");
  const st = h.service._internal.getHealthState();
  assert.equal(st.pending, false, "中止后 pending 必须释放");
  assert.ok(st.key && !st.key.includes("secret-compass"), "缓存键不得包含原始 URL");
});

test("偶发超时保持不可达，只有真实探测连续超时才告警，恢复后重新计数", async () => {
  const h = harness();
  async function timeout() {
    h.setHang();
    const pending = h.service.healthProbe();
    await Promise.resolve();
    h.fireTimers();
    return pending;
  }
  assert.equal((await timeout()).transient, true);
  assert.equal((await h.service.healthProbe()).cached, true);
  h.advance(45001);
  assert.equal((await timeout()).transient, false);
  h.advance(45001);
  h.setStatus(200);
  assert.equal((await h.service.healthProbe()).reachable, true);
  h.advance(60001);
  assert.equal((await timeout()).transient, true);
});
