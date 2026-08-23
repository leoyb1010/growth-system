# UI Brief

## Outcome

- User-visible outcome: 审计报告中的安全、口径、跨端、视觉、动效和移动端问题全部落地，形成可上线的经营工作台。
- Success signal: P0/P1 清零；两主题、关键弹层、全部安全子页签、390/914/1440 通过；控制台零告警；数据口径有明确标签与端到端守卫。

## Users and situation

- Primary users: 管理员、部门负责人、业务运营与受限专项账号。
- Job to be done: 快速判断经营状态、定位风险、完成录入/导入/复核，并确信数据范围与口径可靠。
- Environment and devices: macOS 生产机；Web 桌面/窄屏/移动浏览器；SwiftUI iOS。

## Scope

- In scope: 审计报告除明确排除域以外的全部修复；Web/iOS/邮件/周报/PWA；安全守卫与隔离验收。
- Out of scope: 用户明确保留的业务待定表与业务输入；账号本人操作；本轮未解除授权的数据来源。

## Facts and constraints

- Product facts: `Operate` 型经营系统；“东方行情台”；红=增长/达成，绿=风险/落后，墨=交互。
- Technical constraints: React 18 + Vite 6 + antd 5；Express + Sequelize + SQLite；SwiftUI；生产与隔离栈同机。
- Accessibility / localization constraints: 简体中文；WCAG AA；键盘/触控/VoiceOver；reduced-motion；移动触控热区至少 44px。

## References

- Product references: 当前真实路由、现有设计令牌、LedgerIcon、审计报告与隔离栈截图。
- Visual references: `.ui-pipeline/design.md` 的行情台合同；不引入外部品类模板。

## Assumptions and open decisions

- Assumptions: 保留现有视觉方向，只做结构、语义、状态和精度升级；新推送只到唯一目标账号。
- Open decisions: 明确排除域的 Q3 聚合修复等待单独授权。
