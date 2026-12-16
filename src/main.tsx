import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)

/*
 * 离线启动：把页面壳缓存下来，电脑关机后手机还能打开继续记账。
 *
 * 只在生产构建、且是安全上下文时注册 —— 浏览器规定 service worker 只在
 * HTTPS 或 localhost 上可用，局域网 http://192.168.x.x 会被静默拒绝，
 * 与其让人以为「装好了其实没有」，不如干脆不注册，界面上如实说明。
 * 开发模式也不注册，否则旧缓存会盖住热更新。
 */
if (import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => { /* 注册失败不影响在线使用 */ })
  })
}
