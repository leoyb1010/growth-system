# 数据卫生报告 2026-10-12（只读，未改任何数据）

数据源：生产库的在线备份 `/private/tmp/growth-verify/verify.sqlite`（2026-10-12 19:48 刷新）。全部查询只读。
本报告不含任何邮箱地址，只标注「有 / 无」。

## 1. 用户邮箱：16 个账号中 13 个没有邮箱

邮件通道（周报、预警、提醒）对没有邮箱的人发不出去；POPO 的个人接收人也按邮箱匹配。

| 用户名 | 角色 | 状态 | 有邮箱 |
|---|---|---|---|
| Iris | admin | active | 无 |
| admin | admin | active | 无 |
| guben | cps_channel_user | active | 无 |
| kedaxunfei | cps_channel_user | active | 无 |
| putui | cps_channel_user | active | 无 |
| zhijian | cps_channel_user | active | 无 |
| ray | cps_channel_viewer | active | 无 |
| suzehong | dept_staff | active | 无 |
| fengzhili | supervisor | active | 无 |
| zhangyi | supervisor | active | 无 |
| zhuhe | supervisor | active | 无 |
| chenyongnan | dept_manager | disabled | 无 |
| yanglimin | dept_manager | disabled | 无 |
| yuanbo | admin | active | 有 |
| shanglushan | dept_manager | active | 有 |
| chenjieshun | dept_staff | active | 有 |

**需要业务补录**（在用账号，按优先级）：
- 主管 `fengzhili` / `zhangyi` / `zhuhe`：周报和预警的主要读者
- `Iris`（admin，运营组）、`suzehong`（运营组 dept_staff）
- 渠道账号 `guben` / `kedaxunfei` / `putui` / `zhijian` / `ray`：只有在需要给渠道发邮件时才补
- `admin` 是共用管理号，建议不补邮箱，通知统一发到真人账号 `yuanbo`
- `chenyongnan` / `yanglimin` 已停用，不用补

## 2. KPI 负责人：27 条在用 KPI 全部没有 owner_user_id

`kpis.owner_user_id` 在全部 27 条未删除的 KPI 上都为空，所以凡是按人路由的提醒或预警，都只能退回到部门负责人或管理员。

| 年 | 季度 | 部门 | 条数 | 指标 |
|---|---|---|---|---|
| 2026 | Q4 | 拓展组 | 1 | GMV |
| 2026 | Q4 | 袁博 | 1 | 净利润 |
| 2026 | Q4 | 运营组 | 2 | GMV、学习会员GMV |
| 2026 | Q3 | 拓展组 | 3 | B端兜底价GMV、GMV、其他新形态GMV |
| 2026 | Q3 | 袁博 | 1 | 净利润 |
| 2026 | Q3 | 运营组 | 5 | CPS GMV、GMV、学习会员GMV、新订单量、订单总量 |
| 2026 | Q2 | 拓展组 | 3 | GMV、净利润、高意向客户 |
| 2026 | Q2 | 运营组 | 6 | GMV、学习会员GMV、客诉率、新订单量、私域（语培）GMV、订单总量 |
| 2026 | Q1 | 拓展组 | 2 | GMV、净利润 |
| 2026 | Q1 | 运营组 | 3 | GMV、学习会员GMV、私域（语培）GMV |

**需要业务补录**：至少给当前季度（2026 Q4）的 4 条 KPI 指定负责人。历史季度可以不补。

## 3. 超过 30 天未读的通知：312 条（共 546 条未读）

| 用户名 | 角色 | 超 30 天未读 | 最早一条 |
|---|---|---|---|
| admin | admin | 72 | 2026-08-07 |
| Iris | admin | 59 | 2026-08-07 |
| shanglushan | dept_manager | 30 | 2026-08-10 |
| guben | cps_channel_user | 25 | 2026-08-10 |
| zhijian | cps_channel_user | 25 | 2026-08-10 |
| putui | cps_channel_user | 25 | 2026-08-10 |
| kedaxunfei | cps_channel_user | 25 | 2026-08-10 |
| ray | cps_channel_viewer | 25 | 2026-08-10 |
| suzehong | dept_staff | 20 | 2026-08-17 |
| chenjieshun | dept_staff | 6 | 2026-09-04 |

按类型：work_reminder 226、forecast_alert 69、cps_alert 11、digest 6。

观察：
- 5 个渠道账号（guben / kedaxunfei / putui / zhijian / ray）的积压全是 work_reminder，标题都是「每日工作日报 · 今日正常」（每人 25 条，只有这一种标题）。也就是说，内部日报被推给了渠道账号。这属于通知路由问题，归 Stream B 判断是否收窄。
- `admin`（共用号）和 `Iris` 的积压最多，和第 1 节的建议一致：通知应发给真人账号。
- 本报告不做清理。如需归档，应由产品决定规则（例如超 30 天的 work_reminder 自动标为已读），而不是直接删数据。

## 复现查询

```sql
-- 1
SELECT username, role, status, CASE WHEN email IS NOT NULL AND trim(email)<>'' THEN 'yes' ELSE 'no' END has_email FROM users;
-- 2
SELECT year, quarter, dept_id, indicator_name FROM kpis WHERE deleted_at IS NULL AND owner_user_id IS NULL;
-- 3
SELECT user_id, type, count(*) FROM notifications
 WHERE read_at IS NULL AND created_at < datetime('now','-30 days') GROUP BY 1,2;
```
