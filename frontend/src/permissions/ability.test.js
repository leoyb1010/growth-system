import { describe, expect, it } from 'vitest';
import { can, canUser, canSeeMenu, getPermissions } from './ability';

/**
 * 权限中心回归测试（2026-09-02 r7 S-5 / M-23）
 * ------------------------------------------------------------------
 * 部署流水线的前端门禁只跑 vitest，所以「督导看得见系统管理组」「cps_admin 被当部门经理」
 * 这两类漂移必须在这里钉死——它们都是改一行权限表就会悄悄复发的问题，
 * 靠人肉复查已经漏过两轮（r6 FE-N4 声称修好、r7 实测仍在）。
 *
 * 事实源是 backend/src/middleware/auth.js 的 ROLE_PERMISSIONS；
 * 改后端权限表时如果这里变红，说明前端副本没跟着改，不要直接改断言。
 */

const SYSTEM_MENUS = ['/users', '/departments', '/audit-logs', '/archives'];

describe('系统管理组入口（r7 S-5）', () => {
  it('督导看不到系统管理四页——它只有只读权限，进去全是点了必 403 的按钮', () => {
    SYSTEM_MENUS.forEach((menu) => {
      expect(canSeeMenu('supervisor', menu)).toBe(false);
    });
  });

  it('超级管理员四页全可见', () => {
    SYSTEM_MENUS.forEach((menu) => {
      expect(canSeeMenu('admin', menu)).toBe(true);
    });
  });

  it('部门负责人 / 部门成员看不到系统管理四页', () => {
    ['dept_manager', 'dept_staff'].forEach((role) => {
      SYSTEM_MENUS.forEach((menu) => {
        expect(canSeeMenu(role, menu)).toBe(false);
      });
    });
  });

  it('督导仍保留业务只读页，不是把人整个挡在门外', () => {
    expect(canSeeMenu('supervisor', '/')).toBe(true);
    expect(canSeeMenu('supervisor', '/kpis')).toBe(true);
    expect(canSeeMenu('supervisor', '/weekly-reports')).toBe(true);
  });
});

describe('前后端角色门槛漂移（r7 M-23）', () => {
  it('cps_admin 没有项目/指标的任何写权限——旧代码按 roleLevel<=1 放行，点了全 403', () => {
    ['project.create', 'project.update', 'project.delete', 'project.quick_update',
      'kpi.create', 'kpi.update', 'monthly_task.create', 'achievement.create'].forEach((perm) => {
      expect(can('cps_admin', perm)).toBe(false);
    });
    expect(can('cps_admin', 'cps.admin')).toBe(true);
  });

  it('部门成员有月度/成果的建改与项目快更——旧代码按 isDeptManager 一律隐藏', () => {
    ['monthly_task.create', 'monthly_task.update',
      'achievement.create', 'achievement.update', 'project.quick_update'].forEach((perm) => {
      expect(can('dept_staff', perm)).toBe(true);
    });
    // 但仍不能新建/删除项目与指标
    expect(can('dept_staff', 'project.create')).toBe(false);
    expect(can('dept_staff', 'kpi.create')).toBe(false);
    expect(can('dept_staff', 'monthly_task.delete')).toBe(false);
  });

  it('部门负责人拥有后端给的 5 个 delete 与 department.read', () => {
    ['kpi.delete', 'project.delete', 'performance.delete',
      'monthly_task.delete', 'achievement.delete', 'department.read'].forEach((perm) => {
      expect(can('dept_manager', perm)).toBe(true);
    });
    // 部门的增删改仍只有超管有（部门管理页因此对部门负责人不可见）
    expect(can('dept_manager', 'department.create')).toBe(false);
  });

  it('归档是超管专属：部门负责人不该看到「创建归档 / 取消归档」', () => {
    expect(can('dept_manager', 'archive.create')).toBe(false);
    expect(can('dept_manager', 'archive.delete')).toBe(false);
    expect(can('admin', 'archive.create')).toBe(true);
  });
});

describe('canUser 与叠加权限', () => {
  it('叠加 cps_role 只放大 CPS 能力，不顺带放大业务写权限', () => {
    const deptStaffWithCps = { role: 'dept_staff', cps_role: 'admin' };
    expect(canUser(deptStaffWithCps, 'cps.admin')).toBe(true);
    expect(canUser(deptStaffWithCps, 'project.create')).toBe(false);
  });

  it('叠加 aso_role 同理', () => {
    const deptStaffWithAso = { role: 'dept_staff', aso_role: 'admin' };
    expect(canUser(deptStaffWithAso, 'aso.admin')).toBe(true);
    expect(canUser(deptStaffWithAso, 'kpi.create')).toBe(false);
  });

  it('没有 user 对象时一律拒绝（加载中/未登录不能先把按钮画出来）', () => {
    expect(canUser(null, 'project.read')).toBe(false);
    expect(canUser(undefined, 'project.read')).toBe(false);
  });

  it('渠道只读观察者只有查询权，没有上传', () => {
    expect(getPermissions('cps_channel_viewer')).toEqual(['cps.read', 'cps.channel_read_own']);
    expect(can('cps_channel_viewer', 'cps.channel_upload')).toBe(false);
  });
});
