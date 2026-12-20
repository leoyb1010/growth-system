import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Select } from 'antd';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import { api, useAuth } from '../hooks/useAuth';
import PageHeader from '../components/ui/PageHeader';
import { projectBarTone, STATUS_COLORS, notifyFetchError } from '../utils/constants';
import { isContinuous, goalPctOf, projectMetricText, operatingStatusOf, operatingToneOf } from '../utils/projectManagement';
import { freshText, isStale, timeProgressOf, showTick, pctOf } from '../utils/projectTime';
import { undoableDelete } from '../utils/undoableDelete';
import PageSkeleton from '../components/ui/PageSkeleton';
import TodayUpdateDrawer from '../components/ui/TodayUpdateDrawer';
import ProjectDetailModal from '../components/ui/ProjectDetailModal';
import MoreMenu from '../components/ui/MoreMenu';
import { useDepartments } from '../components/DepartmentSelect';
import { canUser } from '../permissions/ability';
import EmptyState from '../components/EmptyState';

/**
 * 今日更新（2026-10 界面改版，方案 demo D）
 * ------------------------------------------------------------------
 * 这页的工作只有一件：把还没更新的项目一条条补上。
 *   · 页头：进度环「5 / 12 今日已更新」+ 主按钮「开始补更新 · N 条」（替代原来的四格数字带 + 副标里的同一组数）；
 *   · 三格可点筛选：待更新 / 今日到期 / 风险（再点一次取消）；右侧部门 / 负责人筛选；
 *   · 按负责人分组，组头可折叠：「张三 · 待 2」/「已全部更新」；
 *   · 已更新的行整行浅红底 + 「✓ 10:24」，替代名字前的小红点；今日到期是行内标签（删掉底部那张小表）；
 *   · 点整行打开项目详情（与重点工作页同一个弹层）；行内「更新」只更新这一条（只有「保存」），
 *     「开始补更新」才进入队列（「保存并下一条」）。
 */
const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function DoneRing({ done, total }) {
  const r = 16; const c = 2 * Math.PI * r;
  const frac = total > 0 ? Math.min(1, done / total) : 0;
  return (
    <div className="td-ring" role="img" aria-label={`今日已更新 ${done} / ${total}`}>
      <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
        <circle cx="20" cy="20" r={r} className="td-ring-bg" />
        <circle cx="20" cy="20" r={r} className="td-ring-fg" strokeDasharray={`${(c * frac).toFixed(1)} ${c.toFixed(1)}`} transform="rotate(-90 20 20)" />
      </svg>
      <div className="td-ring-t"><b>{done} / {total}</b>今日已更新</div>
    </div>
  );
}

function TodayPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  // 快速更新走 /projects/:id/quick-update，门槛是 project.quick_update（r7 M-23）
  const canQuickUpdate = canUser(user, 'project.quick_update');
  const canUpdateProject = canUser(user, 'project.update');
  const canDeleteProject = canUser(user, 'project.delete');
  const canUseAi = canUser(user, 'ai.use');
  const canAdoptOpp = canUser(user, 'action_item.create');
  const { departments } = useDepartments();
  const [loadError, setLoadError] = useState(null);
  const [loading, setLoading] = useState(true);
  // 首屏之后的刷新一律静默（2026-09-23 P0）：整页换回骨架会让补更新弹层卸载重挂、焦点丢失
  const [loaded, setLoaded] = useState(false);
  const [todayChanges, setTodayChanges] = useState([]);
  const [updatedIds, setUpdatedIds] = useState(null);
  const fetchSeq = useRef(0);
  const [projects, setProjects] = useState([]);
  const [editItem, setEditItem] = useState(null);
  const [editQueue, setEditQueue] = useState(null);
  const [settledId, setSettledId] = useState(null);
  const settleTimer = useRef(null);
  const [stat, setStat] = useState(null);          // null | 'pending' | 'due' | 'risk'
  const [deptFilter, setDeptFilter] = useState(undefined);
  const [ownerFilter, setOwnerFilter] = useState(undefined);
  const [searchText, setSearchText] = useState('');
  const [query, setQuery] = useState('');
  const composingRef = useRef(false);
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [detailId, setDetailId] = useState(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const returnToDetailRef = useRef(false);

  useEffect(() => { fetchAllData(); return () => { fetchSeq.current += 1; }; }, []);
  useEffect(() => () => { if (settleTimer.current) clearTimeout(settleTimer.current); }, []);

  const fetchAllData = async () => {
    const seq = ++fetchSeq.current;
    try {
      const [changesRes, projectsRes] = await Promise.all([
        api.get('/dashboard/today-changes'),
        api.get('/projects', { params: { sort: 'priority', quarter: `Q${Math.floor(new Date().getMonth() / 3) + 1}`, year: new Date().getFullYear() } }),
      ]);
      if (seq !== fetchSeq.current) return false;
      if (changesRes.code !== 0 || !Array.isArray(changesRes.data)) throw changesRes;
      if (projectsRes.code !== 0 || !Array.isArray(projectsRes.data)) throw projectsRes;
      setTodayChanges(changesRes.data);
      setUpdatedIds(Array.isArray(changesRes.updated_project_ids) ? new Set(changesRes.updated_project_ids.map(Number)) : null);
      setProjects(projectsRes.data);
      setLoadError(null);
      return true;
    } catch (err) {
      if (seq === fetchSeq.current) setLoadError(notifyFetchError(err, '加载今日数据失败') || '加载今日数据失败');
      return false;
    } finally {
      if (seq === fetchSeq.current) {
        setLoading(false);
        setLoaded(true);
      }
    }
  };

  // 保存回执：先就地改好这一行，静默重拉，数据到了再让那一行淡出一层达成红
  const handleSaved = async (item, patch) => {
    if (item && patch) setProjects((prev) => prev.map((p) => (p.id === item.id ? { ...p, ...patch } : p)));
    const refreshed = await fetchAllData();
    if (!refreshed || !item) return;
    setSettledId(item.id);
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => setSettledId(null), 900);
  };

  // 时间轴用于展示操作细节；仅旧接口未返回独立 ID 集合时用它推断更新状态。
  const liveIds = useMemo(() => new Set(projects.map((p) => p.id)), [projects]);
  const changeByProject = useMemo(() => {
    const m = new Map();
    (todayChanges || []).forEach((c) => { if (c.table_name === 'projects' && liveIds.has(c.record_id) && !m.has(c.record_id)) m.set(c.record_id, c); });
    return m;
  }, [todayChanges, liveIds]);
  const updatedToday = (p) => updatedIds ? updatedIds.has(Number(p.id)) : changeByProject.has(p.id);
  const dueToday = (p) => { const date = isContinuous(p) ? p.action_due_date : p.due_date; return !!date && p.status !== '完成' && dayjs(date).isSame(dayjs(), 'day'); };
  const isRisky = (p) => isContinuous(p) ? ['需关注', '阻塞中'].includes(operatingStatusOf(p)) : p.status === '风险' || p.status === '阻塞中' || p.is_risk;

  const owners = useMemo(() => [...new Set(projects.filter((p) => p.status !== '完成').map((p) => p.owner_name || '未指派'))], [projects]);
  const activeProjects = useMemo(() => projects.filter((p) => p.status !== '完成'), [projects]);
  // 部门 / 负责人 / 关键词筛选先作用于全部未完成项目；三格的数字跟着筛选走
  const scoped = useMemo(() => {
    const kw = query.trim().toLowerCase();
    return activeProjects.filter((p) => (deptFilter == null || p.dept_id === deptFilter)
      && (ownerFilter == null || (p.owner_name || '未指派') === ownerFilter)
      && (!kw || [p.name, p.owner_name, p.type, p.weekly_progress, p.next_action]
        .some((v) => v != null && String(v).toLowerCase().includes(kw))));
  }, [activeProjects, deptFilter, ownerFilter, query]);
  const hasActiveFilter = !!(stat || deptFilter != null || ownerFilter != null || query.trim());
  const clearAllFilters = () => {
    setStat(null);
    setDeptFilter(undefined);
    setOwnerFilter(undefined);
    setSearchText('');
    setQuery('');
  };
  const counts = {
    pending: scoped.filter((p) => !updatedToday(p)).length,
    due: scoped.filter(dueToday).length,
    risk: scoped.filter(isRisky).length,
  };
  const doneCount = scoped.length - counts.pending;
  const visible = scoped.filter((p) => (stat === 'pending' ? !updatedToday(p) : stat === 'due' ? dueToday(p) : stat === 'risk' ? isRisky(p) : true));

  // 按负责人分组（保持管理优先级顺序：组按首次出现排，组内按原顺序）
  const groups = [];
  const groupIdx = new Map();
  visible.forEach((p) => {
    const owner = p.owner_name || '未指派';
    if (!groupIdx.has(owner)) { groupIdx.set(owner, groups.length); groups.push({ owner, items: [] }); }
    groups[groupIdx.get(owner)].items.push(p);
  });
  // 补更新队列 = 当前筛选下、展示顺序里还没更新的行
  const queue = groups.flatMap((g) => g.items).filter((p) => !updatedToday(p));
  const detailRecord = detailId == null ? null : projects.find((p) => p.id === detailId) || null;

  if (loading && !loaded) return <PageSkeleton variant="list" />;

  const openDetail = (p) => { setDetailId(p.id); setDetailOpen(true); };
  const openSingle = (p, fromDetail = false) => {
    returnToDetailRef.current = fromDetail;
    if (fromDetail) setDetailOpen(false);
    setEditQueue(null);
    setEditItem(p);
  };
  const startQueue = () => {
    if (loadError || !queue.length) return;
    returnToDetailRef.current = false;
    setEditQueue(queue);
    setEditItem(queue[0]);
  };
  const closeEdit = () => {
    setEditItem(null);
    setEditQueue(null);
    if (returnToDetailRef.current && detailId != null) setDetailOpen(true);
    returnToDetailRef.current = false;
  };
  const handleDelete = (p) => {
    setDetailOpen(false); setDetailId(null);
    undoableDelete({
      key: `project:${p.id}`,
      label: `已删除「${p.name}」`,
      onHide: () => setProjects((prev) => prev.filter((x) => x.id !== p.id)),
      onRestore: () => fetchAllData(),
      commit: () => api.delete(`/projects/${p.id}`),
      onCommitted: () => fetchAllData(),
    });
  };
  const toggleGroup = (owner) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(owner)) next.delete(owner); else next.add(owner);
    return next;
  });

  const renderRow = (p) => {
    const done = updatedToday(p);
    const change = changeByProject.get(p.id);
    const stale = isStale(p);
    const continuous = isContinuous(p);
    const pct = continuous ? goalPctOf(p) : pctOf(p);
    const tp = timeProgressOf(p);
    const doneAt = change?.created_at ? dayjs(change.created_at) : (p.updated_at ? dayjs(p.updated_at) : null);
    const diffs = change?.diffs?.length
      ? change.diffs.map((d) => (d.longText ? `${d.label}已更新` : `${d.label} ${d.from}→${d.to}`)).join(' · ')
      : '';
    const cls = ['dl-row'];
    if (done) cls.push('dl-row-done');
    if (stale && !done) cls.push('dl-row-stale');
    if (settledId === p.id) cls.push('dl-row-settle');
    return (
      <div className={cls.join(' ')} key={p.id}
        onClick={(e) => { if (e.target.closest && e.target.closest('button, a')) return; openDetail(p); }}>
        <div className="dl-c-main">
          <div className="dl-nm">
            <button type="button" className="dl-open" title={p.name} onClick={() => openDetail(p)}>{p.name}</button>
            {dueToday(p) && <span className="dl-chip dl-chip-due">今日到期</span>}
          </div>
          {diffs && <div className="dl-nm-sub" title={diffs}>{diffs}</div>}
        </div>
        <div className="dl-st"><i style={{ background: continuous ? `var(--${operatingToneOf(p)})` : (STATUS_COLORS[p.status] || {}).dot || 'var(--mute)' }} />{operatingStatusOf(p)}</div>
        <div className="dl-bar" title={continuous ? projectMetricText(p) : tp != null ? `进度 ${pct}% · 时间进度 ${Math.round(tp)}%` : `进度 ${pct}%`}>
          <b style={{ width: `${Math.max(0, Math.min(100, pct || 0))}%`, background: `var(--${projectBarTone(p)})` }} />
          {!continuous && showTick(p) ? <u style={{ left: `${tp}%` }} /> : null}
        </div>
        <div className="dl-pct" title={continuous ? projectMetricText(p) : undefined}>{pct == null ? '待评估' : `${Math.round(pct)}%`}</div>
        <div className={done ? 'dl-fresh dl-fresh-done' : stale ? 'dl-fresh dl-fresh-stale' : 'dl-fresh'}>
          {done ? <span>✓ {doneAt && doneAt.isValid() ? doneAt.format('HH:mm') : '今天'}</span> : <span>{freshText(p.updated_at)}</span>}
        </div>
        <div className="dl-act2">
          {canQuickUpdate && (
            <button type="button" className={done ? 'dl-upd dl-upd-ghost' : 'dl-upd'} aria-label={`${done ? '再更新' : '更新'}「${p.name}」`}
              onClick={() => openSingle(p)}>{done ? '再更新' : '更新'}</button>
          )}
        </div>
      </div>
    );
  };

  const STATS = [
    { k: 'pending', label: '待更新', hint: '今天还没有更新' },
    { k: 'due', label: '今日到期', hint: '到期日是今天' },
    { k: 'risk', label: '风险', hint: '状态为风险或阻塞中' },
  ];
  const today = dayjs();

  return (
    <div className={["app-page", 'ui-page-today'].filter(Boolean).join(' ')}>
      {loadError && (
        <div className="alert-strip" style={{ marginBottom: 12 }}>
          今日数据没能加载出来，更新状态待确认。{loadError}
          <button type="button" className="link-btn" onClick={fetchAllData} style={{ marginLeft: 8 }}>重试</button>
        </div>
      )}
      <PageHeader help="today"
        title="今日更新"
        subtitle={`${today.month() + 1} 月 ${today.date()} 日 · ${WD[today.day()]}`}
        extra={[
          !loadError && <DoneRing key="ring" done={doneCount} total={scoped.length} />,
          <MoreMenu key="more" items={[{ key: 'refresh', label: '刷新', onClick: fetchAllData }]} />,
          canQuickUpdate && !loadError && (
            <Button key="run" type="primary" disabled={!queue.length} onClick={startQueue} className="ui-control">
              {queue.length ? `开始补更新 · ${queue.length} 条` : '今天都已更新'}
            </Button>
          ),
        ]}
      />

      <div className="td-top">
        <div className="td-stat" role="group" aria-label="筛选">
          {STATS.map((s) => (
            <button type="button" key={s.k} aria-pressed={stat === s.k} title={s.hint}
              className={stat === s.k ? 'td-stat-on' : ''}
              onClick={() => setStat((cur) => (cur === s.k ? null : s.k))}>
              <span className="td-stat-k">{s.label}</span>
              {/* 取数失败时不能写成 0（「无风险 / 无到期」是肯定断言），一律「—」 */}
              <span className={s.k === 'risk' && counts.risk > 0 && !loadError ? 'td-stat-v td-stat-v-down' : 'td-stat-v'}>
                {loadError ? '—' : counts[s.k]}
              </span>
            </button>
          ))}
        </div>
        <div className="td-filters">
          <Input
            placeholder="搜索项目 / 负责人"
            value={searchText}
            allowClear
            className="ui-field td-search"
            aria-label="搜索今日项目"
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={(e) => {
              composingRef.current = false;
              const v = e.target.value;
              setSearchText(v);
              setQuery(v);
            }}
            onChange={(e) => {
              const v = e.target.value;
              setSearchText(v);
              if (!composingRef.current) setQuery(v);
            }}
          />
          <Select placeholder="部门" value={deptFilter} onChange={setDeptFilter} allowClear style={{ width: 120 }} className="ui-field" aria-label="部门"
            options={(departments || []).map((d) => ({ value: d.id, label: d.name }))} />
          <Select placeholder="负责人" value={ownerFilter} onChange={setOwnerFilter} allowClear showSearch style={{ width: 120 }} className="ui-field" aria-label="负责人"
            options={owners.map((o) => ({ value: o, label: o }))} />
        </div>
      </div>
      {hasActiveFilter && !loadError && (
        <div className="td-active-bar" role="status" aria-live="polite" data-testid="today-filter-bar">
          <span>筛选命中 <b>{visible.length}</b> / {activeProjects.length} 项</span>
          <button type="button" className="td-clear-btn" onClick={clearAllFilters}>清除筛选</button>
        </div>
      )}

      {groups.length === 0 ? (
        loadError
          ? <EmptyState compact boxed variant="error" title="项目列表没能加载出来" reason="不代表没有进行中的项目。点上方「重试」再读一次。" />
          : activeProjects.length === 0
            ? <EmptyState compact boxed variant="projects" title="没有进行中的项目" reason="新增或恢复项目后，这里会按负责人列出今天该补的更新。" />
            : scoped.length === 0
              ? <EmptyState compact boxed variant="search" title="没有匹配的项目" reason="换个关键词或清除筛选条件试试。" extra={<Button size="small" className="ui-control" onClick={clearAllFilters}>清除筛选</Button>} />
            : stat === 'pending'
              ? <EmptyState compact boxed variant="inbox" title="今天都已更新" reason="当前筛选下的项目今天都写过进展了。" />
              : <EmptyState compact boxed variant="search" title="当前筛选下没有项目" reason="换个筛选条件看看。" />
      ) : groups.map((g) => {
        const pending = g.items.filter((p) => !updatedToday(p)).length;
        const closed = collapsed.has(g.owner);
        const gid = `td-g-${g.owner}`;
        return (
          <section className={closed ? 'td-grp td-grp-closed' : 'td-grp'} key={g.owner}>
            <button type="button" className="td-gh" aria-expanded={!closed} aria-controls={gid} onClick={() => toggleGroup(g.owner)}>
              <b>{g.owner}</b>
              <span>{loadError ? '· 状态待确认' : pending ? `· 待 ${pending}` : '· 已全部更新'}</span>
              <em>{g.items.length} 项</em>
              <i className="td-car" aria-hidden="true">▾</i>
            </button>
            {!closed && <div className="dl dl-v2 dl-today2" id={gid}>{g.items.map(renderRow)}</div>}
          </section>
        );
      })}

      <ProjectDetailModal
        open={detailOpen}
        record={detailRecord}
        onClose={() => { setDetailOpen(false); setDetailId(null); }}
        onEdit={(r) => navigate(`/projects?focus=${r.id}&edit=1`)}
        onToday={(r) => openSingle(r, true)}
        onDelete={handleDelete}
        canUpdate={canUpdateProject}
        canDelete={canDeleteProject}
        canQuickUpdate={canQuickUpdate}
        canUseAi={canUseAi}
        canAdoptOpp={canAdoptOpp}
      />

      <TodayUpdateDrawer
        open={!!editItem}
        item={editItem}
        queue={editQueue}
        onNext={(p) => setEditItem(p)}
        onClose={closeEdit}
        onSaved={handleSaved}
      />
    </div>
  );
}

export default TodayPage;
