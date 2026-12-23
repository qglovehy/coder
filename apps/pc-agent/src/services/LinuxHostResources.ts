import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { RemoteMemoryProcess } from '@coder/protocol/computerMemory'
import { linuxMemoryCapacity } from './LinuxMemoryCapacity'
import { sampleLinuxNetwork } from './ComputerNetwork'

/** 从只读挂载中读取宿主系统内存及独立网络计数。
 * @param signal 当前采样的取消信号。
 * @param root 宿主机 procfs 和系统版本文件的只读挂载根目录。
 */
export async function sampleLinuxHostResources(
  signal: AbortSignal,
  root = '/host',
) {
  // 宿主机 PID 1 的网络命名空间是固定的，/proc/net 会随读取进程切换。
  const net = join(root, 'proc/1/net')
  const [memory, os, network] = await Promise.all([
    readFile(join(root, 'proc/meminfo'), { encoding: 'utf8', signal }),
    readFile(join(root, 'os-release'), { encoding: 'utf8', signal }),
    sampleLinuxNetwork(signal, {
      dev: join(net, 'dev'),
      route: join(net, 'route'),
      route6: join(net, 'ipv6_route'),
    }).catch(() => ({ at: Date.now(), interfaces: [] })),
  ])
  const capacity = linuxMemoryCapacity(memory)

  if (!capacity) {
    throw new Error('宿主系统内存数据不可用')
  }

  return {
    ...capacity,
    osName: new RegExp('^PRETTY_NAME=["\']?([^\\r\\n"\']+)', 'm').exec(os)?.[1],
    network,
  }
}

/** 读取宿主进程名称与 RSS；不读取命令参数、环境或进程私有内存。
 * @param signal 当前采样的取消信号。
 * @param root 只读 procfs 挂载，测试可替换。
 */
export async function sampleLinuxHostProcesses(
  signal: AbortSignal,
  root = '/host/proc',
) {
  const pids = (await readdir(root)).filter((name) =>
    new RegExp('^\\d+$').test(name),
  )
  const records: RemoteMemoryProcess[] = []
  let cursor = 0

  /** 限制并发读取数量，退出的进程和无权限条目不阻塞整个列表。 */
  async function worker() {
    while (cursor < pids.length) {
      signal.throwIfAborted()
      const pid = pids[cursor++]
      const content = await readFile(root + '/' + pid + '/status', {
        encoding: 'utf8',
        signal,
      }).catch(() => '')
      const name = new RegExp('^Name:\\s+(.+)$', 'm').exec(content)?.[1]
      const memory = new RegExp('^VmRSS:\\s+(\\d+) kB$', 'm').exec(content)?.[1]

      if (name && memory !== undefined) {
        records.push({
          pid: Number(pid),
          name: name.trim().slice(0, 100),
          rssBytes: Number(memory) * 1024,
        })
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(8, pids.length) }, worker))

  return records.sort((a, b) => b.rssBytes - a.rssBytes).slice(0, 8)
}
