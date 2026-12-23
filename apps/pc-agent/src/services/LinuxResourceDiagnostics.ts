import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { loadavg, uptime } from 'node:os'
import { posix } from 'node:path'
import { getHeapStatistics } from 'node:v8'
import { promisify } from 'node:util'
import { activityLogs } from './ActivityLogs'
import { linuxMemoryCapacity } from './LinuxMemoryCapacity'
import { linuxNetworkCounters } from './ComputerNetwork'
import type { RemoteProcessMemory } from '@coder/protocol/computerMemory'
import { sampleProcessMemory, type ReadSystemCommand } from './ProcessMemory'

const execute = promisify(execFile)
const cgroupRoot = '/sys/fs/cgroup'
type ReadKernelFile = (path: string) => Promise<string>

/** 读取 procfs 或 cgroup 数据，内核未提供时返回空文本。
 * @param path 系统文件路径。
 */
async function read(path: string) {
  return readFile(path, 'utf8').catch(() => '')
}

/** 解析空格分隔的内核计数，不把未知数据视作零。
 * @param content 内核计数文件内容。
 */
export function linuxCounters(content: string) {
  return Object.fromEntries(
    Array.from(
      content.matchAll(new RegExp('^(\\w+)\\s+(\\d+)$', 'gm')),
      ([, key, value]) => [key, Number(value)],
    ),
  ) as Record<string, number>
}

/** 读取与当前代理相关的 cgroup v2 内存限制与 OOM 计数。
 * @param membership /proc/self/cgroup 内容。
 * @param readKernel 读取 Linux 内核文件。
 */
async function cgroupMemory(membership: string, readKernel: ReadKernelFile) {
  const name = new RegExp('^0::(\\/.*)$', 'm').exec(membership)?.[1]
  const directory = name && posix.resolve(cgroupRoot, '.' + name)

  if (
    !directory ||
    (directory !== cgroupRoot && !directory.startsWith(cgroupRoot + '/'))
  ) {
    return null
  }
  const [current, peak, limit, events] = await Promise.all(
    ['memory.current', 'memory.peak', 'memory.max', 'memory.events'].map(
      (file) => readKernel(posix.join(directory, file)),
    ),
  )

  /** 解析非负计数，max 和缺失视为未知限制。
   * @param value Linux 内核返回的单个数值。
   */
  function bytes(value: string) {
    return new RegExp('^\\d+$').test(value.trim()) ? Number(value) : null
  }

  return current.trim()
    ? {
        currentBytes: bytes(current),
        peakBytes: bytes(peak),
        limitBytes: bytes(limit),
        events: linuxCounters(events),
      }
    : null
}

/** 代理启动时回读最近的内核 OOM 记录，补齐被 SIGKILL 前来不及写入的证据。
 * @param signal 停止采集时取消系统命令。
 * @param run 可替换的系统命令读取接口。
 */
async function kernelOomEvents(signal: AbortSignal, run: ReadSystemCommand) {
  const result = await run(
    'journalctl',
    [
      '_TRANSPORT=kernel',
      '--since=-1h',
      '--grep=Killed process [0-9]+',
      '--no-pager',
      '--output=short-unix',
      '--lines=12',
    ],
    { timeout: 3500, maxBuffer: 32 * 1024, signal },
  ).catch((error) => {
    if (error.code === 1 && !error.stderr?.trim()) {
      return { stdout: '' }
    }

    return null
  })
  const matches = (result?.stdout || '').split('\n').flatMap((line) => {
    const found = new RegExp(
      '^(\\d+(?:\\.\\d+)?) .*Killed process (\\d+) \\(([^)]{1,80})\\)',
    ).exec(line)

    return found
      ? [
          {
            at: Number(found[1]) * 1000,
            pid: Number(found[2]),
            name: found[3],
            rssKiB:
              Number(new RegExp('anon-rss:(\\d+)kB').exec(line)?.[1]) || null,
          },
        ]
      : []
  })

  return { readable: result !== null, matches }
}

/** 低频记录 Linux 资源数据，系统和内核指标仅做读取。
 * @param sampleInterval 采集间隔，单位毫秒。
 * @param logs 当前代理的活动日志。
 * @param system 可替换的平台、内核文件及只读命令接口。
 */
export function installLinuxResourceDiagnostics(
  sampleInterval: number,
  logs = activityLogs(),
  system: {
    platform?: NodeJS.Platform
    managedChild?: boolean
    read?: ReadKernelFile
    run?: ReadSystemCommand
    readProcesses?: () => Promise<RemoteProcessMemory | null>
  } = {},
) {
  if (
    (system.platform ?? process.platform) !== 'linux' ||
    (system.managedChild ?? process.env.AGENT_MANAGED_CHILD === '1')
  ) {
    return () => {}
  }
  const session = logs.start({ role: 'linux-resources', pid: process.pid })
  const readKernel = system.read || read
  const run = system.run || execute
  const controller = new AbortController()
  const readProcesses =
    system.readProcesses ||
    (async () =>
      (await sampleProcessMemory(controller.signal, 'linux', run))?.ranking ??
      null)
  let active = true
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastOom: number | undefined
  let lastGroupOom: number | undefined

  /** 写入本机内存、进程与网络计数，并标记新增 OOM。 */
  async function sample() {
    try {
      const [memory, vmstat, membership, net, pressure, processList] =
        await Promise.all([
          readKernel('/proc/meminfo'),
          readKernel('/proc/vmstat'),
          readKernel('/proc/self/cgroup'),
          readKernel('/proc/net/dev'),
          readKernel('/proc/pressure/memory'),
          readProcesses().catch(() => null),
        ])
      const cgroup = await cgroupMemory(membership, readKernel)

      if (!active) {
        return
      }
      const capacity = linuxMemoryCapacity(memory)
      const oom = linuxCounters(vmstat).oom_kill
      const groupOom = cgroup?.events.oom_kill
      const killed =
        (oom !== undefined && lastOom !== undefined && oom > lastOom) ||
        (groupOom !== undefined &&
          lastGroupOom !== undefined &&
          groupOom > lastGroupOom)
      const lowMemory =
        !!capacity && capacity.availableBytes < capacity.totalBytes * 0.1
      const groupLowMemory =
        !!cgroup?.limitBytes &&
        cgroup.currentBytes !== null &&
        cgroup.currentBytes >= cgroup.limitBytes * 0.9
      const heap = getHeapStatistics()

      session.record(
        'resources.sample',
        {
          uptimeSeconds: Math.round(uptime()),
          load1: loadavg()[0],
          memory: capacity || null,
          cgroup,
          oomKills: oom ?? null,
          memoryPressure: pressure.trim() || null,
          interfaces: linuxNetworkCounters(net).slice(0, 16),
          agent: {
            rssBytes: process.memoryUsage.rss(),
            heapUsedBytes: heap.used_heap_size,
            heapLimitBytes: heap.heap_size_limit,
          },
          processes: processList,
        },
        killed ? 'error' : lowMemory || groupLowMemory ? 'warn' : 'info',
      )

      if (killed) {
        session.record(
          'resources.oom',
          {
            previous: lastOom,
            current: oom,
            previousCgroup: lastGroupOom,
            currentCgroup: groupOom,
          },
          'error',
        )

        void recordKernelOoms()
      }

      lastOom = oom

      lastGroupOom = groupOom
    } catch {
      if (active) {
        session.record('resources.sample_unavailable', {}, 'warn')
      }
    } finally {
      if (active) {
        timer = setTimeout(() => void sample(), sampleInterval)

        timer.unref()
      }
    }
  }

  /** 记录 Linux 内核最近报告的 OOM 受害进程。 */
  async function recordKernelOoms() {
    const result = await kernelOomEvents(controller.signal, run)

    if (active) {
      session.record(
        'resources.kernel_oom',
        result,
        result.matches.length ? 'error' : 'info',
      )
    }
  }

  void sample()

  void recordKernelOoms()

  return () => {
    active = false

    controller.abort()

    clearTimeout(timer)

    logs.endSession(session)
  }
}
