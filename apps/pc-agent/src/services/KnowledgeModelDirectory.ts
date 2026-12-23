import type { ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { privateConfigDirectory } from '../../../../config/local.mjs'

/** 每个模型请求独占一个目录，子进程的临时文件也跟随存储迁移。
 * @param environment 代理进程的配置。
 * @param scope 小R实际执行任务时使用自己的工作目录。
 */
export async function createModelDirectory(
  environment = process.env,
  scope: 'model' | 'assistant' = 'model',
) {
  const storage = privateConfigDirectory(environment)
  const root =
    scope === 'assistant'
      ? join(storage, 'chats', 'assistant-workspace')
      : join(storage, 'tmp', 'models')

  await mkdir(root, { recursive: true, mode: 0o700 })
  const directory = await mkdtemp(join(root, 'request-'))

  return {
    directory,
    temp: { TMPDIR: directory, TEMP: directory, TMP: directory },
  }
}

/** Windows 在模型进程退出后可能短暂占用工作目录。后台重试，避免清理耗时或异常影响模型结果。
 * @param directory 本次模型调用独占的临时目录。
 * @param child 可能因取消请求而仍在退出的模型进程。
 */
export function cleanupModelDirectory(directory: string, child?: ChildProcess) {
  // execFile 的取消回调可能早于进程退出，此时 Windows 仍锁着工作目录。
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    child.once('close', () => cleanupModelDirectory(directory))

    return
  }

  void rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  }).catch((error: NodeJS.ErrnoException) => {
    console.warn('模型临时目录清理失败', error.code)
  })
}
