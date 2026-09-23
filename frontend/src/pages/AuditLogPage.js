import React, { useState, useEffect, useRef } from 'react';
import PageHeader from '../components/ui/PageHeader';
import { Card, Tag, Select, Pagination, Space, Typography, Tooltip } from 'antd';
import { tableLabelOf, TABLE_LABELS, notifyFetchError } from '../utils/constants';
import dayjs from 'dayjs';
import { useAuth } from '../hooks/useAuth';

const { Title } = Typography;

const ACTION_COLORS = {
  create: 'green',
  update: 'blue',
  delete: 'red'
};

const ACTION_LABELS = {
  create: '创建',
  update: '更新',
  delete: '删除'
};


function AuditLogPage() {
  const { api } = useAuth();
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [pagination, setPagination] = useState({ total: 0, page: 1, pageSize: 20 });
  const [filters, setFilters] = useState({ table_name: undefined, action: undefined });

  // 2026-08-29 审计 FE-N1：快速切筛选/翻页时旧响应可能后到，只认最后一次请求
  const fetchSeq = useRef(0);

  const fetchLogs = async (page = 1, pageSize = 20) => {
    const seq = ++fetchSeq.current;
    setLoading(true);
    try {
      const params = { page, pageSize };
      if (filters.table_name) params.table_name = filters.table_name;
      if (filters.action) params.action = filters.action;

      const res = await api.get('/audit-logs', { params });
      if (seq !== fetchSeq.current) return;      // 迟到的旧响应不许覆盖新筛选的结果
      if (res.code === 0) {
        setLogs(res.data.list);
        setPagination(res.data.pagination);
      }
    } catch (err) {
      if (seq !== fetchSeq.current) return;
      // 原来只 console.error：接口挂了页面零提示，旧筛选的记录还挂在新筛选条下面。
      // 明说失败 + 清空旧行（参考 KpiPage 同款处理），比"看起来有数据"安全得多。
      notifyFetchError(err, '获取审计日志失败');
      setLogs([]);
    } finally {
      if (seq === fetchSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    fetchLogs(1, 20);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters]);
  // 卸载即作废在途请求，防卸载后 setState
  useEffect(() => () => { fetchSeq.current += 1; }, []);

  const columns = [
    {
      title: '时间',
      dataIndex: 'created_at',
      width: 180,
      render: (v) => new Date(v).toLocaleString('zh-CN')
    },
    {
      title: '操作',
      dataIndex: 'action',
      width: 80,
      render: (v) => <Tag color={ACTION_COLORS[v]}>{ACTION_LABELS[v]}</Tag>
    },
    {
      title: '模块',
      dataIndex: 'table_name',
      width: 120,
      render: (v) => tableLabelOf(v)
    },
    {
      title: '记录ID',
      dataIndex: 'record_id',
      width: 80
    },
    {
      title: '操作人',
      dataIndex: 'operator_name',
      width: 120
    },
    {
      title: '变更字段',
      dataIndex: 'changed_fields',
      ellipsis: true,
      render: (fields) => {
        if (!fields) return '-';
        const keys = Object.keys(fields);
        if (keys.length === 0) return '-';
        return (
          <Tooltip
            title={
              <div style={{ maxWidth: 400 }}>
                {keys.map(k => (
                  <div key={k} style={{ marginBottom: 4 }}>
                    <strong>{k}</strong>: {JSON.stringify(fields[k].old)} → {JSON.stringify(fields[k].new)}
                  </div>
                ))}
              </div>
            }
          >
            <span>{keys.slice(0, 3).join(', ')}{keys.length > 3 ? ` +${keys.length - 3}` : ''}</span>
          </Tooltip>
        );
      }
    }
  ];

  return (
    <div className="ui-page-auditlog">
      <PageHeader help="audit" title="审计日志" subtitle="全量写操作留痕，可按人、按对象、按时间回溯" />
      <Card style={{ marginTop: 16 }} className="ui-card">
        <Space style={{ marginBottom: 16 }}>
          <Select
            placeholder="选择模块"
            allowClear
            style={{ width: 160 }}
            value={filters.table_name}
            onChange={(v) => setFilters(f => ({ ...f, table_name: v }))}
            options={Object.entries(TABLE_LABELS).map(([value, label]) => ({ value, label }))}
           className="ui-field"/>
          <Select
            placeholder="操作类型"
            allowClear
            style={{ width: 120 }}
            value={filters.action}
            onChange={(v) => setFilters(f => ({ ...f, action: v }))}
            options={[
              { value: 'create', label: '创建' },
              { value: 'update', label: '更新' },
              { value: 'delete', label: '删除' }
            ]}
           className="ui-field"/>
        </Space>
        {/* 时间轴（方案 §4.9）：时间 + 3px 语义色条 + 变更内容 + 操作人。
            表格把「改了什么」压进一列 JSON，看不出改动本身；时间轴直接给旧值 → 新值。 */}
        <div className="au">
          {logs.length === 0 ? (
            <div style={{ padding: 30, textAlign: 'center', color: 'var(--faint)', fontSize: 'var(--fs-5)' }}>
              当前筛选条件下没有记录
            </div>
          ) : logs.map((l) => {
            const tone = l.action === 'delete' ? 'down' : l.action === 'create' ? 'up' : 'upSoft';
            return (
              <div className="au-row" key={l.id}>
                <span className="au-time">{dayjs(l.created_at).format('MM-DD HH:mm')}</span>
                <span className="au-bar" style={{ background: `var(--${tone})` }} />
                <div className="au-body">
                  <div className="au-h">
                    <span className="au-kind">{tableLabelOf(l.table_name)}</span>
                    <span className="au-kind">
                      {{ create: '新增', update: '更新', delete: '删除' }[l.action] || l.action}
                    </span>
                    <span className="au-name">#{l.record_id}</span>
                  </div>
                  {l.diffs?.length > 0 && (
                    <div className="au-diffs">
                      {l.diffs.map((d) => (
                        <span className="au-diff" key={d.field}>
                          <b>{d.label}</b>
                          {d.longText ? <em>已更新</em> : <><s>{d.from}</s> → <u>{d.to}</u></>}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <span className="au-who">{l.operator_name || '—'}</span>
              </div>
            );
          })}
        </div>
        <Pagination
          style={{ marginTop: 16, textAlign: 'right' }}
          current={pagination.page}
          pageSize={pagination.pageSize}
          total={pagination.total}
          showTotal={(t) => `共 ${t} 条`}
          onChange={(page, pageSize) => fetchLogs(page, pageSize)}
        />
      </Card>
    </div>
  );
}

export default AuditLogPage;
