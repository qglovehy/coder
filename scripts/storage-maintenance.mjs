import { lstat, readdir, readFile, rm } from 'node:fs/promises'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { privateConfigDirectory } from '../config/local.mjs'

const hour = 60 * 60 * 1000
const day = 24 * hour
const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
const stagingPattern = new RegExp('^release-' + uuid + '$')
const screenshotPattern = new RegExp('^' + uuid + '\\.jpg$')
const ownerName = '.coder-storage-owner.json'

/** 检查进程是否仍存在，无权检查时按仍在运行处理。
 * @param pid 打包目录记录的进程号。
 */
function processAlive(pid) {
  try {
    process.kill(pid, 0)

    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

/** 在开始写入发布临时目录前登记所有者，运行再久也不会被定时清理。
 * @param directory 当前打包任务的独立临时目录。
 */
export function ownPackageStaging(directory) {
  mkdirSync(directory, { recursive: true })

  writeFileSync(
    join(directory, ownerName),
    JSON.stringify({ product: 'CodeR', purpose: 'package', pid: process.pid }),
    {
      flag: 'wx',
      mode: 0o600,
    },
  )
}

/** 拒绝目录链中的符号链接与非目录，清理不能穿过链接访问其他位置。
 * @param directory 要进入的绝对目录。
 */
async function assertDirectory(directory) {
  const parent = dirname(directory)

  if (parent !== directory) {
    await assertDirectory(parent)
  }
  const info = await lstat(directory)

  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error('拒绝清理链接或非目录：' + directory)
  }
}

/** 逐层检查候选目录，不跟随内部链接，并统计大小和最近写入时间。
 * @param target 受限候选的绝对路径。
 */
async function inventory(target) {
  const info = await lstat(target)

  if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) {
    throw new Error('候选目录含链接或特殊文件：' + target)
  }
  let bytes = info.isFile() ? info.size : 0
  let modified = info.mtimeMs

  if (info.isDirectory()) {
    for (const entry of await readdir(target)) {
      const child = await inventory(join(target, entry))

      bytes += child.bytes

      modified = Math.max(modified, child.modified)
    }
  }

  return { bytes, modified }
}

/** 列出已知用途的直接子目录；缺失目录无需创建。
 * @param directory 候选文件所在的绝对父目录。
 */
async function entries(directory) {
  try {
    await assertDirectory(directory)

    return await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') {
      return []
    }

    throw error
  }
}

/** 读取普通 JSON 文件，不跟随链接。
 * @param file 元数据文件的绝对路径。
 */
async function metadata(file) {
  const info = await lstat(file)

  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error('清理元数据不是普通文件：' + file)
  }

  return JSON.parse(await readFile(file, 'utf8'))
}

/** 清理发布临时目录、过期自动截图及日志，默认仅预览。
 * @param options 私有目录、是否执行和可替换的测试时钟。
 */
export async function maintainStorage(options = {}) {
  const directory = resolve(options.directory || privateConfigDirectory())
  const now = options.now ?? Date.now()
  const result = { candidates: [], deleted: [], bytes: 0, errors: [] }

  /** 按直接父目录验证边界，执行前重新核验目录树及用途状态。
   * @param parent 允许清理的绝对父目录。
   * @param name 已匹配用途白名单的直接子项名称。
   * @param eligible 重新检查运行状态和保留规则。
   */
  async function consider(parent, name, eligible) {
    const target = resolve(parent, name)

    try {
      if (dirname(target) !== parent) {
        throw new Error('拒绝清理越界路径：' + target)
      }

      await assertDirectory(parent)
      const info = await inventory(target)

      if (!(await eligible(info))) {
        return
      }
      const candidate = { path: target, bytes: info.bytes }

      result.candidates.push(candidate)

      if (options.apply) {
        await assertDirectory(parent)
        const current = await inventory(target)

        if (current.modified !== info.modified || !(await eligible(current))) {
          return
        }

        await rm(target, { recursive: true, force: true })

        result.deleted.push(candidate)
      }

      result.bytes += info.bytes
    } catch (error) {
      if (error.code !== 'ENOENT') {
        result.errors.push({ path: target, message: error.message })
      }
    }
  }

  /** 将单类清理错误收集到结果，其他类别仍可继续。
   * @param run 本类别的扫描任务。
   */
  async function category(run) {
    try {
      await run()
    } catch (error) {
      result.errors.push({ path: directory, message: error.message })
    }
  }

  await category(async () => {
    const parent = join(directory, 'package-staging')

    for (const item of await entries(parent)) {
      if (!item.isDirectory() || !stagingPattern.test(item.name)) {
        continue
      }

      await consider(parent, item.name, async (info) => {
        try {
          const owner = await metadata(join(parent, item.name, ownerName))

          if (
            !Number.isSafeInteger(owner.pid) ||
            owner.pid <= 0 ||
            processAlive(owner.pid)
          ) {
            return false
          }
        } catch (error) {
          if (error.code !== 'ENOENT') {
            throw error
          }
        }

        return now - info.modified >= day
      })
    }
  })

  await category(async () => {
    const parent = resolve(options.temporaryDirectory || tmpdir())

    for (const item of await entries(parent)) {
      if (
        !item.isDirectory() ||
        !new RegExp('^coder-windows-installer-[A-Za-z0-9_-]+$').test(item.name)
      ) {
        continue
      }

      try {
        const owner = await metadata(join(parent, item.name, ownerName))

        if (owner.product !== 'CodeR' || owner.purpose !== 'package') {
          continue
        }

        await consider(parent, item.name, async (info) => {
          const current = await metadata(join(parent, item.name, ownerName))

          return (
            Number.isSafeInteger(current.pid) &&
            current.pid > 0 &&
            !processAlive(current.pid) &&
            now - info.modified >= day
          )
        })
      } catch (error) {
        if (error.code !== 'ENOENT') {
          result.errors.push({
            path: join(parent, item.name),
            message: error.message,
          })
        }
      }
    }
  })

  await category(async () => {
    const parent = join(directory, 'computer-use-screenshots')
    const files = []

    for (const item of await entries(parent)) {
      if (item.isFile() && screenshotPattern.test(item.name)) {
        const info = await lstat(join(parent, item.name))

        files.push({
          name: item.name,
          bytes: info.size,
          modified: info.mtimeMs,
        })
      }
    }
    let bytes = files.reduce((sum, item) => sum + item.bytes, 0)

    for (const item of files.sort((a, b) => a.modified - b.modified)) {
      if (
        now - item.modified >= 7 * day ||
        (bytes > 256 * 1024 ** 2 && now - item.modified >= day)
      ) {
        const count = result.candidates.length

        await consider(parent, item.name, (info) => now - info.modified >= day)

        if (result.candidates.length > count) {
          bytes -= item.bytes
        }
      }
    }
  })

  return result
}

/** 主代理启动及每六小时自动清理，任务串行且不阻塞服务启动。
 * @param options 私有目录及结果回调，测试可替换清理实现和时间间隔。
 */
export function scheduleStorageMaintenance(options = {}) {
  let pending = false
  let stopped = false

  /** 合并重叠的定时清理请求。 */
  async function run() {
    if (pending || stopped) {
      return
    }

    pending = true

    try {
      const result = await (options.maintain || maintainStorage)({
        directory: options.directory,
        apply: true,
      })

      options.onResult?.(result)
    } catch (error) {
      options.onError?.(error)
    } finally {
      pending = false
    }
  }
  const timer = setInterval(() => void run(), options.intervalMs || 6 * hour)

  timer.unref()

  void run()

  return () => {
    stopped = true

    clearInterval(timer)
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2)

  if (args.some((arg) => arg !== '--apply')) {
    throw new Error('用法：npm run storage:clean -- [--apply]；默认只预览')
  }
  const result = await maintainStorage({ apply: args.includes('--apply') })

  console.log(JSON.stringify(result, null, 2))

  if (result.errors.length) {
    process.exitCode = 1
  }
}
