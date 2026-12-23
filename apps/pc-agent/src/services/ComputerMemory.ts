import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { open, readFile, readdir } from 'node:fs/promises'
import { freemem, totalmem } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { RemoteMemory } from '@coder/protocol/computerMemory'
import {
  linuxMemoryCapacity,
  linuxContainerMemory,
} from './LinuxMemoryCapacity'
import { sampleLinuxHostResources } from './LinuxHostResources'

export { linuxMemoryCapacity } from './LinuxMemoryCapacity'
import {
  networkTraffic,
  sampleNetwork,
  type TrafficSample,
} from './ComputerNetwork'

type Bandwidth = NonNullable<RemoteMemory['bandwidth']>
const execute = promisify(execFile)
const refreshInterval = 10_000
const unavailableInterval = 60_000
const linuxEvents = '/sys/bus/event_source/devices'

/** 验证读写速率并标记所用硬件采集来源。
 * @param read 每秒读取字节数。
 * @param write 每秒写入字节数。
 * @param source 取样来源。
 */
function bandwidthValue(
  read: unknown,
  write: unknown,
  source: Bandwidth['source'],
): Bandwidth | null {
  if (
    typeof read !== 'number' ||
    typeof write !== 'number' ||
    !Number.isFinite(read) ||
    !Number.isFinite(write) ||
    read < 0 ||
    write < 0
  ) {
    return null
  }

  return { readBytesPerSecond: read, writeBytesPerSecond: write, source }
}

/** 解析有采样时间的硬件计数器导出文件，过期数据不进入界面。
 * @param content 本机采集器输出的 JSON。
 * @param now 当前时间戳，单位毫秒。
 */
export function exportedMemoryBandwidth(content: string, now: number) {
  try {
    const value = JSON.parse(content)
    const time = value?.updatedAt

    return Number.isSafeInteger(time) &&
      time <= now + 5000 &&
      now - time <= 30_000
      ? bandwidthValue(
          value.readBytesPerSecond,
          value.writeBytesPerSecond,
          'exporter',
        )
      : null
  } catch {
    return null
  }
}

/** 解析 Linux perf 首个间隔的内存控制器硬件计数，拒绝不完整的取样。
 * @param output perf 的分号分隔输出。
 * @param events 要求全部存在的读写事件名与方向。
 */
export function perfMemoryBandwidth(
  output: string,
  events: ReadonlyMap<string, 'read' | 'write'>,
) {
  const seen = new Set<string>()
  const speed = { read: 0, write: 0 }

  for (const line of output.split('\n')) {
    const [seconds, count, unit, event, , running] = line
      .split(';')
      .map((field) => field.trim())
    const direction = events.get(event)

    if (!direction) {
      continue
    }
    const time = Number(seconds)
    const amount = Number(count)

    if (
      seen.has(event) ||
      !(time >= 0.5 && time <= 4) ||
      !count ||
      !Number.isFinite(amount) ||
      amount < 0 ||
      unit !== 'MiB' ||
      !(Number(running) >= 90)
    ) {
      return null
    }

    seen.add(event)

    speed[direction] += (amount * 1024 ** 2) / time
  }

  return seen.size > 0 && seen.size === events.size
    ? bandwidthValue(speed.read, speed.write, 'linux-perf')
    : null
}

/** 只选择内核提供了读写单位的 IMC 事件，按组避免重复计数。 */
async function linuxMemoryEvents() {
  const devices = await readdir(linuxEvents)

  for (const [pattern, read, write] of [
    [new RegExp('^uncore_imc_\\d+$'), 'cas_count_read', 'cas_count_write'],
    [new RegExp('^uncore_imc(?:_\\d+)?$'), 'data_reads', 'data_writes'],
    [new RegExp('^uncore_imc_free_running_\\d+$'), 'data_read', 'data_write'],
  ] as const) {
    const controllers = devices.filter((entry) => pattern.test(entry))
    const events = new Map<string, 'read' | 'write'>()

    for (const name of controllers) {
      const units = await Promise.all(
        [read, write].map((event) =>
          readFile(
            join(linuxEvents, name, 'events', event + '.unit'),
            'utf8',
          ).catch(() => ''),
        ),
      )

      if (units.every((unit) => unit.trim() === 'MiB')) {
        events.set(name + '/' + read + '/', 'read')

        events.set(name + '/' + write + '/', 'write')
      }
    }

    if (controllers.length > 0 && events.size === controllers.length * 2) {
      return events
    }
  }

  return new Map<string, 'read' | 'write'>()
}

/** 解析 Intel PCM 的 DRAM 总线统计，避免混入持久内存吞吐。
 * @param output Intel PCM 的文本输出。
 */
export function pcmMemoryBandwidth(output: string) {
  const read = new RegExp(
    'System (?:DRAM )?Read Throughput\\(MB\\/s\\):\\s*([\\d.]+)',
  ).exec(output)
  const write = new RegExp(
    'System (?:DRAM )?Write Throughput\\(MB\\/s\\):\\s*([\\d.]+)',
  ).exec(output)

  return read && write && !new RegExp('System (?:PMM|CXL)', 'i').test(output)
    ? bandwidthValue(Number(read[1]) * 1e6, Number(write[1]) * 1e6, 'intel-pcm')
    : null
}

/** 读取已有采集文件或硬件计数器，不运行内存读写负载。
 * @param signal 关闭采集时取消尚在运行的计数器读取。
 */
async function sampleBandwidth(signal: AbortSignal) {
  signal.throwIfAborted()

  const file = process.env.CODER_MEMORY_BANDWIDTH_FILE

  if (file && isAbsolute(file)) {
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)

    try {
      const stats = await handle.stat()

      if (!stats.isFile() || stats.size > 4096) {
        return null
      }
      const buffer = Buffer.alloc(4097)
      const result = await handle.read(buffer, 0, buffer.length, 0)

      return result.bytesRead <= 4096
        ? exportedMemoryBandwidth(
            buffer.toString('utf8', 0, result.bytesRead),
            Date.now(),
          )
        : null
    } finally {
      await handle.close()
    }
  }
  const pcm = process.env.CODER_MEMORY_PCM_PATH
  const options = {
    windowsHide: true,
    timeout: 4500,
    maxBuffer: 256 * 1024,
    signal,
    env: { ...process.env, LC_ALL: 'C' },
  }

  if (pcm && isAbsolute(pcm)) {
    const result = await execute(pcm, ['1', '-i=1'], options)

    return pcmMemoryBandwidth(result.stdout)
  }

  if (process.platform === 'linux') {
    const events = await linuxMemoryEvents()

    signal.throwIfAborted()

    if (events.size) {
      const result = await execute(
        'perf',
        [
          'stat',
          '-a',
          '-x',
          ';',
          '--no-big-num',
          '-I',
          '1000',
          '--interval-count',
          '1',
          '-e',
          [...events.keys()].join(','),
        ],
        options,
      )

      return perfMemoryBandwidth(result.stderr, events)
    }
  }

  return null
}

/** 读取系统可用内存与总内存。 */
async function sampleCapacity(): Promise<
  Pick<RemoteMemory, 'totalBytes' | 'availableBytes' | 'scope' | 'osName'>
> {
  if (process.platform === 'linux') {
    const snapshot = linuxMemoryCapacity(
      await readFile('/proc/meminfo', 'utf8').catch(() => ''),
    )

    if (snapshot) {
      if (process.env.CODER_DOCKER === '1') {
        const group = await linuxContainerMemory()

        if (!group) {
          throw new Error('容器内存统计暂不可用')
        }
        const totalBytes = Math.min(
          snapshot.totalBytes,
          group.limitBytes || snapshot.totalBytes,
        )

        return {
          totalBytes,
          availableBytes: Math.max(0, totalBytes - group.usedBytes),
          scope: 'container',
        }
      }

      return snapshot
    }
  }
  const totalBytes = totalmem()

  return {
    totalBytes,
    availableBytes: Math.max(0, Math.min(totalBytes, freemem())),
  }
}

/** 合并各客户端的读取，共享短期快照，未被查看时不启动采样。 */
export class ComputerMemory {
  private snapshot?: RemoteMemory
  private pending?: Promise<RemoteMemory>
  private nextBandwidthSample = 0
  private traffic?: TrafficSample
  private hostTraffic?: TrafficSample
  private controller = new AbortController()

  /** 初始化可替换的采集器与时钟。
   * @param capacity 系统容量读取接口。
   * @param bandwidth 硬件计数器读取接口。
   * @param now 当前时间。
   * @param network 系统网卡计数读取接口。
   * @param interval 本机配置的采集间隔，单位毫秒。
   */
  constructor(
    private capacity = sampleCapacity,
    private bandwidth = sampleBandwidth,
    private now = Date.now,
    private network = sampleNetwork,
    private interval = refreshInterval,
  ) {}

  /** 返回共享的系统内存快照。 */
  read() {
    if (this.pending) {
      return this.pending
    }

    if (this.snapshot && this.now() - this.snapshot.updatedAt < this.interval) {
      return Promise.resolve(this.snapshot)
    }

    this.pending = this.sample().finally(() => {
      this.pending = undefined
    })

    return this.pending
  }

  /** 更新内存快照，硬件读数暂不可用时降低重试频率。 */
  private async sample() {
    const capacity = await this.capacity()
    const signal = this.controller.signal

    signal.throwIfAborted()

    let bandwidth = this.snapshot?.bandwidth ?? null
    const network = this.network(signal).catch(() => undefined)
    const host =
      process.env.CODER_DOCKER === '1'
        ? sampleLinuxHostResources(signal).catch(() => null)
        : Promise.resolve(null)

    if (this.now() >= this.nextBandwidthSample) {
      bandwidth = await this.bandwidth(signal).catch(() => null)

      this.nextBandwidthSample = bandwidth
        ? 0
        : this.now() + unavailableInterval
    }

    const current = await network
    const hostSnapshot = await host

    signal.throwIfAborted()

    this.snapshot = {
      ...capacity,
      bandwidth,
      network: current
        ? networkTraffic(current, this.traffic, this.interval * 2 + 5000)
        : null,
      updatedAt: this.now(),
      ...(hostSnapshot
        ? {
            host: {
              totalBytes: hostSnapshot.totalBytes,
              availableBytes: hostSnapshot.availableBytes,
              osName: hostSnapshot.osName,
              scope: 'host' as const,
              bandwidth: null,
              network: networkTraffic(
                hostSnapshot.network,
                this.hostTraffic,
                this.interval * 2 + 5000,
              ),
              updatedAt: this.now(),
            },
          }
        : {}),
    }

    this.traffic = current

    this.hostTraffic = hostSnapshot?.network

    return this.snapshot
  }

  /** 停止当前的被动硬件和网卡读取。 */
  stop() {
    this.controller.abort()
  }
}
