import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { RemoteMemory } from '@coder/protocol/computerMemory'

const execute = promisify(execFile)
const windowsCounters = `
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$rows = @(
  foreach ($adapter in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
    if ($adapter.OperationalStatus -ne 'Up' -or $adapter.NetworkInterfaceType -eq 'Loopback') { continue }
    try {
      if ($adapter.GetIPProperties().GatewayAddresses.Count -eq 0) { continue }
      $statistics = $adapter.GetIPStatistics()
      [pscustomobject]@{ Name = $adapter.Id; ReceivedBytes = $statistics.BytesReceived; SentBytes = $statistics.BytesSent }
    } catch { continue }
  }
)
ConvertTo-Json -InputObject $rows -Compress
`

type Traffic = { interface: string; rxBytes: number; txBytes: number }
export type TrafficSample = { at: number; interfaces: Traffic[] }

/** 从指定 procfs 视角读取默认出口网络，宿主与容器分别建立计数基线。
 * @param signal 停止采样时的取消信号。
 * @param paths 当前视角的网卡与路由文件。
 */
export async function sampleLinuxNetwork(
  signal: AbortSignal,
  paths = {
    dev: '/proc/net/dev',
    route: '/proc/net/route',
    route6: '/proc/net/ipv6_route',
  },
): Promise<TrafficSample> {
  const [dev, route, route6] = await Promise.all([
    readFile(paths.dev, { encoding: 'utf8', signal }),
    readFile(paths.route, { encoding: 'utf8', signal }).catch(() => ''),
    readFile(paths.route6, { encoding: 'utf8', signal }).catch(() => ''),
  ])
  const ipv4 = [
    ...route.matchAll(new RegExp('^(\\S+)\\s+00000000\\s+', 'gm')),
  ].map((match) => match[1])
  const ipv6 = [
    ...route6.matchAll(new RegExp('^0{32}\\s+00\\s+.*\\s+(\\S+)$', 'gm')),
  ].map((match) => match[1])
  const defaults = new Set([...ipv4, ...ipv6].filter((name) => name !== 'lo'))

  return {
    at: Date.now(),
    interfaces: linuxNetworkCounters(dev).filter(
      (entry) =>
        defaults.has(entry.interface) &&
        Number.isSafeInteger(entry.rxBytes) &&
        Number.isSafeInteger(entry.txBytes),
    ),
  }
}

/** 提取非回环网卡当前读写字节数、错误和丢包累计计数。
 * @param content /proc/net/dev 内容。
 */
export function linuxNetworkCounters(content: string) {
  const interfaces = []

  for (const line of content.split('\n')) {
    const [name, data] = line.split(':')
    const values = data?.trim().split(new RegExp('\\s+')).map(Number)

    if (
      name.trim() !== 'lo' &&
      values?.length === 16 &&
      values.every(Number.isFinite)
    ) {
      interfaces.push({
        interface: name.trim(),
        rxBytes: values[0],
        rxErrors: values[2],
        rxDropped: values[3],
        txBytes: values[8],
        txErrors: values[10],
        txDropped: values[11],
      })
    }
  }

  return interfaces
}

/** 取每个 macOS 有线或无线接口的单一链路层记录。
 * @param output netstat -ibn 输出。
 */
export function darwinNetworkCounters(output: string) {
  const lines = output.trim().split('\n')
  const header = lines.shift()?.trim().split(new RegExp('\\s+')) ?? []
  const rx = header.indexOf('Ibytes')
  const tx = header.indexOf('Obytes')

  return lines.flatMap((line) => {
    const fields = line.trim().split(new RegExp('\\s+'))
    const name = fields[0]

    if (
      !new RegExp('^en\\d+$').test(name) ||
      !fields[2]?.startsWith('<Link#')
    ) {
      return []
    }

    return [
      {
        interface: name,
        rxBytes: Number(fields[rx]),
        txBytes: Number(fields[tx]),
      },
    ]
  })
}

/** 读取系统网卡计数。Linux 优先选默认路由，避免重复累计桥接网卡。
 * @param signal 监控关闭时取消读取。
 */
export async function sampleNetwork(
  signal: AbortSignal,
): Promise<TrafficSample> {
  let interfaces: Traffic[] = []
  const options = {
    timeout: 3500,
    maxBuffer: 64 * 1024,
    windowsHide: true,
    signal,
  }

  if (process.platform === 'linux') {
    return sampleLinuxNetwork(signal)
  } else if (process.platform === 'darwin') {
    interfaces = darwinNetworkCounters(
      (await execute('/usr/sbin/netstat', ['-ibn'], options)).stdout,
    )
  } else if (process.platform === 'win32') {
    const result = await execute(
      join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32/WindowsPowerShell/v1.0/powershell.exe',
      ),
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(windowsCounters, 'utf16le').toString('base64'),
      ],
      options,
    )
    const rows = JSON.parse(result.stdout || '[]')

    interfaces = (Array.isArray(rows) ? rows : [rows]).map((row) => ({
      interface: row.Name,
      rxBytes: Number(row.ReceivedBytes),
      txBytes: Number(row.SentBytes),
    }))
  }

  return {
    at: Date.now(),
    interfaces: interfaces.filter(
      (entry) =>
        typeof entry.interface === 'string' &&
        Number.isSafeInteger(entry.rxBytes) &&
        Number.isSafeInteger(entry.txBytes) &&
        entry.rxBytes >= 0 &&
        entry.txBytes >= 0,
    ),
  }
}

/** 计算穷举网卡的累计值和相邻快照速率，接口变化或计数重置时重新建立基线。
 * @param current 当前网卡计数。
 * @param previous 上一轮网卡计数。
 * @param maxGap 两次快照允许的最大间隔，单位毫秒。
 */
export function networkTraffic(
  current: TrafficSample,
  previous?: TrafficSample,
  maxGap = 60_000,
): RemoteMemory['network'] {
  if (!current.interfaces.length) {
    return null
  }
  let receivedBytes = 0
  let sentBytes = 0
  let previousReceived = 0
  let previousSent = 0
  const seconds = (current.at - (previous?.at ?? current.at)) / 1000
  let comparable =
    seconds > 0 &&
    seconds * 1000 <= maxGap &&
    previous?.interfaces.length === current.interfaces.length

  for (const entry of current.interfaces) {
    receivedBytes += entry.rxBytes

    sentBytes += entry.txBytes
    const last = previous?.interfaces.find(
      (candidate) => candidate.interface === entry.interface,
    )

    if (!last || entry.rxBytes < last.rxBytes || entry.txBytes < last.txBytes) {
      comparable = false
    } else {
      previousReceived += last.rxBytes

      previousSent += last.txBytes
    }
  }

  return {
    receivedBytes,
    sentBytes,
    downloadBytesPerSecond: comparable
      ? (receivedBytes - previousReceived) / seconds
      : null,
    uploadBytesPerSecond: comparable
      ? (sentBytes - previousSent) / seconds
      : null,
  }
}
