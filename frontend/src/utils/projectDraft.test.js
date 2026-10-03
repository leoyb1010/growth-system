import { afterEach, expect, test, vi } from 'vitest';
import dayjs from 'dayjs';
import { restoreProjectDraft, saveProjectDraft, projectDraftClosePrompt } from './projectDraft';
import { removeStored } from './browserStorage';
afterEach(()=>{localStorage.clear();vi.restoreAllMocks();});
test('restore date fields and preserve meaningful values across repeated entry',()=>{
 const fields={name:'合成草稿',goal:'季度目标',progress_pct:0,due_date:dayjs('2026-10-19')};
 expect(saveProjectDraft('7:draft',fields)).toBe(true);
 for(let i=0;i<3;i++){
  const form={setFieldsValue:vi.fn()};expect(restoreProjectDraft(form,'7:draft')).toBe(true);
  const restored=form.setFieldsValue.mock.calls[0][0];expect(restored.name).toBe(fields.name);expect(restored.progress_pct).toBe(0);expect(restored.due_date.format('YYYY-MM-DD')).toBe('2026-10-19');
 }
});
test.each(['null','[]','"text"','{oops'])('unusable draft %s leaves a blank working editor',value=>{
 localStorage.setItem('draft',value);const form={setFieldsValue:vi.fn()};expect(restoreProjectDraft(form,'draft')).toBe(false);expect(form.setFieldsValue).not.toHaveBeenCalled();
});
test('ordinary storage read/write/removal failure is reported without breaking saved API state',()=>{
 vi.spyOn(Storage.prototype,'getItem').mockImplementation(()=>{throw new Error('Unavailable');});
 vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new Error('Full');});
 vi.spyOn(Storage.prototype,'removeItem').mockImplementation(()=>{throw new Error('Unavailable');});
 expect(restoreProjectDraft({setFieldsValue:vi.fn()},'draft')).toBe(false);
 expect(saveProjectDraft('draft',{name:'keep in editor'})).toBe(false);
 expect(()=>removeStored('draft')).not.toThrow();
});

test('a failed draft save offers explicit discard or continue, never an undismissable retry loop',()=>{
 const failed=projectDraftClosePrompt(false);expect(failed.title).toContain('无法保存');expect(failed.okText).toBe('放弃草稿并关闭');expect(failed.cancelText).toBe('继续填写');expect(failed.okButtonProps.danger).toBe(true);
 const saved=projectDraftClosePrompt(true);expect(saved.content).toContain('已保存');expect(saved.okText).toBe('关闭');
});
