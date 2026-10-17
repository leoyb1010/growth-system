/**
 * 部署门禁改到干净 worktree（R1 / M11）+ 版本校验 iOS 脱钩（I-2）+ 发布前后对账接线（R1b），2026-10-17
 * ------------------------------------------------------------------
 *   · auto-deploy：后端单测、前端 lint/test/构建都经 run-verify-in-worktree.sh，不再在 APP_DIR 里跑 node --test / npm test；
 *     清理步 always()；Node 22 闸门、步级超时、原子切换、冒烟、回滚保持；对账 baseline 在迁移前、compare 在健康检查后，均不拦部署。
 *   · run-verify-in-worktree.sh：worktree 只含已提交文件；cleanup 失败路径也清；prune 只清本流程残留（外盘离线时别人的 worktree 不许动）。
 *     这里用 npm 桩跑 setup/cleanup，真实 npm ci + 全量门禁的 dry-run 见脚本头注释（集成者在 scratch 克隆上复跑）。
 *   · check-versions.js：Web 三处一致且递增；iOS 声明 GROWTH_MIN_BACKEND_VERSION 时只校验 ≤ backend，缺键退回旧规则。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const WF = fs.readFileSync(path.join(ROOT, '.github/workflows/auto-deploy.yml'), 'utf8');
const SCRIPT = path.join(ROOT, 'backend/scripts/ci/run-verify-in-worktree.sh');
const { checkVersions, cmpSemver, readIosVersions } = require('../scripts/ci/check-versions');

function step(name) {
  const i = WF.indexOf(`- name: ${name}`);
  assert.ok(i >= 0, `缺步骤 ${name}`);
  const j = WF.indexOf('\n      - name: ', i + 10);
  return WF.slice(i, j < 0 ? undefined : j);
}
const order = (...names) => names.map((n) => WF.indexOf(`- name: ${n}`));

test('后端单测与前端 lint/test/构建都在干净 worktree 里，APP_DIR 里不再直接跑', () => {
  const be = step('Backend unit tests');
  assert.match(be, /run-verify-in-worktree\.sh" backend-test "\$APP_DIR"/);
  assert.doesNotMatch(be, /node --test/);
  assert.doesNotMatch(be, /cd "\$APP_DIR\/backend"/);
  assert.match(be, /timeout-minutes: 6/);
  assert.match(be, /DB_STORAGE=:memory:/);
  const fe = step('Install frontend deps & build');
  assert.match(fe, /run-verify-in-worktree\.sh"\n/);
  assert.match(fe, /"\$VERIFY" frontend-check/);
  assert.match(fe, /"\$VERIFY" build "\$APP_DIR" "\$SHA" "\$APP_DIR\/frontend\/\$BUILD_TMP"/);
  assert.doesNotMatch(fe, /^\s*npm (install|test|run lint)\s*$/m, 'APP_DIR 里不再 npm install / test / lint');
  assert.doesNotMatch(fe, /npx vite build/);
  // 原子切换与冒烟一字不改
  assert.match(fe, /ci-page-smoke\.sh" "\$BUILD_TMP"/);
  assert.match(fe, /if \[ -d build \]; then mv build build\.prev; fi\n\s+mv "\$BUILD_TMP" build/);
  assert.match(fe, /echo "swapped=true" >> "\$GITHUB_OUTPUT"/);
  assert.match(fe, /timeout-minutes: 15/);
  const setup = step('Prepare clean verify worktree');
  assert.match(setup, /run-verify-in-worktree\.sh" setup "\$APP_DIR" "\$SHA"/);
  assert.match(setup, /echo "sha=\$SHA" >> "\$GITHUB_OUTPUT"/);
  const clean = step('Cleanup verify worktree');
  assert.match(clean, /if: always\(\)/);
  assert.match(clean, /continue-on-error: true/);
  const [n22, pull, install, prep, unit, front, cleanup, migrate] = order('Assert Node 22', 'Pull latest code', 'Install backend dependencies',
    'Prepare clean verify worktree', 'Backend unit tests', 'Install frontend deps & build', 'Cleanup verify worktree', 'Run DB migrations');
  assert.ok(n22 < pull && pull < install && install < prep && prep < unit && unit < front && front < cleanup && cleanup < migrate);
  // APP_DIR 仍按原流程 reset + 装依赖（线上运行目录）；回滚步原样
  assert.match(step('Pull latest code'), /git reset --hard origin\/main/);
  assert.match(step('Install backend dependencies'), /npm install --prefix backend/);
  assert.match(step('Rollback disk state on pre-restart failure'), /steps\.frontend\.outputs\.swapped/);
  assert.match(step('Assert Node 22'), /v22\.\*/);
});

test('对账接线：baseline 在拉代码之后、迁移之前；compare 在健康检查之后；都 continue-on-error 只告警', () => {
  const base = step('Reconcile baseline (read-only)');
  assert.match(base, /continue-on-error: true/);
  assert.match(base, /reconcile\.sh baseline "\$RUNNER_TEMP\/reconcile-baseline\.json"/);
  const cmp = step('Reconcile after deploy (read-only, warn only)');
  assert.match(cmp, /continue-on-error: true/);
  assert.match(cmp, /reconcile\.sh compare "\$RUNNER_TEMP\/reconcile-baseline\.json"/);
  assert.match(cmp, /GITHUB_STEP_SUMMARY/);
  const [backup, pull, b, migrate, health, c] = order('Pre-deploy DB backup', 'Pull latest code', 'Reconcile baseline (read-only)',
    'Run DB migrations', 'Health check (with auto-rollback)', 'Reconcile after deploy (read-only, warn only)');
  assert.ok(backup < pull && pull < b && b < migrate && migrate < health && health < c);
});

test('版本校验走 check-versions.js（不再内联只认 MARKETING_VERSION 相等）', () => {
  const v = step('Verify version consistency');
  assert.match(v, /node backend\/scripts\/ci\/check-versions\.js "\$APP_DIR"/);
  assert.doesNotMatch(v, /MARKETING_VERSION:\\s\*/);
  assert.match(v, /PREV_VERSION=/);
});

test('check-versions：Web 三处一致 + 递增；iOS 脱钩只校验最低后端版本；缺键退回旧规则', () => {
  const yml = (marketing, min) => `settings:\n  base:\n    MARKETING_VERSION: "${marketing}"\n${min ? `    GROWTH_MIN_BACKEND_VERSION: "${min}"\n` : ''}    CURRENT_PROJECT_VERSION: "18"\n`;
  const base = { fe: '1.107.0', be: '1.107.0', cl: '1.107.0', prev: '1.106.1' };
  assert.equal(checkVersions({ ...base, iosYml: yml('1.107.0') }).ok, true, '旧规则：iOS 同 Web');
  assert.equal(checkVersions({ ...base, iosYml: yml('1.100.1') }).ok, false, '旧规则：iOS 不同即拦');
  assert.equal(checkVersions({ ...base, iosYml: yml('1.100.1', '1.106.2') }).ok, true, '脱钩：App 版本自由，后端满足最低要求即可');
  assert.equal(checkVersions({ ...base, iosYml: yml('1.100.1', '1.107.0') }).ok, true, '等于也满足');
  const tooNew = checkVersions({ ...base, iosYml: yml('2.0.0', '1.108.0') });
  assert.equal(tooNew.ok, false);
  assert.match(tooNew.errors.join('\n'), /iOS 要求后端 ≥ 1\.108\.0/);
  assert.equal(checkVersions({ ...base, iosYml: yml('1.0.0', 'abc') }).ok, false, '非 x.y.z 拦下');
  assert.equal(checkVersions({ ...base, cl: '1.106.9', iosYml: yml('1', '1.0.0') }).ok, false, 'changelog 不一致仍拦');
  assert.equal(checkVersions({ ...base, prev: '1.107.0', iosYml: yml('1', '1.0.0') }).ok, false, '未递增仍拦');
  assert.equal(checkVersions({ ...base, prev: '', iosYml: null }).ok, true, '取不到线上版本、没有 iOS 工程时只看三处');
  assert.ok(cmpSemver('1.10.0', '1.9.9') > 0);
  assert.deepEqual(readIosVersions(yml('1.2.3', '1.106.2')), { marketing: '1.2.3', minBackend: '1.106.2' });
  // 当前仓库的真实文件也必须能过（集成者 bump 版本后这条仍应为绿）
  const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
  const real = checkVersions({
    fe: read('frontend/package.json').version, be: read('backend/package.json').version, cl: read('backend/data/changelog.json').latestVersion,
    iosYml: fs.readFileSync(path.join(ROOT, 'ios/project.yml'), 'utf8'), prev: '',
  });
  assert.equal(real.ok, true, real.errors.join('\n'));
});

// ---------------------------------------------------------------------------
// run-verify-in-worktree.sh：npm 用桩替身，只验证 worktree 生命周期与 prune 护栏
// ---------------------------------------------------------------------------
function gitRepo(root) {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, 'backend'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'frontend'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'backend', 'package.json'), '{}');
  fs.writeFileSync(path.join(repo, 'frontend', 'package.json'), '{}');
  const g = (...a) => { const r = spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  g('init', '-q');
  g('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'add', '.');
  g('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
  // 未跟踪文件 + 一个看起来像生产的 .env：worktree 里都不该出现
  fs.writeFileSync(path.join(repo, 'backend', '.env'), 'JWT_SECRET=prod\n');
  fs.writeFileSync(path.join(repo, 'backend', 'untracked.test.js'), 'x');
  return { repo, g, sha: g('rev-parse', 'HEAD') };
}

function runScript(args, root) {
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/bash\nmkdir -p node_modules\necho "npm $* NODE_ENV=${NODE_ENV:-unset}" >> "$NPM_LOG"\n', { mode: 0o755 });
  return spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, VERIFY_ROOT: path.join(root, 'verify'), NPM_LOG: path.join(root, 'npm.log'), NODE_ENV: 'production' },
  });
}

test('worktree 生命周期：只含已提交文件、npm ci 不带 NODE_ENV=production；cleanup 后记录与目录都清掉', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gs-vwt-')));
  try {
    const { repo, g, sha } = gitRepo(root);
    let r = runScript(['setup', repo, sha], root);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const wt = path.join(root, 'verify', `gs-verify-${sha}`);
    assert.match(r.stdout, new RegExp(`VERIFY_WORKTREE=${wt}`));
    assert.ok(fs.existsSync(path.join(wt, 'backend', 'package.json')));
    assert.ok(!fs.existsSync(path.join(wt, 'backend', '.env')), '没有 backend/.env');
    assert.ok(!fs.existsSync(path.join(wt, 'backend', 'untracked.test.js')), '没有未跟踪文件');
    const npmLog = fs.readFileSync(path.join(root, 'npm.log'), 'utf8').trim().split('\n');
    assert.deepEqual(npmLog, ['npm ci --include=dev --no-audit --no-fund NODE_ENV=unset', 'npm ci --include=dev --no-audit --no-fund NODE_ENV=unset']);
    // 重复 setup（上次被杀留下的残留）也能重建
    r = runScript(['setup', repo, sha], root);
    assert.equal(r.status, 0, r.stderr);
    r = runScript(['cleanup', repo, sha], root);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!fs.existsSync(wt));
    assert.doesNotMatch(g('worktree', 'list'), /gs-verify-/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('cleanup 不带 sha 清掉 VERIFY_ROOT 下所有 gs-verify-*；prune 遇到别人的残留就整体跳过', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gs-vwt-')));
  try {
    const { repo, g, sha } = gitRepo(root);
    assert.equal(runScript(['setup', repo, sha], root).status, 0);
    // 模拟外置盘离线：别人的开发 worktree 目录「不存在」了
    const other = path.join(root, 'offline-disk', 'dev-wt');
    g('worktree', 'add', '-q', '--detach', other, sha);
    fs.rmSync(path.join(root, 'offline-disk'), { recursive: true, force: true });
    let r = runScript(['cleanup', repo, ''], root);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /不属于本流程的 worktree 记录待 prune/);
    const list = g('worktree', 'list', '--porcelain');
    assert.doesNotMatch(list, /gs-verify-/, '本流程的 worktree 已移除');
    assert.match(list, /dev-wt/, '别人的 worktree 记录不许被 prune');
    // 只剩本流程残留（RUNNER_TEMP 被 runner 清空后留下的记录）时才真的 prune
    g('worktree', 'prune');
    assert.equal(runScript(['setup', repo, sha], root).status, 0);
    fs.rmSync(path.join(root, 'verify'), { recursive: true, force: true });
    r = runScript(['cleanup', repo, ''], root);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(g('worktree', 'list', '--porcelain'), /gs-verify-/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('参数护栏：sha 必须是 40 位且存在；build 输出目录必须是绝对路径', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gs-vwt-')));
  try {
    const { repo, sha } = gitRepo(root);
    assert.equal(runScript(['setup', repo, 'main'], root).status, 2);
    assert.equal(runScript(['setup', repo, 'f'.repeat(40)], root).status, 2);
    assert.equal(runScript(['build', repo, sha, 'relative/out'], root).status, 2);
    assert.equal(runScript([], root).status, 2);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
