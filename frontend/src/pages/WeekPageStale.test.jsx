import React from 'react';
import {render,screen,cleanup,waitFor} from '@testing-library/react';
import {test,expect,vi,afterEach,beforeEach} from 'vitest';
import dayjs from 'dayjs';
import isoWeek from 'dayjs/plugin/isoWeek';
import isSameOrAfter from 'dayjs/plugin/isSameOrAfter';
dayjs.extend(isoWeek);dayjs.extend(isSameOrAfter);
const api=vi.hoisted(()=>({get:vi.fn()}));
vi.mock('../hooks/useAuth',()=>({api,useAuth:()=>({user:{role:'admin'}})}));
vi.mock('react-router-dom',()=>({useNavigate:()=>vi.fn()}));
vi.mock('../permissions/ability',()=>({canUser:()=>true}));
vi.mock('../utils/constants',()=>({notifyFetchError:e=>e.message}));
vi.mock('antd',()=>({Button:({children,onClick})=><button onClick={onClick}>{children}</button>,Collapse:()=>null,Empty:()=>null}));
vi.mock('../components/ui/PageHeader',()=>({default:()=>null}));
vi.mock('../components/ui/DecisionCard',()=>({default:({item,peers})=><div data-testid="decision">{[item,...(peers||[])].filter(Boolean).map(p=><span key={p.id}>{p.name}</span>)}</div>}));
vi.mock('../components/ui/ChangeTimeline',()=>({default:()=>null}));
vi.mock('../components/ui/WeekRhythm',()=>({default:()=>null}));
vi.mock('../components/ui/ProjectList',()=>({default:()=>null}));
vi.mock('../components/ui/TodayUpdateDrawer',()=>({default:()=>null}));
vi.mock('../components/ui/PageSkeleton',()=>({default:()=> <div>loading</div>}));
vi.mock('../components/ui/CountUp',()=>({default:({value,className})=><span className={className}>{value}</span>}));
vi.mock('../components/ui/LedgerIcon',()=>({default:()=>null}));
import WeekPage from './WeekPage';
const rows=(n,risk=true)=>Array.from({length:n},(_,i)=>({id:i+1,name:`合成项目${i+1}`,is_risk:risk,status:'进行中',type:'重点',updated_at:'2026-09-01',days_since_update:8}));
const setup=(projects,stale)=>api.get.mockImplementation(async url=>({code:0,data:url==='/projects'?projects:url==='/projects/stale'?stale:url==='/dashboard/week-summary'?{daily_updates:[]}:[]}));
beforeEach(()=>{api.get.mockReset();vi.stubGlobal('fetch',()=>{throw Error('Network forbidden');});});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
async function meter(){const label=await screen.findByText('超 3 天未更新');return label.closest('.stat-cell').querySelector('.stat-n').textContent;}
// 2026-09-23：右栏两份清单都空时不再独占一栏，改在决策区下写一行 —— 断言按语义匹配，约束不变：
// 去重后的总数不减、说清「已列入本周必须解决」、有待更新时绝不宣称「所有项目近期都有更新」。
test('raw4/action4 keeps stale total4 and explains deduplicated empty list',async()=>{
 const data=rows(4);setup(data,data);render(<WeekPage/>);
 expect(await meter()).toBe('4');expect(screen.queryByText(/所有项目近期都有更新/)).toBeNull();
 expect(screen.getByText(/4 项已列入「本周必须解决」/)).toBeTruthy();
});
test('rawzero alone may claim every project recently updated',async()=>{
 setup([],[]);render(<WeekPage/>);expect(await meter()).toBe('0');expect(screen.getByText(/所有项目近期都有更新/)).toBeTruthy();
});
test('cross-period stale items remain in API scope instead of comparing against current project count',async()=>{
 const data=rows(4);setup(data.slice(0,2),data.map((p,i)=>({...p,year:i<2?2026:2025,quarter:'Q3'})));render(<WeekPage/>);
 expect(await meter()).toBe('4');expect(screen.getByText('其中 2 项已列入「本周必须解决」')).toBeTruthy();
 expect(screen.getByText('合成项目3')).toBeTruthy();expect(screen.getByText('合成项目4')).toBeTruthy();
 await waitFor(()=>expect(api.get).toHaveBeenCalledWith('/projects/stale',{params:{days:3}}));
});
