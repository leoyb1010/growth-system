# 生产安全清单（growth-system）

_最后更新：2026-10-17（按真实现状重写；旧版 4 月清单用 cp 拷 WAL 库、端口写 3001，已作废）_

一句话原则：**线上服务比任何改动都重要。** 改动越小越好；发布后 5 分钟定位不到问题，直接 revert 推 main。

---

## 0. 现状速查

| 项 | 值 |
|---|---|
| 生产机 | LeodeMac-mini-2.local（同时是开发机与 self-hosted runner） |
| 运行目录 APP_DIR | `/Users/leo/WorkBuddy/20260421163042/growth-system`（main 分支，pm2 在这里跑） |
| 进程 | pm2 应用 `growth-system`，`backend/src/app.js`，`--max-memory-restart 500M` |
| 端口 | **58931**（Cloudflare 隧道与 vite 代理都指向它；不是 3001） |
| Node | **22.x**（`~/.local/bin/node`；brew 的 Node 26 不许用于测试、构建和生产进程） |
| 主库 | `backend/growth_system.sqlite`（WAL 模式，旁边的 `-wal` / `-shm` 是库的一部分） |
| 健康检查 | `GET http://localhost:58931/health`（实查库可读写、前端产物在不在；不健康返回 503） |
| 启停 | **只用 `./start-prod.sh`**：内部是 `pm2 delete` + `pm2 start`，**不要 `pm2 restart`**（会 SQLITE_READONLY） |
| 部署 | push main → `.github/workflows/auto-deploy.yml`（self-hosted runner） |
| 隔离验收栈 | `backend/scripts/verify/refresh-db.sh` → 后端 **:58941**（`verify/run-backend.sh`）→ 前端 **:3000**；部署冒烟用 :58951 |

**备份三地**（互相独立的只有三处：内置盘生产库本身、Leo-bubu、iCloud）

| 层 | 位置 | 保留 |
|---|---|---|
| 主快照（含 predeploy / release） | `/Volumes/Leo-bubu/Mac-Offload/Backups/growth-system/snapshots`（`BACKUP_LOCAL_DIR`） | daily 7 天、weekly 4 周、predeploy 10 份、release 最近 10 个版本 |
| 外盘副本 | 同盘 `…/growth-system/daily`、`…/weekly`（`BACKUP_EXTERNAL_DIR`） | daily 14、weekly 8 |
| 兼容链接 | `backend/backups/*.sqlite` → 指向外盘的符号链接（`BACKUP_COMPAT_DIR`） | 跟随主快照 |
| 异地 | iCloud `~/Library/Mobile Documents/com~apple~CloudDocs/growth-backups` | 最新 14 份，每天 03:30 由应用子进程同步 |

- Leo-bubu 磁盘 UUID：`B9F254BC-E339-477A-B618-1057E85AD7F2`。同名挂载点不等于同一块盘，备份脚本每次都校验 UUID。
- 外盘不在时备份 **fail closed**：直接失败告警，**不回落内置盘**（存储规则：明确外置不得静默回落）。
- **iCloud `growth-backups` 是异地备份：禁止 evict、移动、当缓存清理。**

**系统 crontab**（直接执行 APP_DIR 里的脚本，所以 reset 到哪个版本，cron 就跑哪个版本）

| 时间 | 任务 |
|---|---|
| 每天 02:00 | `backend/backup.sh daily` |
| 周日 03:00 | `backend/backup.sh weekly` |
| 每 5 分钟 | `backend/scripts/health-check.sh`（探活 + 告警 + 自愈） |
| 每 5 分钟（错开 1 分） | `backend/scripts/runner-watchdog.sh` |

**应用内定时任务**（Asia/Shanghai，`safeCron` 去重；`GET /api/system/scheduled-runs` 可看最近 200 条与下次执行时间）

03:30 每日清理 + WAL TRUNCATE + iCloud 副本 · 09:00 CPS 预警/哨兵 · 09:40 工作日报（12:10 / 15:10 补发）· 18:30 预测快照与告警 · 周一 08:30 体检 / 09:00 预测周报 / 09:20 商机巡查 · 周五 18:00 周报草稿 / 18:45 周度洞察。
失败自动在同一 run key 上按 5 / 10 / 20 分钟重试，3 次重试都失败标 `dead` 并推管理员告警。

---

## 1. 发布前

1. **时间窗**：避开 **02:00–04:00**（备份、周日 weekly、03:30 清理会删行，干扰对账）与 **09:30–09:45**（09:40 日报 + 启动补偿）。尽量也避开 18:25–18:50（预测评估、周五洞察）。
2. **外盘与异地**：
   ```bash
   /Users/leo/.local/bin/leo-storage status          # 挂载、UUID、可写、余量
   ls -lt "$HOME/Library/Mobile Documents/com~apple~CloudDocs/growth-backups" | head -3   # 当天副本在
   ```
3. **版本快照**（除 CI 自动的 predeploy 之外，手动再留一份带版本号的；走 `.backup` API，不是 cp）：
   ```bash
   cd /Users/leo/WorkBuddy/20260421163042/growth-system && bash backend/backup.sh release-v1.x.y
   ```
   需要单独导出一份时用 `VACUUM INTO` 或 `.backup`，**不要 cp 在线库**（WAL 里未合并的数据会丢、副本可能损坏）：
   ```bash
   sqlite3 -readonly "file:$PWD/backend/growth_system.sqlite?mode=ro" "VACUUM INTO '/Volumes/Leo-bubu/Mac-Offload/Backups/growth-system/snapshots/manual_$(date +%Y%m%d_%H%M).sqlite'"
   ```
4. **隔离栈验收**（不对 58931 跑任何验收，会假性全红还吃配额）：
   ```bash
   bash backend/scripts/verify/refresh-db.sh        # .backup 刷 /private/tmp/growth-verify/verify.sqlite
   bash backend/scripts/verify/run-backend.sh       # :58941，AUDIT_MODE=1（不跑定时、不外发）
   (cd frontend && ./build-preview.sh /private/tmp/growth-ui-preview)   # 不裸跑 vite build（默认会写 frontend/build = 生产产物）
   ```
   `/private/tmp` 会被系统日清，verify.env / verify.sqlite 可能被吞，验收前重建。
5. **真实登录逐页**：/ /today /week /forecast /insights /projects /kpis /cps /aso /weekly-reports /data-entry，每页点开子页签与主要弹窗；无 pageerror / console.error、无错误边界。
6. **测试**：`cd backend && NODE_ENV=test npm test`；`cd frontend && npm test && npm run lint`。
7. **版本号**：frontend / backend `package.json` 与 `backend/data/changelog.json` 的 `latestVersion` 三处一致且比线上大，并写 changelog（否则用户不会收到更新提示）。
   iOS：`ios/project.yml` 声明了 `GROWTH_MIN_BACKEND_VERSION` 时只要求它 ≤ 后端版本；没声明时要求 `MARKETING_VERSION` 与 Web 同版本（`backend/scripts/ci/check-versions.js`）。
8. **会改数据的迁移单独一个版本发**：先在隔离库 / 生产只读副本上跑，记录前后计数与「从哪份快照恢复」。改预测模型必须 bump `MODEL_VERSION`。

---

## 2. 部署时流水线做了什么（auto-deploy.yml）

1. Node 22 闸门（runner 与 pm2 里的进程都要是 22）。
2. 记录回滚点（只认 `backend/backups/.last-successful-deploy-sha`）。
3. **predeploy 快照**（`backup.sh predeploy`，外盘不在即失败、中止部署，线上不受影响）。
4. stash 未提交改动（会 POPO 告警）→ `git reset --hard origin/main`。
5. **发布前对账基线**（只读，`backend/scripts/verify/reconcile.sh baseline`，失败不拦部署）。
6. 版本一致性校验 → APP_DIR `npm install --prefix backend`。
7. **干净 worktree 门禁**：`$RUNNER_TEMP/gs-verify-<sha>`（`backend/scripts/ci/run-verify-in-worktree.sh`）里 `npm ci`、后端单测、前端 lint / test、构建；产物直接输出到 `frontend/build.next.$$`。worktree 里只有已提交文件，没有 `backend/.env`。用完 `git worktree remove --force`，prune 只清本流程残留。
8. 页面冒烟（:58951，生产库在线备份 + 新代码 + 新产物，14 页）→ 原子 `mv` 切换 `frontend/build`。
9. 迁移（60 秒超时）→ `pm2 delete` + `pm2 start` → 健康检查（失败自动回滚代码并重启）。
10. **发布后对账**（只读，`reconcile.sh compare`，差异写 job summary，只告警不改结论）。

本地复跑门禁（不碰生产）：`git clone <仓库> /scratch/clone && VERIFY_ROOT=/scratch/verify bash /scratch/clone/backend/scripts/ci/run-verify-in-worktree.sh all /scratch/clone "$(git -C /scratch/clone rev-parse HEAD)" /scratch/build-out`。

---

## 3. 发布后

1. 看 job summary 的「发布前后对账」：integrity、KPI 按年季、CPS 按月必须一致；业务表行数变化要能用部署窗口内的真实录入解释；schema 变化在有新迁移时属预期。
2. `curl -s http://localhost:58931/health` 的 `version` 是新版本、`status` 是 ok。
3. 真实登录逐页（同第 1 节第 5 条，至少主控台 / 预测 / CPS / 周报）。
4. 心跳面板：`health-check` 与本次涉及的定时任务没有转红。
5. **任何数字对不上，5 分钟定位不到：直接 revert 推 main**，不要在线上排查。

手动对账（只读，任何时候都可以跑）：
```bash
bash backend/scripts/verify/reconcile.sh baseline /private/tmp/rc-before.json
# …发布…
bash backend/scripts/verify/reconcile.sh compare /private/tmp/rc-before.json
```

**03:30 清理对对账的影响**：每天 03:30 会硬删 refresh_tokens（过期 7 天）、ai_result_cache（过期）、AI 摘要（90 天）、audit_logs（365 天）、email_logs（90 天）、notifications（已读 90 天 / 全部 180 天），以及 2026-10-17 起的 **ai_call_logs 180 天、agent_requests 90 天（仍被操作草稿引用的保留）、scheduled_runs 90 天（running 不删）、notification_deliveries 180 天**；随后 `wal_checkpoint(TRUNCATE)` 并同步 iCloud。对账若跨过 03:30，这些表的行数下降属预期——所以发布避开 02:00–04:00。对账报告把它们列为「运行/日志类表的自然增减」。

---

## 4. 回滚

**代码回滚（首选）**：`git revert <坏提交>` → push main，走正常流水线。健康检查失败时流水线会自动退回上一个成功版本并重启。
- **revert 也必须升版本号**：版本门禁（backend/scripts/ci/check-versions.js）要求本次 backend 版本 > 线上 /health 的版本。revert 之后版本会回落，所以同一个提交里要把 frontend/backend package.json 和 changelog latestVersion 一起改成下一个补丁号（例如 1.107.0 坏了，revert 时写 1.107.1），并在 changelog 里写「回滚 X」。不升版本号的 revert 会被门禁拦下，线上仍是坏版本。
- **紧急手工回滚**（流水线不可用时）：`git reset --hard <好提交>` → `(cd backend && npm install) && (cd frontend && npm install --include=dev)` → `./start-prod.sh`。依赖必须先装：例如 v1.107.0 引入 zod 4，旧 node_modules 起不来新代码，反过来也一样。完成后把 `backend/backups/.last-successful-deploy-sha` 写成这个好提交，否则下次部署失败时会退到更旧的版本。

**数据库恢复（只在数据被写坏时，人工执行）**：迁移只增不删，回退代码一般就够；DB 不自动回滚（会丢部署后的真实写入）。

```bash
cd /Users/leo/WorkBuddy/20260421163042/growth-system
pm2 delete growth-system
# 1) 现场整组挪到旁边留存（不要删，-wal 里可能有已提交但没合并的数据）
INC="backend/backups/incident-$(date +%Y%m%d_%H%M)"; mkdir -p "$INC"
mv backend/growth_system.sqlite backend/growth_system.sqlite-wal backend/growth_system.sqlite-shm "$INC"/ 2>/dev/null
# 2) 从快照恢复（.restore 走 SQLite 备份 API）
sqlite3 backend/growth_system.sqlite ".restore '/Volumes/Leo-bubu/Mac-Offload/Backups/growth-system/snapshots/<快照>.sqlite'"
sqlite3 backend/growth_system.sqlite "PRAGMA integrity_check;"     # 必须 ok
# 3) 拉起（迁移会在启动前执行）
./start-prod.sh
```
恢复后跑一遍 `reconcile.sh`，并把「从哪份快照恢复、丢了哪段时间的写入」记下来告诉用户。

---

## 5. 运维 runbook

### 5.1 外盘（Leo-bubu）离线导致 predeploy 失败

- 现象：部署在「Pre-deploy DB backup」失败（`leo-storage status` 报错 / 外置盘未挂载 / UUID 不匹配）。POPO 收到「部署在重启前失败」。
- 影响：**线上不受影响**（失败发生在 reset 之前，磁盘未动）。同时 02:00 备份与 03:30 iCloud 同步也会失败告警。
- 处置：
  1. **不要**把 `BACKUP_LOCAL_DIR` 改回内置盘，也不要绕过 predeploy（存储规则：明确外置不得静默回落）。
  2. `leo-storage status`、`diskutil list`，确认盘是否在、是否被识别成别的卷。重新挂载后核对 UUID 为 `B9F254BC-…-1057E85AD7F2`。
  3. 盘回来后：`bash backend/backup.sh manual` 验证一次（看到「✅ 备份完成」），再在 GitHub 上 re-run 失败的部署。
  4. 盘短期回不来而又必须发安全修复：由用户本人明确决定临时方案，并在盘回来后把临时快照挪回外盘。默认答案是「不发版，等盘」。

### 5.2 iCloud 同步子进程卡死（backupWorkerService）

- 现象：每天 03:30 清理日志都是同一条 `异地副本同步失败`（如「iCloud 备份任务超时，已与主服务隔离」），且之后每天立刻返回同一个失败；`ps -ef | grep offsite-backup-worker` 能看到残留子进程（常是 U / D 状态，卡在内核 / File Provider）。
- 原因：子进程陷入不可中断 I/O 时 `active` 不会释放，主进程不再起新的 worker（这是刻意的：不让卡死的进程越积越多）。
- 处置：
  1. 选安静时段（避开 02:00–04:00、09:30–09:45）执行 `./start-prod.sh`（delete + start）重启进程，`active` 随进程重置。
  2. 子进程若重启后仍残留，先查 iCloud / File Provider 状态（系统设置 → iCloud、`brctl status`），不要反复 `kill -9` 循环。
  3. 手动补同步一次并看结果：
     ```bash
     cd /Users/leo/WorkBuddy/20260421163042/growth-system && /Users/leo/.local/bin/node -e 'require("./backend/node_modules/dotenv").config({path:"./backend/.env"});require("./backend/src/services/backupWorkerService").runOffsiteBackup().then(r=>console.log(r),e=>{console.error(e.message);process.exit(1)})'
     ```
  4. 核对 iCloud `growth-backups` 最新文件是当天 02:00 的 daily。

### 5.3 服务挂了 / 健康检查自愈

- `health-check.sh` 每 5 分钟：连续 3 轮失败执行 `start-prod.sh` 自愈，30 分钟内最多一次；**pm2 里进程不在或不是 online 时不受节流、本轮直接拉起**（2026-10-17）。有 GitHub Actions job 在跑时只告警不动手。
- 人工：`pm2 list` → `pm2 logs growth-system --lines 200` → `./start-prod.sh`。迁移卡住时 `SKIP_MIGRATE=1 ./start-prod.sh`，事后必须补跑迁移。
- 日志：`backend/backups/health.log`。

### 5.4 runner offline / 部署排队不执行

- 先看 ClashX `/connections`：Runner.Listener 被系统代理带到 SG 节点会假死。规则里已有 `actions.githubusercontent.com` DIRECT。不要调看门狗阈值。
- 看门狗日志：`backend/backups/runner-watchdog.log`。

### 5.5 定时任务进了 dead

- POPO 收到「定时任务重试用尽：<任务名>」。`GET /api/system/scheduled-runs`（管理员）看 `last_error`、`attempts`、开始/结束时间。
- 修复根因后，当天如需补跑：重启进程会触发各任务的启动补偿（只补当天错过的）；dead 状态当天不会再自动执行，必要时由管理员手工触发对应功能。

### 5.6 心跳误报

- 心跳一律直连（Node 自带 fetch 不读代理，shell 端 `--noproxy '*'`）。ClashX 开增强 / TUN 模式时，**需要用户在 ClashX 规则里给心跳域名（如 `hc-ping.com`）加 DIRECT**，否则可能被代理节点吞掉而误报。
- 未配置 `HEARTBEAT_BASE_URL` 时所有心跳都是 no-op。

---

## 6. 外部心跳

- 配置：`backend/.env` 写 `HEARTBEAT_BASE_URL`（如 `https://hc-ping.com/<ping-key>`）和可选的 `HEARTBEAT_SLUG_PREFIX`（如 `gs-`），改完 `./start-prod.sh` 生效（shell 端下一轮即生效）。
- 地址规则：`${HEARTBEAT_BASE_URL}/${HEARTBEAT_SLUG_PREFIX}${slug}`，开始 `/start`，失败 `/fail`；5 秒超时，失败吞掉，不带请求体。接收端必须在生产机之外（D11）。
- slug：`daily-cleanup` `weekly-report-draft` `cps-daily` `forecast-daily` `forecast-weekly-digest` `project-health-batch` `opportunity-patrol` `weekly-insight` `work-reminder` `work-reminder-retry` `backup-daily` `backup-weekly` `health-check` `runner-watchdog`。接收端需按这些 slug 先建好检查项（周期按任务频率，`health-check` / `runner-watchdog` 5 分钟）。

---

## 7. 上 Litestream 前的三个前提（本轮不做，缺 R2 凭证）

1. **去掉应用内 WAL TRUNCATE**：`cronService.js` 每天 03:30 的 `PRAGMA wal_checkpoint(TRUNCATE)` 会和 Litestream 长期持有的读锁冲突，退化成 busy 却仍记 ok。先删掉或改 PASSIVE。
2. **launchd 独立托管**：Litestream 不放 pm2（`start-prod.sh` 的 `pm2 delete` 不得牵连它）。
3. **shadow 目录位置对照存储规则**（`/Users/leo/.config/leo-storage/skill/SKILL.md`）：外盘是运行依赖，盘离线时的行为要先想清楚。

真做过一次 `restore -timestamp` 并对账通过，才宣布「时间点恢复可用」。

---

## 8. 禁止事项

| 不要做 | 原因 / 替代 |
|---|---|
| `cp` 在线库（含 -wal / -shm） | WAL 会拷坏、漏数据。用 `.backup`、`VACUUM INTO` 或 `backup.sh` |
| 单独删快照旁的 `-wal` / `-shm` | 可能含未合并数据；要整理先打开做 checkpoint 生成新副本 |
| `pm2 restart growth-system` | SQLITE_READONLY；用 `./start-prod.sh` |
| 对 58931 跑 ui-acceptance / 压测 / 冒烟 | 假性全红、吃配额、可能写生产；用隔离栈 :58941 / :3000 |
| 裸跑 `vite build` / `npm run build` 到 `frontend/build` | 那是线上产物目录；用 `build-preview.sh <临时目录>` |
| 外盘离线时把备份改到内置盘 | 违反存储规则；见 5.1 |
| evict / 移动 / 清理 iCloud `growth-backups` | 异地备份 |
| `sequelize.sync({ force: true })`、`DROP TABLE`、无 WHERE 的 `DELETE` | 不可恢复 |
| 在生产工作区直接改代码不提交 | 下次部署会被 stash；用分支 / worktree |
| 02:00–04:00、09:30–09:45 部署 | 见第 1 节 |
| 代码里硬编码密钥 / token | 放 `backend/.env`；运维令牌放 `backend/.env.ops` |
