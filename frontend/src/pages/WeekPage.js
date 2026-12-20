import { isContinuous, operatingStatusOf } from '../utils/projectManagement';
import React, { useEffect, useRef, useState } from 'react';
import { Button, Collapse } from 'antd';
import EmptyState from '../components/EmptyState';
import { api, useAuth } from '../hooks/useAuth';
import dayjs from 'dayjs';
import PageHeader from '../components/ui/PageHeader';
import { notifyFetchError } from '../utils/constants';
import { useNavigate } from 'react-router-dom';
import DecisionCard from '../components/ui/DecisionCard';
import ChangeTimeline from '../components/ui/ChangeTimeline';
import WeekRhythm from '../components/ui/WeekRhythm';
import ProjectList from '../components/ui/ProjectList';
import TodayUpdateDrawer from '../components/ui/TodayUpdateDrawer';
import PageSkeleton from '../components/ui/PageSkeleton';
import CountUp from '../components/ui/CountUp';
import LedgerIcon from '../components/ui/LedgerIcon';
import { canUser } from '../permissions/ability';

/**
 * 本周管理（2026-09-04 去堆叠改版）
 * ------------------------------------------------------------------
 * 改版前这页是「小标题 + 盒子」×5 往下叠：主决策卡（右栏窄列撑高、主角下半空白）、
 * 今日变更（多数日子是一个 70px 的空盒）、未来 7 天（7 格里 6 格是「—」）、
 * 右栏本周计量（四个数各占一行）、未闭环。用户 9/3：「还是有些堆叠的意思」。
 *
 * 现在：
 *   · 空区块不画盒子，压成一行说清（sec-inline）；
 *   · 四个计量并成一条 L1 横带，与今日更新页同一语法；
 *   · 主决策卡主角在上、同级队列在下，点行直接进更新弹层；
 *   · 右栏只留两份真正的清单：未闭环、未来 7 天到期（竖排，只列有事的日子）；
 *   · 下周重点 / 其他进行中 走统一列表 .dl，不再是三列卡片墙；
 *   · 更新弹层与重点工作页同一个（五步 + 保存并下一条）。
 */
const WD = ['日', '一', '二', '三', '四', '五', '六'];

function WeekPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  // 「每日更新」= /projects/:id/quick-update，门槛就是 project.quick_update（r7 M-23）。
  const canQuickUpdate = canUser(user, 'project.quick_update');
  const [loading, setLoading] = useState(true);
  // 首屏之后的刷新静默进行（2026-09-23 v1.101.0 P0）：旧实现保存一次就整页退回骨架，
  // 更新弹层被卸载再重挂，「保存并下一条」每一步都闪一次。
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [weekSummary, setWeekSummary] = useState(null);
  const [todayChanges, setTodayChanges] = useState([]);
  const [changesError, setChangesError] = useState(null);
  const [changeDate, setChangeDate] = useState(null);   // null = 今天；周节奏条点选后为 YYYY-MM-DD
  const [changesTick, setChangesTick] = useState(0);    // 保存进展 / 点刷新后让变更时间轴跟着重拉
  const [changesExpanded, setChangesExpanded] = useState(false);   // 变更时间轴默认只列最近 5 条
  useEffect(() => {
    let alive = true;
    api.get('/dashboard/today-changes', { params: changeDate ? { date: changeDate } : {} })
      .then((res) => { if (alive && res.code === 0) { setTodayChanges(res.data || []); setChangesError(null); } })
      .catch((err) => {
        if (!alive) return;
        // 切日期失败时旧那天的留痕不能原样留在屏幕上贴着新日期的标签：清空 + 明说取数失败
        setTodayChanges([]);
        setChangesError(err?.message || '加载当天变更失败');
      });
    return () => { alive = false; };
  }, [changeDate, changesTick]);
  const [loadError, setLoadError] = useState(null);
  const [projects, setProjects] = useState([]);
  const [staleProjects, setStaleProjects] = useState([]);
  // 更新弹层：item + 它所在的队列（点哪份清单，队列就是哪份清单）
  const [editItem, setEditItem] = useState(null);
  const [editQueue, setEditQueue] = useState(null);

  const getWeekRange = () => {
    const today = dayjs();
    const monday = today.clone().subtract(today.isoWeekday() - 1, 'days').startOf('day');
    const sunday = monday.clone().add(6, 'days');
    return { start: monday, end: sunday, label: `${monday.format('M/D')} ~ ${sunday.format('M/D')}` };
  };
  const weekRange = getWeekRange();

  const getCurrentQuarter = () => {
    const m = new Date().getMonth();
    return m < 3 ? 'Q1' : m < 6 ? 'Q2' : m < 9 ? 'Q3' : 'Q4';
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在挂载时拉一次；刷新按钮自己调 fetchAllData
  useEffect(() => { fetchAllData(); }, []);

  const fetchAllData = async ({ silent = false } = {}) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setChangesTick((t) => t + 1);
    try {
      const [summaryRes, projectsRes, staleRes] = await Promise.all([
        api.get('/dashboard/week-summary'),
        api.get('/projects', { params: { quarter: getCurrentQuarter() } }),
        api.get('/projects/stale', { params: { days: 3 } }),
      ]);
      if (summaryRes.code === 0) setWeekSummary(summaryRes.data);
      // today-changes 由 changeDate 驱动的 effect 取，避免两处写同一 state
      if (projectsRes.code === 0) setProjects(projectsRes.data);
      if (staleRes.code === 0) setStaleProjects(staleRes.data);
      setLoadError(null);
    } catch (err) {
      // 故障必须留在页面上：空数组会被渲染成「无风险 / 都已更新」这类肯定断言
      setLoadError(notifyFetchError(err, '加载本周数据失败'));
    } finally {
      setLoading(false);
      setRefreshing(false);
      setLoaded(true);
    }
  };
  const refresh = () => fetchAllData({ silent: true });
  // 保存回执：数据回来后给刚保存的那一行一层由浅到深再退去的达成红
  const [settledId, setSettledId] = useState(null);
  const settleTimerRef = useRef(null);
  useEffect(() => () => clearTimeout(settleTimerRef.current), []);
  const handleQuickSaved = async (item, patch) => {
    if (item && patch) setProjects((prev) => prev.map((p) => (p.id === item.id ? { ...p, ...patch } : p)));
    await refresh();
    if (!item) return;
    setSettledId(item.id);
    clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(() => setSettledId(null), 900);
  };

  const openEdit = (item, queue) => { setEditItem(item); setEditQueue(queue || null); };
  const closeEdit = () => { setEditItem(null); setEditQueue(null); };

  // ===== 分桶（MECE：每个项目只进一个最高优先级的桶，杜绝重复）=====
  const staleIds = new Set(staleProjects.map(s => s.id));

  // 计算"需立即处理"的原因标签
  const actionReasons = (p) => {
    const r = [];
    if (isContinuous(p) ? ['需关注', '阻塞中'].includes(operatingStatusOf(p)) : p.is_risk || p.status === '风险') r.push({ text: '风险', color: 'var(--down)' });
    const d = p.days_until_due;
    if (d !== undefined && d !== null && p.status !== '完成') {
      if (d < 0) r.push({ text: `逾期 ${Math.abs(d)} 天`, color: 'var(--down)' });
      else if (d === 0) r.push({ text: '今天到期', color: 'var(--downSoftText)' });
      else if (d <= 7) r.push({ text: `剩 ${d} 天`, color: 'var(--downSoftText)' });
    }
    if (!isContinuous(p) && p.progress_status === 'behind' && p.status !== '完成') r.push({ text: '落后进度', color: 'var(--downSoftText)' });
    return r;
  };

  const weekProjects = projects.filter(p => p.type !== '下周重点');
  const nextWeekProjects = projects.filter(p => p.type === '下周重点');

  const needAction = [];
  const notUpdated = [];
  const updatedThisWeek = [];
  const steady = [];
  weekProjects.forEach(p => {
    const reasons = actionReasons(p);
    if (reasons.length) { needAction.push({ ...p, _reasons: reasons }); return; }
    if (staleIds.has(p.id) && p.status !== '完成') { notUpdated.push(p); return; }
    if (p.updated_at && dayjs(p.updated_at).isSameOrAfter(weekRange.start)) { updatedThisWeek.push(p); return; }
    steady.push(p);
  });
  // 严重度排序
  const sev = (p) => {
    if (p._reasons.some(r => r.text === '风险')) return 0;
    if (p._reasons.some(r => r.text.startsWith('逾期'))) return 1;
    if (p._reasons.some(r => r.text === '今天到期')) return 2;
    if (p._reasons.some(r => r.text.startsWith('剩'))) return 3;
    return 4;
  };
  needAction.sort((a, b) => sev(a) - sev(b));
  // 未更新的也可能不在本季 projects 列表里（stale 接口独立），补齐展示用 stale 自身数据
  const notUpdatedShow = staleProjects
    .filter(s => !needAction.some(p => p.id === s.id))
    .sort((a, b) => (b.days_since_update || 0) - (a.days_since_update || 0));
  const staleInActionCount = staleProjects.length - notUpdatedShow.length;

  // 未来 7 天到期：只列有事的日子（原横向 7 格日历常年 6 格空）
  const todayKey = dayjs().format('YYYY-MM-DD');
  const dueSoon = weekProjects
    .filter((p) => (isContinuous(p) ? p.action_due_date : p.due_date) && p.status !== '完成')
    .map((p) => ({ p, key: String(isContinuous(p) ? p.action_due_date : p.due_date).slice(0, 10) }))
    .filter(({ key }) => key >= todayKey && key <= dayjs().add(6, 'day').format('YYYY-MM-DD'))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  // 本周计量：有待办用落后色，清零才是达成色
  const meters = [
    { k: 'act', label: '需立即处理', n: needAction.length, tone: needAction.length ? 'down' : 'up', unit: '个' },
    { k: 'stale', label: '超 3 天未更新', n: staleProjects.length, tone: staleProjects.length ? 'downSoftText' : 'up', unit: '个' },
    // 与顶部节奏条同源（审计留痕写入次数），此前取「本周有更新的项目数」却写「次」，两处数字打架（复审 R3）
    { k: 'upd', label: '本周更新次数', n: (weekSummary?.daily_updates || []).reduce((a, d) => a + (Number(d.count) || 0), 0) || updatedThisWeek.length, tone: 'ink', unit: '次' },
    { k: 'next', label: '下周重点', n: nextWeekProjects.length, tone: 'ink', unit: '个' },
  ];

  const changesTitle = changeDate ? `${changeDate.slice(5)} 变更` : '今日变更';
  const asideEmpty = notUpdatedShow.length === 0 && dueSoon.length === 0;

  if (loading && !loaded) return <PageSkeleton variant="list" />;

  return (
    <div className={["app-page", 'ui-page-week'].filter(Boolean).join(' ')}>
      {loadError && (
        <div className="alert-strip" style={{ marginBottom: 12 }}>
          本周数据没能加载出来：{loadError}。下方的「无风险 / 都已更新」等结论此刻不可信。
          <button type="button" className="link-btn" onClick={refresh} style={{ marginLeft: 8 }}>重试</button>
        </div>
      )}
      <PageHeader help="week"
        title="本周管理"
        subtitle={`${weekRange.label} · 项目推进页数据的自动汇总，无需重复填写`}
        extra={[
          <Button key="ai_closure" icon={<LedgerIcon name="agent" />} onClick={() => window.__aiAssistant?.openDrawer('risk_closure')} className="ui-control">风险闭环</Button>,
          <Button key="ai_meeting" icon={<LedgerIcon name="agent" />} onClick={() => window.__aiAssistant?.runAction('prepare_meeting')} className="ui-control">准备周会</Button>,
          <Button key="refresh" icon={<LedgerIcon name="refresh" />} onClick={refresh} loading={refreshing} className="ui-control">刷新</Button>,
        ]}
      />

      {/* 四个计量压成一条横带，与今日更新页同一语法（2026-09-23 提到页头之下：先看「差多少」） */}
      <div className="stat-strip l1">
        {meters.map((m) => (
          <div className="stat-cell" key={m.k}>
            <span className="stat-label">{m.label}</span>
            <CountUp className="stat-n" memoryKey={`week:${m.k}`} style={{ color: loadError ? 'var(--faint)' : `var(--${m.tone})` }} value={loadError ? '—' : m.n} format={(v) => (typeof v === 'number' ? String(Math.round(v)) : String(v))} />
            <span className="stat-unit">{m.unit}</span>
          </div>
        ))}
      </div>

      <div className={asideEmpty ? 'week-split week-split-solo' : 'week-split'}>
        <div style={{ minWidth: 0 }}>
          {/* ① 主决策区：本周必须解决的那一件 + 同级队列 */}
          <div className="section-title" style={{ marginTop: 0 }}>
            本周必须解决
            <span className="section-title-sub">风险 / 逾期 / 临期 / 落后进度，按严重度排序 · {needAction.length} 项</span>
          </div>
          <DecisionCard
            item={needAction[0]}
            peers={needAction.slice(1)}
            onOpen={canQuickUpdate ? (p) => openEdit(p, needAction) : undefined}
            onDetail={(p) => navigate(`/projects?focus=${p.id}`)}
          />
          {asideEmpty && (
            <div className="sec-inline" style={{ marginTop: 12 }}>
              其余待更新：{staleInActionCount > 0 ? `${staleInActionCount} 项已列入「本周必须解决」` : '所有项目近期都有更新'} · 未来 7 天没有到期的重点工作
            </div>
          )}

          {/* ② 下周重点：在重点工作页标记的工作 */}
          {nextWeekProjects.length > 0 && (
            <>
              <div className="section-title">
                下周重点
                <span className="section-title-sub">在重点工作页标记为「下周重点」的工作 · {nextWeekProjects.length} 项</span>
              </div>
              <ProjectList items={nextWeekProjects} settledId={settledId}
                onSelect={(p) => navigate(`/projects?focus=${p.id}`)}
                onToday={canQuickUpdate ? (p) => openEdit(p) : undefined} />
            </>
          )}

          {/* ③ 其他进行中：默认折叠 */}
          <div style={{ marginTop: 16 }}>
            <Collapse
              ghost
              items={[{
                key: 'steady',
                label: <span>其他进行中 <span className="subtle-text" style={{ fontSize: 'var(--fs-5)', marginLeft: 6 }}>{steady.length}</span></span>,
                children: steady.length === 0
                  ? <EmptyState compact variant="projects" title="没有其他进行中的工作" reason="本周在推的都已列在上面的清单里。" />
                  : <ProjectList items={steady} settledId={settledId}
                      onSelect={(p) => navigate(`/projects?focus=${p.id}`)}
                      onToday={canQuickUpdate ? (p) => openEdit(p) : undefined} />,
              }]}
            />
          </div>
        </div>

        {/* 右栏：两份真正的清单。两份都空时不占一栏（契约：空面板不独占一栏），改在决策区下写一行 */}
        {!asideEmpty && <aside style={{ minWidth: 0 }}>
          {notUpdatedShow.length === 0 ? (
            <div className="sec-inline" style={{ margin: 0 }}>
              其余待更新 · {staleProjects.length === 0 ? '所有项目近期都有更新' : '待更新项目已列入「本周必须解决」'}
            </div>
          ) : (
            <>
              <div className="section-title" style={{ marginTop: 0 }}>
                其余待更新
                <span className="section-title-sub">超 3 天未更新 · {notUpdatedShow.length} 项</span>
              </div>
              <div className="wk-open">
                {staleInActionCount > 0 && <div className="wk-open-empty">其中 {staleInActionCount} 项已列入「本周必须解决」</div>}
                {notUpdatedShow.slice(0, 10).map((p) => (
                  <button type="button" className="wk-open-row" key={p.id}
                    onClick={() => (canQuickUpdate ? openEdit(p, notUpdatedShow) : navigate(`/projects?focus=${p.id}`))}>
                    <span className="wk-open-n">{p.name}</span>
                    <span className="wk-open-d">{p.days_since_update} 天</span>
                  </button>
                ))}
                {notUpdatedShow.length > 10 && (
                  <div className="wk-open-empty">还有 {notUpdatedShow.length - 10} 项，见今日更新页</div>
                )}
              </div>
            </>
          )}

          <div className="section-title">
            未来 7 天到期
            <span className="section-title-sub">{dueSoon.length ? `${dueSoon.length} 项 · 按到期日` : '按到期日排布'}</span>
          </div>
          {dueSoon.length === 0 ? (
            <div className="sec-inline" style={{ margin: 0 }}>未来 7 天没有到期的重点工作</div>
          ) : (
            <div className="wk-due">
              {dueSoon.map(({ p, key }) => {
                const d = dayjs(key);
                return (
                  <button type="button" className="wk-due-row" key={p.id}
                    onClick={() => navigate(`/projects?focus=${p.id}`)} title={`${p.name} · ${p.status}`}>
                    <span className={key === todayKey ? 'wk-due-day today' : 'wk-due-day'}>{WD[d.day()]} {d.format('M/D')}</span>
                    <span className="wk-due-n">{p.name}</span>
                    <span className="wk-due-s">{key === todayKey ? '今天' : isContinuous(p) ? operatingStatusOf(p) : `${p.progress_pct ?? 0}%`}</span>
                  </button>
                );
              })}
            </div>
          )}
        </aside>}
      </div>

      {/* 周节奏条：本周哪天在推、哪天停摆；点某天，下方时间轴切到那一天 */}
      <WeekRhythm days={weekSummary?.daily_updates || []} selected={changeDate} onSelect={setChangeDate} />
      {/* 变更时间轴紧跟节奏条（2026-09-06 用户反馈：点了日期「下方内容没有变化」——原来时间轴在页面最底部，
          切换发生在视口外）。没有变更就一句话，不画空盒子。
          2026-09-23：整组挪到决策区之后，默认只列最近 5 条 —— 17 条留痕排在最前时，「本周必须解决」被挤到 1400px 以下。 */}
      {changesError
        ? <div className="sec-inline"><span style={{ color: 'var(--down)' }}>{changesTitle}没能加载：{changesError}</span></div>
        : todayChanges.length
          ? (
            <div className="wk-changes" key={changeDate || 'today'}>
              <div className="section-title" style={{ marginTop: 8 }}>
                {changesTitle}
                <span className="section-title-sub">来自审计留痕 · 共 {todayChanges.length} 条{changeDate ? ' · 点节奏条上的今天回到今日' : ''}</span>
              </div>
              <ChangeTimeline
                emptyText={changeDate ? '这一天没有数据变更' : '今天还没有数据变更'}
                items={todayChanges.slice(0, changesExpanded ? 20 : 5)}
                onOpen={(c) => navigate(`/projects?focus=${c.record_id}`)}
              />
              {todayChanges.length > 5 && (
                <button type="button" className="link-btn wk-changes-more" aria-expanded={changesExpanded}
                  onClick={() => setChangesExpanded((v) => !v)}>
                  {changesExpanded ? '收起，只看最近 5 条' : `展开全部 ${Math.min(todayChanges.length, 20)} 条`}
                </button>
              )}
            </div>
          )
          : <div className="sec-inline">{changeDate ? `${changeDate.slice(5)} 没有数据变更` : '今天还没有数据变更'} · 来自审计留痕{changeDate ? ' · 点节奏条上的今天回到今日' : ''}</div>}

      <TodayUpdateDrawer
        open={!!editItem}
        item={editItem}
        queue={editQueue}
        onNext={(p) => setEditItem(p)}
        onClose={closeEdit}
        onSaved={handleQuickSaved}
      />
    </div>
  );
}

export default WeekPage;
