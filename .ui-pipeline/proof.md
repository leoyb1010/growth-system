# growth-system 视觉验证记录（2026-08-18，v1.61.0 候选）

## 结论：PASS（Level 2）

## 契约核对
| 契约项 | 证据 |
|---|---|
| 实际值红实心、无黑色图形 | Bullet / QuarterBars / BulletTable / ForecastGlance 已改；shell.css 无 `background: var(--ink)` 作图形；截图 dash-a / forecast2 |
| 无整块铺色 | AI 提醒条、antd Alert 主题、CPS/成果/用户通知条、预测告警全部白底 + 左 3px |
| 数字带单位、同页同写法 | CPS 全页 fmtMoney/fmtCount；指标表按行单位；顶栏「万元」；数字与「天」留空格 |
| 无「个点」 | grep 为零（仅注释） |
| 无大面积空白 | 主控台重点业务并入部门 GMV；风险/偏差并排；预测速览三量并排；ASO 自动跳最近有数据日；月度/行动项空态写清下一步 |
| 费解符号 | 周节奏条改可点日期格（点选按日看变更） |
| 按钮生效 | 主决策区更新进展→抽屉、查看详情→跳转并展开；情景 Segmented 真实鼠标点击切换生效 |

## 数据/功能缺陷（本轮顺带修掉的既有 bug）
- 预测 `global_growth:null` 被当成 0% → 预测页首屏比主控台乐观 6.6%（后端根因 + 测试锁死）
- 广告组无指标行被判「GMV 落后」（后端 0/0 判 error）
- 周报画布加右栏后被裁切（ResizeObserver）
- 指标表合计把万元与万单混加

## 渲染证据
- 1440：/private/tmp/growth-verify/shots/all-*.png（18 页 fullPage）+ dash-a / week2 / today / forecast2 / cps2 / report2
- 三档宽度横向溢出：scripts/ui-acceptance.js（1440/1280/914 × 18 路由 = 0 溢出）
- 交互：9 条真实点击检查全通过；情景切换/周节奏点日/ASO 自动跳日单独探针通过
- 自动化：backend 228 项测试；API 写链路回归通过（隔离库）

## 接受的偏差
- 检测器「side-tab 3px 左边条」×8：设计方案明确要求（导航选中态、列表选中行、告警块），保留
- antd Progress / Tabs 墨条的 width/left 过渡：组件内部动画，不可改为 transform
- 周报**输出内容**保持前一日版本（用户要求），深蓝页眉与橙色"接近"档不在本轮范围
- 移动端：用户决定不做

## 未做 / 后续
- iOS 端同步（需 Xcode 机器）
