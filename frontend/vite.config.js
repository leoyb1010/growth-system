import { defineConfig, transformWithEsbuild } from 'vite';
import react from '@vitejs/plugin-react';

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
  envPrefix: ['VITE_', 'REACT_APP_'],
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
        // 默认打本机生产端口；联调隔离后端时用 VITE_PROXY_TARGET 覆盖（仅 dev server 生效）
        target: process.env.VITE_PROXY_TARGET || 'http://localhost:58931',
        changeOrigin: true,
      },
      // 顶栏心跳点探测 /health（不在 /api 下，故意不受 API 限流），dev 下也要代理，
      // 否则被 SPA 回退成 index.html，心跳点在预览环境永远显示"探测失败"
      '/health': {
        target: process.env.VITE_PROXY_TARGET || 'http://localhost:58931',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'build',
    sourcemap: false,
    // 拆分大型第三方库为独立 vendor chunk：业务代码变更时浏览器不必重下 antd/react/echarts，
    // 提升缓存命中；也把原来 1.24MB 的单体 entry 拆开。
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-router-dom'],
          'vendor-antd': ['antd', '@ant-design/icons'],
          'vendor-echarts': ['echarts', 'echarts-for-react'],
        },
      },
    },
    chunkSizeWarningLimit: 900,
  },
});
