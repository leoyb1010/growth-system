# 增长系统 · iOS 原生 App（SwiftUI）

纯原生 iOS 客户端（非 PWA），连接现有线上后端（REST + SSE），复用全部业务能力与权限。

## 技术栈
- Swift 5.9 语言模式 / SwiftUI，最低 **iOS 17**（2026-10-17 D4 起；状态管理用 Observation `@Observable`，不再用 ObservableObject/Combine）
- URLSession + async/await（自研 APIClient：Bearer 注入、401 自动刷新、`{code,data,message}` 解析、SSE 流式）
- Keychain 存令牌；Swift Charts 画图；PhotosPicker 选图；UIActivityViewController 系统分享
- 无第三方依赖；工程由 **XcodeGen** 从 `project.yml` 生成

## 版本号与后端兼容（2026-10-17 D5 起）

iOS 版本号**与 Web 脱钩**：

| 字段 | 在哪 | 含义 |
|---|---|---|
| `MARKETING_VERSION` | project.yml `settings.base` | iOS 自己的版本，从 **2.0.0** 起，只在 iOS 能力变化时涨 |
| `GROWTH_MIN_BACKEND_VERSION` | project.yml `settings.base` | 本 App 需要的最低后端版本（如 `"1.107.0"`）。部署校验读这一行做兼容性检查；App 启动读 `/health` 的 `data.version`（退回 `/api/changelog`），低于它时顶部提示「后端版本过低」 |
| `CURRENT_PROJECT_VERSION`（build 号） | `Config/Base.xcconfig`，默认 19 | 构建前 `tools/set-build-number.sh` 按 git 提交数写 `Config/BuildNumber.local.xcconfig`（gitignore）覆盖 |

「我的 → 应用」显示「App 2.0.0 (build) · 需要后端 ≥1.107.0」和当前后端版本。

```bash
cd ios
tools/set-build-number.sh      # 按 git 提交数注入 build 号（不在 git 里则保留默认 19）
xcodegen generate
```

**什么时候改 `GROWTH_MIN_BACKEND_VERSION`**：iOS 用到了某个后端版本才有的接口或字段时，把它改成那个后端版本。只改 Web/后端、不动 iOS 时不用碰 iOS 的任何版本号。

## 契约快照（I-5）

`backend/test/contractFixtures.test.js` 在内存库里用真实 controller 生成 `backend/test/contract-fixtures/*.json`，
iOS 的 `GrowthAppTests/ContractFixtureTests` 把这个目录作为测试资源读入，断言解码与显示格式（比值 ×100、null 显示「—」、预测 v10 状态）。

- 后端 CI 只校验「生成结果 = 已提交夹具」，不一致就红并给出第一处差异；
- 有意改接口：`cd backend && UPDATE_CONTRACT_FIXTURES=1 NODE_ENV=test npm test` 重生成，提交夹具，再跑 iOS 测试；
- `notifications.json` 里带 `_pending_fields` 时，说明那几个字段是按 notify 流契约手写的样例，后端实现合入后重生成即可。

## 已实现（一期）
- 登录 / 首登强制改密 / 退出（令牌存 Keychain，重启免登）
- 总览驾驶舱：KPI 卡、目标进度、项目状态分布图、本周关注、今日变化、即将到期（下拉刷新）
- 项目：列表（管理优先级排序 + 搜索）、360 详情（动作/风险/成果/月度）、**就地快速更新**（进度/状态/本周进展）
- 周报：查看最新 / 一键生成 / **按项目配图（拍照或相册→压缩→上传）** / **导出 PNG 系统分享**（存相册、发飞书微信）
- AI 副驾：SSE 流式问答（打字机效果，可中断）
- 我的：账号信息、改密、服务器地址切换、版本

## 已实现（v1.21.0 新增）
- **重点业务**：ASO / CPS 看板 + CPS 区入口
- **CPS 经营预测**：本季度/下季度/本半年度/本年度 的中性值 + 区间 + 置信度（接 `/cps/forecast`）；**新签情景模拟**（停投/腰斩/维持/加投 + N天后恢复 + 续费衰减）实时看各周期缺口；实际→预测分叉图；渠道筛选
- **CPS 渠道日报录入**：手机端上报当日签约/退款/客诉（接 `/cps/channel-entry`，channel_id 由后端按数据范围强制注入）
- **APNs 推送注册**：登录后申请通知授权并上报 device token（接 `/push/devices`）；登出注销。**需在 Xcode 启用 Push Notifications 能力 + 后端配 `APNS_*` 凭证才会真实下发；未配则空跑、不影响其它功能**

## 已实现（v1.33.0 新增：追平 Web v1.30–v1.32）
- **动效体系**：`Design/Motion.swift` 是与 Web `components/ui/motion/` 一一对应的原子层——三态按钮、过冲落定数字、分步进度条、骨架屏、内容交接帧、流水式进场、扩散环、卡片扫光、数值提交反馈、首屏 stagger。全部 transform/opacity，零新依赖。
  - **改动效先读 `Motion.swift` 的文件头**：三条硬约束（不做布局重算 / 参数只走 Motion tokens / Reduce Motion 必须直达终值）和两个故意的例外都写在那里。
  - 新增原子必须在 Reduce Motion 下降级，且两条分支的终值是同一个表达式。
- **经营预测**：全年达成概率大卡（含本季概率与缺口/富余）、四季度置信区间图（p25–p75 区间带 + 实际/预测/目标三线）、驾驶舱速览卡、指标页「预计收官 P50」微标签。色阶阈值与 Web `probColor()` 一致（≥70 绿 / ≥40 黄 / 其余红）。
- **渠道只读观察者**（`cps_channel_viewer`）：金额字段由服务端整键删除，客户端把「缺失」与「零」严格区分——金额位显示「无金额权限」、趋势图改画签约单数、渠道排行整卡不渲染、藏掉必然 403 的预测入口。`Ability.cpsCountOnly` 镜像后端 `req.access.cpsCountOnly`。

> ⚠️ **`FlexibleDouble` 会把解不出的值兜成 0**。服务端可能删键或给 null 的字段（金额、p25/p75、attainment_pct）必须用 `decodeFlexDoubleOptional`，否则「无权限」和「缺数据」都会显示成 0，这是会误导决策的。

## iPad（v1.34.0）

这个 target 的 `TARGETED_DEVICE_FAMILY` 一直是 `"1,2"`，**它从第一天就能装到 iPad 上当原生应用**——只是此前朝向锁死竖屏、布局全按 iPhone 窄屏写。v1.34.0 起 iPad 支持全部四个朝向（iPhone 仍只竖屏，见 project.yml 的 `INFOPLIST_KEY_UISupportedInterfaceOrientations_iPad/_iPhone`）。

大屏布局全部走 `Design/Adaptive.swift`：

| 用法 | 场景 | 效果 |
|------|------|------|
| `.contentColumn()` | 数据页、卡片流 | regular 下夹到 `Layout.contentMax`(1080) 并居中 |
| `.readableColumn()` | 长文本、详情页 | 夹到 680，控制每行字数 |
| `.formColumn()` | 登录、录入表单 | 夹到 420 |
| `.adaptiveTiles(minimum:)` | 瓷砖网格 | 系统按宽度算列数，取代写死的 `.flexible()` 对 |
| `.heroTiles()` | 驾驶舱大卡 | 同上，**另有宽度上限**，否则卡片被拉成信箱条 |
| `.chartFrame(_:)` | 所有图表 | regular 下按比例加高，避免宽高比失控 |

**三条规矩：**

1. **判断依据一律用 `horizontalSizeClass`，不要用 `UIDevice.userInterfaceIdiom`。** iPad 进入 Split View / Stage Manager 后宽度会变 compact，那时就该退回单列——看 idiom 会在分屏下给出错误答案。
2. **新增页面必须挂列宽约束。** 不挂的后果是内容在 13" 横屏铺满约 1300pt，正文一行 80+ 个中文字。二级页面（push/sheet 进去的）最容易漏，而它们恰好是长文本最集中的地方。
3. **图表高度不能写死。** 宽度在 iPad 上会翻两三倍，高度不动则趋势线被压平——一段 33% 的增长看起来几乎水平，属于会让人低估波动的缺陷，不只是难看。

**改 iPad 相关的东西要在 iPad 上构建一次**（这条路径在 v1.34.0 之前从来没被构建或运行过）：

```bash
xcodebuild -project GrowthApp.xcodeproj -scheme GrowthApp -sdk iphonesimulator -destination 'platform=iOS Simulator,name=iPad Pro 13-inch (M5)' build
```

三种形态都要看：**全屏横屏**（regular，多列）、**Slide Over / 1/3 分屏**（compact，必须完全退回 iPhone 单列）、**Stage Manager 窄窗口**。
另外底部 TabBar 的形态在 iPadOS 16/17 与 18+ 不同（前者底部有栏、后者是顶部悬浮 pill），
`FloatingAI` 的避让高度靠运行时 `#available(iOS 18, *)` 分档——改那里要在 iPadOS 17 与 18+ 的 iPad 模拟器上各看一次。

**主导航**：`MainTabView` 用 `.tabViewStyle(.sidebarAdaptable)`（iOS 18 API，`#available` 运行时门控），iPad 上 pill 左端会多一个侧栏展开按钮，**展开与否由用户决定**；iPadOS 16/17 与 iPhone 落回普通 TabView，行为不变。已用探针 App 在 iPad Pro 13"/iPadOS 26 实测对旧式 `.tabItem` 生效。刻意没有手搓 `NavigationSplitView`——那要多一套导航代码，且进出分屏时 size class 切换会重建视图树、丢掉 tab 内的导航状态。

**项目页双栏**（2026-10-17）：regular 宽度下项目页用 `NavigationSplitView`（列表常驻 + 详情并排），只在这个 tab 内部，
不影响顶层 TabView；分屏进入 compact 时退回单栏 NavigationStack。

已知未做（按投入产出比排序，需要时再排期）：
- 预测页「参数在左图在右」两栏、指标/业务的分段改并排。
- regular 下把图表隐藏的 X 轴放回来（需要抽稀刻度，避免标签重叠）。
- 多窗口（`UIApplicationSceneManifest`）：`SessionManager` 是 App 层单实例，两窗口天然共享登录态；但若验证下来需要任何跨窗口状态同步机制就该放弃。
- **登录后的界面尚未在 iPad 上做端到端目视核对**（需要账号）。已验证到组件级：36 个单测含三档宽度矩阵与像素级列宽断言，双设备实装启动无崩溃。

## 测试

> **iOS 只在 MacBook Pro 上开发、编译、测试**（`ssh leoyuan@leoyuanmacbook-pro`，专用克隆 `~/code/growth-system-ios`）。生产 Mac mini 不跑任何 iOS 编译，不留 DerivedData 或模块缓存。后端单测里的 Swift 契约那条默认跳过，在 MacBook 上设 `GROWTH_NATIVE_CONTRACTS=1` 才会跑。

```bash
ios/tools/ci-check.sh          # 一条命令：build 号 → xcodegen → iPhone build+test → iPad build → 编译告警必须为 0
node ios/tools/run-contract-tests.cjs   # 合成传输契约（在 MacBook 上跑；TMPDIR 指到临时目录）
```
手动跑：
```bash
xcodebuild -project GrowthApp.xcodeproj -scheme GrowthApp \
  -sdk iphonesimulator -destination 'platform=iOS Simulator,name=iPhone 18 Pro Max' test
```
58 个单元测试（2026-10-17），主要分组：
- `ContractFixtureTests` —— 读后端生成的契约夹具，断言解码与显示格式（见上「契约快照」）。
- `VersionAndRoutingTests` —— 最低后端版本比较、深链路由表、推送失败文案、稍后时间。
- `AbilityTests` —— 权限表对齐 `backend/src/middleware/auth.js` 的护栏，后端加角色/改权限这里就该红。
- `DecodingTests` —— 后端真实响应形状的解码断言。这个 App 的主要失效模式是**静默解码失败**（逐字段 `try?` + 兜默认值），表现是卡片空白而不是报错。
- `RenderTests` —— 用 `ImageRenderer` 离屏渲染新组件，断言「渲染得出来」且「不是纯色」。守的是**静止态**：动效前那一帧就必须已经可读。
  想人工过目渲染结果时，把 PNG 落盘目录传进测试进程：
  ```bash
  xcrun simctl spawn booted launchctl setenv GROWTHAPP_RENDER_DUMP /tmp/render
  ```

## CI：MacBook self-hosted runner（I-3）

`.github/workflows/ios-ci.yml`：push 到 main 且改了 `ios/**` 或 `backend/test/contract-fixtures/**` 时，
在带 `xcode` 标签的 self-hosted runner 上跑契约测试 + `ios/tools/ci-check.sh`。它是**独立 workflow**，
与 auto-deploy 无依赖：runner 没注册或 MacBook 关机时 job 只会排队（GitHub 24 小时后自动取消），不阻塞部署。

在 MacBook 上注册 runner（需要你本人操作，仓库管理员权限）：
1. GitHub 仓库 → Settings → Actions → Runners → **New self-hosted runner** → 选 macOS / ARM64，页面会给出下载命令和一次性 token；
2. 在 MacBook 上建独立目录（不要放进 `~/code` 里的克隆）：`mkdir -p ~/actions-runner-growth && cd ~/actions-runner-growth`，按页面执行下载、解压；
3. 配置时**加 `xcode` 标签**（生产 Mac mini 的 runner 没有这个标签，所以 iOS job 不会跑到生产机上）：
   `./config.sh --url https://github.com/leoyb1010/growth-system --token <页面给的 token> --name macbook-xcode --labels xcode --work _work`
4. 装成登录项服务：`./svc.sh install && ./svc.sh start`（`./svc.sh status` 查看）；
5. 确认 `xcodebuild -version`、`xcodegen --version`、`node -v`（22.x，`~/.local/bin` 已在 workflow 的 PATH 里）都可用；
6. 在 Actions 页面手动触发一次「iOS CI」（workflow_dispatch）验证。
Runner 若跟 ClashX 系统代理走境外节点出现假死（Mac mini 9/13 的老问题），在代理规则里给 `actions.githubusercontent.com` 配 DIRECT。

## 发布到 TestFlight（I-1）

一次性准备（需要你本人）：
1. **开通 Apple Developer Program**（付费，年费）：developer.apple.com → Account → Enroll；
2. 记下 **Team ID**：developer.apple.com → Account → Membership details（10 位，如 `ABCDE12345`）；
3. App Store Connect → 我的 App → **新建 App**：平台 iOS，Bundle ID 选 `com.growthsystem.app`（没有就先在 Certificates, Identifiers & Profiles 里注册，勾选 Push Notifications），SKU 随意；
4. App Store Connect → 用户和访问 → 集成 → **App Store Connect API** → 生成密钥（角色 App Manager），记下 **Key ID**、**Issuer ID**，下载 `AuthKey_<KeyID>.p8`（只能下载一次；按本机存储规则放到受控目录，勿入库、勿发聊天）；
5. （可选）本机 Xcode 里也要用这个 Team：新建 `ios/Config/Signing.local.xcconfig`，写一行 `DEVELOPMENT_TEAM = <Team ID>`。

每次发布（在 MacBook 上）：
```bash
cd <仓库>/ios
DEVELOPMENT_TEAM=<Team ID> ASC_KEY_ID=<Key ID> ASC_ISSUER_ID=<Issuer ID> ASC_KEY_PATH=<AuthKey_xxx.p8 路径> \
  tools/release-testflight.sh            # DRY_RUN=1 只归档导出不上传；GROWTH_PUSH=0 不带推送能力
```
脚本依次：按提交数注入 build 号 → `GROWTH_PUSH=1 xcodegen generate` → `xcodebuild archive` → `exportArchive`（`tools/ExportOptions.plist`，app-store-connect）→ `xcrun altool --upload-app`。
缺任一环境变量会直接报错退出。SSH 会话里签名读不到登录钥匙串：先 `security unlock-keychain ~/Library/Keychains/login.keychain-db`，或在 MacBook 图形会话的终端里执行。
上传后 5–30 分钟在 TestFlight 可见；内部测试员（最多 100 人）装 TestFlight App 即可安装，90 天有效，不再有 7 天过期。

## 推送（I-4）

- 默认生成的工程**不带** `aps-environment`：免费个人账号签不了它，带上就装不了机。此时「我的 → 应用 → 推送」显示「推送未启用：当前安装包未开通推送能力」；
- 付费账号开通后：`GROWTH_PUSH=1 xcodegen generate`（引用 `push.yml` → `GrowthApp/GrowthApp.entitlements`），TestFlight 包默认就是这样打的；
- 后端还需在 `.env` 配 `APNS_KEY_ID / APNS_TEAM_ID / APNS_KEY_PATH / APNS_BUNDLE_ID / APNS_ENV`（p8 按存储规则放受控位置）；
- 点推送：按 payload 里的 `link`（顶层或 `data.link`）走与站内通知同一张路由表（`Core/AppRouter.swift` 的 `DeepLink`）；没有可识别的 link 时打开通知中心。**当前后端推送 payload 还不带 link**，需要后端在 `pushService.sendToUsers` 的 data 里加 `link`（及 `notification_id`）；
- 注册失败只在本地记录并在设置页显示原因：后端没有上报接口（建议新增 `POST /api/push/devices/error {message}`）。

## 在真机上运行（需一台装有完整 Xcode 的 Mac）

> ⚠️ **真机部署/签名必须有完整 Xcode**（App Store 安装）。只有 Command Line Tools 无法 `xcodebuild`、无法签名、无法装真机——这是 Apple 的硬性要求，没有命令行绕过。

### 0. 拉取最新代码
```bash
git clone https://github.com/leoyb1010/growth-system.git   # 已有则：git checkout main && git pull
cd growth-system/ios
```

### 1. 生成并打开工程
```bash
brew install xcodegen          # 如未装
xcodegen generate              # 新增的 ForecastView/ChannelEntryView/PushManager 等按目录自动纳入
open GrowthApp.xcodeproj
```

### 2. 配置后端地址
**默认已内置生产隧道域名 `https://growth.leoyuan.top`，无需任何修改即可登录。**（v1.29.4 起；此前是占位符，装上连不上后端。）

需要连别的环境时，不要改代码——装上后在 App「我的 → 服务器设置」里切换即可。地址必须是 **HTTPS**（满足 iOS ATS）。
> **覆盖安装会保留 UserDefaults**：若这台 iPhone 之前在 App 内设过服务器地址，覆盖后仍以那个地址为准。要回到默认值请在「服务器设置」里清掉。

### 3. 签名（账号相关）
选中 `GrowthApp` target → **Signing & Capabilities** → 勾 **Automatically manage signing**，**Team** 选你的 Apple ID（免费个人账号即可真机调试）。
付费账号开通后改用 `ios/Config/Signing.local.xcconfig` 固定 Team（见「发布到 TestFlight」），不用每次手选。
> 要 APNs 真实推送：`GROWTH_PUSH=1 xcodegen generate`（需付费开发者账号）。不加也能正常跑，推送链路空跑、不影响预测等功能。

### 4. 推真机（覆盖现有 App）
1. Xcode 顶部选择你连接的 iPhone（数据线连接，首次需「信任此电脑」）。
2. 点 ▶︎ Run。**因为 bundle id 相同 (`com.growthsystem.app`)，会直接覆盖现有 App（数据/设置保留）。**
3. 首次安装后，在 iPhone「设置 → 通用 → VPN与设备管理」信任你的开发者证书。

> 免费 Apple ID 真机调试有效期 7 天；正式分发建议走 **TestFlight**（付费开发者账号，内部最多 100 人，零审核摩擦）。

## 验证记录
- 一期：`xcodebuild` 对 **iphonesimulator** 与 **iphoneos（arm64 真机 SDK）** 均 **BUILD SUCCEEDED**；模拟器安装 + 启动 + 登录页渲染正常
- v1.21.0 新增文件：已通过 `swiftc -parse` 语法校验。后端 `/cps/forecast`、`/cps/channel-entry`、`/push/devices` 均已在生产 v1.21.0 联调通过
- v1.29.6：
  - `xcodebuild` 对 **iphonesimulator** **BUILD SUCCEEDED**，开启 `SWIFT_STRICT_CONCURRENCY=targeted` 后 **0 error / 0 warning**
  - iPhone 17 Pro 模拟器全新安装 + 启动 + 登录页渲染正常，版本号显示 1.29.6
  - 权限表与后端 `middleware/auth.js` 做了**逐条机器比对**：10 个角色、161 条权限完全一致（脚本见提交记录）
  - ⚠️ **本机 `xcodebuild test` 跑不起来**：测试 bundle 能正常编译产出 `GrowthAppTests.xctest`，
    但运行阶段一直停在测试运行器握手，不产出任何用例输出（与 Claude 的模拟器集成报的
    `xcode-select` 未指向 Xcode.app 是同一类环境问题，需 `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer` 后复验）。
    因此本轮改用**独立可执行**直接编译真实源码（Ability / JSONValue / 各 Models）执行等价断言，
    30 条全部通过（角色 Tab 集合、渠道账号无 ai.use、监督者只读、week_focus 数组、
    参考指标 rate=null 不被兜底成 0、大写 Department、周报 preview、JSONValue 编码数组/字典）。
    XCTest 用例已入库（`GrowthAppTests/`），在 Xcode 图形界面或环境正常的机器上可直接运行。
- v1.29.4（开发机 Xcode 26.6，已可完整编译）：
  - `xcodebuild` 对 **iphonesimulator** **BUILD SUCCEEDED**，**0 error / 0 warning**（原 5 条 NSLock 跨 await 告警已消除）
  - 模拟器（iPhone 17 Pro / iOS 26）安装 + 启动 + 登录页渲染正常，无崩溃
  - 生产 API 连通性实测：`https://growth.leoyuan.top/api/auth/login` 与 `/api/auth/me` 均返回预期的 `{code,data,message}` 封装
  - ⚠️ 未做**登录后**的真机/模拟器端到端联调（无测试账号），`business_cards` 等改动是按后端 `dashboardController.js` 与 Web `DashboardPage.js` 的实际字段对齐实现的

## 工程结构
```
ios/
├─ project.yml                 # XcodeGen 工程定义（iOS 17、版本与最低后端版本、权限说明、ATS）
├─ push.yml                    # GROWTH_PUSH=1 时 include：挂 entitlements（aps-environment）
├─ Config/Base.xcconfig        # build 号默认值 + 可选的 BuildNumber/Signing 本地覆盖
├─ tools/                      # set-build-number / ci-check / release-testflight / ExportOptions / 契约测试
└─ GrowthApp/Sources/
   ├─ App/                     # 入口、根视图、TabBar
   ├─ Core/                    # APIClient / TokenStore / Keychain / SessionManager / Services
   ├─ Models/                  # 与后端响应对齐的 Codable（宽松解析）
   ├─ Design/                  # Theme(色板对齐Web) / Components / ShareSheet
   └─ Features/                # Auth / Dashboard / Projects / WeeklyReport / AI / Profile
                               # Business（ASO+CPS看板 / ForecastView 预测 / ChannelEntryView 录入）
   # Core 另含 PushManager.swift（APNs 注册）+ AppDelegate 适配器
```

## 与后端的唯一依赖改动
后端 `M1`：`/auth/login` 与 `/auth/refresh` 在响应 body 返回 `refresh_token`（供 App 无 Cookie 鉴权）。
**Web 端不受影响**（仍走 httpOnly Cookie）。

## 后续可选
- ~~APNs 原生推送~~ ✅ 已接入注册与 CPS 预警触发（v1.21.0）；待 Xcode 开能力 + 后端配 `APNS_*` 凭证即可真实下发
- ~~CPS 渠道日报录入~~ ✅ 已实现（v1.21.0）
- 动作项/风险就地建改、离线缓存（SwiftData）、生物识别解锁、看板日期范围筛选、主屏 Widget
