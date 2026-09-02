import React, { useEffect, useState } from 'react';
import { Card, Row, Col, Button, Tag, Progress, Tooltip, Empty, Input, message, Checkbox, Collapse } from 'antd';
import PanelModal from '../components/ui/PanelModal';

import { api, useAuth } from '../hooks/useAuth';
import useSubmitGuard from '../hooks/useSubmitGuard';
import dayjs from 'dayjs';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import { getStatusStyle, getProgressColor, notifyFetchError } from '../utils/constants';
import { useNavigate } from 'react-router-dom';
import DecisionCard from '../components/ui/DecisionCard';
import WeekCalendar from '../components/ui/WeekCalendar';
import ChangeTimeline from '../components/ui/ChangeTimeline';
import WeekRhythm from '../components/ui/WeekRhythm';
import PageSkeleton from '../components/ui/PageSkeleton';
import LedgerIcon from '../components/ui/LedgerIcon';
import { canUser } from '../permissions/ability';

const TABLE_LABEL = { projects: '项目', kpis: '指标', performances: '业绩', monthly_tasks: '月度', achievements: '成果' };
// 变更流的动作是中性事件，只有删除带风险语义
const ACTION_CFG = { create: { label: '新增', tag: 'var(--up)' }, update: { label: '更新', tag: 'var(--upSoft)' }, delete: { label: '删除', tag: 'var(--down)' } };

function WeekPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  // 「每日更新」= /projects/:id/quick-update，门槛就是 project.quick_update（r7 M-23）。
  // 旧写法 isDeptManager(roleLevel<=1) 两头都不对：cps_admin 会看到按钮但点了 403，
  // 部门成员有这个权限却看不到按钮；而 TodayPage 的同一个动作当时写的又是 isAdmin。
  const canQuickUpdate = canUser(user, 'project.quick_update');
  const [loading, setLoading] = useState(true);
  const [weekSummary, setWeekSummary] = useState(null);
  const [todayChanges, setTodayChanges] = useState([]);
  const [changesError, setChangesError] = useState(null);
  const [changeDate, setChangeDate] = useState(null);   // null = 今天；周节奏条点选后为 YYYY-MM-DD
  useEffect(() => {
    let alive = true;
    api.get('/dashboard/today-changes', { params: changeDate ? { date: changeDate } : {} })
      .then((res) => { if (alive && res.code === 0) { setTodayChanges(res.data || []); setChangesError(null); } })
      .catch((err) => {
        if (!alive) return;
        // 原来是空 catch：切日期失败时旧那天的留痕会原样留在屏幕上，
        // 而标题已经换成了新日期 —— A 日的记录被贴上 B 日的标签，周会复盘会直接归错因。
        // 清空 + 明说取数失败，比"看起来有数据"安全得多。
        setTodayChanges([]);
        setChangesError(err?.message || '加载当天变更失败');
      });
    return () => { alive = false; };
  }, [changeDate]);
  const [loadError, setLoadError] = useState(null);
  const [projects, setProjects] = useState([]);
  const [staleProjects, setStaleProjects] = useState([]);
  const [quickEditVisible, setQuickEditVisible] = useState(false);
  const [quickEditItem, setQuickEditItem] = useState(null);
  const [quickProgress, setQuickProgress] = useState('');
  const [quickSyncMonthly, setQuickSyncMonthly] = useState(false);
  const [quickSyncAchievement, setQuickSyncAchievement] = useState(false);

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

  useEffect(() => { fetchAllData(); }, []);

  const fetchAllData = async () => {
    setLoading(true);
    try {
      const [summaryRes, changesRes, projectsRes, staleRes] = await Promise.all([
        api.get('/dashboard/week-summary'),
        api.get('/dashboard/today-changes'),
        api.get('/projects', { params: { quarter: getCurrentQuarter() } }),
        api.get('/projects/stale', { params: { days: 3 } }),
      ]);
      if (summaryRes.code === 0) setWeekSummary(summaryRes.data);
      // today-changes 改由 changeDate 驱动的 effect 取，避免两处写同一 state
      if (projectsRes.code === 0) setProjects(projectsRes.data);
      if (staleRes.code === 0) setStaleProjects(staleRes.data);
      setLoadError(null);
    } catch (err) {
      // 只弹一条 3 秒就消失的 toast 的话，屏幕上留下的是「无风险 / 都已更新」这类**肯定断言**——
      // 空数组被当成了"确实没有"。故障必须留在页面上，而不是三秒后蒸发。
      setLoadError(notifyFetchError(err, '加载本周数据失败'));
    } finally {
      setLoading(false);
    }
  };

  const openQuickEdit = (item) => {
    setQuickEditItem(item);
    // 只填新增内容：后端 quick-update 是追加语义（自动加 [今日] 前缀），
    // 预填整段历史再提交会让标记嵌套、历史段翻倍（2026-08-29 审计 S-1）。历史在弹窗里只读展示。
    setQuickProgress('');
    setQuickSyncMonthly(false);
    setQuickSyncAchievement(false);
    setQuickEditVisible(true);
  };

  // 每日更新是**追加**写入：双击保存会把同一段进展写两遍，而服务端没有去重。
  // 提交期间上锁 + 按钮 loading。
  const { submit: handleQuickUpdate, isSubmitting } = useSubmitGuard(async () => {
    if (!quickEditItem || !quickProgress.trim()) return;
    try {
      await api.put(`/projects/${quickEditItem.id}/quick-update`, {
        weekly_progress: quickProgress,
        sync_to_monthly: quickSyncMonthly,
        sync_to_achievement: quickSyncAchievement,
        updated_at: quickEditItem.updated_at,
      });
      message.success('每日更新成功');
      setQuickEditVisible(false);
      setQuickEditItem(null);
      setQuickProgress('');
      fetchAllData();
    } catch (err) {
      // 409 = 别人先改了这条。弹窗不关、quickEditItem.updated_at 又不刷新的话，
      // 在弹窗里重试永远是 409，用户只能关掉重来、已敲好的进展全丢（r7 M-22）。
      if (err?.__status === 409) {
        try {
          const res = await api.get('/projects', { params: { quarter: getCurrentQuarter() } });
          const fresh = (res?.data || []).find((r) => r.id === quickEditItem.id);
          if (fresh) setQuickEditItem((prev) => ({ ...prev, updated_at: fresh.updated_at, weekly_progress: fresh.weekly_progress }));
        } catch (_) { /* 取不到就让用户手动刷新 */ }
        message.error('这个项目已被他人更新，已取回最新版本——请核对后重新保存');
        return;
      }
      message.error(err?.message || '更新失败');
    }
  });

  // ===== 分桶（MECE：每个项目只进一个最高优先级的桶，杜绝重复）=====
  const staleIds = new Set(staleProjects.map(s => s.id));

  // 计算"需立即处理"的原因标签
  const actionReasons = (p) => {
    const r = [];
    if (p.is_risk || p.status === '风险') r.push({ text: '风险', color: 'var(--down)' });
    const d = p.days_until_due;
    if (d !== undefined && d !== null && p.status !== '完成') {
      if (d < 0) r.push({ text: `逾期 ${Math.abs(d)} 天`, color: 'var(--down)' });
      else if (d === 0) r.push({ text: '今天到期', color: 'var(--downSoftText)' });
      else if (d <= 7) r.push({ text: `剩 ${d} 天`, color: 'var(--downSoftText)' });
    }
    if (p.progress_status === 'behind' && p.status !== '完成') r.push({ text: '落后进度', color: 'var(--downSoftText)' });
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

  // 本周计量：数字右对齐、单位分离（方案 §3）。有待办用落后色，清零才是达成色。
  const meters = [
    { label: '需立即处理', value: needAction.length, unit: '个', color: needAction.length ? 'var(--down)' : 'var(--up)' },
    { label: '超 3 天未更新', value: notUpdatedShow.length, unit: '个', color: notUpdatedShow.length ? 'var(--downSoftText)' : 'var(--up)' },
    { label: '本周已更新', value: weekSummary?.updated_count ?? updatedThisWeek.length, unit: '次', color: 'var(--ink)' },
    { label: '下周重点', value: nextWeekProjects.length, unit: '个', color: 'var(--ink)' },
  ];

  const renderProjectCard = (item) => {
    const sc = getStatusStyle(item.status);
    return (
      <Card key={item.id} className="surface-card hover-lift" style={{ borderLeft: `3px solid ${sc.border}` }} styles={{ body: { padding: 14 } }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: 8 }}>
          <div style={{ fontSize: 14.5, fontWeight: 600, color: 'var(--text-1, var(--ink))', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</div>
          <Tag color={sc.tag} style={{ flexShrink: 0, margin: 0 }}>{item.status}</Tag>
        </div>
        {item._reasons?.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
            {item._reasons.map((r, i) => <Tag key={i} color={r.color} style={{ margin: 0, fontSize: 11.5, lineHeight: '18px' }}>{r.text}</Tag>)}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--dim)', marginBottom: 6 }}>
          <span>{item.owner_name || '-'}{item.Department?.name ? ` · ${item.Department.name}` : ''}</span>
        </div>
        <Progress percent={item.progress_pct} strokeColor={getProgressColor(item.progress_pct)} trailColor="var(--sunk)" size="small" style={{ marginBottom: 6 }} />
        {item.weekly_progress && (
          <div style={{ fontSize: 13, color: 'var(--dim)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', marginBottom: 6 }}>{item.weekly_progress}</div>
        )}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 6, borderTop: '1px solid var(--sunk)' }}>
          <span className="subtle-text" style={{ fontSize: 11.5 }}>{item.updated_at ? `更新于 ${dayjs(item.updated_at).fromNow()}` : '尚未更新'}</span>
          {canQuickUpdate && <Button type="link" size="small" icon={<LedgerIcon name="edit" />} onClick={() => openQuickEdit(item)}>每日更新</Button>}
        </div>
      </Card>
    );
  };

  const sectionGrid = (list) => (
    <Row gutter={[12, 12]}>{list.map(p => <Col xs={24} sm={12} lg={8} key={p.id}>{renderProjectCard(p)}</Col>)}</Row>
  );

  if (loading) return <PageSkeleton variant="list" />;

  return (
    <div className="app-page">
      {loadError && (
        <div className="alert-strip" style={{ marginBottom: 12 }}>
          本周数据没能加载出来：{loadError}。下方的「无风险 / 都已更新」等结论此刻不可信。
          <a onClick={fetchAllData} style={{ marginLeft: 8, cursor: 'pointer' }}>重试</a>
        </div>
      )}
      <PageHeader help="week"
        title="本周管理"
        subtitle={`${weekRange.label} · 项目推进页数据的自动汇总，无需重复填写`}
        extra={[
          <Button key="ai_closure" icon={<LedgerIcon name="agent" />} onClick={() => window.__aiAssistant?.openDrawer('risk_closure')}>闭环检查</Button>,
          <Button key="ai_meeting" icon={<LedgerIcon name="agent" />} onClick={() => window.__aiAssistant?.runAction('prepare_meeting')}>准备周会</Button>,
          <Button key="refresh" icon={<LedgerIcon name="refresh" />} onClick={fetchAllData}>刷新</Button>,
        ]}
      />

      {/* 周节奏条（§4.2 顶部）：本周哪天在推、哪天停摆 */}
      <WeekRhythm days={weekSummary?.daily_updates || []} selected={changeDate} onSelect={setChangeDate} />

      <div className="week-split">
        <div style={{ minWidth: 0 }}>
          {/* ① 主决策区：本周必须解决的那一件 + 同级待解决窄栏 */}
          <div className="section-title">
            本周必须解决
            <span className="section-title-sub">风险 / 逾期 / 临期 / 落后进度，按严重度排序</span>
          </div>
          <DecisionCard
            item={needAction[0]}
            peers={needAction.slice(1)}
            onOpen={canQuickUpdate ? openQuickEdit : undefined}
            onDetail={(p) => navigate(`/projects?focus=${p.id}`)}
          />

          {/* ② 今日变更时间轴：旧值 → 新值 */}
          <div className="section-title">
            {changeDate ? `${changeDate.slice(5)} 变更` : '今日变更'}
            <span className="section-title-sub">
              {changesError
                ? `没能加载：${changesError}`
                : `来自审计留痕 · 共 ${todayChanges.length} 条${changeDate ? ' · 点节奏条上的今天回到今日' : ''}`}
            </span>
          </div>
          <ChangeTimeline
            emptyText={changeDate ? '这一天没有数据变更' : '今天还没有数据变更'}
            items={todayChanges.slice(0, 20)}
            onOpen={(c) => navigate(`/projects?focus=${c.record_id}`)}
          />

          {/* ③ 下周日程：横向 7 天 */}
          <div className="section-title">
            未来 7 天到期
            <span className="section-title-sub">按到期日排布，空日置灰</span>
          </div>
          <WeekCalendar
            start={dayjs().format('YYYY-MM-DD')}
            items={weekProjects.filter((p) => p.due_date && p.status !== '完成')}
            onOpen={(p) => navigate(`/projects?focus=${p.id}`)}
          />
        </div>

        {/* 右栏：本周计量 + 未闭环清单 */}
        <aside style={{ minWidth: 0 }}>
          <div className="section-title">本周计量</div>
          <div className="wk-meter">
            {meters.map((m) => (
              <div className="wk-meter-row" key={m.label}>
                <span className="wk-meter-k">{m.label}</span>
                <span>
                  <span className="wk-meter-v" style={{ color: m.color }}>{m.value}</span>
                  <span className="wk-meter-u">{m.unit}</span>
                </span>
              </div>
            ))}
          </div>

          <div className="wk-open">
            <div className="wk-open-title">未闭环 · 超 3 天未更新 {notUpdatedShow.length}</div>
            {notUpdatedShow.length === 0 ? (
              <div className="wk-open-empty">所有项目近期都有更新</div>
            ) : notUpdatedShow.slice(0, 10).map((p) => (
              <button type="button" className="wk-open-row" key={p.id}
                onClick={() => (canQuickUpdate ? openQuickEdit(p) : navigate(`/projects?focus=${p.id}`))}>
                <span className="wk-open-n">{p.name}</span>
                <span className="wk-open-d">{p.days_since_update} 天</span>
              </button>
            ))}
          </div>
        </aside>
      </div>

      {/* 下周重点：在项目推进页标记的工作，单独一段 */}
      {nextWeekProjects.length > 0 && (
        <>
          <div className="section-title">
            下周重点
            <span className="section-title-sub">在重点工作页标记为「下周重点」的工作 · {nextWeekProjects.length} 项</span>
          </div>
          {sectionGrid(nextWeekProjects)}
        </>
      )}

      <div style={{ marginTop: 16 }}>
        <Collapse
          ghost
          items={[
            {
              key: 'steady',
              label: <span>其他进行中 <span className="subtle-text" style={{ fontSize: 13, marginLeft: 6 }}>{steady.length}</span></span>,
              children: steady.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="无" /> : sectionGrid(steady),
            },
          ]}
        />
      </div>

      <PanelModal
        title={quickEditItem ? `每日更新：${quickEditItem.name}` : '每日更新'}
        open={quickEditVisible}
        onClose={() => { setQuickEditVisible(false); setQuickEditItem(null); setQuickProgress(''); }}
        width={480}
        extra={<Button type="primary" onClick={() => handleQuickUpdate()} loading={isSubmitting}>保存</Button>}
      >
        {quickEditItem && (
          <div>
            <div style={{ marginBottom: 16, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <Tag color={getStatusStyle(quickEditItem.status).tag}>{quickEditItem.status}</Tag>
              {quickEditItem.Department?.name && <Tag>{quickEditItem.Department.name}</Tag>}
              <span className="subtle-text">{quickEditItem.owner_name}</span>
            </div>
            <div style={{ marginBottom: 16 }}>
              <Progress percent={quickEditItem.progress_pct} strokeColor={getProgressColor(quickEditItem.progress_pct)} />
            </div>
            <div style={{ marginBottom: 8, fontWeight: 600, fontSize: 14.5 }}>今日进展</div>
            <Input.TextArea rows={4} value={quickProgress} onChange={(e) => setQuickProgress(e.target.value)} placeholder="只填新增内容，保存后自动带上今天的日期标记追加到最前..." />
            {quickEditItem.weekly_progress ? (
              <div style={{ marginTop: 12 }}>
                <div style={{ marginBottom: 6, fontSize: 11.5, color: 'var(--faint)' }}>已有进展记录（只读）</div>
                <div style={{ maxHeight: 140, overflowY: 'auto', whiteSpace: 'pre-wrap', fontSize: 13, color: 'var(--dim)', background: 'var(--sunk)', padding: '8px 10px' }}>
                  {quickEditItem.weekly_progress}
                </div>
              </div>
            ) : null}
            <div style={{ marginTop: 16, background: 'var(--sunk)', borderRadius: 0, padding: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <Checkbox checked={quickSyncMonthly} onChange={(e) => setQuickSyncMonthly(e.target.checked)} />
                <span style={{ fontSize: 14.5, color: 'var(--ink)' }}>同步进展到本月月度任务</span>
                <Tooltip title="开启后，本次进展将追加到该项目关联的月度任务「实际完成情况」中"><LedgerIcon name="help" style={{ color: 'var(--faint)', cursor: 'help' }} /></Tooltip>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Checkbox checked={quickSyncAchievement} onChange={(e) => setQuickSyncAchievement(e.target.checked)} />
                <span style={{ fontSize: 14.5, color: 'var(--ink)' }}>同步进展到本季季度成果</span>
                <Tooltip title="开启后，本次进展将追加到该项目关联的季度成果「成果描述」中"><LedgerIcon name="help" style={{ color: 'var(--faint)', cursor: 'help' }} /></Tooltip>
              </div>
            </div>
          </div>
        )}
      </PanelModal>
    </div>
  );
}

export default WeekPage;
