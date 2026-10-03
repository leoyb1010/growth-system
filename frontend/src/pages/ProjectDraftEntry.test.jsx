import React, { useEffect, useRef, useState } from 'react';
import { readFileSync } from 'node:fs';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, useLocation, useSearchParams } from 'react-router-dom';
import { afterEach, test, expect, vi } from 'vitest';

const source = readFileSync('src/pages/ProjectPage.js', 'utf8');
const start = source.indexOf('  useEffect(() => {', source.indexOf('const entryHandled'));
const end = source.indexOf('  }, [entryParams, entryLocation.pathname]);', start) + '  }, [entryParams, entryLocation.pathname]);'.length;
const effect = new Function('useEffect', 'entryHandled', 'entryParams', 'entryLocation', 'setEditingRecord', 'setModalVisible', 'form', 'setEntryParams', 'restoreProjectDraft', 'PROJECT_DRAFT_KEY', source.slice(start, end));
function Probe({ restore }) {
  const [entryParams,setEntryParams]=useSearchParams(); const entryLocation=useLocation();
  const entryHandled=useRef(false); const [open,setModalVisible]=useState(false);
  effect(useEffect,entryHandled,entryParams,entryLocation,()=>{},setModalVisible,{resetFields:vi.fn()},setEntryParams,restore,'7:growth_project_draft');
  return open ? <section aria-label="project draft"/> : null;
}
afterEach(cleanup);
test('topbar new-project entry restores the same saved draft as the page create button', async()=>{
  const restore=vi.fn();
  render(<MemoryRouter initialEntries={['/projects?entry=new']}><Probe restore={restore}/></MemoryRouter>);
  await screen.findByRole('region',{name:'project draft'});
  await waitFor(()=>expect(restore).toHaveBeenCalledWith(expect.any(Object),'7:growth_project_draft'));
});
