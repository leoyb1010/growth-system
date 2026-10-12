/**
 * 项目协作人（2026-10-12）：projects.member_user_ids 存紧凑 JSON 数组串，如 "[11,12]"。
 * 负责人只有一个（owner_user_id），协作人可多个：提醒发给负责人 + 协作人，
 * 「本人范围」的可见性也把协作人算进来（专员要能看到自己参与的项目）。
 */
const { Op } = require('sequelize');

const MAX_MEMBERS = 10;

function parseMemberIds(v) {
  if (v == null || v === '') return [];
  let arr = v;
  if (typeof v === 'string') {
    try { arr = JSON.parse(v); } catch { return []; }
  }
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
}

/** 存库格式：紧凑 JSON（无空格），空数组存 null —— memberLikeClauses 依赖这个格式 */
function serializeMemberIds(ids) {
  const list = parseMemberIds(ids).slice(0, MAX_MEMBERS);
  return list.length ? JSON.stringify(list) : null;
}

/** 「member_user_ids 里有 userId」的 where 子句（四种位置精确匹配，11 不会误中 1） */
function memberLikeClauses(userId) {
  const id = Number(userId);
  if (!Number.isInteger(id) || id <= 0) return [];
  return [`[${id}]`, `[${id},`, `,${id},`, `,${id}]`].map((p) => ({ member_user_ids: { [Op.like]: `%${p}%` } }));
}

function isMember(project, userId) {
  return parseMemberIds(project && project.member_user_ids).includes(Number(userId));
}

module.exports = { parseMemberIds, serializeMemberIds, memberLikeClauses, isMember, MAX_MEMBERS };
