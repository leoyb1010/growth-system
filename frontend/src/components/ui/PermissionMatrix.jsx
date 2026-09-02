import React, { useMemo } from 'react';
import { getPermissions } from '../../permissions/ability';

/**
 * 权限矩阵（设计方案 §4.9）
 * ------------------------------------------------------------------
 * 三色方块：可读写 --up / 只读 --upSoft / 无权限 --sunk。
 * 数据直接从 ability.js 的角色权限表推导，不另维护一份——
 * 另写一份说明性表格必然会和真实权限判定漂移，看着有据实则骗人。
 *
 * 2026-09-02 r7 M-23：ability.js 的权限表此前与后端 middleware/auth.js 有出入
 * （部门负责人的 5 个 delete、部门的 department.*、成员的 department.read 都缺），
 * 所以这张「与实际判定同源」的矩阵展示的并不是后端真实矩阵。权限表对齐后本组件不用改，
 * 但补两行常被问到的模块（部门 / 归档），并把 supervisor 的显示名统一成「督导」——
 * 用户管理页的角色下拉里就是这么叫的，两处叫法不同会让人以为是两种角色。
 */
const MODULES = [
  { key: 'dashboard', label: '经营主控台', read: 'dashboard.read', write: null },
  { key: 'kpi', label: '指标与目标', read: 'kpi.read', write: 'kpi.update' },
  { key: 'project', label: '重点工作', read: 'project.read', write: 'project.update' },
  { key: 'monthly_task', label: '月度工作', read: 'monthly_task.read', write: 'monthly_task.update' },
  { key: 'achievement', label: '季度成果', read: 'achievement.read', write: 'achievement.update' },
  { key: 'weekly_report', label: '周报复盘', read: 'weekly_report.read', write: 'weekly_report.generate' },
  { key: 'risk', label: '风险台账', read: 'risk_register.read', write: 'risk_register.update' },
  { key: 'action', label: '行动项', read: 'action_item.read', write: 'action_item.update' },
  { key: 'cps', label: '连包投流', read: 'cps.read', write: 'cps.write' },
  { key: 'aso', label: 'ASO 优化', read: 'aso.read', write: 'aso.write' },
  { key: 'user', label: '用户管理', read: 'user.read', write: 'user.update' },
  { key: 'department', label: '部门管理', read: 'department.read', write: 'department.update' },
  { key: 'archive', label: '归档管理', read: 'archive.read', write: 'archive.create' },
  { key: 'audit', label: '审计日志', read: 'audit.read', write: null },
];

const ROLES = [
  { key: 'super_admin', label: '超管' },
  { key: 'supervisor', label: '督导' },
  { key: 'department_manager', label: '部门负责人' },
  { key: 'dept_staff', label: '部门成员' },
];

export default function PermissionMatrix() {
  const grid = useMemo(() => ROLES.map((r) => {
    const perms = new Set(getPermissions(r.key) || []);
    return {
      role: r,
      cells: MODULES.map((m) => {
        if (m.write && perms.has(m.write)) return 'rw';
        if (perms.has(m.read)) return 'ro';
        return 'no';
      }),
    };
  }), []);

  return (
    <div className="pm">
      <div className="pm-grid" style={{ gridTemplateColumns: `128px repeat(${ROLES.length}, minmax(0, 1fr))` }}>
        <div className="pm-corner">模块 \ 角色</div>
        {ROLES.map((r) => <div className="pm-rolehead" key={r.key}>{r.label}</div>)}

        {MODULES.map((m, mi) => (
          <React.Fragment key={m.key}>
            <div className="pm-mod">{m.label}</div>
            {grid.map((g) => (
              <div className="pm-cellwrap" key={`${m.key}-${g.role.key}`}>
                <i className={`pm-cell pm-${g.cells[mi]}`}
                  title={`${g.role.label} · ${m.label}：${{ rw: '可读写', ro: '只读', no: '无权限' }[g.cells[mi]]}`} />
              </div>
            ))}
          </React.Fragment>
        ))}
      </div>
      <div className="pm-legend">
        <span><i className="pm-cell pm-rw" />可读写</span>
        <span><i className="pm-cell pm-ro" />只读</span>
        <span><i className="pm-cell pm-no" />无权限</span>
        <span className="pm-note">
          由前端权限表推导，与实际判定同源；CPS / ASO 的渠道级细分权限是叠加字段，不在此表
        </span>
      </div>
    </div>
  );
}
