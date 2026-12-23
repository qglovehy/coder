import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  formatClock,
  formatLocalDateTime,
  formatQuotaReset,
  localTimeZoneLabel,
} from '../src/services/timeFormat'

test('提醒显示设备时区，App 缺少时区信息时显示本地时间', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Intl')!

  assert.equal(
    localTimeZoneLabel(),
    `${Intl.DateTimeFormat().resolvedOptions().timeZone} 时间`,
  )

  try {
    for (const value of [
      undefined,
      {},
      { DateTimeFormat: () => ({ resolvedOptions: () => ({}) }) },
      {
        DateTimeFormat: () => {
          throw new Error('时区不可用')
        },
      },
    ]) {
      Object.defineProperty(globalThis, 'Intl', { configurable: true, value })

      assert.equal(localTimeZoneLabel(), '本地时间')
    }
  } finally {
    Object.defineProperty(globalThis, 'Intl', original)
  }
})

test('App 没有 Intl 时仍能显示本地额度重置时间和更新时间', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Intl')
  const date = new Date(2026, 9, 2, 7, 5, 0)

  try {
    Object.defineProperty(globalThis, 'Intl', {
      configurable: true,
      value: undefined,
    })

    assert.equal(formatClock(date.getTime()), '07:05')

    assert.equal(formatQuotaReset(date.getTime() / 1000), '10/2 07:05')

    assert.equal(formatClock(new Date(2026, 9, 2, 0, 0).getTime()), '00:00')
  } finally {
    if (original) {
      Object.defineProperty(globalThis, 'Intl', original)
    }
  }
})

test('无效时间戳不导致额度组件抛出渲染异常', () => {
  for (const timestamp of [NaN, Infinity, -Infinity, Number.MAX_VALUE]) {
    assert.equal(formatClock(timestamp), '--')

    assert.equal(formatQuotaReset(timestamp), '--')

    assert.equal(formatLocalDateTime(timestamp), '--')
  }
})

test('小R日期在 App 忽略本地化格式参数时仍按本地时分显示', () => {
  const original = Date.prototype.toLocaleString

  Date.prototype.toLocaleString = Date.prototype.toString

  try {
    const timestamp = new Date(2026, 11, 19, 6, 53, 41).getTime()

    assert.equal(formatLocalDateTime(timestamp), '12/19 06:53')

    assert.equal(formatLocalDateTime(timestamp, true), '2026/12/19 06:53')

    assert.equal(
      formatLocalDateTime(new Date(2027, 0, 1, 0, 0).getTime()),
      '1/1 00:00',
    )
  } finally {
    Date.prototype.toLocaleString = original
  }
})
