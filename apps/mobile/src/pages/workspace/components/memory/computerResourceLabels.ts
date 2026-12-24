import type { RemoteMemory } from '@coder/protocol/computerMemory'

/** 格式化进程当前驻留内存。
 * @param bytes 内存字节数。
 */
export function memorySize(bytes: number) {
  return bytes >= 1024 ** 3
    ? (bytes / 1024 ** 3).toFixed(2) + ' GiB'
    : (bytes / 1024 ** 2).toFixed(1) + ' MiB'
}

/** 格式化流量或累计字节数，按十进制网络单位显示。
 * @param value 网卡计数或两次采样间的平均速率。
 */
function networkBytes(value: number | null) {
  if (value === null || !Number.isFinite(value) || value < 0) {
    return '—'
  }

  for (const [unit, scale] of [
    ['GB', 1e9],
    ['MB', 1e6],
    ['kB', 1e3],
  ] as const) {
    if (value >= scale) {
      return (value / scale).toFixed(1) + ' ' + unit
    }
  }

  return Math.round(value) + ' B'
}

/** 使用和资源面板相同的单位显示上下行速率。
 * @param network 已采集的网络流量。
 */
export function networkRateLabels(network?: RemoteMemory['network']) {
  return network &&
    network.downloadBytesPerSecond !== null &&
    network.uploadBytesPerSecond !== null
    ? {
        download: networkBytes(network.downloadBytesPerSecond) + '/s',
        upload: networkBytes(network.uploadBytesPerSecond) + '/s',
      }
    : null
}

/** 生成顶栏和资源详情共用的内存、网络与带宽文案。
 * @param memory 当前连接的电脑资源快照。
 */
export function computerResourceLabels(memory: RemoteMemory | null) {
  if (
    !memory ||
    !(memory.totalBytes > 0) ||
    !Number.isFinite(memory.availableBytes)
  ) {
    return {
      usage: '—',
      level: '',
      capacity: '',
      traffic: null,
      networkTotals: null,
      bandwidth: null,
    }
  }
  const used = Math.min(
    memory.totalBytes,
    Math.max(0, memory.totalBytes - memory.availableBytes),
  )
  const percent = Math.round((100 * used) / memory.totalBytes)
  const usage = percent + '%'
  const level =
    percent >= 90 ? 'critical' : percent >= 80 ? 'warning' : 'normal'
  const gib = 1024 ** 3
  const capacity =
    (used / gib).toFixed(1) +
    ' / ' +
    (memory.totalBytes / gib).toFixed(1) +
    ' GiB'
  const network = memory.network
  const traffic = networkRateLabels(network)
  const networkTotals = network
    ? {
        received: networkBytes(network.receivedBytes),
        sent: networkBytes(network.sentBytes),
      }
    : null
  const bandwidth = memory.bandwidth
    ? {
        read: (memory.bandwidth.readBytesPerSecond / 1e9).toFixed(2) + ' GB/s',
        write:
          (memory.bandwidth.writeBytesPerSecond / 1e9).toFixed(2) + ' GB/s',
      }
    : null

  return { usage, level, capacity, traffic, networkTotals, bandwidth }
}
