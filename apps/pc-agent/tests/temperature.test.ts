import assert from 'node:assert/strict'
import test from 'node:test'
import type { RemoteTemperature } from '@coder/protocol/remote'
import {
  HighTemperatureReminder,
  TEMPERATURE_REFRESH_INTERVAL,
  TEMPERATURE_REPEAT_INTERVAL,
  temperatureNotice,
  temperatureAlertLevel,
} from '@coder/protocol/temperatureReminders'
import {
  ComputerTemperature,
  normalizeWindowsTemperature,
  temperaturePolicy,
  parseNvidiaTemperature,
  readComputerTemperature,
} from '../src/services/ComputerTemperature'
import { TemperatureMail } from '../src/services/TemperatureMail'

/** 构造当前时间的 CPU 温度快照。
 * @param value 实际摄氏温度。
 * @param updatedAt 当前采样时间。
 */
function sample(value = 90, updatedAt = Date.now()) {
  return normalizeWindowsTemperature(
    [
      {
        source: 'libre-hardware-monitor',
        id: '/intelcpu/0/temperature/0',
        parent: '/intelcpu/0',
        name: 'CPU Package',
        value,
      },
    ],
    undefined,
    updatedAt,
  )
}

test('ACPI 十分之一开尔文正确转换，明确标为系统热区，空值与异常读数不伪造温度', () => {
  const zone = {
    source: 'acpi',
    id: 'TZ01',
    name: 'TZ01',
    parent: '',
    value: 3192,
  }

  assert.equal(normalizeWindowsTemperature([zone]).celsius, 46.1)

  assert.equal(
    normalizeWindowsTemperature([zone]).sensors[0].kind,
    'thermal-zone',
  )

  assert.equal(normalizeWindowsTemperature([zone]).sensors[0].label, '系统热区')

  for (const value of [null, Number.NaN, -1, 0, 2731, 99999]) {
    const unknown = normalizeWindowsTemperature([{ ...zone, value }])

    assert.equal(unknown.status, 'unavailable')

    assert.equal(unknown.celsius, null)

    assert.deepEqual(unknown.sensors, [])
  }
})

test('优先真实 CPU/GPU 核心温度，排除 GPU 热点、显存和主板读数；监控器无效时回退 ACPI', () => {
  const source = 'libre-hardware-monitor'
  const cpu = {
    source,
    id: 'cpu',
    parent: '/intelcpu/0',
    name: 'CPU Package',
    value: 61,
  }
  const gpu = {
    source,
    id: 'gpu',
    parent: '/gpu-nvidia/0',
    name: 'GPU Core',
    value: 70,
  }
  const zone = {
    source: 'acpi',
    id: 'zone',
    parent: '',
    name: 'zone',
    value: 3500,
  }
  const value = normalizeWindowsTemperature([
    cpu,
    gpu,
    { ...gpu, id: 'hotspot', name: 'GPU Hot Spot', value: 100 },
    { ...gpu, id: 'memory', name: 'GPU Memory Junction', value: 105 },
    { ...cpu, id: 'board', parent: '/lpc/0', value: 95 },
    zone,
  ])

  assert.equal(value.source, source)

  assert.equal(value.celsius, 70)

  assert.equal(value.sensors.length, 2)

  assert.equal(value.thermalZones?.[0].celsius, 76.9)

  assert.equal(value.thermalZones?.[0].source, 'acpi')

  assert.equal(
    normalizeWindowsTemperature([{ ...cpu, value: null }, zone]).source,
    'acpi',
  )

  assert.equal(
    normalizeWindowsTemperature([{ ...cpu, source: 'open-hardware-monitor' }])
      .source,
    'open-hardware-monitor',
  )
})

test('已安装的 NVIDIA 驱动提供显卡核心温度，优先于 ACPI，异常读数回退热区', () => {
  const sensors = parseNvidiaTemperature(
    [
      'GPU-first, NVIDIA GeForce RTX 4070 SUPER, 50',
      'GPU-second, NVIDIA GPU, secondary, 62',
      'GPU-unsupported, NVIDIA GPU, [N/A]',
      'GPU-invalid, NVIDIA GPU, 999',
      'GPU-zero, NVIDIA GPU, 0',
      '',
    ].join('\r\n'),
  )

  assert.equal(sensors.length, 2)

  assert.equal(sensors[1].name, 'NVIDIA GPU, secondary')
  const zone = {
    source: 'acpi',
    id: 'zone',
    parent: '',
    name: 'zone',
    value: 3132,
  }
  const result = normalizeWindowsTemperature([zone, ...sensors])

  assert.equal(result.source, 'nvidia-smi')

  assert.equal(result.celsius, 62)

  assert.equal(result.sensors[0].kind, 'gpu')

  assert.equal(result.sensors[0].label, 'NVIDIA GeForce RTX 4070 SUPER')

  assert.equal(result.thermalZones?.[0].celsius, 40.1)

  assert.equal(result.thermalZones?.[0].kind, 'thermal-zone')

  assert.equal(
    normalizeWindowsTemperature([
      zone,
      ...parseNvidiaTemperature('GPU-first, NVIDIA GPU, N/A'),
    ]).source,
    'acpi',
  )

  assert.equal(
    normalizeWindowsTemperature([
      ...sensors,
      {
        source: 'libre-hardware-monitor',
        id: 'cpu',
        parent: '/amdcpu/0',
        name: 'CPU Package',
        value: 80,
      },
    ]).source,
    'libre-hardware-monitor',
  )
})

test('CPU 与显卡分别选择可用来源，混合来源不丢失温度，最高温用于提醒', () => {
  const cpu = {
    source: 'libre-hardware-monitor',
    id: 'cpu',
    parent: '/amdcpu/0',
    name: 'CPU Package',
    value: 61,
  }
  const nvidia = parseNvidiaTemperature('GPU-first, RTX 4070 SUPER, 72')
  const result = normalizeWindowsTemperature([
    cpu,
    { ...cpu, source: 'open-hardware-monitor', value: 63 },
    ...nvidia,
  ])

  assert.equal(result.celsius, 72)

  assert.equal(result.source, 'nvidia-smi')

  assert.deepEqual(
    result.sensors.map(({ kind, celsius, source }) => ({
      kind,
      celsius,
      source,
    })),
    [
      { kind: 'cpu', celsius: 61, source: 'libre-hardware-monitor' },
      { kind: 'gpu', celsius: 72, source: 'nvidia-smi' },
    ],
  )

  const gpuFromMonitor = normalizeWindowsTemperature([
    cpu,
    {
      source: 'open-hardware-monitor',
      id: 'gpu',
      parent: '/gpu-nvidia/0',
      name: 'GPU Core',
      value: 70,
    },
    ...nvidia,
  ])

  assert.equal(gpuFromMonitor.sensors.length, 2)

  assert.equal(gpuFromMonitor.source, 'open-hardware-monitor')

  assert.equal(gpuFromMonitor.celsius, 70)

  assert.equal(
    normalizeWindowsTemperature([{ ...cpu, value: null }, ...nvidia]).sensors
      .length,
    1,
  )
})

test(
  'Windows 温度采集区分拒绝访问与无传感器，其他来源可用时继续显示真实温度',
  {
    skip: process.platform !== 'win32',
  },
  async (context) => {
    context.mock.method(console, 'warn', () => {})

    for (const scenario of [
      { denied: true, nvidia: '', expected: 'error' },
      { denied: false, nvidia: 'permission-stdout', expected: 'error' },
      { denied: false, nvidia: 'permission-stderr', expected: 'error' },
      { denied: false, nvidia: '', expected: 'unavailable' },
      {
        denied: true,
        nvidia: 'GPU-first, RTX 4070 SUPER, 51',
        expected: 'available',
      },
    ]) {
      const snapshot = await readComputerTemperature(
        temperaturePolicy({}),
        async (executable) => {
          if (executable === 'nvidia-smi.exe') {
            if (scenario.nvidia.startsWith('permission-')) {
              throw Object.assign(new Error('Command failed'), {
                stdout:
                  scenario.nvidia === 'permission-stdout'
                    ? 'NVIDIA-SMI has failed because you do not have sufficient permissions. Please try running as an administrator.'
                    : '',
                stderr:
                  scenario.nvidia === 'permission-stderr'
                    ? 'Access is denied.'
                    : '',
              })
            }

            return { stdout: scenario.nvidia, stderr: '' }
          }

          return {
            stdout: JSON.stringify({
              samples: [],
              failures: [
                {
                  source: 'acpi',
                  message: '系统查询失败',
                  permissionDenied: scenario.denied,
                },
              ],
            }),
            stderr: '',
          }
        },
      )

      assert.equal(snapshot.status, scenario.expected)

      if (scenario.expected === 'error') {
        assert.match(
          snapshot.reason || '',
          new RegExp('Windows 拒绝读取温度.*运行权限'),
        )

        assert.equal(snapshot.celsius, null)
      } else {
        assert.equal(snapshot.reason, undefined)

        assert.equal(
          snapshot.celsius,
          scenario.expected === 'available' ? 51 : null,
        )
      }
    }
  },
)

test('阈值可配置，空配置使用 60/55；非法及无回差配置拒绝启动', () => {
  assert.deepEqual(temperaturePolicy({}), {
    alertCelsius: 60,
    recoveryCelsius: 55,
  })

  assert.deepEqual(temperaturePolicy({ COMPUTER_TEMPERATURE_ALERT_C: '80' }), {
    alertCelsius: 80,
    recoveryCelsius: 75,
  })

  for (const environment of [
    { COMPUTER_TEMPERATURE_ALERT_C: 'NaN' },
    { COMPUTER_TEMPERATURE_ALERT_C: '0' },
    { COMPUTER_TEMPERATURE_RECOVERY_C: '90' },
    { COMPUTER_TEMPERATURE_RECOVERY_C: '-1' },
  ]) {
    assert.throws(() => temperaturePolicy(environment), new RegExp('配置无效'))
  }
})

test('60/70/80/90 四档边界准确，60°C 仅给出关注提醒', () => {
  for (const [celsius, level] of [
    [59.9, 0],
    [60, 1],
    [69.9, 1],
    [70, 2],
    [79.9, 2],
    [80, 3],
    [89.9, 3],
    [90, 4],
  ]) {
    assert.equal(temperatureAlertLevel(celsius), level)
  }

  assert.equal(temperatureNotice(sample(60)).title, '电脑温度提醒')

  assert.match(temperatureNotice(sample(60)).content, new RegExp('关注阈值'))

  assert.doesNotMatch(
    temperatureNotice(sample(60)).content,
    new RegExp('暂停高负载'),
  )
})

test('逐档升级但降级波动不重发；未知、过期及来源丢失不能假装降温', () => {
  const reminder = new HighTemperatureReminder()
  const now = Date.now()

  assert.equal(reminder.shouldNotify(sample(59, now)), false)

  assert.equal(reminder.shouldNotify(sample(60, now), false), false)

  assert.equal(reminder.shouldNotify(sample(60, now)), true)

  assert.equal(reminder.shouldNotify(sample(59, now)), false)

  assert.equal(reminder.shouldNotify(sample(60, now)), false)

  assert.equal(reminder.shouldNotify(sample(70, now)), true)

  assert.equal(reminder.shouldNotify(sample(80, now)), true)

  assert.equal(reminder.shouldNotify(sample(90, now)), true)

  assert.equal(reminder.shouldNotify(sample(89, now)), false)

  assert.equal(
    reminder.shouldNotify({
      ...sample(40, now),
      status: 'error',
      sensors: [],
      celsius: null,
    }),
    false,
  )

  assert.equal(
    reminder.shouldNotify(
      normalizeWindowsTemperature(
        [{ source: 'acpi', id: 'zone', parent: '', name: 'zone', value: 3100 }],
        undefined,
        now,
      ),
    ),
    false,
  )

  assert.equal(reminder.shouldNotify(sample(60, now - 61_000)), false)

  assert.equal(reminder.shouldNotify(sample(95, now)), false)

  assert.equal(reminder.shouldNotify(sample(55, now)), false)

  assert.equal(reminder.shouldNotify(sample(90, now)), true)
})

test('多个高温传感器必须都确认降温，最高温度切换不重复提醒', () => {
  const reminder = new HighTemperatureReminder()
  const base = sample()
  const cpu = base.sensors[0]
  const gpu = {
    id: 'libre-hardware-monitor:gpu',
    label: 'GPU Core',
    kind: 'gpu' as const,
    celsius: 95,
  }

  assert.equal(
    reminder.shouldNotify({ ...base, celsius: 95, sensors: [cpu, gpu] }),
    true,
  )

  assert.equal(
    reminder.shouldNotify({
      ...base,
      celsius: 95,
      sensors: [{ ...cpu, celsius: 80 }, gpu],
    }),
    false,
  )

  assert.equal(
    reminder.shouldNotify({
      ...base,
      celsius: 60,
      sensors: [{ ...cpu, celsius: 80 }],
    }),
    false,
  )

  assert.equal(
    reminder.shouldNotify({
      ...base,
      celsius: 80,
      sensors: [
        { ...cpu, celsius: 55 },
        { ...gpu, celsius: 55 },
      ],
    }),
    false,
  )

  assert.equal(reminder.shouldNotify(sample()), true)
})

test('20 秒轮询合并并发，失败清空旧温度，下一次恢复，停止后不再推送', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1000 })
  let reads = 0
  const published: RemoteTemperature[] = []
  const temperature = new ComputerTemperature(
    (value) => published.push(value),
    async () => {
      reads++

      if (reads === 2) {
        throw new Error('测试系统查询失败')
      }

      return sample(46)
    },
    temperaturePolicy({}),
  )

  context.after(() => temperature.stop())

  temperature.start()
  const first = temperature.read()

  assert.equal(first, temperature.read())

  assert.equal((await first).celsius, 46)

  assert.equal(reads, 1)

  context.mock.timers.tick(TEMPERATURE_REFRESH_INTERVAL)

  assert.equal((await temperature.read()).celsius, null)

  assert.equal((await temperature.read()).status, 'error')

  context.mock.timers.tick(TEMPERATURE_REFRESH_INTERVAL)

  assert.equal((await temperature.read()).celsius, 46)

  assert.equal(published.length, 3)

  temperature.stop()

  context.mock.timers.tick(TEMPERATURE_REFRESH_INTERVAL)

  assert.equal(reads, 3)

  await temperature.read(true)

  assert.equal(published.length, 3)
})

/** 构造真实系统热区的温度快照，用于独立的邮件策略。
 * @param value 系统热区摄氏温度。
 * @param updatedAt 本次采样时间。
 */
function systemSample(value = 80, updatedAt = Date.now()) {
  return normalizeWindowsTemperature(
    [
      {
        source: 'acpi',
        id: 'zone',
        parent: '',
        name: 'zone',
        value: (value + 273.15) * 10,
      },
    ],
    undefined,
    updatedAt,
  )
}

test('电脑温度邮件从 50°C 开始，50/60/70/80 分档升级，沿用现有收信地址', async () => {
  const sent: { subject: string; to: string; text: string }[] = []
  const mail = new TemperatureMail(
    async (content) => {
      sent.push(content)
    },
    () => 'test@example.com',
  )

  await mail.observe(systemSample(49.9))

  assert.equal(sent.length, 0)

  await mail.observe(systemSample(50))

  await mail.observe(systemSample(60))

  await mail.observe(systemSample(70))

  await mail.observe(systemSample(80))

  await mail.observe(systemSample(85))

  await mail.observe(systemSample(76))

  assert.equal(sent.length, 4)

  assert.match(sent[0].subject, new RegExp('电脑温度提醒'))

  assert.match(sent[1].subject, new RegExp('温度偏高'))

  assert.match(sent[2].subject, new RegExp('高温提醒'))

  assert.match(sent[3].subject, new RegExp('高温警告'))

  assert.match(sent[3].text, new RegExp('暂停高负载'))

  assert.equal(sent[0].to, 'test@example.com')

  assert.match(sent[0].text, new RegExp('系统热区.*50°C'))

  await mail.observe(systemSample(45.1))

  await mail.observe(systemSample(80))

  assert.equal(sent.length, 4)

  await mail.observe(systemSample(45))

  await mail.observe(systemSample(80))

  assert.equal(sent.length, 5)
})

test('显卡或 CPU 高温不发送电脑温度邮件，系统温度缺失、失效和过期都不发', async () => {
  const sent: { text: string }[] = []
  const mail = new TemperatureMail(
    async (content) => {
      sent.push(content)
    },
    () => 'test@example.com',
  )
  const gpu = normalizeWindowsTemperature(
    parseNvidiaTemperature('GPU-first, RTX 4070 SUPER, 100'),
  )

  await mail.observe(gpu)

  await mail.observe(sample(100))

  await mail.observe({ ...gpu, thermalZones: systemSample(40.1).thermalZones })

  await mail.observe({ ...gpu, thermalZones: [] })

  await mail.observe({ ...systemSample(80), status: 'error' })

  await mail.observe({ ...systemSample(80), status: 'unsupported' })

  await mail.observe(systemSample(80, Date.now() - 61_000))

  await mail.observe({
    ...gpu,
    thermalZones: [{ ...systemSample().sensors[0], celsius: Number.NaN }],
  })

  assert.equal(sent.length, 0)

  await mail.observe({ ...gpu, thermalZones: systemSample(50).thermalZones })

  assert.equal(sent.length, 1)

  assert.match(sent[0].text, new RegExp('系统热区.*50°C'))

  assert.doesNotMatch(sent[0].text, new RegExp('RTX|100°C'))

  await mail.observe({ ...gpu, thermalZones: [] })

  await mail.observe({ ...gpu, thermalZones: systemSample(50).thermalZones })

  assert.equal(sent.length, 1)
})

test('系统热区持续达到 80°C 时邮件有限补发，每周期最多五封', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const sent: { text: string }[] = []
  const mail = new TemperatureMail(
    async (content) => {
      sent.push(content)
    },
    () => 'test@example.com',
  )

  for (const value of [50, 60, 70, 80]) {
    await mail.observe(systemSample(value))
  }

  assert.equal(sent.length, 4)

  for (let repeat = 1; repeat <= 3; repeat++) {
    context.mock.timers.tick(TEMPERATURE_REPEAT_INTERVAL)

    await mail.observe(systemSample(80))

    assert.equal(sent.length, 5)
  }
})

test('四档邮件后持续警告只补发一次，每个周期仍最多五次，App 不重复弹同档', () => {
  const now = Date.now()
  const mail = new HighTemperatureReminder()

  assert.equal(mail.shouldNotify(sample(60, now), true, now, true), true)

  assert.equal(mail.shouldNotify(sample(70, now), true, now, true), true)

  assert.equal(mail.shouldNotify(sample(80, now), true, now, true), true)

  assert.equal(mail.shouldNotify(sample(90, now), true, now, true), true)

  assert.equal(
    mail.shouldNotify(
      sample(90, now + TEMPERATURE_REPEAT_INTERVAL - 1),
      true,
      now + TEMPERATURE_REPEAT_INTERVAL - 1,
      true,
    ),
    false,
  )

  for (let repeat = 1; repeat <= 4; repeat++) {
    const time = now + repeat * TEMPERATURE_REPEAT_INTERVAL

    assert.equal(
      mail.shouldNotify(sample(95, time), true, time, true),
      repeat <= 1,
    )
  }

  const app = new HighTemperatureReminder()

  assert.equal(app.shouldNotify(sample(90, now), true, now), true)

  assert.equal(
    app.shouldNotify(
      sample(95, now + TEMPERATURE_REPEAT_INTERVAL),
      true,
      now + TEMPERATURE_REPEAT_INTERVAL,
    ),
    false,
  )

  assert.equal(temperatureNotice(sample(70)).title, '电脑温度偏高')

  assert.equal(temperatureNotice(sample(80)).title, '电脑高温提醒')

  assert.equal(temperatureNotice(sample(90)).title, '电脑高温警告')
})

test('直接进入 90°C 只提醒最高档且最多补发两次，80°C 持续不补发', () => {
  const now = Date.now()
  const critical = new HighTemperatureReminder()
  const high = new HighTemperatureReminder()

  assert.equal(critical.shouldNotify(sample(90, now), true, now, true), true)

  assert.equal(high.shouldNotify(sample(80, now), true, now, true), true)

  for (let repeat = 1; repeat <= 3; repeat++) {
    const time = now + repeat * TEMPERATURE_REPEAT_INTERVAL

    assert.equal(
      critical.shouldNotify(sample(90, time), true, time, true),
      repeat <= 2,
    )

    assert.equal(high.shouldNotify(sample(80, time), true, time, true), false)
  }
})

test('升级邮件失败仅撤销失败档位，已成功的低档不重发，降温后旧失败不污染新周期', () => {
  const reminder = new HighTemperatureReminder()

  assert.equal(reminder.shouldNotify(sample(70)), true)

  assert.equal(reminder.shouldNotify(sample(80)), true)

  reminder.retry()

  assert.equal(reminder.shouldNotify(sample(70)), false)

  assert.equal(reminder.shouldNotify(sample(80)), true)

  reminder.shouldNotify(sample(55), false)

  reminder.retry()

  assert.equal(reminder.shouldNotify(sample(70)), true)
})

test('邮件未配置不消耗机会，发送期间去重，失败下一次重试，ACPI 邮件不冒称 CPU 温度', async () => {
  let to = ''
  let calls = 0
  let rejectSend!: (error: Error) => void
  const mail = new TemperatureMail(
    () => {
      calls++

      return calls === 1
        ? new Promise((_, reject) => {
            rejectSend = reject
          })
        : Promise.resolve()
    },
    () => to,
  )

  await mail.observe(systemSample())

  assert.equal(calls, 0)

  to = 'test@example.com'
  const first = mail.observe(systemSample())
  const rejected = assert.rejects(first, new RegExp('SMTP'))

  await mail.observe(systemSample())

  assert.equal(calls, 1)

  rejectSend(new Error('SMTP test failure'))

  await rejected

  await mail.observe(systemSample())

  assert.equal(calls, 2)
  let text = ''
  const zoneMail = new TemperatureMail(
    async (content) => {
      text = content.text
    },
    () => to,
  )

  await zoneMail.observe(
    normalizeWindowsTemperature([
      { source: 'acpi', id: 'zone', parent: '', name: 'zone', value: 3700 },
    ]),
  )

  assert.match(text, new RegExp('系统热区'))

  assert.match(text, new RegExp('不代表 CPU 核心温度'))
})
