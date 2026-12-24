/**
 * 迁移注册表（有序数组）
 * ------------------------------------------------------------------
 * 约定：
 *  - 每条迁移 id 唯一、按数字前缀排序，一经发布不可修改。
 *  - up(sequelize, helpers) 内部必须幂等（用 helpers 探测后再执行）。
 *  - 只允许新增表 / 新增列 / 新增索引；禁止删除、改类型、动数据。
 *  - 新增表优先交给 sequelize.sync({force:false}) 创建；此处只处理
 *    sync 不会做的「给已有表加列 / 加索引」以及需要确定性 DDL 的场景。
 *
 * helpers: { tableExists, columnExists, indexExists, addColumnIfMissing, getDialect, quoteIdent }
 */

module.exports = [
  // ----------------------------------------------------------------
  // 000_baseline_v4_columns
  // 把历史上散落在文档里的 V4 ALTER TABLE 固化为可重放迁移。
  // 生产库这些列早已存在 → 全部走 column-exists 跳过，纯对账，零副作用。
  // 仅用于「万一某环境漏执行过手工 ALTER」时自动补齐。
  // ----------------------------------------------------------------
  {
    id: '000_baseline_v4_columns',
    description: 'V4 历史列对账（users / projects 闭环字段，幂等补齐）',
    async up(sequelize, h) {
      const dialect = h.getDialect(sequelize);
      const bool = dialect === 'sqlite' ? 'BOOLEAN NOT NULL DEFAULT 0' : 'BOOLEAN NOT NULL DEFAULT false';

      // users 表 V4 列
      const userCols = [
        ['email', 'VARCHAR(100)'],
        ['mobile', 'VARCHAR(20)'],
        ['status', "VARCHAR(20) NOT NULL DEFAULT 'active'"],
        ['must_change_password', bool],
        ['last_login_at', dialect === 'sqlite' ? 'DATETIME' : 'TIMESTAMP'],
        ['last_login_ip', 'VARCHAR(50)'],
        ['data_scope_type', 'VARCHAR(20)'],
        ['data_scope_value', 'TEXT'],
        ['token_version', 'INTEGER NOT NULL DEFAULT 0'],
        ['cps_channel_id', 'INTEGER'],
        ['cps_role', 'VARCHAR(20)'],
        ['aso_role', 'VARCHAR(20)'],
      ];
      for (const [col, type] of userCols) {
        await h.addColumnIfMissing(sequelize, 'users', col, type);
      }

      // projects 表 V4 闭环列
      const projectCols = [
        ['year', 'INTEGER NOT NULL DEFAULT 2026'],
        ['owner_user_id', 'INTEGER'],
        ['priority', "VARCHAR(2) NOT NULL DEFAULT '中'"],
        ['next_action', 'TEXT'],
        ['action_owner_user_id', 'INTEGER'],
        ['action_due_date', 'DATE'],
        ['decision_needed', bool],
        ['decision_owner_user_id', 'INTEGER'],
        ['closed_at', dialect === 'sqlite' ? 'DATETIME' : 'TIMESTAMP'],
        ['closed_by', 'INTEGER'],
        ['block_reason', 'TEXT'],
        ['creator_id', 'INTEGER'],
        ['updater_id', 'INTEGER'],
      ];
      for (const [col, type] of projectCols) {
        await h.addColumnIfMissing(sequelize, 'projects', col, type);
      }
    },
  },

  // ----------------------------------------------------------------
  // 001_add_year_to_monthly_tasks_achievements
  // monthly_tasks / achievements 缺 year 列，只按 quarter 过滤会跨年混数据。
  // 加列后回填：monthly_tasks 从 month(形如 2026-04)前4位；achievements 从 completed_at，
  // 否则 created_at，最后兜底当前年。回填 UPDATE 用 year IS NULL 守卫，幂等可重放。
  // ----------------------------------------------------------------
  {
    id: '001_add_year_to_monthly_tasks_achievements',
    description: 'monthly_tasks / achievements 增加 year 列并回填（跨年季度过滤正确性）',
    async up(sequelize, h) {
      // SQLite 与 Postgres 的取年 / 模式匹配写法不同；语义一致，已执行过的库不会重跑。
      const sqlite = h.getDialect(sequelize) === 'sqlite';
      const yearOf = (c) => (sqlite ? `CAST(strftime('%Y', ${c}) AS INTEGER)` : `CAST(EXTRACT(YEAR FROM ${c}) AS INTEGER)`);
      const fourDigits = sqlite ? "substr(month,1,4) GLOB '[0-9][0-9][0-9][0-9]'" : "substr(month,1,4) ~ '^[0-9]{4}$'";
      // monthly_tasks.year
      await h.addColumnIfMissing(sequelize, 'monthly_tasks', 'year', 'INTEGER');
      if (await h.tableExists(sequelize, 'monthly_tasks')) {
        await sequelize.query(
          "UPDATE monthly_tasks SET year = CAST(substr(month,1,4) AS INTEGER) " +
          `WHERE year IS NULL AND month IS NOT NULL AND length(month) >= 4 AND ${fourDigits}`
        );
        await sequelize.query(
          `UPDATE monthly_tasks SET year = ${yearOf('created_at')} ` +
          "WHERE year IS NULL AND created_at IS NOT NULL"
        );
      }
      // achievements.year
      await h.addColumnIfMissing(sequelize, 'achievements', 'year', 'INTEGER');
      if (await h.tableExists(sequelize, 'achievements')) {
        await sequelize.query(
          `UPDATE achievements SET year = ${yearOf('completed_at')} ` +
          "WHERE year IS NULL AND completed_at IS NOT NULL"
        );
        await sequelize.query(
          `UPDATE achievements SET year = ${yearOf('created_at')} ` +
          "WHERE year IS NULL AND created_at IS NOT NULL"
        );
      }
    },
  },

  // ----------------------------------------------------------------
  // 002_kpis_unique_index
  // kpis 表零唯一约束，去重仅靠应用层 findOne-then-create，存在竞态且重复导入会翻倍。
  // 加部分唯一索引(WHERE deleted_at IS NULL，避免软删行阻塞重建)。
  // 前置校验：生产库当前无 (dept_id,quarter,year,indicator_name) 重复，可安全建立。
  // ----------------------------------------------------------------
  {
    id: '002_kpis_unique_index',
    description: 'kpis 增加 (dept_id,quarter,year,indicator_name) 唯一部分索引（防重复/竞态）',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'kpis'))) return;
      const dialect = h.getDialect(sequelize);
      const idxName = 'uniq_kpis_dept_quarter_year_indicator';
      if (await h.indexExists(sequelize, idxName)) return;
      if (dialect === 'sqlite') {
        await sequelize.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS ${idxName} ` +
          `ON kpis (dept_id, quarter, year, indicator_name) WHERE deleted_at IS NULL`
        );
      } else {
        await sequelize.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS ${idxName} ` +
          `ON kpis (dept_id, quarter, year, indicator_name) WHERE deleted_at IS NULL`
        );
      }
    },
  },

  // ----------------------------------------------------------------
  // 003_clean_aso_invalid_stat_date
  // 一次性清理 ASO 日指标表里 stat_date='Invalid date' 的脏行（历史上「总计/汇总」行被误导入）。
  // 例外说明：本 runner 原则是「只增不删」，但这些行是 stat_date 非法的损坏数据，
  //   既无法进入任何有效时间序列，又占用唯一索引槽阻塞正常重导；根因已在 asoImportService 拦截。
  //   仅删除 stat_date 明确非法(非 YYYY-MM-DD)的行，幂等（重放时已无匹配行）。
  // ----------------------------------------------------------------
  {
    id: '003_clean_aso_invalid_stat_date',
    description: "清理 aso_daily_keyword_metrics 中 stat_date 非法的脏行（一次性数据修复）",
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'aso_daily_keyword_metrics'))) return;
      const invalid = h.getDialect(sequelize) === 'sqlite'
        ? "stat_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'"
        : "CAST(stat_date AS TEXT) !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'";
      await sequelize.query(
        "DELETE FROM aso_daily_keyword_metrics " +
        `WHERE stat_date IS NULL OR ${invalid}`
      );
    },
  },

  // ----------------------------------------------------------------
  // 004_soft_delete_orphan_children
  // 一次性把「父项目已软删、但自身仍活跃」的月度任务/成果软删，
  // 与新加的 deleteProject 级联软删口径对齐（历史上父删子未删遗留的孤儿）。
  // 只做软删(设 deleted_at)，可逆；幂等（重放时已无匹配行）。
  // ----------------------------------------------------------------
  {
    id: '004_soft_delete_orphan_children',
    description: '软删父项目已删除的孤儿月度任务/成果（对齐级联删除口径）',
    async up(sequelize, h) {
      const now = h.getDialect(sequelize) === 'sqlite' ? "datetime('now')" : 'CURRENT_TIMESTAMP';
      if (await h.tableExists(sequelize, 'monthly_tasks') && await h.tableExists(sequelize, 'projects')) {
        await sequelize.query(
          `UPDATE monthly_tasks SET deleted_at = ${now} ` +
          `WHERE deleted_at IS NULL AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NOT NULL)`
        );
      }
      if (await h.tableExists(sequelize, 'achievements') && await h.tableExists(sequelize, 'projects')) {
        await sequelize.query(
          `UPDATE achievements SET deleted_at = ${now} ` +
          `WHERE deleted_at IS NULL AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NOT NULL)`
        );
      }
    },
  },

  // ----------------------------------------------------------------
  // 005_core_table_indexes
  // 核心业务表(周报/项目/日志)此前零索引，全部按排序/过滤列全表扫。表体量还小时无感，
  // 但均为只增表。补齐高频查询用的非唯一索引。全部 IF NOT EXISTS + indexExists 守卫，幂等、可重放。
  // ----------------------------------------------------------------
  {
    id: '005_core_table_indexes',
    description: '核心表补索引：weekly_reports/projects/project_update_logs/audit_logs/ai_call_logs',
    async up(sequelize, h) {
      // [表, 索引名, 列数组]。表/列均先探测存在再建，兼容最小化的测试库与部分迁移中的库。
      const idx = [
        ['weekly_reports', 'idx_weekly_reports_generated_at', ['generated_at']],
        ['weekly_reports', 'idx_weekly_reports_week', ['week_start', 'week_end']],
        ['projects', 'idx_projects_dept_quarter_year', ['dept_id', 'quarter', 'year']],
        ['projects', 'idx_projects_updated_at', ['updated_at']],
        ['projects', 'idx_projects_status', ['status']],
        ['project_update_logs', 'idx_pul_project_date', ['project_id', 'update_date']],
        ['audit_logs', 'idx_audit_logs_created_at', ['created_at']],
        ['ai_call_logs', 'idx_ai_call_logs_created_at', ['created_at']],
      ];
      for (const [table, name, cols] of idx) {
        if (!(await h.tableExists(sequelize, table))) continue;
        if (await h.indexExists(sequelize, name)) continue;
        // 所有列都存在才建索引，缺任一列则跳过（避免在不完整 schema 上 CREATE INDEX 报错中止迁移）
        let allCols = true;
        for (const c of cols) {
          if (!(await h.columnExists(sequelize, table, c))) { allCols = false; break; }
        }
        if (!allCols) continue;
        await sequelize.query(`CREATE INDEX IF NOT EXISTS ${name} ON ${table} (${cols.join(', ')})`);
      }
    },
  },

  // ----------------------------------------------------------------
  // 006_users_cps_product_scope
  // CPS 数据范围此前只能精确到「渠道」(cps_channel_id)。新增产品白名单列，
  // 用于把某个渠道账号进一步收窄到该渠道下的指定产品(如只看「三合一」系列)。
  // 存 JSON 数组字符串，如 "[20,21,23]"；NULL/空 = 不额外限制(保持既有行为)。
  // 纯新增可空列 → 对现有账号零影响。
  // ----------------------------------------------------------------
  {
    id: '006_users_cps_product_scope',
    description: 'users 新增 cps_product_ids：CPS 渠道账号的产品级白名单',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'users'))) return;
      await h.addColumnIfMissing(sequelize, 'users', 'cps_product_ids', 'TEXT');
    },
  },

  // ----------------------------------------------------------------
  // 007_cps_daily_metrics_flow_columns
  // 连包投流研究需要的四个维度，现有日报里没有：投放消耗、冲量单数、冲量成本、支付通道。
  // 起初把它们放进了新表 cps_flow_daily，但那张表同时把日期/渠道/产品/订单/GMV
  // 又抄了一遍 —— 同一份数据录两遍，既是白工也必然对不上。改为在现有日报表上加列：
  // 全部可空、无默认值，对既有 2000+ 行与所有既有读写路径零影响
  // （SQLite 的 ADD COLUMN 不重写数据；各控制器都显式列 attributes，多几列不受影响）。
  // ----------------------------------------------------------------
  {
    id: '007_cps_daily_metrics_flow_columns',
    description: 'cps_daily_metrics 新增投流维度列：投放消耗 / 冲量单数 / 冲量成本 / 支付通道',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'cps_daily_metrics'))) return;
      await h.addColumnIfMissing(sequelize, 'cps_daily_metrics', 'spend_amount', 'DECIMAL(15,2)');
      await h.addColumnIfMissing(sequelize, 'cps_daily_metrics', 'boost_order_count', 'INTEGER');
      await h.addColumnIfMissing(sequelize, 'cps_daily_metrics', 'boost_cost', 'DECIMAL(15,2)');
      await h.addColumnIfMissing(sequelize, 'cps_daily_metrics', 'pay_channel_id', 'INTEGER');
      await h.addColumnIfMissing(sequelize, 'cps_daily_metrics', 'traffic_source_id', 'INTEGER');
    },
  },

  // ----------------------------------------------------------------
  // 008_weekly_reports_unique_week
  // weekly_reports(week_start, week_end) 只有普通索引，去重全靠应用层「先 findOne 再 create」。
  // 周五 18:00 的 cron 与管理员手动生成撞在一起时，两边都查不到、两边都插，同一周两行报告，
  // 之后谁读到哪一行看排序运气。补唯一索引把它钉死在数据库层。
  //
  // 建索引前必须先去重，否则 CREATE UNIQUE INDEX 直接报错 → 迁移失败 → 中止部署。
  // 生产库实测确有 1 组重复（2026-06-08~2026-06-14 的 id=113/114）。
  // 例外说明：本 runner 原则是「只增不改不删」，这里是建约束的前置去重，同 003/004 的口径。
  //   保留同周 generated_at 最新的一行（并列取 id 最大）——旧行本就被所有读取路径的
  //   order by generated_at DESC 遮住，删掉不改变任何对外结果。幂等：去重后无行再匹配。
  //
  // 删之前必须先把待删行名下的 report_assets 改嫁给存活行：
  //   被删的 113 名下挂着 2 张用户上传图片（cover + project），存活的 114 名下是 0 张。
  //   表结构虽写了 ON DELETE CASCADE，但生产库 PRAGMA foreign_keys=0，级联根本不触发——
  //   直接删父行只会让这两张图变成永远读不到的孤儿行。report_assets 上没有唯一约束
  //   （只有两个普通索引），改嫁不会撞键。
  // ----------------------------------------------------------------
  {
    id: '008_weekly_reports_unique_week',
    description: 'weekly_reports 增加 (week_start,week_end) 唯一索引（先去重，防 cron 与手动生成撞车插重复行）',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'weekly_reports'))) return;
      const idxName = 'uniq_weekly_reports_week';
      if (await h.indexExists(sequelize, idxName)) return;
      // 「存在同周更新的兄弟行」即为被覆盖的旧行。写成相关子查询而非窗口函数，SQLite/Postgres 通吃。
      const staleRowPredicate =
        '  SELECT 1 FROM weekly_reports w2'
        + '  WHERE w2.week_start = wd.week_start'
        + '    AND w2.week_end = wd.week_end'
        + '    AND (w2.generated_at > wd.generated_at'
        + '         OR (w2.generated_at = wd.generated_at AND w2.id > wd.id))';

      // 资产改嫁：把待删行名下的图片挂到同周存活行（generated_at 最新、并列取 id 最大）。
      if (await h.tableExists(sequelize, 'report_assets')) {
        await sequelize.query(
          'UPDATE report_assets SET report_id = ('
          + '  SELECT w2.id FROM weekly_reports w1'
          + '  JOIN weekly_reports w2'
          + '    ON w2.week_start = w1.week_start AND w2.week_end = w1.week_end'
          + '  WHERE w1.id = report_assets.report_id'
          + '  ORDER BY w2.generated_at DESC, w2.id DESC'
          + '  LIMIT 1'
          + ') WHERE report_id IN ('
          + `  SELECT wd.id FROM weekly_reports wd WHERE EXISTS (${staleRowPredicate})`
          + ')'
        );
      }

      await sequelize.query(
        'DELETE FROM weekly_reports WHERE EXISTS (' +
        '  SELECT 1 FROM weekly_reports w2' +
        '  WHERE w2.week_start = weekly_reports.week_start' +
        '    AND w2.week_end = weekly_reports.week_end' +
        '    AND (w2.generated_at > weekly_reports.generated_at' +
        '         OR (w2.generated_at = weekly_reports.generated_at AND w2.id > weekly_reports.id)))'
      );
      await sequelize.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS ${idxName} ON weekly_reports (week_start, week_end)`
      );
    },
  },

  // ----------------------------------------------------------------
  // 009：清洗 audit_logs 里的凭证字段（2026-08-29 审计 S-4）。
  // users 表的增删改此前以整行 toJSON 入审计，password_hash（bcrypt 散列）与
  // token_version 落进 old_values/new_values/changed_fields，并经 /api/audit-logs
  // 回传给持 audit.read 的角色（生产实测 33 行）。写入口已在 auditLogService 剥除，
  // 这里清洗存量。例外说明：runner 原则「只增不改不删」，此处改的是审计行内的
  // 凭证泄露字段而非业务事实，同 008 前置去重的口径。幂等：json_remove 对不存在
  // 的路径是空操作，重复执行结果不变。
  // ----------------------------------------------------------------
  {
    id: '009_audit_logs_strip_credentials',
    description: 'audit_logs 剥除 users 行审计里的 password_hash/token_version 存量',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'audit_logs'))) return;
      for (const col of ['old_values', 'new_values', 'changed_fields']) {
        await sequelize.query(
          `UPDATE audit_logs SET ${col} = json_remove(${col}, '$.password_hash', '$.token_version')`
          + ` WHERE table_name = 'users' AND ${col} IS NOT NULL`
          + ` AND (${col} LIKE '%password_hash%' OR ${col} LIKE '%token_version%')`
        );
      }
    },
  },
  // ----------------------------------------------------------------
  // 010_refresh_tokens_revoked_at（2026-09-02 第七轮审计复审 S-A）
  // v1.90.0 加了 refresh token 重放检测：一枚已撤销但未过期的 token 再次出现即判为
  // 重放，撤销该用户全部令牌。但「怎么区分重放与多标签并发轮转」当时只能靠进程内
  // 的 30 秒记忆 —— 而 pm2 delete+start 每次发版都会把它清零，于是：
  //   客户端 refresh 成功、响应在重启中丢失 → 用同一枚 token 重试 → 内存已空
  //   → 判成重放 → 这个人的 web 与 iOS 会话被一起踢掉。
  // 发版当天必然存在这个窗口，等于把安全加固变成了一次可预期的自伤。
  // 加一列 revoked_at 把「什么时候撤销的」落库，宽限判定改成查库，重启后依然成立。
  // 纯新增可空列；存量行为 NULL，判定时按「无时间戳 → 不是刚轮转 → 保守放行不烧族」处理。
  // ----------------------------------------------------------------
  {
    id: '010_refresh_tokens_revoked_at',
    description: 'refresh_tokens 新增 revoked_at：让重放宽限窗口跨进程重启依然有效',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'refresh_tokens'))) return;
      const dialect = h.getDialect(sequelize);
      await h.addColumnIfMissing(
        sequelize, 'refresh_tokens', 'revoked_at',
        dialect === 'sqlite' ? 'DATETIME' : 'TIMESTAMP',
      );
    },
  },
  // ----------------------------------------------------------------
  // 011_cps_renewal_cohorts_index（2026-09-03 预测升级一期 · CPS 队列模型）
  // cps_renewal_cohorts 这张表 2026-08 就建好了，但一直没有模型、没有路由、没有导入口，
  // 生产 0 行 —— 队列预测因此只能用几何 r^k 近似真实的第 k 期扣费成功率。
  // 这一期把模型 / 研究台 / 导入模板补上；迁移这边只做 sync 不会做的那件事：
  // 加一条**幂等的唯一键**，防止同一个 (签约月, 渠道, 产品, 支付通道, 期数) 被重复录两遍
  // —— 台账重复行会让队列曲线直接翻倍，而且很难被肉眼发现。
  //
  // 为什么用 COALESCE 表达式索引：channel_id / product_id / pay_channel_id 都可空，
  // 而 SQLite 与 Postgres 的唯一索引都**不认为两个 NULL 相等**，直接建普通唯一索引
  // 等于对「维度留空」那类行毫无约束。COALESCE(x,0) 两个方言都支持。
  //
  // 只增不删：表已存在时只加索引；若存量数据里已有重复（本次上线时是 0 行，
  // 别的环境未必），跳过建索引并打日志，绝不删行、也不让整条迁移链失败。
  // ----------------------------------------------------------------
  {
    id: '011_cps_renewal_cohorts_index',
    description: 'cps_renewal_cohorts 补唯一键与期数索引（队列预测的真实曲线来源）',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'cps_renewal_cohorts'))) return false;   // 表还没建：不记 applied，下次再来

      const uniqName = 'cps_renewal_cohorts_uniq_key';
      if (!(await h.indexExists(sequelize, uniqName))) {
        const [dupes] = await sequelize.query(
          'SELECT COUNT(*) AS c FROM ('
          + '  SELECT cohort_month, COALESCE(channel_id, 0) ch, COALESCE(product_id, 0) pr,'
          + '         COALESCE(pay_channel_id, 0) pay, period_no'
          + '  FROM cps_renewal_cohorts'
          + '  GROUP BY 1, 2, 3, 4, 5 HAVING COUNT(*) > 1'
          + ') t'
        );
        const dupCount = Number(dupes?.[0]?.c ?? dupes?.[0]?.count ?? 0);
        if (dupCount > 0) {
          console.warn(`[迁移 011] cps_renewal_cohorts 存在 ${dupCount} 组重复键，跳过建唯一索引（请先人工合并）`);
        } else {
          await sequelize.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS ${uniqName} ON cps_renewal_cohorts `
            + '(cohort_month, COALESCE(channel_id, 0), COALESCE(product_id, 0), '
            + 'COALESCE(pay_channel_id, 0), period_no)'
          );
        }
      }

      // 期数单列索引：队列曲线按 period_no 扫，缺了它台账变大后就是全表扫
      const periodIdx = 'cps_renewal_cohorts_period_no';
      if (!(await h.indexExists(sequelize, periodIdx))) {
        await sequelize.query(
          `CREATE INDEX IF NOT EXISTS ${periodIdx} ON cps_renewal_cohorts (period_no)`
        );
      }
    },
  },
  // ----------------------------------------------------------------
  // 012_forecast_snapshots_revision_guard（2026-09-03 预测二期 S-4）
  // 预测告警的 7 日对比只看 p50/gap 的变化，分不清两件性质完全相反的事：
  //   ① 业务真的走弱 → 该报「全年预测下修 / 缺口扩大」；
  //   ② 有人把历史季度的实际或目标改了 → 输入换了，两次预测本就不可比。
  // 生产实录：8/26 运营组 Q1/Q2 GMV 由 12.19/9.59 改为 125/840（目标同改），
  // 次日全年 P50 8525 → 10378（+21.7%），周报把它印成「较上周 +19.2%」的业务改善；
  // 反向（误录回退）则会同时触发 DROP + WIDEN 两条假告警。
  // 两列纯新增可空：已完结季度实际之和 + 本季目标。存量行为 NULL，
  // 判定时按「缺基线 → 不判修订」处理（保守：宁可漏判一次，不可把修订误报成业务变化）。
  // ----------------------------------------------------------------
  {
    id: '012_forecast_snapshots_revision_guard',
    description: 'forecast_snapshots 新增 actual_completed_sum / current_target：区分数据修订与预测变化',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'forecast_snapshots'))) return;
      await h.addColumnIfMissing(sequelize, 'forecast_snapshots', 'actual_completed_sum', 'DECIMAL(18,2)');
      await h.addColumnIfMissing(sequelize, 'forecast_snapshots', 'current_target', 'DECIMAL(18,2)');
    },
  },

  // ----------------------------------------------------------------
  // 013（2026-09-04 热修）：CPS 产品字典单价回填 + 日报行单价补齐 + 补建产品
  // 根因：导入自动建的产品单价默认写 0，字典里长期没人补；v1.91.0 把渠道导入改为
  // 「一律以字典单价为准」后，9/2 起渠道上报的行 unit_price 全是 0（金额列来自 Excel 原值，未受影响）。
  // 幂等：只动 unit_price=0 且名称末尾带价格的产品；只补 unit_price=0 的行的 unit_price 字段，
  // 金额列一律不动；产品已存在则不建。
  // ----------------------------------------------------------------
  {
    id: '013_cps_product_price_backfill',
    description: 'CPS 产品单价：按名称末尾价格回填 0 价产品，补齐日报行 unit_price，补建「新商号-Echo三合一英语49.8」',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'cps_products'))) return;
      const { priceFromName } = require('../utils/cpsPrice');
      const { safeCode } = require('../utils/cpsCode');

      const [zeroPriced] = await sequelize.query('SELECT id, name FROM cps_products WHERE COALESCE(unit_price, 0) = 0');
      let fixedProducts = 0;
      for (const p of zeroPriced) {
        const price = priceFromName(p.name);
        if (!price) continue;
        await sequelize.query('UPDATE cps_products SET unit_price = :price, updated_at = CURRENT_TIMESTAMP WHERE id = :id', { replacements: { price, id: p.id } });
        fixedProducts++;
        console.log(`[迁移 013] 产品「${p.name}」单价 0 → ${price}`);
      }

      if (await h.tableExists(sequelize, 'cps_daily_metrics')) {
        const where = `COALESCE(m.unit_price, 0) = 0 AND m.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM cps_products p WHERE p.id = m.product_id AND p.unit_price > 0)`;
        const [[before]] = await sequelize.query(`SELECT COUNT(*) AS n FROM cps_daily_metrics m WHERE ${where}`);
        if (Number(before.n) > 0) {
          await sequelize.query(`UPDATE cps_daily_metrics SET unit_price = (SELECT p.unit_price FROM cps_products p WHERE p.id = cps_daily_metrics.product_id)
            WHERE id IN (SELECT m.id FROM cps_daily_metrics m WHERE ${where})`);
        }
        console.log(`[迁移 013] 日报行 unit_price 补齐 ${before.n} 行（金额列未动）`);
      }

      const wanted = '新商号-Echo三合一英语49.8';
      const [exists] = await sequelize.query('SELECT id FROM cps_products WHERE lower(trim(name)) = lower(:n)', { replacements: { n: wanted } });
      if (!exists.length) {
        const base = safeCode(wanted, 'pr');
        let code = base;
        for (let i = 2; i < 100; i++) {
          const [hit] = await sequelize.query('SELECT id FROM cps_products WHERE code = :c', { replacements: { c: code } });
          if (!hit.length) break;
          code = `${base}_${i}`;
        }
        await sequelize.query(
          "INSERT INTO cps_products (code, name, unit_price, status, created_at, updated_at) VALUES (:code, :name, 49.8, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
          { replacements: { code, name: wanted } },
        );
        console.log(`[迁移 013] 补建产品「${wanted}」code=${code} 单价 49.8`);
      }
      console.log(`[迁移 013] 完成：回填产品 ${fixedProducts} 个`);
    },
  },
  {
    id: '014_notification_summary_consent',
    description: '新增本人每日摘要订阅，默认仅站内（不改现有账号和通道设置）',
    async up(sequelize, h) {
      const bool = h.getDialect(sequelize) === 'sqlite' ? 'BOOLEAN NOT NULL DEFAULT 0' : 'BOOLEAN NOT NULL DEFAULT false';
      await h.addColumnIfMissing(sequelize, 'notification_preferences', 'daily_summary_opt_in', bool);
    },
  },
  {
    id: '015_opportunity_context_provenance',
    description: '商机新增内部分析来源项目清单，仅补可空列，不改历史内容',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'project_opportunities'))) return false;
      await h.addColumnIfMissing(sequelize, 'project_opportunities', 'context_project_ids',
        h.getDialect(sequelize) === 'sqlite' ? 'TEXT' : 'JSON');
    },
  },
  // ----------------------------------------------------------------
  // 016_refresh_tokens_revoke_reason（2026-09-23 v1.101.0）
  // 重放判定只该对「因轮转被换掉的票」生效。登出 / 改密 / 禁用会撤销该用户全部令牌，
  // 另一台设备稍后拿自己那枚被连带撤销的票来刷新，是完全正常的滞留请求；旧判据不看原因，
  // 把它判成重放并再撤一遍全部令牌 —— 连刚重新登录的设备一起踢下线。
  // 纯新增可空列；存量行为 NULL，判定时按「原因未知 → 不烧族」保守处理（同 010 的口径）。
  // ----------------------------------------------------------------
  {
    id: '016_refresh_tokens_revoke_reason',
    description: 'refresh_tokens 新增 revoke_reason：只有轮转掉的票再出现才判重放',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'refresh_tokens'))) return;
      await h.addColumnIfMissing(sequelize, 'refresh_tokens', 'revoke_reason', 'VARCHAR(16)');
    },
  },

  // ----------------------------------------------------------------
  // 017_audit_logs_record_index（2026-09-23 v1.101.0）
  // 「这条记录的变更历史」（审计页时间轴、KPI 历史回放）按 table_name + record_id 取、按 created_at 排，
  // 此前只有 created_at 单列索引 → 逐行扫全表再过滤。audit_logs 只增不减，补一条复合索引。
  // 纯新增索引，IF NOT EXISTS + indexExists 双守卫，幂等可重放。
  // ----------------------------------------------------------------
  {
    id: '017_audit_logs_record_index',
    description: 'audit_logs 补 (table_name, record_id, created_at) 复合索引',
    async up(sequelize, h) {
      // 全新库：迁移先于 sync 跑、表还不存在 → 返回 false 不记已执行，下次启动（sync 建完表）再建索引；
      // 否则会被记成已执行，索引永远建不上（模型里没声明这条索引，sync 不会替它建）
      if (!(await h.tableExists(sequelize, 'audit_logs'))) return false;
      if (await h.indexExists(sequelize, 'idx_audit_logs_table_record')) return undefined;
      for (const c of ['table_name', 'record_id', 'created_at']) {
        if (!(await h.columnExists(sequelize, 'audit_logs', c))) return false;
      }
      await sequelize.query('CREATE INDEX IF NOT EXISTS idx_audit_logs_table_record ON audit_logs (table_name, record_id, created_at)');
    },
  },

  // ----------------------------------------------------------------
  // 018_notifications_feedback
  // 通知反馈入口：有用 / 误报 / 稍后提醒。纯新增可空列；静音表 notification_mutes 交给 sync 新建。
  // ----------------------------------------------------------------
  {
    id: '018_notifications_feedback',
    description: 'notifications 新增 feedback / feedback_at（通知反馈入口）',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'notifications'))) return false;
      await h.addColumnIfMissing(sequelize, 'notifications', 'feedback', 'VARCHAR(16)');
      await h.addColumnIfMissing(sequelize, 'notifications', 'feedback_at', h.getDialect(sequelize) === 'sqlite' ? 'DATETIME' : 'TIMESTAMP');
    },
  },

  // ----------------------------------------------------------------
  // 020_proactive_project_update_log_backfill（2026-10 主动能力 P0-3）
  // 项目编辑弹窗（PUT /projects/:id）此前不写 project_update_logs，9/11 之后的进展只在 audit_logs。
  // 从审计前后快照回填「内容字段有变化」的那些更新：只插入缺失行，不改不删；
  // 同项目审计时刻 ±5 秒内已有日志即视为已记（快速更新与审计同一事务），重跑幂等。
  // 全新库（表还没建）返回 false 不记已执行；这种库也没有历史可回填。
  // ----------------------------------------------------------------
  {
    id: '020_proactive_project_update_log_backfill',
    description: 'project_update_logs 从 audit_logs 回填 2026-09-11 以来编辑保存的进展（只插缺失）',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'audit_logs')) || !(await h.tableExists(sequelize, 'project_update_logs'))) return false;
      const { backfillFromAudit } = require('../services/projectUpdateLogService');
      const r = await backfillFromAudit(sequelize, { since: '2026-09-11' });
      console.log(`[迁移 020] 扫描审计 ${r.scanned} 条，回填进展日志 ${r.inserted} 条`);
      return undefined;
    },
  },

  // ----------------------------------------------------------------
  // 020_proactive_digest_index：AI 个人提醒改为「每人每天一行」upsert，按 (user_id, digest_date) 查；
  // 存量有同日多行（旧逻辑每次缓存未命中新增），所以只建普通索引，不建唯一索引。
  // ----------------------------------------------------------------
  {
    id: '020_proactive_digest_index',
    description: 'ai_user_digests 补 (user_id, digest_date) 索引；ai_user_digest_items 补 (digest_id) 索引',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'ai_user_digests')) || !(await h.tableExists(sequelize, 'ai_user_digest_items'))) return false;
      await sequelize.query('CREATE INDEX IF NOT EXISTS idx_ai_user_digests_user_date ON ai_user_digests (user_id, digest_date)');
      await sequelize.query('CREATE INDEX IF NOT EXISTS idx_ai_user_digest_items_digest ON ai_user_digest_items (digest_id)');
      return undefined;
    },
  },

  // ----------------------------------------------------------------
  // 023_owner_dept_manager_project_members（2026-10-12）
  // 部门负责人与角色解耦：运营组负责人刘姿婷是管理员角色，按 role=dept_manager 认不出来，
  // 部门提醒全部上卷给了袁博。departments 新增 manager_user_id 显式配置；
  // projects 新增 member_user_ids（协作人，紧凑 JSON 数组串），提醒发给负责人 + 协作人。
  // 纯新增可空列，幂等。
  // ----------------------------------------------------------------
  {
    id: '023_owner_dept_manager_project_members',
    description: 'departments 新增 manager_user_id；projects 新增 member_user_ids（协作人）',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'departments')) || !(await h.tableExists(sequelize, 'projects'))) return false;
      await h.addColumnIfMissing(sequelize, 'departments', 'manager_user_id', 'INTEGER');
      await h.addColumnIfMissing(sequelize, 'projects', 'member_user_ids', 'TEXT');
      return undefined;
    },
  },

  // ----------------------------------------------------------------
  // 024a_scheduled_runs_observability（2026-10-17 §5.5 调度可观测）
  // scheduled_runs 加 attempts / last_error / started_at / finished_at / duration_ms，
  // 供 safeCron 的 5/10/20 分钟重试、死信与 GET /api/system/scheduled-runs 使用。
  // 纯新增列，先查列是否存在再 ALTER（addColumnIfMissing），幂等。
  // 全新库表还不存在：返回 false 不记账，sync 会按模型直接建出带这些列的表，下次启动再来对账。
  // ----------------------------------------------------------------
  {
    id: '024a_scheduled_runs_observability',
    description: 'scheduled_runs 新增 attempts/last_error/started_at/finished_at/duration_ms',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'scheduled_runs'))) return false;
      const dt = h.getDialect(sequelize) === 'sqlite' ? 'DATETIME' : 'TIMESTAMP WITH TIME ZONE';
      await h.addColumnIfMissing(sequelize, 'scheduled_runs', 'attempts', 'INTEGER NOT NULL DEFAULT 0');
      await h.addColumnIfMissing(sequelize, 'scheduled_runs', 'last_error', 'TEXT');
      await h.addColumnIfMissing(sequelize, 'scheduled_runs', 'started_at', dt);
      await h.addColumnIfMissing(sequelize, 'scheduled_runs', 'finished_at', dt);
      await h.addColumnIfMissing(sequelize, 'scheduled_runs', 'duration_ms', 'INTEGER');
      return undefined;
    },
  },

  // ----------------------------------------------------------------
  // 024b_ops_data_fixes（2026-10-17 R1b 数据小修，一次性、幂等）
  // 例外说明（同 003）：本 runner 原则「只增不删」，这四处是审计（data-audit §1）点名的存量脏数据，
  // 每处先 SELECT 计数、日志打印影响行数；重放时已无匹配行，零副作用。会改数据，单独随 R1b 发布，
  // 发布前 predeploy 快照即恢复点（backend/backups/growth_system_predeploy_*.sqlite）。
  //   1) scheduled_runs：status='running' 且开始超过 6 小时（10/16 宕机被杀的 03:30 清理）→ failed，last_error 写明原因。
  //   2) cps_snapshots：stat_date='Invalid date' 的快照。生产只有 1 行（id=6，5/7 Excel 导入的
  //      cps_daily_metrics id=4 的 v1 快照；源行早已不存在、payload 里日期同样是 'Invalid date'，
  //      真实日期无从恢复），无法安全修正 → 删除。只删日期非 YYYY-MM-DD 的行。
  //   3) kpis：2026Q4 在用且 owner_user_id 为空的行 → 填 username='yuanbo' 的用户（全部 KPI 负责人）；
  //      kpis 只有 owner_user_id 一列负责人字段（无名字列）。查无此用户则跳过。
  //   4) cps_channels.upload_token：代码已不再读写（模型未声明、全仓无引用），凭证残留 → 置 NULL。
  // ----------------------------------------------------------------
  {
    id: '024b_ops_data_fixes',
    description: '数据小修：卡住的 scheduled_runs、Invalid date 快照、2026Q4 无负责人 KPI、渠道 upload_token 残留',
    async up(sequelize, h) {
      const count = async (sql, replacements) => {
        const [rows] = await sequelize.query(sql, { replacements });
        return Number((rows[0] && (rows[0].n ?? rows[0].N)) || 0);
      };
      const log = (msg) => console.log(`[迁移 024b] ${msg}`);
      const sqlite = h.getDialect(sequelize) === 'sqlite';

      if (await h.tableExists(sequelize, 'scheduled_runs')) {
        const hasStarted = await h.columnExists(sequelize, 'scheduled_runs', 'started_at');
        const hasError = await h.columnExists(sequelize, 'scheduled_runs', 'last_error');
        const startedExpr = hasStarted ? 'COALESCE(started_at, updated_at)' : 'updated_at';
        // sqlite 里 Sequelize 存的是 'YYYY-MM-DD HH:MM:SS.sss +00:00'（UTC），取前 19 位与 datetime('now') 同为 UTC 可比
        const stale = sqlite
          ? `status = 'running' AND datetime(substr(${startedExpr}, 1, 19)) < datetime('now', '-6 hours')`
          : `status = 'running' AND ${startedExpr} < NOW() - INTERVAL '6 hours'`;
        const n = await count(`SELECT COUNT(*) AS n FROM scheduled_runs WHERE ${stale}`);
        if (n > 0) {
          const reason = '迁移 024b：running 超过 6 小时未结束（进程中途被杀，如 10/16 宕机），标记为 failed';
          const set = hasError ? "status = 'failed', last_error = :reason" : "status = 'failed'";
          await sequelize.query(`UPDATE scheduled_runs SET ${set} WHERE ${stale}`, { replacements: { reason } });
        }
        log(`scheduled_runs 卡住的 running → failed：${n} 行`);
      }

      if (await h.tableExists(sequelize, 'cps_snapshots')) {
        const invalid = sqlite
          ? "stat_date IS NULL OR stat_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'"
          : "stat_date IS NULL OR CAST(stat_date AS TEXT) !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'";
        const n = await count(`SELECT COUNT(*) AS n FROM cps_snapshots WHERE ${invalid}`);
        if (n > 0) await sequelize.query(`DELETE FROM cps_snapshots WHERE ${invalid}`);
        log(`cps_snapshots 日期非法的快照删除：${n} 行`);
      }

      if (await h.tableExists(sequelize, 'kpis') && await h.tableExists(sequelize, 'users')
        && await h.columnExists(sequelize, 'kpis', 'owner_user_id')) {
        const [users] = await sequelize.query("SELECT id FROM users WHERE username = 'yuanbo' LIMIT 1");
        if (!users.length) {
          log('kpis 2026Q4 负责人补齐：查无 username=yuanbo，跳过');
        } else {
          const where = "year = 2026 AND quarter = 'Q4' AND owner_user_id IS NULL AND deleted_at IS NULL";
          const n = await count(`SELECT COUNT(*) AS n FROM kpis WHERE ${where}`);
          if (n > 0) await sequelize.query(`UPDATE kpis SET owner_user_id = :uid WHERE ${where}`, { replacements: { uid: users[0].id } });
          log(`kpis 2026Q4 无负责人 → yuanbo(id=${users[0].id})：${n} 行`);
        }
      }

      if (await h.columnExists(sequelize, 'cps_channels', 'upload_token')) {
        const n = await count('SELECT COUNT(*) AS n FROM cps_channels WHERE upload_token IS NOT NULL');
        if (n > 0) await sequelize.query('UPDATE cps_channels SET upload_token = NULL WHERE upload_token IS NOT NULL');
        log(`cps_channels.upload_token 残留置空：${n} 行`);
      }
      return undefined;
    },
  },


  // ----------------------------------------------------------------
  // 025_ai_call_logs_structured_trace（2026-10-17 §5.4 AI 结构化输出）
  // ai_call_logs 新增：structured_status（schema_ok / invalid / repaired / fell_back / unchecked）、
  // trace_id（同一次调用的首轮与 schema 修复轮共用）、prompt_version（系统提示词指纹）。
  // 纯新增可空列，幂等；历史行三列为空。全新库（表还没建）返回 false，由 sync 按模型建表。
  // ----------------------------------------------------------------
  {
    id: '025_ai_call_logs_structured_trace',
    description: 'ai_call_logs 新增 structured_status / trace_id / prompt_version',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'ai_call_logs'))) return false;
      await h.addColumnIfMissing(sequelize, 'ai_call_logs', 'structured_status', 'VARCHAR(16)');
      await h.addColumnIfMissing(sequelize, 'ai_call_logs', 'trace_id', 'VARCHAR(40)');
      await h.addColumnIfMissing(sequelize, 'ai_call_logs', 'prompt_version', 'VARCHAR(20)');
      return undefined;
    },
  },
  // ----------------------------------------------------------------
  // 026a_notifications_inbox（2026-10 通知改造 §5.1）
  // notifications 新增：reason（为什么是我）/ critical（不可静音）/ snoozed_until（稍后）/
  // archived_at（归档）/ digest_key + digest_count（窗口内合并摘要）。纯新增列，旧行 reason 为空、
  // critical=0、digest_count=1，行为与改造前一致。索引名与模型定义一致，sync 不会重复建。
  // ----------------------------------------------------------------
  {
    id: '026a_notifications_inbox',
    description: 'notifications 新增 reason / critical / snoozed_until / archived_at / digest_key / digest_count 与索引',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'notifications'))) return false;
      const sqlite = h.getDialect(sequelize) === 'sqlite';
      const ts = sqlite ? 'DATETIME' : 'TIMESTAMP';
      await h.addColumnIfMissing(sequelize, 'notifications', 'reason', 'VARCHAR(20)');
      await h.addColumnIfMissing(sequelize, 'notifications', 'critical', sqlite ? 'TINYINT(1) NOT NULL DEFAULT 0' : 'BOOLEAN NOT NULL DEFAULT false');
      await h.addColumnIfMissing(sequelize, 'notifications', 'snoozed_until', ts);
      await h.addColumnIfMissing(sequelize, 'notifications', 'archived_at', ts);
      await h.addColumnIfMissing(sequelize, 'notifications', 'digest_key', 'VARCHAR(80)');
      await h.addColumnIfMissing(sequelize, 'notifications', 'digest_count', 'INTEGER NOT NULL DEFAULT 1');
      await sequelize.query('CREATE INDEX IF NOT EXISTS notifications_user_digest_key ON notifications (user_id, digest_key)');
      await sequelize.query('CREATE INDEX IF NOT EXISTS notifications_type_created_at ON notifications (type, created_at)');
      return undefined;
    },
  },

  // ----------------------------------------------------------------
  // 026b_notification_deliveries_window（2026-10 通知改造 §5.1）
  // notification_deliveries 新增 digest_key / window_until：
  //  · 节流从进程内 Map 落库（category=throttle:*，window_until=窗口截止），重启不再重复告警；
  //  · 摘要窗口的外发记账（同一收件人 × digest_key 在窗口内只外发一次）。
  // ----------------------------------------------------------------
  {
    id: '026b_notification_deliveries_window',
    description: 'notification_deliveries 新增 digest_key / window_until（节流落库 + 摘要窗口）',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'notification_deliveries'))) return false;
      const ts = h.getDialect(sequelize) === 'sqlite' ? 'DATETIME' : 'TIMESTAMP';
      await h.addColumnIfMissing(sequelize, 'notification_deliveries', 'digest_key', 'VARCHAR(80)');
      await h.addColumnIfMissing(sequelize, 'notification_deliveries', 'window_until', ts);
      return undefined;
    },
  },
  {
    id: '027_continuous_project_cycles',
    description: '持续运营项目增加独立周期目标及进展快照，保留所有历史字段与记录',
    async up(sequelize, h) {
      const sqlite = h.getDialect(sequelize) === 'sqlite';
      const ts = sqlite ? 'DATETIME' : 'TIMESTAMP WITH TIME ZONE';
      await h.addColumnIfMissing(sequelize, 'projects', 'management_mode', "VARCHAR(20) NOT NULL DEFAULT 'continuous'");
      await h.addColumnIfMissing(sequelize, 'project_update_logs', 'management_mode', 'VARCHAR(20)');
      await h.addColumnIfMissing(sequelize, 'project_update_logs', 'cycle_goal_snapshot', 'TEXT');
      if (!(await h.tableExists(sequelize, 'projects'))) return false;
      await sequelize.query(`CREATE TABLE IF NOT EXISTS project_cycle_goals (
        id ${sqlite ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'SERIAL PRIMARY KEY'},
        project_id INTEGER NOT NULL REFERENCES projects(id), year INTEGER NOT NULL, quarter VARCHAR(2) NOT NULL,
        metric_name VARCHAR(200) NOT NULL, target_value DECIMAL(15,2) NOT NULL,
        actual_value DECIMAL(15,2) NOT NULL DEFAULT 0, unit VARCHAR(20) NOT NULL DEFAULT '',
        checkpoint_value DECIMAL(15,2), checkpoint_date DATE,
        created_at ${ts} NOT NULL, updated_at ${ts} NOT NULL
      )`);
      await sequelize.query('CREATE UNIQUE INDEX IF NOT EXISTS project_cycle_goals_project_period ON project_cycle_goals (project_id, year, quarter)');
      return undefined;
    },
  },
  {
    id: '028_cps_import_create_product',
    description: 'users 新增独立的渠道导入自动建产品权限，默认关闭',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'users'))) return false;
      const ddl = h.getDialect(sequelize) === 'sqlite' ? 'TINYINT(1) NOT NULL DEFAULT 0' : 'BOOLEAN NOT NULL DEFAULT false';
      await h.addColumnIfMissing(sequelize, 'users', 'cps_import_create_product', ddl);
      return undefined;
    },
  },
  // ----------------------------------------------------------------
  // 029_cps_living_system（2026-11-06 CPS 活系统一期）
  // 三张新表：cps_insights / cps_daily_briefs / cps_actions。纯新增，不碰任何既有表。
  // 用模型自己的 sync() 建表（CREATE TABLE IF NOT EXISTS + 模型里声明的索引），
  // 保证迁移建出来的表与模型定义逐列一致，不会出现「迁移一份 DDL、模型一份定义」的漂移。
  // 回退：DROP 这三张表即可（见交付报告），既有功能不读它们。
  // ----------------------------------------------------------------
  {
    id: '029_cps_living_system',
    description: 'CPS 活系统一期：新建 cps_insights / cps_daily_briefs / cps_actions',
    async up(sequelize) {
      // 必须在「传进来的实例」上建表：app 启动时它就是模型所在的实例（直接复用已定义的模型）；
      // 迁移测试 / 独立迁移脚本给的是另一个连接，这时按同一份定义临时 define 一次再 sync。
      const { CPS_LIVING_DEFS } = require('../models');
      for (const name of ['CpsInsight', 'CpsDailyBrief', 'CpsAction']) {
        const model = sequelize.isDefined(name) ? sequelize.model(name) : sequelize.define(name, ...CPS_LIVING_DEFS[name]());
        await model.sync();
      }
      return undefined;
    },
  },
  {
    id: '030_ai_conversations',
    description: 'AI 助理多轮会话：新建 ai_conversations / ai_messages（纯新增，仅本人可见）',
    async up(sequelize, h) {
      // 独立迁移器不会加载 src/models；用显式 DDL（幂等），并在 users 尚未建表时跳过等下次启动
      if (!(await h.tableExists(sequelize, 'users'))) return false;
      const sqlite = h.getDialect(sequelize) === 'sqlite';
      const ts = sqlite ? 'DATETIME' : 'TIMESTAMP WITH TIME ZONE';
      const pk = sqlite ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'SERIAL PRIMARY KEY';
      await sequelize.query(`CREATE TABLE IF NOT EXISTS ai_conversations (
        id ${pk},
        user_id INTEGER NOT NULL REFERENCES users(id),
        title VARCHAR(200) NOT NULL DEFAULT '',
        last_message_at ${ts},
        created_at ${ts},
        updated_at ${ts}
      )`);
      await sequelize.query('CREATE INDEX IF NOT EXISTS ai_conversations_user_last ON ai_conversations (user_id, last_message_at)');
      await sequelize.query(`CREATE TABLE IF NOT EXISTS ai_messages (
        id ${pk},
        conversation_id INTEGER NOT NULL REFERENCES ai_conversations(id),
        user_id INTEGER NOT NULL REFERENCES users(id),
        role VARCHAR(16) NOT NULL,
        content TEXT NOT NULL,
        sources_json TEXT,
        follow_ups_json TEXT,
        tool_calls_json TEXT,
        created_at ${ts}
      )`);
      await sequelize.query('CREATE INDEX IF NOT EXISTS ai_messages_conversation_id ON ai_messages (conversation_id, id)');
      return undefined;
    },
  },
  {
    id: '031_ai_conversation_access_fingerprint',
    description: 'AI 会话绑定权限指纹：账号的角色 / 部门 / 渠道 / 产品范围变化后，旧会话不再可读',
    async up(sequelize, h) {
      if (!(await h.tableExists(sequelize, 'ai_conversations'))) return false;
      await h.addColumnIfMissing(sequelize, 'ai_conversations', 'access_fingerprint', 'VARCHAR(255)');
      return undefined;
    },
  },
  {
    id: '032_agent_notification_access',
    description: 'Agent 请求与通知保留生成时的权限范围，历史记录不按当前权限补签',
    async up(sequelize, h) {
      for (const table of ['agent_requests', 'notifications']) {
        if (await h.tableExists(sequelize, table)) {
          await h.addColumnIfMissing(sequelize, table, 'access_fingerprint', 'VARCHAR(80)');
        }
      }
    },
  },
];
