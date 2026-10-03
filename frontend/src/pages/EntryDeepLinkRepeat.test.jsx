import React, { useEffect, useRef, useState } from 'react';
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';

// Exercise each production page's entry effect in a real React/router harness.
// Full page rendering is covered separately by the isolated browser journey.
const pages = [
  ['KpiPage.js', '/kpis'], ['ProjectPage.js', '/projects'],
  ['MonthlyTaskPage.js', '/monthly-tasks'], ['AchievementPage.js', '/achievements'],
];
const effectFor = (filename) => {
  const source = readFileSync(new URL(filename, import.meta.url), 'utf8');
  const start = source.indexOf('  useEffect(() => {', source.indexOf('const entryHandled'));
  const end = source.indexOf('  }, [entryParams, entryLocation.pathname]);', start)
    + '  }, [entryParams, entryLocation.pathname]);'.length;
  return new Function('useEffect', 'entryHandled', 'entryParams', 'entryLocation',
    'setEditingRecord', 'setModalVisible', 'form', 'setEntryParams', 'restoreProjectDraft', 'PROJECT_DRAFT_KEY', source.slice(start, end));
};
function Probe({ filename, route, resetFields }) {
  const [entryParams, setEntryParams] = useSearchParams();
  const entryLocation = useLocation();
  const navigate = useNavigate();
  const entryHandled = useRef(false);
  const [open, setModalVisible] = useState(false);
  effectFor(filename)(useEffect, entryHandled, entryParams, entryLocation,
    () => {}, setModalVisible, { resetFields }, setEntryParams, () => false, 'test-project-draft');
  return <>
    <output data-testid="location">{entryLocation.pathname}{entryLocation.search}</output>
    <button onClick={() => navigate(`${route}?view=kanban&entry=new`)}>entry</button>
    <button onClick={() => navigate('/different?entry=new')}>other page</button>
    <button onClick={() => navigate(-1)}>back</button>
    {open && <section aria-label="create"><button onClick={() => setModalVisible(false)}>cancel</button></section>}
  </>;
}
afterEach(cleanup);
for (const [filename, route] of pages) {
  test(`${filename}: cancel then same-page entry opens again, preserves filters, consumes once`, async () => {
    const resetFields = vi.fn();
    render(<MemoryRouter initialEntries={[`${route}?view=kanban`]}><Probe {...{filename, route, resetFields}} /></MemoryRouter>);
    for (let i = 0; i < 3; i++) {
      fireEvent.click(screen.getByText('entry'));
      await screen.findByRole('region', { name: 'create' });
      await waitFor(() => expect(screen.getByTestId('location').textContent).toBe(`${route}?view=kanban`));
      await waitFor(() => expect(resetFields).toHaveBeenCalledTimes(i + 1));
      fireEvent.click(screen.getByText('cancel'));
      expect(screen.queryByRole('region', { name: 'create' })).toBeNull();
    }
  });
  test(`${filename}: mounted old page does not consume another page's entry`, async () => {
    const resetFields = vi.fn();
    render(<MemoryRouter initialEntries={[route]}><Probe {...{filename, route, resetFields}} /></MemoryRouter>);
    fireEvent.click(screen.getByText('other page'));
    expect(screen.getByTestId('location').textContent).toBe('/different?entry=new');
    expect(screen.queryByRole('region', { name: 'create' })).toBeNull();
    expect(resetFields).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('back'));
    expect(screen.getByTestId('location').textContent).toBe(route);
    expect(screen.queryByRole('region', { name: 'create' })).toBeNull();
  });
}
