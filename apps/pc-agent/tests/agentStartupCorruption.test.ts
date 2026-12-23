import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

for (const filename of [
  'resources.json',
  'conversations/4ecbd082-0830-2dca-fa74-887e1ffe6816.json',
]) {
  test('历史损坏时明确报告文件并退出释放端口：' + filename, async (context) => {
    const temporary = mkdtempSync(join(tmpdir(), 'coder-corrupt-startup-'))
    const configuration = join(temporary, 'private')
    const file = join(configuration, 'workspace', filename)
    const corrupted = Buffer.alloc(1024)

    mkdirSync(dirname(file), { recursive: true })

    writeFileSync(file, corrupted)
    const reservation = createServer()

    reservation.listen(0, '127.0.0.1')

    await once(reservation, 'listening')
    const port = (reservation.address() as { port: number }).port

    await new Promise<void>((done) => reservation.close(() => done()))
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'apps/pc-agent/src/main.ts'],
      {
        cwd: fileURLToPath(new URL('../../../', import.meta.url)),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          CODER_CONFIG_DIR: configuration,
          CODER_CODEX_HOME: join(temporary, 'codex'),
          CODER_DESKTOP_HOME: join(temporary, 'desktop'),
          CODER_HISTORY_SYNC_SECONDS: '0',
          AGENT_MANAGED_CHILD: '0',
          AGENT_MANAGED_CLIS: '0',
          AGENT_PORT: String(port),
          AGENT_TOKEN: 'corruption-test-only-token',
          CODEX_BIN: join(temporary, 'missing-cli.exe'),
          RELAY_URL: '',
          SMTP_HOST: '',
        },
      },
    )
    const exited = once(child, 'close')
    let diagnostics = ''

    child.stderr.setEncoding('utf8')

    child.stderr.on('data', (chunk: string) => {
      diagnostics += chunk
    })

    child.stdout.setEncoding('utf8')

    child.stdout.on('data', (chunk: string) => {
      diagnostics += chunk
    })

    context.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill()
      }

      await exited

      assert.equal(dirname(resolve(temporary)), resolve(tmpdir()))

      rmSync(temporary, { recursive: true, force: true, maxRetries: 5 })
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    let result: unknown[]

    try {
      result = await Promise.race([
        exited,
        new Promise<never>((_done, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error('历史损坏后代理仍占用端口，未退出：' + diagnostics),
              ),
            8000,
          )
        }),
      ])
    } finally {
      clearTimeout(timer)
    }

    assert.equal(result[0], 1)

    assert.ok(diagnostics.includes(file), diagnostics)

    assert.match(diagnostics, new RegExp('历史文件损坏'))

    assert.deepEqual(readFileSync(file), corrupted)
    const replacement = createServer()

    replacement.listen(port, '0.0.0.0')

    await once(replacement, 'listening')

    await new Promise<void>((done) => replacement.close(() => done()))
  })
}
