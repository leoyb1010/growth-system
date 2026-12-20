import SurfaceModal from '../components/ui/SurfaceModal';
import { useSearchParams, useLocation } from 'react-router-dom';
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { Card, Row, Col, Button, Form, Input, InputNumber, Select, message, Tag, Progress, Descriptions, Tabs, Popconfirm, Space } from 'antd';
import { notifyFetchError } from '../utils/constants';
import { recoverFromConflict } from '../utils/conflict';
import { undoableDelete, withoutPending } from '../utils/undoableDelete';
import PanelModal from '../components/ui/PanelModal';

import { api, useAuth } from '../hooks/useAuth';
import PageSkeleton from '../components/ui/PageSkeleton';
import EmptyState from '../components/EmptyState';
import AskButton from '../components/ai/AskButton';
import PageHeader from '../components/ui/PageHeader';
import SectionHeader from '../components/ui/SectionHeader';
import PerformancePage from './PerformancePage';
import DepartmentSelect from '../components/DepartmentSelect';
import QuarterCards from '../components/ui/QuarterCards';
import KpiTable, { paceTokenOf, paceColorOf } from '../components/ui/KpiTable';
import LedgerIcon from '../components/ui/LedgerIcon';
import { canUser } from '../permissions/ability';
import useSubmitGuard from '../hooks/useSubmitGuard';

const { Option } = Select;

// 年份输入：受控 onChange 会把「2026」敲成 2 / 20 / 202 / 2026 四次筛选变更，
// 每次都发一轮请求，慢的中间态后到就把表格钉死在某个不存在的年份上。
// 输入过程中只动本地草稿，停手 500ms 后才把**完整且在区间内**的年份提交出去。
function YearInput({ value, onCommit, style }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => { setDraft(value); }, [value]);
  useEffect(() => {
    if (draft === value) return;
    const n = Number(draft);
    if (!Number.isInteger(n) || n < 2020 || n > 2100) return;   // 半截年份（如 202）不提交
    const t = setTimeout(() => onCommit(n), 500);
    return () => clearTimeout(t);
    // onCommit 每次渲染都是新函数，进依赖会让定时器永远重置
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, value]);
  return (
    <InputNumber value={draft} onChange={setDraft}
      min={2020} max={2100} precision={0} style={style}  className="ui-field"/>
  );
}

const periodProgress = (year, quarter = null, now = new Date()) => {
  const qIndex = quarter ? { Q1: 0, Q2: 1, Q3: 2, Q4: 3 }[quarter] : null;
  const start = new Date(Number(year), qIndex == null ? 0 : qIndex * 3, 1);
  const end = new Date(Number(year) + (qIndex == null ? 1 : 0), qIndex == null ? 0 : qIndex * 3 + 3, 1);
  if (now <= start) return 0;
  if (now >= end) return 100;
  return ((now - start) / (end - start)) * 100;
};

function KpiPage() {
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);   // 首屏默认加载中，避免空数组先被渲染成「暂无指标数据，请先录入」
  const [modalVisible, setModalVisible] = useState(false);
  // 顶栏「录入」下拉走的是 ?entry=new 深链;此前没有任何页面消费它,
  // 四个入口点了只跳转不开表单,看起来像坏了(2026-08-22 对抗审计 M3)。
  const [entryParams, setEntryParams] = useSearchParams();
  const entryLocation = useLocation();
  const entryHandled = useRef(false);
  useEffect(() => {
    // 必须先确认地址栏就是本页（r7 M-17）：页面过渡期间旧页还挂在屏幕上，
    // 而 useSearchParams 读的已经是**新** URL —— 从 /kpis 点「录入 → 录入项目」时，
    // 尚未卸载的 KpiPage 会先看到 entry=new、弹出自己的表单并把参数摘掉，
    // ProjectPage 挂载时参数已经没了，表单不弹，看起来就是「按钮坏了」。
    if (entryLocation.pathname !== '/kpis') return;
    if (entryParams.get('entry') !== 'new') {
      // 参数消费后重新待命，同页再次从顶栏录入也要打开表单。
      entryHandled.current = false;
      return;
    }
    if (entryHandled.current) return;
    entryHandled.current = true;
    setEditingRecord(null);
    setModalVisible(true);
    // 必须先挂载弹窗内的 Form 再重置,否则触发 useForm 未连接告警
    setTimeout(() => { try { form.resetFields(); } catch (e) { /* 忽略 */ } }, 0);
    // 用掉即从地址栏摘除,避免刷新/返回时又弹一次
    const next = new URLSearchParams(entryParams);
    next.delete('entry');
    setEntryParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryParams, entryLocation.pathname]);
  const [editingRecord, setEditingRecord] = useState(null);
  const [detailRecord, setDetailRecord] = useState(null);
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [form] = Form.useForm();
  const { user } = useAuth();
  // 写按钮按具体权限点判（r7 M-23）。此前统一用 isDeptManager(roleLevel<=1)：
  // cps_admin 的 roleLevel 也是 1，于是 CPS 管理员看到「新增指标 / 编辑 / 删除」，点了全 403。
  const canCreateKpi = canUser(user, 'kpi.create');
  const canUpdateKpi = canUser(user, 'kpi.update');
  const canDeleteKpi = canUser(user, 'kpi.delete');

  const now = new Date();
  const currentQuarter = now.getMonth() < 3 ? 'Q1' : now.getMonth() < 6 ? 'Q2' : now.getMonth() < 9 ? 'Q3' : 'Q4';
  const [filters, setFilters] = useState({ quarter: currentQuarter, year: now.getFullYear() });
  // 支持 /kpis?tab=performance 深链：/performances 这条老直链重定向过来时要落在业绩页签，
  // 否则用户点开书签看到的是「核心指标」，会以为业绩页没了。
  const [searchParams, setSearchParams] = useSearchParams();
  const TABS = ['kpi', 'annual', 'performance'];
  const urlTab = searchParams.get('tab');
  const [mainTab, setMainTab] = useState(TABS.includes(urlTab) ? urlTab : 'kpi');
  const switchTab = (k) => { setMainTab(k); setSearchParams(k === 'kpi' ? {} : { tab: k }, { replace: true }); };
  // 组件已挂载时地址变了（浏览器前进/后退、外部 Navigate 到 /kpis?tab=…）也要跟随，
  // useState 初值只在首挂载读一次，不加这个 effect 会出现「地址是 performance、页签停在核心指标」。
  useEffect(() => {
    if (urlTab && TABS.includes(urlTab) && urlTab !== mainTab) setMainTab(urlTab);
    if (!urlTab && mainTab !== 'kpi') setMainTab('kpi');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlTab]);
  const [annualKpis, setAnnualKpis] = useState([]);
  const [annualError, setAnnualError] = useState(null);
  const [dataError, setDataError] = useState(null);
  // 请求序号：季度/年份连点时慢的旧响应必须丢弃，否则表格与筛选条对不上
  const dataSeq = useRef(0);
  const annualSeq = useRef(0);
  const [annualModalVisible, setAnnualModalVisible] = useState(false);
  const [annualForm] = Form.useForm();
  // 「较上周」取自指标历史回放（audit_logs），不是周报快照
  const [wowMap, setWowMap] = useState({});
  useEffect(() => {
    let alive = true;
    api.get('/kpis/weekly-delta', { params: { quarter: filters.quarter, year: filters.year } })
      .then((res) => { if (alive && res.code === 0) setWowMap(res.data?.deltas || {}); })
      .catch(() => { /* 取不到就整列显示「—」，不编造 */ });
    return () => { alive = false; };
  }, [filters.quarter, filters.year, refreshVersion]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchData 每次渲染新建，依赖它会每次渲染都重拉；它读的状态就是这里列出的依赖
  useEffect(() => { fetchData(); }, [filters]);

  // 年度指标按「页签 + 年份」取数：年份只挂在 filters 上，少了它改年份就是旧数据顶着新标题，
  // 连完成率配色都是拿新年的时间进度去染旧年的完成率。
  useEffect(() => {
    if (mainTab === 'annual') fetchAnnualKpis();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchAnnualKpis 只读 filters.year，每次渲染新建
  }, [mainTab, filters.year]);

  const fetchData = async () => {
    const seq = ++dataSeq.current;
    setLoading(true);
    try {
      const res = await api.get('/kpis', { params: filters });
      if (seq !== dataSeq.current) return;      // 迟到的旧响应不许覆盖新筛选的结果
      if (res.code === 0) { setData(withoutPending(res.data, 'kpi')); setDataError(null); }
    } catch (err) {
      if (seq !== dataSeq.current) return;
      // 接口挂了却渲染「暂无指标数据」＝ 把故障说成没数据，指标系统里这是错数
      setDataError(notifyFetchError(err, '获取数据失败'));
      // 同时清空旧行：不清的话「先成功、再换季度/年份失败」会让上一组筛选的表格
      // 继续挂在新的季度标题下，只有一条转瞬即逝的 toast——筛选条与数字对不上，
      // 比空表更容易被当成真数据读走。
      setData([]);
    } finally {
      if (seq === dataSeq.current) setLoading(false);
    }
  };
  // 可撤销删除到点提交 / 撤销后的刷新要用「那时」最新的筛选，不能用点删除那一刻闭包里的旧 fetchData（2026-09-23 复审）
  const fetchDataRef = useRef(fetchData);
  fetchDataRef.current = fetchData;

  const fetchAnnualKpis = async () => {
    const seq = ++annualSeq.current;
    try {
      const res = await api.get('/kpis', { params: { year: filters.year } });
      if (seq !== annualSeq.current) return;
      if (res.code === 0) { setAnnualKpis(res.data); setAnnualError(null); }
    } catch (err) {
      if (seq !== annualSeq.current) return;
      setAnnualKpis([]);
      setAnnualError(notifyFetchError(err, '获取年度指标失败'));
    }
  };

  // 年度指标录入：后端单事务批量创建；未填写目标的季度不建行。
  const handleAnnualSubmit = async (values) => {
    try {
      const { dept_id, indicator_name, unit, q1_target, q2_target, q3_target, q4_target, q1_actual, q2_actual, q3_actual, q4_actual } = values;
      const quarters = ['Q1', 'Q2', 'Q3', 'Q4'];
      const targets = [q1_target, q2_target, q3_target, q4_target];
      const actuals = [q1_actual, q2_actual, q3_actual, q4_actual];
      const res = await api.post('/kpis/annual', {
        dept_id, year: filters.year, indicator_name, unit: unit || '万元',
        quarters: quarters.map((quarter, index) => ({ quarter, target: targets[index], actual: actuals[index] })),
      });
      const created = res.data?.created?.map((row) => row.quarter).join('、') || '';
      message.success(`年度指标创建成功${created ? `（${created}）` : ''}`);
      setAnnualModalVisible(false);
      annualForm.resetFields();
      fetchAnnualKpis();
      fetchData();
      setRefreshVersion((v) => v + 1);
    } catch (err) {
      notifyFetchError(err, '年度指标创建失败');
    }
  };

  const handleSubmit = async (values) => {
    try {
      const payload = { ...values, year: values.year || new Date().getFullYear() };
      if (editingRecord) {
        // 乐观锁：把打开表单时读到的 updated_at 原样回传，后端据此判断这行有没有被别人改过。
        // 周会前多人同时改指标是常态，不带版本号的话后写方会静默盖掉先写方，两边都以为存成功了。
        payload.updated_at = editingRecord.updated_at;
        await api.put(`/kpis/${editingRecord.id}`, payload);
        message.success('已更新');
      }
      else { await api.post('/kpis', payload); message.success('已创建'); }
      setModalVisible(false); setEditingRecord(null); form.resetFields(); fetchData();
      setRefreshVersion((v) => v + 1);
    } catch (err) {
      // 409 后必须取回最新 updated_at（审计 L-2 的死循环），见 utils/conflict
      if (await recoverFromConflict(err, {
        editingRecord, setEditingRecord,
        refetch: () => api.get('/kpis', { params: { quarter: editingRecord.quarter, year: editingRecord.year } }),
        notice: '这条指标已被他人修改，已取回最新版本——请核对数值后重新保存',
      })) return;
      notifyFetchError(err, '操作失败');
    }
  };

  // 提交锁（2026-09-23 v1.101.0）：onOk 是 form.submit()，弹层外壳拿不到 Promise，
  // 在这里把真正的提交包一层 ref 锁，并把 loading 回灌给「确定」按钮 —— 慢网双击不再写两次。
  const { submit: guardedSubmit, isSubmitting } = useSubmitGuard(handleSubmit);
  const { submit: guardedAnnualSubmit, isSubmitting: annualSubmitting } = useSubmitGuard(handleAnnualSubmit);

  const handleEdit = (record) => {
    setEditingRecord(record);
    form.setFieldsValue(record);
    setModalVisible(true);
  };

  // 删除：确认后 8 秒内可撤销（2026-09-23）；汇总卡片在真正删掉后才跟着刷新
  const handleDelete = (id) => {
    const row = data.find((x) => x.id === id);
    const name = row ? [row.indicator_name, row.quarter].filter(Boolean).join(' · ') : '';
    undoableDelete({
      key: `kpi:${id}`,
      label: name ? `已删除「${name}」` : '已删除指标',
      onHide: () => setData((prev) => prev.filter((x) => x.id !== id)),
      onRestore: () => fetchDataRef.current(),
      commit: () => api.delete(`/kpis/${id}`),
      onCommitted: () => { fetchDataRef.current(); setRefreshVersion((v) => v + 1); },
    });
  };

  const showDetail = (record) => { setDetailRecord(record); setDrawerVisible(true); };

  // 着色一律先吃后端的 progress_status（已按指标方向折算），拿不到才回退到「完成率 vs 时间进度」。
  // 客诉率 target 5 / actual 2 那一行就是靠这个才不会一边写「✓ 超前」一边染落后绿（r7 M-4）。
  const getCompletionColor = (status, rate, timeProgress) => paceColorOf(status, rate, timeProgress);
  const getCompletionTextColor = (status, rate, timeProgress) => paceColorOf(status, rate, timeProgress, true);

  // ===== 明细表与四季度卡的数据（方案 §4.5）=====
  // 时间进度：季度视图看本季，用于完成率条上的刻度与「节奏」列
  const quarterTimeProgress = useMemo(() => {
    const qIdx = { Q1: 0, Q2: 1, Q3: 2, Q4: 3 }[filters.quarter];
    if (qIdx == null) return null;
    const y = filters.year;
    const start = new Date(y, qIdx * 3, 1);
    const end = new Date(y, qIdx * 3 + 3, 1);
    const now = new Date();
    if (now <= start) return 0;
    if (now >= end) return 100;
    return ((now - start) / (end - start)) * 100;
  }, [filters.quarter, filters.year]);

  const kpiRows = useMemo(() => data.map((item) => ({
    key: item.id,
    name: item.indicator_name,
    dept: item.Department?.name || '—',
    unit: item.unit || '',
    target: Number(item.target) || 0,
    actual: Number(item.actual) || 0,
    wow: wowMap[item.id] ?? null,
    // 后端方向感知状态原样带给明细表着色（r7 M-4），前端不再自算
    status: item.progress_status,
    _raw: item,
  })), [data, wowMap]);

  // 明细表底部仅用于说明「当前列表全部金额指标」的规模，不冒充部门 GMV。
  // 顶部四季度部门 GMV 由后端统一口径接口提供，不能复用这里的金额合计。
  const kpiSummary = useMemo(() => {
    const money = kpiRows.filter((r) => /万元|万/.test(r.unit) && !/单|笔|%/.test(r.unit));
    if (!money.length) return null;
    return {
      name: `金额合计（${money.length} 项万元指标）`,
      target: money.reduce((s2, r) => s2 + r.target, 0),
      actual: money.reduce((s2, r) => s2 + r.actual, 0),
      wow: money.some((r) => r.wow != null) ? money.reduce((s2, r) => s2 + (r.wow || 0), 0) : null,
    };
  }, [kpiRows]);

  // 四季度部门 GMV：后端复用 gmvComposition，前端不再把全部 KPI 行混加。
  const [quarterCards, setQuarterCards] = useState([]);
  useEffect(() => {
    let alive = true;
    const now2 = new Date();
    const curQ = `Q${Math.ceil((now2.getMonth() + 1) / 3)}`;
    api.get('/kpis/quarter-gmv-summary', { params: { year: filters.year } })
      .then((res) => {
        if (!alive || res.code !== 0) return;
        setQuarterCards((res.data || []).map((item) => ({
          ...item,
          is_current: item.quarter === curQ && filters.year === now2.getFullYear(),
          time_progress: item.quarter === curQ ? periodProgress(filters.year, item.quarter, now2) : null,
        })));
      })
      .catch((error) => {
        if (!alive) return;
        setQuarterCards([]);
        notifyFetchError(error, '获取季度部门 GMV 失败');
      });
    return () => { alive = false; };
  }, [filters.year, refreshVersion]);

  // 2026-09-02 r7：删掉 grouped / indicatorColors / defaultColor / indicatorGroups 四段死代码。
  // 卡片网格换成明细表之后就没有任何地方读它们了，却每次渲染都重算一遍，
  // 其中 defaultColor 还把图形色 --downSoft 当 color 用（tokens.js 明令禁止，对比度不达标）。
  // 需要恢复指标卡时请连同配色一起重新设计，不要复活这段。

  return (
    <div className={["app-page", 'ui-page-kpi'].filter(Boolean).join(' ')}>
      <PageHeader help="kpi" title="指标与目标" subtitle="核心指标 + 业务线业绩统一管理中心" />
      <Tabs
        activeKey={mainTab}
        onChange={switchTab}
        style={{ marginBottom: 16 }}
        items={[
          { key: 'kpi', label: '核心指标' },
          { key: 'annual', label: '年度指标' },
          { key: 'performance', label: '业务线业绩' },
        ]}
       className="ui-tabs"/>
      {mainTab === 'performance' ? <PerformancePage /> : mainTab === 'annual' ? (
      <>
      <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} styles={{ body: { padding: '12px 16px' } }} style={{ marginBottom: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h2 style={{ margin: 0 }}>年度指标汇总</h2>
        <div style={{ display: 'flex', gap: 8 }}>
          <YearInput value={filters.year} onCommit={(v) => setFilters((prev) => ({ ...prev, year: v }))} style={{ width: 100 }} />
          {canCreateKpi && (
            <Button type="primary" icon={<LedgerIcon name="plus" />} onClick={() => { annualForm.resetFields(); setAnnualModalVisible(true); }} className="ui-control">
              新增年度指标
            </Button>
          )}
        </div>
      </div>
      </Card>

      {/* 按部门和指标名分组，全年累计 */}
      {annualError ? (
        <EmptyState variant="error" title="年度指标没能加载出来" reason={annualError}
          extra={<Button onClick={fetchAnnualKpis} className="ui-control">重试</Button>} />
      ) : (() => {
        // 按部门+指标名聚合
        const grouped = {};
        annualKpis.forEach(item => {
          const key = `${item.Department?.name || '未知'}_${item.indicator_name}`;
          if (!grouped[key]) grouped[key] = { dept: item.Department?.name || '未知', indicator: item.indicator_name, unit: item.unit, quarters: {}, totalTarget: 0, totalActual: 0 };
          // progress_status 一起带上：季度格的着色要吃后端方向折算后的状态（r7 M-4）
          grouped[key].quarters[item.quarter] = { target: parseFloat(item.target), actual: parseFloat(item.actual), completion_rate: item.completion_rate, progress_status: item.progress_status };
          grouped[key].totalTarget += parseFloat(item.target);
          grouped[key].totalActual += parseFloat(item.actual);
        });

        const items = Object.values(grouped);
        if (items.length === 0) return <EmptyState variant="data" title="这一年还没有录入指标" reason="点右上角「新增年度指标」，填写需要创建的季度目标。" />;

        return (
          <Row gutter={[16, 16]}>
            {items.map((item, idx) => {
              const totalRate = item.totalTarget > 0 ? parseFloat(((item.totalActual / item.totalTarget) * 100).toFixed(2)) : 0;
              const tpNum = periodProgress(filters.year);
              // 全年合计是前端把四个季度加起来算的，后端没有对应的方向感知状态可吃，
              // 只能走回退口径（第二个参数传 undefined 即显式声明「无状态」）。
              // 反向指标（客诉率）的年度卡因此仍按原始完成率判，属已知回退——
              // 要根治得由后端补一条带 progress_status 的年度汇总。
              const statusTone = paceTokenOf(undefined, totalRate, tpNum);
              const statusVar = `var(--${statusTone})`;
              const statusLabel = statusTone === 'up' ? '超前' : statusTone === 'upSoft' ? '接近' : '落后';
              return (
                <Col xs={24} sm={12} lg={8} key={idx}>
                  <Card className={["surface-card", 'ui-card'].filter(Boolean).join(' ')} style={{ borderRadius: 0, height: '100%' }} styles={{ body: { padding: 20 } }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                      <div>
                        <div style={{ fontSize: 'var(--fs-4)', fontWeight: 600, color: 'var(--ink)' }}>{item.indicator}</div>
                        <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>{item.dept}</div>
                      </div>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <AskButton context={`${filters.year}年 ${item.dept} ${item.indicator}，全年完成 ${Number(item.totalActual).toLocaleString(undefined, { maximumFractionDigits: 0 })}${item.unit || ''}，完成率 ${totalRate}%`} />
                        <Tag color={statusVar}>{statusLabel} {totalRate}%</Tag>
                      </span>
                    </div>
                    <Progress percent={Math.min(totalRate, 100)} strokeColor={statusVar} trailColor="var(--sunk)" showInfo={false} size={[undefined, 8]} style={{ marginBottom: 12 }} />
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--fs-5)', color: 'var(--dim)', marginBottom: 8 }}>
                      <span>全年目标 {Number(item.totalTarget).toLocaleString(undefined, { maximumFractionDigits: 0 })} {item.unit}</span>
                      <span>全年完成 {Number(item.totalActual).toLocaleString(undefined, { maximumFractionDigits: 0 })} {item.unit}</span>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                      {['Q1', 'Q2', 'Q3', 'Q4'].map(q => {
                        const qd = item.quarters[q];
                        return (
                          <div key={q} style={{ textAlign: 'center', background: 'var(--sunk)', borderRadius: 0, padding: '6px 4px' }}>
                            <div style={{ fontSize: 'var(--fs-6)', fontWeight: 600, color: 'var(--ink)' }}>{q}</div>
                            <div style={{ fontSize: 'var(--fs-5)', fontWeight: 700, color: qd ? getCompletionTextColor(qd.progress_status, qd.completion_rate, periodProgress(filters.year, q)) : 'var(--faint)' /* --line 是边框色，当文字 1.07:1 等于隐形 */ }}>
                              {qd ? `${qd.completion_rate}%` : '-'}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                </Col>
              );
            })}
          </Row>
        );
      })()}
      </>
      ) : (
      <>
      {/* 筛选条：不再套一层带 h2 的白卡 —— 页头 + 页签已经说明这是核心指标，第三遍标题只占高度 */}
      <div className="kpi-filter">
        <span className="kpi-filter-note">按季度查看各部门指标 · 完成率条上的竖线是当前时间进度</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <Select value={filters.quarter} onChange={(v) => setFilters({ ...filters, quarter: v })} style={{ width: 100 }} className="ui-field">
            <Option value="Q1">Q1</Option><Option value="Q2">Q2</Option><Option value="Q3">Q3</Option><Option value="Q4">Q4</Option>
          </Select>
          <YearInput value={filters.year} onCommit={(v) => setFilters((prev) => ({ ...prev, year: v }))} style={{ width: 100 }} />
          {canCreateKpi && (
            <Button type="primary" icon={<LedgerIcon name="plus" />} onClick={() => { setEditingRecord(null); form.resetFields(); setModalVisible(true); }} className="ui-control">
              新增指标
            </Button>
          )}
        </div>
      </div>

      <SectionHeader title="部门 GMV · 各季度目标与完成值" subtitle="与经营主控台、预测和周报使用同一汇总口径" />
      <QuarterCards items={quarterCards} unit="万元" />

      {/* 指标明细表：单位提到列名，完成率条带时间进度刻度 */}
      {loading && kpiRows.length === 0 ? (
        /* 加载支必须排在空态之前：/kpis 的写入口就在同屏，
           把「还没到」说成「请先录入」会直接诱发重复录入 */
        <PageSkeleton variant="table" />
      ) : dataError && kpiRows.length === 0 ? (
        <EmptyState variant="error" title="指标数据没能加载出来" reason={dataError}
          extra={<Button onClick={fetchData} className="ui-control">重试</Button>} />
      ) : kpiRows.length === 0 ? (
        <EmptyState variant="data" title="本季还没有录入指标" reason="点右上角「新增指标」补上本季目标与实际，主控台和预测才有数可算。" />
      ) : (
        <KpiTable
          rows={kpiRows}
          summary={kpiSummary}
          timeProgress={quarterTimeProgress}
          unit="万"
          onRow={(r) => showDetail(r._raw)}
        />
      )}

      {/* 详情抽屉 */}
      <PanelModal
        title={detailRecord ? `${detailRecord.Department?.name} · ${detailRecord.indicator_name}` : '指标详情'}
        open={drawerVisible}
        onClose={() => { setDrawerVisible(false); setDetailRecord(null); }}
        width={480}
        extra={detailRecord && (canDeleteKpi || canUpdateKpi) ? (
          <Space>
            {/* 删除入口原本在卡片网格上，网格换成明细表后这里是唯一入口。
                删和改是两个权限点：只有 kpi.update 的人应该看到「编辑」而看不到「删除」。 */}
            {canDeleteKpi && (
              <Popconfirm title="确定删除该指标？" okText="删除" okType="danger"
                onConfirm={() => { setDrawerVisible(false); handleDelete(detailRecord.id); }}>
                <Button danger icon={<LedgerIcon name="trash" />} className="ui-control">删除</Button>
              </Popconfirm>
            )}
            {canUpdateKpi && <Button type="primary" icon={<LedgerIcon name="edit" />} onClick={() => { setDrawerVisible(false); handleEdit(detailRecord); }} className="ui-control">编辑</Button>}
          </Space>
        ) : null}
      >
        {detailRecord && (
          <div>
            <div style={{ textAlign: 'center', marginBottom: 24 }}>
              <Progress
                type="dashboard"
                percent={Math.min(detailRecord.completion_rate, 100)}
                strokeColor={getCompletionColor(detailRecord.progress_status, detailRecord.completion_rate, detailRecord.time_progress)}
                format={() => `${detailRecord.completion_rate}%`}
                size={160}
              />
              {/* 这句文案读的是 progress_label，颜色就必须读同一来源的 progress_status，
                  否则会出现「✓ 超前于时间进度」配一身落后绿的自打脸（r7 M-4） */}
              <div style={{ marginTop: 12, fontSize: 'var(--fs-3)', fontWeight: 600, color: getCompletionTextColor(detailRecord.progress_status, detailRecord.completion_rate, detailRecord.time_progress) }}>
                {detailRecord.progress_label === '超前' ? '✓ 超前于时间进度' : detailRecord.progress_label === '正常' ? '与时间进度持平' : '落后于时间进度'}
              </div>
            </div>
            <Descriptions column={1} bordered size="small" styles={{ label: { fontWeight: 600, background: 'var(--sunk)', width: 100 } }}>
              <Descriptions.Item label="部门">{detailRecord.Department?.name}</Descriptions.Item>
              <Descriptions.Item label="指标">{detailRecord.indicator_name}</Descriptions.Item>
              <Descriptions.Item label="季度">{detailRecord.quarter}</Descriptions.Item>
              <Descriptions.Item label="目标值">{Number(detailRecord.target).toLocaleString(undefined, { maximumFractionDigits: 0 })} {detailRecord.unit}</Descriptions.Item>
              <Descriptions.Item label="完成值">{Number(detailRecord.actual).toLocaleString(undefined, { maximumFractionDigits: 0 })} {detailRecord.unit}</Descriptions.Item>
              <Descriptions.Item label="差距">{(parseFloat(detailRecord.actual) - parseFloat(detailRecord.target)).toLocaleString(undefined, { maximumFractionDigits: 0 })} {detailRecord.unit}</Descriptions.Item>
              <Descriptions.Item label="完成率">
                <span style={{ color: getCompletionTextColor(detailRecord.progress_status, detailRecord.completion_rate, detailRecord.time_progress), fontWeight: 600 }}>{detailRecord.completion_rate}%</span>
              </Descriptions.Item>
            </Descriptions>
          </div>
        )}
      </PanelModal>

      {/* 编辑弹窗 */}
      <SurfaceModal
        title={editingRecord ? '编辑指标' : '新增指标'}
        open={modalVisible}
        onOk={() => form.submit()}
        confirmLoading={isSubmitting}
        onCancel={() => { setModalVisible(false); setEditingRecord(null); }}
      >
        <Form form={form} onFinish={guardedSubmit} layout="vertical" className="ui-form">
          <Row gutter={16}>
            <Col xs={24} sm={12} md={8}>
              <Form.Item name="dept_id" label="部门" rules={[{ required: true }]} initialValue={1}>
                <DepartmentSelect />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={8}>
              <Form.Item name="quarter" label="季度" rules={[{ required: true }]} initialValue={currentQuarter}>
                <Select className="ui-field"><Option value="Q1">Q1</Option><Option value="Q2">Q2</Option><Option value="Q3">Q3</Option><Option value="Q4">Q4</Option></Select>
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={8}>
              <Form.Item name="year" label="年份" initialValue={now.getFullYear()}>
                <InputNumber min={2020} max={2030} style={{ width: '100%' }}  className="ui-field"/>
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="indicator_name" label="指标名" rules={[{ required: true }]}>
            <Input placeholder="如：GMV、净利润"  className="ui-field"/>
          </Form.Item>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="target" label="目标值" rules={[{ required: true }]}>
                <InputNumber min={0} style={{ width: '100%' }} placeholder="目标值"  className="ui-field"/>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="actual" label="完成值" rules={[{ required: true }]}>
                <InputNumber min={0} style={{ width: '100%' }} placeholder="完成值"  className="ui-field"/>
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="unit" label="单位" initialValue="万元">
            <Input placeholder="如：万元、个、%"  className="ui-field"/>
          </Form.Item>
        </Form>
      </SurfaceModal>

      </>)}

      {/* 年度指标录入弹窗 */}
      <SurfaceModal
        title="新增年度指标"
        open={annualModalVisible}
        onOk={() => annualForm.submit()}
        confirmLoading={annualSubmitting}
        onCancel={() => { setAnnualModalVisible(false); annualForm.resetFields(); }}
        width={640}
      >
        <Form form={annualForm} onFinish={guardedAnnualSubmit} layout="vertical" className="ui-form">
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="dept_id" label="部门" rules={[{ required: true }]} initialValue={1}>
                <DepartmentSelect />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="indicator_name" label="指标名" rules={[{ required: true }]}>
                <Input placeholder="如：GMV、净利润"  className="ui-field"/>
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="unit" label="单位" initialValue="万元">
            <Input placeholder="如：万元、个、%"  className="ui-field"/>
          </Form.Item>
          <div style={{ marginBottom: 12, padding: '8px 10px', background: 'var(--surface1)', borderLeft: '3px solid var(--accent)', fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>
            只创建已填写“目标”的季度；完成值留空按 0 记录。四个季度由服务端单事务提交，失败不会留下半套数据。
          </div>
          <div style={{ marginBottom: 12, fontSize: 'var(--fs-4)', color: 'var(--dim)', fontWeight: 600 }}>各季度目标与完成值</div>
          {['Q1', 'Q2', 'Q3', 'Q4'].map(q => (
            <Row gutter={16} key={q} style={{ marginBottom: 4 }}>
              <Col span={4} style={{ lineHeight: '32px', fontWeight: 600, textAlign: 'center' }}>{q}</Col>
              <Col span={10}>
                <Form.Item name={`${q.toLowerCase()}_target`} label="目标" style={{ marginBottom: 8 }}>
                  <InputNumber min={0} style={{ width: '100%' }} placeholder="目标值"  className="ui-field"/>
                </Form.Item>
              </Col>
              <Col span={10}>
                <Form.Item name={`${q.toLowerCase()}_actual`} label="完成" style={{ marginBottom: 8 }}>
                  <InputNumber min={0} style={{ width: '100%' }} placeholder="完成值"  className="ui-field"/>
                </Form.Item>
              </Col>
            </Row>
          ))}
        </Form>
      </SurfaceModal>
    </div>
  );
}

export default KpiPage;
