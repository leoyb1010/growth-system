// The API caps each page at 200; a larger requested pageSize does not return all keywords.
export async function loadAsoKeywordOptions(fetchPage, isCancelled = () => false) {
  const byId = new Map();
  for (let page = 1; page <= 100; page += 1) {
    if (isCancelled()) return [];
    const response = await fetchPage({ page, pageSize: 200 });
    if (isCancelled()) return [];
    const { rows, total, page: actualPage } = response?.data || {};
    if (response?.code !== 0 || !Array.isArray(rows) || !Number.isSafeInteger(total) || total < 0 || actualPage !== page) {
      throw new Error('关键词分页数据异常，请刷新后重试');
    }
    const before = byId.size;
    for (const row of rows) {
      if (!Number.isSafeInteger(Number(row.id)) || Number(row.id) <= 0) throw new Error('关键词标识异常，请刷新后重试');
      byId.set(Number(row.id), row);
    }
    if (byId.size >= total) return [...byId.values()];
    // Repeated/empty pages must not cause an infinite fetch or silently claim full coverage.
    if (byId.size === before) throw new Error('关键词列表在加载时发生变化，请刷新后重试');
  }
  throw new Error('关键词列表未能完整加载，请刷新后重试；反复出现请联系管理员');
}
