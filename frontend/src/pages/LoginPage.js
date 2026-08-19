import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Form, Input, Button, message, Grid } from 'antd';
import { homeRouteFor } from '../permissions/ability';
import { UserOutlined, LockOutlined, RocketOutlined, BarChartOutlined, FileTextOutlined } from '@ant-design/icons';
import { useAuth } from '../hooks/useAuth';
import BrandMark from '../components/ui/BrandMark';

const { useBreakpoint } = Grid;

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
    { icon: <RocketOutlined />, label: '目标追踪', desc: '季度指标与进度实时监控' },
    { icon: <BarChartOutlined />, label: '业绩管理', desc: '多维度业务数据驱动决策' },
    { icon: <FileTextOutlined />, label: '周报沉淀', desc: '智能生成与管理闭环' },
  ];

  return (
    <div style={{
      height: '100vh',
      display: 'flex',
      background: 'var(--sunk)',
      flexDirection: isMobile ? 'column' : 'row',
    }}>
      {/* 左侧品牌区 — 移动端隐藏 */}
      {!isMobile && (
        <div style={{
          /* 2026-08-18：左侧品牌区原本是整块 --ink 黑底占屏 2/3。
             与全站的白底 + 达成红语言完全脱节，且用户明确否掉黑色系。
             改为浅底 + 一条红色纵线做品牌锚点，字用 ink/dim 正常层级。 */
          flex: 1,
          background: 'var(--sunk)',
          /* 极淡的数据网格纹理：不是极光，是"坐标纸"，opacity 低到只在余光里存在 */
          backgroundImage: 'linear-gradient(var(--line) 1px, transparent 1px), linear-gradient(90deg, var(--line) 1px, transparent 1px)', /* texture: 登录页坐标纸底纹，契约允许的唯一装饰纹理 */
          backgroundSize: '48px 48px',
          backgroundPosition: '-1px -1px',
          borderRight: '1px solid var(--line)',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          padding: '60px 80px',
          position: 'relative',
          overflow: 'hidden',
        }}>
          <div style={{ position: 'relative', zIndex: 1, textAlign: 'left', maxWidth: 380, paddingLeft: 22, borderLeft: '3px solid var(--up)' }}>
            {/* 品牌块：红底白字的 L，与顶栏 logo 同一语言 */}
            <BrandMark size={44} style={{ marginBottom: 28 }} />

            <h1 style={{
              color: 'var(--ink)', fontSize: 30, fontWeight: 700,
              margin: 0, letterSpacing: '-0.02em', lineHeight: 1.3,
            }}>
              增长业务<br />管理系统
            </h1>
            <p style={{
              color: 'var(--dim)', fontSize: 14.5,
              marginTop: 14, lineHeight: 1.7,
            }}>
              目标、进度、风险、预测 —— 一屏看清经营现状
            </p>

            {/* 能力点 */}
            <div style={{ marginTop: 40, display: 'flex', flexDirection: 'column', gap: 18 }}>
              {capabilities.map(item => (
                <div key={item.label} style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <div style={{
                    width: 34, height: 34,
                    background: 'var(--panel)', border: '1px solid var(--line)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    color: 'var(--up)', fontSize: 14.5, flexShrink: 0,
                  }}>
                    {item.icon}
                  </div>
                  <div>
                    <div style={{ color: 'var(--ink)', fontSize: 14.5, fontWeight: 600 }}>{item.label}</div>
                    <div style={{ color: 'var(--faint)', fontSize: 13, marginTop: 2 }}>{item.desc}</div>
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
        {/* 移动端顶部标题 */}
        {isMobile && (
          <div style={{ textAlign: 'center', marginBottom: 32 }}>
            <BrandMark size={48} style={{ margin: '0 auto 16px' }} />
            <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: 'var(--ink)' }}>
              增长业务管理系统
            </h1>
            <p style={{ color: 'var(--dim)', fontSize: 14.5, marginTop: 8 }}>
              为经营管理而生的数据工作台
            </p>
          </div>
        )}

        {!isMobile && (
          <div style={{ marginBottom: 40 }}>
            <h2 style={{ margin: 0, fontSize: 30, fontWeight: 700, color: 'var(--ink)', letterSpacing: '-0.02em' }}>
              欢迎回来
            </h2>
            <p style={{ color: 'var(--dim)', marginTop: 8, fontSize: 14.5 }}>
              登录以访问增长业务管理系统
            </p>
          </div>
        )}

        <Form onFinish={handleSubmit} autoComplete="off" layout="vertical" requiredMark={false}>
          <Form.Item name="username" label={<span style={{ fontWeight: 500, color: 'var(--ink)' }}>用户名</span>} rules={[{ required: true, message: '请输入用户名' }]}>
            <Input prefix={<UserOutlined style={{ color: 'var(--faint)' }} />} placeholder="请输入用户名" size="large" style={{ borderRadius: 0, height: 48 }} />
          </Form.Item>
          <Form.Item name="password" label={<span style={{ fontWeight: 500, color: 'var(--ink)' }}>密码</span>} rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password prefix={<LockOutlined style={{ color: 'var(--faint)' }} />} placeholder="请输入密码" size="large" style={{ borderRadius: 0, height: 48 }} />
          </Form.Item>
          <Form.Item style={{ marginTop: 12 }}>
            <Button type="primary" htmlType="submit" loading={loading} block size="large"
              style={{ height: 48, fontSize: 17, fontWeight: 600, borderRadius: 0, boxShadow: 'none',
 }}>
              登录
            </Button>
          </Form.Item>
        </Form>
        {/* 安全脚注（方案 §4.10）：只写系统真实执行的策略，见 authController / passwordPolicy */}
        <div style={{ marginTop: 18, paddingTop: 12, borderTop: '1px solid var(--line)', fontSize: 11.5, color: 'var(--faint)', lineHeight: 1.8 }}>
          <div>短期访问令牌 + HttpOnly 刷新 Cookie；密码不落浏览器本地存储。</div>
          <div>密码至少 8 位、字母与数字混合；首次登录须改密，改密后所有已登录会话失效。</div>
        </div>
      </div>
    </div>
  );
}

export default LoginPage;
