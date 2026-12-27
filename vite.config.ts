import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

// 给 Service Worker 列出同一次构建的本地分包，避免首次离线打开懒加载页面时白屏。
// 不用 preload：普通网页首次打开时仍按需加载，只有安装离线壳才缓存分包。
const offlineAssets: Plugin = {
  name: 'anime-log-offline-assets',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(_html, { bundle }) {
      const files = Object.keys(bundle ?? {}).filter(file => /^assets\/[\w.-]+-[\w-]{8}\.(?:css|js)$/.test(file))
      return [{ tag: 'meta', attrs: { name: 'anime-log-offline', content: files.sort().join(' ') }, injectTo: 'head' }]
    },
  },
}

export default defineConfig(({ mode }) => ({
  base: mode === 'mobile-pwa' ? '/anime-log/' : '/',
  plugins: [react(), offlineAssets],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    // 监听所有网卡，手机才能用局域网地址打开；后端仍由这里代理过去
    host: true,
    /*
     * 5273 留给常驻的生产服务（server/index.mjs 直接吐 dist + /api），
     * 开发服务器用 5280。两边不打架：验收脚本默认也指 5280，
     * 不会出现「脚本打到了生产服务上，测的是旧构建」这种假结果。
     */
    port: 5280,
    strictPort: true,
    /*
     * 轮询而不是靠 fs 事件。
     * Windows 上这道 watcher 隔一段时间就会静默失效：文件明明改了，
     * 开发服务器还在返回旧内容（改 CSS 看不到变化、验收脚本假红）。
     * 项目就这么点文件，300ms 轮一次的开销远小于「改了没生效」的排查成本。
     */
    watch: { usePolling: true, interval: 300 },
    proxy: {
      '/api': { target: 'http://127.0.0.1:5274', changeOrigin: false, xfwd: true },
    },
  },
}))
