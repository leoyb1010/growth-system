import { weeklyProjectProgress, weeklyProjectStatus } from '../utils/weeklyProjectProgress';
import SurfaceModal from '../components/ui/SurfaceModal';
import React, { useEffect, useState, useRef, useMemo } from 'react';
import { Button, Card, ConfigProvider, Table, Tag, message, Tabs, Space, Row, Col, Tooltip, Progress, Spin, Grid, Dropdown, Switch, Popconfirm } from 'antd';
import { notifyFetchError } from '../utils/constants';

import { api, getAccessToken, useAuth } from '../hooks/useAuth';
import { can } from '../permissions/ability';
import ReportImagesDrawer from '../components/ReportImagesDrawer';
import WeeklyReportCanvas from '../components/WeeklyReportCanvas';
import WeeklyReportEditor, { savedReportContent } from '../components/WeeklyReportEditor';
import WeeklyReportProjectionModal from '../components/WeeklyReportProjectionModal';
import { applyDraft, countChanges, hiddenItems, keyedOverrides, mergeDraft, sectionDefinitions, writeField } from '../components/weeklyReportDraft';
import { useHotkeys } from '../utils/hotkeys';
import '../components/weeklyReportPresentation.css';
import EmptyState from '../components/EmptyState';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
// SVG 走势线：周报页只有两条 7 日迷你线，不必为它们加载整套 ECharts
import Sparkline2 from '../components/ui/Sparkline2';
import MiniMetric from '../components/ui/MiniMetric';
import SectionHeader from '../components/ui/SectionHeader';
import StepProgress from '../components/ui/motion/StepProgress';
import { getProgressColor } from '../utils/constants';
import ReportSideRail from '../components/ui/ReportSideRail';
import ReminderFootnote from '../components/ui/ReminderFootnote';
import LedgerIcon from '../components/ui/LedgerIcon';
import { fmtYuan, fmtSignedYuan, fmtCount, fmtSignedCount, num0 } from '../utils/format';
import useUnsavedGuard from '../hooks/useUnsavedGuard';
import { confirmDiscard } from '../utils/unsavedGuard';
import { paceColor, addRowSpan, getConclusion, getBusinessSummary, generateMarkdown, generateDocHtml } from '../utils/weeklyReportExport';


const washOf = (color) => {
  if (['var(--up)', 'var(--upSoft)', 'var(--upSoftText)'].includes(color)) return 'var(--upWash)';
  if (['var(--down)', 'var(--downSoft)', 'var(--downSoftText)'].includes(color)) return 'var(--downWash)';
  return 'var(--sunk)';
};

const renderTextLines = (text) => {
  if (!text) return '-';
  const lines = String(text).split('\n');
  return lines.map((line, i) => (
    <span key={i}>
      {line}
      {i < lines.length - 1 && <br />}
    </span>
  ));
};

// 2026-10-17 删掉旧「编辑模式」（handleStartEdit 只定义不调用，editing 恒为 false）：编辑一律走就地编辑
// （inlineEditing + WeeklyReportCanvas）。这里只剩只读的明细单元格。
const TextCell = ({ value, cellStyle }) => <span style={cellStyle}>{renderTextLines(value)}</span>;

// 导出入口提到模块级（2026-10-17）：定义在组件体内时每次渲染都是新类型，
// 父组件一重渲染 Dropdown 就被卸载重建，展开中的菜单自己关掉。
function ExportButtons({
  isMobile, currentReport, canEditReport, exportingPng, editDisabled, panelDisabled, editing,
  onImages, onCustomize, onCustomizePanel, onSections, onPng, onWord, onMd,
}) {
  return (
    isMobile ? (
      <Dropdown
        trigger={['click']}
        menu={{
          // 编辑类入口按 canEditReport 过滤：只读角色在手机上点进去也没有保存按钮可点
          items: [
            { key: 'images', icon: <LedgerIcon name="image" />, label: '配图', disabled: !currentReport?.id || editDisabled },
            ...(canEditReport ? [
              { key: 'customize', icon: <LedgerIcon name="edit" />, label: '编辑内容', disabled: editDisabled },
              { key: 'customize_panel', icon: <LedgerIcon name="layout" />, label: '批量编辑（面板）', disabled: panelDisabled },
              { key: 'sections', icon: <LedgerIcon name="layout" />, label: '导出区块', disabled: editDisabled },
            ] : []),
            { key: 'png', icon: <LedgerIcon name="fileImage" />, label: exportingPng ? '导出中…' : editing ? 'PNG · 保存后导出' : '导出 PNG', disabled: !currentReport?.id || exportingPng || editDisabled },
            { key: 'word', icon: <LedgerIcon name="fileDoc" />, label: editing ? 'Word · 保存后导出' : '导出 Word', disabled: editDisabled },
            { key: 'md', icon: <LedgerIcon name="fileMd" />, label: editing ? 'Markdown · 保存后导出' : '导出 MD', disabled: editDisabled },
          ],
          onClick: ({ key }) => {
            if (key === 'images') onImages();
            if (key === 'customize') onCustomize();
            if (key === 'customize_panel') onCustomizePanel();
            if (key === 'sections') onSections();
            if (key === 'png') onPng();
            if (key === 'word') onWord();
            if (key === 'md') onMd();
          },
        }}
      >
        <Button icon={<LedgerIcon name="more" />} className="ui-control">更多</Button>
      </Dropdown>
    ) : (
      <>
        {currentReport?.id && (
          <Button icon={<LedgerIcon name="image" />} onClick={onImages} className="ui-control">配图</Button>
        )}
        {canEditReport && (
          <Tooltip title="选择导出图里显示哪些区块">
            <Button icon={<LedgerIcon name="layout" />} onClick={onSections} className="ui-control">区块</Button>
          </Tooltip>
        )}
        {currentReport?.id && (
          <Button icon={<LedgerIcon name="fileImage" />} onClick={onPng} loading={exportingPng} disabled={exportingPng} className="ui-control">PNG</Button>
        )}
        <Button icon={<LedgerIcon name="fileDoc" />} onClick={onWord} className="ui-control">Word</Button>
        <Button icon={<LedgerIcon name="fileMd" />} onClick={onMd} className="ui-control">MD</Button>
      </>
    )
  );
}

function WeeklyReportPage() {
  const { isAdmin, role } = useAuth();
  const [reports, setReports] = useState([]);
  const [currentReport, setCurrentReport] = useState(null);
  const [latestState, setLatestState] = useState('loading');
  const [latestError, setLatestError] = useState(null);
  const latestSeq = useRef(0);
  const writing = useRef(false);
  const [generating, setGenerating] = useState(false);
  const [genStep, setGenStep] = useState(0);
  const [exportingPng, setExportingPng] = useState(false);
  const reportRef = useRef(null);
  const screens = Grid.useBreakpoint();
  const isMobile = screens.md === false || (typeof window !== 'undefined' && window.innerWidth < 768);

  const [historyDetail, setHistoryDetail] = useState(null);
  const historyReport = historyDetail?.report;

  const [saving, setSaving] = useState(false);
  const [imagesDrawerOpen, setImagesDrawerOpen] = useState(false);

  // 新版预览 / 内容自定义
  const [previewKey, setPreviewKey] = useState(0);      // 保存后 +1 触发预览重取
  const [inlineEditing, setInlineEditing] = useState(false);  // 就地编辑开关
  const [edits, setEdits] = useState([]);
  const [pendingText, setPendingText] = useState(false);
  const [preview, setPreview] = useState(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const canvasRef = useRef(null);
  const draftRef = useRef(null);
  const [projecting, setProjecting] = useState(null);
  const [conflict, setConflict] = useState(null);
  const [resetOpen, setResetOpen] = useState(false);
  const rebase = useRef(null);
  const [actualSize, setActualSize] = useState(false);
  const [activeTab, setActiveTab] = useState('current');
  const [sectionsOpen, setSectionsOpen] = useState(false);
  const [sectionsDraft, setSectionsDraft] = useState(null);

  // 写周报的准入只有这一个表达式：进入就地编辑、保存/取消按钮、移动端「更多」里的
  // 编辑类菜单项、右栏的编辑与区块入口都必须读它。
  // 两边条件一旦分叉（桌面按 isAdmin 收、移动端菜单不收），非授权用户在手机上点进编辑态后
  // 保存/取消根本不渲染 —— 人被困在可编辑画布里，只能刷新页面，改动全丢。
  const canEditReport = isAdmin && !!currentReport?.id;
  const canGenerateReport = can(role, 'weekly_report.generate');
  const busy = generating || saving;
  const editing = inlineEditing || editorOpen || sectionsOpen || imagesDrawerOpen;
  const canStartEdit = canEditReport && latestState === 'ready' && !busy && !editing;
  const canGenerate = canGenerateReport && ['ready', 'empty'].includes(latestState) && !busy && !editing;

  // 表格单元格样式
  const cellStyle = { whiteSpace: 'pre-wrap', wordBreak: 'break-word' };

  // 固定列宽样式（解决3-4个字就换行的问题）
  const colStyles = {
    dept: { width: 80, minWidth: 80, whiteSpace: 'nowrap' },
    name: { width: 180, minWidth: 120 },
    text: cellStyle,
    progress: { width: 200, minWidth: 120, textAlign: 'left', overflowWrap: 'anywhere' },
    status: { width: 70, minWidth: 70, textAlign: 'center' },
  };

  useEffect(() => {
    fetchReports();
    fetchLatestReport();
    return () => { latestSeq.current += 1; };
  }, []);

  const fetchReports = async () => {
    try {
      const res = await api.get('/weekly-reports');
      if (res.code === 0) {
        setReports(res.data);
      }
    } catch (err) {
      notifyFetchError(err, '获取周报列表失败');
    }
  };

  const fetchLatestReport = async ({ recovering = false } = {}) => {
    const seq = ++latestSeq.current;
    if (!recovering) setLatestState('loading');
    setLatestError(null);
    try {
      const res = await api.get('/weekly-reports/latest');
      if (seq !== latestSeq.current) return;
      if (res.code !== 0 || !res.data?.id) throw res;
      if (recovering) return res.data;
      setCurrentReport(res.data);
      setLatestState('ready');
    } catch (err) {
      if (seq !== latestSeq.current) return;
      if (recovering) {
        notifyFetchError(err, '拉取失败，已保留本地草稿，请重试');
        return;
      }
      // 只有接口明确表示暂无可见周报时，才允许跳过覆盖确认。
      if ([400, 404].includes(err?.__status) && /^暂无(可见)?周报数据/.test(err?.message || '')) {
        setCurrentReport(null);
        setLatestState('empty');
        return;
      }
      setLatestState('error');
      setLatestError(notifyFetchError(err, '获取最新周报失败'));
    }
  };

  const handleGenerate = async () => {
    if (!canGenerate || writing.current) return;
    writing.current = true;
    setGenerating(true);
    setGenStep(0);
    // 生成是单请求，无法拿到真实阶段——按典型耗时驱动步骤指示(仅视觉节奏，完成时立即置满)
    const stepTimers = [setTimeout(() => setGenStep(1), 700), setTimeout(() => setGenStep(2), 1800)];
    try {
      const res = await api.post('/weekly-reports/generate', {});
      if (res.code === 0) {
        setGenStep(3);
        if (res.data?.preview) {
          message.success('已生成本部门预览（不落库，刷新即失）');
        } else {
          message.success('周报生成成功');
        }
        setCurrentReport(res.data);
        setPreview(null);
        setLatestState('ready');
        setPreviewKey(k => k + 1);
        fetchReports();
      } else {
        message.error(res.message || '生成周报失败');
      }
    } catch (err) {
      console.error('生成周报失败:', err);
      message.error(typeof err === 'string' ? err : '生成周报失败，请稍后重试');
    } finally {
      stepTimers.forEach(clearTimeout);
      writing.current = false;
      setGenerating(false);
    }
  };

  const viewReport = async (id) => {
    const pending = { id };
    setHistoryDetail(pending);
    try {
      const res = await api.get(`/weekly-reports/${id}`);
      if (res.code !== 0 || !res.data) throw new Error(res.message || '获取周报详情失败');
      setHistoryDetail(current => current === pending ? { id, report: res.data } : current);
    } catch (err) {
      const error = err?.message || '获取周报详情失败';
      setHistoryDetail(current => current === pending ? { id, error } : current);
    }
  };

  // ===== 编辑模式 =====
  const getContent = () => currentReport?.content || currentReport;

  const base = getContent();
  const editorPreview = inlineEditing && preview?.editSource ? preview.editSource : preview;
  const renderedData = editorPreview?.data;
  const sectionDefs = useMemo(() => sectionDefinitions(preview?.sectionDefs), [preview]);
  const saved = useMemo(() => ({
    overrides: keyedOverrides(editorPreview?.overrides ?? base?.png_overrides, renderedData),
    sections: base?.png_sections || {},
    hidden: {},
  }), [base, renderedData, editorPreview]);
  const draft = edits.at(-1) || saved;
  draftRef.current = draft;
  const hiddenRows = useMemo(() => hiddenItems(base), [base]);
  const sections = sectionDefs.map(s => ({ ...s, hidden: draft.sections[s.key] === false }));
  const hiddenCount = sections.filter(s => s.hidden).length;
  const inlineChangeCount = countChanges(saved, draft);
  const canProject = !!preview?.html && !busy && !editing && !historyDetail && activeTab === 'current';
  useHotkeys([{
    group: '周报', keys: 'P', desc: '投屏汇报',
    match: e => e.key.toLowerCase() === 'p' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing,
    handler: e => { e.preventDefault(); setProjecting({ html: preview.html, sections: saved.sections }); },
  }], canProject && !projecting);
  useUnsavedGuard(inlineEditing && (pendingText || inlineChangeCount > 0 || !!rebase.current), '周报有修改还没保存，离开会全部丢掉。');

  // 跨 iframe 的 blur 和宿主 click 可能在同一批 React 更新里。提交时直接交回新草稿。
  const pushEdit = change => {
    const previous = draftRef.current;
    const next = change(previous);
    if (!countChanges(previous, next)) return previous;
    draftRef.current = next;
    setEdits(history => [...history.slice(-99), next]);
    return next;
  };
  const commitActive = () => canvasRef.current?.commitActive() ?? draftRef.current;
  const openEditor = () => {
    commitActive();
    setEditorOpen(true);
  };
  const projectDraft = () => {
    const current = commitActive();
    const html = canvasRef.current?.snapshot();
    if (!html) { message.info('画布正在加载，请稍后重试'); return; }
    setProjecting({ html, sections: current.sections });
  };
  const undo = () => {
    if (pendingText) canvasRef.current?.discardActive();
    else setEdits(prev => prev.slice(0, -1));
  };
  const handleInlineEdit = (path, text) => pushEdit(prev => ({
    ...prev, overrides: writeField(prev.overrides, renderedData, path.split('.'), text, saved.overrides, editorPreview?.baseData),
  }));
  const handleInlineHide = (key, hide) => pushEdit(prev => {
    const hidden = { ...prev.hidden };
    if (hide === hiddenRows.some(row => row.key === key)) delete hidden[key];
    else hidden[key] = hide;
    return { ...prev, hidden };
  });
  const handleInlineHideSection = (key, hide) => pushEdit(prev => {
    const next = { ...prev.sections, [key]: !hide };
    if (!hide && saved.sections[key] == null) delete next[key];
    return { ...prev, sections: next };
  });
  const resetOverrides = () => {
    if (writing.current) return;
    canvasRef.current?.pauseActive(true);
    setResetOpen(true);
  };
  const confirmReset = () => {
    canvasRef.current?.discardActive();
    pushEdit(prev => ({ ...prev, overrides: {} }));
    setResetOpen(false);
  };
  const startInlineEdit = () => {
    if (!canStartEdit || writing.current) return;
    if (isMobile) setActualSize(true);
    setInlineEditing(true);
  };
  const finishEditing = () => {
    rebase.current = null;
    setActualSize(false);
    setEdits([]);
    setPendingText(false);
    setInlineEditing(false);
  };
  const cancelInlineEdit = async () => {
    if (writing.current) return;
    if ((inlineChangeCount || pendingText || rebase.current) && !(await confirmDiscard({
      title: '放弃这次的周报修改？',
      content: '本次未保存的编辑和显隐调整将全部丢失。',
      okText: '放弃修改',
    }))) return;
    finishEditing();
  };

  // 所有编辑入口共用一把写锁。冲突时保留草稿和旧版本，绝不按最新版本静默重试。
  const saveContent = async (next) => {
    if (!canEditReport || writing.current) return;
    writing.current = true;
    setSaving(true);
    try {
      const res = await api.put(`/weekly-reports/${currentReport.id}/content`, {
        content_json: applyDraft(base, next), base_rev: Number(base.content_rev ?? currentReport.content_rev) || 0,
      });
      if (res.code !== 0) { message.error(res.message || '保存失败'); return; }
      const content = savedReportContent(res.data);
      setCurrentReport(prev => ({ ...prev, content, content_rev: content.content_rev }));
      setPreview(null);
      setPreviewKey(k => k + 1);
      finishEditing();
      setSectionsOpen(false);
      setEditorOpen(false);
      message.success('已保存，预览、投屏和 PNG 同步更新');
    } catch (error) {
      if (error?.__status === 409 || error?.code === 409) setConflict(next);
      else notifyFetchError(error, '保存失败');
    } finally {
      writing.current = false;
      setSaving(false);
    }
  };
  const recoverConflict = async merge => {
    if (!conflict || writing.current) return;
    writing.current = true;
    setSaving(true);
    try {
      const latest = await fetchLatestReport({ recovering: true });
      if (!latest) return;
      if (merge && String(latest.id) !== String(currentReport.id)) {
        message.error('最新周报已切换到另一周期，无法跨周合并。已保留本地草稿。');
        return;
      }
      finishEditing();
      if (merge) {
        rebase.current = { before: saved, local: conflict, latest: latest.content || latest };
        if (isMobile) setActualSize(true);
        setInlineEditing(true);
      }
      setCurrentReport(latest);
      setConflict(null);
      setEditorOpen(false);
      setSectionsOpen(false);
      setPreview(null);
      setPreviewKey(k => k + 1);
    } finally {
      writing.current = false;
      setSaving(false);
    }
  };
  const previewLoaded = (data, payload) => {
    setPreview(payload);
    if (!rebase.current) return;
    const { before, local, latest } = rebase.current;
    const overrides = keyedOverrides(payload.editSource?.overrides ?? latest.png_overrides, payload.editSource?.data ?? data);
    const fresh = { overrides, sections: latest.png_sections || {}, hidden: {} };
    const merged = mergeDraft(before, local, fresh);
    rebase.current = null;
    setEdits(countChanges(fresh, merged) ? [merged] : []);
    message.info('已合并到最新周报，请核对后保存');
  };
  const saveInlineEdit = () => {
    if (!inlineEditing || writing.current) return;
    const next = commitActive();
    if (!countChanges(saved, next)) { finishEditing(); message.info('没有改动'); return; }
    return saveContent(next);
  };
  const applyPanel = (next, close) => {
    if (writing.current || !canEditReport) return;
    if (!inlineEditing) return saveContent(next);
    pushEdit(() => next);
    close(false);
  };
  const canAdjust = canEditReport && !rebase.current && !busy && !editorOpen && !sectionsOpen && !imagesDrawerOpen;
  const openSections = () => {
    if (!canAdjust || writing.current) return;
    setSectionsDraft(commitActive());
    setSectionsOpen(true);
  };
  const sectionsDirty = sectionsOpen && !!sectionsDraft && countChanges(draft, sectionsDraft) > 0;
  const toggleSection = (key, visible) => {
    setSectionsDraft(prev => {
      const next = { ...prev.sections, [key]: visible };
      if (visible && saved.sections[key] == null) delete next[key];
      return { ...prev, sections: next };
    });
  };
  useEffect(() => {
    if (!imagesDrawerOpen) return undefined;
    message.info({
      key: 'weekly-attachments', duration: 0,
      content: '配图单独保存在周报中。「进导出」仅适用于旧版模板，当前 PNG 和投屏不含配图。',
    });
    return () => message.destroy('weekly-attachments');
  }, [imagesDrawerOpen]);
  const openImages = () => setImagesDrawerOpen(true);

  // ===== 导出功能 =====

  const handleExportPng = async (report) => {
    if (!report?.id) {
      message.error('无周报数据，无法导出');
      return;
    }
    if (exportingPng) return; // 防连点：一次导出未完成前忽略后续点击（后端 puppeteer 有并发上限，连点只会排队堆积）
    setExportingPng(true);
    try {
      message.loading({ content: '正在生成 PNG（后端渲染中）...', key: 'png_export', duration: 0 });
      const token = getAccessToken();
      const apiBase = import.meta.env.VITE_API_URL || '';
      // 加时间戳 + no-store：彻底绕过浏览器/中间层任何缓存，保证每次导出都是后端最新渲染
      const res = await fetch(`${apiBase}/api/weekly-reports/${report.id}/png?t=${Date.now()}`, {
        credentials: 'include',
        cache: 'no-store',
        headers: token ? { 'Authorization': `Bearer ${token}` } : {}
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.message || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      if (blob.size < 5000) {
        message.error({ content: 'PNG 生成异常（空白图），请稍后重试', key: 'png_export' });
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.download = `增长组周报_${report.week_start || report.content?.week_start || ''}_${report.week_end || report.content?.week_end || ''}.png`;
      link.href = url;
      link.click();
      URL.revokeObjectURL(url);
      message.success({ content: 'PNG 导出成功', key: 'png_export' });
    } catch (err) {
      console.error('PNG导出失败:', err);
      message.error({ content: `导出 PNG 失败: ${err.message || '未知错误'}`, key: 'png_export' });
    } finally {
      setExportingPng(false);
    }
  };

  const handleExportMarkdown = (content) => {
    const c = content || currentReport?.content || currentReport;
    if (!c) return;
    const md = generateMarkdown(c);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const link = document.createElement('a');
    link.download = `增长组周报_${c.week_start || ''}_${c.week_end || ''}.md`;
    link.href = URL.createObjectURL(blob);
    link.click();
    message.success('Markdown 导出成功');
  };

  const handleExportDoc = (content) => {
    const c = content || currentReport?.content || currentReport;
    if (!c) return;
    const html = generateDocHtml(c);
    const blob = new Blob([html], { type: 'application/msword;charset=utf-8' });
    const link = document.createElement('a');
    link.download = `增长组周报_${c.week_start || ''}_${c.week_end || ''}.doc`;
    link.href = URL.createObjectURL(blob);
    link.click();
    message.success('Word 文档导出成功');
  };

  const renderStatus = (status) => (
    status === '风险'
      ? <Tag color="var(--down)" style={{ margin: 0 }}>风险</Tag>
      : <Tag style={{ margin: 0 }}>{status || '-'}</Tag>
  );

  const renderMobileProjectCards = (items, columns, visibleWithIdx) => (
    <div className="weekly-mobile-card-list">
      {visibleWithIdx.map((p, rowIdx) => {
        const origIdx = p._origIdx !== undefined ? p._origIdx : rowIdx;
        const progress = num0(p.progress_pct);
        const progressColor = getProgressColor(progress);
        return (
          <div key={origIdx} className={`weekly-mobile-card${p.status === '风险' ? ' is-risk' : ''}`}>
            <div className="weekly-mobile-card-head">
              <div className="weekly-mobile-title-wrap">
                <div className="weekly-mobile-title">{p.name || '-'}</div>
                <div className="weekly-mobile-meta">
                  <Tag style={{ margin: 0 }}>{p.dept_name || '未分组'}</Tag>
                  {renderStatus(weeklyProjectStatus(p))}
                </div>
              </div>
            </div>

            <div className="weekly-mobile-progress" style={p.management_mode === 'continuous' ? { display: 'grid', gap: 4, overflowWrap: 'anywhere' } : undefined}>
              <span>{p.management_mode === 'continuous' ? '周期目标' : '交付进度'}</span>
              {p.management_mode === 'continuous' ? <span style={{ color: 'var(--ink)', lineHeight: 1.5 }}>{weeklyProjectProgress(p)}</span> : <Progress
                percent={progress}
                size="small"
                strokeColor={progressColor}
                format={() => `${progress}%`}
              />}
            </div>

            <div className="weekly-mobile-field">
              <div className="weekly-mobile-label">{columns.textTitle}</div>
              <div className="weekly-mobile-text">
                <TextCell value={items[origIdx][columns.textField]} cellStyle={cellStyle} />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );

  // ===== 带同组合并的表格渲染 =====
  const renderMergedTable = (items, columns) => {
    if (!items || items.length === 0) return null;
    // 过滤隐藏项后做 rowSpan 合并；保留原始索引取原文
    const visibleWithIdx = items.map((item, idx) => ({ ...item, _origIdx: idx })).filter(item => !item._hidden);
    if (visibleWithIdx.length === 0) return <p className="subtle-text">所有项目已隐藏</p>;
    const rows = addRowSpan(visibleWithIdx);
    if (isMobile) {
      return renderMobileProjectCards(items, columns, visibleWithIdx);
    }
    return (
      <table style={{ fontSize: 'var(--fs-4)', tableLayout: 'fixed', width: '100%', borderCollapse: 'collapse', border: '1px solid var(--line)', borderRadius: 0, overflow: 'hidden' }}>
        <colgroup>
          <col style={{ width: 80 }} />
          <col style={{ width: 180 }} />
          <col />
          <col style={{ width: 200 }} />
          <col style={{ width: 80 }} />
        </colgroup>
        <thead><tr style={{ background: 'var(--sunk)' }}>
          <th style={{ padding: '8px 12px', textAlign: 'left', borderBottom: '2px solid var(--line)', fontSize: 'var(--fs-5)', fontWeight: 600, color: 'var(--ink)' }}>部门</th>
          <th style={{ padding: '8px 12px', textAlign: 'left', borderBottom: '2px solid var(--line)', fontSize: 'var(--fs-5)', fontWeight: 600, color: 'var(--ink)' }}>项目名称</th>
          <th style={{ padding: '8px 12px', textAlign: 'left', borderBottom: '2px solid var(--line)', fontSize: 'var(--fs-5)', fontWeight: 600, color: 'var(--ink)' }}>{columns.textTitle}</th>
          <th style={{ padding: '8px 12px', textAlign: 'left', borderBottom: '2px solid var(--line)', fontSize: 'var(--fs-5)', fontWeight: 600, color: 'var(--ink)' }}>周期目标 / 交付进度</th>
          <th style={{ padding: '8px 12px', textAlign: 'left', borderBottom: '2px solid var(--line)', fontSize: 'var(--fs-5)', fontWeight: 600, color: 'var(--ink)' }}>状态</th>
        </tr></thead>
        <tbody>
          {rows.map((p, rowIdx) => {
            const origIdx = p._origIdx !== undefined ? p._origIdx : rowIdx;
            // 风险行底走 --downWash：红=达成、绿=风险是本项目刻意的语义，
            // 同一行状态列的「风险」Tag 用的就是 --down，此前底色与它自相矛盾（r7 M-20）
            return (
              <tr key={origIdx} style={p.status === '风险' ? { background: 'var(--downWash)' } : { borderBottom: '1px solid var(--sunk)' }}>
                {p.deptRowSpan > 0 ? (
                  <td rowSpan={p.deptRowSpan} style={{ ...colStyles.dept, padding: '8px 12px', borderBottom: '1px solid var(--line)' }}>{p.dept_name}</td>
                ) : null}
                <td style={{ ...colStyles.name, padding: '8px 12px', borderBottom: '1px solid var(--line)' }}>{p.name}</td>
                <td style={{ ...colStyles.text, padding: '8px 12px', borderBottom: '1px solid var(--line)' }}>
                  <TextCell value={items[origIdx][columns.textField]} cellStyle={cellStyle} />
                </td>
                <td style={{ ...colStyles.progress, padding: '8px 12px', borderBottom: '1px solid var(--line)' }}>
                  {p.management_mode === 'continuous' ? <span style={{ lineHeight: 1.6 }}>{weeklyProjectProgress(p)}</span> : <Progress percent={p.progress_pct} size="small" strokeColor={getProgressColor(p.progress_pct)} format={() => `${p.progress_pct}%`} />}
                </td>
                <td style={{ ...colStyles.status, padding: '8px 12px', borderBottom: '1px solid var(--line)' }}>
                  {p.status === '风险' ? <Tag color="var(--down)" style={{ margin: 0 }}>风险</Tag> : (weeklyProjectStatus(p))}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    );
  };

  // ===== 导出辅助：同组合并 HTML =====

  // ===== 周报内容渲染 =====

  // 周报所属季度标签（按周结束日）：跨季周(如 06-29~07-05)属于新季度，与后端生成锚定一致
  const reportQuarterLabel = (data) => {
    const mth = parseInt(String(data.week_end || '').slice(5, 7), 10);
    return mth ? `Q${Math.ceil(mth / 3)}` : '';
  };

  // 部门级 KPI 汇总渲染：口径=所属季度累计（明确标注），跨月周在同一行内加「N月新增」小标识，不新开区域
  const renderDeptScorecard = (dept, data, compact) => {
    const t = dept.total_gmv || {};
    const tRateDisplay = t.rate == null ? '-' : t.rate;
    const tActualDisplay = t.actual == null ? '-' : t.actual;
    const tp = dept.time_progress;
    const qLabel = reportQuarterLabel(data);
    const quarterEnded = tp === 100;
    // 部门计分卡：同一行的数字与「较上周」都按后端状态着色，行内不再自算方向
    const rateColor = (r, status) => paceColor(r, tp, true, status);
    const wow = (v, unit = '万') => {
      if (v == null || v === 0) return null;
      const up = v > 0;
      // 红涨绿跌：增长(好)=红，下降=绿
      return <span style={{ color: up ? 'var(--up)' : 'var(--down)', fontSize: compact ? 'var(--fs-6)' : 'var(--fs-5)' }}>{up ? '▲' : '▼'} {up ? '+' : ''}{v}{unit}</span>;
    };
    // 单部门视图：口径与「部门不展示推算利润」一致，隐藏预估利润卡
    const isDeptView = Array.isArray(dept.departments) && dept.departments.length === 1;
    // 预估利润（推算口径，季度累计）：从 kpi_summary 汇总。
    // 必须精确匹配指标名，与 GMV 聚合同一条铁律：includes('利润') 会把将来出现的
    // 「利润率」(%) 或别的带利润字样的独立指标当万元加进合计，
    // 周报头卡与主控台（后端 total_profit_*）当场分叉。
    const profitRows = (data.kpi_summary || []).filter(k => k.indicator === '净利润');
    const profitTarget = profitRows.reduce((s, k) => s + (Number(k.target) || 0), 0);
    const profitActual = Math.round(profitRows.reduce((s, k) => s + (Number(k.actual) || 0), 0));
    const profitRate = profitTarget > 0 ? Math.round((profitActual / profitTarget) * 100) : 0;
    // 跨月周：上月部门/分组 GMV 新增（内嵌小标识用）
    const mrk = data.monthly_recap?.kpi?.has_data ? data.monthly_recap.kpi : null;
    const mLabel = data.monthly_recap?.label || '上月';
    const monthIncOfDept = (deptId) => {
      if (!mrk) return null;
      const hit = (mrk.departments || []).find(x => x.dept_id === deptId);
      return hit ? hit.gmv_inc : null;
    };
    const monthChip = (inc) => (!inc ? null : (
      <span style={{ fontSize: compact ? 'var(--fs-6)' : 'var(--fs-6)', color: 'var(--downSoftText)', background: 'var(--downWash)', border: '1px solid var(--downWash)', borderRadius: 0, padding: '1px 6px' }}>{mLabel} {inc >= 0 ? '+' : ''}{inc}万</span>
    ));
    const cardStyle = { position: 'relative', overflow: 'hidden', padding: compact ? 14 : 20, height: '100%' };
    return (
      <div style={{ marginBottom: 20 }}>
        <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
          <Col xs={24} sm={12} md={8}>
            <div className="surface-card" style={cardStyle}>
              <div style={{ position: 'absolute', top: 0, right: 0, width: 64, height: 4, background: rateColor(t.rate, t.progress_status) }} />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                <div style={{ fontSize: 'var(--fs-4)', color: 'var(--dim)', fontWeight: 600 }}>部门 GMV 合计 <span style={{ fontWeight: 400, color: 'var(--faint)' }}>· {qLabel} 季度累计</span></div>
                <div style={{ width: 34, height: 34, borderRadius: 0, background: washOf(rateColor(t.rate, t.progress_status)), color: rateColor(t.rate, t.progress_status), display: 'flex', alignItems: 'center', justifyContent: 'center' }}><LedgerIcon name="dashboard" /></div>
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 8 }}>
                <span style={{ fontSize: compact ? 26 : 36, lineHeight: 1, fontWeight: 700, color: rateColor(t.rate, t.progress_status) }}>{tRateDisplay}</span>
                <span style={{ fontSize: 'var(--fs-4)', color: 'var(--faint)' }}>%</span>
                {quarterEnded && <span style={{ fontSize: 'var(--fs-6)', color: 'var(--downSoftText)', background: 'var(--downWash)', border: '1px solid var(--downWash)', borderRadius: 0, padding: '1px 6px' }}>{qLabel} 收官</span>}
              </div>
              <div style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                <span>实际 {tActualDisplay}万 / 目标 {t.target}万</span>
                {t.wow_actual_delta != null && <span>较上周 {wow(t.wow_actual_delta)}</span>}
                {mrk && monthChip(mrk.total_gmv_inc)}
              </div>
            </div>
          </Col>
          {profitRows.length > 0 && !isDeptView && (
            <Col xs={24} sm={12} md={8}>
              <div className="surface-card" style={cardStyle}>
                <div style={{ position: 'absolute', top: 0, right: 0, width: 64, height: 4, background: rateColor(profitRate) }} />
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                  <div style={{ fontSize: 'var(--fs-4)', color: 'var(--dim)', fontWeight: 600 }}>预估利润 <span style={{ fontWeight: 400, color: 'var(--faint)' }}>· {qLabel} 季度累计 · 推算</span></div>
                  <div style={{ width: 34, height: 34, borderRadius: 0, background: washOf(rateColor(profitRate)), color: rateColor(profitRate), display: 'flex', alignItems: 'center', justifyContent: 'center' }}><LedgerIcon name="money" /></div>
                </div>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 8 }}>
                  <span style={{ fontSize: compact ? 26 : 36, lineHeight: 1, fontWeight: 700, color: rateColor(profitRate) }}>{profitRate}</span>
                  <span style={{ fontSize: 'var(--fs-4)', color: 'var(--faint)' }}>%</span>
                </div>
                <div style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)' }}>实际 {profitActual}万 / 目标 {Math.round(profitTarget)}万</div>
              </div>
            </Col>
          )}
          {tp != null && (
            <Col xs={24} sm={12} md={8}>
              <div className="surface-card" style={cardStyle}>
                <div style={{ position: 'absolute', top: 0, right: 0, width: 64, height: 4, background: 'var(--up)' }} />
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                  <div style={{ fontSize: 'var(--fs-4)', color: 'var(--dim)', fontWeight: 600 }}>{qLabel} 时间进度</div>
                  <div style={{ width: 34, height: 34, borderRadius: 0, background: 'var(--upWash)', color: 'var(--up)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><LedgerIcon name="schedule" /></div>
                </div>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 8 }}>
                  <span style={{ fontSize: compact ? 26 : 36, lineHeight: 1, fontWeight: 700, color: 'var(--up)' }}>{tp}</span>
                  <span style={{ fontSize: 'var(--fs-4)', color: 'var(--faint)' }}>%</span>
                  {quarterEnded && <span style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)' }}>已收官</span>}
                </div>
                <div style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)' }}>报告周 {data.week_start} ~ {data.week_end}</div>
              </div>
            </Col>
          )}
        </Row>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {dept.departments.map((d) => (
            <div key={d.dept_id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '8px 12px', background: 'var(--surface1)', borderRadius: 0 }}>
              <span style={{ fontSize: compact ? 'var(--fs-6)' : 'var(--fs-5)', fontWeight: 700, color: 'var(--ink)', minWidth: 52 }}>{d.dept_name}</span>
              {d.gmv && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 10px', borderRadius: 0, background: 'var(--panel)', border: '1px solid var(--line)', fontSize: compact ? 'var(--fs-6)' : 'var(--fs-5)' }}>
                  <span style={{ color: 'var(--dim)' }}>GMV·{qLabel}累计</span>
                  <span style={{ fontWeight: 700, color: rateColor(d.gmv.rate, d.gmv.progress_status) }}>{d.gmv.rate}%</span>
                  <span style={{ color: 'var(--faint)' }}>· {d.gmv.actual}万</span>
                  {wow(d.gmv.wow_actual_delta)}
                  {monthChip(monthIncOfDept(d.dept_id))}
                </span>
              )}
              {(d.others || []).map((o) => (
                <span key={o.indicator} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 0, background: 'var(--panel)', border: '1px solid var(--line)', fontSize: compact ? 'var(--fs-6)' : 'var(--fs-5)' }}>
                  <span style={{ color: 'var(--dim)' }}>{o.indicator}</span>
                  <span style={{ fontWeight: 700, color: rateColor(o.rate, o.progress_status) }}>{o.rate}%</span>
                  {o.wow_actual_delta != null && o.wow_actual_delta !== 0 && wow(o.wow_actual_delta, o.unit || '')}
                </span>
              ))}
              {/* 跨月周：本部门分组的上月新增，小标识内嵌本行 */}
              {mrk && (mrk.groups || []).filter(g => String(g.label || '').startsWith(d.dept_name + ' · ')).map(g => (
                <span key={g.label} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 0, background: 'var(--downWash)', border: '1px solid var(--downWash)', fontSize: compact ? 'var(--fs-6)' : 'var(--fs-6)', color: 'var(--downSoftText)' }}>
                  {String(g.label).split('·').pop().trim()} {mLabel} {g.inc == null ? '—' : `${g.inc >= 0 ? '+' : ''}${g.inc}万`}
                </span>
              ))}
            </div>
          ))}
        </div>
      </div>
    );
  };

  const renderExecutiveMetrics = (data, compact) => {
    // 优先渲染部门级汇总（新报告：去净利润、合并分组、带较上周）；旧报告降级到 grouped
    const deptSum = data.kpi_dept_summary;
    if (deptSum && Array.isArray(deptSum.departments) && deptSum.departments.length) {
      return renderDeptScorecard(deptSum, data, compact);
    }
    const grouped = data.kpi_summary_grouped || {};
    const row1 = Array.isArray(grouped.row1) ? grouped.row1 : [];
    const row2 = Array.isArray(grouped.row2) ? grouped.row2 : [];
    const row3 = Array.isArray(grouped.row3) ? grouped.row3 : [];
    const tp = grouped.time_progress;

    // 顶部3个核心卡片
    const cards = row1.slice(0, 2).map((item, idx) => ({
      label: item.label,
      value: item.rate,
      suffix: '%',
      target: `目标 ${item.target}${item.unit}`,
      actual: `实际 ${item.actual}${item.unit}`,
      color: paceColor(item.rate, tp, false, item.progress_status),
      icon: idx === 0 ? <LedgerIcon name="dashboard" /> : <LedgerIcon name="money" />,
    }));

    if (tp != null) {
      cards.push({
        label: '季度时间进度',
        value: tp,
        suffix: '%',
        target: data.week_start,
        actual: data.week_end,
        color: 'var(--up)',
        icon: <LedgerIcon name="schedule" />,
      });
    }

    if (!cards.length && !row2.length && !row3.length) return null;

    return (
      <div style={{ marginBottom: 20 }}>
        {/* 核心卡片行 */}
        {cards.length > 0 && (
          <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
            {cards.map((card, idx) => (
              <Col xs={24} sm={12} md={8} key={card.label}>
                <div className="surface-card" style={{ position: 'relative', overflow: 'hidden', padding: compact ? 14 : 20, height: '100%', '--stagger-index': idx }}>
                  <div style={{ position: 'absolute', top: 0, right: 0, width: 64, height: 4, background: card.color }} />
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                    <div style={{ fontSize: 'var(--fs-4)', color: 'var(--dim)', fontWeight: 600 }}>{card.label}</div>
                    <div style={{ width: 34, height: 34, borderRadius: 0, background: washOf(card.color), color: card.color, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      {card.icon}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 8 }}>
                    <span style={{ fontSize: compact ? 26 : 36, lineHeight: 1, fontWeight: 700, color: card.color }}>{card.value}</span>
                    <span style={{ fontSize: 'var(--fs-4)', color: 'var(--faint)' }}>{card.suffix}</span>
                  </div>
                  <div style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)' }}>{card.target} · {card.actual}</div>
                </div>
              </Col>
            ))}
          </Row>
        )}

        {/* 部门指标行：row2 + row3 紧凑内联 */}
        {(row2.length > 0 || row3.length > 0) && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '8px 10px', background: 'var(--surface1)', borderRadius: 0 }}>
            {row2.map(k => {
              const color = paceColor(k.completion_rate, tp, true, k.progress_status);
              return (
                <Tooltip key={k.label} title={`目标 ${k.target}${k.unit || '万元'} · 完成 ${k.actual}${k.unit || '万元'}${tp != null ? ` · 时间 ${tp}%` : ''}`}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 0, background: 'var(--panel)', border: '1px solid var(--line)', fontSize: compact ? 'var(--fs-6)' : 'var(--fs-5)' }}>
                    <span style={{ color: 'var(--dim)' }}>{k.label.replace(' GMV', '')}</span>
                    <span style={{ fontWeight: 700, color }}>{k.completion_rate}%</span>
                  </span>
                </Tooltip>
              );
            })}
            {row3.map(k => {
              const color = paceColor(k.completion_rate, tp, true, k.progress_status);
              return (
                <Tooltip key={k.label} title={`目标 ${k.target}${k.unit || ''} · 完成 ${k.actual}${k.unit || ''}${tp != null ? ` · 时间 ${tp}%` : ''}`}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 0, background: 'var(--panel)', border: '1px solid var(--line)', fontSize: compact ? 'var(--fs-6)' : 'var(--fs-5)' }}>
                    <span style={{ color: 'var(--dim)' }}>{k.label}</span>
                    <span style={{ fontWeight: 700, color }}>{k.completion_rate}%</span>
                  </span>
                </Tooltip>
              );
            })}
            {tp != null && row2.length === 0 && row3.length === 0 && (
              <span style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)' }}>时间进度 {tp}%</span>
            )}
          </div>
        )}

        {/* 兜底：旧数据无分组时用 kpi_summary */}
        {cards.length === 0 && (data.kpi_summary || []).length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '8px 10px', background: 'var(--surface1)', borderRadius: 0 }}>
            {(data.kpi_summary || []).map(k => {
              const color = paceColor(k.completion_rate, tp, true, k.progress_status);
              return (
                <Tooltip key={`${k.dept_name}-${k.indicator}`} title={`目标 ${k.target}${k.unit || ''} · 完成 ${k.actual}${k.unit || ''}`}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 0, background: 'var(--panel)', border: '1px solid var(--line)', fontSize: compact ? 'var(--fs-6)' : 'var(--fs-5)' }}>
                    <span style={{ color: 'var(--dim)' }}>{k.dept_name}·{k.indicator}</span>
                    <span style={{ fontWeight: 700, color }}>{k.completion_rate}%</span>
                  </span>
                </Tooltip>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const renderBusinessSummary = (data, compact) => {
    const business = getBusinessSummary(data);
    const aso = business?.aso;
    const cps = business?.cps;
    if (!aso?.enabled && !cps?.enabled) return null;

    // 跨月/跨季周：全月/全季数据以单行小字内嵌卡片，不新开区域；两者数据一致时合并只显一条
    const mA = data.monthly_recap?.aso?.has_data ? data.monthly_recap.aso : null;
    const qA = data.quarterly_recap?.aso?.has_data ? data.quarterly_recap.aso : null;
    const mC = data.monthly_recap?.cps?.has_data ? data.monthly_recap.cps : null;
    const qC = data.quarterly_recap?.cps?.has_data ? data.quarterly_recap.cps : null;
    const mLabel = data.monthly_recap?.label || '上月';
    const qLbl = data.quarterly_recap?.label || '上季';
    const asoSame = mA && qA && qA.current?.optimized_keywords === mA.current?.optimized_keywords && qA.current?.t3_keywords === mA.current?.t3_keywords && qA.current?.total_cost === mA.current?.total_cost;
    const cpsSame = mC && qC && qC.current?.actual_amount === mC.current?.actual_amount && qC.current?.actual_count === mC.current?.actual_count;
    const recapLine = (label, text) => (
      <div key={label} style={{ marginTop: 6, fontSize: compact ? 'var(--fs-6)' : 'var(--fs-5)', color: 'var(--downSoftText)', background: 'var(--downWash)', border: '1px solid var(--downWash)', borderRadius: 0, padding: '3px 8px', display: 'inline-block' }}>
        <b>{label}</b>　{text}
      </div>
    );
    const asoText = (a) => `优化词 ${fmtCount(a.current?.optimized_keywords)} · T3 ${fmtCount(a.current?.t3_keywords)} · 消耗 ${fmtYuan(a.current?.total_cost)}${a.delta?.t3_keywords ? `（T3 环比 ${a.delta.t3_keywords >= 0 ? '+' : ''}${a.delta.t3_keywords}）` : ''}`;
    const cpsText = (c) => `实收 ${fmtYuan(c.current?.actual_amount)} · 签约 ${fmtCount(c.current?.actual_count)} 单 · 新签 ${fmtCount(c.current?.new_sign)} · 续费 ${fmtCount(c.current?.renewal)}${c.delta?.actual_amount ? `（实收环比 ${c.delta.actual_amount >= 0 ? '+' : '-'}${fmtYuan(Math.abs(c.delta.actual_amount))}）` : ''}`;
    const asoRecapLines = asoSame
      ? [recapLine(`${mLabel}全月/${qLbl}全季`, asoText(mA))]
      : [mA && recapLine(`${mLabel}全月`, asoText(mA)), qA && recapLine(`${qLbl}全季`, asoText(qA))].filter(Boolean);
    const cpsRecapLines = cpsSame
      ? [recapLine(`${mLabel}全月/${qLbl}全季`, cpsText(mC))]
      : [mC && recapLine(`${mLabel}全月`, cpsText(mC)), qC && recapLine(`${qLbl}全季`, cpsText(qC))].filter(Boolean);

    return (
      <div style={{ marginBottom: 22 }}>
        <SectionHeader
          title="重点业务速览"
          subtitle="ASO 与 CPS 投流 · 本周"
          icon={<LedgerIcon name="dashboard" style={{ color: 'var(--graphite)' }} />}
        />
        <Row gutter={[12, 12]}>
          {aso?.enabled && (
            <Col xs={24} lg={12}>
              <div className="surface-card-secondary" style={{ padding: compact ? 12 : 16, height: '100%' }}>
                <SectionHeader
                  title="ASO 优化"
                  subtitle={aso.has_data ? `${aso.period?.start || data.week_start} ~ ${aso.period?.end || data.week_end}` : '本周暂无 ASO 日报数据'}
                  icon={<LedgerIcon name="achievement" style={{ color: 'var(--graphite)' }} />}
                  color="var(--ink)"
                />
                {aso.has_data ? (
                  <>
                    <Row gutter={[8, 8]}>
                      <Col xs={12} sm={6}><MiniMetric label="优化词" value={fmtCount(aso.current?.optimized_keywords)} delta={aso.delta?.optimized_keywords} /></Col>
                      <Col xs={12} sm={6}><MiniMetric label="T1 到榜" value={fmtCount(aso.current?.t1_keywords)} delta={aso.delta?.t1_keywords} color="var(--up)" /></Col>
                      <Col xs={12} sm={6}><MiniMetric label="T3 到榜" value={fmtCount(aso.current?.t3_keywords)} delta={aso.delta?.t3_keywords} color="var(--up)" /></Col>
                      <Col xs={12} sm={6}><MiniMetric label="消耗" value={fmtYuan(aso.current?.total_cost)} delta={aso.delta?.total_cost} /></Col>
                    </Row>
                    <div style={{ marginTop: 10 }}>
                      <Sparkline2 data={(aso.trend_7d || []).map(item => item.t3_keywords)} tone="up" height={compact ? 30 : 44} showDot={false} />
                    </div>
                    {!!aso.keyword_changes?.new_t1?.length && (
                      <div style={{ marginTop: 8, fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>
                        新到 T1：{aso.keyword_changes.new_t1.slice(0, 4).map(word => <Tag key={word} color="var(--up)" style={{ margin: '0 4px 4px 0' }}>{word}</Tag>)}
                      </div>
                    )}
                    {asoRecapLines}
                  </>
                ) : (
                  <div style={{ padding: 20, textAlign: 'center', color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0 }}>暂无可用于周报的 ASO 数据</div>
                )}
              </div>
            </Col>
          )}

          {cps?.enabled && (
            <Col xs={24} lg={12}>
              <div className="surface-card-secondary" style={{ padding: compact ? 12 : 16, height: '100%' }}>
                <SectionHeader
                  title="CPS 投流"
                  subtitle={cps.has_data ? `${cps.period?.start || data.week_start} ~ ${cps.period?.end || data.week_end}` : '本周暂无 CPS 投流数据'}
                  icon={<LedgerIcon name="money" style={{ color: 'var(--down)' }} />}
                  color="var(--ink)"
                />
                {cps.has_data ? (
                  <>
                      <Row gutter={[8, 8]}>
                        <Col xs={12} sm={6}><MiniMetric label="实收" value={fmtYuan(cps.current?.actual_amount)} delta={cps.delta?.actual_amount} color="var(--up)" /></Col>
                        <Col xs={12} sm={6}><MiniMetric label="签约" value={fmtCount(cps.current?.actual_count)} suffix="单" delta={cps.delta?.actual_count} /></Col>
                        <Col xs={12} sm={6}><MiniMetric label="较前一日" value={cps.day_over_day?.current_date ? fmtSignedYuan(cps.day_over_day?.actual_amount_delta) : '暂无'} delta={cps.day_over_day?.actual_amount_delta_pct ?? undefined} deltaSuffix="%" /></Col>
                        <Col xs={12} sm={6}><MiniMetric label="预警" value={fmtCount(cps.current?.alert_count)} alert={(cps.current?.alert_count || 0) > 0} /></Col>
                      </Row>
                      <div style={{ marginTop: 10 }}>
                        <Sparkline2 data={(cps.trend_7d || []).map(item => item.amount)} tone="up" height={compact ? 30 : 44} showDot={false} />
                      </div>
                      {cps.day_over_day?.current_date && (
                        <div style={{ marginTop: 8, color: 'var(--faint)', fontSize: 'var(--fs-5)' }}>
                          {cps.day_over_day.current_date} 对比 {cps.day_over_day.compare_date}：签约 {fmtSignedCount(cps.day_over_day.actual_count_delta)} 单，退款 {fmtSignedCount(cps.day_over_day.refund_count_delta)} 笔。
                        </div>
                      )}
                      {cpsRecapLines}
                    </>
                ) : (
                  <div style={{ padding: 20, textAlign: 'center', color: 'var(--faint)', background: 'var(--sunk)', borderRadius: 0 }}>暂无可用于周报的 CPS 投流数据</div>
                )}
              </div>
            </Col>
          )}
        </Row>
      </div>
    );
  };

  const renderReportContent = (content, compact = false) => {
    if (!content) return <EmptyState compact variant="report" title="这份周报还没有内容" reason="可能是生成时该周没有任何项目更新。换一周看看，或点「重新生成」。" />;
    const data = content;
    if (!data || typeof data !== 'object') return <EmptyState compact variant="error" title="周报数据格式无法识别" reason="可能是旧版本生成的。点「重新生成」按当前格式再生成一份。" />;
    const project_progress = data.project_progress || [];
    const risk_and_warnings = data.risk_and_warnings || {};
    const next_week_key_work = data.next_week_key_work;
    const next_week_focus = data.next_week_focus;
    const new_achievements = data.new_achievements || [];
    const week_attention = data.week_attention || [];
    const keyWorkItems = Array.isArray(next_week_key_work) ? next_week_key_work : (Array.isArray(next_week_focus?.upcoming_projects) ? next_week_focus.upcoming_projects : []);
    const fontSize = compact ? 12 : 'var(--fs-5)';   // 正文走字阶令牌（手机档随令牌放大）；紧凑预览固定 12
    const riskProjects = Array.isArray(risk_and_warnings.risk_projects) ? risk_and_warnings.risk_projects : [];
    const severeWarnings = Array.isArray(risk_and_warnings.severe_warnings) ? risk_and_warnings.severe_warnings : [];
    const riskCount = riskProjects.length + severeWarnings.length;
    const nextWeekCount = keyWorkItems.length;
    const achievementCount = new_achievements.length;
    const conclusion = getConclusion(data);

    return (
      <div ref={!compact ? reportRef : undefined} className="weekly-report">
        <h1 style={{ fontSize: compact ? 'var(--fs-3)' : 'var(--fs-2)', borderBottom: `2px solid var(--up)`, paddingBottom: 8, color: 'var(--ink)' }}>增长组业务周报</h1>
        <div style={{ fontSize, color: 'var(--dim)', marginBottom: 20 }}>
          {data.week_start} 至 {data.week_end}
        </div>

        {/* 本周结论（可编辑，合并了管理评语） */}
        <div style={{
          background: 'var(--panel)',
          border: '1px solid var(--line)',
          borderLeft: '4px solid var(--up)',
          borderRadius: 'var(--r-card)',
          padding: compact ? '14px 16px' : '20px 24px',
          marginBottom: 20,
          fontSize: compact ? 'var(--fs-5)' : 'var(--fs-3)',
          color: 'var(--ink)',
          lineHeight: 1.8,
          boxShadow: 'none',
        }}>
          <div style={{ fontWeight: 700, marginBottom: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: compact ? 'var(--fs-5)' : 'var(--fs-4)', color: 'var(--dim)', letterSpacing: 0.5 }}>本周核心结论 · KEY TAKEAWAYS</span>
            <Tag style={{ margin: 0 }}>自动生成</Tag>
          </div>
          {renderTextLines(conclusion)}
        </div>

        {renderExecutiveMetrics(data, compact)}

        {renderBusinessSummary(data, compact)}

        {/* 摘要卡片行 */}
        <Row gutter={[12, 12]} style={{ marginBottom: 20 }}>
          <Col xs={24} sm={12} md={8}>
            <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 16 } }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <LedgerIcon name="achievement" style={{ fontSize: 'var(--fs-3)', color: 'var(--graphite)' }} />
                <span className="metric-label">关键成果</span>
              </div>
              <div className="metric-value" style={{ fontSize: compact ? 'var(--fs-2)' : 'var(--fs-1)' }}>{achievementCount}</div>
              <div className="subtle-text" style={{ fontSize: 'var(--fs-6)' }}>本周新增</div>
            </Card>
          </Col>
          <Col xs={24} sm={12} md={8}>
            <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 16 } }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <LedgerIcon name="warn" style={{ fontSize: 'var(--fs-3)', color: riskCount > 0 ? 'var(--down)' : 'var(--dim)' }} />
                <span className="metric-label">风险事项</span>
              </div>
              <div className="metric-value" style={{ fontSize: compact ? 'var(--fs-2)' : 'var(--fs-1)', color: riskCount > 0 ? 'var(--down)' : 'var(--dim)' }}>{riskCount}</div>
              <div className="subtle-text" style={{ fontSize: 'var(--fs-6)' }}>{riskCount > 0 ? '需要关注' : '一切正常'}</div>
            </Card>
          </Col>
          <Col xs={24} sm={12} md={8}>
            <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: 16 } }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <LedgerIcon name="schedule" style={{ fontSize: 'var(--fs-3)', color: 'var(--downSoftText)' }} />
                <span className="metric-label">下周重点</span>
              </div>
              <div className="metric-value" style={{ fontSize: compact ? 'var(--fs-2)' : 'var(--fs-1)' }}>{nextWeekCount}</div>
              <div className="subtle-text" style={{ fontSize: 'var(--fs-6)' }}>已填写重点工作</div>
            </Card>
          </Col>
        </Row>

        {/* 本周关注 — 紧凑卡片网格 */}
        {week_attention.length > 0 && (
          <div style={{ marginBottom: 20 }}>
            <SectionHeader
              title="本周关注"
              subtitle={`${week_attention.length} 项 · 高优/需决策/风险`}
              icon={<LedgerIcon name="warn" style={{ color: 'var(--downSoftText)' }} />}
            />
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
              gap: 8,
            }}>
              {week_attention.map((p, idx) => {
                const reasons = [];
                if (p.priority === '高') reasons.push('高优先');
                if (p.decision_needed) reasons.push('需决策');
                if (p.status === '风险') reasons.push('风险');
                const isRisk = p.status === '风险';
                const progressColor = p.management_mode === 'continuous' ? 'var(--dim)' : getProgressColor(p.progress_pct);
                return (
                  <div key={idx} style={{
                    padding: compact ? '6px 10px' : '8px 12px',
                    borderRadius: 0,
                    // 本周关注卡：风险一律 --down 系（r7 M-20）
                    background: isRisk ? 'var(--downWash)' : 'var(--surface1)',
                    borderLeft: `3px solid ${isRisk ? 'var(--down)' : 'var(--line)'}`,
                    fontSize: compact ? 'var(--fs-6)' : 'var(--fs-5)',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4, gap: 8, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontWeight: 600, color: 'var(--ink)' }}>{p.name}</span>
                        <Tag color={isRisk ? 'var(--down)' : 'var(--mute)'} style={{ margin: 0, fontSize: 'var(--fs-6)', lineHeight: '16px', padding: '0 4px' }}>{p.dept_name}</Tag>
                      </div>
                      <span style={{ fontSize: 'var(--fs-6)', fontWeight: 700, color: progressColor, overflowWrap: 'anywhere', ...(p.management_mode === 'continuous' ? { flexBasis: '100%', lineHeight: 1.5 } : {}) }}>{weeklyProjectProgress(p)}</span>
                    </div>
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      {reasons.map((r, ri) => (
                        <span key={ri} style={{ fontSize: 'var(--fs-6)', color: isRisk ? 'var(--down)' : 'var(--dim)' }}>{r}</span>
                      ))}
                      {p.risk_desc && <span style={{ fontSize: 'var(--fs-6)', color: 'var(--down)' }}>— {p.risk_desc}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 重点工作进展（同组合并） */}
        <div className="section">
          <div className="section-title" style={{ fontSize: compact ? 'var(--fs-4)' : 'var(--fs-3)' }}>一、重点工作进展（更新 {project_progress.filter(p => !p._hidden).length} 项）</div>
          {project_progress.length > 0 ? (
            renderMergedTable(project_progress, { textTitle: '本周进展', textField: 'weekly_progress' })
          ) : (
            <p className="subtle-text">本周无更新项目</p>
          )}
        </div>

        {/* 风险与预警 */}
        <div className="section">
          <div className="section-title" style={{ fontSize: compact ? 'var(--fs-4)' : 'var(--fs-3)' }}>二、风险与预警</div>
          {riskProjects.length > 0 && (
            <>
              <h4 style={{ color: 'var(--down)', fontSize: compact ? 'var(--fs-5)' : 'var(--fs-4)' }}>风险项目（{riskProjects.length} 项）</h4>
              {isMobile ? (
                <div className="weekly-mobile-card-list">
                  {riskProjects.map((p, idx) => (
                    <div key={idx} className="weekly-mobile-card is-risk">
                      <div className="weekly-mobile-card-head">
                        <div className="weekly-mobile-title-wrap">
                          <div className="weekly-mobile-title">{p.name || '-'}</div>
                          <div className="weekly-mobile-meta">
                            <Tag style={{ margin: 0 }}>{p.dept_name || '未分组'}</Tag>
                            <Tag color="var(--down)" style={{ margin: 0 }}>风险</Tag>
                          </div>
                        </div>
                      </div>
                      <div className="weekly-mobile-field">
                        <div className="weekly-mobile-label">风险描述</div>
                        <div className="weekly-mobile-text">
                          <TextCell value={p.risk_desc} cellStyle={cellStyle} />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <table style={{ fontSize, tableLayout: 'fixed', width: '100%' }}>
                  <colgroup>
                    <col style={{ width: 80 }} />
                    <col style={{ width: 180 }} />
                    <col />
                  </colgroup>
                  <thead><tr><th>部门</th><th>项目名称</th><th>风险描述</th></tr></thead>
                  <tbody>
                    {riskProjects.map((p, idx) => (
                      <tr key={idx} style={{ background: 'var(--downWash)' }}><td>{p.dept_name}</td><td>{p.name}</td>
                        <td style={cellStyle}>
                          <TextCell value={p.risk_desc} cellStyle={cellStyle} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
          {severeWarnings.length > 0 && (
            <>
              <h4 style={{ color: 'var(--downSoftText)', marginTop: 16, fontSize: compact ? 'var(--fs-5)' : 'var(--fs-4)' }}>严重预警指标（{severeWarnings.length} 项）</h4>
              {isMobile ? (
                <div className="weekly-mobile-card-list">
                  {severeWarnings.map((w, idx) => (
                    <div key={idx} className="weekly-mobile-card is-warning">
                      <div className="weekly-mobile-card-head">
                        <div className="weekly-mobile-title-wrap">
                          <div className="weekly-mobile-title">{w.indicator || '-'}</div>
                          <div className="weekly-mobile-meta">
                            <Tag style={{ margin: 0 }}>{w.dept_name || '未分组'}</Tag>
                            <Tag color="var(--downSoft)" style={{ margin: 0 }}>{w.business_type || '-'}</Tag>
                          </div>
                        </div>
                        <div className="weekly-mobile-rate">{w.completion_rate}%</div>
                      </div>
                      <div className="weekly-mobile-field">
                        <div className="weekly-mobile-label">差额</div>
                        <div className="weekly-mobile-text">{w.gap || '-'}</div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <table style={{ fontSize }}>
                  <thead><tr><th>部门</th><th>业务类型</th><th>指标</th><th>完成率</th><th>差额</th></tr></thead>
                  <tbody>
                    {severeWarnings.map((w, idx) => (
                      <tr key={idx}><td>{w.dept_name}</td><td>{w.business_type}</td><td>{w.indicator}</td>
                      <td style={{ color: 'var(--down)', fontWeight: 600 }}>{w.completion_rate}%</td><td>{w.gap}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
          {/* 「无风险」是好消息，红=达成 → 用 --up；此前用 --down 等于把好消息画成风险（r7 M-20） */}
          {riskProjects.length === 0 && severeWarnings.length === 0 && (
            <p style={{ color: 'var(--up)' }}>本周无风险项目或严重预警指标</p>
          )}
        </div>

        {/* 下周重点工作（同组合并） */}
        <div className="section">
          <div className="section-title" style={{ fontSize: compact ? 'var(--fs-4)' : 'var(--fs-3)' }}>三、下周重点工作</div>
          {keyWorkItems.length > 0 ? (
            renderMergedTable(keyWorkItems, { textTitle: '下周重点工作', textField: 'next_week_focus' })
          ) : (
            <p className="subtle-text">暂无项目填写下周重点工作</p>
          )}
        </div>

        {/* 新增成果 */}
        <div className="section">
          <div className="section-title" style={{ fontSize: compact ? 'var(--fs-4)' : 'var(--fs-3)' }}>四、新增成果（{achievementCount} 项）</div>
          {new_achievements.length > 0 ? (
            isMobile ? (
              <div className="weekly-mobile-card-list">
                {new_achievements.map((a, idx) => (
                  <div key={idx} className="weekly-mobile-card">
                    <div className="weekly-mobile-card-head">
                      <div className="weekly-mobile-title-wrap">
                        <div className="weekly-mobile-title">{a.project_name || '-'}</div>
                        <div className="weekly-mobile-meta">
                          <Tag style={{ margin: 0 }}>{a.dept_name || '未分组'}</Tag>
                          <Tag style={{ margin: 0 }}>{a.achievement_type || '-'}</Tag>
                          <Tag color={a.priority === '高' ? 'var(--down)' : a.priority === '中' ? 'var(--downSoft)' : 'var(--mute)'} style={{ margin: 0 }}>{a.priority || '-'}</Tag>
                        </div>
                      </div>
                    </div>
                    <div className="weekly-mobile-field">
                      <div className="weekly-mobile-label">量化结果</div>
                      <div className="weekly-mobile-text">
                        <TextCell value={a.quantified_result} cellStyle={cellStyle} />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <table style={{ fontSize, tableLayout: 'fixed', width: '100%' }}>
                <colgroup>
                  <col style={{ width: 80 }} />
                  <col style={{ width: 180 }} />
                  <col style={{ width: 80 }} />
                  <col />
                  <col style={{ width: 60 }} />
                </colgroup>
                <thead><tr><th>部门</th><th>项目/工作</th><th>成果类型</th><th>量化结果</th><th>优先级</th></tr></thead>
                <tbody>
                  {new_achievements.map((a, idx) => (
                    <tr key={idx}><td>{a.dept_name}</td><td>{a.project_name}</td><td>{a.achievement_type}</td>
                      <td style={cellStyle}>
                        <TextCell value={a.quantified_result} cellStyle={cellStyle} />
                      </td>
                      <td><Tag color={a.priority === '高' ? 'var(--down)' : a.priority === '中' ? 'var(--downSoft)' : 'var(--mute)'}>{a.priority}</Tag></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : (
            <p className="subtle-text">本周无新增成果 — 请在「季度成果」页面录入，或项目完成时系统将自动生成草稿</p>
          )}
        </div>

        <div className="footer" style={{ marginTop: 20, borderTop: '1px solid var(--line)', paddingTop: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ color: 'var(--faint)', fontSize: 'var(--fs-5)' }}>本周报基础数据由系统自动汇总生成于 {data.generated_at}</span>
          <span style={{ color: 'var(--up)', fontSize: 'var(--fs-5)' }}>
            点击编辑按钮补充结论和复盘
          </span>
        </div>
      </div>
    );
  };

  const reportColumns = [
    { title: '周报周期', key: 'period', render: (_, r) => `${r.week_start} 至 ${r.week_end}` },
    { title: '生成时间', dataIndex: 'generated_at', key: 'generated' },
    {
      title: '操作',
      key: 'action',
      render: (_, record) => (
        <Space>
          <Button type="link" icon={<LedgerIcon name="eye" />} onClick={() => viewReport(record.id)} className="ui-control">查看</Button>
        </Space>
      )
    }
  ];

  return (
    <div className={["app-page weekly-report-page", 'ui-page-weeklyreport'].filter(Boolean).join(' ')}>
      <PageHeader help="weeklyReport"
        title="周报复盘"
        subtitle={inlineEditing
          ? (isMobile ? '点虚线框编辑，完成后保存' : '单行回车提交，多行回车换行 · ⌘ / Ctrl + 回车提交 · Esc 取消输入')
          : '周报自动汇总，保存后可投屏汇报或导出'}
        extra={[
          !inlineEditing && <Button key="ai_brief" icon={<LedgerIcon name="agent" />} onClick={() => window.__aiAssistant?.generateBriefing('brief', 'weekly_reports')} className="ui-control">AI 简报</Button>,
          canGenerateReport && (
            // 重新生成会刷新同周数据的正文（后端保留手工改过的结论与 PNG 区块设置，
            // 与周五 cron 同一合并口径），但仍会递增版本号，正在编辑的人保存时会撞 409。
            // 已有本周报告时保留二次确认；页面本身没加载出来时（latestError）禁用，
            // 因为那种时候用户的第一反应恰好是点它。
            <Popconfirm
              key="gen"
              title="按最新数据重新生成当前周报？"
              description={currentReport?.id
                ? '这一周已经有报告了。重新生成会用最新数据刷新正文；手工改过的结论与区块显隐设置会保留。'
                : '将按最新数据生成上一完整自然周的周报。'}
              okText="确认生成"
              cancelText="取消"
              disabled={!canGenerate || !currentReport?.id}
              onConfirm={handleGenerate}
            >
              <Button
                type={currentReport?.id ? 'default' : 'primary'}
                icon={<LedgerIcon name="report" />}
                loading={generating}
                disabled={!canGenerate}
                onClick={currentReport?.id ? undefined : handleGenerate}
               className="ui-control">
                生成周报
              </Button>
            </Popconfirm>
          ),
          currentReport?.id && activeTab === 'current' && !inlineEditing && (
            <Button key="present" type="primary" icon={<LedgerIcon name="play" />} disabled={!canProject}
              title="投屏汇报（P）" aria-keyshortcuts="P" onClick={() => setProjecting({ html: preview.html, sections: saved.sections })} className="ui-control">
              投屏汇报
            </Button>
          ),
          canEditReport && activeTab === 'current' && !inlineEditing && (
            <Tooltip key="edit" title="在报告上直接点文字修改">
              <Button icon={<LedgerIcon name="edit" />} disabled={!canStartEdit} onClick={startInlineEdit} className="ui-control">编辑内容</Button>
            </Tooltip>
          ),
          inlineEditing && !currentReport?.id && (
            <Button key="cancel" disabled={saving} onClick={cancelInlineEdit} className="ui-control">取消</Button>
          ),
          // 桌面端导出入口已收进右栏「导出与分发」；移动端仍用下拉
          currentReport && isMobile && (
            <ExportButtons
              key="export"
              isMobile={isMobile}
              currentReport={currentReport}
              canEditReport={canEditReport}
              editing={inlineEditing}
              editDisabled={busy || editing}
              panelDisabled={!canStartEdit || !renderedData}
              exportingPng={exportingPng}
              onImages={openImages}
              onCustomize={startInlineEdit}
              onCustomizePanel={() => { if (canStartEdit && renderedData) openEditor(); }}
              onSections={openSections}
              onPng={() => handleExportPng(currentReport)}
              onWord={() => handleExportDoc()}
              onMd={() => handleExportMarkdown()}
            />
          ),
        ]}
      />

      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: 'current',
            label: '当前周报',
            children: (
              <>
              <div className="report-split">
                <div style={{ minWidth: 0 }}>
          {latestState === 'loading' ? (
            <div role="status" style={{ textAlign: 'center', padding: 36 }}><Spin /> 正在读取最新周报…</div>
          ) : generating ? (
            <div style={{ textAlign: 'center', padding: isMobile ? 36 : 80 }}>
              <Spin size="large" />
              <div style={{ marginTop: 16, color: 'var(--dim)', fontSize: 'var(--fs-4)' }}>正在生成周报...</div>
              <StepProgress steps={['汇总数据', '整理内容', '排版输出']} current={genStep} style={{ maxWidth: 360, margin: '20px auto 0' }} />
            </div>
          ) : currentReport ? (
            /* 预览与导出 PNG 用同一模板+同一份数据渲染，所见即所得 */
            currentReport.id ? (
              <div className="content-resolve" style={{ background: 'var(--sunk)', padding: isMobile ? 8 : 24, borderRadius: 0 }}>
                {(canEditReport || inlineEditing || isMobile) && (
                  <div className={inlineEditing ? 'weekly-tools is-editing' : 'weekly-tools'}
                    onMouseDown={e => { if (inlineEditing && e.target.closest('button')) e.preventDefault(); }}>
                    <div className="weekly-tool-status">
                      {inlineEditing
                        ? <span role="status">已修改 {inlineChangeCount} 处{pendingText && ' · 输入中'}</span>
                        : <span>{base.week_start} 至 {base.week_end}</span>}
                      {isMobile && (
                        <Button size="small" aria-pressed={actualSize} onClick={() => setActualSize(prev => !prev)}>
                          {actualSize ? '适应宽度' : '原尺寸'}
                        </Button>
                      )}
                    </div>
                    {inlineEditing && (
                      <>
                        <Button size="small" icon={<LedgerIcon name="rollback" />} disabled={saving || (!edits.length && !pendingText)}
                          onClick={undo}>撤销</Button>
                        <Button size="small" disabled={saving || (!pendingText && !countChanges({}, draft.overrides))}
                          onClick={resetOverrides}>{isMobile ? '重置改写' : '重置全部改写'}</Button>
                      </>
                    )}
                    {canEditReport && (
                      <Button size="small" disabled={!canAdjust} onClick={openSections}>
                        {hiddenCount ? (isMobile ? `隐藏 ${hiddenCount} 栏` : `已隐藏 ${hiddenCount} 个栏目 · 管理/恢复`) : '区块'}
                      </Button>
                    )}
                    {canEditReport && (
                      <Button size="small" disabled={!canAdjust || !renderedData} onClick={openEditor}>批量编辑</Button>
                    )}
                    {inlineEditing && (
                      <>
                        <Button size="small" disabled={!canAdjust || !renderedData} onClick={projectDraft}>投屏预览（草稿）</Button>
                        <div className="weekly-actions">
                          <Button size="small" disabled={saving} onClick={cancelInlineEdit}>取消</Button>
                          {canEditReport && (
                            <Button size="small" type="primary" icon={<LedgerIcon name="save" />} onClick={saveInlineEdit}
                              disabled={!!rebase.current} loading={saving}>保存</Button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
                <WeeklyReportCanvas
                  ref={canvasRef}
                  key={previewKey}
                  saving={saving}
                  reportId={currentReport.id}
                  scale={isMobile && actualSize ? 'actual' : 'fit'}
                  refreshKey={previewKey}
                  editing={inlineEditing}
                  onLoaded={previewLoaded}
                  draft={draft}
                  saved={saved.overrides}
                  hiddenRows={hiddenRows}
                  onPending={setPendingText}
                  onEdit={handleInlineEdit}
                  onHide={handleInlineHide}
                  onHideSection={handleInlineHideSection}
                />
                <ReminderFootnote data={currentReport?.content?.reminder_effectiveness} />
              </div>
            ) : (
              /* 部门口径是不落库的预览（无 id），无法走服务端渲染，保留原有明细视图 */
              <div className="content-resolve" style={{ background: 'var(--sunk)', padding: isMobile ? 8 : 24, borderRadius: 0 }}>
                {renderReportContent(currentReport.content || currentReport)}
              </div>
            )
          ) : latestState === 'error' ? (
            <EmptyState variant="error" title="周报没能加载出来" reason={latestError}
              extra={<Button onClick={fetchLatestReport} className="ui-control">重试</Button>} />
          ) : (
            <EmptyState variant="report" title="还没有周报" reason="当前周期尚未生成周报。点击页头「生成周报」汇总本周数据。" />
          )}
                </div>
                {!isMobile && (
                  <ReportSideRail
                    report={currentReport}
                    exporting={exportingPng}
                    editing={inlineEditing}
                    hiddenCount={hiddenRows.length + Object.values(draft.hidden).reduce((n, hide) => n + (hide ? 1 : -1), 0)}
                    sectionsOff={hiddenCount}
                    history={reports}
                    onOpenHistory={(h) => viewReport(h.id)}
                    actions={{
                      png: currentReport?.id && !editing && !busy ? () => handleExportPng(currentReport) : null,
                      word: busy || editing ? null : () => handleExportDoc(),
                      md: busy || editing ? null : () => handleExportMarkdown(),
                      images: busy || editing ? null : openImages,
                      sections: canAdjust ? openSections : null,
                      edit: canStartEdit ? startInlineEdit : null,
                    }}
                  />
                )}
              </div>
              </>
            ),
          },
          {
            key: 'history',
            label: '历史周报', disabled: inlineEditing,
            children: (
              <>
          <PanelCard className="surface-card ui-card">
            <Table dataSource={reports} columns={reportColumns} rowKey="id" scroll={{ x: 'max-content' }}  className="ui-table"/>
          </PanelCard>
              </>
            ),
          },
        ]}
       className="ui-tabs"/>

      <SurfaceModal
        title={historyReport ? `周报：${historyReport.week_start} 至 ${historyReport.week_end}` : '周报详情'}
        open={!!historyDetail}
        onCancel={() => setHistoryDetail(null)}
        width={isMobile ? 'calc(100vw - 24px)' : 900}
        footer={[
          <Button key="close" onClick={() => setHistoryDetail(null)} className="ui-control">关闭</Button>,
          <Button key="png" icon={<LedgerIcon name="fileImage" />} disabled={!historyReport || exportingPng} loading={exportingPng} onClick={() => handleExportPng(historyReport)} className="ui-control">导出 PNG</Button>,
          <Button key="word" disabled={!historyReport} icon={<LedgerIcon name="fileDoc" />} onClick={() => handleExportDoc(historyReport?.content || historyReport)} className="ui-control">导出 Word</Button>,
          <Button key="md" disabled={!historyReport} icon={<LedgerIcon name="fileMd" />} onClick={() => handleExportMarkdown(historyReport?.content || historyReport)} className="ui-control">导出 MD</Button>,
        ]}
      >
        <div style={{ background: 'var(--sunk)', padding: isMobile ? 8 : 20, borderRadius: 0, maxHeight: isMobile ? '72vh' : '70vh', overflowY: 'auto' }}>
          {historyDetail?.error ? (
            <EmptyState compact variant="error" title="周报详情加载失败" reason={historyDetail.error}
              extra={<Button onClick={() => viewReport(historyDetail.id)}>重试</Button>} />
          ) : historyReport ? renderReportContent(historyReport.content || historyReport, true)
            : historyDetail && <div role="status"><Spin size="small" /> 正在加载周报…</div>}
        </div>
      </SurfaceModal>

      <ConfigProvider modal={{ className: 'weekly-attachments' }}>
        <ReportImagesDrawer
          open={imagesDrawerOpen}
          onClose={() => setImagesDrawerOpen(false)}
          reportId={currentReport?.id}
          projects={base?.project_progress || []}
        />
      </ConfigProvider>

      {projecting && (
        <WeeklyReportProjectionModal {...projecting} onClose={() => setProjecting(null)} />
      )}
      {editorOpen && (
        <WeeklyReportEditor
          onClose={() => setEditorOpen(false)}
          rendered={renderedData}
          baseData={editorPreview?.baseData}
          initial={draft.overrides}
          saved={saved.overrides}
          sections={sections}
          inline={inlineEditing}
          saving={saving}
          onApply={overrides => applyPanel({ ...draft, overrides }, setEditorOpen)}
        />
      )}

      <SurfaceModal
        title="重置全部手动改写？"
        open={resetOpen}
        onCancel={() => setResetOpen(false)}
        onOk={confirmReset} okText="重置全部" cancelText="继续编辑"
        okButtonProps={{ danger: true }} focusTriggerAfterClose={false}
        afterClose={() => canvasRef.current?.pauseActive(false)}
      >
        将恢复自动生成的原文，隐藏设置保持不变。当前输入也会重置。
      </SurfaceModal>

      <SurfaceModal
        title="周报已被他人修改"
        open={!!conflict}
        onCancel={() => { if (!saving) setConflict(null); }}
        maskClosable={false} keyboard={!saving} closable={!saving}
        footer={[
          <Button key="discard" danger disabled={saving} onClick={() => recoverConflict(false)}>放弃本地草稿并刷新</Button>,
          <Button key="merge" type="primary" loading={saving} onClick={() => recoverConflict(true)}>拉取最新周报并合并我的改写</Button>,
        ]}
      >
        其他人的修改已保存。合并时，同一字段以你的改写为准，其他字段保留最新内容。核对后再保存。
      </SurfaceModal>

      <SurfaceModal
        title="周报区块"
        open={sectionsOpen}
        onCancel={() => { if (!saving) setSectionsOpen(false); }}
        keyboard={!saving} closable={!saving} maskClosable={!saving}
        cancelButtonProps={{ disabled: saving }}
        okButtonProps={{ disabled: !sectionsDirty }}
        onOk={() => applyPanel(sectionsDraft, setSectionsOpen)}
        okText={inlineEditing ? '应用到画布' : '保存'}
        cancelText="取消"
        confirmLoading={saving}
        dirty={sectionsDirty}
        width={560}
      >
        <div className="weekly-panel-note">
          预览、投屏和 PNG 共用这些设置。没有数据的栏目会自动跳过。
        </div>
        <div className="weekly-sections">
          {sectionDefs.map(({ key, label }) => (
            <div key={key}>
              <span>{label}</span>
              <Switch
                aria-label={label}
                disabled={saving}
                checked={sectionsDraft?.sections[key] !== false}
                onChange={visible => toggleSection(key, visible)}
              />
            </div>
          ))}
        </div>
        {hiddenRows.length > 0 && (
          <>
            <h4>已隐藏的条目</h4>
            {hiddenRows.map(({ key, label }) => (
              <div key={key} className="weekly-restore-row">
                <span>{label}</span>
                <Button size="small" disabled={saving} onClick={() => setSectionsDraft(prev => {
                  const hidden = { ...prev.hidden };
                  if (hidden[key] === false) delete hidden[key];
                  else hidden[key] = false;
                  return { ...prev, hidden };
                })}>{sectionsDraft?.hidden[key] === false ? '撤销恢复' : '恢复'}</Button>
              </div>
            ))}
          </>
        )}
      </SurfaceModal>
    </div>
  );
}

export default WeeklyReportPage;
