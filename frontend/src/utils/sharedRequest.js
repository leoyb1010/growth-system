/**
 * 同一份只读数据被多处同时取（侧栏角标 / 顶栏滚动条 / 页面本身）时只发一次请求。
 *  - 进行中的请求直接共享同一个 Promise；
 *  - 成功（code === 0）的结果在 ttlMs 内复用，失败不缓存；
 *  - 任何写请求成功后由 api 拦截器调用 invalidateSharedRequests() 全部作废，
 *    保证「改完回来」看到的一定是新数。
 */
const entries = new Map();

export function sharedRequest(key, fetcher, ttlMs = 15000) {
  const hit = entries.get(key);
  if (hit && (hit.pending || Date.now() - hit.at < ttlMs)) return hit.promise;
  const entry = { at: Date.now(), pending: true };
  entry.promise = Promise.resolve()
    .then(fetcher)
    .then((res) => {
      entry.pending = false;
      entry.at = Date.now();
      if (res?.code !== 0 && entries.get(key) === entry) entries.delete(key);
      return res;
    }, (err) => {
      if (entries.get(key) === entry) entries.delete(key);
      throw err;
    });
  entries.set(key, entry);
  return entry.promise;
}

export function invalidateSharedRequests() {
  entries.clear();
}
