import { execFileSync } from 'node:child_process'
import { accessSync, cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import manifest from '../package.json' with { type: 'json' }

test('在仓库外仅用发布目录加载核心并解析 Vue 和源码入口', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'mixed-answer-'))

  t.after(() => rmSync(cwd, { recursive: true, force: true }))

  const target = join(cwd, 'node_modules', manifest.name)

  mkdirSync(target, { recursive: true })

  for (const file of ['package.json', ...manifest.files]) {
    cpSync(new URL('../' + file, import.meta.url), join(target, file), {
      recursive: true,
    })
  }

  const script = `
    import { accessSync } from 'node:fs'
    import { conversationAnswer } from '@coder/mixed-answer'
    import assert from 'node:assert/strict'
    assert.equal(conversationAnswer('hello').text, 'hello')
    for (const suffix of ['/vue', '/vue/host', '/vue/table', '/source']) {
      accessSync(new URL(import.meta.resolve('@coder/mixed-answer' + suffix)))
    }
  `

  accessSync(join(target, manifest.exports['.'].types))

  execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd })
})
