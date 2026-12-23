import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import test from 'node:test'
import { createLogger, errorDetails } from '../src/logger.mjs'

const secret = 'test-only-crash-secret-01234567890123456789'

test('普通日志不输出，崩溃原因链、循环原因和包含转义字符的口令安全记录', () => {
  const lines = []
  const escapedSecret = 'secret-with-"quote\\slash-and-换行\n'
  const log = createLogger({
    secrets: [secret, escapedSecret],
    write: (_level, line) => lines.push(line),
  })
  const cause = new Error('原始原因 ' + secret)
  const error = new Error('外层异常 ' + escapedSecret, { cause })

  cause.cause = error

  log('info', 'server_ready')

  assert.equal(lines.length, 0)

  log('fatal', 'uncaught_exception', errorDetails(error))
  const record = JSON.parse(lines[0])

  assert.match(record.stack, new RegExp('外层异常'))

  assert.match(record.cause.stack, new RegExp('原始原因'))

  assert.match(record.cause.cause.message, new RegExp('循环'))

  assert.equal(lines[0].includes(secret), false)

  assert.equal(record.message.includes(escapedSecret), false)

  assert.match(record.message, new RegExp('\\[REDACTED\\]'))

  assert.equal(Number.isFinite(Date.parse(record.time)), true)

  const short = createLogger({
    secrets: ['1'],
    write: (_level, line) => lines.push(line),
  })

  short('fatal', 'startup_failed', { pid: 1, message: '错误配置 1' })
  const invalidConfiguration = JSON.parse(lines[1])

  assert.equal(invalidConfiguration.pid, 1)

  assert.equal(Number.isFinite(Date.parse(invalidConfiguration.time)), true)

  assert.equal(invalidConfiguration.message.includes('1'), false)
})

/** 启动独立测试进程，确认崩溃在退出前完整写出日志，不遗留监听服务。
 * @param scenario 崩溃类型或正常关闭。
 */
async function runProcess(scenario) {
  const reservation = createServer()

  reservation.listen(0, '127.0.0.1')

  await once(reservation, 'listening')
  const port = reservation.address().port

  await new Promise((resolve) => reservation.close(resolve))
  const entry = new URL('../src/main.mjs', import.meta.url).href
  const action =
    scenario === 'shutdown'
      ? "process.emit('SIGTERM')"
      : scenario === 'rejection'
        ? "Promise.reject(new Error('rejected', { cause: new Error(process.env.RELAY_SECRET) }))"
        : "setImmediate(() => { throw new Error('crashed', { cause: new Error(process.env.RELAY_SECRET) }) })"
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      'await import(' + JSON.stringify(entry) + '); ' + action,
    ],
    {
      env: {
        ...process.env,
        NODE_OPTIONS: '',
        RELAY_SECRET: secret,
        RELAY_HOST: '127.0.0.1',
        RELAY_PORT: scenario === 'startup' ? 'invalid-port' : String(port),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    },
  )
  let output = ''
  let errors = ''

  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    output += chunk
  })

  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    errors += chunk
  })
  const [code] = await once(child, 'close')

  return { code, output, errors }
}

for (const [scenario, event] of [
  ['startup', 'startup_failed'],
  ['exception', 'uncaught_exception'],
  ['rejection', 'unhandled_rejection'],
]) {
  test(
    '真实进程记录 ' + event + ' 并以失败状态退出供守护器重启',
    { timeout: 8000 },
    async () => {
      const result = await runProcess(scenario)

      assert.equal(result.code, 1)

      assert.equal(result.output, '')

      assert.equal(result.errors.includes(secret), false)
      const record = JSON.parse(result.errors.trim())

      assert.equal(record.event, event)

      assert.equal(record.level, 'fatal')

      assert.equal(record.node, process.version)

      assert.equal(typeof record.pid, 'number')

      assert.equal(typeof record.uptimeSeconds, 'number')

      assert.equal(typeof record.memoryBytes.rss, 'number')

      assert.match(record.stack, new RegExp('Error'))

      if (scenario !== 'startup') {
        assert.match(record.cause.message, new RegExp('\\[REDACTED\\]'))

        assert.equal(record.relay.connections, 0)
      }
    },
  )
}

test('真实服务正常启动与关闭均无业务日志', { timeout: 8000 }, async () => {
  const result = await runProcess('shutdown')

  assert.equal(result.code, 0)

  assert.equal(result.output, '')

  assert.equal(result.errors, '')
})
