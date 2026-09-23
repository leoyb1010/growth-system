import SurfaceModal from '../components/ui/SurfaceModal';
import React, { useEffect, useState, useRef, useCallback } from 'react';
import { Button, Card, Table, Tag, message, Tabs, Empty, Modal, Space, Row, Col, Input, Tooltip, Progress, Spin, Grid, Dropdown, Switch, Popconfirm } from 'antd';
import { notifyFetchError } from '../utils/constants';

import { api, getAccessToken, useAuth } from '../hooks/useAuth';
import { can } from '../permissions/ability';
import ReportImagesDrawer from '../components/ReportImagesDrawer';
import WeeklyReportCanvas from '../components/WeeklyReportCanvas';
import WeeklyReportEditor from '../components/WeeklyReportEditor';
import EmptyState from '../components/EmptyState';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import Sparkline from '../components/ui/Sparkline';
import MiniMetric from '../components/ui/MiniMetric';
import SectionHeader from '../components/ui/SectionHeader';
import StepProgress from '../components/ui/motion/StepProgress';
import { getProgressColor } from '../utils/constants';
import ReportSideRail from '../components/ui/ReportSideRail';
import LedgerIcon from '../components/ui/LedgerIcon';
import { paceColorOf } from '../components/ui/KpiTable';
import { fmtYuan, fmtSignedYuan, fmtCount, fmtSignedCount, fmtRatioPct } from '../utils/format';
import useUnsavedGuard from '../hooks/useUnsavedGuard';
import { confirmDiscard } from '../utils/unsavedGuard';

const { TextArea } = Input;
/**
 * 周报着色（r7 M-4）
 * status = 后端算好的 progress_status（周报的部门汇总 gmv / others 都带，
 * 见 weeklyReportService.paceOf）。反向指标（客诉率）必须吃它：
 * 拿原始 completion_rate 自己判，2%/5% 这种健康值会被染成落后绿。
 * 老周报快照没有这个字段 → paceColorOf 内部回退到「完成率 vs 时间进度」。
 */
const paceColor = (rate, timeProgress, text = false, status) => paceColorOf(status, rate, timeProgress, text);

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

const EditableCell = React.memo(function EditableCell({ editing, value, path, rows = 2, onChange, cellStyle }) {
  if (!editing) return <span style={cellStyle}>{renderTextLines(value)}</span>;
  return (
    <TextArea
      value={value || ''}
      onChange={e => onChange(path, e.target.value)}
      autoSize={{ minRows: rows, maxRows: 6 }}
      style={{ fontSize: 'var(--fs-5)' }}
    />
  );
});

// 数字格式统一走 utils/format（2026-09-23 v1.101.0）：缺失显示「—」而不是 0；金额只写「万元/元」、不再拼 ¥
// （旧 fmtMoney 自带「万元」、调用处又加 ¥，外发周报里是「¥12.3 万元」）；计数不再误用金额格式。
const fmtPercent = fmtRatioPct;

const fmtDayOverDayPct = (value) => {
  if (value == null) return '前日为0';
  const n = Number(value) || 0;
  return `${n.toFixed(Math.abs(n) >= 10 ? 1 : 2)}%`;
};

const fmtCpsDayOverDay = (cps) => {
  const d = cps?.day_over_day || {};
  if (!d.current_date) return '暂无日环比';
  return `${fmtSignedYuan(d.actual_amount_delta)}（${fmtDayOverDayPct(d.actual_amount_delta_pct)}）`;
};

/**
 * 同组 rowSpan 合并辅助函数
 * 返回带 rowSpan 信息的数组，同 dept_name 连续行的部门列合并
 */
function addRowSpan(items) {
  if (!items || items.length === 0) return [];
  // 按 dept_name 分组，保持原始顺序
  const result = items.map(item => ({ ...item, deptRowSpan: 0 }));
  let i = 0;
  while (i < result.length) {
    const dept = result[i].dept_name;
    let j = i;
    while (j < result.length && result[j].dept_name === dept) j++;
    // i ~ j-1 是同一组
    result[i].deptRowSpan = j - i;
    i = j;
  }
  return result;
}

function WeeklyReportPage() {
  const { isAdmin, role } = useAuth();
  const [reports, setReports] = useState([]);
  const [currentReport, setCurrentReport] = useState(null);
  const [latestError, setLatestError] = useState(null);
  const [generating, setGenerating] = useState(false);
  const [genStep, setGenStep] = useState(0);
  const [exportingPng, setExportingPng] = useState(false);
  const reportRef = useRef(null);
  const screens = Grid.useBreakpoint();
  const isMobile = screens.md === false || (typeof window !== 'undefined' && window.innerWidth < 768);

  const [historyModalVisible, setHistoryModalVisible] = useState(false);
  const [historyReport, setHistoryReport] = useState(null);

  // 编辑模式
  const [editing, setEditing] = useState(false);
  const [editData, setEditData] = useState(null);
  const [saving, setSaving] = useState(false);
  const [imagesDrawerOpen, setImagesDrawerOpen] = useState(false);

  // 新版预览 / 内容自定义
  const [previewKey, setPreviewKey] = useState(0);      // 保存后 +1 触发预览重取
  const [inlineEditing, setInlineEditing] = useState(false);  // 就地编辑开关
  const [inlineDraft, setInlineDraft] = useState({});          // 就地编辑收集的改动(路径 → 文案)
  const [hiddenDraft, setHiddenDraft] = useState({});          // 条目隐藏(定位键 → 是否隐藏)
  const [sectionDraft, setSectionDraft] = useState({});        // 栏目隐藏(区块 key → 是否隐藏)
  const [renderedData, setRenderedData] = useState(null); // 当前生效的渲染数据（供编辑面板回显）
  const [editorOpen, setEditorOpen] = useState(false);

  // 导出图区块显隐（与后端 reportDataAdapter.SECTION_KEYS 保持一致）
  const [sectionsOpen, setSectionsOpen] = useState(false);
  const [sectionsDraft, setSectionsDraft] = useState(null);
  const [savingSections, setSavingSections] = useState(false);

  // 写周报的准入只有这一个表达式：进入就地编辑、保存/取消按钮、移动端「更多」里的
  // 编辑类菜单项、右栏的编辑与区块入口都必须读它。
  // 两边条件一旦分叉（桌面按 isAdmin 收、移动端菜单不收），非授权用户在手机上点进编辑态后
  // 保存/取消根本不渲染 —— 人被困在可编辑画布里，只能刷新页面，改动全丢。
  const canEditReport = isAdmin && !!currentReport?.id;
  const canGenerateReport = can(role, 'weekly_report.generate');

  // 表格单元格样式
  const cellStyle = { whiteSpace: 'pre-wrap', wordBreak: 'break-word' };

  // 固定列宽样式（解决3-4个字就换行的问题）
  const colStyles = {
    dept: { width: 80, minWidth: 80, whiteSpace: 'nowrap' },
    name: { width: 180, minWidth: 120 },
    text: cellStyle,
    progress: { width: 100, minWidth: 80, textAlign: 'center' },
    status: { width: 70, minWidth: 70, textAlign: 'center' },
  };

  useEffect(() => {
    fetchReports();
    fetchLatestReport();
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

  const fetchLatestReport = async () => {
    try {
      const res = await api.get('/weekly-reports/latest');
      if (res.code === 0) {
        setCurrentReport(res.data);
        setLatestError(null);
      }
    } catch (err) {
      // 后端这三种响应的 body 长得一样（都是 code:1），只有 HTTP 状态能区分：
      //   400「暂无周报数据」/ 404「暂无可见周报数据」 = 真的没有，渲染空态；
      //   500「获取最新周报失败」/ 403 / 网络失败(__status=0) = 故障，必须显式报错。
      // 靠 code===1 判空态会把 500 也当成「还没有周报」——把故障说成没数据。
      const status = err?.__status;
      if (status === 400 || status === 404) { setLatestError(null); return; }
      setLatestError(notifyFetchError(err, '获取最新周报失败'));
    }
  };

  const handleGenerate = async () => {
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
        fetchReports();
      } else {
        message.error(res.message || '生成周报失败');
      }
    } catch (err) {
      console.error('生成周报失败:', err);
      message.error(typeof err === 'string' ? err : '生成周报失败，请稍后重试');
    } finally {
      stepTimers.forEach(clearTimeout);
      setGenerating(false);
    }
  };

  const viewReport = async (id) => {
    try {
      const res = await api.get(`/weekly-reports/${id}`);
      if (res.code === 0) {
        setHistoryReport(res.data);
        setHistoryModalVisible(true);
      }
    } catch (err) {
      notifyFetchError(err, '获取周报详情失败');
    }
  };

  // ===== 编辑模式 =====
  const getContent = () => currentReport?.content || currentReport;

  const handleStartEdit = () => {
    const content = getContent();
    if (!content) return;
    const draft = JSON.parse(JSON.stringify(content));
    // 旧格式规范化：下周重点工作数据来自 next_week_focus.upcoming_projects 时，
    // 编辑/隐藏路径硬编码 next_week_key_work，若该字段缺失会写出畸形数据并静默丢失。
    // 进入编辑态时先把旧格式拷贝为 next_week_key_work 数组，保证新旧两种 content_json 编辑都不丢数据。
    if (!Array.isArray(draft.next_week_key_work) && Array.isArray(draft.next_week_focus?.upcoming_projects)) {
      draft.next_week_key_work = draft.next_week_focus.upcoming_projects;
    }
    setEditData(draft);
    setEditing(true);
  };

  const handleCancelEdit = () => {
    setEditData(null);
    setEditing(false);
  };

  // ===== 导出图区块显隐 =====
  // 与后端 src/services/reportDataAdapter.js 的 SECTION_KEYS/SECTION_LABELS 对应，改动需同步两处。
  const PNG_SECTIONS = [
    { key: 'headline', label: '顶部季度概览', hint: '季度累计、完成率、本周新增' },
    { key: 'summary', label: '本周经营摘要', hint: '一段结论 + 4 个完成率' },
    { key: 'primary', label: '主要指标', hint: '部门 GMV、部门预估利润大卡' },
    { key: 'secondary', label: '其他业务指标', hint: '各组 GMV、学习会员、CPS GMV 等明细表' },
    { key: 'highlights', label: '本周业务表现', hint: '总量 / 结构 / 业务三条' },
    { key: 'cps', label: 'CPS 业务速览', hint: '实收、客单价、Top 渠道' },
    { key: 'works', label: '重点工作汇报', hint: '默认 4 项，本周进展与下周安排' },
    { key: 'nextFocus', label: '下周汇报重点', hint: '页脚一行' },
  ];

  const openSections = () => {
    if (!canEditReport) return;   // 区块配置最终写回 content_json，与编辑同一道门
    const saved = (currentReport?.content || currentReport)?.png_sections || {};
    const draft = {};
    PNG_SECTIONS.forEach(s => { draft[s.key] = saved[s.key] !== false; });
    setSectionsDraft(draft);
    setSectionsOpen(true);
  };

  const handleSaveSections = async () => {
    if (!currentReport?.id || !sectionsDraft) return;
    setSavingSections(true);
    try {
      // 基于当前(可能正在编辑的)内容写回，避免覆盖未保存的正文改动
      const base = (editing && editData) ? editData : (currentReport.content || currentReport);
      const nextContent = { ...base, png_sections: sectionsDraft };
      // base_rev：并发编辑乐观锁，版本不符后端回 409（两端先后编辑不再互抹）
      const res = await api.put(`/weekly-reports/${currentReport.id}/content`, { content_json: nextContent, base_rev: Number(base?.content_rev) || 0 });
      if (res.code === 0) {
        nextContent.content_rev = res.data?.content_rev ?? nextContent.content_rev;
        message.success('导出区块已保存，下次导出 PNG 生效');
        setCurrentReport(prev => ({ ...prev, content: nextContent, ...nextContent }));
        if (editing) setEditData(nextContent);
        setPreviewKey(k => k + 1);
        setSectionsOpen(false);
      } else {
        message.error(res.message || '保存失败');
      }
    } catch (err) {
      notifyFetchError(err, '保存失败');
    } finally {
      setSavingSections(false);
    }
  };

  // 就地编辑：画布回传「数据路径 → 新文案」，按路径写进 png_overrides
  const handleInlineEdit = useCallback((path, text) => {
    setInlineDraft(prev => (prev[path] === text ? prev : { ...prev, [path]: text }));
  }, []);

  // 隐藏/恢复某一条：定位键形如 project_progress#12 或 key_changes@3
  const handleInlineHide = useCallback((key, hidden) => {
    setHiddenDraft(prev => ({ ...prev, [key]: hidden }));
  }, []);

  // 整栏隐藏/显示
  const handleInlineHideSection = useCallback((key, hidden) => {
    setSectionDraft(prev => ({ ...prev, [key]: hidden }));
  }, []);

  const startInlineEdit = () => {
    if (!canEditReport) return;   // 与保存/取消按钮同一个条件，杜绝"进得去出不来"
    setInlineDraft({}); setHiddenDraft({}); setSectionDraft({}); setInlineEditing(true);
  };
  // 就地编辑的改动数：保存按钮上的「（N 处）」与离开/取消前的确认都读它
  const inlineChangeCount = Object.keys(inlineDraft).length + Object.keys(hiddenDraft).length + Object.keys(sectionDraft).length;
  // 有改动时切页、关标签页先确认（2026-09-23 v1.101.0）
  useUnsavedGuard(inlineEditing && inlineChangeCount > 0, `周报有 ${inlineChangeCount} 处修改还没保存，离开会全部丢掉。`);
  // 「取消」紧挨着「保存（N 处）」：有改动时先问一句，别让一次误点清空一整轮编辑
  const cancelInlineEdit = async () => {
    if (inlineChangeCount > 0 && !(await confirmDiscard({
      title: '放弃这次的周报修改？',
      content: `有 ${inlineChangeCount} 处修改还没保存，取消会全部丢掉。`,
      okText: '放弃修改',
    }))) return;
    setInlineDraft({}); setHiddenDraft({}); setSectionDraft({}); setInlineEditing(false); setPreviewKey(k => k + 1);
  };

  const saveInlineEdit = async () => {
    if (!currentReport?.id) return;
    const paths = Object.keys(inlineDraft);
    const hideKeys = Object.keys(hiddenDraft);
    const secKeys = Object.keys(sectionDraft);
    if (!paths.length && !hideKeys.length && !secKeys.length) { setInlineEditing(false); message.info('没有改动'); return; }
    setSaving(true);
    try {
      const base = currentReport.content || currentReport;
      // 把扁平路径(如 works.2.now)展开成嵌套结构，合并进已有的 png_overrides
      const ov = JSON.parse(JSON.stringify(base.png_overrides || {}));
      paths.forEach(path => {
        const keys = path.split('.');
        let cur = ov;
        keys.forEach((k, i) => {
          if (i === keys.length - 1) { cur[k] = inlineDraft[path]; return; }
          const nextIsIndex = /^\d+$/.test(keys[i + 1]);
          if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = nextIsIndex ? [] : {};
          cur = cur[k];
        });
      });
      // 栏目隐藏：写回 png_sections（false = 该栏不进报告）
      const sections = { ...(base.png_sections || {}) };
      secKeys.forEach(k => { sections[k] = !sectionDraft[k]; });
      // 条目隐藏：写回源数组元素的 _hidden（沿用系统原有约定，导出与预览都会跳过）
      const nextContent = { ...base, png_overrides: ov, png_sections: sections };
      hideKeys.forEach(key => {
        const m = key.match(/^([\w.]+)([#@])(.+)$/);
        if (!m) return;
        const [, listPath, kind, ref] = m;
        // 支持 risk_and_warnings.risk_projects 这类嵌套路径
        const segs = listPath.split('.');
        let parent = nextContent;
        for (let i = 0; i < segs.length - 1; i++) {
          parent[segs[i]] = Array.isArray(parent[segs[i]]) ? [...parent[segs[i]]] : { ...(parent[segs[i]] || {}) };
          parent = parent[segs[i]];
        }
        const last = segs[segs.length - 1];
        const list = parent[last];
        if (!Array.isArray(list)) return;
        const copy = list.map(x => ({ ...x }));
        const idx = kind === '#'
          ? copy.findIndex(x => String(x.id) === String(ref))
          : Number(ref);
        if (idx >= 0 && copy[idx]) copy[idx]._hidden = hiddenDraft[key];
        parent[last] = copy;
      });
      const res = await api.put(`/weekly-reports/${currentReport.id}/content`, { content_json: nextContent, base_rev: Number(base?.content_rev) || 0 });
      if (res.code === 0) {
        nextContent.content_rev = res.data?.content_rev ?? nextContent.content_rev;
        const parts = [];
        if (paths.length) parts.push(`${paths.length} 处文案`);
        if (hideKeys.length) parts.push(`${hideKeys.length} 条显隐`);
        if (secKeys.length) parts.push(`${secKeys.length} 栏显隐`);
        message.success(`已保存 ${parts.join(' + ')}，导出 PNG 同步生效`);
        setCurrentReport(prev => ({ ...prev, content: nextContent, ...nextContent }));
        setInlineDraft({});
        setHiddenDraft({});
        setSectionDraft({});
        setInlineEditing(false);
        setPreviewKey(k => k + 1);
      } else {
        message.error(res.message || '保存失败');
      }
    } catch (e) {
      notifyFetchError(e, '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!currentReport?.id || !editData) return;
    setSaving(true);
    try {
      const res = await api.put(`/weekly-reports/${currentReport.id}/content`, { content_json: editData, base_rev: Number(editData?.content_rev) || 0 });
      if (res.code === 0) {
        // 不可变写法：原来直接 `editData.content_rev = …` 就地改 state 对象，
        // React 认不出变化（引用没变），下一次保存拿到的 base_rev 到底新不新全靠运气；
        // 而紧接着又把这个同一引用塞进 currentReport，两处 state 从此共享同一对象。
        const savedData = res.data?.content_rev !== undefined
          ? { ...editData, content_rev: res.data.content_rev }
          : editData;
        message.success('周报内容保存成功');
        setCurrentReport(prev => ({ ...prev, content: savedData, ...savedData }));
        setPreviewKey(k => k + 1);
        setEditing(false);
        setEditData(null);
      } else {
        message.error(res.message || '保存失败');
      }
    } catch (err) {
      notifyFetchError(err, '保存失败');
    } finally {
      setSaving(false);
    }
  };

  // 编辑辅助：只沿 path 做结构化浅拷贝更新 editData。
  // 旧实现每次按键都 JSON.parse(JSON.stringify(prev)) 深拷贝整份周报 JSON，编辑大周报时明显卡顿。
  // useCallback 稳定引用，配合 EditableCell 的 React.memo 减少重渲染。
  const updateEditField = useCallback((path, value) => {
    setEditData(prev => {
      if (!prev) return prev;
      const next = Array.isArray(prev) ? [...prev] : { ...prev };
      let obj = next;
      for (let i = 0; i < path.length - 1; i++) {
        const key = path[i];
        const child = obj[key];
        obj[key] = Array.isArray(child) ? [...child] : { ...(child || {}) };
        obj = obj[key];
      }
      obj[path[path.length - 1]] = value;
      return next;
    });
  }, []);

  // ===== 导出功能 =====

  const handleExportPng = async () => {
    if (!currentReport?.id) {
      message.error('无周报数据，无法导出');
      return;
    }
    if (exportingPng) return; // 防连点：一次导出未完成前忽略后续点击（后端 puppeteer 有并发上限，连点只会排队堆积）
    setExportingPng(true);
    try {
      message.loading({ content: '正在生成 PNG（后端渲染中）...', key: 'png_export', duration: 0 });
      const token = getAccessToken();
      const apiBase = import.meta.env.REACT_APP_API_URL || import.meta.env.VITE_API_URL || '';
      // 加时间戳 + no-store：彻底绕过浏览器/中间层任何缓存，保证每次导出都是后端最新渲染
      const res = await fetch(`${apiBase}/api/weekly-reports/${currentReport.id}/png?t=${Date.now()}`, {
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
      const c = currentReport?.content || currentReport;
      link.download = `增长组周报_${c?.week_start || ''}_${c?.week_end || ''}.png`;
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

  // ===== 兼容旧周报：management_comment 合并到 week_conclusion =====
  const getConclusion = (data) => {
    const auto = data.week_conclusion || '';
    const manual = data.management_comment || '';
    if (!auto && !manual) return '';
    if (!manual) return auto;
    if (!auto) return manual;
    return auto + '\n\n✍' + manual;
  };

  const renderStatus = (status) => (
    status === '风险'
      ? <Tag color="var(--down)" style={{ margin: 0 }}>风险</Tag>
      : <Tag style={{ margin: 0 }}>{status || '-'}</Tag>
  );

  const renderMobileProjectCards = (items, columns, editPathPrefix, visibleWithIdx, showHideCol) => (
    <div className="weekly-mobile-card-list">
      {visibleWithIdx.map((p, rowIdx) => {
        const origIdx = p._origIdx !== undefined ? p._origIdx : rowIdx;
        const progress = Number(p.progress_pct || 0);
        const progressColor = getProgressColor(progress);
        return (
          <div key={origIdx} className={`weekly-mobile-card${p.status === '风险' ? ' is-risk' : ''}`}>
            <div className="weekly-mobile-card-head">
              <div className="weekly-mobile-title-wrap">
                <div className="weekly-mobile-title">{p.name || '-'}</div>
                <div className="weekly-mobile-meta">
                  <Tag style={{ margin: 0 }}>{p.dept_name || '未分组'}</Tag>
                  {renderStatus(p.status)}
                </div>
              </div>
              {showHideCol && (
                <Tooltip title="隐藏此项目（导出时不显示）">
                  <Button
                    type="text"
                    size="small"
                    icon={<LedgerIcon name="eyeOff" />}
                    style={{ color: 'var(--faint)', flexShrink: 0 }}
                    onClick={() => updateEditField([...editPathPrefix, origIdx, '_hidden'], true)}
                   className="ui-control"/>
                </Tooltip>
              )}
            </div>

            <div className="weekly-mobile-progress">
              <span>进度</span>
              <Progress
                percent={progress}
                size="small"
                strokeColor={progressColor}
                format={() => `${progress}%`}
              />
            </div>

            <div className="weekly-mobile-field">
              <div className="weekly-mobile-label">{columns.textTitle}</div>
              <div className="weekly-mobile-text">
                <EditableCell
                  editing={editing}
                  value={items[origIdx][columns.textField]}
                  path={[...editPathPrefix, origIdx, columns.textField]}
                  rows={3}
                  onChange={updateEditField}
                  cellStyle={cellStyle}
                />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );

  // ===== 带同组合并的表格渲染 =====
  const renderMergedTable = (items, columns, editPathPrefix) => {
    if (!items || items.length === 0) return null;
    // 过滤隐藏项后做 rowSpan 合并；保留原始索引用于 EditableCell path
    const visibleWithIdx = items.map((item, idx) => ({ ...item, _origIdx: idx })).filter(item => !item._hidden);
    if (visibleWithIdx.length === 0) return <p className="subtle-text">所有项目已隐藏</p>;
    const rows = addRowSpan(visibleWithIdx);
    const showHideCol = editing && ['project_progress', 'next_week_key_work'].includes(editPathPrefix[0]);
    if (isMobile) {
      return renderMobileProjectCards(items, columns, editPathPrefix, visibleWithIdx, showHideCol);
    }
    return (
      <table style={{ fontSize: 'var(--fs-4)', tableLayout: 'fixed', width: '100%', borderCollapse: 'collapse', border: '1px solid var(--line)', borderRadius: 0, overflow: 'hidden' }}>
        <colgroup>
          <col style={{ width: 80 }} />
          <col style={{ width: 180 }} />
          <col />
          <col style={{ width: 80 }} />
          <col style={{ width: 70 }} />
          {showHideCol && <col style={{ width: 36 }} />}
        </colgroup>
        <thead><tr style={{ background: 'var(--sunk)' }}>
          <th style={{ padding: '8px 12px', textAlign: 'left', borderBottom: '2px solid var(--line)', fontSize: 'var(--fs-5)', fontWeight: 600, color: 'var(--ink)' }}>部门</th>
          <th style={{ padding: '8px 12px', textAlign: 'left', borderBottom: '2px solid var(--line)', fontSize: 'var(--fs-5)', fontWeight: 600, color: 'var(--ink)' }}>项目名称</th>
          <th style={{ padding: '8px 12px', textAlign: 'left', borderBottom: '2px solid var(--line)', fontSize: 'var(--fs-5)', fontWeight: 600, color: 'var(--ink)' }}>{columns.textTitle}</th>
          <th style={{ padding: '8px 12px', textAlign: 'left', borderBottom: '2px solid var(--line)', fontSize: 'var(--fs-5)', fontWeight: 600, color: 'var(--ink)' }}>进度</th>
          <th style={{ padding: '8px 12px', textAlign: 'left', borderBottom: '2px solid var(--line)', fontSize: 'var(--fs-5)', fontWeight: 600, color: 'var(--ink)' }}>状态</th>
          {showHideCol && <th style={{ padding: '8px 6px', textAlign: 'center', borderBottom: '2px solid var(--line)', fontSize: 'var(--fs-5)', fontWeight: 600, color: 'var(--ink)' }}></th>}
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
                  <EditableCell
                    editing={editing}
                    value={items[origIdx][columns.textField]}
                    path={[...editPathPrefix, origIdx, columns.textField]}
                    onChange={updateEditField}
                    cellStyle={cellStyle}
                  />
                </td>
                <td style={{ ...colStyles.progress, padding: '8px 12px', borderBottom: '1px solid var(--line)' }}>
                  <Progress percent={p.progress_pct} size="small" strokeColor={getProgressColor(p.progress_pct)} format={() => `${p.progress_pct}%`} />
                </td>
                <td style={{ ...colStyles.status, padding: '8px 12px', borderBottom: '1px solid var(--line)' }}>
                  {p.status === '风险' ? <Tag color="var(--down)" style={{ margin: 0 }}>风险</Tag> : (p.status || '-')}
                </td>
                {showHideCol && (
                  <td style={{ padding: '4px 6px', textAlign: 'center', borderBottom: '1px solid var(--line)' }}>
                    <Tooltip title="隐藏此项目（导出时不显示）">
                      <Button type="text" size="small" aria-label="在周报里隐藏这一条" title="隐藏" icon={<LedgerIcon name="eyeOff" />} style={{ color: 'var(--faint)' }} onClick={() => updateEditField([...editPathPrefix, origIdx, '_hidden'], true)}  className="ui-control"/>
                    </Tooltip>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    );
  };

  // ===== 导出辅助：同组合并 HTML =====
  const buildMergedHtmlRows = (items, textFn) => {
    if (!items || items.length === 0) return '';
    const rows = addRowSpan(items);
    return rows.map(p => {
      const rowStyle = p.status === '风险' ? ' style="background:var(--downWash)"' : '';   // 同上：风险=--down 系
      const deptCell = p.deptRowSpan > 0 ? `<td rowspan="${p.deptRowSpan}" style="width:80px;white-space:nowrap">${docEsc(p.dept_name)}</td>` : '';
      return `<tr${rowStyle}>${deptCell}<td style="width:180px">${docEsc(p.name)}</td><td class="text-cell">${textFn(p)}</td><td style="width:60px;text-align:center">${p.progress_pct}%</td><td style="width:70px;text-align:center">${p.status === '风险' ? '<span style="background:var(--down);color:#fff;padding:2px 8px;border-radius:0;font-size:11.5px">风险</span>' : (docEsc(p.status || '-'))}</td></tr>`;
    }).join('');
  };

  const generateMarkdown = (content) => {
    const { kpi_summary, project_progress, risk_and_warnings, next_week_key_work, next_week_focus, new_achievements } = content;
    const keyWorkItems = Array.isArray(next_week_key_work) ? next_week_key_work : (Array.isArray(next_week_focus?.upcoming_projects) ? next_week_focus.upcoming_projects : []);
    const conclusion = getConclusion(content);
    const business = getBusinessSummary(content);
    // 表格单元格转义：竖线会截断列、换行会碎表
    const mdCell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, '<br/>');
    let md = `# 增长组业务周报\n\n`;
    md += `**周期**：${content.week_start} 至 ${content.week_end}\n\n`;
    if (conclusion) md += `**本周结论**：${conclusion.replace(/\n/g, '；')}\n\n`;
    md += `---\n\n`;
    md += `## 一、本周数据摘要\n\n`;
    if (kpi_summary?.length) {
      const grouped = content.kpi_summary_grouped;
      const tp = grouped?.time_progress;
      if (tp != null) md += `> 季度时间进度：${tp}%\n\n`;
      if (grouped) {
        if (grouped.row1?.length) {
          md += `### 部门级指标\n\n| 指标 | 完成率 | 目标 | 实际 | 单位 |\n|------|--------|------|------|------|\n`;
          grouped.row1.forEach(k => { md += `| ${k.label} | ${k.rate}% | ${k.target} | ${k.actual} | ${k.unit} |\n`; });
          md += `\n`;
        }
        if (grouped.row2?.length) {
          md += `### 各组 GMV\n\n| 部门 | 完成率 | 目标 | 实际 | 单位 |\n|------|--------|------|------|------|\n`;
          grouped.row2.forEach(k => { md += `| ${k.label} | ${k.completion_rate}% | ${k.target} | ${k.actual} | ${k.unit} |\n`; });
          md += `\n`;
        }
        if (grouped.row3?.length) {
          md += `### 其他业务指标\n\n| 部门·指标 | 完成率 | 目标 | 实际 | 单位 |\n|-----------|--------|------|------|------|\n`;
          grouped.row3.forEach(k => { md += `| ${k.label} | ${k.completion_rate}% | ${k.target} | ${k.actual} | ${k.unit} |\n`; });
          md += `\n`;
        }
      } else {
        md += `| 部门 | 指标 | 完成率 | 目标 | 实际 | 单位 |\n|------|------|--------|------|------|------|\n`;
        kpi_summary.forEach(k => { md += `| ${k.dept_name} | ${k.indicator} | ${k.completion_rate}% | ${k.target} | ${k.actual} | ${k.unit} |\n`; });
      }
    } else { md += `暂无数据\n`; }
    md += `\n## 重点业务速览\n\n`;
    if (business?.aso?.enabled) {
      if (business.aso.has_data) {
        const aso = business.aso;
        md += `### ASO 优化\n\n`;
        md += `| 优化词 | T1 到榜 | T3 到榜 | T3率 | 消耗 |\n|---|---:|---:|---:|---:|\n`;
        md += `| ${fmtCount(aso.current?.optimized_keywords)} | ${fmtCount(aso.current?.t1_keywords)} | ${fmtCount(aso.current?.t3_keywords)} | ${fmtPercent(aso.current?.t3_rate)} | ${fmtYuan(aso.current?.total_cost)} |\n\n`;
      } else {
        md += `### ASO 优化\n\n本周暂无 ASO 日报数据\n\n`;
      }
    }
    if (business?.cps?.enabled) {
      if (business.cps.has_data) {
        const cps = business.cps;
        md += `### CPS 投流\n\n`;
        md += `| 实收 | 签约 | 较前一日实收 | 退款 | 预警 |\n|---:|---:|---:|---:|---:|\n`;
        md += `| ${fmtYuan(cps.current?.actual_amount)} | ${fmtCount(cps.current?.actual_count)} | ${fmtCpsDayOverDay(cps)} | ${fmtCount(cps.current?.refund_count)} | ${fmtCount(cps.current?.alert_count)} |\n\n`;
      } else {
        md += `### CPS 投流\n\n本周暂无 CPS 投流数据\n\n`;
      }
    }

    const mrMd = content.monthly_recap;
    const mrKpiShow = mrMd?.kpi?.has_data;
    if (mrMd && (mrKpiShow || (mrMd.aso?.enabled && mrMd.aso?.has_data) || (mrMd.cps?.enabled && mrMd.cps?.has_data))) {
      const cmp = mrMd.compare_period?.start ? `${parseInt(mrMd.compare_period.start.slice(5, 7), 10)}月` : '上月';
      const dd = (v, money) => (v == null || v === 0) ? '' : `（较${cmp} ${v >= 0 ? '+' : '-'}${money ? fmtYuan(Math.abs(v)) : fmtCount(Math.abs(v))}）`;
      md += `\n## 上月全月数据 · ${mrMd.label}（${mrMd.period?.start} ~ ${mrMd.period?.end} · 环比${cmp}）\n\n`;
      if (mrMd.conclusion?.text) md += `> ${mrMd.conclusion.text}\n\n`;
      if (mrKpiShow) {
        const mk = mrMd.kpi;
        const mom = (v) => (v == null) ? '' : `（环比${cmp} ${v >= 0 ? '+' : ''}${v}万）`;
        md += `### 部门 GMV 本月新增\n\n| 部门 | 本月新增 GMV | 环比${cmp} |\n|------|---:|---:|\n`;
        md += `| **合计** | **${mk.total_gmv_inc >= 0 ? '+' : ''}${mk.total_gmv_inc}万** | ${mk.total_gmv_inc_mom != null ? (mk.total_gmv_inc_mom >= 0 ? '+' : '') + mk.total_gmv_inc_mom + '万' : '-'} |\n`;
        (mk.departments || []).forEach(d => { md += `| ${d.dept_name} | ${d.gmv_inc >= 0 ? '+' : ''}${d.gmv_inc}万 | ${d.gmv_inc_mom != null ? (d.gmv_inc_mom >= 0 ? '+' : '') + d.gmv_inc_mom + '万' : '-'} |\n`; });
        md += `\n`;
        if ((mk.groups || []).length) {
          md += `### 分组明细\n\n| 分组 | 本月新增 | 环比${cmp} |\n|------|---:|---:|\n`;
          mk.groups.forEach(g => { md += `| ${g.label} | ${g.inc >= 0 ? '+' : ''}${g.inc}万 | ${g.inc_mom != null ? (g.inc_mom >= 0 ? '+' : '') + g.inc_mom + '万' : '-'} |\n`; });
          md += `\n`;
        }
        if (mk.approximate) md += `> * 部门/分组 GMV 为周报快照差分近似值\n\n`;
      }
      if (mrMd.aso?.enabled && mrMd.aso?.has_data) {
        const a = mrMd.aso;
        md += `### ASO 优化 · 全月\n\n| 优化词 | T1 到榜 | T3 到榜 | 消耗 |\n|---:|---:|---:|---:|\n`;
        md += `| ${fmtCount(a.current?.optimized_keywords)}${dd(a.delta?.optimized_keywords)} | ${fmtCount(a.current?.t1_keywords)}${dd(a.delta?.t1_keywords)} | ${fmtCount(a.current?.t3_keywords)}${dd(a.delta?.t3_keywords)} | ${fmtYuan(a.current?.total_cost)}${dd(a.delta?.total_cost, true)} |\n\n`;
      }
      if (mrMd.cps?.enabled && mrMd.cps?.has_data) {
        const c = mrMd.cps;
        md += `### CPS 投流 · 全月\n\n| 实收 | 签约 | 新签 | 续费 |\n|---:|---:|---:|---:|\n`;
        md += `| ${fmtYuan(c.current?.actual_amount)}${dd(c.delta?.actual_amount, true)} | ${fmtCount(c.current?.actual_count)}${dd(c.delta?.actual_count)} | ${fmtCount(c.current?.new_sign)}${dd(c.delta?.new_sign)} | ${fmtCount(c.current?.renewal)}${dd(c.delta?.renewal)} |\n\n`;
      }
    }

    const qrMd = content.quarterly_recap;
    if (qrMd && (qrMd.kpi?.has_data || (qrMd.aso?.enabled && qrMd.aso?.has_data) || (qrMd.cps?.enabled && qrMd.cps?.has_data))) {
      const qcmp = qrMd.compare_quarter?.label || '上季';
      const qdd = (v, money) => (v == null || v === 0) ? '' : `（较${qcmp} ${v >= 0 ? '+' : '-'}${money ? fmtYuan(Math.abs(v)) : fmtCount(Math.abs(v))}）`;
      md += `\n## 本季度回顾 · ${qrMd.label}（${qrMd.period?.start} ~ ${qrMd.period?.end} · 环比${qcmp}）\n\n`;
      if (qrMd.conclusion?.text) md += `> ${qrMd.conclusion.text}\n\n`;
      if (qrMd.kpi?.has_data) {
        const qk = qrMd.kpi;
        const tg = qk.total_gmv || {};
        md += `### 部门 GMV 完成情况\n\n| 部门 | GMV 完成率 | 实际 | 环比${qcmp} |\n|------|---:|---:|---:|\n`;
        md += `| **合计** | **${tg.rate}%** | ${tg.actual}万 | ${tg.wow_actual_delta != null ? (tg.wow_actual_delta >= 0 ? '+' : '') + tg.wow_actual_delta + '万' : '-'} |\n`;
        (qk.departments || []).forEach(d => { if (d.gmv) md += `| ${d.dept_name} | ${d.gmv.rate}% | ${d.gmv.actual}万 | ${d.gmv.wow_actual_delta != null ? (d.gmv.wow_actual_delta >= 0 ? '+' : '') + d.gmv.wow_actual_delta + '万' : '-'} |\n`; });
        md += `\n`;
        if ((qk.groups || []).length) {
          md += `### 分组完成情况\n\n| 分组 | 完成率 | 实际 |\n|------|---:|---:|\n`;
          qk.groups.forEach(g => { md += `| ${g.label} | ${g.rate}% | ${g.actual}万 |\n`; });
          md += `\n`;
        }
      }
      if (qrMd.aso?.enabled && qrMd.aso?.has_data) {
        const a = qrMd.aso;
        md += `### ASO 优化 · 全季\n\n| 优化词 | T3 到榜 | 总量 | 消耗 |\n|---:|---:|---:|---:|\n`;
        md += `| ${fmtCount(a.current?.optimized_keywords)}${qdd(a.delta?.optimized_keywords)} | ${fmtCount(a.current?.t3_keywords)}${qdd(a.delta?.t3_keywords)} | ${fmtCount(a.current?.total_volume)}${qdd(a.delta?.total_volume)} | ${fmtYuan(a.current?.total_cost)}${qdd(a.delta?.total_cost, true)} |\n\n`;
      }
      if (qrMd.cps?.enabled && qrMd.cps?.has_data) {
        const c = qrMd.cps;
        md += `### CPS 投流 · 全季\n\n| 实收 | 签约 | 新签 | 续费 |\n|---:|---:|---:|---:|\n`;
        md += `| ${fmtYuan(c.current?.actual_amount)}${qdd(c.delta?.actual_amount, true)} | ${fmtCount(c.current?.actual_count)}${qdd(c.delta?.actual_count)} | ${fmtCount(c.current?.new_sign)}${qdd(c.delta?.new_sign)} | ${fmtCount(c.current?.renewal)}${qdd(c.delta?.renewal)} |\n\n`;
      }
    }

    md += `\n## 二、重点工作进展\n\n`;
    const visiblePp = (project_progress || []).filter(p => !p._hidden);
    if (visiblePp.length) {
      md += `| 部门 | 项目名称 | 本周进展 | 进度 | 状态 |\n|------|----------|----------|------|------|\n`;
      visiblePp.forEach(p => { md += `| ${mdCell(p.dept_name)} | ${mdCell(p.name)} | ${mdCell(p.weekly_progress || '-')} | ${p.progress_pct}% | ${mdCell(p.status)} |\n`; });
    } else { md += `本周无更新项目\n`; }
    md += `\n## 三、风险与预警\n\n`;
    const riskProjects = Array.isArray(risk_and_warnings?.risk_projects) ? risk_and_warnings.risk_projects : [];
    if (riskProjects.length) {
      md += `### 风险项目\n\n| 部门 | 项目名称 | 风险描述 |\n|------|----------|----------|\n`;
      riskProjects.forEach(p => { md += `| ${mdCell(p.dept_name)} | ${mdCell(p.name)} | ${mdCell(p.risk_desc || '-')} |\n`; });
      md += `\n`;
    }
    if (!riskProjects.length && !(risk_and_warnings?.severe_warnings?.length)) {
      md += `本周无风险项目或严重预警指标\n\n`;
    }
    md += `## 四、下周重点工作\n\n`;
    const visibleKeyWork = keyWorkItems.filter(p => !p._hidden);
    if (visibleKeyWork.length) {
      md += `| 部门 | 项目名称 | 下周重点工作 | 进度 | 状态 |\n|------|----------|-------------|------|------|\n`;
      visibleKeyWork.forEach(p => { md += `| ${mdCell(p.dept_name)} | ${mdCell(p.name)} | ${mdCell(p.next_week_focus || p.due_date || '-')} | ${p.progress_pct}% | ${mdCell(p.status || '-')} |\n`; });
      md += `\n`;
    }
    md += `## 五、新增成果\n\n`;
    if (new_achievements?.length) {
      md += `| 部门 | 项目/工作 | 成果类型 | 量化结果 | 优先级 |\n|------|----------|----------|----------|--------|\n`;
      new_achievements.forEach(a => { md += `| ${mdCell(a.dept_name)} | ${mdCell(a.project_name)} | ${mdCell(a.achievement_type)} | ${mdCell(a.quantified_result || '-')} | ${mdCell(a.priority)} |\n`; });
    } else { md += `本周无新增成果\n`; }
    md += `\n---\n\n自动生成于 ${content.generated_at}\n`;
    return md;
  };

  const generateDocHtml = (content) => {
    const { kpi_summary, project_progress, risk_and_warnings, next_week_key_work, next_week_focus, new_achievements } = content;
    const keyWorkItems = Array.isArray(next_week_key_work) ? next_week_key_work : (Array.isArray(next_week_focus?.upcoming_projects) ? next_week_focus.upcoming_projects : []);
    const conclusion = getConclusion(content);
    const business = getBusinessSummary(content);
    const textToHtml = (t) => docEsc(t == null || t === '' ? '-' : t).replace(/\n/g, '<br/>');
    const riskProjects = Array.isArray(risk_and_warnings?.risk_projects) ? risk_and_warnings.risk_projects : [];
    const severeWarnings = Array.isArray(risk_and_warnings?.severe_warnings) ? risk_and_warnings.severe_warnings : [];

    let html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><title>增长组周报</title>
<style>
body { font-family: "Microsoft YaHei", "PingFang SC", sans-serif; padding: 40px; color: var(--ink); }
h1 { color: var(--up); border-bottom: 3px solid var(--up); padding-bottom: 10px; }
h2 { color: var(--ink); border-left: 4px solid var(--up); padding-left: 10px; margin-top: 30px; }
h3 { color: var(--dim); }
table { border-collapse: collapse; width: 100%; margin: 12px 0; table-layout: fixed; }
th, td { border: 1px solid var(--line); padding: 8px 12px; font-size: 13px; word-break: break-word; overflow-wrap: break-word; }
th { background: var(--sunk); font-weight: 600; }
td.text-cell { white-space: pre-wrap; }
.risk { color: var(--down); font-weight: 600; }
.conclusion-box { background: var(--upWash); border: 1px solid var(--upWash); padding: 14px 18px; margin: 16px 0; color: var(--upSoftText); line-height: 1.7; }
.business-row { display: flex; gap: 12px; margin: 14px 0; }
.business-card { flex: 1; border: 1px solid var(--line); border-left: 4px solid var(--up); padding: 14px 16px; background: #fff; }
.business-card h3 { margin: 0 0 10px 0; color: var(--ink); }
.metric-line { font-size: 13px; line-height: 1.9; color: var(--ink); }
.metric-line strong { color: var(--ink); }
.footer { margin-top: 30px; color: var(--dim); font-size: 13px; border-top: 1px solid var(--line); padding-top: 10px; }
</style></head><body>`;
    html += `<h1>增长组业务周报</h1><p><strong>周期</strong>：${docEsc(content.week_start)} 至 ${docEsc(content.week_end)}</p>`;
    if (conclusion) {
      html += `<div class="conclusion-box"><strong>本周结论</strong><br/>${textToHtml(conclusion)}</div>`;
    }
    html += `<h2>一、本周数据摘要</h2>`;
    if (kpi_summary?.length) {
      const grouped = content.kpi_summary_grouped;
      const tp = grouped?.time_progress;
      if (tp != null) html += `<p style="color:var(--dim);font-size:13px">季度时间进度：${tp}%</p>`;
      if (grouped) {
        if (grouped.row1?.length) {
          html += `<h3>部门级指标</h3><table><tr><th>指标</th><th>完成率</th><th>目标</th><th>实际</th><th>单位</th></tr>`;
          grouped.row1.forEach(k => {
            const color = paceColor(k.rate, tp, true, k.progress_status);
            html += `<tr><td>${docEsc(k.label)}</td><td style="color:${color};font-weight:600">${k.rate}%</td><td>${k.target}</td><td>${k.actual}</td><td>${docEsc(k.unit)}</td></tr>`;
          });
          html += `</table>`;
        }
        if (grouped.row2?.length) {
          html += `<h3>各组 GMV</h3><table><tr><th>部门</th><th>完成率</th><th>目标</th><th>实际</th><th>单位</th></tr>`;
          grouped.row2.forEach(k => {
            const color = paceColor(k.completion_rate, tp, true, k.progress_status);
            html += `<tr><td>${docEsc(k.label)}</td><td style="color:${color};font-weight:600">${k.completion_rate}%</td><td>${k.target}</td><td>${k.actual}</td><td>${docEsc(k.unit)}</td></tr>`;
          });
          html += `</table>`;
        }
        if (grouped.row3?.length) {
          html += `<h3>其他业务指标</h3><table><tr><th>部门·指标</th><th>完成率</th><th>目标</th><th>实际</th><th>单位</th></tr>`;
          grouped.row3.forEach(k => {
            const color = paceColor(k.completion_rate, tp, true, k.progress_status);
            html += `<tr><td>${docEsc(k.label)}</td><td style="color:${color};font-weight:600">${k.completion_rate}%</td><td>${k.target}</td><td>${k.actual}</td><td>${docEsc(k.unit)}</td></tr>`;
          });
          html += `</table>`;
        }
      } else {
        html += `<table><tr><th>部门</th><th>指标</th><th>完成率</th><th>目标</th><th>实际</th><th>单位</th></tr>`;
        kpi_summary.forEach(k => {
          const color = paceColor(k.completion_rate, tp, true, k.progress_status);
          html += `<tr><td>${docEsc(k.dept_name)}</td><td>${docEsc(k.indicator)}</td><td style="color:${color};font-weight:600">${k.completion_rate}%</td><td>${k.target}</td><td>${k.actual}</td><td>${docEsc(k.unit)}</td></tr>`;
        });
        html += `</table>`;
      }
    } else { html += `<p>暂无数据</p>`; }

    html += `<h2>重点业务速览</h2><div class="business-row">`;
    if (business?.aso?.enabled) {
      const aso = business.aso;
      html += `<div class="business-card"><h3>ASO 优化</h3>`;
      html += aso.has_data
        ? `<div class="metric-line"><strong>优化词</strong> ${fmtCount(aso.current?.optimized_keywords)} · <strong>T1</strong> ${fmtCount(aso.current?.t1_keywords)} · <strong>T3</strong> ${fmtCount(aso.current?.t3_keywords)}</div><div class="metric-line"><strong>T3率</strong> ${fmtPercent(aso.current?.t3_rate)} · <strong>消耗</strong> ${fmtYuan(aso.current?.total_cost)}</div>`
        : `<div class="metric-line">本周暂无 ASO 日报数据</div>`;
      html += `</div>`;
    }
    if (business?.cps?.enabled) {
      const cps = business.cps;
      html += `<div class="business-card" style="border-left-color:var(--down)"><h3>CPS 投流</h3>`;
      html += cps.has_data
        ? `<div class="metric-line"><strong>实收</strong> ${fmtYuan(cps.current?.actual_amount)} · <strong>签约</strong> ${fmtCount(cps.current?.actual_count)}单 · <strong>较前一日</strong> ${fmtCpsDayOverDay(cps)}</div><div class="metric-line"><strong>退款</strong> ${fmtCount(cps.current?.refund_count)}笔 · <strong>预警</strong> ${fmtCount(cps.current?.alert_count)}项</div>`
        : `<div class="metric-line">本周暂无 CPS 投流数据</div>`;
      html += `</div>`;
    }
    html += `</div>`;

    // 上月全月回顾（跨月周）：对齐 generateMarkdown 的取数逻辑
    const mrMd = content.monthly_recap;
    const mrKpiShow = mrMd?.kpi?.has_data;
    if (mrMd && (mrKpiShow || (mrMd.aso?.enabled && mrMd.aso?.has_data) || (mrMd.cps?.enabled && mrMd.cps?.has_data))) {
      const cmp = mrMd.compare_period?.start ? `${parseInt(mrMd.compare_period.start.slice(5, 7), 10)}月` : '上月';
      const dd = (v, money) => (v == null || v === 0) ? '' : `（较${cmp} ${v >= 0 ? '+' : '-'}${money ? fmtYuan(Math.abs(v)) : fmtCount(Math.abs(v))}）`;
      html += `<h2>上月全月数据 · ${docEsc(mrMd.label)}（${docEsc(mrMd.period?.start)} ~ ${docEsc(mrMd.period?.end)} · 环比${cmp}）</h2>`;
      if (mrMd.conclusion?.text) html += `<div class="conclusion-box">${textToHtml(mrMd.conclusion.text)}</div>`;
      if (mrKpiShow) {
        const mk = mrMd.kpi;
        html += `<h3>部门 GMV 本月新增</h3><table><tr><th>部门</th><th>本月新增 GMV</th><th>环比${cmp}</th></tr>`;
        html += `<tr><td><strong>合计</strong></td><td><strong>${mk.total_gmv_inc >= 0 ? '+' : ''}${mk.total_gmv_inc}万</strong></td><td>${mk.total_gmv_inc_mom != null ? (mk.total_gmv_inc_mom >= 0 ? '+' : '') + mk.total_gmv_inc_mom + '万' : '-'}</td></tr>`;
        (mk.departments || []).forEach(d => { html += `<tr><td>${docEsc(d.dept_name)}</td><td>${d.gmv_inc >= 0 ? '+' : ''}${d.gmv_inc}万</td><td>${d.gmv_inc_mom != null ? (d.gmv_inc_mom >= 0 ? '+' : '') + d.gmv_inc_mom + '万' : '-'}</td></tr>`; });
        html += `</table>`;
        if ((mk.groups || []).length) {
          html += `<h3>分组明细</h3><table><tr><th>分组</th><th>本月新增</th><th>环比${cmp}</th></tr>`;
          mk.groups.forEach(g => { html += `<tr><td>${docEsc(g.label)}</td><td>${g.inc >= 0 ? '+' : ''}${g.inc}万</td><td>${g.inc_mom != null ? (g.inc_mom >= 0 ? '+' : '') + g.inc_mom + '万' : '-'}</td></tr>`; });
          html += `</table>`;
        }
        if (mk.approximate) html += `<p style="color:var(--dim);font-size:13px">* 部门/分组 GMV 为周报快照差分近似值</p>`;
      }
      if (mrMd.aso?.enabled && mrMd.aso?.has_data) {
        const a = mrMd.aso;
        html += `<h3>ASO 优化 · 全月</h3><table><tr><th>优化词</th><th>T1 到榜</th><th>T3 到榜</th><th>消耗</th></tr>`;
        html += `<tr><td>${fmtCount(a.current?.optimized_keywords)}${dd(a.delta?.optimized_keywords)}</td><td>${fmtCount(a.current?.t1_keywords)}${dd(a.delta?.t1_keywords)}</td><td>${fmtCount(a.current?.t3_keywords)}${dd(a.delta?.t3_keywords)}</td><td>${fmtYuan(a.current?.total_cost)}${dd(a.delta?.total_cost, true)}</td></tr></table>`;
      }
      if (mrMd.cps?.enabled && mrMd.cps?.has_data) {
        const c = mrMd.cps;
        html += `<h3>CPS 投流 · 全月</h3><table><tr><th>实收</th><th>签约</th><th>新签</th><th>续费</th></tr>`;
        html += `<tr><td>${fmtYuan(c.current?.actual_amount)}${dd(c.delta?.actual_amount, true)}</td><td>${fmtCount(c.current?.actual_count)}${dd(c.delta?.actual_count)}</td><td>${fmtCount(c.current?.new_sign)}${dd(c.delta?.new_sign)}</td><td>${fmtCount(c.current?.renewal)}${dd(c.delta?.renewal)}</td></tr></table>`;
      }
    }

    // 本季度回顾（跨季周）：对齐 generateMarkdown 的取数逻辑
    const qrMd = content.quarterly_recap;
    if (qrMd && (qrMd.kpi?.has_data || (qrMd.aso?.enabled && qrMd.aso?.has_data) || (qrMd.cps?.enabled && qrMd.cps?.has_data))) {
      const qcmp = qrMd.compare_quarter?.label || '上季';
      const qdd = (v, money) => (v == null || v === 0) ? '' : `（较${docEsc(qcmp)} ${v >= 0 ? '+' : '-'}${money ? fmtYuan(Math.abs(v)) : fmtCount(Math.abs(v))}）`;
      html += `<h2>本季度回顾 · ${docEsc(qrMd.label)}（${docEsc(qrMd.period?.start)} ~ ${docEsc(qrMd.period?.end)} · 环比${docEsc(qcmp)}）</h2>`;
      if (qrMd.conclusion?.text) html += `<div class="conclusion-box">${textToHtml(qrMd.conclusion.text)}</div>`;
      if (qrMd.kpi?.has_data) {
        const qk = qrMd.kpi;
        const tg = qk.total_gmv || {};
        html += `<h3>部门 GMV 完成情况</h3><table><tr><th>部门</th><th>GMV 完成率</th><th>实际</th><th>环比${docEsc(qcmp)}</th></tr>`;
        html += `<tr><td><strong>合计</strong></td><td><strong>${tg.rate}%</strong></td><td>${tg.actual}万</td><td>${tg.wow_actual_delta != null ? (tg.wow_actual_delta >= 0 ? '+' : '') + tg.wow_actual_delta + '万' : '-'}</td></tr>`;
        (qk.departments || []).forEach(d => { if (d.gmv) html += `<tr><td>${docEsc(d.dept_name)}</td><td>${d.gmv.rate}%</td><td>${d.gmv.actual}万</td><td>${d.gmv.wow_actual_delta != null ? (d.gmv.wow_actual_delta >= 0 ? '+' : '') + d.gmv.wow_actual_delta + '万' : '-'}</td></tr>`; });
        html += `</table>`;
        if ((qk.groups || []).length) {
          html += `<h3>分组完成情况</h3><table><tr><th>分组</th><th>完成率</th><th>实际</th></tr>`;
          qk.groups.forEach(g => { html += `<tr><td>${docEsc(g.label)}</td><td>${g.rate}%</td><td>${g.actual}万</td></tr>`; });
          html += `</table>`;
        }
      }
      if (qrMd.aso?.enabled && qrMd.aso?.has_data) {
        const a = qrMd.aso;
        html += `<h3>ASO 优化 · 全季</h3><table><tr><th>优化词</th><th>T3 到榜</th><th>总量</th><th>消耗</th></tr>`;
        html += `<tr><td>${fmtCount(a.current?.optimized_keywords)}${qdd(a.delta?.optimized_keywords)}</td><td>${fmtCount(a.current?.t3_keywords)}${qdd(a.delta?.t3_keywords)}</td><td>${fmtCount(a.current?.total_volume)}${qdd(a.delta?.total_volume)}</td><td>${fmtYuan(a.current?.total_cost)}${qdd(a.delta?.total_cost, true)}</td></tr></table>`;
      }
      if (qrMd.cps?.enabled && qrMd.cps?.has_data) {
        const c = qrMd.cps;
        html += `<h3>CPS 投流 · 全季</h3><table><tr><th>实收</th><th>签约</th><th>新签</th><th>续费</th></tr>`;
        html += `<tr><td>${fmtYuan(c.current?.actual_amount)}${qdd(c.delta?.actual_amount, true)}</td><td>${fmtCount(c.current?.actual_count)}${qdd(c.delta?.actual_count)}</td><td>${fmtCount(c.current?.new_sign)}${qdd(c.delta?.new_sign)}</td><td>${fmtCount(c.current?.renewal)}${qdd(c.delta?.renewal)}</td></tr></table>`;
      }
    }

    html += `<h2>二、重点工作进展</h2>`;
    {
      const visiblePp = (project_progress || []).filter(p => !p._hidden);
      if (visiblePp.length) {
        html += `<table><colgroup><col style="width:80px"/><col style="width:180px"/><col/><col style="width:60px"/><col style="width:70px"/></colgroup>`;
        html += `<thead><tr><th>部门</th><th>项目名称</th><th>本周进展</th><th>进度</th><th>状态</th></tr></thead><tbody>`;
        html += buildMergedHtmlRows(visiblePp, p => textToHtml(p.weekly_progress));
        html += `</tbody></table>`;
      } else { html += `<p>本周无更新项目</p>`; }
    }

    html += `<h2>三、风险与预警</h2>`;
    if (riskProjects.length) {
      html += `<h3>风险项目（${riskProjects.length} 项）</h3>`;
      html += `<table><thead><tr><th style="width:80px">部门</th><th style="width:180px">项目名称</th><th>风险描述</th></tr></thead><tbody>`;
      riskProjects.forEach(p => { html += `<tr style="background:var(--downWash)"><td>${docEsc(p.dept_name)}</td><td>${docEsc(p.name)}</td><td class="text-cell">${textToHtml(p.risk_desc)}</td></tr>`; });
      html += `</tbody></table>`;
    }
    if (severeWarnings.length) {
      html += `<h3>严重预警指标（${severeWarnings.length} 项）</h3>`;
      html += `<table><thead><tr><th>部门</th><th>业务类型</th><th>指标</th><th>完成率</th><th>差额</th></tr></thead><tbody>`;
      severeWarnings.forEach(w => { html += `<tr><td>${docEsc(w.dept_name)}</td><td>${docEsc(w.business_type)}</td><td>${docEsc(w.indicator)}</td><td style="color:var(--down);font-weight:600">${w.completion_rate}%</td><td>${docEsc(w.gap)}</td></tr>`; });
      html += `</tbody></table>`;
    }
    if (!riskProjects.length && !severeWarnings.length) {
      html += `<p style="color:var(--up)">本周无风险项目或严重预警指标</p>`;
    }

    html += `<h2>四、下周重点工作</h2>`;
    {
      const visibleKeyWork = keyWorkItems.filter(p => !p._hidden);
      if (visibleKeyWork.length) {
        html += `<table><colgroup><col style="width:80px"/><col style="width:180px"/><col/><col style="width:60px"/><col style="width:70px"/></colgroup>`;
        html += `<thead><tr><th>部门</th><th>项目名称</th><th>下周重点工作</th><th>进度</th><th>状态</th></tr></thead><tbody>`;
        html += buildMergedHtmlRows(visibleKeyWork, p => textToHtml(p.next_week_focus || p.due_date));
        html += `</tbody></table>`;
      } else { html += `<p>暂无项目填写下周重点工作</p>`; }
    }

    html += `<h2>五、新增成果</h2>`;
    if (new_achievements?.length) {
      html += `<table><tr><th>部门</th><th>项目/工作</th><th>成果类型</th><th>量化结果</th><th>优先级</th></tr>`;
      new_achievements.forEach(a => { html += `<tr><td>${docEsc(a.dept_name)}</td><td>${docEsc(a.project_name)}</td><td>${docEsc(a.achievement_type)}</td><td class="text-cell">${textToHtml(a.quantified_result)}</td><td>${docEsc(a.priority)}</td></tr>`; });
      html += `</table>`;
    } else { html += `<p>本周无新增成果</p>`; }

    html += `<div class="footer">自动生成于 ${content.generated_at}</div></body></html>`;
    return html;
  };

  const docEsc = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  // ===== 周报内容渲染 =====

  const getBusinessSummary = (data) => data.business_summary || {
    aso: data.aso_summary,
    cps: data.cps_summary,
  };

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
                <div style={{ width: 34, height: 34, borderRadius: 0, background: `${rateColor(t.rate, t.progress_status)}14`, color: rateColor(t.rate, t.progress_status), display: 'flex', alignItems: 'center', justifyContent: 'center' }}><LedgerIcon name="dashboard" /></div>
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
                  <div style={{ width: 34, height: 34, borderRadius: 0, background: `${rateColor(profitRate)}14`, color: rateColor(profitRate), display: 'flex', alignItems: 'center', justifyContent: 'center' }}><LedgerIcon name="money" /></div>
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
            <div key={d.dept_id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '8px 12px', background: 'rgba(0,0,0,0.015)', borderRadius: 0 }}>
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
                  {String(g.label).split('·').pop().trim()} {mLabel} {g.inc >= 0 ? '+' : ''}{g.inc}万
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
                    <div style={{ width: 34, height: 34, borderRadius: 0, background: `${card.color}14`, color: card.color, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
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
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '8px 10px', background: 'rgba(0,0,0,0.015)', borderRadius: 0 }}>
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
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '8px 10px', background: 'rgba(0,0,0,0.015)', borderRadius: 0 }}>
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
                      <Sparkline data={(aso.trend_7d || []).map(item => item.t3_keywords)} color="var(--up)" height={compact ? 30 : 44} tooltipName="T3 到榜" />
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
                        <Sparkline data={(cps.trend_7d || []).map(item => item.amount)} color="var(--up)" height={compact ? 30 : 44} tooltipName="实收" />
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
    if (!content) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这份周报还没有内容。可能是生成时该周没有任何项目更新——换一周看看，或点「重新生成」。" />;
    const data = editing && !compact ? editData : content;
    if (!data || typeof data !== 'object') return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这份周报的数据格式无法识别（可能是旧版本生成的）。点「重新生成」按当前格式再生成一份。" />;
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
      <div ref={!compact && !editing ? reportRef : undefined} className="weekly-report">
        <h1 style={{ fontSize: compact ? 'var(--fs-3)' : 'var(--fs-2)', borderBottom: `2px solid var(--up)`, paddingBottom: 8, color: 'var(--ink)' }}>增长组业务周报</h1>
        <div style={{ fontSize, color: 'var(--dim)', marginBottom: 20 }}>
          {data.week_start} 至 {data.week_end}
          {editing && <Tag style={{ marginLeft: 8 }}>编辑中</Tag>}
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
            {editing ? <Tag style={{ margin: 0 }}>编辑中</Tag> : <Tag style={{ margin: 0 }}>自动生成</Tag>}
          </div>
          {editing && !compact ? (
            <TextArea
              value={data.week_conclusion || ''}
              onChange={e => updateEditField(['week_conclusion'], e.target.value)}
              placeholder="补充管理评语、复盘结论..."
              autoSize={{ minRows: 3, maxRows: 10 }}
              style={{ color: 'var(--upSoftText)', fontSize: 'var(--fs-4)' }}
            />
          ) : renderTextLines(conclusion)}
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
                const progressColor = getProgressColor(p.progress_pct);
                return (
                  <div key={idx} style={{
                    padding: compact ? '6px 10px' : '8px 12px',
                    borderRadius: 0,
                    // 本周关注卡：风险一律 --down 系（r7 M-20）
                    background: isRisk ? 'var(--downWash)' : 'rgba(0,0,0,0.02)',
                    borderLeft: `3px solid ${isRisk ? 'var(--down)' : 'var(--line)'}`,
                    fontSize: compact ? 'var(--fs-6)' : 'var(--fs-5)',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontWeight: 600, color: 'var(--ink)' }}>{p.name}</span>
                        <Tag color={isRisk ? 'var(--down)' : 'var(--mute)'} style={{ margin: 0, fontSize: 'var(--fs-6)', lineHeight: '16px', padding: '0 4px' }}>{p.dept_name}</Tag>
                      </div>
                      <span style={{ fontSize: 'var(--fs-6)', fontWeight: 700, color: progressColor }}>{p.progress_pct}%</span>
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
          <div className="section-title" style={{ fontSize: compact ? 'var(--fs-4)' : 'var(--fs-3)' }}>一、重点工作进展（更新 {project_progress.filter(p => !p._hidden).length} 项{editing && project_progress.some(p => p._hidden) ? `，已隐藏 ${project_progress.filter(p => p._hidden).length} 项` : ''}）</div>
          {project_progress.length > 0 ? (
            renderMergedTable(project_progress, { textTitle: '本周进展', textField: 'weekly_progress' }, ['project_progress'])
          ) : (
            <p className="subtle-text">本周无更新项目</p>
          )}
          {/* 已隐藏项目恢复区（仅编辑模式） */}
          {editing && project_progress.some(p => p._hidden) && (
            <div style={{ marginTop: 12, padding: '10px 14px', background: 'var(--sunk)', borderRadius: 0, border: '1px dashed var(--line)' }}>
              <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginBottom: 8, fontWeight: 600 }}>
                已隐藏项目（点击眼睛恢复显示）
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {project_progress.map((p, idx) => p._hidden ? (
                  <Tag key={idx} style={{ cursor: 'pointer', margin: 0, background: 'var(--panel)', border: '1px solid var(--line)' }}
                    onClick={() => updateEditField(['project_progress', idx, '_hidden'], false)}>
                    <LedgerIcon name="eye" style={{ marginRight: 4, color: 'var(--graphite)' }} />
                    {p.dept_name} · {p.name}
                  </Tag>
                ) : null)}
              </div>
            </div>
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
                          <EditableCell
                            editing={editing}
                            value={p.risk_desc}
                            path={['risk_and_warnings', 'risk_projects', idx, 'risk_desc']}
                            rows={3}
                            onChange={updateEditField}
                            cellStyle={cellStyle}
                          />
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
                          <EditableCell
                            editing={editing}
                            value={p.risk_desc}
                            path={['risk_and_warnings', 'risk_projects', idx, 'risk_desc']}
                            onChange={updateEditField}
                            cellStyle={cellStyle}
                          />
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
          <div className="section-title" style={{ fontSize: compact ? 'var(--fs-4)' : 'var(--fs-3)' }}>三、下周重点工作{editing && keyWorkItems.some(p => p._hidden) ? `（已隐藏 ${keyWorkItems.filter(p => p._hidden).length} 项）` : ''}</div>
          {keyWorkItems.length > 0 ? (
            renderMergedTable(keyWorkItems, { textTitle: '下周重点工作', textField: 'next_week_focus' }, ['next_week_key_work'])
          ) : (
            <p className="subtle-text">暂无项目填写下周重点工作</p>
          )}
          {/* 已隐藏的下周重点工作恢复区（仅编辑模式） */}
          {editing && keyWorkItems.some(p => p._hidden) && (
            <div style={{ marginTop: 12, padding: '10px 14px', background: 'var(--sunk)', borderRadius: 0, border: '1px dashed var(--line)' }}>
              <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginBottom: 8, fontWeight: 600 }}>
                已隐藏项目（点击恢复显示）
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {keyWorkItems.map((p, idx) => p._hidden ? (
                  <Tag key={idx} style={{ cursor: 'pointer', margin: 0, background: 'var(--panel)', border: '1px solid var(--line)' }}
                    onClick={() => updateEditField(['next_week_key_work', idx, '_hidden'], false)}>
                    <LedgerIcon name="eye" style={{ marginRight: 4, color: 'var(--graphite)' }} />
                    {p.dept_name} · {p.name}
                  </Tag>
                ) : null)}
              </div>
            </div>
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
                        <EditableCell
                          editing={editing}
                          value={a.quantified_result}
                          path={['new_achievements', idx, 'quantified_result']}
                          rows={3}
                          onChange={updateEditField}
                          cellStyle={cellStyle}
                        />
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
                        <EditableCell
                          editing={editing}
                          value={a.quantified_result}
                          path={['new_achievements', idx, 'quantified_result']}
                          onChange={updateEditField}
                          cellStyle={cellStyle}
                        />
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
            {editing ? '编辑后请点击保存' : '点击编辑按钮补充结论和复盘'}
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

  const ExportButtons = () => (
    isMobile ? (
      <Dropdown
        trigger={['click']}
        menu={{
          // 编辑类入口按 canEditReport 过滤：只读角色在手机上点进去也没有保存按钮可点
          items: [
            { key: 'images', icon: <LedgerIcon name="image" />, label: '配图', disabled: !currentReport?.id },
            ...(canEditReport ? [
              { key: 'customize', icon: <LedgerIcon name="edit" />, label: '编辑内容' },
              { key: 'customize_panel', icon: <LedgerIcon name="layout" />, label: '批量编辑（面板）' },
              { key: 'sections', icon: <LedgerIcon name="layout" />, label: '导出区块' },
            ] : []),
            { key: 'png', icon: <LedgerIcon name="fileImage" />, label: exportingPng ? '导出中…' : '导出 PNG', disabled: !currentReport?.id || exportingPng },
            { key: 'word', icon: <LedgerIcon name="fileDoc" />, label: '导出 Word' },
            { key: 'md', icon: <LedgerIcon name="fileMd" />, label: '导出 MD' },
          ],
          onClick: ({ key }) => {
            if (key === 'images') setImagesDrawerOpen(true);
            if (key === 'customize') startInlineEdit();
            if (key === 'customize_panel') setEditorOpen(true);
            if (key === 'sections') openSections();
            if (key === 'png') handleExportPng();
            if (key === 'word') handleExportDoc();
            if (key === 'md') handleExportMarkdown();
          },
        }}
      >
        <Button icon={<LedgerIcon name="more" />} className="ui-control">更多</Button>
      </Dropdown>
    ) : (
      <>
        {currentReport?.id && (
          <Button icon={<LedgerIcon name="image" />} onClick={() => setImagesDrawerOpen(true)} className="ui-control">配图</Button>
        )}
        {canEditReport && (
          <Tooltip title="选择导出图里显示哪些区块">
            <Button icon={<LedgerIcon name="layout" />} onClick={openSections} className="ui-control">区块</Button>
          </Tooltip>
        )}
        {currentReport?.id && (
          <Button icon={<LedgerIcon name="fileImage" />} onClick={handleExportPng} loading={exportingPng} disabled={exportingPng} className="ui-control">PNG</Button>
        )}
        <Button icon={<LedgerIcon name="fileDoc" />} onClick={() => handleExportDoc()} className="ui-control">Word</Button>
        <Button icon={<LedgerIcon name="fileMd" />} onClick={() => handleExportMarkdown()} className="ui-control">MD</Button>
      </>
    )
  );

  return (
    <div className={["app-page weekly-report-page", 'ui-page-weeklyreport'].filter(Boolean).join(' ')}>
      <PageHeader help="weeklyReport"
        title="周报复盘"
        subtitle="结果输出页 · 周报内容自动生成，补充结论和复盘即可"
        extra={[
          <Button key="ai_brief" icon={<LedgerIcon name="agent" />} onClick={() => window.__aiAssistant?.generateBriefing('brief', 'weekly_reports')} className="ui-control">AI 简报</Button>,
          canGenerateReport && (
            // 生成会对同周已有记录整体替换 content_json —— 手工改过的结论、隐藏区块、
            // PNG 区块设置会被一次误点全部抹掉，且没有版本、没有撤销。
            // 已有本周报告时必须二次确认；页面本身没加载出来时（latestError）禁用，
            // 因为那种时候用户的第一反应恰好是点它。
            <Popconfirm
              key="gen"
              title="重新生成会覆盖当前周报"
              description={currentReport?.id
                ? '这一周已经有报告了。重新生成会用最新数据整体替换正文，手工改过的结论与区块设置会丢失且无法撤销。'
                : '将按最新数据生成上一完整自然周的周报。'}
              okText="确认生成"
              cancelText="取消"
              disabled={!currentReport?.id}
              onConfirm={handleGenerate}
            >
              <Button
                type="primary"
                icon={<LedgerIcon name="report" />}
                loading={generating}
                disabled={!!latestError}
                onClick={currentReport?.id ? undefined : handleGenerate}
               className="ui-control">
                生成周报
              </Button>
            </Popconfirm>
          ),
          canEditReport && !inlineEditing && (
            <Tooltip key="edit" title="在报告上直接点文字修改">
              <Button icon={<LedgerIcon name="edit" />} onClick={startInlineEdit} className="ui-control">编辑内容</Button>
            </Tooltip>
          ),
          canEditReport && inlineEditing && (
            <Button key="save" type="primary" icon={<LedgerIcon name="save" />} onClick={saveInlineEdit} loading={saving} className="ui-control">
              保存{inlineChangeCount ? `（${inlineChangeCount} 处）` : ''}
            </Button>
          ),
          // 退出编辑态的出口不挂任何前置条件：只要人在编辑态就必须能出来。
          // 保存按钮依赖 canEditReport（含 currentReport?.id），一旦编辑期间报告被换成
          // 无 id 的形态（部门口径是不落库的预览），保存和取消会一起消失，
          // 人被困在可编辑画布里只能刷新、改动全丢——这正是本次要杜绝的那种死胡同。
          inlineEditing && (
            <Button key="cancel" icon={<LedgerIcon name="close" />} onClick={cancelInlineEdit} className="ui-control">取消</Button>
          ),
          // 桌面端导出入口已收进右栏「导出与分发」；移动端仍用下拉
          currentReport && !editing && isMobile && <ExportButtons key="export" />,
        ]}
      />

      <Tabs
        defaultActiveKey="current"
        items={[
          {
            key: 'current',
            label: '当前周报',
            children: (
              <>
              <div className="report-split">
                <div style={{ minWidth: 0 }}>
          {generating ? (
            <div style={{ textAlign: 'center', padding: isMobile ? 36 : 80 }}>
              <Spin size="large" />
              <div style={{ marginTop: 16, color: 'var(--dim)', fontSize: 'var(--fs-4)' }}>正在生成周报...</div>
              <StepProgress steps={['汇总数据', '整理内容', '排版输出']} current={genStep} style={{ maxWidth: 360, margin: '20px auto 0' }} />
            </div>
          ) : currentReport ? (
            /* 预览与导出 PNG 用同一模板+同一份数据渲染，所见即所得 */
            currentReport.id ? (
              <div className="content-resolve" style={{ background: 'var(--sunk)', padding: isMobile ? 8 : 24, borderRadius: 0 }}>
                {inlineEditing && (
                  <div style={{ marginBottom: 14, padding: '10px 16px', background: 'var(--upWash)', border: '1px solid var(--upWash)', borderRadius: 0, fontSize: 'var(--fs-4)', color: 'var(--upSoftText)' }}>
                    编辑中：点带虚线框的文字可直接修改；鼠标移到某一条上出现「隐藏」可去掉该条，移到整栏上出现「隐藏本栏」可去掉整个栏目。改完点右上角「保存」。指标数值由核心指标自动计算，不在此处修改。
                  </div>
                )}
                <WeeklyReportCanvas
                  reportId={currentReport.id}
                  refreshKey={previewKey}
                  editing={inlineEditing}
                  onLoaded={setRenderedData}
                  onEdit={handleInlineEdit}
                  onHide={handleInlineHide}
                  onHideSection={handleInlineHideSection}
                />
              </div>
            ) : (
              /* 部门口径是不落库的预览（无 id），无法走服务端渲染，保留原有明细视图 */
              <div className="content-resolve" style={{ background: 'var(--sunk)', padding: isMobile ? 8 : 24, borderRadius: 0 }}>
                {renderReportContent(currentReport.content || currentReport)}
              </div>
            )
          ) : latestError ? (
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
                    hiddenCount={Object.keys(hiddenDraft).length}
                    sectionsOff={Object.values(sectionDraft).filter(Boolean).length}
                    history={reports}
                    onOpenHistory={(h) => viewReport(h.id)}
                    actions={{
                      png: currentReport?.id ? handleExportPng : null,
                      word: () => handleExportDoc(),
                      md: () => handleExportMarkdown(),
                      images: () => setImagesDrawerOpen(true),
                      sections: canEditReport ? openSections : null,
                      edit: canEditReport ? startInlineEdit : null,
                    }}
                  />
                )}
              </div>
              </>
            ),
          },
          {
            key: 'history',
            label: '历史周报',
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
        open={historyModalVisible}
        onCancel={() => { setHistoryModalVisible(false); setHistoryReport(null); }}
        width={isMobile ? 'calc(100vw - 24px)' : 900}
        footer={[
          <Button key="close" onClick={() => { setHistoryModalVisible(false); setHistoryReport(null); }} className="ui-control">关闭</Button>,
          <Button key="png" icon={<LedgerIcon name="fileImage" />} onClick={() => { message.info('请在当前周报Tab中导出PNG'); }} className="ui-control">导出 PNG</Button>,
          <Button key="word" icon={<LedgerIcon name="fileDoc" />} onClick={() => handleExportDoc(historyReport?.content || historyReport)} className="ui-control">导出 Word</Button>,
          <Button key="md" icon={<LedgerIcon name="fileMd" />} onClick={() => handleExportMarkdown(historyReport?.content || historyReport)} className="ui-control">导出 MD</Button>,
        ]}
      >
        <div style={{ background: 'var(--sunk)', padding: isMobile ? 8 : 20, borderRadius: 0, maxHeight: isMobile ? '72vh' : '70vh', overflowY: 'auto' }}>
          {renderReportContent(historyReport?.content || historyReport, true)}
        </div>
      </SurfaceModal>

      <ReportImagesDrawer
        open={imagesDrawerOpen}
        onClose={() => setImagesDrawerOpen(false)}
        reportId={currentReport?.id}
        projects={(getContent()?.project_progress) || []}
      />

      <WeeklyReportEditor
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        reportId={currentReport?.id}
        rendered={renderedData}
        content={currentReport?.content || currentReport}
        onSaved={(nextContent) => {
          setCurrentReport(prev => ({ ...prev, content: nextContent, ...nextContent }));
          setPreviewKey(k => k + 1);
        }}
      />

      {/* 导出图区块显隐配置：勾掉的区块不进 PNG，版式自动收缩 */}
      <SurfaceModal
        title="导出区块"
        open={sectionsOpen}
        onCancel={() => setSectionsOpen(false)}
        onOk={handleSaveSections}
        okText="保存"
        cancelText="取消"
        confirmLoading={savingSections}
        width={520}
      >
        <div style={{ fontSize: 'var(--fs-4)', color: 'var(--faint)', marginBottom: 14 }}>
          选择导出 PNG 时要显示的区块。关掉的区块整块不出现，排版会自动收紧，不会留空白。
        </div>
        {PNG_SECTIONS.map(s => (
          <div
            key={s.key}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '11px 0', borderBottom: '1px solid var(--line)' }}
          >
            <div style={{ paddingRight: 16 }}>
              <div style={{ fontWeight: 600, fontSize: 'var(--fs-4)' }}>{s.label}</div>
              <div style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)', marginTop: 2 }}>{s.hint}</div>
            </div>
            <Switch
              checked={sectionsDraft ? sectionsDraft[s.key] !== false : true}
              onChange={(v) => setSectionsDraft(prev => ({ ...(prev || {}), [s.key]: v }))}
            />
          </div>
        ))}
      </SurfaceModal>
    </div>
  );
}

export default WeeklyReportPage;
