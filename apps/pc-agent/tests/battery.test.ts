import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BATTERY_POLL_INTERVAL,
  ComputerBattery,
  normalizeWindowsBattery,
} from '../src/services/ComputerBattery'
import type { RemoteBattery } from '@coder/protocol/remote'

test('Windows 电量保留 0%、充电、接电未充电、无电池和未知状态', () => {
  assert.deepEqual(
    normalizeWindowsBattery({ percent: 0, flags: 4, ac: 0 }, 100),
    {
      status: 'available',
      percent: 0,
      charging: false,
      pluggedIn: false,
      updatedAt: 100,
    },
  )

  assert.equal(
    normalizeWindowsBattery({ percent: 19, flags: 10, ac: 1 }).charging,
    true,
  )

  const plugged = normalizeWindowsBattery({ percent: 100, flags: 1, ac: 1 })

  assert.equal(plugged.charging, false)

  assert.equal(plugged.pluggedIn, true)

  const absent = normalizeWindowsBattery({ percent: 255, flags: 128, ac: 1 })

  assert.equal(absent.status, 'no-battery')

  assert.equal(absent.percent, null)

  const unknown = normalizeWindowsBattery({ percent: 255, flags: 255, ac: 255 })

  assert.equal(unknown.status, 'unknown')

  assert.equal(unknown.percent, null)

  assert.equal(unknown.charging, null)

  assert.equal(unknown.pluggedIn, null)
})

test('电量立即采集、准确每分钟持续更新，客户端共享缓存，关闭后不再采集', async (context) => {
  assert.equal(BATTERY_POLL_INTERVAL, 60_000)

  context.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1000 })
  const published: RemoteBattery[] = []
  let reads = 0
  const battery = new ComputerBattery(
    (value) => {
      published.push(value)
    },
    async () => {
      reads++

      return normalizeWindowsBattery({ percent: 70 - reads, flags: 1, ac: 0 })
    },
  )

  context.after(() => battery.stop())

  battery.start()

  const first = await battery.read()

  assert.equal(first.percent, 69)

  assert.equal(reads, 1)

  assert.equal(await battery.read(), first)

  context.mock.timers.tick(BATTERY_POLL_INTERVAL - 1)

  assert.equal(reads, 1)

  context.mock.timers.tick(1)

  assert.equal((await battery.read()).percent, 68)

  assert.equal(reads, 2)

  assert.equal(published.length, 2)

  for (let cycle = 3; cycle <= 5; cycle++) {
    context.mock.timers.tick(BATTERY_POLL_INTERVAL)

    assert.equal((await battery.read()).percent, 70 - cycle)

    assert.equal(published.length, cycle)
  }

  battery.stop()

  context.mock.timers.tick(BATTERY_POLL_INTERVAL)

  assert.equal(reads, 5)
})

test('并发读取合并；失败清空旧电量，下个周期恢复；停止后的采样不推送', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const published: RemoteBattery[] = []
  let reads = 0
  const battery = new ComputerBattery(
    (value) => {
      published.push(value)
    },
    async () => {
      reads++

      if (reads === 2) {
        throw new Error('模拟系统查询失败')
      }

      return normalizeWindowsBattery({ percent: 60, flags: 1, ac: 0 })
    },
  )

  const first = battery.read()

  assert.equal(first, battery.read())

  await first

  context.mock.timers.tick(BATTERY_POLL_INTERVAL)

  const failure = await battery.read()

  assert.equal(failure.status, 'error')

  assert.equal(failure.percent, null)

  assert.equal(reads, 2)

  assert.equal(await battery.read(), failure)

  context.mock.timers.tick(BATTERY_POLL_INTERVAL)

  battery.stop()

  assert.equal((await battery.read()).percent, 60)

  assert.equal(published.length, 2)
})

test('系统查询耗时不会导致定时采集跳过下一次一分钟周期', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1000 })
  let finish: (value: RemoteBattery) => void = () => {}
  let reads = 0
  const battery = new ComputerBattery(
    () => {},
    async () => {
      reads++

      if (reads === 1) {
        return new Promise<RemoteBattery>((resolve) => {
          finish = resolve
        })
      }

      return normalizeWindowsBattery({ percent: 50, flags: 0, ac: 0 })
    },
  )

  context.after(() => battery.stop())

  battery.start()

  context.mock.timers.tick(500)

  finish(normalizeWindowsBattery({ percent: 51, flags: 0, ac: 0 }))

  await battery.read()

  context.mock.timers.tick(BATTERY_POLL_INTERVAL - 500)

  assert.equal((await battery.read()).percent, 50)

  assert.equal(reads, 2)
})

test(
  '窗口收到电源变化时立即复用原采集器，并广播充电变化',
  { timeout: 5000 },
  async (context) => {
    const directory = mkdtempSync(join(tmpdir(), 'coder-battery-signal-'))
    const signal = join(directory, 'power.changed')
    let charging = false
    let onCharging: (snapshot: RemoteBattery) => void = () => {}
    const changed = new Promise<RemoteBattery>((resolve) => {
      onCharging = resolve
    })
    const battery = new ComputerBattery(
      (snapshot) => {
        if (snapshot.charging) {
          onCharging(snapshot)
        }
      },
      async () =>
        normalizeWindowsBattery({
          percent: 74,
          flags: charging ? 8 : 0,
          ac: charging ? 1 : 0,
        }),
    )

    context.after(() => {
      battery.stop()

      rmSync(directory, { force: true, recursive: true })
    })

    battery.start(signal)

    assert.equal((await battery.read()).charging, false)

    charging = true

    writeFileSync(signal, 'changed')

    const snapshot = await changed

    assert.equal(snapshot.percent, 74)

    assert.equal(await battery.read(), snapshot)
  },
)
