import React from 'react';
import { Col, DatePicker, Form, Input, InputNumber, Row } from 'antd';

const metric = ['cycle_goal', 'metric_name'];
const target = ['cycle_goal', 'target_value'];

/** 周期目标显式填写，留空不会把旧进度换算为业务目标。 */
export default function CycleGoalFields({ year, quarter }) {
  return <section className="op-goal-form">
    <h4>{year} {quarter} · 周期目标</h4>
    <p>季度结算保留结果，项目继续运营。未设置目标与检查点时显示「待评估」。</p>
    <Form.Item name={metric} label="目标指标" dependencies={[target]}
      rules={[({ getFieldValue }) => ({
        async validator(_, value) {
          if ((value || getFieldValue(target) != null) && !value?.trim()) throw new Error('请填写目标指标');
        },
      })]}>
      <Input placeholder="例如：新增有效渠道" maxLength={100} />
    </Form.Item>
    <Row gutter={12}>
      <Col span={8}>
        <Form.Item name={target} label="本季目标值" dependencies={[metric]}
          rules={[({ getFieldValue }) => ({
            async validator(_, value) {
              if ((getFieldValue(metric)?.trim() || value != null) && !(value > 0)) throw new Error('目标值须大于 0');
            },
          })]}>
          <InputNumber step={0.01} style={{ width: '100%' }} />
        </Form.Item>
      </Col>
      <Col span={8}><Form.Item name={['cycle_goal', 'actual_value']} label="本季实际值"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col>
      <Col span={8}><Form.Item name={['cycle_goal', 'unit']} label="单位"><Input placeholder="家 / 条 / 万元" maxLength={20} /></Form.Item></Col>
    </Row>
    <Row gutter={12}>
      <Col span={12}><Form.Item name={['cycle_goal', 'checkpoint_value']} label="阶段检查点计划值"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col>
      <Col span={12}><Form.Item name={['cycle_goal', 'checkpoint_date']} label="检查点日期"><DatePicker style={{ width: '100%' }} /></Form.Item></Col>
    </Row>
  </section>;
}
