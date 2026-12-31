import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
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
  const isolated = filename.startsWith('conversations/')

  test('历史损坏时隔离会话或保护共享索引：' + filename, async (context) => {
    const temporary = mkdtempSync(join(tmpdir(), 'coder-corrupt-startup-'))
    const configuration = join(temporary, 'private')
    const file = join(configuration, 'workspace', filename)
    const corrupted =
      filename === 'resources.json' ? Buffer.alloc(1024) : Buffer.from('{broken')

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
    let poll: ReturnType<typeof setInterval> | undefined
    let result: unknown[]

    try {
      result = await Promise.race([
        exited,
        new Promise<unknown[]>((done) => {
          if (!isolated) return
          poll = setInterval(() => {
            if (diagnostics.includes('PC Agent ready:')) done(['ready'])
          }, 50)
        }),
        new Promise<never>((_done, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error('代理启动结果超时：' + diagnostics),
              ),
            15000,
          )
        }),
      ])
    } finally {
      clearTimeout(timer)
      clearInterval(poll)
    }

    if (isolated) {
      assert.equal(result[0], 'ready', diagnostics)
      const parent = dirname(file)
      const backup = readdirSync(parent).find((name) => name.includes('.json.corrupt-'))

      assert.ok(backup)
      assert.ok(diagnostics.includes(join(parent, backup)), diagnostics)
      assert.deepEqual(readFileSync(join(parent, backup)), corrupted)
      return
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
