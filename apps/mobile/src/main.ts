import { createSSRApp } from 'vue'
import * as Pinia from 'pinia'
import { createApplicationPinia } from './store'
import App from './App.vue'
import { recordActivity } from './services/activityLog'

/** 创建 uni-app 应用并注册共享状态容器。 */
export function createApp() {
  const app = createSSRApp(App)

  const pinia = createApplicationPinia()

  app.use(pinia)
  const previousErrorHandler = app.config.errorHandler

  app.config.errorHandler = (error, instance, info) => {
    recordActivity('client.vue_error', { error, info }, 'error')

    if (previousErrorHandler) {
      previousErrorHandler(error, instance, info)
    } else {
      console.error(error)
    }
  }

  // App 启动器从返回值注册 uni.Pinia，与网页的 app.use 注册保持一致。
  return { app, Pinia }
}
