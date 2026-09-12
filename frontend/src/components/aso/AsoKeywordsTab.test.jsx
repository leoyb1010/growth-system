import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { test, expect, vi, beforeEach, afterEach } from 'vitest';
const state = vi.hoisted(() => ({ values:{}, update:vi.fn(), create:vi.fn(), keywords:vi.fn(), notify:vi.fn() }));
vi.mock('../../hooks/useAuth',()=>({useAuth:()=>({user:{role:'admin'}})}));
vi.mock('../../permissions/ability',()=>({canUser:()=>true}));
vi.mock('../../utils/constants',()=>({notifyFetchError:(...args)=>state.notify(...args)}));
vi.mock('../ui/LedgerIcon',()=>({default:()=>null}));
vi.mock('../ui/SurfaceModal',()=>({default:({open,onOk,children})=>open ? <section aria-label="edit-dialog">{children}<button onClick={onOk}>commit</button></section> : null}));
vi.mock('../../services/asoService',()=>({
  asoBus:{on:()=>()=>{}},
  asoApi:{
    getProducts:async()=>({code:0,data:[{id:1,name:'A'}]}),
    getKeywords:(...args)=>state.keywords(...args),
    getDailyMetrics:async()=>({code:0,data:{rows:[{id:3,product_id:1,keyword_id:2,keyword:{id:2,keyword:'associated keyword label'},stat_date:'2026-09-01',version:7,today_volume:200}],total:1}}),
    updateDailyMetric:(...args)=>state.update(...args),
    upsertDailyMetric:(...args)=>state.create(...args),
  }
}));
vi.mock('antd',()=>{
  const Container=({children})=><div>{children}</div>;
  const form={setFieldsValue:values=>{state.values={...state.values,...values};},resetFields:()=>{state.values={};},setFieldValue:(key,value)=>{state.values[key]=value;},validateFields:async()=>state.values};
  const Form=Object.assign(Container,{Item:Container,useForm:()=>[form],useWatch:key=>state.values[key]});
  const Select=Object.assign(({options=[]})=><div>{options.map(option=><span key={option.value}>{option.label}</span>)}</div>,{Option:()=>null});
  const DatePicker=Object.assign(()=>null,{RangePicker:()=>null});
  return {Form,Select,DatePicker,Table:({columns,dataSource})=><div>{dataSource.map(row=><div key={row.id}>{columns.at(-1).render(null,row)}</div>)}</div>,Button:({children,onClick,...props})=><button onClick={onClick} aria-label={props['aria-label']}>{children}</button>,Space:Container,Tag:Container,Modal:Container,Input:()=>null,InputNumber:()=>null,Popconfirm:Container,Row:Container,Col:Container,Empty:()=>null,message:{success:vi.fn(),error:vi.fn()}};
});
import AsoKeywordsTab from './AsoKeywordsTab';
beforeEach(()=>{state.values={};state.update.mockReset();state.create.mockReset();state.notify.mockReset();state.keywords.mockReset();state.keywords.mockResolvedValue({code:0,data:{rows:[{id:2,product_id:1,keyword:'keyword'}],total:1,page:1,pageSize:200}});});
afterEach(cleanup);
test('editing submits the version from the opened record',async()=>{
  state.update.mockResolvedValue({code:0});
  render(<AsoKeywordsTab/>);
  fireEvent.click(await screen.findByLabelText('编辑关键词日报'));
  fireEvent.click(screen.getByText('commit'));
  await waitFor(()=>expect(state.update).toHaveBeenCalledWith(3,expect.objectContaining({version:7,product_id:1,keyword_id:2,stat_date:'2026-09-01'})));
  await waitFor(()=>expect(screen.queryByLabelText('edit-dialog')).toBeNull());
});
test('version conflict leaves editor and user input open for reconciliation',async()=>{
  const conflict={code:409,message:'记录已变化'};
  state.update.mockRejectedValue(conflict);
  render(<AsoKeywordsTab/>);
  fireEvent.click(await screen.findByLabelText('编辑关键词日报'));
  state.values.today_volume=321;
  fireEvent.click(screen.getByText('commit'));
  await waitFor(()=>expect(state.notify).toHaveBeenCalledWith(conflict,'保存失败'));
  expect(screen.getByLabelText('edit-dialog')).toBeTruthy();
  expect(state.values.today_volume).toBe(321);
});
test('new form explicitly creates only, and duplicate conflict retains user input',async()=>{
  const conflict={code:409,message:'已有日报，请编辑原记录'};
  state.create.mockRejectedValue(conflict);
  render(<AsoKeywordsTab/>);
  await screen.findByLabelText('编辑关键词日报');
  fireEvent.click(screen.getByText('新增'));
  state.values.product_id=1; state.values.keyword_id=2; state.values.today_volume=321;
  fireEvent.click(screen.getByText('commit'));
  await waitFor(()=>expect(state.create).toHaveBeenCalledWith(expect.objectContaining({create_only:true,product_id:1,keyword_id:2})));
  expect(state.update).not.toHaveBeenCalled();
  expect(state.notify).toHaveBeenCalledWith(conflict,'保存失败');
  expect(screen.getByLabelText('edit-dialog')).toBeTruthy();
  expect(state.values.today_volume).toBe(321);
});
test('keyword options load beyond the server 200-row cap',async()=>{
  state.keywords.mockImplementation(async({page=1})=>({code:0,data:{page,pageSize:200,total:201,rows:page===1?Array.from({length:200},(_,i)=>({id:1000+i,product_id:1,keyword:`new keyword ${i}`})):[{id:30,product_id:1,keyword:'old keyword outside first page'}]}}));
  render(<AsoKeywordsTab/>);
  fireEvent.click(await screen.findByLabelText('编辑关键词日报'));
  expect(await screen.findByText('old keyword outside first page')).toBeTruthy();
  expect(state.keywords.mock.calls.map(([args])=>args)).toEqual([{page:1,pageSize:200},{page:2,pageSize:200}]);
});
test('editing retains associated label before keyword pages arrive',async()=>{
  state.keywords.mockImplementation(()=>new Promise(()=>{}));
  render(<AsoKeywordsTab/>);
  fireEvent.click(await screen.findByLabelText('编辑关键词日报'));
  expect(screen.getByText('associated keyword label')).toBeTruthy();
});
