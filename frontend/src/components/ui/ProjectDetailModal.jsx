import { fmtAmount } from '../../utils/format';
import React, { useEffect, useRef, useState } from 'react';
import { Button, Card, Modal, Tabs, Tag, Tooltip, message } from 'antd';
import dayjs from 'dayjs';
import PanelModal from './PanelModal';
import SurfaceModal from './SurfaceModal';
import LedgerIcon from './LedgerIcon';
import MoreMenu from './MoreMenu';
import AskButton from '../ai/AskButton';
import OpportunityPanel from './OpportunityPanel';
import ProjectHealthCard, { useProjectHealthCheck } from './ProjectHealthCard';
import { api } from '../../hooks/useAuth';
import { probeCompassStatus } from '../../services/compassApi';
import { fetchAIAnalyze } from '../../services/aiService';
import { getStatusStyle, notifyFetchError, projectBarTone } from '../../utils/constants';
import { isContinuous, goalPctOf, goalPeriodOf, operatingStatusOf, operatingToneOf, managementSummary } from '../../utils/projectManagement';
import { freshText, dueShort, dueTip, isOverdue, timeProgressOf, pctOf, daySegment } from '../../utils/projectTime';

/**
 * 项目详情弹层（2026-10 界面改版，方案 demo B；从 ProjectPage 抽出，重点工作 / 今日更新两页共用）
 * ------------------------------------------------------------------
 *   头部：名称 + 状态点；副标「负责人 · 部门 · 到期 MM/DD · N 天前更新」
 *   页签：概览 / 风险与行动 / 商机 / 更新记录（原「更新日历」改为按天分组的时间线）
 *   概览：进度 / 时间进度 / 落后(pp) / 缺口贡献 四格 + 本周进展等正文 + AI 体检卡
 *   页脚：左「编辑」；右「···」（重新体检 / 搜商机 / 方向验证 / 删除，删除排最后）+ 主按钮「今日更新」
 *
 * 所有异步回调落地前都要核对「当前打开的还是不是这个项目」：搜商机要 20–40 秒，
 * 期间换了项目，结果不能串进新项目里。
 */
const TAB_KEYS = ['overview', 'ra', 'market', 'logs'];
const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

// 方向验证只对「探索/拓新」类项目开放：罗盘回答"要不要进这个市场"，对已在执行的合作只会给宏观读数
const canVerifyDirection = (r) => !!r && ['新客拓展', '其他'].includes(r.type) && r.status !== '完成';

function LogGoal({ log }) {
  let snapshot;
  try { snapshot = typeof log.cycle_goal_snapshot === 'string' ? JSON.parse(log.cycle_goal_snapshot) : log.cycle_goal_snapshot; } catch (e) { return null; }
  const g = snapshot?.goal;
  return g ? <span className="pd-tl-pct" style={{ fontVariantNumeric: 'tabular-nums' }}>{snapshot.year} {snapshot.quarter} · {g.metric_name} {fmtAmount(g.actual_value)} / {fmtAmount(g.target_value)} {g.unit}</span> : null;
}

function LogTimeline({ logs }) {
  if (!logs.length) return <div className="pd-ra-empty">还没有更新记录。用「今日更新」写进展后，这里按天列出。</div>;
  const days = [];
  const idx = new Map();
  logs.forEach((l) => {
    const k = String(l.update_date || (l.created_at || '').slice(0, 10));
    if (!idx.has(k)) { idx.set(k, days.length); days.push({ day: k, items: [] }); }
    days[idx.get(k)].items.push(l);
  });
  days.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
  return (
    <div className="pd-tl">
      {days.map((d) => {
        const dj = dayjs(d.day);
        return (
          <section className="pd-tl-day" key={d.day}>
            <h4 className="pd-tl-h">
              <b>{dj.isValid() ? dj.format('MM/DD') : d.day}</b>
              <span>{dj.isValid() ? WD[dj.day()] : ''}</span>
              <em>{d.items.length} 次</em>
            </h4>
            {d.items.slice().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))).map((log) => (
              <div className="pd-tl-item" key={log.id}>
                <div className="pd-tl-meta">
                  <span className="pd-tl-time">{log.created_at ? dayjs(log.created_at).format('HH:mm') : ''}</span>
                  {log.status && <span className="pd-status-sm"><i style={{ background: getStatusStyle(log.status).dot }} />{log.status}</span>}
                  {log.progress_pct != null && log.management_mode !== 'continuous' && <span className="pd-tl-pct" style={{ fontVariantNumeric: 'tabular-nums' }}>历史进度 {log.progress_pct}%</span>}
                  <LogGoal log={log} />
                </div>
                {log.progress_content && <div className="pd-tl-body">{daySegment(log.progress_content, log.update_date || d.day)}</div>}
                {log.risk_desc && <div className="pd-tl-risk">风险：{log.risk_desc}</div>}
                {log.next_action && <div className="pd-tl-next">下一步：{log.next_action}</div>}
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}

export default function ProjectDetailModal({
  open, record, onClose, onEdit, onToday, onDelete,
  canUpdate = false, canDelete = false, canQuickUpdate = false, canUseAi = false, canAdoptOpp = false,
}) {
  const pid = record?.id ?? null;
  const [tab, setTab] = useState('overview');
  const [cycleGoals, setCycleGoals] = useState([]);
  const [goalsError, setGoalsError] = useState(false);
  const [updateLogs, setUpdateLogs] = useState([]);
  const [projRisks, setProjRisks] = useState([]);
  const [projActions, setProjActions] = useState([]);
  const [raLoading, setRaLoading] = useState(false);
  // 风险 / 行动项各自的读取失败：吞错会把「没权限 / 服务出错」渲染成「没有登记风险」
  const [raError, setRaError] = useState({ risks: null, actions: null });
  const [oppRows, setOppRows] = useState([]);
  const [radarLoading, setRadarLoading] = useState(false);
  const [oppSearchingPid, setOppSearchingPid] = useState(null);
  const [oppLastRun, setOppLastRun] = useState(null);
  const [oppStatusInfo, setOppStatusInfo] = useState(null);
  const [oppBusyId, setOppBusyId] = useState(null);
  const [compassUrl, setCompassUrl] = useState(null);
  const [compassStatus, setCompassStatus] = useState(null);
  const [scanTask, setScanTask] = useState(null);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState(null);
  const [aiDiagnosisLoading, setAiDiagnosisLoading] = useState(false);
  const [aiDiagnosis, setAiDiagnosis] = useState(null);
  const [aiDiagnosisVisible, setAiDiagnosisVisible] = useState(false);
  const activeRef = useRef(null);
  activeRef.current = open ? pid : null;
  const isActive = (id) => id != null && activeRef.current === id;
  const health = useProjectHealthCheck(open ? pid : null, open && canUseAi && pid != null);

  // 商机罗盘轮询句柄：收进 ref，开新轮询前先清旧的，换项目 / 关弹层 / 卸载时统一清
  const scanTimerRef = useRef(null);
  const stopScanPolling = () => {
    if (scanTimerRef.current) { clearInterval(scanTimerRef.current); scanTimerRef.current = null; }
  };
  useEffect(() => stopScanPolling, []);

  // 全局配置延迟到首次打开详情时读一次（避免未打开弹层就在后台打外部探测）
  const integrationsLoadedRef = useRef(false);
  const [compassProbing, setCompassProbing] = useState(false);
  useEffect(() => {
    if (!open || integrationsLoadedRef.current) return;
    integrationsLoadedRef.current = true;
    api.get('/config/integrations').then((r) => { if (r.code === 0) setCompassUrl(r.data?.compass_url || null); }).catch(() => {});
    api.get('/compass/status').then((r) => { if (r.code === 0) setCompassStatus(r.data); }).catch(() => {});
  }, [open]);
  const recheckCompass = async () => {
    setCompassProbing(true);
    try {
      const r = await probeCompassStatus({ force: true });
      if (r.code === 0) setCompassStatus(r.data);
    } catch (e) { /* 静默 */ } finally { setCompassProbing(false); }
  };
  useEffect(() => {
    if (!canUseAi) return;
    api.get('/opportunities/status').then((r) => { if (r.code === 0) setOppStatusInfo(r.data); }).catch(() => {});
  }, [canUseAi]);

  const loadGoals = async (id) => {
    setGoalsError(false);
    try { const res = await api.get(`/projects/${id}/cycle-goals`); if (isActive(id)) setCycleGoals(res.code === 0 && Array.isArray(res.data) ? res.data : []); }
    catch (e) { if (isActive(id)) setGoalsError(true); }
  };

  const loadLogs = async (id) => {
    try {
      const res = await api.get(`/projects/${id}/update-logs`);
      if (res.code === 0 && isActive(id)) setUpdateLogs(Array.isArray(res.data) ? res.data : []);
    } catch (e) { /* 读不到：更新记录页签显示空态 */ }
  };
  const loadRisksAndActions = async (id) => {
    setRaLoading(true);
    setProjRisks([]); setProjActions([]);
    setRaError({ risks: null, actions: null });
    const pick = (d) => (Array.isArray(d) ? d : (d?.list || d?.rows || []));
    const why = (e) => (Number(e?.code ?? e?.status) === 403 || /权限|forbidden/i.test(String(e?.message || ''))
      ? '当前账号没有查看权限' : '没能加载');
    const errs = { risks: null, actions: null };
    await Promise.all([
      api.get(`/risk-register?project_id=${id}&pageSize=50`)
        .then((r) => { if (r.code === 0) { if (isActive(id)) setProjRisks(pick(r.data)); } else errs.risks = r.message || '没能加载'; })
        .catch((e) => { errs.risks = why(e); }),
      api.get(`/action-items?source_type=project&source_id=${id}&pageSize=50`)
        .then((r) => { if (r.code === 0) { if (isActive(id)) setProjActions(pick(r.data)); } else errs.actions = r.message || '没能加载'; })
        .catch((e) => { errs.actions = why(e); }),
    ]);
    if (!isActive(id)) return;
    setRaError(errs);
    setRaLoading(false);
  };
  const loadOpportunities = async (id) => {
    setOppRows([]); setOppLastRun(null); setRadarLoading(true);
    try {
      const r = await api.get(`/projects/${id}/opportunities`);
      if (r.code === 0 && isActive(id)) setOppRows(Array.isArray(r.data) ? r.data : []);
    } catch (e) { /* 无 ai.use 或读不到：页签显示空态即可 */ }
    if (isActive(id)) setRadarLoading(false);
  };
  const loadMarketScan = async (id) => {
    setScanTask(null); setScanError(null);
    try {
      const r = await api.get(`/projects/${id}/market-scan`);
      if (r.code === 0 && isActive(id)) setScanTask(r.data?.never_scanned ? null : (r.data?.task || null));
    } catch (e) { /* 外部依赖，读不到不影响其它页签 */ }
  };

  // 换项目：清掉上一个项目的轮询与残留数据，重新拉取
  useEffect(() => {
    stopScanPolling();
    if (!open || pid == null) return;
    setTab('overview');
    setUpdateLogs([]);
    setCycleGoals([]);
    if (isContinuous(record)) loadGoals(pid);
    loadLogs(pid);
    loadRisksAndActions(pid);
    loadMarketScan(pid);
    if (canUseAi) loadOpportunities(pid); else { setOppRows([]); setRadarLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pid]);
  // 同一个项目保存了一次更新（updated_at 变了）：只补拉更新记录
  const lastStamp = useRef(null);
  useEffect(() => {
    if (!open || pid == null) { lastStamp.current = null; return; }
    const stamp = `${pid}:${record?.updated_at || ''}`;
    if (lastStamp.current && lastStamp.current !== stamp && lastStamp.current.startsWith(`${pid}:`)) { loadLogs(pid); if (isContinuous(record)) loadGoals(pid); }
    lastStamp.current = stamp;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pid, record?.updated_at]);

  const oppSearching = oppSearchingPid != null && oppSearchingPid === pid;
  const searchOpportunities = async () => {
    if (pid == null || oppSearching) return;
    const id = pid;
    const pname = record?.name;
    setOppSearchingPid(id);
    try {
      const r = await api.post(`/projects/${id}/opportunities/search`, {});
      if (r.code === 0) {
        const stillHere = isActive(id);
        if (stillHere) { setOppLastRun(r.data); setOppRows(Array.isArray(r.data?.rows) ? r.data.rows : []); }
        message.success(`${stillHere ? '' : `「${pname}」`}搜到 ${r.data?.created ?? 0} 条新商机${r.data?.skipped ? `，${r.data.skipped} 条重复已合并` : ''}`);
      } else {
        message.error(r.message || '搜索失败');
      }
    } catch (e) {
      // 超时 / 断连时后端多半已经跑完并落库：重拉列表把结果亮出来
      const timedOut = e?.__kind === 'timeout' || /timeout|超时|Network/i.test(String(e?.message || ''));
      if (timedOut && isActive(id)) {
        message.warning('搜索响应超时，正在重新读取结果…');
        await loadOpportunities(id);
      } else {
        notifyFetchError(e, '搜索失败');
      }
    }
    setOppSearchingPid((cur) => (cur === id ? null : cur));
  };
  const updateOpportunity = async (row, payload) => {
    setOppBusyId(row.id);
    try {
      const r = await api.patch(`/opportunities/${row.id}`, payload);
      if (r.code === 0) {
        setOppRows((prev) => prev.map((x) => (x.id === row.id ? { ...x, ...r.data } : x)));
        if (payload.status === 'adopted') { message.success('已生成行动项，见「风险与行动」'); if (activeRef.current != null) loadRisksAndActions(activeRef.current); }
        else message.success('已忽略，原因已记录');
      } else {
        message.error(r.message || '更新失败');
      }
    } catch (e) {
      notifyFetchError(e, '更新失败');
    }
    setOppBusyId(null);
  };

  const startMarketScan = async () => {
    if (pid == null) return;
    setScanLoading(true); setScanError(null);
    try {
      const r = await api.post(`/projects/${pid}/market-scan`, {});
      if (r.code === 0) {
        setScanTask(r.data?.task || null);
        message.success('已提交到商机罗盘，扫描需要一到几分钟，可稍后回来看');
        stopScanPolling();
        let n = 0;
        const scanPid = pid;
        scanTimerRef.current = setInterval(async () => {
          n += 1;
          try {
            const g = await api.get(`/projects/${scanPid}/market-scan`);
            const t = g.data?.task;
            if (!isActive(scanPid)) { stopScanPolling(); return; }
            if (t) setScanTask(t);
            const finished = t && ['succeeded', 'completed', 'failed', 'cancelled'].includes(t.status);
            if (finished || n >= 20) stopScanPolling();
          } catch (e) { stopScanPolling(); }
        }, 10000);
      } else {
        setScanError(r.message || '发起失败');
      }
    } catch (e) {
      setScanError(e?.message || '发起失败');
    }
    setScanLoading(false);
  };

  const handleCompass = async () => {
    if (!compassUrl || !record) return;
    const hypothesis = [record.goal, record.name].filter(Boolean)[0] || record.name;
    try {
      await navigator.clipboard.writeText(hypothesis);
      message.success('业务假设已复制，在罗盘里粘贴即可开始推演');
    } catch (e) {
      message.info('请在罗盘里手动填写业务假设');
    }
    window.open(compassUrl, '_blank', 'noopener');
  };

  // 体检接口没上线时的退路：旧的「AI 诊断」（只读建议）
  const handleAiDiagnosis = async () => {
    if (!record) return;
    setAiDiagnosisLoading(true);
    try {
      const res = await fetchAIAnalyze({ actionKey: 'diagnose_project', currentPage: 'project_detail', currentObject: { projectId: record.id } });
      if (res.code === 0) { setAiDiagnosis(res.data); setAiDiagnosisVisible(true); }
      else message.error(res.message || 'AI 诊断失败');
    } catch (err) {
      notifyFetchError(err, 'AI 诊断失败');
    } finally {
      setAiDiagnosisLoading(false);
    }
  };

  const confirmDelete = () => {
    if (!record) return;
    Modal.confirm({
      title: `删除「${record.name}」？`,
      content: '删除后 8 秒内可以撤销。',
      okText: '删除', okType: 'danger', cancelText: '取消',
      onOk: () => { if (onDelete) onDelete(record); },
    });
  };

  const close = () => { stopScanPolling(); if (onClose) onClose(); };

  const r = record;
  const continuous = isContinuous(r);
  const pct = continuous ? goalPctOf(r) : pctOf(r);
  const goal = r?.cycle_goal;
  const period = goalPeriodOf(r);
  const tp = timeProgressOf(r);
  const done = r?.status === '完成';
  const gap = !done && tp != null ? Math.round(pct - tp) : null;
  const gapWan = health.data?.gap_contribution?.amount_wan;
  const gapNote = health.data?.gap_contribution?.note;
  const pendingOpps = oppRows.filter((x) => x.status === 'new' || x.status === 'seen').length;
  const raCount = projRisks.length + projActions.length;

  const subtitle = r ? [
    r.owner_name || '未指派',
    Array.isArray(r.members) && r.members.length ? `协作 ${r.members.map((m) => m.name).filter(Boolean).join('、')}` : null,
    r.Department?.name,
    continuous ? '持续运营 · 按周期复盘' : r.due_date ? `到期 ${dueShort(r.due_date)}` : '未设到期',
    r.updated_at ? `${freshText(r.updated_at)}更新` : null,
  ].filter(Boolean).join(' · ') : '';

  const menuItems = [
    { key: 'health', label: health.state === 'running' ? '体检中…' : '重新体检', hidden: !canUseAi || !health.available, disabled: health.state === 'running' || health.state === 'loading', onClick: () => { setTab('overview'); health.run(); } },
    { key: 'diag', label: aiDiagnosisLoading ? 'AI 诊断中…' : 'AI 诊断', hidden: !canUseAi || health.available, disabled: aiDiagnosisLoading, onClick: handleAiDiagnosis },
    { key: 'opps', label: oppSearching ? '搜商机中…' : '搜商机', hidden: !canUseAi, disabled: oppSearching, onClick: () => { setTab('market'); searchOpportunities(); } },
    { key: 'compass', label: '方向验证', hidden: !(compassUrl && canVerifyDirection(r)), onClick: handleCompass },
    { key: 'delete', label: '删除', danger: true, hidden: !canDelete, onClick: confirmDelete },
  ];

  const footer = r ? (
    <div className="pm-foot pd-foot">
      {canUpdate ? <Button className="ui-control" onClick={() => onEdit && onEdit(r)}>编辑</Button> : <span />}
      <div className="pd-foot-r">
        <MoreMenu items={menuItems} placement="topRight" label="更多操作" />
        {canQuickUpdate && r.status !== '完成' && (
          <Button type="primary" className="ui-control" onClick={() => onToday && onToday(r)}>今日更新</Button>
        )}
        {canQuickUpdate && r.status === '完成' && (
          <Button className="ui-control" onClick={() => onToday && onToday(r)}>今日更新</Button>
        )}
      </div>
    </div>
  ) : null;

  const title = r ? (
    <span className="pd-title">
      <span className="pd-title-n">{r.name}</span>
      <span className="pd-status-sm"><i style={{ background: continuous ? `var(--${operatingToneOf(r)})` : getStatusStyle(r.status).dot }} />{operatingStatusOf(r)}</span>
      <AskButton
        className="ask-btn-head"
        currentObject={r?.id ? { projectId: Number(r.id) } : undefined}
        context={`项目「${r.name}」，${managementSummary(r)}${!continuous && tp != null && !done ? `，时间进度 ${Math.round(tp)}%` : ''}${!continuous && r.due_date ? `，到期 ${dueShort(r.due_date)}` : ''}`}
      />
    </span>
  ) : '项目详情';

  const overview = r ? (
    <div className="pd-ov">
      {continuous ? <section className="op-detail-goal">
        <div className="op-goal-head"><h4>{period.year} {period.quarter} · 本季目标</h4><span>{operatingStatusOf(r)}</span></div>
        {goal ? <><p>{goal.metric_name}</p><div className="op-goal-value" style={{ fontVariantNumeric: 'tabular-nums' }}><b>{fmtAmount(goal.actual_value)}</b><span>/ {fmtAmount(goal.target_value)} {goal.unit}</span><em>{pct == null ? '—' : `${Math.round(pct)}%`}</em></div><div className="op-goal-track"><i style={{ width: `${Math.max(0, Math.min(100, pct || 0))}%`, background: `var(--${operatingToneOf(r)})` }} /></div><p className="op-checkpoint">{goal.checkpoint_value != null && goal.checkpoint_date ? `${dueShort(goal.checkpoint_date)} 检查点计划 ${fmtAmount(goal.checkpoint_value)} ${goal.unit || ''}` : '尚未设定阶段检查点，待明确评估标准'}</p></> : <p className="pd-none">尚未设置本季目标。请在编辑项目中明确业务指标或可验收的阶段任务。</p>}
        <details className="op-basis" open><summary>运营状态的判断依据</summary><p>{r.operating_status_reason || '缺少可验证的目标或检查点，暂不能认定为正常运营。'}</p><small>季度时间仅作周期参考；项目总体历史进度不参与此项判断。</small></details>
        <details className="op-history"><summary>历史周期目标 · {cycleGoals.length} 期</summary>{goalsError ? <p role="status">历史目标读取失败。<button type="button" className="link-btn" onClick={() => loadGoals(pid)}>重试</button></p> : cycleGoals.length ? cycleGoals.map((g) => <div className="op-history-row" style={{ fontVariantNumeric: 'tabular-nums' }} key={g.id || `${g.year}${g.quarter}`}><b>{g.year} {g.quarter}</b><span>{g.metric_name}</span><span>{fmtAmount(g.actual_value)} / {fmtAmount(g.target_value)} {g.unit}</span></div>) : <p>暂无历史周期目标。季度结束后结果保留，新周期另建目标。</p>}</details>
        {r.progress_pct != null && <small className="op-historical-pct">历史总体进度 {r.progress_pct}% · 原记录保留，仅供追溯</small>}
      </section> : <><div className="pd-kv">
        <div><div className="pd-k">进度</div><div className="pd-v">{pct}%</div></div>
        <div><div className="pd-k">时间进度</div><div className="pd-v">{tp != null && !done ? `${Math.round(tp)}%` : '—'}</div></div>
        <div>
          <div className="pd-k">{gap != null && gap > 0 ? '领先' : '落后'}</div>
          <div className="pd-v" style={{ color: gap == null || gap === 0 ? 'var(--ink)' : gap < 0 ? 'var(--down)' : 'var(--up)' }}>
            {gap == null ? '—' : gap === 0 ? '0pp' : gap < 0 ? `−${-gap}pp` : `+${gap}pp`}
          </div>
        </div>
        <div>
          <div className="pd-k">缺口贡献</div>
          <Tooltip title={gapWan != null ? (gapNote || '对本部门季度预测缺口的估算') : (health.available ? '运行 AI 体检后估算' : '暂无估算')}>
            <div className="pd-v pd-v-tip" tabIndex={0}>{gapWan != null && Number.isFinite(Number(gapWan)) ? `≈ ${Number(gapWan).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} 万` : '—'}</div>
          </Tooltip>
        </div>
      </div>
      <div className="pd-bar">
        <i style={{ width: `${pct}%`, background: `var(--${projectBarTone(r)})` }} />
        {tp != null && tp > 0 && tp < 100 && !done ? <u style={{ left: `${tp}%` }} /> : null}
      </div>

      </>}
      {((!continuous && r.severe_warning) || r.decision_needed || isOverdue(r) || r.carried_over) && (
        <div className="pd-flags">
          {isOverdue(r) && <span className="pd-flag pd-flag-down">{dueTip(r)}</span>}
          {!continuous && r.severe_warning && <span className="pd-flag pd-flag-down">严重预警</span>}
          {r.decision_needed && <span className="pd-flag pd-flag-soft">需决策</span>}
          {r.carried_over && <span className="pd-flag pd-flag-mute">承接自 {r.year} {r.quarter}</span>}
        </div>
      )}

      <div className="pd-sec">
        <h4>本周进展{r.updated_at && <em>{freshText(r.updated_at)}</em>}</h4>
        <p className={r.weekly_progress ? '' : 'pd-none'}>{r.weekly_progress || '尚无进展记录'}</p>
      </div>
      {(r.next_action || r.block_reason) && (
        <div className="pd-sec">
          <h4>{r.next_action ? '下一步' : '待解决'}{r.action_due_date && <em>截止 {dueShort(r.action_due_date)}</em>}</h4>
          <p>{r.next_action || r.block_reason}</p>
        </div>
      )}
      {r.risk_desc && (
        <div className="pd-sec pd-sec-risk">
          <h4>风险与问题</h4>
          <p>{r.risk_desc}</p>
        </div>
      )}

      <ProjectHealthCard health={health} canRun={canUseAi} canAdopt={canAdoptOpp}
        onActionCreated={() => { if (pid != null) loadRisksAndActions(pid); }} />

      <div className="pd-sec">
        <h4>工作目标</h4>
        <p className={r.goal ? '' : 'pd-none'}>{r.goal || '未填写'}</p>
      </div>
      {r.next_week_focus && (
        <div className="pd-sec">
          <h4>下周重点</h4>
          <p>{r.next_week_focus}</p>
        </div>
      )}
      <div className="pd-facts">
        <span>管理模式<b>{continuous ? '持续运营' : '一次性交付'}</b></span><span>类型<b>{r.type || '—'}</b></span>
        <span>优先级<b className={r.priority === '高' ? 'pd-pri-hi' : ''}>{r.priority || '中'}</b></span>
        <span>归属<b>{r.year} {r.quarter}</b></span>
      </div>
    </div>
  ) : null;

  const raTab = r ? (
    <div>
      {raLoading && <div className="pd-ra-empty">读取中…</div>}
      {!raLoading && (raError.risks || raError.actions) && (
        <div className="pd-ra-empty pd-ra-error" role="status">
          {raError.risks && <>风险登记{raError.risks}，不代表没有风险。<br /></>}
          {raError.actions && <>行动项{raError.actions}，不代表没有待办。<br /></>}
          <button type="button" className="link-btn" onClick={() => loadRisksAndActions(r.id)}>重新读取</button>
        </div>
      )}
      {!raLoading && !raError.risks && !raError.actions && projRisks.length === 0 && projActions.length === 0 && (
        <div className="pd-ra-empty">
          还没有登记风险，也没有待办行动项。<br />
          「今日更新」里写风险时勾选「同时登记到风险台账」，或把 AI 体检建议转成行动项，这里就会出现。
        </div>
      )}
      {projRisks.length > 0 && (
        <div className="pd-sec">
          <h4>风险登记 {projRisks.length} 条</h4>
          {projRisks.map((rk) => (
            <div className="pd-ra-item" key={`r${rk.id}`}>
              <div className="pd-ra-h">
                <span className="pd-ra-lv" style={{ color: rk.risk_level === 'high' ? 'var(--down)' : rk.risk_level === 'medium' ? 'var(--downSoftText)' : 'var(--faint)' }}>
                  {rk.risk_level === 'high' ? '高' : rk.risk_level === 'medium' ? '中' : '低'}
                </span>
                <b>{rk.title}</b>
                <span style={{ fontSize: 'var(--fs-6)', color: rk.status === 'closed' ? 'var(--faint)' : 'var(--down)' }}>
                  {rk.status === 'closed' ? '已关闭' : rk.status === 'mitigating' || rk.status === 'mitigated' ? '处置中' : '未处理'}
                </span>
              </div>
              {rk.description && <div className="pd-ra-desc">{rk.description}</div>}
              <div className="pd-ra-meta">
                {rk.detected_by === 'ai' ? 'AI 识别' : '人工登记'}
                {rk.created_at ? ` · ${dayjs(rk.created_at).fromNow()}` : ''}
                {rk.mitigation_plan ? ` · 处置：${rk.mitigation_plan}` : ''}
              </div>
            </div>
          ))}
        </div>
      )}
      {projActions.length > 0 && (
        <div className="pd-sec">
          <h4>行动项 {projActions.length} 条</h4>
          {projActions.map((ai) => (
            <div className="pd-ra-item" key={`a${ai.id}`}>
              <div className="pd-ra-h">
                <span className="pd-ra-lv" style={{ color: ai.priority === 'high' ? 'var(--down)' : ai.priority === 'medium' ? 'var(--downSoftText)' : 'var(--faint)' }}>
                  {ai.priority === 'high' ? '高' : ai.priority === 'medium' ? '中' : '低'}
                </span>
                <b>{ai.title}</b>
                <span style={{ fontSize: 'var(--fs-6)', color: ai.status === 'done' ? 'var(--up)' : 'var(--dim)' }}>
                  {ai.status === 'done' ? '已完成' : ai.status === 'doing' || ai.status === 'in_progress' ? '进行中' : '待开始'}
                </span>
              </div>
              {ai.description && <div className="pd-ra-desc">{ai.description}</div>}
              <div className="pd-ra-meta">
                {ai.owner_name || ai.Owner?.name || '未指派'}
                {ai.due_date ? ` · 截止 ${ai.due_date}` : ' · 无截止日'}
                {ai.created_by_ai ? ' · AI 建议' : ''}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  ) : null;

  // 分数越高越好：高分达成红，低分风险绿。条用图形档，数字用文字档（图形色不当文字色）
  const scoreFill = (v) => (v == null ? 'var(--mute)' : v >= 65 ? 'var(--up)' : v >= 45 ? 'var(--upSoft)' : 'var(--down)');
  const scoreColor = (v) => (v == null ? 'var(--faint)' : v >= 65 ? 'var(--up)' : v >= 45 ? 'var(--upSoftText)' : 'var(--down)');
  const marketTab = r ? (
    <div>
      <OpportunityPanel
        rows={oppRows} loading={radarLoading} searching={oppSearching} statusInfo={oppStatusInfo} lastRun={oppLastRun}
        canSearch={canUseAi} canAdopt={canAdoptOpp} busyId={oppBusyId}
        onSearch={searchOpportunities}
        onAdopt={(row) => updateOpportunity(row, { status: 'adopted' })}
        onIgnore={(row, reason) => updateOpportunity(row, { status: 'ignored', ignore_reason: reason })}
      />
      <details className="pd-collapse">
        <summary>方向验证（商机罗盘）</summary>
        <div className="pd-compass-intro">
          把这项工作的目标当作一句业务假设，交给<b>商机罗盘</b>去公开媒体、政策与公共数据、研究招聘与市场代理三类外部信息源做多源扫描，给出带出处的六维读数。
        </div>
        {compassStatus && !compassStatus.reachable && (
          <div className="pd-ra-empty pd-ra-left pd-ra-down" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <span>
              连不上商机罗盘（{compassStatus.url || '未配置地址'}）：{compassStatus.error || '未知原因'}
              {compassStatus.checked_at ? ` · ${compassStatus.cached ? "缓存于 " : "探测于 "}${dayjs(compassStatus.checked_at).format("HH:mm:ss")}` : ""}
            </span>
            <Button size="small" loading={compassProbing} onClick={recheckCompass} className="ui-control">重新探测</Button>
          </div>
        )}
        {compassStatus?.reachable && !compassStatus.has_credentials && (
          <div className="pd-ra-empty pd-ra-left">
            商机罗盘已连通（契约 {compassStatus.contract_version}），但还没有服务账号，请管理员配置后即可直接发起扫描。
            在此之前可以点下面的「打开罗盘」手动推演——业务假设会自动复制到剪贴板。
          </div>
        )}
        {compassStatus?.ready && !scanTask && (
          <div className="pd-ra-empty pd-ra-left">这项工作还没有做过市场验证。点下面「开始扫描」发起一次（会消耗罗盘的检索配额）。</div>
        )}
        {scanError && <div className="pd-ra-empty pd-ra-left pd-ra-down">{scanError}</div>}
        {scanTask && (() => {
          const a = scanTask.analysis || null;
          const running = !['completed', 'succeeded', 'failed', 'cancelled'].includes(scanTask.status);
          return (
            <div>
              {running && (
                <div className="pd-sec">
                  <h4>扫描进行中<em>{scanTask.stage || ''}</em></h4>
                  <div className="pd-bar"><i style={{ width: `${Math.min(100, Number(scanTask.progress) || 0)}%`, background: 'var(--upSoft)' }} /></div>
                  <div className="pd-scale"><b>{Math.round(Number(scanTask.progress) || 0)}%</b><span>扫描通常需要一到几分钟，可以先去做别的</span></div>
                </div>
              )}
              {scanTask.status === 'failed' && (
                <div className="pd-ra-empty pd-ra-left pd-ra-down">扫描失败：{scanTask.error?.message || scanTask.error || '未知原因'}</div>
              )}
              {a?.briefing && (
                <div className="mk-verdict">
                  <div className="mk-vhead">
                    <h5>{a.briefing.headline}</h5>
                    <span className="mk-score" style={{ color: scoreColor(a.score) }}>{a.score}</span>
                    <span className="mk-conf">分 · 置信 {a.confidence || '—'}</span>
                  </div>
                  {a.briefing.summary && <p>{a.briefing.summary}</p>}
                  <div className="mk-next">
                    {a.briefing.lookAt && <div><b>重点看</b><span>{a.briefing.lookAt}</span></div>}
                    {a.briefing.nextStep && <div><b>下一步</b><span>{a.briefing.nextStep}</span></div>}
                  </div>
                </div>
              )}
              {(a?.scoreDimensions || []).length > 0 && (
                <div className="pd-sec">
                  <h4>维度读数</h4>
                  {a.coverage && (
                    <div className="mk-cov">
                      {a.coverage.total} 个维度取到 {a.coverage.measured} 个 · 权重覆盖 {a.coverage.weightCovered}%
                      {(a.coverage.missing || []).length > 0 ? ` · 未取到：${a.coverage.missing.map((m) => m.label).join('、')}` : ''}
                    </div>
                  )}
                  {a.scoreDimensions.map((d, i) => (
                    <div className="mk-dim" key={i}>
                      <span className="mk-dname">{d.name}</span>
                      {d.value == null ? <span className="mk-dnone">未取到读数</span> : (
                        <>
                          <span className="mk-dtrack"><i style={{ width: `${Math.max(0, Math.min(100, d.value))}%`, background: scoreFill(d.value) }} /></span>
                          <span className="mk-dval" style={{ color: scoreColor(d.value) }}>{Math.round(d.value)}</span>
                        </>
                      )}
                      <span className="mk-dw">{d.weight != null ? `权重 ${Math.round(d.weight * 100)}%` : ''}</span>
                      {d.reason && <span className="mk-dreason">{d.reason}</span>}
                      {(d.gaps || []).length > 0 && <span className="mk-dgap">缺口：{d.gaps.slice(0, 2).join('；')}</span>}
                    </div>
                  ))}
                </div>
              )}
              {(a?.evidence || []).length > 0 && (
                <div className="pd-sec">
                  <h4>证据<em>{a.evidence.length} 条{a.sourceStats ? ` · ${a.sourceStats.connected}/${a.sourceStats.categories} 类信息源接通` : ''}</em></h4>
                  {a.evidence.slice(0, 8).map((e) => (
                    // 证据链接来自外部罗盘：只放行 http(s)，其余协议不给链接
                    <a className="mk-ev" key={e.id} href={/^https?:\/\//i.test(String(e.url || '')) ? e.url : undefined} target="_blank" rel="noopener noreferrer">
                      <span className="mk-ev-t">{e.title}</span>
                      <span className="mk-ev-m">{e.publisher || ''}{e.sourceType ? ` · ${e.sourceType}` : ''}{e.publishedAt ? ` · ${String(e.publishedAt).slice(0, 10)}` : ''}</span>
                    </a>
                  ))}
                  {a.evidence.length > 8 && <div className="mk-cov">另有 {a.evidence.length - 8} 条证据，完整报告请到罗盘查看</div>}
                </div>
              )}
            </div>
          );
        })()}
        <div className="pd-ra-add pd-ra-btns">
          {compassStatus?.ready && (
            <Button type="primary" loading={scanLoading} icon={<LedgerIcon name="compass" />} onClick={startMarketScan} className="ui-control">
              {scanTask ? '重新扫描' : '开始扫描'}
            </Button>
          )}
          {compassUrl && <Button icon={<LedgerIcon name="compass" />} onClick={handleCompass} className="ui-control">打开罗盘</Button>}
        </div>
      </details>
    </div>
  ) : null;

  return (
    <>
      <PanelModal title={title} subtitle={subtitle} open={open && !!r} onClose={close} width={600} footer={footer} className="pd-modal">
        {r && (
          <Tabs
            activeKey={TAB_KEYS.includes(tab) ? tab : 'overview'}
            onChange={setTab}
            className="ui-tabs pd-tabs"
            items={[
              { key: 'overview', label: '概览', children: overview },
              { key: 'ra', label: `风险与行动${raCount ? ` ${raCount}` : ''}`, children: raTab },
              { key: 'market', label: `商机${pendingOpps ? ` ${pendingOpps}` : ''}`, children: marketTab },
              { key: 'logs', label: `更新记录${updateLogs.length ? ` ${updateLogs.length}` : ''}`, children: <LogTimeline logs={updateLogs} /> },
            ]}
          />
        )}
      </PanelModal>

      <SurfaceModal
        title="项目 AI 诊断"
        open={aiDiagnosisVisible}
        onCancel={() => setAiDiagnosisVisible(false)}
        footer={<Button type="primary" onClick={() => setAiDiagnosisVisible(false)} className="ui-control">关闭</Button>}
        width={720}
      >
        <div style={{ color: 'var(--dim)', marginBottom: 12 }}>以下为只读建议，不会自动修改项目或创建待办。</div>
        <Card size="small" style={{ marginBottom: 12 }} className="ui-card">
          <div style={{ fontWeight: 600, marginBottom: 8 }}>{aiDiagnosis?.headline || '暂无诊断'}</div>
          {aiDiagnosis?.rawAnalysis?.diagnosis_summary && <div>{aiDiagnosis.rawAnalysis.diagnosis_summary}</div>}
        </Card>
        {(aiDiagnosis?.cards || []).map((card) => (
          <Card key={card.id || card.title} size="small" title={card.title} style={{ marginBottom: 12 }} className="ui-card">
            <div style={{ whiteSpace: 'pre-wrap' }}>{card.description}</div>
            {(card.meta?.meeting_questions || []).length > 0 && <div style={{ marginTop: 8, color: 'var(--dim)' }}>追问：{card.meta.meeting_questions.join('；')}</div>}
          </Card>
        ))}
        {(aiDiagnosis?.suggestedActions || []).length > 0 && (
          <Card size="small" title="可确认生成的建议" className="ui-card">
            {aiDiagnosis.suggestedActions.map((action) => (
              <div key={action.key} style={{ marginBottom: 8 }}><Tag>需确认</Tag>{action.label}</div>
            ))}
          </Card>
        )}
      </SurfaceModal>
    </>
  );
}
