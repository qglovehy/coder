import { readFile } from 'node:fs/promises'
import { posix } from 'node:path'

type ReadKernelFile = (path: string) => Promise<string>

/** 提取 Linux 内核估计的可用内存，计入可回收缓存。
 * @param content /proc/meminfo 的文本内容。
 */
export function linuxMemoryCapacity(content: string) {
  const total = Number(
    new RegExp('^MemTotal:\\s+(\\d+) kB$', 'm').exec(content)?.[1],
  )
  const available = Number(
    new RegExp('^MemAvailable:\\s+(\\d+) kB$', 'm').exec(content)?.[1],
  )

  if (total > 0 && available >= 0 && available <= total) {
    return { totalBytes: total * 1024, availableBytes: available * 1024 }
  }
}

/** 读取当前容器的 cgroup 内存，兼容 v1、v2 及独立 cgroup 命名空间。
 * @param readKernel 内核文件读取器，测试可替换。
 */
export async function linuxContainerMemory(
  readKernel: ReadKernelFile = async (path) =>
    readFile(path, 'utf8').catch(() => ''),
) {
  const membership = await readKernel('/proc/self/cgroup')
  const v2 = new RegExp('^0::(\\/.*)$', 'm').exec(membership)?.[1]
  const v1 = membership
    .split('\n')
    .map((line) => line.split(':'))
    .find((parts) => parts[1]?.split(',').includes('memory'))?.[2]
  const root = v2 !== undefined ? '/sys/fs/cgroup' : '/sys/fs/cgroup/memory'
  const path = v2 ?? v1 ?? '/'
  const directory = posix.resolve(root, '.' + path)

  if (directory !== root && !directory.startsWith(root + '/')) {
    return null
  }

  for (const candidate of new Set([directory, root])) {
    const [usage, maximum, statistics] = await Promise.all(
      (v2 !== undefined
        ? ['memory.current', 'memory.max', 'memory.stat']
        : ['memory.usage_in_bytes', 'memory.limit_in_bytes', 'memory.stat']
      ).map((name) => readKernel(posix.join(candidate, name))),
    )
    const current = Number(usage.trim())

    if (!usage.trim() || !Number.isSafeInteger(current) || current < 0) {
      continue
    }
    const limit = Number(maximum.trim())
    const cache =
      Number(
        (v2 !== undefined
          ? new RegExp('^inactive_file\\s+(\\d+)$', 'm')
          : new RegExp('^total_inactive_file\\s+(\\d+)$', 'm')
        ).exec(statistics)?.[1],
      ) || 0

    return {
      usedBytes: Math.max(0, current - cache),
      limitBytes: Number.isSafeInteger(limit) && limit > 0 ? limit : null,
    }
  }

  return null
}
