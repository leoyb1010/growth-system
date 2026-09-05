import React, { useEffect, useState } from 'react';
import { Select } from 'antd';
import { api, useAuth } from '../hooks/useAuth';
import { isCpsChannelUser, isCpsChannelViewer } from '../permissions/ability';
import { notifyFetchError } from '../utils/constants';

const { Option } = Select;

/**
 * CPS 渠道账号（渠道录入 / 只读观察者）的数据范围是「一个渠道」，压根没有部门维度，
 * 后端 /departments 对它们直接 403。以前不分账号一律拉一次：
 * 渠道账号进 /projects 控制台就刷一条报错（r7 审计低危项）。这里直接不发这次请求。
 */
function skipDepartments(user) {
  return isCpsChannelUser(user) || isCpsChannelViewer(user);
}

/** 403 不吵：没有部门范围是这个账号的正常状态，不是故障，静默留空即可 */
function reportDeptError(err) {
  const status = err?.__status ?? err?.code;
  if (Number(status) === 403) return;
  notifyFetchError(err, '加载部门列表失败');
}

/**
 * 部门选择器 - 自动从 API 加载部门列表
 * props 透传给 antd Select（如 placeholder, allowClear, initialValue 等）
 */
function DepartmentSelect(props) {
  const { user } = useAuth() || {};
  const [departments, setDepartments] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (skipDepartments(user)) return;
    let alive = true;
    const fetchDepartments = async () => {
      setLoading(true);
      try {
        const res = await api.get('/departments');
        if (alive && res.code === 0) setDepartments(res.data || []);
      } catch (err) {
        if (alive) reportDeptError(err);
      } finally {
        if (alive) setLoading(false);
      }
    };
    fetchDepartments();
    return () => { alive = false; };
  }, [user?.id]);

  // 提取非 Select 的自定义 props
  const { ...selectProps } = props;

  return (
    <Select loading={loading} placeholder="请选择部门" {...selectProps} className="ui-field">
      {departments.map(dept => (
        <Option key={dept.id} value={dept.id}>{dept.name}</Option>
      ))}
    </Select>
  );
}

export default DepartmentSelect;

/**
 * 获取部门列表的 hook（供需要部门数据的场景使用）
 */
export function useDepartments() {
  const { user } = useAuth() || {};
  const [departments, setDepartments] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (skipDepartments(user)) return undefined;
    let alive = true;
    const fetch = async () => {
      setLoading(true);
      try {
        const res = await api.get('/departments');
        if (alive && res.code === 0) setDepartments(res.data || []);
      } catch (err) {
        // 原来是 console.error('…:', err)，而拦截器 reject 的是响应体对象，
        // 控制台里印出来就是一串「[object Object]」，等于没打（r7 审计低危项）。
        // 打可读信息：HTTP 状态 + 后端文案。
        if (alive && Number(err?.__status ?? err?.code) !== 403) {
          console.error(`加载部门列表失败（${err?.__status ?? err?.code ?? '无响应'}）：${err?.message || '未知错误'}`);
        }
      } finally {
        if (alive) setLoading(false);
      }
    };
    fetch();
    return () => { alive = false; };
  }, [user?.id]);

  return { departments, loading };
}
