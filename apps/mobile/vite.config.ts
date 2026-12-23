import { createRequire } from 'node:module'
import { defineConfig } from 'vite'
import uni from '@dcloudio/vite-plugin-uni'
import { fileURLToPath } from 'node:url'
import { storageStatusPlugin } from '../../scripts/local-storage-status.mjs'
import { startupDiagnosticsPlugin } from './startupDiagnosticsPlugin'

const requireMobile = createRequire(import.meta.url)
// App 可能同时缺少 atob 和 Buffer，使用 markdown-it 自己依赖的 entities 4，
// 避免误用编译器依赖的 entities 7，导致首页加载前解码失败。
const isApp = ['app', 'app-plus'].includes(process.env.UNI_PLATFORM ?? '')

export default defineConfig({
  plugins: [
    storageStatusPlugin(),
    uni(),
    ...(isApp ? [startupDiagnosticsPlugin()] : []),
  ],
  build: { sourcemap: false },
  resolve: {
    dedupe: ['vue'],
    alias: {
      ...(isApp
        ? {
            entities: createRequire(
              requireMobile.resolve('markdown-it'),
            ).resolve('entities'),
          }
        : {}),
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // 共享协议按源码解析，保证 HBuilderX 和 workspace 开发都能追踪协议变更。
      '@coder/protocol': fileURLToPath(
        new URL('../../packages/protocol/src', import.meta.url),
      ),
      // 直接引用工作区，避免 Vite 将持续编辑的源码按 npm 依赖长期缓存。
      '@coder/mixed-answer/source': fileURLToPath(
        new URL('../../packages/mixed-answer/src/index.ts', import.meta.url),
      ),
      '@coder/mixed-answer/vue/host': fileURLToPath(
        new URL('../../packages/mixed-answer/vue/host.ts', import.meta.url),
      ),
      '@coder/mixed-answer/vue/table': fileURLToPath(
        new URL(
          '../../packages/mixed-answer/vue/MixedAnswerTable.vue',
          import.meta.url,
        ),
      ),
      '@coder/mixed-answer/vue/progress-steps': fileURLToPath(
        new URL(
          '../../packages/mixed-answer/vue/MixedAnswerProgressSteps.vue',
          import.meta.url,
        ),
      ),
      '@coder/mixed-answer/vue': fileURLToPath(
        new URL(
          '../../packages/mixed-answer/vue/MixedAnswerContent.vue',
          import.meta.url,
        ),
      ),
    },
  },
  optimizeDeps: {
    include:
      process.env.UNI_PLATFORM === 'h5'
        ? ['three', 'three/addons/geometries/RoundedBoxGeometry.js']
        : [],
    // 预扫描直接读取 Vue 脚本，尚未移除 APP-PLUS 分支；UTS 入口只交给原生编译器解析。
    // 本地协议不预构建，避免新增导出或阈值更新后仍使用旧的依赖缓存。
    // 混排宿主和渲染器必须使用同一份注入标识。
    exclude: [
      '@/uni_modules/coder-native',
      '@coder/protocol',
      '@coder/mixed-answer',
    ],
  },
  css: {
    preprocessorOptions: {
      // uni-app 当前使用 Vite 5.2 的 Sass 旧接口，仅静默工具链的弃用提示。
      scss: { silenceDeprecations: ['legacy-js-api'] },
      sass: { silenceDeprecations: ['legacy-js-api'] },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 9006,
    strictPort: true,
  },
})
