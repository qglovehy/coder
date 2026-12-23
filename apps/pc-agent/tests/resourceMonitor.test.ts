import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  ComputerMemory,
  exportedMemoryBandwidth,
  linuxMemoryCapacity,
  pcmMemoryBandwidth,
  perfMemoryBandwidth,
} from '../src/services/ComputerMemory'
import {
  darwinNetworkCounters,
  linuxNetworkCounters,
  networkTraffic,
} from '../src/services/ComputerNetwork'
import {
  installLinuxResourceDiagnostics,
  linuxCounters,
} from '../src/services/LinuxResourceDiagnostics'
import {
  ProcessMemory,
  sampleProcessMemory,
  unixProcessMemory,
} from '../src/services/ProcessMemory'
import { ResourceMonitor } from '../src/services/ResourceMonitor'
import { ActivityLogs } from '../src/services/ActivityLogs'

test('仅使用构造的系统读数计算内存和硬件带宽，缺失和过期读数保持不可用', () => {
  assert.deepEqual(
    linuxMemoryCapacity(
      'MemTotal: 4096 kB\nMemFree: 200 kB\nMemAvailable: 1024 kB\n',
    ),
    {
      totalBytes: 4096 * 1024,
      availableBytes: 1024 * 1024,
    },
  )
  const imc = new Map([
    ['uncore_imc_0/cas_count_read/', 'read'],
    ['uncore_imc_0/cas_count_write/', 'write'],
  ] as const)
  const stats = [
    '1.000;100;MiB;uncore_imc_0/cas_count_read/;1000000000;100.0',
    '1.000;40;MiB;uncore_imc_0/cas_count_write/;1000000000;100.0',
  ]

  assert.deepEqual(perfMemoryBandwidth(stats.join('\n'), imc), {
    readBytesPerSecond: 100 * 1024 ** 2,
    writeBytesPerSecond: 40 * 1024 ** 2,
    source: 'linux-perf',
  })

  assert.equal(perfMemoryBandwidth(stats[0], imc), null)

  assert.equal(
    perfMemoryBandwidth(stats.join('\n').replace(';100.0', ';50.0'), imc),
    null,
  )

  assert.deepEqual(
    pcmMemoryBandwidth(
      'System Read Throughput(MB/s): 12.30\nSystem Write Throughput(MB/s): 4.00',
    ),
    {
      readBytesPerSecond: 12_300_000,
      writeBytesPerSecond: 4_000_000,
      source: 'intel-pcm',
    },
  )
  const exportValue = JSON.stringify({
    updatedAt: 1000,
    readBytesPerSecond: 10,
    writeBytesPerSecond: 0,
  })

  assert.equal(
    exportedMemoryBandwidth(exportValue, 1005)?.writeBytesPerSecond,
    0,
  )

  assert.equal(exportedMemoryBandwidth(exportValue, 50_000), null)
})

test('诊断日志区分宿主与进程树，网络速率取计数增量并识别重置', () => {
  const network = linuxNetworkCounters(
    'lo: 100 1 0 0 0 0 0 0 100 1 0 0 0 0 0 0\neth0: 3000 4 0 2 0 0 0 0 1000 2 0 0 0 0 0 0',
  )

  assert.equal(network.length, 1)

  assert.equal(network[0].rxDropped, 2)
  const last = { at: 5000, interfaces: network }
  const next = {
    at: 125000,
    interfaces: [{ interface: 'eth0', rxBytes: 123000, txBytes: 61000 }],
  }

  assert.deepEqual(networkTraffic(next, last, 150_000), {
    receivedBytes: 123000,
    sentBytes: 61000,
    downloadBytesPerSecond: 1000,
    uploadBytesPerSecond: 500,
  })

  assert.equal(
    networkTraffic({ ...last, at: 130000 }, next)?.downloadBytesPerSecond,
    null,
  )

  assert.deepEqual(
    darwinNetworkCounters(
      'Name Mtu Network Address Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll\nen0 1500 <Link#4> aa:bb 10 0 3200 9 0 1000 0\nen0 1500 192.0.2 192.0.2.1 10 0 3200 9 0 1000 0',
    ),
    [{ interface: 'en0', rxBytes: 3200, txBytes: 1000 }],
  )
  const process = unixProcessMemory(
    '12 1 300 node\n13 12 100 codex\n28 1 700 database\n',
    12,
  )

  assert.equal(process.treeRssBytes, 400 * 1024)

  assert.equal(process.hostTop[0].name, 'database')

  assert.equal(linuxCounters('oom_kill 2\nhigh 5\n').oom_kill, 2)
})

test('Linux 会话由实际进程树归属内存，标明共享进程且按间隔复用快照', async () => {
  let now = 1000
  let reads = 0
  const processes = new ProcessMemory(
    30_000,
    (signal) =>
      sampleProcessMemory(signal, 'linux', async () => {
        reads++

        return {
          stdout: [
            process.pid + ' 1 500 node',
            '701  ' + process.pid + ' 300 /opt/cli/codex',
            '702  701 100 tool',
            '703  ' + process.pid + ' 250 claude',
            '704  703 50 shell',
            '705  1 1500 mysqld',
          ].join('\n'),
        }
      }),
    () => now,
  )
  const [sample, reused] = await Promise.all([
    processes.read(),
    processes.read(),
  ])

  assert.equal(reads, 1)

  assert.ok(sample)

  assert.equal(sample, reused)

  assert.equal(sample.ranking.hostTop[0].name, 'mysqld')

  assert.equal(sample.ranking.coderTop?.[1].name, 'codex')

  assert.deepEqual(
    ProcessMemory.sessionMemory(sample, { pid: 701, shared: true }),
    {
      pid: 701,
      rssBytes: 400 * 1024,
      scope: 'shared',
    },
  )

  assert.deepEqual(
    ProcessMemory.sessionMemory(sample, { pid: 703, shared: false }),
    {
      pid: 703,
      rssBytes: 300 * 1024,
      scope: 'tree',
    },
  )

  assert.equal(
    ProcessMemory.sessionMemory(sample, { pid: 999, shared: false }),
    null,
  )

  assert.equal(sample.memoryByPid.has(705), false)

  now += 30_000

  await processes.read()

  assert.equal(reads, 2)

  processes.stop()

  assert.equal(await processes.read(), null)
})

test('macOS 使用系统 ps，保留带空格的名称并累计子进程 RSS', async () => {
  const sample = await sampleProcessMemory(
    new AbortController().signal,
    'darwin',
    async (program, args) => {
      assert.equal(program, '/bin/ps')

      assert.deepEqual(args, [
        '-A',
        '-ww',
        '-o',
        'pid=',
        '-o',
        'ppid=',
        '-o',
        'rss=',
        '-o',
        'comm=',
      ])

      return {
        stdout: [
          ' ' + process.pid + '    1  700 /usr/local/bin/node',
          ' 751 ' +
            process.pid +
            ' 1024 /Applications/Deep Code.app/Contents/MacOS/Deep Code',
          ' 752 751  2048 /bin/bash',
          ' 753 752   512 /bin/zsh',
        ].join('\n'),
      }
    },
  )

  assert.ok(sample)

  assert.equal(sample.ranking.coderTop?.[1].name, 'Deep Code')

  assert.deepEqual(
    ProcessMemory.sessionMemory(sample, { pid: 751, shared: false }),
    { pid: 751, rssBytes: 3584 * 1024, scope: 'tree' },
  )
})

test('电脑级资源开关默认开启，间隔落盘，关闭后采集和诊断停止', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-resources-'))

  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'settings.json')
  const intervals: number[] = []
  let reads = 0
  let stops = 0
  let now = 1000
  const monitor = new ResourceMonitor(
    file,
    (interval) => {
      intervals.push(interval)

      return () => {
        stops++
      }
    },
    (interval) =>
      new ComputerMemory(
        async () => {
          reads++

          return { totalBytes: 100, availableBytes: 40 }
        },
        async () => null,
        () => now,
        async () => ({ at: now, interfaces: [] }),
        interval,
      ),
  )

  assert.deepEqual(monitor.status(), { enabled: true, intervalSeconds: 30 })

  await Promise.all([monitor.read(), monitor.read()])

  assert.equal(reads, 1)

  now += 20_000

  await monitor.read()

  assert.equal(reads, 1)

  assert.throws(
    () => monitor.configure({ enabled: true, intervalSeconds: 0 }),
    new RegExp('间隔'),
  )

  assert.deepEqual(monitor.configure({ enabled: false, intervalSeconds: 60 }), {
    enabled: false,
    intervalSeconds: 60,
  })

  assert.equal(monitor.read(), null)

  assert.equal(
    await monitor.readProcesses(async () => {
      assert.fail('关闭后不查询正在运行的会话')
    }),
    null,
  )

  assert.equal(stops, 1)

  assert.equal(new ResourceMonitor(file).status().enabled, false)

  monitor.configure({ enabled: true, intervalSeconds: 1 })

  await monitor.read()

  assert.equal(reads, 2)

  assert.deepEqual(intervals, [30000, 1000])

  now += 999

  await monitor.read()

  assert.equal(reads, 2)

  now++

  await monitor.read()

  assert.equal(reads, 3)

  assert.equal(new ResourceMonitor(file).status().intervalSeconds, 1)

  monitor.stop()
})

test('模拟 Linux 内核计数增长时写入内存、网卡和 OOM 事件，并停止采集', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-resource-log-'))
  const logs = new ActivityLogs(directory)
  const files = new Map([
    ['/proc/meminfo', 'MemTotal: 4096 kB\nMemAvailable: 310 kB\n'],
    ['/proc/self/cgroup', '0::/example.service\n'],
    ['/proc/net/dev', 'eth0: 3000 4 0 2 0 0 0 0 1000 2 0 0 0 0 0 0\n'],
    ['/proc/pressure/memory', 'some avg10=2.21 avg60=1.2 avg300=0.3 total=123'],
    ['/sys/fs/cgroup/example.service/memory.current', '3950'],
    ['/sys/fs/cgroup/example.service/memory.peak', '4020'],
    ['/sys/fs/cgroup/example.service/memory.max', '4096'],
    ['/sys/fs/cgroup/example.service/memory.events', 'oom_kill 0\n'],
  ])
  let samples = 0
  const stop = installLinuxResourceDiagnostics(10, logs, {
    platform: 'linux',
    managedChild: false,
    read: async (path) =>
      path === '/proc/vmstat'
        ? 'oom_kill ' + Math.min(++samples, 2)
        : files.get(path) || '',
    run: async (program) => ({
      stdout:
        program === 'ps'
          ? process.pid + ' 1 100 node\n'
          : '1770000123.000 kernel: Out of memory: Killed process 77 (mysqld) anon-rss:222kB\n',
    }),
  })

  context.after(async () => {
    stop()

    await logs.dispose()

    rmSync(directory, { recursive: true, force: true })
  })

  for (let attempt = 0; attempt < 25 && samples < 3; attempt++) {
    await delay(10)
  }

  stop()
  const completed = samples

  await delay(20)

  assert.equal(samples, completed)

  const listing = await logs.list()
  const page = await logs.read({ id: listing.files[0].id })

  assert.match(page.text, new RegExp('resources\\.sample'))

  assert.match(page.text, new RegExp('resources\\.oom'))

  assert.match(page.text, new RegExp('resources\\.kernel_oom.*mysqld'))

  assert.match(page.text, new RegExp('"rxDropped":2'))

  assert.match(page.text, new RegExp('"peakBytes":4020'))
})
