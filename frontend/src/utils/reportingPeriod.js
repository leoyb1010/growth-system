export function readReportingPeriod(params, now = new Date()) {
  const yearValue = Number(params.get('year'));
  const year = Number.isInteger(yearValue) && yearValue >= 2000 && yearValue <= 2199 ? yearValue : now.getFullYear();
  const quarter = /^Q[1-4]$/.test(params.get('quarter') || '') ? params.get('quarter') : `Q${Math.floor(now.getMonth() / 3) + 1}`;
  return { year, quarter, mode: params.get('mode') === 'year' ? 'year' : 'quarter' };
}
export const reportingPeriodKey = ({ mode, year, quarter }) => `${mode}:${year}:${quarter}`;
export const reportingPeriodLabel = ({ mode, year, quarter }) => `${year}年 ${mode === 'year' ? '全年累计' : `${quarter} 季度`}`;
