import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import ProjectList from './ProjectList';
afterEach(cleanup);
const project={id:1,name:'合成键盘项目',status:'进行中',progress_pct:30,owner_name:'合成负责人',days_until_due:7};
test('carried projects show the origin without creating a second row',()=>{
  render(<ProjectList items={[{...project,carried_over:true,year:2026,quarter:'Q3'}]}/>);
  expect(screen.getByText('承接自 2026 Q3')).toBeTruthy();
  expect(screen.getAllByRole('button',{name:/合成键盘项目/})).toHaveLength(1);
});
test('project rows activate with Enter and Space without scrolling',()=>{
  const select=vi.fn();render(<ProjectList items={[project]} onSelect={select}/>);
  const row=screen.getByRole('button',{name:/合成键盘项目/});
  fireEvent.keyDown(row,{key:'Enter'});
  fireEvent.keyDown(row,{key:' '});
  expect(select).toHaveBeenCalledTimes(2);
  expect(select).toHaveBeenLastCalledWith(project);
});
test('nested daily-update key events do not also open project detail',()=>{
  const select=vi.fn(),today=vi.fn();render(<ProjectList items={[project]} onSelect={select} onToday={today}/>);
  const button=screen.getByRole('button',{name:'今日更新'});
  fireEvent.keyDown(button,{key:'Enter'});fireEvent.click(button);
  expect(select).not.toHaveBeenCalled();
  expect(today).toHaveBeenCalledExactlyOnceWith(project);
});
