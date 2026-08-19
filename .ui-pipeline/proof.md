# growth-system 视觉验证记录（2026-08-18，v1.65.0）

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


---

## 第三轮复审（v1.65.0）：PASS

自动扫描 17 路由（1440）：0 控制台报错、0 横向溢出、0 圆角、0 阴影（inset 3px 左边条属契约允许）、
0 深色图形填充（唯一保留：主控台「时间进度」参考条，石墨=目标线语义）。

本轮修掉的实质缺陷：
- 预测全年判断口径错配（1 季目标比 4 季预测）→ 目标不全的指标不判，MODEL_VERSION v5，测试锁死
- CPS 下季度投影与全年口径不一致 → 统一日模型
- CPS 趋势图柱系列被静默丢弃（未注册 BarChart）
- 今日更新「已更新 N 个」把已删项目算进去
- 季度成果优先级「高」显示成深绿（antd 预设名 error 被主题映成绿）
- 更新说明弹窗 1300 个硬编码灰（暗色主题黑底黑字）

视觉：登录页黑底 → 浅底红锚点；蓝色 logo → 红底 L；甘特/走势/标签全面去黑；动效老层并入三档令牌。
信息架构：/week 页签壳撤掉；5 个死页面删除。

---

## 视觉升级 v2（一至三期）：PASS

- 主控台首屏：主角带成型（30/40px 大数字、双条、8 周走势），右侧利润 + 今天要盯的三件事；截图 v2-home / v2-dark-home。
- 今日更新：统计横带 + 表 L2；本周：决策卡 L2；预测/CPS：主角 L2；其余 L1。
- 字号种类 24 → 6（CSS + JSX + index.css 全部映射，300+ 处）；间距全部落在七档。
- 副驾驶入顶栏胶囊，点击在按钮处弹出（PanelModal 560×640，锚定点击点）；关注中心 = 未读 + 待处理；侧栏圆点。
- ⌘K：唤起 / 12 条页面命令 / 搜索「支付」返回结果 / ↓+Enter 跳转 /projects 实测通过。
- View Transitions：`document.startViewTransition` 可用，160ms crossfade；reduced-motion 关闭。
- 图表：tooltip 统一 L3 玻璃、轴/网格/图例统一皮肤（resolveChartColors 注入缺省）。
- 契约测试 v2：圆角只允许令牌、阴影只允许两枚令牌、渐变仅 mask/skeleton/texture；229 项通过。
- 溢出：2560/1920/1440/1366/1280 × 17 路由零溢出、零 nowrap 撑破。
