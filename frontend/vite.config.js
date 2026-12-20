import { defineConfig, transformWithEsbuild } from 'vite';
import react from '@vitejs/plugin-react';

const proxyTarget = process.env.VITE_PROXY_TARGET || 'http://localhost:58941';
if (/:58931(?:\/|$)/.test(proxyTarget) && process.env.VITE_ALLOW_PRODUCTION_PROXY !== 'true') {
  throw new Error('拒绝把 Vite 开发代理指向生产 58931；如为人工紧急调试，需显式设置 VITE_ALLOW_PRODUCTION_PROXY=true');
}

// 2026-10 追加第二组（首屏用不到、只在懒加载页面里用的「中型」组件）：实测把它们留给 Rollup 按页面拆后，
// vendor-antd 不再带 tabs/slider/typography/badge/progress/radio/input-number/descriptions/card/
// checkbox/collapse/divider/popconfirm 及其 rc-* 底层。判定依据：不强制 vendor 时 Rollup 自然拆包的
// 入口 chunk 里**没有**这些模块（即入口静态依赖经 tree-shaking 后不需要它们）。
// 以后若在 Layout / 登录页 / App 壳里用上其中某个组件，它会自动回到首屏依赖，不会出错，只是首屏变大一点。
const HEAVY_ANTD = /[\\/]node_modules[\\/](antd[\\/]es[\\/](table|date-picker|calendar|time-picker|upload|image|steps|transfer|tree|tree-select|cascader|carousel|color-picker|qr-code|tour|mentions|tabs|slider|typography|badge|progress|radio|input-number|descriptions|card|checkbox|collapse|divider|popconfirm)[\\/]|rc-(table|picker|upload|image|steps|tree|tree-select|cascader|mentions|tabs|slider|input-number|collapse|progress|checkbox)[\\/]|@rc-component[\\/](color-picker|tour|qrcode|mini-decimal)[\\/]|copy-to-clipboard[\\/]|toggle-selection[\\/])/;

export default defineConfig({
  plugins: [
    {
      name: 'load-js-as-jsx',
      enforce: 'pre',
      async transform(code, id) {
        if (!/\/src\/.*\.js$/.test(id)) return null;
        return transformWithEsbuild(code, id, {
          loader: 'jsx',
          jsx: 'automatic',
        });
      },
    },
    react(),
  ],
  // 只认 VITE_ 前缀（CRA 时代的 REACT_APP_ 已无任何 .env 在用，2026-10-17 删）
  envPrefix: ['VITE_'],
  esbuild: {
    loader: 'jsx',
    include: /src\/.*\.[jt]sx?$/,
  },
  optimizeDeps: {
    esbuildOptions: {
      loader: {
        '.js': 'jsx',
      },
    },
  },
  server: {
    port: 3000,
    proxy: {
      '/api': {
        // 默认失败关闭到隔离端口；生产代理必须显式双重确认。
        target: proxyTarget,
        changeOrigin: true,
      },
      // 顶栏心跳点探测 /health（不在 /api 下，故意不受 API 限流），dev 下也要代理，
      // 否则被 SPA 回退成 index.html，心跳点在预览环境永远显示"探测失败"
      '/health': {
        target: proxyTarget,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'build',
    sourcemap: false,
    // 拆分大型第三方库为独立 vendor chunk：业务代码变更时浏览器不必重下 antd/react/echarts，
    // 提升缓存命中；也把原来 1.24MB 的单体 entry 拆开。
    // antd 的壳层组件进稳定的 vendor-antd（发版不换哈希，老用户不重下）；
    // 首屏用不到的重组件（表格/日期/上传/树/级联…）留给 Rollup 按页面拆分，不再随首屏预加载。
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id)) return 'vendor-react';
          if (/[\\/]node_modules[\\/](echarts|echarts-for-react|zrender)[\\/]/.test(id)) return 'vendor-echarts';
          // antd 总入口（es/index）也不能进 vendor：它重导出全部组件，会把重组件拖回首屏依赖图
          if (HEAVY_ANTD.test(id) || /[\\/]antd[\\/]es[\\/]index\.js$/.test(id)) return undefined;
          if (/[\\/]node_modules[\\/](antd|@ant-design|@rc-component|rc-[\w-]+)[\\/]/.test(id)) return 'vendor-antd';
          return undefined;
        },
      },
    },
    chunkSizeWarningLimit: 900,
  },
  test: {
    environment: 'jsdom',
    testTimeout: 15000,
    // Node 26 的全局 localStorage 会挡住 jsdom 的，见 src/test/storageShim.js
    setupFiles: ['./src/test/storageShim.js'],
  },
});
