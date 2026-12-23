import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { linuxContainerMemory } from '../src/services/LinuxMemoryCapacity'
import {
  sampleLinuxHostProcesses,
  sampleLinuxHostResources,
} from '../src/services/LinuxHostResources'

for (const version of ['v1', 'v2']) {
  test(
    '容器 ' + version + ' 内存使用独立额度并扣除可回收缓存，未设置额度保持未知',
    async () => {
      const root = version === 'v2' ? '/sys/fs/cgroup' : '/sys/fs/cgroup/memory'
      const files: Record<string, string> = {
        '/proc/self/cgroup': version === 'v2' ? '0::/\n' : '7:memory:/\n',
        [root +
        (version === 'v2' ? '/memory.current' : '/memory.usage_in_bytes')]:
          '800',
        [root + (version === 'v2' ? '/memory.max' : '/memory.limit_in_bytes')]:
          '1000',
        [root + '/memory.stat']:
          version === 'v2'
            ? 'inactive_file 100\n'
            : 'total_inactive_file 100\n',
      }
      const read = async (path: string) => files[path] || ''

      assert.deepEqual(await linuxContainerMemory(read), {
        usedBytes: 700,
        limitBytes: 1000,
      })

      files[
        root + (version === 'v2' ? '/memory.max' : '/memory.limit_in_bytes')
      ] = version === 'v2' ? 'max' : '9223372036854771712'

      assert.deepEqual(await linuxContainerMemory(read), {
        usedBytes: 700,
        limitBytes: null,
      })

      assert.equal(await linuxContainerMemory(async () => ''), null)
    },
  )
}

test('宿主进程和网卡从独立只读视角采集，不读取命令参数和容器网卡', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-host-resources-'))

  context.after(() => rmSync(root, { recursive: true, force: true }))

  const proc = join(root, 'proc')
  const hostNetwork = join(proc, '1/net')

  mkdirSync(hostNetwork, { recursive: true })

  for (const pid of ['12', '34']) {
    mkdirSync(join(proc, pid))
  }

  writeFileSync(join(proc, '1/status'), 'Name:\tinit\nVmRSS:\t5 kB\n')

  writeFileSync(join(proc, '12/status'), 'Name:\tmysqld\nVmRSS:\t100 kB\n')
  const signal = new AbortController().signal
  const processes = await sampleLinuxHostProcesses(signal, proc)

  assert.deepEqual(
    processes.map((entry) => entry.pid),
    [12, 1],
  )

  assert.equal(processes[0].rssBytes, 102400)

  writeFileSync(
    join(hostNetwork, 'dev'),
    'eth0: 1000 0 0 0 0 0 0 0 2000 0 0 0 0 0 0 0\nlo: 9000 0 0 0 0 0 0 0 9000 0 0 0 0 0 0 0\n',
  )

  writeFileSync(join(hostNetwork, 'route'), 'eth0\t00000000\t0100007F\n')

  writeFileSync(
    join(proc, 'meminfo'),
    'MemTotal: 10000 kB\nMemAvailable: 5000 kB\n',
  )

  writeFileSync(join(root, 'os-release'), 'PRETTY_NAME="Server Linux"\n')
  const { network, totalBytes, osName } = await sampleLinuxHostResources(
    signal,
    root,
  )

  assert.deepEqual(
    network.interfaces.map((entry) => entry.interface),
    ['eth0'],
  )

  assert.equal(network.interfaces[0].rxBytes, 1000)

  assert.equal(totalBytes, 10240000)

  assert.equal(osName, 'Server Linux')

  rmSync(join(hostNetwork, 'dev'))

  assert.deepEqual(
    (await sampleLinuxHostResources(signal, root)).network.interfaces,
    [],
  )

  await assert.rejects(sampleLinuxHostProcesses(signal, join(root, 'missing')))
})
