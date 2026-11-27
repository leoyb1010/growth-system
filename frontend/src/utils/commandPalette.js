/**
 * 命令面板的拼音首字母别名与「最近使用」（2026-10 · 借 cmdk 的 keywords 打分思想，不引拼音库）
 * ------------------------------------------------------------------
 * 别名表手工维护：导航项 + 常用命令，一共二十来个，比引一个 200KB 的拼音词典划算。
 * 新增导航项时在这里补一行；漏了也只是「打拼音搜不到」，打中文照样能搜到。
 * 每个别名同时给首字母（jyyc）与全拼（jingyingyuce），两种打法都认。
 */
export const PINYIN_ALIASES = {
  '/': ['jyzkt', 'jingyingzhukongtai', 'zkt'],
  '/week': ['bzgl', 'benzhouguanli'],
  '/today': ['jrgx', 'jinrigengxin'],
  '/forecast': ['jyyc', 'jingyingyuce', 'yc'],
  '/insights': ['bh', 'bihuan'],
  '/projects': ['zdgz', 'zhongdiangongzuo', 'xm', 'xiangmu'],
  '/kpis': ['zbymb', 'zhibiaoyumubiao', 'zb', 'zhibiao'],
  '/monthly-tasks': ['ydzd', 'yueduzhongdian'],
  '/achievements': ['jdcg', 'jiduchengguo'],
  '/weekly-reports': ['zbfp', 'zhoubaofupan', 'zb', 'zhoubao'],
  '/cps': ['lbtl', 'lianbaotouliu'],
  '/aso': ['asoyh', 'asoyouhua'],
  '/data-entry': ['sjlr', 'shujuluru', 'lr'],
  '/agent-admin': ['agentsr', 'agentshuru'],
  '/departments': ['bmgl', 'bumenguanli'],
  '/users': ['yhgl', 'yonghuguanli'],
  '/audit-logs': ['sjrz', 'shenjirizhi'],
  '/archives': ['gdgl', 'guidangguanli'],
  ai: ['wai', 'wenai', 'fjs', 'fujiashi'],
  cps_warroom: ['zzs', 'zuozhanshi', 'jrizzs', 'warroom'],
  ai_daily: ['jyzd', 'jingyingzhenduan', 'zhenduan', 'jb', 'jianbao'],
  theme: ['zt', 'zhuti', 'sjms', 'shensemoshi'],
  hotkeys: ['kjj', 'kuaijiejian'],
};

/** 命令是否匹配查询：中文标签 / 关键词 / 拼音别名任一包含即可（小写、去空格） */
export function matchCommand(cmd, query) {
  const v = String(query || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!v) return true;
  const text = `${cmd.label || ''} ${cmd.keywords || ''}`.toLowerCase();
  if (text.replace(/\s+/g, '').includes(v) || text.includes(v)) return true;
  return (PINYIN_ALIASES[cmd.key] || []).some((a) => a.includes(v));
}

/** 打分：完整前缀 > 别名前缀 > 包含。用于把「jy」这类短查询的最佳命中排在前面 */
export function scoreCommand(cmd, query) {
  const v = String(query || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!v) return 0;
  const label = String(cmd.label || '').toLowerCase();
  if (label.startsWith(v)) return 3;
  if ((PINYIN_ALIASES[cmd.key] || []).some((a) => a.startsWith(v))) return 2;
  return matchCommand(cmd, v) ? 1 : 0;
}

const RECENT_KEY = 'leobms_cp_recent';
const RECENT_MAX = 5;

/** 最近使用的命令 key（新的在前）。存储被禁 / 内容损坏一律当空 */
export function readRecent(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const raw = storage && storage.getItem(RECENT_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((k) => typeof k === 'string').slice(0, RECENT_MAX) : [];
  } catch (e) { return []; }
}

export function pushRecent(key, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!key) return readRecent(storage);
  const next = [key, ...readRecent(storage).filter((k) => k !== key)].slice(0, RECENT_MAX);
  try { if (storage) storage.setItem(RECENT_KEY, JSON.stringify(next)); } catch (e) { /* 隐私模式 / 配额满 */ }
  return next;
}

/** 无输入时：最近使用置顶（保持最近顺序），其余按原顺序；有输入时按分数排序，同分保持原顺序 */
export function orderCommands(commands, query, recent = []) {
  const v = String(query || '').trim();
  if (!v) {
    const pos = new Map(recent.map((k, i) => [k, i]));
    const top = commands.filter((c) => pos.has(c.key)).sort((a, b) => pos.get(a.key) - pos.get(b.key));
    const rest = commands.filter((c) => !pos.has(c.key));
    return [...top.map((c) => ({ ...c, recent: true })), ...rest];
  }
  return commands
    .map((c, i) => ({ c, i, s: scoreCommand(c, v) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.c);
}
