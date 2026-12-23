import { randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

/** 独占代理数据目录，释放时只删除当前实例创建的锁。
 * @param directory 接入的私有数据目录。
 * @param label 错误信息中的接入名称。
 * @param readStartedAt 接入支持时检查进程创建时间，识别被复用的进程号。
 */
export function acquireAgentLock(
  directory: string,
  label: 'Claude' | 'ACP',
  readStartedAt?: (pid: number) => number | undefined,
) {
  mkdirSync(directory, { recursive: true })
  const path = join(directory, 'agent.lock')
  const owner = randomUUID()
  const acquirePath = path + '.acquire'
  const acquireDescriptor = openSync(acquirePath, 'wx', 0o600)

  try {
    if (existsSync(path)) {
      const stored = JSON.parse(readFileSync(path, 'utf8')) as { pid?: number }

      if (!Number.isSafeInteger(stored?.pid) || Number(stored.pid) <= 0) {
        throw new Error(label + ' 代理锁损坏，请检查 agent.lock 后再启动')
      }

      try {
        process.kill(Number(stored.pid), 0)

        const startedAt = readStartedAt?.(Number(stored.pid))

        // 锁不可能早于持有进程创建；创建时间更晚说明旧 PID 已被其他进程复用。
        if (startedAt !== undefined && startedAt > statSync(path).mtimeMs) {
          unlinkSync(path)
        }
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ESRCH') {
          unlinkSync(path)
        } else {
          throw new Error('无法检查 ' + label + ' 代理锁，请确认原进程状态')
        }
      }

      if (existsSync(path)) {
        throw new Error(
          '这个 ' + label + ' 数据目录已有代理运行，请使用现有实例',
        )
      }
    }

    const descriptor = openSync(path, 'wx', 0o600)

    try {
      writeFileSync(
        descriptor,
        JSON.stringify({ pid: process.pid, owner }),
        'utf8',
      )
    } finally {
      closeSync(descriptor)
    }
  } finally {
    closeSync(acquireDescriptor)

    unlinkSync(acquirePath)
  }

  return () => {
    if (
      existsSync(path) &&
      JSON.parse(readFileSync(path, 'utf8')).owner === owner
    ) {
      unlinkSync(path)
    }
  }
}
