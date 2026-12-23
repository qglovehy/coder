import assert from 'node:assert/strict'
import test from 'node:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { bundleWindowsBootstrap } from '../windows-bootstrap.mjs'

for (const failure of ['', 'version', 'latest']) {
  test(
    'EXE 打包锁定官方 latest，内置原生 CLI 并校验版本：' + (failure || '成功'),
    async (context) => {
      const root = mkdtempSync(join(tmpdir(), 'coder-bootstrap-test-'))
      const payload = join(root, 'payload')
      const modules = join(payload, 'node_modules')
      const calls = []
      const progress = []
      const latest = '0.170.0'
      const codex = join(
        payload,
        'runtime/windows-clis/node_modules/@openai/codex/vendor/bin/codex.exe',
      )

      mkdirSync(payload, { recursive: true })

      writeFileSync(join(payload, 'package-lock.json'), '{}')

      context.after(() => {
        assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

        rmSync(root, { recursive: true, force: true })
      })
      const options = {
        onProgress: (message) => progress.push(message),
        execute: async (_program, args) => {
          calls.push(args)

          if (args.includes('ci')) {
            const protocol = join(payload, 'packages/protocol')

            mkdirSync(protocol, { recursive: true })

            mkdirSync(join(modules, '@coder'), { recursive: true })

            writeFileSync(
              join(protocol, 'package.json'),
              '{"name":"@coder/protocol"}',
            )

            symlinkSync(protocol, join(modules, '@coder/protocol'), 'junction')

            writeFileSync(join(modules, 'fixture.js'), 'export {}')
          }

          if (args.includes('view')) {
            return {
              stdout: JSON.stringify(failure === 'latest' ? 'invalid' : latest),
            }
          }

          if (args.includes('install')) {
            const deep = join(
              payload,
              'runtime/windows-clis/node_modules/@vegamo/deepcode-cli',
            )

            mkdirSync(dirname(codex), { recursive: true })

            mkdirSync(deep, { recursive: true })

            writeFileSync(codex, 'fixture native Codex')

            writeFileSync(join(deep, 'package.json'), '{"bin":"cli.js"}')

            writeFileSync(join(deep, 'cli.js'), 'export {}')
          }

          return {
            stdout: args.includes('-p')
              ? 'win32/x64/24.16.0\n'
              : 'codex-cli ' +
                (failure === 'version' ? '0.159.3' : latest) +
                '\n',
          }
        },
      }

      if (failure) {
        await assert.rejects(
          bundleWindowsBootstrap(payload, options),
          new RegExp('Codex CLI'),
        )

        assert.equal(
          existsSync(join(payload, 'runtime/windows-bootstrap.json')),
          false,
        )

        assert.equal(
          progress.some((message) => message.startsWith('已内置')),
          false,
        )

        return
      }

      await bundleWindowsBootstrap(payload, options)
      const manifest = JSON.parse(
        readFileSync(join(payload, 'runtime/windows-bootstrap.json'), 'utf8'),
      )

      assert.equal(manifest.codexVersion, latest)

      assert.deepEqual(progress, [
        '准备 Windows EXE 运行依赖…',
        '查询 Codex CLI 最新稳定版…',
        '下载并安装 Codex CLI ' + latest + '，准备内置 Windows EXE…',
        '校验包内 Codex CLI ' + latest + '…',
        '已内置 Codex CLI ' + latest + '，EXE 安装时无需下载 CLI',
      ])

      assert.ok(calls.some((args) => args.includes('@openai/codex@latest')))

      assert.ok(calls.some((args) => args.includes('@openai/codex@' + latest)))

      assert.equal(
        calls.some((args) => args.some((arg) => arg.includes('@vegamo/'))),
        false,
      )

      assert.equal(readFileSync(codex, 'utf8'), 'fixture native Codex')

      assert.equal(
        existsSync(join(payload, 'runtime/windows-dependencies.zip')),
        true,
      )

      assert.match(manifest.archiveSha256, new RegExp('^[0-9a-f]{64}$'))
    },
  )
}
