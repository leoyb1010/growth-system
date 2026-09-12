import { expect, test, vi } from 'vitest';
import { loadAsoKeywordOptions } from './loadAsoKeywordOptions';
const result=(page,rows,total)=>({code:0,data:{page,pageSize:200,total,rows}});
test('deduplicates page overlaps and stops at the actual total',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(result(1,[{id:1},{id:2}],3)).mockResolvedValueOnce(result(2,[{id:2},{id:3}],3));
  expect((await loadAsoKeywordOptions(fetch)).map(row=>row.id)).toEqual([1,2,3]);
  expect(fetch).toHaveBeenCalledTimes(2);
});
test('repeated or empty pages fail finitely instead of looping',async()=>{
  const repeated=vi.fn(({page})=>Promise.resolve(result(page,[{id:1}],4)));
  await expect(loadAsoKeywordOptions(repeated)).rejects.toThrow('发生变化');
  expect(repeated).toHaveBeenCalledTimes(2);
  const empty=vi.fn().mockResolvedValue(result(1,[],4));
  await expect(loadAsoKeywordOptions(empty)).rejects.toThrow('发生变化');
  expect(empty).toHaveBeenCalledTimes(1);
});
test('cancellation during a response prevents subsequent page requests',async()=>{
  let cancelled=false;
  const fetch=vi.fn(async()=>{cancelled=true;return result(1,[{id:1}],201);});
  expect(await loadAsoKeywordOptions(fetch,()=>cancelled)).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(1);
});
test('an ever-growing server total still has a finite page budget',async()=>{
  const fetch=vi.fn(async({page})=>result(page,[{id:page}],10000));
  await expect(loadAsoKeywordOptions(fetch)).rejects.toThrow('未能完整加载');
  expect(fetch).toHaveBeenCalledTimes(100);
});
