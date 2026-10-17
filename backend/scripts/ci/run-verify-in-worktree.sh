#!/bin/bash
# 在干净的 git worktree 里跑部署门禁（2026-10-17 R1 / M11）。
#
# 背景：单测原本直接在生产工作区 APP_DIR 里跑——会吃到未跟踪文件（10/15 热修的未跟踪测试对着已还原的旧代码断言），
# 导出类测试会往 backend/uploads/exports 写临时文件，backend/.env 也就在旁边。现在：
#   APP_DIR 仍按原流程 reset --hard + npm install（它是线上运行目录，回滚语义不变）；
#   测试、lint、前端构建全部在 ${VERIFY_ROOT}/gs-verify-<sha> 这个只含已提交文件的 worktree 里做，
#   依赖用 npm ci 按锁文件装（含 devDependencies —— 后端 UI 守卫测试会读 frontend/node_modules/@babel/parser，
#   等价替代原「单测前补齐前端 devDependencies」那段）；
#   构建产物直接输出到调用方给的目录（部署时是 APP_DIR/frontend/build.next.$$，同盘，之后原子 mv 不变）。
#
# 用法：run-verify-in-worktree.sh <模式> <repo_dir> [sha] [构建输出目录]
#   setup           建 worktree（已存在先清掉）+ 装前后端依赖；stdout 最后一行 VERIFY_WORKTREE=<路径>
#   backend-test    后端单测（内存库，限时 BACKEND_TEST_TIMEOUT 秒，默认 330）
#   frontend-check  前端 lint + vitest
#   build <out>     prebuild（PWA revision + CSS 语法闸门）+ vite build 到 <out>，校验 index.html
#   cleanup         移除 worktree（sha 为空时移除 VERIFY_ROOT 下所有 gs-verify-*）+ 只 prune 本流程的残留
#   all [out]       setup → backend-test → frontend-check → build → cleanup（本地 dry-run 用；失败也清理）
# VERIFY_ROOT 默认 $RUNNER_TEMP（runner 每个 job 的临时目录），本地缺省 ${TMPDIR:-/tmp}。
set -euo pipefail
unset HTTP_PROXY HTTPS_PROXY http_proxy https_proxy ALL_PROXY all_proxy NO_PROXY no_proxy

MODE="${1:-}"; REPO="${2:-}"; SHA="${3:-}"; OUT="${4:-}"
usage() { echo "用法：$0 <setup|backend-test|frontend-check|build|cleanup|all> <repo_dir> [sha] [out_dir]" >&2; exit 2; }
[ -n "${MODE}" ] && [ -n "${REPO}" ] || usage
REPO="$(cd "${REPO}" && pwd)"
SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
TIMEOUT_PY="${SELF_DIR}/../run-with-timeout.py"
VERIFY_ROOT="${VERIFY_ROOT:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}}"
# 取物理路径：git worktree list 记的是真实路径（/tmp → /private/tmp），不归一化就对不上、清不掉
mkdir -p "${VERIFY_ROOT}"
VERIFY_ROOT="$(cd "${VERIFY_ROOT}" && pwd -P)"

need_sha() {
  [[ "${SHA}" =~ ^[0-9a-f]{40}$ ]] || { echo "❌ 需要 40 位 commit sha，收到：'${SHA}'" >&2; exit 2; }
  git -C "${REPO}" cat-file -e "${SHA}^{commit}" || { echo "❌ 仓库里没有 commit ${SHA}" >&2; exit 2; }
}
wt_path() { printf '%s/gs-verify-%s' "${VERIFY_ROOT}" "${SHA}"; }

# 只 prune 本流程留下的残留：git worktree prune 会清掉所有「目录不存在」的 worktree 记录，
# 外置盘离线时连别人的开发 worktree（如 /Volumes/... 下的升级分支）也会被当成残留删掉——那不是我们能动的。
safe_prune() {
  local plan
  plan="$(git -C "${REPO}" worktree prune --dry-run -v 2>&1 || true)"
  [ -n "${plan}" ] || return 0
  if printf '%s\n' "${plan}" | grep -vE '^Removing worktrees/gs-verify-[0-9a-f]{40}[0-9]*: ' | grep -q .; then
    echo "⚠️ 有不属于本流程的 worktree 记录待 prune（可能是外置盘离线），本次跳过 prune，交人工判断：" >&2
    printf '%s\n' "${plan}" >&2
    return 0
  fi
  git -C "${REPO}" worktree prune -v || true
}

remove_one() {
  local wt="$1"
  if git -C "${REPO}" worktree list --porcelain | grep -qxF "worktree ${wt}"; then
    git -C "${REPO}" worktree remove --force "${wt}" || true
  fi
  case "${wt}" in "${VERIFY_ROOT}"/gs-verify-*) rm -rf "${wt}" ;; esac
}

do_cleanup() {
  if [ -n "${SHA}" ]; then
    remove_one "$(wt_path)"
  else
    git -C "${REPO}" worktree list --porcelain | sed -n 's/^worktree //p' | while IFS= read -r wt; do
      case "${wt}" in "${VERIFY_ROOT}"/gs-verify-*) remove_one "${wt}" ;; esac
    done
  fi
  safe_prune
}

npm_ci() {
  # NODE_ENV 一律清掉：回滚步 source 过 backend/.env（NODE_ENV=production）时 npm 会丢 devDependencies（2026-10-12 踩过）
  ( cd "$1" && env -u NODE_ENV PUPPETEER_SKIP_DOWNLOAD=1 npm ci --include=dev --no-audit --no-fund )
}

do_setup() {
  need_sha
  local wt; wt="$(wt_path)"
  remove_one "${wt}"
  safe_prune
  git -C "${REPO}" worktree add --detach "${wt}" "${SHA}"
  # 干净副本：只有已提交文件。backend/.env 不在里面 —— 测试打不到生产库与生产凭证
  test ! -e "${wt}/backend/.env" || { echo "❌ worktree 里出现了 backend/.env（不该被跟踪）" >&2; exit 1; }
  npm_ci "${wt}/frontend"
  npm_ci "${wt}/backend"
  echo "VERIFY_WORKTREE=${wt}"
}

do_backend_test() {
  need_sha
  local wt; wt="$(wt_path)"
  test -d "${wt}/backend/node_modules" || { echo "❌ 先跑 setup：${wt}" >&2; exit 1; }
  # 测试库钉死内存库：worktree 里没有 .env，但仍显式写死，不靠「恰好没有」
  ( cd "${wt}/backend" && env -u NODE_ENV DB_DIALECT=sqlite DB_STORAGE=:memory: NODE_ENV=test \
      /usr/bin/python3 "${TIMEOUT_PY}" "${BACKEND_TEST_TIMEOUT:-330}" node --test )
}

do_frontend_check() {
  need_sha
  local wt; wt="$(wt_path)"
  test -d "${wt}/frontend/node_modules" || { echo "❌ 先跑 setup：${wt}" >&2; exit 1; }
  # 静态检查：hook 写在条件 return 之后、渲染期读下面才声明的 const、用了没导入的函数——构建与单测都拦不住
  ( cd "${wt}/frontend" && env -u NODE_ENV npm run lint && env -u NODE_ENV npm test )
}

do_build() {
  need_sha
  [ -n "${OUT}" ] || { echo "❌ build 需要输出目录" >&2; exit 2; }
  case "${OUT}" in /*) ;; *) echo "❌ 输出目录必须是绝对路径：${OUT}" >&2; exit 2 ;; esac
  local wt; wt="$(wt_path)"
  test -d "${wt}/frontend/node_modules" || { echo "❌ 先跑 setup：${wt}" >&2; exit 1; }
  # prebuild 必须显式跑：绕开 `npm run build` 就绕开了它（PWA revision + CSS 语法闸门）
  ( cd "${wt}/frontend" && env -u NODE_ENV npm run prebuild && env -u NODE_ENV npx vite build --outDir "${OUT}" --emptyOutDir )
  test -f "${OUT}/index.html" || { echo "❌ 构建产物缺少 index.html：${OUT}" >&2; exit 1; }
}

case "${MODE}" in
  setup) do_setup ;;
  backend-test) do_backend_test ;;
  frontend-check) do_frontend_check ;;
  build) do_build ;;
  cleanup) do_cleanup ;;
  all)
    need_sha
    OUT="${OUT:-${VERIFY_ROOT}/gs-verify-build-${SHA}}"
    trap 'do_cleanup' EXIT
    do_setup
    do_backend_test
    do_frontend_check
    do_build
    echo "✅ 干净 worktree 门禁全部通过（构建产物：${OUT}）"
    ;;
  *) usage ;;
esac
