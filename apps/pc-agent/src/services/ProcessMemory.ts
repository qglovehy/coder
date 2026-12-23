import { execFile } from 'node:child_process'
import { join, posix } from 'node:path'
import { promisify } from 'node:util'
import type {
  RemoteMemoryProcess,
  RemoteProcessMemory,
} from '@coder/protocol/computerMemory'
import { sampleLinuxHostProcesses } from './LinuxHostResources'

const execute = promisify(execFile)
const processLimit = 8
const windowsProcesses = `
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$rows = @(Get-Process | Select-Object Id,ProcessName,WorkingSet64)
ConvertTo-Json -InputObject $rows -Compress
`

type ProcessEntry = RemoteMemoryProcess & { parent?: number }
interface ProcessSnapshot {
  ranking: RemoteProcessMemory
  memoryByPid: Map<number, number>
  includesChildren: boolean
}
export interface SessionProcess {
  pid: number
  shared: boolean
}

export type ReadSystemCommand = (
  program: string,
  args: string[],
  options: {
    timeout: number
    maxBuffer: number
    signal: AbortSignal
    windowsHide?: boolean
  },
) => Promise<{ stdout: string }>

/** 保留内存排行和会话需要的 PID 读数，丢弃其余系统进程属性。
 * @param entries 操作系统报告的进程。
 * @param agentPid 主代理的 PID，系统未提供父 PID 时省略。
 */
function processSnapshot(
  entries: ProcessEntry[],
  agentPid?: number,
): ProcessSnapshot {
  const sorted = entries.sort((a, b) => b.rssBytes - a.rssBytes)
  const processes =
    agentPid === undefined ? null : processTree(sorted, agentPid)
  const memoryByPid = new Map<number, number>()

  if (processes) {
    for (let index = processes.length - 1; index >= 0; index--) {
      const entry = processes[index]
      const total = entry.rssBytes + (memoryByPid.get(entry.pid) ?? 0)

      memoryByPid.set(entry.pid, total)

      if (entry.pid !== agentPid && entry.parent !== undefined) {
        memoryByPid.set(
          entry.parent,
          total + (memoryByPid.get(entry.parent) ?? 0),
        )
      }
    }

    processes.sort((a, b) => b.rssBytes - a.rssBytes)
  } else {
    for (const entry of entries) {
      memoryByPid.set(entry.pid, entry.rssBytes)
    }
  }

  return {
    memoryByPid,
    includesChildren: Boolean(processes),
    ranking: {
      updatedAt: Date.now(),
      treeRssBytes:
        agentPid === undefined ? null : (memoryByPid.get(agentPid) ?? 0),
      treeProcessCount: processes?.length ?? null,
      coderTop: processes?.slice(0, processLimit) ?? null,
      hostTop: sorted.slice(0, processLimit),
    },
  }
}

/** 以父进程在前的顺序遍历 CodeR 进程树。
 * @param entries 系统进程快照。
 * @param rootPid 该进程树的根 PID。
 */
function processTree(entries: ProcessEntry[], rootPid: number) {
  const children = new Map<number, ProcessEntry[]>()
  const root = entries.find(({ pid }) => pid === rootPid)

  if (!root) {
    return []
  }

  for (const entry of entries) {
    if (entry.parent !== undefined && entry.pid !== rootPid) {
      const list = children.get(entry.parent) ?? []

      list.push(entry)

      children.set(entry.parent, list)
    }
  }
  const tree = [root]
  const visited = new Set([rootPid])

  for (const entry of tree) {
    for (const child of children.get(entry.pid) ?? []) {
      if (!visited.has(child.pid)) {
        visited.add(child.pid)

        tree.push(child)
      }
    }
  }

  return tree
}

/** 读取 ps 的四列数据。macOS 可能返回可执行文件路径，仅保留末段。
 * @param output ps 的 PID、父 PID、RSS KiB 和进程名称。
 */
function unixProcessEntries(output: string) {
  return Array.from(
    output.matchAll(
      new RegExp(
        '^[ \\t]*(\\d+)[ \\t]+(\\d+)[ \\t]+(\\d+)[ \\t]+([^\\r\\n]+)$',
        'gm',
      ),
    ),
    ([, pid, parent, rss, name]) => ({
      pid: Number(pid),
      parent: Number(parent),
      rssBytes: Number(rss) * 1024,
      name: posix.basename(name.trim()),
    }),
  )
}

/** 汇总 Unix 系统和 CodeR 进程树的快照。
 * @param output ps 的 PID、父 PID、RSS KiB 和进程名称。
 * @param agentPid 当前 CodeR 主代理 PID。
 */
export function unixProcessMemory(output: string, agentPid: number) {
  return processSnapshot(unixProcessEntries(output), agentPid).ranking
}

/** 只读系统进程计数，采集关闭时中断进程查询。
 * @param signal 采集生命周期的取消信号。
 * @param platform 当前代理的操作系统。
 * @param run 可替换的系统命令读取接口。
 */
export async function sampleProcessMemory(
  signal: AbortSignal,
  platform = process.platform,
  run: ReadSystemCommand = execute,
): Promise<ProcessSnapshot | null> {
  const options = {
    timeout: 3500,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    signal,
  }

  if (platform === 'linux' || platform === 'darwin') {
    const { stdout } = await run(
      platform === 'darwin' ? '/bin/ps' : 'ps',
      ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'rss=', '-o', 'comm='],
      options,
    )

    const snapshot = processSnapshot(unixProcessEntries(stdout), process.pid)

    if (platform === 'linux' && process.env.CODER_DOCKER === '1') {
      snapshot.ranking.serverTop = await sampleLinuxHostProcesses(signal).catch(
        () => null,
      )
    }

    return snapshot
  }

  if (platform === 'win32') {
    const { stdout } = await run(
      join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32/WindowsPowerShell/v1.0/powershell.exe',
      ),
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(windowsProcesses, 'utf16le').toString('base64'),
      ],
      options,
    )
    const rows = JSON.parse(stdout) as {
      Id: number
      ProcessName: string
      WorkingSet64: number
    }[]
    const entries = rows
      .filter(
        ({ Id, ProcessName, WorkingSet64 }) =>
          Number.isSafeInteger(Id) &&
          typeof ProcessName === 'string' &&
          Number.isSafeInteger(WorkingSet64) &&
          WorkingSet64 >= 0,
      )
      .map(({ Id, ProcessName, WorkingSet64 }) => ({
        pid: Id,
        name: ProcessName,
        rssBytes: WorkingSet64,
      }))

    return processSnapshot(entries)
  }

  return null
}

/** 让资源日志和详情共享一份限频的进程快照。 */
export class ProcessMemory {
  private controller = new AbortController()
  private pending?: Promise<ProcessSnapshot | null>
  private snapshot: ProcessSnapshot | null = null
  private nextSample = 0

  /** 初始化读取周期及可替换的系统读取接口。
   * @param interval 采样间隔，单位毫秒。
   * @param sample 读取系统进程快照。
   * @param now 毫秒时钟。
   */
  constructor(
    private interval: number,
    private sample = sampleProcessMemory,
    private now = Date.now,
  ) {}

  /** 合并并发读取，并在读取失败时按设置间隔重试。 */
  read() {
    if (this.controller.signal.aborted) {
      return Promise.resolve(null)
    }

    if (this.pending) {
      return this.pending
    }

    if (this.now() < this.nextSample) {
      return Promise.resolve(this.snapshot)
    }

    this.nextSample = this.now() + this.interval

    this.pending = this.sample(this.controller.signal)
      .catch(() => null)
      .then((snapshot) => {
        this.snapshot = this.controller.signal.aborted ? null : snapshot

        return this.snapshot
      })
      .finally(() => {
        this.pending = undefined
      })

    return this.pending
  }

  /** 给定运行时登记的 PID，从同一批系统计数中计算该会话的占用。
   * @param snapshot 与进程排名相同的系统快照。
   * @param session 运行时报告的进程标识和共享模式。
   */
  static sessionMemory(snapshot: ProcessSnapshot, session: SessionProcess) {
    const rssBytes = snapshot.memoryByPid.get(session.pid)

    if (rssBytes === undefined) {
      return null
    }

    return {
      pid: session.pid,
      rssBytes,
      scope: session.shared
        ? ('shared' as const)
        : snapshot.includesChildren
          ? ('tree' as const)
          : ('process' as const),
    }
  }

  /** 关闭采集时取消未完成的读取。 */
  stop() {
    this.controller.abort()

    this.snapshot = null
  }
}
