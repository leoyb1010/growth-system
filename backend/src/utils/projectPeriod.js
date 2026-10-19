const { Op } = require('sequelize');

function periodAt(date = new Date()) {
  return { quarter: `Q${Math.floor(date.getMonth() / 3) + 1}`, year: date.getFullYear() };
}

function projectPeriodWhere(quarter, year = new Date().getFullYear(), now = new Date()) {
  const y = Number(year);
  if (!/^Q[1-4]$/.test(quarter) || !Number.isInteger(y) || y < 2000 || y > 2199) {
    throw Object.assign(new Error('无效的项目年份或季度'), { status: 400 });
  }
  const exact = { quarter, year: y };
  const current = periodAt(now);
  if (y * 4 + Number(quarter[1]) > current.year * 4 + Number(current.quarter[1])) return { [Op.or]: [exact, { [Op.and]: [
    { management_mode: 'continuous', status: { [Op.ne]: '完成' } },
    { [Op.or]: [{ year: { [Op.lt]: y } }, { year: y, quarter: { [Op.lt]: quarter } }] },
  ] }] };
  // A project retains its original identity/period. Open projects continue into
  // later periods; a recorded closure keeps it visible through its closing period.
  // Never guess legacy completion dates from updated_at (which also changes on edits).
  return { [Op.or]: [exact, { [Op.and]: [
    { [Op.or]: [{ year: { [Op.lt]: y } }, { year: y, quarter: { [Op.lt]: quarter } }] },
    { [Op.or]: [{ status: { [Op.ne]: '完成' } }, { closed_at: { [Op.gte]: new Date(y, (Number(quarter[1]) - 1) * 3, 1) } }] },
  ] }] };
}

// Keep all authorization/search/status predicates ANDed with the period union.
function inProjectPeriod(where, quarter, year, now) {
  return { [Op.and]: [where, projectPeriodWhere(quarter, year, now)] };
}

function closureFields(project, update, userId, now = new Date()) {
  if (update.status === undefined || update.status === project.status) return {};
  return update.status === '完成'
    ? { closed_at: now, closed_by: userId || null }
    : { closed_at: null, closed_by: null };
}

module.exports = { periodAt, projectPeriodWhere, inProjectPeriod, closureFields };
