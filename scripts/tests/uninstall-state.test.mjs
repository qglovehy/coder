import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { writeUninstallState } from '../uninstall-core.mjs'

test('卸载状态写入和替换遭遇瞬时占用时重试，保持完整状态', async () => {
  for (const lockedOperation of ['write', 'move']) {
    for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
      let attempts = 0
      const records = []
      const operations = {
        write: async (_path, value) => records.push(value),
        move: async () => {},
        wait: async () => {},
      }
      const operation = operations[lockedOperation]

      operations[lockedOperation] = async (...args) => {
        attempts += 1

        if (attempts < 3) {
          throw Object.assign(new Error('fixture sharing conflict'), { code })
        }

        return operation(...args)
      }

      await writeUninstallState(
        'fixture-state.json',
        { status: 'completed', detail: '卸载完成' },
        operations,
      )

      assert.equal(attempts, 3)

      assert.deepEqual(JSON.parse(records.at(-1)), {
        status: 'completed',
        detail: '卸载完成',
      })
    }
  }
})

test('状态持续占用时有限重试，其他写入错误立即报告', async () => {
  for (const code of ['EPERM', 'ENOSPC']) {
    let attempts = 0
    const failure = Object.assign(new Error('fixture write failed'), { code })

    await assert.rejects(
      writeUninstallState(
        'fixture-state.json',
        { status: 'removing' },
        {
          write: async () => {
            attempts += 1

            throw failure
          },
          wait: async () => {},
        },
      ),
      (error) => error === failure,
    )

    assert.equal(attempts, code === 'EPERM' ? 100 : 1)
  }
})

test(
  'Windows 实际文件共享锁释放后成功发布卸载结果',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'coder-uninstall-state-'))
    const target = join(directory, 'state.json')
    const ready = join(directory, 'ready')
    const script = join(directory, 'lock.ps1')
    let child

    try {
      await writeFile(target, '{"status":"removing"}')

      await writeFile(
        script,
        `param([string]$Target,[string]$Ready)
$ErrorActionPreference = 'Stop'
$stream = [IO.File]::Open($Target, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try {
    [IO.File]::WriteAllText($Ready, 'ready')
    Start-Sleep -Milliseconds 1000
} finally {
    $stream.Dispose()
}
`,
      )

      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-File', script, '-Target', target, '-Ready', ready],
        { windowsHide: true, stdio: 'ignore' },
      )
      const exited = once(child, 'exit')
      let locked = false

      for (let attempt = 0; attempt < 100; attempt++) {
        try {
          locked = (await readFile(ready, 'utf8')) === 'ready'
        } catch (error) {
          if (error.code !== 'ENOENT') {
            throw error
          }
        }

        if (locked) {
          break
        }

        await setTimeout(20)
      }

      assert.ok(locked, 'The fixture must hold an actual Windows file lock')
      let replacements = 0

      await writeUninstallState(
        target,
        { status: 'completed' },
        {
          move: async (...args) => {
            replacements += 1

            return rename(...args)
          },
        },
      )

      assert.ok(
        replacements > 1,
        'The Windows sharing conflict must be exercised',
      )

      assert.deepEqual(JSON.parse(await readFile(target, 'utf8')), {
        status: 'completed',
      })

      assert.equal((await exited)[0], 0)
    } finally {
      if (child && child.exitCode === null) {
        const exited = once(child, 'exit')

        child.kill()

        await exited
      }

      await rm(directory, { recursive: true, force: true })
    }
  },
)
