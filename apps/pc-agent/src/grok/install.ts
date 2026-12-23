import { mkdirSync, chmodSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'

const sources = [
  'https://x.ai/cli',
  'https://storage.googleapis.com/grok-build-public-artifacts/cli',
]

/** 读取官方稳定通道，源不可用时使用官方安装器相同的备用源。
 * @param request 可替换的 HTTPS 请求边界。
 */
export async function grokLatestVersion(request = fetch) {
  for (const source of sources) {
    try {
      const response = await request(source + '/stable', {
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      })
      const version = response.ok ? (await response.text()).trim() : ''

      if (new RegExp('^\\d+\\.\\d+\\.\\d+$').test(version)) {
        return version
      }
    } catch {
      // 主源网络失败后尝试官方备用源。
    }
  }

  throw new Error('无法读取 Grok 稳定版本，请稍后重试')
}

/** 下载官方原生程序到独立版本目录，不修改系统 PATH 或已有账号。
 * @param directory 本次安装专用的版本目录。
 * @param version 已校验的稳定版本。
 * @param options 可替换的网络、平台与下载进度边界。
 */
export async function installGrokBinary(
  directory: string,
  version: string,
  options: {
    request?: typeof fetch
    platform?: string
    arch?: string
    progress?: (percent: number | undefined) => void
  } = {},
) {
  const platform = options.platform || process.platform
  const arch = options.arch || process.arch
  const os = { win32: 'windows', darwin: 'macos', linux: 'linux' }[platform]
  const cpu = { x64: 'x86_64', arm64: 'aarch64' }[arch]

  if (!os || !cpu || !new RegExp('^\\d+\\.\\d+\\.\\d+$').test(version)) {
    throw new Error('当前系统或版本不支持 Grok 安装')
  }
  const binary = join(directory, platform === 'win32' ? 'grok.exe' : 'grok')
  const request = options.request || fetch

  mkdirSync(directory, { recursive: true, mode: 0o700 })

  for (const source of sources) {
    for (const suffix of platform === 'win32' ? ['.exe', ''] : ['']) {
      try {
        const response = await request(
          `${source}/grok-${version}-${os}-${cpu}${suffix}`,
          { signal: AbortSignal.timeout(600000), redirect: 'error' },
        )

        if (!response.ok || !response.body) {
          throw new Error('Grok 下载失败')
        }
        const total = response.headers.get('content-encoding')
          ? 0
          : Number(response.headers.get('content-length'))
        const limit = 512 * 1024 * 1024
        const file = await open(binary, 'w', 0o700)
        let size = 0

        try {
          for await (const chunk of response.body) {
            size += chunk.byteLength

            if (size > limit) {
              throw new Error('Grok 安装包大小异常')
            }

            await file.writeFile(chunk)

            options.progress?.(
              total > 0
                ? Math.min(99, Math.floor((size * 100) / total))
                : undefined,
            )
          }
        } finally {
          await file.close()
        }

        if (!size || (total > 0 && size !== total)) {
          throw new Error('Grok 安装包下载不完整')
        }

        if (platform !== 'win32') {
          chmodSync(binary, 0o700)
        }

        return binary
      } catch {
        rmSync(binary, { force: true })
      }
    }
  }

  throw new Error('Grok 下载失败，请检查电脑网络后重试')
}
