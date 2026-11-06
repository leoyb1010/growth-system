// Node 26 自带一个实验性的全局 localStorage/sessionStorage（未传 --localstorage-file 时不可用），
// 它占住了全局名字，vitest 的 jsdom 环境就不再把 jsdom 的 Storage 挂上去，测试里拿到的是 undefined。
// 这里优先用 jsdom 自己的 Storage；拿不到时退回一个最小的内存实现。只在测试里加载。
function memoryStorage() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
    setItem: (k, v) => { m.set(String(k), String(v)); },
    removeItem: (k) => { m.delete(String(k)); },
    clear: () => { m.clear(); },
  };
}
for (const name of ["localStorage", "sessionStorage"]) {
  let ok = false;
  try { ok = !!globalThis[name] && typeof globalThis[name].getItem === "function"; } catch (e) { ok = false; }
  if (ok) continue;
  const fromJsdom = globalThis.jsdom && globalThis.jsdom.window && globalThis.jsdom.window[name];
  Object.defineProperty(globalThis, name, { value: fromJsdom || memoryStorage(), configurable: true, writable: true });
}
