import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { build } from 'vite'
import { startupDiagnosticsPlugin } from '../startupDiagnosticsPlugin'

test('App 启动入口报告初始化异常，并保留原始异常和其他平台的行为', async () => {
  const id = '\0startup-fixture'
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'startup-fixture',
        resolveId: (source) => (source === 'startup-fixture' ? id : null),
        load: (source) =>
          source === id
            ? 'if (initialize()) { throw new TypeError("启动模块初始化失败") }'
            : null,
      },
      startupDiagnosticsPlugin(),
    ],
    build: {
      write: false,
      minify: false,
      rollupOptions: {
        input: 'startup-fixture',
        output: { entryFileNames: 'app-service.js', format: 'iife' },
      },
    },
  })

  assert.ok(!Array.isArray(result) && 'output' in result)
  const service = result.output.find(({ fileName }) => fileName === 'app-service.js')

  assert.ok(service?.type === 'chunk')

  for (const [os, fails, bridgeFails, expectedReports] of [
    ['Android', false, false, 0],
    ['Android', true, false, 1],
    ['Android', true, true, 1],
    ['iOS', true, false, 0],
  ] as const) {
    const reports: string[][] = []
    const globals = {
      initialize: () => fails,
      plus: {
        os: { name: os },
        android: {
          invoke: (...args: string[]) => {
            reports.push(args)

            if (bridgeFails) {
              throw new Error('当前基座没有诊断页')
            }
          },
        },
      },
    }

    if (fails) {
      assert.throws(() => runInNewContext(service.code, globals), {
        name: 'TypeError',
        message: '启动模块初始化失败',
      })
    } else {
      assert.doesNotThrow(() => runInNewContext(service.code, globals))
    }

    assert.equal(reports.length, expectedReports)

    if (expectedReports) {
      assert.equal(reports[0][0], 'com.coder.nativebridge.StartupDiagnosticsActivity')

      assert.equal(reports[0][1], 'reportFatal')

      assert.match(reports[0][2], new RegExp('TypeError: 启动模块初始化失败'))
    }
  }
})
