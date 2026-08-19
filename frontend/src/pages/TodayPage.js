import React, { useEffect, useState } from 'react';
import { Card, Row, Col, Button, Tag, Progress, Spin, Empty, Input, message, Badge } from 'antd';
import PanelModal from '../components/ui/PanelModal';
import { ClockCircleOutlined, AlertOutlined, ExclamationCircleOutlined, EditOutlined, WarningOutlined, FormOutlined } from '@ant-design/icons';
import { api, useAuth } from '../hooks/useAuth';
import dayjs from 'dayjs';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import { getStatusStyle, getProgressColor, projectBarTone } from '../utils/constants';
import { STATUS_COLORS } from '../utils/constants';

function TodayPage() {
  const { isAdmin, user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [todayChanges, setTodayChanges] = useState([]);
  const [staleProjects, setStaleProjects] = useState([]);
  const [projects, setProjects] = useState([]);
  const [quickEditVisible, setQuickEditVisible] = useState(false);
  const [quickEditItem, setQuickEditItem] = useState(null);
  const [quickProgress, setQuickProgress] = useState('');

  const today = dayjs().format('YYYY年M月D日 dddd');

  useEffect(() => { fetchAllData(); }, []);

  const fetchAllData = async () => {
    setLoading(true);
    try {
      const [changesRes, staleRes, projectsRes] = await Promise.all([
        api.get('/dashboard/today-changes'),
        api.get('/projects/stale', { params: { days: 3 } }),
        api.get('/projects', { params: { sort: 'priority' } }),
      ]);
      if (changesRes.code === 0) setTodayChanges(changesRes.data);
      if (staleRes.code === 0) setStaleProjects(staleRes.data);
      if (projectsRes.code === 0) setProjects(projectsRes.data);
    } catch (err) {
      message.error('加载今日数据失败');
    } finally {
      setLoading(false);
    }
  };

  // 快速更新
  const handleQuickUpdate = async () => {
    if (!quickEditItem || !quickProgress.trim()) return;
    try {
      await api.put(`/projects/${quickEditItem.id}/quick-update`, { weekly_progress: quickProgress, updated_at: quickEditItem.updated_at });
      message.success('更新成功');
      setQuickEditVisible(false);
      setQuickEditItem(null);
      setQuickProgress('');
      fetchAllData();
    } catch (err) {
      message.error(err?.message || '更新失败');
    }
  };

  // 未完成项目 = 表的主体；今天更没更 = 今日变更里 table_name=projects 的 record_id 集合
  const openProjects = projects.filter((p) => p.status !== '完成');
  // 只算「当前还在列表里」的项目：今天新建又删掉的（回归测试、误录撤销）不该算进
  // 「今日已更新 N 个」，否则副标题说 4 个、表里却一行红点都没有，读的人以为表坏了。
  const liveIds = new Set((projects || []).map((p) => p.id));
  const updatedTodayIds = new Set((todayChanges || [])
    .filter((c) => c.table_name === 'projects' && liveIds.has(c.record_id)).map((c) => c.record_id));
  const changeByProject = new Map();
  (todayChanges || []).forEach((c) => { if (c.table_name === 'projects' && !changeByProject.has(c.record_id)) changeByProject.set(c.record_id, c); });

  // 今日到期项目
  const todayDueProjects = projects.filter(p => {
    if (!p.due_date || p.status === '完成') return false;
    return dayjs().diff(dayjs(p.due_date), 'days') >= 0 && dayjs().diff(dayjs(p.due_date), 'days') <= 0;
  });

  // 长期未更新项目 — 分级：7天/10天/14天/14天以上
  const getStaleLevel = (days) => {
    if (days >= 14) return { label: `${days} 天未更新`, level: 'critical', color: 'var(--down)', bg: 'var(--downWash)' };
    if (days >= 10) return { label: `${days} 天未更新`, level: 'warning', color: 'var(--downSoft)', bg: 'var(--downWash)' };
    if (days >= 7) return { label: `${days} 天未更新`, level: 'caution', color: 'var(--downSoft)', bg: 'var(--downWash)' };
    return { label: `${days} 天未更新`, level: 'notice', color: 'var(--dim)', bg: 'var(--sunk)' };
  };

  // 今日变化渲染
  if (loading) return <div style={{ textAlign: 'center', padding: 80 }}><Spin size="large" /></div>;

  return (
    <div className="app-page">
      <PageHeader help="today"
        title="今日更新"
        subtitle={`${today} · 日更新节奏 · 快速录入与提醒`}
        extra={[
          <Button key="refresh" onClick={fetchAllData}>刷新</Button>,
        ]}
      />

      {/* 今日提醒摘要 */}
      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        <Col xs={12} sm={6}>
          <Card className="surface-card hover-lift" styles={{ body: { padding: 16 } }}>
            <div className="metric-label">今日到期</div>
            <div className="metric-value" style={{ color: todayDueProjects.length > 0 ? 'var(--down)' : 'var(--dim)' }}>{todayDueProjects.length}</div>
            <div className="subtle-text" style={{ fontSize: 11.5 }}>{todayDueProjects.length > 0 ? '需关注' : '无到期'}</div>
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card className="surface-card hover-lift" styles={{ body: { padding: 16 } }}>
            <div className="metric-label">风险项目</div>
            <div className="metric-value" style={{ color: projects.filter(p => p.is_risk).length > 0 ? 'var(--down)' : 'var(--dim)' }}>{projects.filter(p => p.is_risk).length}</div>
            <div className="subtle-text" style={{ fontSize: 11.5 }}>{projects.filter(p => p.is_risk).length > 0 ? '需关注' : '无风险'}</div>
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card className="surface-card hover-lift" styles={{ body: { padding: 16 } }}>
            <div className="metric-label">待更新</div>
            <div className="metric-value" style={{ color: staleProjects.length > 0 ? 'var(--downSoft)' : 'var(--dim)' }}>{staleProjects.length}</div>
            <div className="subtle-text" style={{ fontSize: 11.5 }}>超3天未更新</div>
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card className="surface-card hover-lift" styles={{ body: { padding: 16 } }}>
            <div className="metric-label">数据变更</div>
            <div className="metric-value" style={{ color: updatedTodayIds.size ? 'var(--up)' : 'var(--dim)' }}>{updatedTodayIds.size}</div>
            <div className="subtle-text" style={{ fontSize: 11.5 }}>个项目今日已更新</div>
          </Card>
        </Col>
      </Row>

      {/* 一张表说清今天：每个未完成项目今天更没更、距上次多久、直接操作。
          此前"操作记录"单独占一栏、大多数时候是空的；今天有没有更新本来就该写在项目那一行上。 */}
      <div className="section-title">
        今日项目更新表
        <span className="section-title-sub">未完成项目 {openProjects.length} 个 · 今日已更新 {updatedTodayIds.size} 个 · 超 3 天未更新 {staleProjects.length} 个</span>
      </div>
      <div className="dl dl-today">
        <div className="dl-head">
          <span>项目 / 今日改了什么</span><span>负责人</span><span>状态</span><span>进度</span>
          <span style={{ textAlign: 'right' }}>%</span><span style={{ textAlign: 'right' }}>距上次更新</span><span />
        </div>
        {openProjects.length === 0 ? <div className="dl-empty">没有进行中的项目</div> : openProjects.map((p) => {
          const updatedToday = updatedTodayIds.has(p.id);
          const days = p.days_since_update ?? (p.updated_at ? dayjs().startOf('day').diff(dayjs(p.updated_at).startOf('day'), 'days') : null);
          const sl = days == null ? null : getStaleLevel(days);
          const change = changeByProject.get(p.id);
          return (
            <div className="dl-row" key={p.id}>
              <span className="dl-name" title={p.name}>
                {/* 「今天已更新」做成名字前的一个红点，不再单占一列——那一列 12 行有 10 行是「—」 */}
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
                {isAdmin && (
                  <button type="button" onClick={() => { setQuickEditItem(p); setQuickProgress(p.weekly_progress || ''); setQuickEditVisible(true); }}>
                    {updatedToday ? '再更新' : '更新'}
                  </button>
                )}
              </span>
              {/* 副行：今天到底改了什么。没改过的行明说「今天还没更新」——
                  这比整行刷成绿底有用得多：读的人要的是"该找谁补什么"，不是一屏色块。 */}
              <span className={change?.diffs?.length ? 'dl-sub' : 'dl-sub dl-sub-none'}>
                {change?.diffs?.length
                  ? change.diffs.map((d) => d.longText ? `${d.label}已更新` : `${d.label} ${d.from}→${d.to}`).join(' · ')
                  : (updatedToday ? '今天有更新记录' : '今天还没更新')}
              </span>
            </div>
          );
        })}
      </div>

      {todayDueProjects.length > 0 && (
        <>
          <div className="section-title">今日到期<span className="section-title-sub">来源于项目截止日期</span></div>
          <div className="dl dl-today">
            {todayDueProjects.map((p) => (
              <div className="dl-row" key={p.id}>
                <span className="dl-name">{p.name}</span>
                <span className="dl-owner">{p.owner_name || '—'}</span>
                <span className="dl-mark" style={{ color: 'var(--down)' }}>今日到期</span>
                <span /><span /><span /><span /><span />
              </div>
            ))}
          </div>
        </>
      )}

      <PanelModal
        title={quickEditItem ? `快速更新：${quickEditItem.name}` : '快速更新'}
        open={quickEditVisible}
        onClose={() => { setQuickEditVisible(false); setQuickEditItem(null); setQuickProgress(''); }}
        width={480}
        extra={<Button type="primary" onClick={handleQuickUpdate}>保存</Button>}
      >
        {quickEditItem && (
          <div>
            <div style={{ marginBottom: 16, display: 'flex', gap: 8 }}>
              <Tag color={getStatusStyle(quickEditItem.status).tag}>{quickEditItem.status}</Tag>
              <Tag>{quickEditItem.Department?.name}</Tag>
              <span className="subtle-text">{quickEditItem.owner_name}</span>
            </div>
            <div style={{ marginBottom: 16 }}>
              <Progress percent={quickEditItem.progress_pct} strokeColor={getProgressColor(quickEditItem.progress_pct)} />
            </div>
            <div style={{ marginBottom: 8, fontWeight: 600, fontSize: 14.5 }}>本周进展 <span className="subtle-text" style={{ fontWeight: 400, fontSize: 11.5 }}>（在项目推进页统一维护）</span></div>
            <Input.TextArea
              rows={4}
              value={quickProgress}
              onChange={(e) => setQuickProgress(e.target.value)}
              placeholder="输入本周进展..."
            />
          </div>
        )}
      </PanelModal>
    </div>
  );
}

export default TodayPage;
