import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

// 独立导出浏览器页签图标，使用手机位于右侧的图案。
await sharp(
  fileURLToPath(new URL('./assets/coder-desktop.png', import.meta.url)),
)
  .resize(48, 48, { kernel: sharp.kernel.lanczos3 })
  .png()
  .toFile(
    fileURLToPath(
      new URL('../apps/mobile/static/favicon-48.png', import.meta.url),
    ),
  )
