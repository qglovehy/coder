/** 分块安装用户选择的插件包，保留原文件供失败后重试。
 * @param file 当前设备上选择的 ZIP。
 * @param request 当前认证连接的请求接口。
 * @param progress 进度回调，同时验证连接及抽屉仍属于本次操作。
 */
export async function uploadPluginPackage(
  file: { name: string; size: number; read: () => Promise<string> },
  request: (action: string, payload?: unknown) => Promise<unknown>,
  progress: (percent: number) => void,
) {
  if (
    !new RegExp('\\.zip$', 'i').test(file.name) ||
    !Number.isSafeInteger(file.size) ||
    file.size <= 0 ||
    file.size > 20 * 1024 * 1024
  ) {
    throw new Error('请选择不超过 20 MB 的 ZIP 插件包')
  }
  const data = await file.read()
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  const size = (data.length / 4) * 3 - padding

  if (
    !data ||
    data.length % 4 !== 0 ||
    !new RegExp('^[A-Za-z0-9+/]*={0,2}$').test(data) ||
    size !== file.size
  ) {
    throw new Error('文件读取不完整，请重新选择插件包')
  }

  progress(0)

  const { id } = (await request('plugins.install.begin', {
    name: file.name,
    size: file.size,
  })) as { id: string }

  try {
    let offset = 0

    for (let start = 0; start < data.length; start += 65_536) {
      progress(Math.floor((offset / file.size) * 100))

      const chunk = data.slice(start, start + 65_536)
      const response = (await request('plugins.install.chunk', {
        id,
        offset,
        data: chunk,
      })) as { offset: number }
      const chunkPadding = chunk.endsWith('==')
        ? 2
        : chunk.endsWith('=')
          ? 1
          : 0

      offset += (chunk.length / 4) * 3 - chunkPadding

      if (response.offset !== offset) {
        throw new Error('插件包传输未完成，请重试添加')
      }
    }

    progress(100)

    return await request('plugins.install.finish', { id })
  } catch (error) {
    try {
      await request('plugins.install.cancel', { id })
    } catch {
      // 断线后由服务端超时清理，保留本次安装失败的原始错误。
    }

    throw error
  }
}
