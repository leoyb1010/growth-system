import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import ReportingPeriodPicker from './ReportingPeriodPicker';
afterEach(cleanup);

test('year typing is a local draft until blur and incomplete input restores the selected year', () => {
  const change=vi.fn();render(<ReportingPeriodPicker year={2026} quarter="Q4" onChange={change}/>);
  const input=screen.getByLabelText('年份');
  fireEvent.change(input,{target:{value:'202'}});expect(change).not.toHaveBeenCalled();
  fireEvent.blur(input);expect(input.value).toBe('2026');expect(change).not.toHaveBeenCalled();
  fireEvent.change(input,{target:{value:'2025'}});expect(change).not.toHaveBeenCalled();
  fireEvent.blur(input);expect(change).toHaveBeenLastCalledWith({year:2025});
});
test('Enter commits a complete year using the actual Ant input, without intermediate queries', () => {
  const change=vi.fn();render(<ReportingPeriodPicker year={2026} quarter="Q4" onChange={change}/>);
  const input=screen.getByLabelText('年份');input.focus();
  fireEvent.change(input,{target:{value:'2025'}});
  fireEvent.keyDown(input,{key:'Enter',code:'Enter',keyCode:13});
  expect(change).toHaveBeenCalledExactlyOnceWith({year:2025});
});
