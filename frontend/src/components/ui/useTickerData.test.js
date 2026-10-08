import { expect, test } from 'vitest';
import { buildTickerItems } from './useTickerData';
test('empty metric periods do not become zero-valued headlines, but current project counts remain', () => {
  const items=buildTickerItems({has_period_data:false,time_progress:10,kpi_cards:{total_gmv_actual:0,total_gmv_rate:0},project_status_distribution:[{status:'进行中',count:12}]});
  expect(items.map(x=>x.label)).toEqual(['进行中项目']);
  expect(items[0].value).toBe(12);
});
test('an explicitly recorded zero is still displayed', () => {
  const items=buildTickerItems({has_period_data:true,time_progress:10,kpi_cards:{total_gmv_actual:0,total_gmv_rate:0}});
  expect(items.find(x=>x.label==='部门 GMV').value).toBe('0');
});
