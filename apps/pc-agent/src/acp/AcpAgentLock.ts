import { acquireAgentLock } from '../services/AgentLock'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

/** 读取 Windows 进程的实际创建时间，区分仍在运行的代理与被复用的 PID。
 * @param pid 锁文件中已校验的进程号。
 */
function processStartedAt(pid: number): number | undefined {
  if (process.platform !== 'win32') {
    return undefined
  }

  const output = execFileSync(
    join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    ),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop'; (Get-Process -Id " +
        pid +
        ").StartTime.ToUniversalTime().ToString('o')",
    ],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  const startedAt = Date.parse(output.trim())

  if (!Number.isFinite(startedAt)) {
    throw new Error('无法读取 ACP 锁进程的创建时间')
  }

  return startedAt
}

/** Acquire one writer for this ACP data directory before recovering history.
 * @param directory Dedicated ACP proxy directory.
 * @param readStartedAt 读取锁进程的创建时间；不支持的平台保持保守的存活判断。
 */
export function acquireAcpLock(
  directory: string,
  readStartedAt = processStartedAt,
) {
  return acquireAgentLock(directory, 'ACP', readStartedAt)
}
