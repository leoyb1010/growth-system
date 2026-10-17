#!/usr/bin/env node
/**
 * 支付通道档案初始化（幂等，可重复执行）
 * ------------------------------------------------------------------
 * 只建骨架：名称 / 类型 / 触线处置说明。
 * 客诉红线、通道费率、结算周期、留成比例一律留空 —— 那些是业务事实，
 * 猜一个数会让触线倒计时给出错误预警，比没有预警更糟，由业务方在界面上补。
 *
 * 安全防护（2026-08-20 加：此前用「临时脚本 + sed 改 dotenv 路径」的做法，
 * 正则没匹配上导致本该跑在隔离库的验证直接写进了生产）：
 *   · 默认跑隔离验收库；要写生产必须显式加 --production
 *   · 写生产前强制要求先有当日备份，没有就直接拒绝
 * 用法：
 *   node scripts/oneoff/seed-pay-channels.js                 # 隔离库（默认，安全）
 *   node scripts/oneoff/seed-pay-channels.js --production    # 生产（会先校验备份）
 */
const path = require('path');
const fs = require('fs');

const IS_PROD = process.argv.includes('--production');
const VERIFY_ENV = '/private/tmp/growth-verify/verify.env';

if (IS_PROD) {
  require('dotenv').config({ path: path.resolve(__dirname, '../../.env'), override: true });
} else {
  if (!fs.existsSync(VERIFY_ENV)) {
    console.error(`未找到隔离环境配置 ${VERIFY_ENV}。若确实要写生产，请显式加 --production。`);
    process.exit(1);
  }
  process.env.DOTENV_PATH = VERIFY_ENV;
  require('dotenv').config({ path: VERIFY_ENV, override: true });
}

const CHANNELS = [
  { code: 'alipay', name: '支付宝', channel_type: '代扣' },
  { code: 'wechat', name: '微信', channel_type: '代扣' },
  { code: 'unionpay', name: '银联', channel_type: '代扣' },
  { code: 'kuaiqian', name: '快钱', channel_type: '代扣' },
  { code: 'baofu', name: '包服', channel_type: '代扣' },
  { code: 'nucc', name: '网联', channel_type: '代扣' },
  { code: 'jd', name: '京东', channel_type: '代扣' },
];

/** 写生产前必须有当天的备份，否则拒绝执行 */
function assertTodayBackup() {
  const dir = path.resolve(__dirname, '../../backups');
  if (!fs.existsSync(dir)) throw new Error('找不到备份目录，拒绝写生产');
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const hit = fs.readdirSync(dir).some((f) => f.includes(today) && f.endsWith('.sqlite'));
  if (!hit) throw new Error(`今天(${today})还没有备份。先跑 bash backup.sh manual 再来。`);
}

(async () => {
  if (IS_PROD) assertTodayBackup();
  const { CpsPayChannel, sequelize } = require('../../src/models');
  const target = process.env.DB_STORAGE || '(默认生产库)';
  console.log(`目标库：${target}${IS_PROD ? '  ⚠️ 生产' : '  隔离验收'}`);

  let created = 0, skipped = 0;
  for (const c of CHANNELS) {
    if (await CpsPayChannel.findOne({ where: { code: c.code } })) { skipped++; continue; }
    await CpsPayChannel.create({
      ...c,
      status: 'active',
      complaint_redline_bp: null,
      fee_rate: null,
      settle_cycle: null,
      our_share_rate: null,          // 留空 = 取全局默认留成 30%
      redline_action: '触线即买入无客诉订单冲抵分子分母，当前无罚金机制',
      remark: '骨架档案，红线 / 费率 / 结算周期待业务方补',
    });
    created++;
  }

  const all = await CpsPayChannel.findAll({ order: [['id', 'ASC']], raw: true });
  console.log(`新建 ${created} 条，已存在跳过 ${skipped} 条。当前档案：`);
  for (const r of all) {
    console.log(`  ${String(r.id).padStart(2)} ${r.name.padEnd(5)} ${r.channel_type || '—'}  `
      + `红线=${r.complaint_redline_bp ?? '待补'}  费率=${r.fee_rate ?? '待补'}  `
      + `结算=${r.settle_cycle ?? '待补'}  留成=${r.our_share_rate ?? '默认30%'}`);
  }
  const pending = all.filter((r) => r.complaint_redline_bp == null).length;
  if (pending) console.log(`\n提醒：${pending} 条通道尚未填客诉红线 → 红线距离与触线倒计时对这些通道无法计算。`);

  await sequelize.close();
  process.exit(0);
})().catch((e) => { console.error('执行失败:', e.message); process.exit(1); });
