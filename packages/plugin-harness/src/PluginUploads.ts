import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface Upload {
  owner: object
  path: string
  size: number
  offset: number
  touched: number
  installing: boolean
}

/** 按认证连接隔离插件包上传，不接受客户端提供的电脑路径。 */
export class PluginUploads {
  private uploads = new Map<string, Upload>()
  private timer: ReturnType<typeof setInterval>

  /** 建立私有上传区并定期释放未完成的传输。
   * @param directory 插件专用临时目录。
   */
  constructor(private directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })

    this.timer = setInterval(() => {
      for (const [id, upload] of this.uploads) {
        if (!upload.installing && Date.now() - upload.touched > 600_000) {
          this.remove(id)
        }
      }
    }, 60_000)

    this.timer.unref()
  }

  /** 验证文件声明并分配随机上传标识。
   * @param owner 已认证的连接对象。
   * @param input 文件名和声明字节数。
   */
  begin(owner: object, input: Record<string, unknown>) {
    if (
      typeof input.name !== 'string' ||
      !new RegExp('\\.zip$', 'i').test(input.name) ||
      typeof input.size !== 'number' ||
      !Number.isSafeInteger(input.size) ||
      input.size <= 0 ||
      input.size > 20 * 1024 * 1024
    ) {
      throw new Error('请选择不超过 20 MB 的 ZIP 插件包')
    }

    if (
      this.uploads.size >= 4 ||
      [...this.uploads.values()].some((item) => item.owner === owner)
    ) {
      throw new Error('插件包正在添加，请稍后重试')
    }
    const id = randomUUID()
    const path = join(this.directory, id + '.zip')

    writeFileSync(path, '', { flag: 'wx', mode: 0o600 })

    this.uploads.set(id, {
      owner,
      path,
      size: input.size,
      offset: 0,
      touched: Date.now(),
      installing: false,
    })

    return { id }
  }

  /** 校验上传归属和有效期。
   * @param owner 当前连接。
   * @param id 随机上传标识。
   */
  private get(owner: object, id: unknown) {
    const upload = typeof id === 'string' ? this.uploads.get(id) : undefined

    if (
      !upload ||
      upload.owner !== owner ||
      upload.installing ||
      Date.now() - upload.touched > 600_000
    ) {
      throw new Error('插件包上传已失效，请重新添加')
    }

    return upload
  }

  /** 顺序写入小块数据，防止大消息断开直连或中转连接。
   * @param owner 当前认证连接。
   * @param input 上传标识、字节偏移及 base64 数据。
   */
  chunk(owner: object, input: Record<string, unknown>) {
    const upload = this.get(owner, input.id)

    if (
      input.offset !== upload.offset ||
      typeof input.data !== 'string' ||
      !input.data ||
      input.data.length > 87_384 ||
      input.data.length % 4 !== 0 ||
      !new RegExp('^[A-Za-z0-9+/]*={0,2}$').test(input.data)
    ) {
      throw new Error('插件包数据或传输顺序无效')
    }
    const bytes = Buffer.from(input.data, 'base64')

    if (
      !bytes.length ||
      bytes.length > 64 * 1024 ||
      upload.offset + bytes.length > upload.size
    ) {
      throw new Error('插件包数据超过声明大小')
    }

    appendFileSync(upload.path, bytes)

    upload.offset += bytes.length

    upload.touched = Date.now()

    return { offset: upload.offset }
  }

  /** 只向独立宿主交付完整上传，重复完成不能重复安装。
   * @param owner 当前认证连接。
   * @param id 随机上传标识。
   */
  finish(owner: object, id: unknown) {
    const upload = this.get(owner, id)

    if (upload.offset !== upload.size) {
      throw new Error('插件包尚未上传完整')
    }

    upload.installing = true

    return upload.path
  }

  /** 取消当前连接自己的未完成传输。
   * @param owner 当前认证连接。
   * @param id 随机上传标识。
   */
  cancel(owner: object, id: unknown) {
    this.get(owner, id)

    this.remove(String(id))
  }

  /** 清理宿主已消费的临时文件。
   * @param id 由服务端分配的上传标识。
   */
  remove(id: string) {
    const upload = this.uploads.get(id)

    if (upload) {
      rmSync(upload.path, { force: true })

      this.uploads.delete(id)
    }
  }

  /** 关闭上传区并释放本次运行创建的文件。 */
  close() {
    clearInterval(this.timer)

    for (const id of this.uploads.keys()) {
      this.remove(id)
    }
  }
}
