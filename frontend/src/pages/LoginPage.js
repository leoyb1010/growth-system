import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Form, Input, Button, message, Grid } from 'antd';
import { homeRouteFor } from '../permissions/ability';

import { useAuth } from '../hooks/useAuth';
import BrandMark from '../components/ui/BrandMark';
import LedgerIcon from '../components/ui/LedgerIcon';

const { useBreakpoint } = Grid;

// iOS Safari 的 100vh 含地址栏高度，底部登录按钮会被裁掉：支持 dvh 就用 dvh，老浏览器退回 vh
const FULL_HEIGHT = (typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('height', '100dvh')) ? '100dvh' : '100vh';

function LoginPage() {
  const [loading, setLoading] = useState(false);
  const { login } = useAuth();
  const navigate = useNavigate();
  const screens = useBreakpoint();
  const isMobile = !screens.md;

  const handleSubmit = async (values) => {
    setLoading(true);
    try {
      const res = await login(values.username, values.password);
      if (res.code === 0) {
        message.success('登录成功');
        // 落到「第一个有权限的页面」而不是硬编码 /：渠道账号没有主控台权限，
        // 登录后落在 / 只会看到一个报错页，会被当成系统故障
        const u = res.data?.user || res.user || {};
        navigate(homeRouteFor(u.role, u.cps_role, u.aso_role));
      } else {
        message.error(res.message || '登录失败');
      }
    } catch (err) {
      message.error(err.message || '登录失败');
    } finally {
      setLoading(false);
    }
  };

  // 品牌能力点 — 用 Ant Design 图标，不用 emoji
  const capabilities = [
    { icon: <LedgerIcon name="rocket" />, label: '目标追踪', desc: '季度指标与进度实时监控' },
    { icon: <LedgerIcon name="dashboard" />, label: '业绩管理', desc: '多维度业务数据驱动决策' },
    { icon: <LedgerIcon name="report" />, label: '周报沉淀', desc: '智能生成与管理闭环' },
  ];

  return (
    <div style={{
      height: FULL_HEIGHT,
      display: 'flex',
      background: 'var(--panel)',
      flexDirection: isMobile ? 'column' : 'row',
    }} className="ui-page-login ui-refined ui-auth">
      {/* 左侧品牌区 — 移动端隐藏 */}
      {!isMobile && (
        <div style={{
          /* 2026-08-18：左侧品牌区原本是整块 --ink 黑底占屏 2/3。
             与全站的白底 + 达成红语言完全脱节，且用户明确否掉黑色系。
             改为浅底 + 一条红色纵线做品牌锚点，字用 ink/dim 正常层级。 */
          flex: 1,
          background: 'var(--surface1)',
          borderRight: '1px solid var(--line)',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          padding: 'var(--sp-7)',
          position: 'relative',
          overflow: 'hidden',
        }}>
          {/* 极淡的数据坐标纸网格：用 SVG pattern 线条实现，遵守零渐变契约且自动适配深浅主题 */}
          <svg
            aria-hidden="true"
            width="100%"
            height="100%"
            style={{ position: 'absolute', inset: 0, pointerEvents: 'none', opacity: 0.72 }}
          >
            <defs>
              <pattern id="login-coord-grid" width="48" height="48" patternUnits="userSpaceOnUse">
                <path d="M 48 0 L 0 0 0 48" fill="none" stroke="var(--line)" strokeWidth="1" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#login-coord-grid)" />
          </svg>
          <div style={{ position: 'relative', zIndex: 1, textAlign: 'left', maxWidth: 380, paddingLeft: 22, borderLeft: '3px solid var(--up)' }}>
            {/* 品牌块：红底白字的 L，与顶栏 logo 同一语言 */}
            <BrandMark size={44} style={{ marginBottom: 28 }} />

            <h1 style={{
              color: 'var(--ink)', fontSize: 'var(--fs-1)', fontWeight: 700,
              margin: 0, letterSpacing: '-0.02em', lineHeight: 1.3,
            }}>
              增长业务<br />管理系统
            </h1>
            <p style={{
              color: 'var(--dim)', fontSize: 'var(--fs-4)',
              marginTop: 14, lineHeight: 1.7,
            }}>
              目标、进度、风险、预测 —— 一屏看清经营现状
            </p>

            {/* 能力点 */}
            <div style={{ marginTop: 40, display: 'flex', flexDirection: 'column', gap: 12 }}>
              {capabilities.map(item => (
                <div key={item.label} className="login-cap-item" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <div style={{
                    width: 34, height: 34,
                    background: 'var(--panel)', border: '1px solid var(--line)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    color: 'var(--up)', fontSize: 'var(--fs-4)', flexShrink: 0,
                  }}>
                    {item.icon}
                  </div>
                  <div>
                    <div style={{ color: 'var(--ink)', fontSize: 'var(--fs-4)', fontWeight: 600 }}>{item.label}</div>
                    <div style={{ color: 'var(--faint)', fontSize: 'var(--fs-5)', marginTop: 2 }}>{item.desc}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 右侧登录区 */}
      <div style={{
        width: isMobile ? '100%' : 480,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        padding: isMobile ? '40px 24px' : '60px 72px',
        background: 'var(--panel)',
        flex: isMobile ? 1 : undefined,
      }}>
        {/* 移动端顶部标题与核心能力条 */}
        {isMobile && (
          <div style={{ textAlign: 'center', marginBottom: 28 }}>
            <BrandMark size={44} style={{ margin: '0 auto 14px' }} />
            <h1 style={{ margin: 0, fontSize: 'var(--fs-2)', fontWeight: 700, color: 'var(--ink)' }}>
              增长业务管理系统
            </h1>
            <p style={{ color: 'var(--dim)', fontSize: 'var(--fs-5)', marginTop: 6 }}>
              目标、进度、风险、预测 —— 一屏看清经营现状
            </p>
            <div className="login-mobile-caps">
              {capabilities.map(item => (
                <span key={item.label} className="login-mobile-cap-pill">
                  {item.icon}
                  <span>{item.label}</span>
                </span>
              ))}
            </div>
          </div>
        )}

        {!isMobile && (
          <div style={{ marginBottom: 40 }}>
            <h2 style={{ margin: 0, fontSize: 'var(--fs-1)', fontWeight: 700, color: 'var(--ink)', letterSpacing: '-0.02em' }}>
              欢迎回来
            </h2>
            <p style={{ color: 'var(--dim)', marginTop: 8, fontSize: 'var(--fs-4)' }}>
              登录以访问增长业务管理系统
            </p>
          </div>
        )}

        <Form onFinish={handleSubmit} layout="vertical" requiredMark={false} className="ui-form">
          <Form.Item name="username" label={<span style={{ fontWeight: 500, color: 'var(--ink)' }}>用户名</span>} rules={[{ required: true, message: '请输入用户名' }]}>
            <Input prefix={<LedgerIcon name="user" style={{ color: 'var(--faint)' }} />} placeholder="请输入用户名" autoComplete="username" size="large" style={{ borderRadius: 0, height: 48 }}  className="ui-field"/>
          </Form.Item>
          <Form.Item name="password" label={<span style={{ fontWeight: 500, color: 'var(--ink)' }}>密码</span>} rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password prefix={<LedgerIcon name="lock" style={{ color: 'var(--faint)' }} />} placeholder="请输入密码" autoComplete="current-password" size="large" style={{ borderRadius: 0, height: 48 }}  className="ui-field"/>
          </Form.Item>
          <Form.Item style={{ marginTop: 12 }}>
            <Button type="primary" htmlType="submit" loading={loading} block size="large"
              style={{ height: 48, fontSize: 'var(--fs-3)', fontWeight: 600, borderRadius: 0, boxShadow: 'none',
 }} className="ui-control">
              登录
            </Button>
          </Form.Item>
        </Form>
        {/* 安全脚注（方案 §4.10）：只写系统真实执行的策略，见 authController / passwordPolicy */}
        <div style={{ marginTop: 18, paddingTop: 12, borderTop: '1px solid var(--line)', fontSize: 'var(--fs-6)', color: 'var(--faint)', lineHeight: 1.8 }}>
          <div>短期访问令牌 + HttpOnly 刷新 Cookie；密码不落浏览器本地存储。</div>
          <div>密码至少 8 位、字母与数字混合；首次登录须改密，改密后所有已登录会话失效。</div>
        </div>
      </div>
    </div>
  );
}

export default LoginPage;
