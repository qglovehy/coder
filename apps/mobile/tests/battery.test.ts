import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  batteryPresentation,
  ChargingBatteryReminder,
  LowBatteryReminder,
} from '../src/services/computerBattery'
import type { RemoteBattery } from '../src/types/protocol'
import { quotaColor } from '../src/services/usageWindows'
import { themeValue } from '../src/services/theme'

/** 构造可调整的电脑电源状态。
 * @param fields 本测试覆盖的电量和供电字段。
 */
function snapshot(fields: Partial<RemoteBattery> = {}): RemoteBattery {
  return {
    status: 'available',
    percent: 20,
    charging: false,
    pluggedIn: false,
    updatedAt: 1000,
    ...fields,
  }
}

test('20% 包含在提醒范围内，低电期间仅提醒一次，恢复后降至 0% 再提醒', () => {
  const reminder = new LowBatteryReminder()

  assert.equal(reminder.shouldNotify(snapshot({ percent: 21 })), false)

  assert.equal(reminder.shouldNotify(snapshot()), true)

  assert.equal(reminder.shouldNotify(snapshot({ percent: 15 })), false)

  assert.equal(
    reminder.shouldNotify(snapshot({ status: 'error', percent: null })),
    false,
  )

  assert.equal(reminder.shouldNotify(snapshot()), false)

  assert.equal(reminder.shouldNotify(snapshot({ percent: 21 })), false)

  assert.equal(reminder.shouldNotify(snapshot({ percent: 0 })), true)
})

test('正在充电和接电未充电均不提示，拔电后重新提醒，未知状态不误报', () => {
  const reminder = new LowBatteryReminder()

  assert.equal(
    reminder.shouldNotify(snapshot({ charging: true, pluggedIn: true })),
    false,
  )

  assert.equal(reminder.shouldNotify(snapshot({ pluggedIn: true })), false)

  assert.equal(reminder.shouldNotify(snapshot()), true)

  assert.equal(
    reminder.shouldNotify(snapshot({ charging: true, pluggedIn: false })),
    false,
  )

  assert.equal(reminder.shouldNotify(snapshot()), true)

  assert.equal(
    new LowBatteryReminder().shouldNotify(snapshot({ charging: null })),
    false,
  )

  assert.equal(
    new LowBatteryReminder().shouldNotify(snapshot({ pluggedIn: null })),
    false,
  )

  assert.equal(
    new LowBatteryReminder().shouldNotify(
      snapshot({ status: 'no-battery', percent: null }),
    ),
    false,
  )
})

test('header 区分电脑电量、充电、接电、无电池、错误和断线，不显示过期百分比', () => {
  assert.equal(batteryPresentation(snapshot({ percent: 0 }), true).label, '0%')

  assert.equal(batteryPresentation(snapshot(), true).low, true)

  assert.match(
    batteryPresentation(snapshot({ charging: true }), true).detail,
    new RegExp('正在充电'),
  )

  assert.equal(
    batteryPresentation(snapshot({ charging: true }), true).low,
    false,
  )

  assert.match(
    batteryPresentation(snapshot({ pluggedIn: true }), true).detail,
    new RegExp('已接电，未充电'),
  )

  assert.equal(
    batteryPresentation(snapshot({ status: 'no-battery', percent: null }), true)
      .label,
    '无电池',
  )

  assert.equal(
    batteryPresentation(snapshot({ status: 'error', percent: null }), true)
      .label,
    '—',
  )

  assert.equal(batteryPresentation(snapshot(), false).label, '—')

  const unsupported = batteryPresentation(
    snapshot({ status: 'unsupported' }),
    true,
  )

  assert.equal(unsupported.label, '—')

  assert.equal(unsupported.low, false)

  assert.match(unsupported.detail, new RegExp('系统暂不支持电量读取'))
})

test('充电达到或超过 95% 提醒，同一轮充电含电量波动只提醒一次', () => {
  const reminder = new ChargingBatteryReminder()
  const charging = { charging: true, pluggedIn: true }

  assert.equal(
    reminder.shouldNotify(snapshot({ ...charging, percent: 94 })),
    false,
  )

  assert.equal(
    reminder.shouldNotify(snapshot({ ...charging, percent: 95 })),
    true,
  )

  assert.equal(
    reminder.shouldNotify(snapshot({ ...charging, percent: 100 })),
    false,
  )

  reminder.shouldNotify(snapshot({ ...charging, percent: 94 }))

  assert.equal(
    reminder.shouldNotify(snapshot({ ...charging, percent: 96 })),
    false,
  )

  assert.equal(reminder.shouldNotify(snapshot({ percent: 96 })), false)

  assert.equal(
    reminder.shouldNotify(snapshot({ ...charging, percent: 97 })),
    true,
  )
})

test('充电提醒不误报未充电或未知电量，读取失败不会导致重复提示', () => {
  const reminder = new ChargingBatteryReminder()
  const charging = { charging: true, pluggedIn: true, percent: 95 }

  for (const fields of [
    { percent: 95 },
    { percent: 95, pluggedIn: true },
    { percent: 95, charging: null },
    { ...charging, percent: null },
    { ...charging, status: 'error' as const },
    { ...charging, status: 'unknown' as const },
    { ...charging, status: 'no-battery' as const },
    { ...charging, status: 'unsupported' as const },
  ]) {
    assert.equal(reminder.shouldNotify(snapshot(fields)), false)
  }

  assert.equal(reminder.shouldNotify(snapshot(charging)), true)

  reminder.shouldNotify(snapshot({ status: 'error', percent: null }))

  reminder.shouldNotify(snapshot({ percent: null, charging: null }))

  assert.equal(reminder.shouldNotify(snapshot(charging)), false)
})

test('后台不消耗提醒机会，后台停止充电可重置，弹窗失败后可重试', () => {
  const reminder = new ChargingBatteryReminder()
  const charging = snapshot({ percent: 95, charging: true, pluggedIn: true })

  assert.equal(reminder.shouldNotify(charging, false), false)

  assert.equal(reminder.shouldNotify(charging), true)

  reminder.shouldNotify(snapshot({ percent: 95 }), false)

  assert.equal(reminder.shouldNotify(charging), true)

  reminder.reset()

  assert.equal(reminder.shouldNotify(charging), true)
})

test('电量、额度及剩余上下文从 40% 起统一显示绿色，低值平滑过渡', () => {
  for (const theme of ['dark', 'light'] as const) {
    assert.equal(quotaColor(0, theme), themeValue(theme, '--quota-low'))

    assert.equal(quotaColor(15, theme), themeValue(theme, '--quota-low'))

    assert.equal(quotaColor(25, theme), themeValue(theme, '--quota-mid'))

    assert.equal(quotaColor(30, theme), themeValue(theme, '--quota-mid'))

    for (const percent of [40, 41, 50, 55, 100]) {
      assert.equal(
        quotaColor(percent, theme),
        themeValue(theme, '--quota-full'),
      )
    }

    assert.equal(quotaColor(100, theme), themeValue(theme, '--quota-full'))

    assert.equal(quotaColor(-10, theme), quotaColor(0, theme))

    assert.equal(quotaColor(110, theme), quotaColor(100, theme))

    assert.notEqual(quotaColor(20, theme), quotaColor(21, theme))

    assert.notEqual(quotaColor(34, theme), quotaColor(36, theme))

    for (const boundary of [15, 25, 30, 40]) {
      assert.equal(
        quotaColor(boundary - 0.001, theme),
        quotaColor(boundary, theme),
      )

      assert.equal(
        quotaColor(boundary + 0.001, theme),
        quotaColor(boundary, theme),
      )
    }
  }

  assert.equal(quotaColor(20, 'dark'), '#dc7349')

  assert.equal(quotaColor(35, 'dark'), '#cfca8b')

  assert.equal(quotaColor(61, 'dark'), themeValue('dark', '--quota-full'))

  assert.equal(quotaColor(83, 'dark'), themeValue('dark', '--quota-full'))

  assert.equal(quotaColor(Number.NaN), 'var(--neutral-aa)')

  assert.equal(quotaColor(Number.POSITIVE_INFINITY), 'var(--neutral-aa)')
})
