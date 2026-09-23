import React from 'react';
import { Link } from 'react-router-dom';
import { Result, Button, Grid } from 'antd';
import BrandMark from '../components/ui/BrandMark';

const { useBreakpoint } = Grid;

function RegisterPage() {
  const screens = useBreakpoint();
  const isMobile = !screens.md;

  return (
    <div style={{
      height: '100vh',
      display: 'flex',
      background: 'var(--panel)',
      flexDirection: isMobile ? 'column' : 'row',
    }} className="ui-page-register ui-refined ui-auth">
      {/* 左侧品牌区 — 移动端隐藏 */}
      {!isMobile && (
        <div style={{
          flex: 1,
          background: 'var(--surface1)', borderRight: '1px solid var(--line)',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          padding: 'var(--sp-7)',
          position: 'relative',
          overflow: 'hidden',
        }}>
          <div style={{
            position: 'absolute',
            width: 400, height: 400, borderRadius: '50%',
            background: 'var(--upWash)',
            top: -80, right: -100,
          }} />
          <div style={{
            position: 'absolute',
            width: 300, height: 300, borderRadius: '50%',
            background: 'var(--upWash)',
            bottom: -60, left: -80,
          }} />
          <div style={{ position: 'relative', zIndex: 1, textAlign: 'center' }}>
            <BrandMark size={48} style={{ margin: '0 auto 16px' }} />
            <h1 style={{ color: 'var(--ink)', fontSize: 'var(--fs-1)', fontWeight: 700, margin: 0, letterSpacing: '-0.02em' }}>
              增长业务管理系统
            </h1>
            <p style={{ color: 'var(--dim)', fontSize: 'var(--fs-4)', marginTop: 14, lineHeight: 1.7 }}>
              统一管理目标、项目、业绩与周报沉淀
            </p>
          </div>
        </div>
      )}

      {/* 右侧提示区 */}
      <div style={{
        width: isMobile ? '100%' : 460,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        padding: isMobile ? '40px 24px' : '60px 64px',
        background: 'var(--panel)',
        flex: isMobile ? 1 : undefined,
      }}>
        <Result
          status="info"
          title="暂不开放注册"
          subTitle="当前系统不开放公开注册，请联系管理员创建账号"
          extra={[
            <Link to="/login" key="login">
              <Button type="primary" size="large" className="ui-control">返回登录</Button>
            </Link>
          ]}
        />
      </div>
    </div>
  );
}

export default RegisterPage;
