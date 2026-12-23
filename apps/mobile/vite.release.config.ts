import { defineConfig } from 'vite'
import appConfig from './vite.config'

export default defineConfig({
  ...appConfig,
  plugins: [
    ...(appConfig.plugins ?? []),
    {
      name: 'coder-public-web-chunks',
      apply: 'build',
      outputOptions(output) {
        const chunkFileNames = output.chunkFileNames

        if (typeof chunkFileNames !== 'function') {
          return
        }

        return {
          ...output,
          // uni-app 把输入目录外的依赖命名为 ..- 开头，正式服务会拒绝点文件。
          chunkFileNames: (chunk) =>
            chunkFileNames(chunk).replace(
              new RegExp('(^|\\/)\\.+(?=-)', 'g'),
              '$1external',
            ),
        }
      },
    },
  ],
})
