#!/usr/bin/env node
/**
 * 备份目录保留策略（2026-10 运维流）
 * ------------------------------------------------------------------
 * 只用 Node 内置模块（cron 下依赖缺失 / Node 版本不对时也能跑），**默认 dry-run**：只打印将删除的文件，
 * 必须显式 --apply 才真删。backup.sh 在每次备份成功后以 --apply 调用；失败只告警不影响备份本身。
 *
 * 两种用法：
 *   本地备份目录（backend/backups）
 *     node prune-backups.js --dir backend/backups [--apply]
 *       · growth_system_predeploy_<YYYYMMDD_HHMM>.sqlite —— 按文件名时间戳保留最近 PREDEPLOY_KEEP 份（默认 10）
 *       · 带版本号的发版快照 —— 按版本号（semver）保留最近 RELEASE_KEEP_VERSIONS 个版本（默认 10）的全部文件：
 *           growth_system_release-v1.104.0_20261008_1039.sqlite / growth_system_release-v1.104.0-retry1_…
 *           pre_v1.12.1_20260507_140419.sqlite / pre_deploy_v1.7.0_20260502_200659.sqlite（历史命名）
 *       · daily / weekly / manual 由 backup.sh 按天数清理，这里**不碰**；
 *         其余一次性快照（emergency_*、pre_upgrade_*、manual-archive/ 等）是人工留的，同样不碰。
 *   外置盘副本目录（BACKUP_EXTERNAL_DIR，下设 daily/ weekly/）
 *     node prune-backups.js --external <dir> [--apply]
 *       · daily/ 保留最近 BACKUP_EXTERNAL_KEEP_DAILY 份（默认 14），weekly/ 保留最近 BACKUP_EXTERNAL_KEEP_WEEKLY 份（默认 8）
 *
 * 删除主文件时一并删除同名 -shm / -wal 孤儿文件。只删除匹配命名规则的普通文件，绝不递归、绝不跟随符号链接。
 */
const fs = require('fs');
const path = require('path');

const PREDEPLOY_RE = /^growth_system_predeploy_(\d{8}_\d{4,6})\.sqlite$/;
// 版本快照：捕获版本号与时间戳
const VERSIONED_RES = [
  /^growth_system_release-v(\d+\.\d+\.\d+)(?:-[A-Za-z0-9.]+)?_(\d{8}_\d{4,6})\.sqlite$/,
  /^pre_v(\d+\.\d+\.\d+)_(\d{8}_\d{4,6})\.sqlite$/,
  /^pre_deploy_v(\d+\.\d+\.\d+)_(\d{8}_\d{4,6})\.sqlite$/,
];
const EXTERNAL_RE = /^growth_system_(daily|weekly)_(\d{8}_\d{4,6})\.sqlite$/;

function posInt(v, fallback) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? n : fallback;
}

function compareSemverDesc(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pb[i] - pa[i];
  return 0;
}

function listFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile())   // 不跟随符号链接、不进子目录
    .map((d) => d.name);
}

/** 本地备份目录：返回要删除的主文件名列表（不含 -shm/-wal） */
function planLocal(names, { predeployKeep = 10, releaseKeepVersions = 10 } = {}) {
  const remove = [];
  const predeploy = names.filter((n) => PREDEPLOY_RE.test(n))
    .sort((a, b) => b.match(PREDEPLOY_RE)[1].localeCompare(a.match(PREDEPLOY_RE)[1]));
  remove.push(...predeploy.slice(predeployKeep));

  const byVersion = new Map();
  for (const n of names) {
    for (const re of VERSIONED_RES) {
      const m = n.match(re);
      if (m) {
        if (!byVersion.has(m[1])) byVersion.set(m[1], []);
        byVersion.get(m[1]).push(n);
        break;
      }
    }
  }
  const versions = [...byVersion.keys()].sort(compareSemverDesc);
  for (const v of versions.slice(releaseKeepVersions)) remove.push(...byVersion.get(v));
  return { remove, keptVersions: versions.slice(0, releaseKeepVersions), predeployCount: predeploy.length };
}

/** 外置盘：<dir>/daily、<dir>/weekly 各自按文件名时间戳保留最近 N 份 */
function planExternal(listing, { keepDaily = 14, keepWeekly = 8 } = {}) {
  const remove = [];
  for (const [sub, keep] of [['daily', keepDaily], ['weekly', keepWeekly]]) {
    const files = (listing[sub] || []).filter((n) => {
      const m = n.match(EXTERNAL_RE);
      return m && m[1] === sub;
    }).sort((a, b) => b.match(EXTERNAL_RE)[2].localeCompare(a.match(EXTERNAL_RE)[2]));
    remove.push(...files.slice(keep).map((n) => path.join(sub, n)));
  }
  return { remove };
}

function removeWithSidecars(dir, rel, apply, out) {
  const full = path.join(dir, rel);
  for (const f of [full, `${full}-shm`, `${full}-wal`]) {
    let st;
    try { st = fs.lstatSync(f); } catch (e) { continue; }
    if (!st.isFile()) continue;
    if (apply) fs.unlinkSync(f);
    out.push(f);
  }
}

function parseArgs(argv) {
  const args = { apply: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--apply') args.apply = true;
    else if (a === '--dir') args.dir = argv[++i];
    else if (a === '--external') args.external = argv[++i];
    else throw new Error(`未知参数: ${a}`);
  }
  if (!args.dir === !args.external) throw new Error('用法: prune-backups.js (--dir <本地备份目录> | --external <外置盘目录>) [--apply]');
  return args;
}

function run(argv = process.argv.slice(2), env = process.env, log = console.log) {
  const args = parseArgs(argv);
  const tag = args.apply ? '已删除' : '[dry-run] 将删除';
  const deleted = [];
  if (args.dir) {
    const dir = path.resolve(args.dir);
    const plan = planLocal(listFiles(dir), {
      predeployKeep: posInt(env.PREDEPLOY_KEEP, 10),
      releaseKeepVersions: posInt(env.RELEASE_KEEP_VERSIONS, 10),
    });
    for (const n of plan.remove) removeWithSidecars(dir, n, args.apply, deleted);
    log(`[prune] ${dir}: predeploy ${plan.predeployCount} 份（保留 ${posInt(env.PREDEPLOY_KEEP, 10)}），版本快照保留 ${plan.keptVersions.join(', ') || '无'}`);
  } else {
    const dir = path.resolve(args.external);
    const listing = {};
    for (const sub of ['daily', 'weekly']) {
      const d = path.join(dir, sub);
      listing[sub] = fs.existsSync(d) ? listFiles(d) : [];
    }
    const plan = planExternal(listing, {
      keepDaily: posInt(env.BACKUP_EXTERNAL_KEEP_DAILY, 14),
      keepWeekly: posInt(env.BACKUP_EXTERNAL_KEEP_WEEKLY, 8),
    });
    for (const rel of plan.remove) removeWithSidecars(dir, rel, args.apply, deleted);
    log(`[prune] ${dir}: daily ${listing.daily.length} 份 / weekly ${listing.weekly.length} 份`);
  }
  for (const f of deleted) log(`[prune] ${tag} ${f}`);
  if (!deleted.length) log('[prune] 无需清理');
  return deleted;
}

if (require.main === module) {
  try { run(); } catch (e) { console.error(`[prune] 失败: ${e.message}`); process.exitCode = 1; }
}

module.exports = { run, planLocal, planExternal, compareSemverDesc };
