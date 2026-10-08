import React, { useEffect, useRef, useState } from 'react';
import { Button } from 'antd';
import CountUp from '../components/ui/CountUp';
import { api, useAuth } from '../hooks/useAuth';
import dayjs from 'dayjs';
import PageHeader from '../components/ui/PageHeader';
import { projectBarTone, STATUS_COLORS, notifyFetchError } from '../utils/constants';
import PageSkeleton from '../components/ui/PageSkeleton';
import TodayUpdateDrawer from '../components/ui/TodayUpdateDrawer';
import { canUser } from '../permissions/ability';

/**
 * 今日更新（2026-09-04 去堆叠改版）
 * ------------------------------------------------------------------
 * 这页的工作只有一件：把还没更新的项目一条条补上。改版前 12 行都是双行，
 * 副行 12 次重复「今天还没更新」，信号被自己的噪声淹掉；补 12 条要开关 12 次弹层。
 *
 * 现在：
 *   · 按负责人分组 —— 「该找谁补什么」一眼看出，组头带待更新数；
 *   · 没有今日变更的行只占一行（44px），副行只在真有变更时出现；
 *   · 更新弹层与重点工作页同一个（五步），带「保存并下一条」，队列 = 表里还没更新的行；
 *   · 保存后那一行淡出一层达成红（回执），名字前的红点放大到位。
 */
function TodayPage() {
  const { user } = useAuth();
  // 快速更新走 /projects/:id/quick-update，门槛是 project.quick_update（r7 M-23）
  const canQuickUpdate = canUser(user, 'project.quick_update');
  const [loadError, setLoadError] = useState(null);
  const [loading, setLoading] = useState(true);
  // 首屏之后的刷新一律静默（2026-09-23 v1.101.0 P0）：旧实现每次保存都 setLoading(true)，
  // 整页换回骨架 → 补更新弹层随之卸载再重挂、焦点丢失、进度条全部重播、回执根本看不到。
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [todayChanges, setTodayChanges] = useState([]);
  const [staleProjects, setStaleProjects] = useState([]);
  const [projects, setProjects] = useState([]);
  const [editItem, setEditItem] = useState(null);
  const [settledId, setSettledId] = useState(null);
  const settleTimer = useRef(null);

  const today = dayjs().format('YYYY年M月D日 dddd');

  useEffect(() => { fetchAllData(); }, []);
  useEffect(() => () => { if (settleTimer.current) clearTimeout(settleTimer.current); }, []);

  const fetchAllData = async ({ silent = false } = {}) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      const [changesRes, staleRes, projectsRes] = await Promise.all([
        api.get('/dashboard/today-changes'),
        api.get('/projects/stale', { params: { days: 3 } }),
        api.get('/projects', { params: { sort: 'priority', quarter: `Q${Math.floor(new Date().getMonth() / 3) + 1}`, year: new Date().getFullYear() } }),
      ]);
      if (changesRes.code === 0) setTodayChanges(changesRes.data);
      if (staleRes.code === 0) setStaleProjects(staleRes.data);
      if (projectsRes.code === 0) setProjects(projectsRes.data);
      setLoadError(null);
    } catch (err) {
      // 同 WeekPage：空数组会被渲染成「都已更新」这类肯定断言，故障必须常驻页面
      setLoadError(notifyFetchError(err, '加载今日数据失败'));
    } finally {
      setLoading(false);
      setRefreshing(false);
      setLoaded(true);
    }
  };

  // 保存回执：静默刷新，**数据到了**再让那一行淡出一层达成红 ——
  // 旧实现先起 700ms 计时再取数，慢于 700ms 的网络下回执在数据回来前就已结束。
  const handleSaved = async (item, patch) => {
    // 先就地改好这一行（进度条、状态点立刻到位），再静默重拉对账
    if (item && patch) setProjects((prev) => prev.map((p) => (p.id === item.id ? { ...p, ...patch } : p)));
    await fetchAllData({ silent: true });
    if (!item) return;
    setSettledId(item.id);
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => setSettledId(null), 900);
  };

  // 未完成项目 = 表的主体；今天更没更 = 今日变更里 table_name=projects 的 record_id 集合
  const openProjects = projects.filter((p) => p.status !== '完成');
  // 只算「当前还在列表里」的项目：今天新建又删掉的不该算进「今日已更新 N 个」
  const liveIds = new Set((projects || []).map((p) => p.id));
  const updatedTodayIds = new Set((todayChanges || [])
    .filter((c) => c.table_name === 'projects' && liveIds.has(c.record_id)).map((c) => c.record_id));
  const changeByProject = new Map();
  (todayChanges || []).forEach((c) => { if (c.table_name === 'projects' && !changeByProject.has(c.record_id)) changeByProject.set(c.record_id, c); });

  // 今日到期项目
  const todayDueProjects = projects.filter(p => {
    if (!p.due_date || p.status === '完成') return false;
    // diff 向零截断：明天到期也会算成 0 天 → 用同一天判定（复审 R3）
    return dayjs(p.due_date).isSame(dayjs(), 'day');
  });

  // 长期未更新项目 — 分级：7天/10天/14天/14天以上
  const getStaleLevel = (days) => {
    if (days >= 14) return { label: `${days} 天未更新`, level: 'critical', color: 'var(--down)' };
    if (days >= 10) return { label: `${days} 天未更新`, level: 'warning', color: 'var(--downSoftText)' };
    if (days >= 7) return { label: `${days} 天未更新`, level: 'caution', color: 'var(--downSoftText)' };
    // 3–6 天：这一页的"超 3 天未更新"门槛就是 3，超过门槛就该有色，否则统计说 10 个、表里却全是灰
    if (days >= 3) return { label: `${days} 天未更新`, level: 'notice', color: 'var(--downSoftText)' };
    return { label: `${days} 天未更新`, level: 'fresh', color: 'var(--dim)' };
  };
  const daysOf = (p) => p.days_since_update ?? (p.updated_at ? dayjs().startOf('day').diff(dayjs(p.updated_at).startOf('day'), 'days') : null);

  // 按负责人分组（保持管理优先级顺序：组按首次出现排，组内按原顺序）
  const groups = [];
  const groupIdx = new Map();
  openProjects.forEach((p) => {
    const owner = p.owner_name || '未指派';
    if (!groupIdx.has(owner)) { groupIdx.set(owner, groups.length); groups.push({ owner, items: [] }); }
    groups[groupIdx.get(owner)].items.push(p);
  });
  // 更新队列 = 表的展示顺序里还没更新的行
  const queue = groups.flatMap((g) => g.items).filter((p) => !updatedTodayIds.has(p.id));

  if (loading && !loaded) return <PageSkeleton variant="list" />;

  const renderRow = (p) => {
    const updatedToday = updatedTodayIds.has(p.id);
    const days = daysOf(p);
    const sl = days == null ? null : getStaleLevel(days);
    const change = changeByProject.get(p.id);
    const hasSub = !!(change?.diffs?.length);
    const cls = ['dl-row'];
    if (!hasSub) cls.push('dl-row-1');
    if (settledId === p.id) cls.push('dl-row-settle');
    return (
      <div className={cls.join(' ')} key={p.id}>
        <span className="dl-name" title={p.name}>
          {updatedToday ? <b className="dl-done-dot" title="今天已更新" /> : null}
          {p.name}
        </span>
        <span className="dl-owner" title={p.owner_name || ''}>{p.owner_name || '—'}</span>
        <span className="dl-status">
          <i style={{ background: (STATUS_COLORS[p.status] || {}).dot || 'var(--mute)' }} />{p.status}
        </span>
        <span className="dl-track" title={`进度 ${p.progress_pct ?? 0}%`}>
          <i style={{ width: `${Math.max(0, Math.min(100, Number(p.progress_pct) || 0))}%`,
            background: `var(--${projectBarTone(p)})` }} />
        </span>
        <span className="dl-pct">{p.progress_pct ?? 0}%</span>
        <span className="dl-days" style={{ color: sl ? sl.color : 'var(--faint)' }}>
          {days == null ? '从未' : days === 0 ? '今天' : `${days} 天前`}
        </span>
        <span className="dl-act">
          {canQuickUpdate && (
            <button type="button" onClick={() => setEditItem(p)}>
              {updatedToday ? '再更新' : '更新'}
            </button>
          )}
        </span>
        {hasSub && (
          <span className="dl-sub">
            {change.diffs.map((d) => d.longText ? `${d.label}已更新` : `${d.label} ${d.from}→${d.to}`).join(' · ')}
          </span>
        )}
      </div>
    );
  };

  return (
    <div className={["app-page", 'ui-page-today'].filter(Boolean).join(' ')}>
      {loadError && (
        <div className="alert-strip" style={{ marginBottom: 12 }}>
          今日数据没能加载出来：{loadError}。下方的「都已更新」等结论此刻不可信。
          <button type="button" className="link-btn" onClick={() => fetchAllData({ silent: true })} style={{ marginLeft: 8 }}>重试</button>
        </div>
      )}
      <PageHeader help="today"
        title="今日更新"
        subtitle={`${today} · 日更新节奏 · 快速录入与提醒`}
        extra={[
          canQuickUpdate && queue.length > 0 && (
            <Button key="run" type="primary" onClick={() => setEditItem(queue[0])} className="ui-control">
              开始补更新 · {queue.length} 条
            </Button>
          ),
          <Button key="refresh" onClick={() => fetchAllData({ silent: true })} loading={refreshing} className="ui-control">刷新</Button>,
        ]}
      />

      {/* 今天的四个数：一条 L1 横带 */}
      <div className="stat-strip l1">
        {[
          { k: 'due', label: '今日到期', n: todayDueProjects.length, tone: todayDueProjects.length > 0 ? 'down' : 'dim', hint: todayDueProjects.length > 0 ? '需关注' : '无到期' },
          { k: 'risk', label: '风险项目', n: projects.filter(p => p.is_risk).length, tone: projects.filter(p => p.is_risk).length > 0 ? 'down' : 'dim', hint: projects.filter(p => p.is_risk).length > 0 ? '需关注' : '无风险' },
          { k: 'stale', label: '待更新', n: staleProjects.length, tone: staleProjects.length > 0 ? 'downSoftText' : 'dim', hint: '超 3 天未更新' },
          { k: 'chg', label: '今日已更新', n: updatedTodayIds.size, tone: updatedTodayIds.size ? 'up' : 'dim', hint: '个项目' },
        ].map((c) => (
          <div className="stat-cell" key={c.k}>
            <span className="stat-label">{c.label}</span>
            {/* 取数失败时四个数不能写成 0（「无风险 / 无到期」是肯定断言），一律「—」 */}
            <CountUp className="stat-n" memoryKey={`today:${c.k}`} style={{ color: loadError ? 'var(--faint)' : `var(--${c.tone})` }} value={loadError ? '—' : c.n} format={(v) => (typeof v === 'number' ? String(Math.round(v)) : String(v))} />
            {/* 量词紧跟数字，整句说明才右对齐 —— 同一行里两种角色不能共用一个类 */}
            <span className={/^[个人次条项]/.test(String(c.hint || '')) ? 'stat-unit' : 'stat-hint'}>{c.hint}</span>
          </div>
        ))}
      </div>

      {/* 一张表说清今天：按负责人分组，每行今天更没更、距上次多久、直接操作 */}
      <div className="section-title">
        今日项目更新表
        <span className="section-title-sub">未完成 {openProjects.length} 个 · 今日已更新 {updatedTodayIds.size} 个 · 待补 {queue.length} 个 · 按负责人分组</span>
      </div>
      <div className="dl dl-today l2">
        <div className="dl-head">
          <span>项目 / 今日改了什么</span><span>负责人</span><span>状态</span><span>进度</span>
          <span style={{ textAlign: 'right' }}>%</span><span style={{ textAlign: 'right' }}>距上次更新</span><span />
        </div>
        {openProjects.length === 0 ? (
          <div className="dl-empty">
            {loadError ? '项目列表没能加载，不代表没有进行中的项目。点上方「重试」再读一次。' : '没有进行中的项目。新增或恢复项目后，这里会按负责人列出今天该补的更新。'}
          </div>
        ) : groups.map((g) => {
          const pending = g.items.filter((p) => !updatedTodayIds.has(p.id)).length;
          return (
            <React.Fragment key={g.owner}>
              <div className="dl-group">
                <b>{g.owner}</b>
                <span>{g.items.length} 个进行中</span>
                <em>{pending ? `待更新 ${pending}` : '今天都已更新'}</em>
              </div>
              {g.items.map(renderRow)}
            </React.Fragment>
          );
        })}
      </div>

      {todayDueProjects.length > 0 && (
        <>
          <div className="section-title">今日到期<span className="section-title-sub">来源于项目截止日期</span></div>
          <div className="dl dl-today">
            {todayDueProjects.map((p) => (
              <div className="dl-row dl-row-1" key={p.id}>
                <span className="dl-name">{p.name}</span>
                <span className="dl-owner">{p.owner_name || '—'}</span>
                <span className="dl-mark" style={{ color: 'var(--down)' }}>今日到期</span>
                <span /><span /><span /><span />
              </div>
            ))}
          </div>
        </>
      )}

      <TodayUpdateDrawer
        open={!!editItem}
        item={editItem}
        queue={queue}
        onNext={(p) => setEditItem(p)}
        onClose={() => setEditItem(null)}
        onSaved={handleSaved}
      />
    </div>
  );
}

export default TodayPage;
