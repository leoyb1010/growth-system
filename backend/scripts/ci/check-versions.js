#!/usr/bin/env node
/**
 * 部署前版本一致性校验（auto-deploy.yml「Verify version consistency」步调用）。
 *
 * Web 三处必须一致：frontend/package.json、backend/package.json、backend/data/changelog.json 的 latestVersion。
 * 不一致时前端「有新版本」弹窗不会触发，用户一直停在旧前端。并且必须比线上（/health 的 version）递增。
 *
 * iOS（2026-10-17 I-2 版本脱钩，与 ios 流的契约）：
 *   ios/project.yml 的 settings.base 声明 GROWTH_MIN_BACKEND_VERSION: "x.y.z" 时，MARKETING_VERSION 不再要求等于 Web 版本，
 *   只校验 GROWTH_MIN_BACKEND_VERSION ≤ backend 版本（semver 比较）—— App 声明「需要后端至少 x.y.z」，后端不能比它旧。
 *   缺该键时退回旧规则：MARKETING_VERSION 必须等于 backend 版本（兼容还没脱钩的分支）。
 *
 * 用法：PREV_VERSION=<线上版本，可空> node backend/scripts/ci/check-versions.js [仓库根目录，默认 cwd]
 */
const fs = require('fs');
const path = require('path');

const SEMVER_RE = /^\d+\.\d+\.\d+$/;

function cmpSemver(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function readIosVersions(projectYml) {
  const pick = (key) => {
    const m = projectYml.match(new RegExp(`^\\s*${key}:\\s*["']?([^"'\\s#]+)["']?`, 'm'));
    return m ? m[1] : null;
  };
  return { marketing: pick('MARKETING_VERSION'), minBackend: pick('GROWTH_MIN_BACKEND_VERSION') };
}

/** 纯函数：返回 { ok, errors[], notes[] }，便于测试 */
function checkVersions({ fe, be, cl, iosYml, prev }) {
  const errors = [];
  const notes = [];
  if (!(fe === be && be === cl)) {
    errors.push('版本不一致，中止部署（三处必须同时 bump）：');
    errors.push(`   frontend/package.json          = ${fe}`);
    errors.push(`   backend/package.json           = ${be}`);
    errors.push(`   backend/data/changelog.json    = ${cl}  (latestVersion)`);
    errors.push('   影响：版本号不一致时前端更新提示不会弹，用户会一直停在旧前端。');
  }
  if (iosYml != null) {
    const ios = readIosVersions(iosYml);
    if (ios.minBackend) {
      if (!SEMVER_RE.test(ios.minBackend)) {
        errors.push(`ios/project.yml 的 GROWTH_MIN_BACKEND_VERSION 不是 x.y.z：${ios.minBackend}`);
      } else if (cmpSemver(ios.minBackend, be) > 0) {
        errors.push(`iOS 要求后端 ≥ ${ios.minBackend}，但本次 backend 只有 ${be}（先发后端，或下调 GROWTH_MIN_BACKEND_VERSION）`);
      } else {
        notes.push(`iOS 已脱钩：App ${ios.marketing || '—'}，要求后端 ≥ ${ios.minBackend}（本次 ${be}，满足）`);
      }
    } else if (ios.marketing !== be) {
      errors.push(`ios/project.yml MARKETING_VERSION = ${ios.marketing}，与 backend ${be} 不一致`);
      errors.push('   未声明 GROWTH_MIN_BACKEND_VERSION 时按旧规则要求 iOS 与 Web 同版本；脱钩请在 settings.base 加 GROWTH_MIN_BACKEND_VERSION。');
    }
  }
  if (!errors.length && prev && cmpSemver(be, prev) <= 0) {
    // 判等不判增的话，一次都不 bump 也照样放行，而「上线了但版本没动」正是更新弹窗永不触发的那种情况。
    errors.push(`版本未递增，中止部署：本次 ${be}，线上已是 ${prev}`);
    errors.push('   三处版本一致但没有 bump —— 用户端不会收到更新提示，仍停在旧前端。');
  }
  return { ok: errors.length === 0, errors, notes };
}

function main(root = process.cwd(), prev = process.env.PREV_VERSION || '') {
  const read = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
  const iosPath = path.join(root, 'ios/project.yml');
  const result = checkVersions({
    fe: read('frontend/package.json').version,
    be: read('backend/package.json').version,
    cl: read('backend/data/changelog.json').latestVersion,
    iosYml: fs.existsSync(iosPath) ? fs.readFileSync(iosPath, 'utf8') : null,
    prev,
  });
  for (const n of result.notes) console.log(`ℹ️ ${n}`);
  if (!result.ok) {
    for (const e of result.errors) console.error(e.startsWith('   ') ? e : `❌ ${e}`);
    return 1;
  }
  console.log(`✅ 版本一致且已递增: ${prev || '(无基线)'} → ${read('backend/package.json').version}`);
  return 0;
}

module.exports = { checkVersions, cmpSemver, readIosVersions, main };
if (require.main === module) process.exit(main(process.argv[2] || process.cwd()));
