import React, { useEffect, useState } from 'react';
import { Select } from 'antd';
import { api, useAuth } from '../hooks/useAuth';
import { isCpsChannelUser, isCpsChannelViewer } from '../permissions/ability';
import { notifyFetchError } from '../utils/constants';
import { sharedRequest } from '../utils/sharedRequest';

const { Option } = Select;

/**
 * CPS 渠道账号（渠道录入 / 只读观察者）的数据范围是「一个渠道」，压根没有部门维度，
 * 后端 /departments 对它们直接 403。以前不分账号一律拉一次：
 * 渠道账号进 /projects 控制台就刷一条报错（r7 审计低危项）。这里直接不发这次请求。
 */
function skipDepartments(user) {
  return isCpsChannelUser(user) || isCpsChannelViewer(user);
}

// 同一次失败只报一次：多个实例共享同一个请求，拿到的是同一个错误对象
const reportedErrors = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
const isForbidden = (err) => Number(err?.__status ?? err?.code) === 403;

/**
 * 部门列表（DepartmentSelect 与 useDepartments 共用这一份实现）。
 * 走 sharedRequest：同一页上的多个选择器 / hook 只发一次 GET /departments（KpiPage 2 个实例、
 * ProjectPage hook + 组件各一份，以前各发各的）；任何写请求成功后缓存由 api 拦截器统一作废。
 * notify=true 时失败弹提示（403 = 这个账号本来就没有部门范围，静默）；否则只打一行可读日志。
 */
export function useDepartments({ notify = false } = {}) {
  const { user } = useAuth() || {};
  const [departments, setDepartments] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (skipDepartments(user)) return undefined;
    let alive = true;
    setLoading(true);
    sharedRequest(`${user?.id}:/departments`, () => api.get('/departments'))
      .then((res) => { if (alive && res?.code === 0) setDepartments(res.data || []); })
      .catch((err) => {
        if (!alive || isForbidden(err)) return;
        if (reportedErrors && err && typeof err === 'object') {
          if (reportedErrors.has(err)) return;
          reportedErrors.add(err);
        }
        if (notify) notifyFetchError(err, '加载部门列表失败');
        // 拦截器 reject 的是响应体对象，直接打印是「[object Object]」：打 HTTP 状态 + 后端文案（r7 审计低危项）
        else console.error(`加载部门列表失败（${err?.__status ?? err?.code ?? '无响应'}）：${err?.message || '未知错误'}`);
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
    // user 只按 id 区分；skipDepartments 读的角色字段随 id 一起变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, notify]);

  return { departments, loading };
}

/**
 * 部门选择器 - 自动从 API 加载部门列表
 * props 透传给 antd Select（如 placeholder, allowClear, initialValue 等）；
 * 调用方的 className 与 ui-field 合并（以前写在展开之后，调用方传的 className 被吞）。
 */
function DepartmentSelect({ className, ...selectProps }) {
  const { departments, loading } = useDepartments({ notify: true });

  return (
    <Select loading={loading} placeholder="请选择部门" {...selectProps} className={['ui-field', className].filter(Boolean).join(' ')}>
      {departments.map(dept => (
        <Option key={dept.id} value={dept.id}>{dept.name}</Option>
      ))}
    </Select>
  );
}

export default DepartmentSelect;
