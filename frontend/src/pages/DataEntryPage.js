import CycleGoalFields from '../components/ui/CycleGoalFields';
import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import PageHeader from '../components/ui/PageHeader';
import {
  Tabs, Form, Input, InputNumber, Select, DatePicker, Button, message, Row, Col, Checkbox
} from 'antd';

import { api, useAuth } from '../hooks/useAuth';
import { canUser, homeRouteFor } from '../permissions/ability';
import { Navigate } from 'react-router-dom';
import useSubmitGuard from '../hooks/useSubmitGuard';
import useUnsavedGuard from '../hooks/useUnsavedGuard';
import { confirmDiscard } from '../utils/unsavedGuard';
import DepartmentSelect from '../components/DepartmentSelect';
import dayjs from 'dayjs';
import LedgerIcon from '../components/ui/LedgerIcon';
import { notifyFetchError } from '../utils/constants';

const { Option } = Select;
const { TextArea } = Input;

// 五大模块的录入约定。状态/频率/责任来自系统实际规则，与各页问号说明保持一致。
const ENTRY_CARDS = [
  { key: 'kpi', perm: 'kpi.create', title: '核心指标', status: '按季录入', desc: '指标名 / 单位 / 周期 / 目标与完成值；部门 GMV 总计 = 拓展组 + 私域组（两行均需手工录入，系统不自动派生）', freq: '每季设目标，每周更新完成值', role: '部门负责人' },
  { key: 'project', perm: 'project.create', title: '重点工作', status: '持续维护', desc: '项目是唯一维护入口，其他页面只引用；每日推进在「今日更新」抽屉里做', freq: '每日更新进展', role: '项目负责人' },
  { key: 'performance', perm: 'performance.create', title: '业务线业绩', status: '按需录入', desc: '业务线维度的收入 / 目标，与部门指标并行、不合并计入 GMV 总计', freq: '按月', role: '业务线负责人' },
  { key: 'monthly-task', perm: 'monthly_task.create', title: '月度工作', status: '按月录入', desc: '季度目标的月度拆解层，指标管数字、这里管要做的事', freq: '月初立项，月中更新', role: '部门负责人' },
  { key: 'achievement', perm: 'achievement.create', title: '季度成果', status: '沉淀', desc: '可复用的方法 / 工具 / 流程；周报「新增成果」直接取自这里', freq: '随时沉淀，季末归档', role: '全员' },
];

// 每张表独立提交、单独上锁。连续录入仅沿用范围字段，数值与文本恢复表单默认值。
const SCOPE_FIELDS = ['dept_id', 'quarter', 'month', 'unit', 'management_mode', 'due_date', 'completed_at'];
function EntryForm({ tabKey, active, markDirty, endpoint, form, firstField, children }) {
  const continueRef = useRef(false);
  const [focusNext, setFocusNext] = useState(false);
  const { submit, isSubmitting } = useSubmitGuard(async (values) => {
    const keepScope = continueRef.current;
    continueRef.current = false;
    try {
      let payload = { ...values };
      // 月份字段：DatePicker 返回 dayjs 对象，转为 YYYY-MM 字符串
      if (payload.month && dayjs.isDayjs(payload.month)) {
        payload.month = payload.month.format('YYYY-MM');
      }
      if (endpoint === '/projects' && payload.management_mode === 'continuous') {
        delete payload.progress_pct;
        if (payload.cycle_goal && (payload.cycle_goal.metric_name || payload.cycle_goal.target_value != null)) {
          payload.cycle_goal = { ...payload.cycle_goal, year: dayjs().year(), quarter: payload.quarter, checkpoint_date: payload.cycle_goal.checkpoint_date?.format('YYYY-MM-DD') || null };
        } else delete payload.cycle_goal;
      }
      if (endpoint === '/projects') payload.due_date = values.due_date?.format('YYYY-MM-DD') || null;
      if (endpoint === '/achievements') payload.completed_at = values.completed_at?.format('YYYY-MM-DD') || null;
      const res = await api.post(endpoint, payload);
      if (res.code !== 0) throw new Error(res.message || '录入失败');
      message.success('录入成功');
      form.resetFields();
      if (keepScope) {
        const scope = Object.fromEntries(SCOPE_FIELDS.filter(k => values[k] !== undefined).map(k => [k, values[k]]));
        form.setFieldsValue(scope);
        setFocusNext(true);
      }
      markDirty(tabKey, false);
    } catch (err) {
      notifyFetchError(err, '录入失败');
    }
  });

  useEffect(() => {
    if (!focusNext || isSubmitting) return;
    if (active) form.getFieldInstance(firstField)?.focus?.();
    setFocusNext(false);
  }, [focusNext, isSubmitting, active, form, firstField]);

  return (
    <Form name={tabKey} form={form} disabled={isSubmitting} layout="vertical" className="ui-form"
      onValuesChange={() => markDirty(tabKey, true)} onFinish={submit}
      onFinishFailed={() => { continueRef.current = false; }}>
      {children}
      <Form.Item>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <Button type="primary" icon={<LedgerIcon name="save" />} htmlType="submit" loading={isSubmitting}
            onClick={() => { continueRef.current = false; }} className="ui-control">提交录入</Button>
          <Button htmlType="button" disabled={isSubmitting} className="ui-control"
            onClick={() => { continueRef.current = true; form.submit(); }}>保存并继续</Button>
        </div>
      </Form.Item>
    </Form>
  );
}

function DataEntryPage() {
  const navigate = useNavigate();
  const { user } = useAuth();

  // 按权限点过滤可录入的模块（2026-09-02 复审 C-2）。
  //
  // 这一页是 S-5 收口时唯一没加路由守卫的业务页，而它恰好是「五张能提交的创建表单」：
  // 督导敲一下地址就能看到完整录入台，填完点提交才被后端 403 —— 与 r7 亲验 /users
  // 时看到的现象一模一样。之所以不能整页套 RequireMenu：那道菜单门槛是 project.create，
  // 会把「只能录月度重点/季度成果」的部门成员一起挡在门外。正解是按页签逐个判。
  //
  // 权限点必须与 Layout 顶栏「录入」下拉的 dataEntryItems 同一套，两边分叉就会出现
  // 「下拉里有、点进来没有」这类只在某个角色上复现的怪 bug。
  const visibleCards = ENTRY_CARDS.filter((c) => canUser(user, c.perm));
  const allowedKeys = visibleCards.map((c) => c.key);

  const [activeTab, setActiveTab] = useState(() => allowedKeys[0] || 'kpi');

  const [kpiForm] = Form.useForm();
  const [projectForm] = Form.useForm();
  const projectMode = Form.useWatch('management_mode', projectForm);
  const projectQuarter = Form.useWatch('quarter', projectForm);
  const [performanceForm] = Form.useForm();
  const [taskForm] = Form.useForm();
  const [achievementForm] = Form.useForm();

  const currentQuarter = dayjs().quarter();
  const quarterMap = { 1: 'Q1', 2: 'Q2', 3: 'Q3', 4: 'Q4' };
  const defaultQuarter = quarterMap[currentQuarter] || 'Q2';
  const currentMonth = dayjs().format('YYYY-MM');

  // 页签保留已挂载的表单。一个模块保存成功时，只解除它自己的离开保护。
  const [dirty, setDirty] = useState({});
  const markDirty = (key, value) => setDirty((prev) => prev[key] === value ? prev : { ...prev, [key]: value });
  const pending = visibleCards.filter((card) => dirty[card.key]).map((card) => card.title);
  useUnsavedGuard(pending.length > 0, `${pending.join('、')}尚未提交，离开录入台后会丢失。`);
  const changeTab = async (next) => {
    if (next === activeTab) return;
    if (dirty[activeTab] && !await confirmDiscard({
      title: '切换录入模块？', content: '当前内容尚未提交，切换后会保留在此模块。离开录入台前请记得保存。',
      okText: '切换模块', cancelText: '继续填写',
    })) return;
    setActiveTab(next);
  };
  const entryProps = (tabKey) => ({ tabKey, active: activeTab === tabKey, markDirty });

  const deptSelect = <DepartmentSelect placeholder="请选择部门" />;

  const quarterSelect = (
    <Select placeholder="请选择季度" className="ui-field">
      <Option value="Q1">Q1</Option>
      <Option value="Q2">Q2</Option>
      <Option value="Q3">Q3</Option>
      <Option value="Q4">Q4</Option>
    </Select>
  );

  const statusSelect = (
    <Select placeholder="请选择状态" className="ui-field">
      <Option value="未启动">未启动</Option>
      <Option value="进行中">进行中</Option>
      <Option value="风险">风险</Option>
      <Option value="完成">完成</Option>
    </Select>
  );

  const prioritySelect = (
    <Select placeholder="请选择优先级" className="ui-field">
      <Option value="高">高</Option>
      <Option value="中">中</Option>
      <Option value="低">低</Option>
    </Select>
  );

  // 一个模块都录不了的账号（督导、CPS/ASO 各角色）不该看到录入台。
  // 直接送回该账号自己的首页，与 RequireMenu 的处置一致：地址多半来自旧书签或
  // 别人转发，对当事人不是「操作失败」，只是「这页不归你用」。
  //
  // 这个早退必须放在所有 hook 调用之后：放在 useState/useForm 之前会让不同角色
  // 走出不同的 hook 数量，直接违反 hooks 规则。
  if (!visibleCards.length) {
    return <Navigate to={homeRouteFor(user?.role, user?.cps_role, user?.aso_role)} replace />;
  }

  return (
    <div className="ui-page-dataentry">
      <PageHeader
        help="dataEntry"
        title="数据录入"
        subtitle="按模块填写数据，选择「保存并继续」可沿用部门、周期等信息"
      />

      {/* 录入台（2026-08-19 品牌化重设计）：左侧模块导轨 + 右侧文档式表单。
          以前是"六张入口卡 + 卡片式页签 + 一张 700px 白卡表单"，三层壳叠着，像草稿表格。
          现在：左边一列告诉你"录什么、多久录一次、谁负责"，右边一张纸只放这一件事的字段。
          表单字段、校验、提交链路一个都没动。 */}
      <div className="entry-layout">
        <div className="entry-mobile-nav" aria-label="选择录入模块">
          <Select value={activeTab} onChange={changeTab} aria-label="当前录入模块"
            options={visibleCards.map((card) => ({ value: card.key, label: `${card.title} · ${card.status}` }))}  className="ui-field"/>
          <Button onClick={() => navigate('/cps')} icon={<LedgerIcon name="rise" />} className="ui-control">专项录入</Button>
        </div>
        <aside className="entry-rail l1" aria-label="录入模块">
          {visibleCards.map((c) => (
            <button type="button" key={c.key}
              className={activeTab === c.key ? 'entry-nav entry-nav-on' : 'entry-nav'}
              aria-pressed={activeTab === c.key} onClick={() => changeTab(c.key)}>
              <span className="entry-nav-h"><b>{c.title}</b><em>{c.status}</em></span>
              <span className="entry-nav-meta">{c.freq} · {c.role}</span>
            </button>
          ))}
          {/* 这是跳去连包投流页的快捷入口，本身不录数据；但对没有 cps.read 的账号，
              点过去会被路由守卫原地弹回，等于给人一个死链接，所以同样按权限显示。 */}
          {canUser(user, 'cps.read') && (
            <button type="button" className="entry-nav entry-nav-link" onClick={() => navigate('/cps')}>
              <span className="entry-nav-h"><b>连包投流日报</b><em>专项 →</em></span>
              <span className="entry-nav-meta">每日 · 渠道账号 / CPS 运营 · 在连包投流页录入或导入</span>
            </button>
          )}
        </aside>
        <section className="entry-doc l2">
          {(() => { const c = visibleCards.find((x) => x.key === activeTab) || visibleCards[0]; return (
            <header className="entry-doc-head">
              <div className="entry-doc-title">{c.title}<em>{c.status}</em></div>
              <div className="entry-doc-desc">{c.desc}</div>
              <div className="entry-doc-facts"><span>频率<b>{c.freq}</b></span><span>责任<b>{c.role}</b></span></div>
            </header>
          ); })()}
      <Tabs
        activeKey={activeTab}
        onChange={changeTab}
        renderTabBar={() => null}
        animated={false}
        // 表单本体同样按权限过滤：只藏导航不藏表单等于没藏（activeTab 可被 URL/状态带到越权页签）
        items={[
          {
            key: 'kpi',
            label: <span><LedgerIcon name="dashboard" /> 核心指标</span>,
            children: (
              <>
              <div className="entry-form">
                <EntryForm {...entryProps('kpi')} form={kpiForm} endpoint="/kpis" firstField="indicator_name">
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item name="dept_id" label="部门" rules={[{ required: true }]}>
                        {deptSelect}
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item name="quarter" label="季度" rules={[{ required: true }]} initialValue={defaultQuarter}>
                        {quarterSelect}
                      </Form.Item>
                    </Col>
                  </Row>
                  <Form.Item name="indicator_name" label="指标名称" rules={[{ required: true }]}>
                    <Input placeholder="如：GMV、净利润、新客数"  className="ui-field"/>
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
                </EntryForm>
              </div>
              </>
            ),
          },
          {
            key: 'project',
            label: <span><LedgerIcon name="project" /> 重点工作</span>,
            children: (
              <>
              <div className="entry-form">
                <EntryForm {...entryProps('project')} form={projectForm} endpoint="/projects" firstField={projectMode === 'continuous' ? ['cycle_goal', 'metric_name'] : 'type'}>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item name="dept_id" label="部门" rules={[{ required: true }]}>
                        {deptSelect}
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item name="quarter" label="所属季度" rules={[{ required: true }]} initialValue={defaultQuarter}>
                        {quarterSelect}
                      </Form.Item>
                    </Col>
                  </Row>
                  <Form.Item name="management_mode" label="管理模式" initialValue="continuous"><Select options={[{ value: 'continuous', label: '持续运营' }, { value: 'delivery', label: '一次性交付' }]} /></Form.Item>
                  {projectMode === 'continuous' && <CycleGoalFields year={dayjs().year()} quarter={projectQuarter || defaultQuarter} />}
                  <Form.Item name="type" label="项目类型" rules={[{ required: true }]}>
                    <Input placeholder="如：新客拓展、渠道合作、产品迭代"  className="ui-field"/>
                  </Form.Item>
                  <Form.Item name="name" label="项目名称" rules={[{ required: true }]}>
                    <Input  className="ui-field"/>
                  </Form.Item>
                  <Form.Item name="owner_name" label="负责人" rules={[{ required: true }]}>
                    <Input  className="ui-field"/>
                  </Form.Item>
                  <Form.Item name="goal" label="工作目标">
                    <TextArea rows={4} placeholder="描述项目的整体目标" />
                  </Form.Item>
                  <Form.Item name="weekly_progress" label="本周进展">
                    <TextArea rows={4} placeholder="本周具体进展" />
                  </Form.Item>
                  <Row gutter={16}>
                    {projectMode !== 'continuous' && <Col span={12}>
                      <Form.Item name="progress_pct" label="进度%" rules={[{ required: true }]} initialValue={0}>
                        <InputNumber min={0} max={100} style={{ width: '100%' }}  className="ui-field"/>
                      </Form.Item>
                    </Col>}
                    <Col span={12}>
                      <Form.Item name="status" label="状态" rules={[{ required: true }]} initialValue="未启动">
                        {statusSelect}
                      </Form.Item>
                    </Col>
                  </Row>
                  <Form.Item name="risk_desc" label="风险与问题">
                    <TextArea rows={4} placeholder="如有风险或问题请详细描述" />
                  </Form.Item>
                  {projectMode !== 'continuous' && <Form.Item name="due_date" label="预计完成时间">
                    <DatePicker style={{ width: '100%' }}  className="ui-field"/>
                  </Form.Item>}
                </EntryForm>
              </div>
              </>
            ),
          },
          {
            key: 'performance',
            label: <span><LedgerIcon name="achievement" /> 业务线业绩</span>,
            children: (
              <>
              <div className="entry-form">
                <EntryForm {...entryProps('performance')} form={performanceForm} endpoint="/performances" firstField="business_type">
                  <Form.Item name="dept_id" label="部门" rules={[{ required: true }]}>
                    {deptSelect}
                  </Form.Item>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item name="business_type" label="业务类型" rules={[{ required: true }]}>
                        <Input placeholder="如：SaaS订阅、广告收入"  className="ui-field"/>
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item name="indicator" label="指标" rules={[{ required: true }]}>
                        <Input placeholder="如：订阅收入、广告营收"  className="ui-field"/>
                      </Form.Item>
                    </Col>
                  </Row>
                  <Form.Item name="unit" label="单位" initialValue="万元">
                    <Input  className="ui-field"/>
                  </Form.Item>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item name="q1_target" label="Q1目标" initialValue={0}>
                        <InputNumber style={{ width: '100%' }}  className="ui-field"/>
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item name="q1_actual" label="Q1完成" initialValue={0}>
                        <InputNumber style={{ width: '100%' }}  className="ui-field"/>
                      </Form.Item>
                    </Col>
                  </Row>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item name="q2_target" label="Q2目标" initialValue={0}>
                        <InputNumber style={{ width: '100%' }}  className="ui-field"/>
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item name="q2_actual" label="Q2完成" initialValue={0}>
                        <InputNumber style={{ width: '100%' }}  className="ui-field"/>
                      </Form.Item>
                    </Col>
                  </Row>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item name="q3_target" label="Q3目标" initialValue={0}>
                        <InputNumber style={{ width: '100%' }}  className="ui-field"/>
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item name="q3_actual" label="Q3完成" initialValue={0}>
                        <InputNumber style={{ width: '100%' }}  className="ui-field"/>
                      </Form.Item>
                    </Col>
                  </Row>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item name="q4_target" label="Q4目标" initialValue={0}>
                        <InputNumber style={{ width: '100%' }}  className="ui-field"/>
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item name="q4_actual" label="Q4完成" initialValue={0}>
                        <InputNumber style={{ width: '100%' }}  className="ui-field"/>
                      </Form.Item>
                    </Col>
                  </Row>
                </EntryForm>
              </div>
              </>
            ),
          },
          {
            key: 'monthly-task',
            label: <span><LedgerIcon name="week" /> 月度工作</span>,
            children: (
              <>
              <div className="entry-form">
                <EntryForm {...entryProps('monthly-task')} form={taskForm} endpoint="/monthly-tasks" firstField="owner_name">
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item name="dept_id" label="部门" rules={[{ required: true }]}>
                        {deptSelect}
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item name="month" label="月份" rules={[{ required: true }]} initialValue={dayjs(currentMonth, 'YYYY-MM')}>
                        <DatePicker picker="month" format="YYYY-MM" style={{ width: '100%' }}  className="ui-field"/>
                      </Form.Item>
                    </Col>
                  </Row>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item name="owner_name" label="负责人" rules={[{ required: true }]}>
                        <Input  className="ui-field"/>
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item name="category" label="工作类别" rules={[{ required: true }]}>
                        <Input placeholder="如：客户拓展、内容运营"  className="ui-field"/>
                      </Form.Item>
                    </Col>
                  </Row>
                  <Form.Item name="task" label="工作事项" rules={[{ required: true }]}>
                    <TextArea rows={4} placeholder="具体工作事项描述" />
                  </Form.Item>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item name="goal" label="工作目标">
                        <TextArea rows={4} placeholder="预期目标" />
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item name="actual_result" label="实际完成情况">
                        <TextArea rows={4} placeholder="实际完成情况" />
                      </Form.Item>
                    </Col>
                  </Row>
                  <Form.Item name="output" label="成果/产出">
                    <TextArea rows={4} placeholder="具体成果或产出物" />
                  </Form.Item>
                  <Row gutter={16}>
                    <Col xs={24} sm={12} md={8}>
                      <Form.Item name="completion_rate" label="完成度" rules={[{ required: true }]} initialValue={0}>
                        <InputNumber min={0} max={100} style={{ width: '100%' }}  className="ui-field"/>
                      </Form.Item>
                    </Col>
                    <Col xs={24} sm={12} md={8}>
                      <Form.Item name="status" label="状态" rules={[{ required: true }]} initialValue="未启动">
                        {statusSelect}
                      </Form.Item>
                    </Col>
                    <Col xs={24} sm={12} md={8}>
                      <Form.Item name="quarter" label="所属季度" rules={[{ required: true }]} initialValue={defaultQuarter}>
                        {quarterSelect}
                      </Form.Item>
                    </Col>
                  </Row>
                  <Form.Item name="highlights" label="亮点与问题">
                    <TextArea rows={4} placeholder="工作亮点或遇到的问题" />
                  </Form.Item>
                  <Form.Item name="next_month_plan" label="下月跟进">
                    <TextArea rows={4} placeholder="下月计划或跟进事项" />
                  </Form.Item>
                </EntryForm>
              </div>
              </>
            ),
          },
          {
            key: 'achievement',
            label: <span><LedgerIcon name="star" /> 季度成果</span>,
            children: (
              <>
              <div className="entry-form">
                <EntryForm {...entryProps('achievement')} form={achievementForm} endpoint="/achievements" firstField="owner_name">
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item name="dept_id" label="部门" rules={[{ required: true }]}>
                        {deptSelect}
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item name="quarter" label="所属季度" rules={[{ required: true }]} initialValue={defaultQuarter}>
                        {quarterSelect}
                      </Form.Item>
                    </Col>
                  </Row>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item name="owner_name" label="负责人" rules={[{ required: true }]}>
                        <Input  className="ui-field"/>
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item name="achievement_type" label="成果类型" rules={[{ required: true }]}>
                        <Input placeholder="如：流程优化、工具开发、方法论"  className="ui-field"/>
                      </Form.Item>
                    </Col>
                  </Row>
                  <Form.Item name="project_name" label="项目/工作名称" rules={[{ required: true }]}>
                    <Input  className="ui-field"/>
                  </Form.Item>
                  <Form.Item name="description" label="成果描述">
                    <TextArea rows={4} placeholder="成果详细描述" />
                  </Form.Item>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item name="quantified_result" label="量化结果">
                        <TextArea rows={4} placeholder="如：签约周期缩短40%" />
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item name="business_value" label="业务价值">
                        <TextArea rows={4} placeholder="对业务的价值和影响" />
                      </Form.Item>
                    </Col>
                  </Row>
                  <Form.Item name="reusable_content" label="沉淀/可复用内容">
                    <TextArea rows={4} placeholder="可沉淀或可复用的内容" />
                  </Form.Item>
                  <Row gutter={16}>
                    <Col xs={24} sm={12} md={8}>
                      <Form.Item name="priority" label="优先级" rules={[{ required: true }]} initialValue="中">
                        {prioritySelect}
                      </Form.Item>
                    </Col>
                    <Col xs={24} sm={12} md={8}>
                      <Form.Item name="completed_at" label="完成时间">
                        <DatePicker style={{ width: '100%' }}  className="ui-field"/>
                      </Form.Item>
                    </Col>
                    <Col xs={24} sm={12} md={8}>
                      <Form.Item name="archive_owner" label="沉淀负责人">
                        <Input  className="ui-field"/>
                      </Form.Item>
                    </Col>
                  </Row>
                  <Form.Item name="include_next_quarter" valuePropName="checked" initialValue={false}>
                    <Checkbox>纳入下季计划</Checkbox>
                  </Form.Item>
                </EntryForm>
              </div>
              </>
            ),
          },
        ].filter((tab) => allowedKeys.includes(tab.key))}
      />
        </section>
      </div>
    </div>
  );
}

export default DataEntryPage;
