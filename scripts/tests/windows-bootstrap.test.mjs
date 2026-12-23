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

for (const scenario of ['latest-success', 'pinned', 'version', 'latest']) {
  test('EXE 打包内置原生 CLI 并校验目标版本：' + scenario, async (context) => {
    const root = mkdtempSync(join(tmpdir(), 'coder-bootstrap-test-'))
    const payload = join(root, 'payload')
    const modules = join(payload, 'node_modules')
    const calls = []
    const progress = []
    const pinned = scenario === 'pinned'
    const targetVersion = pinned ? '0.179.0' : '0.170.0'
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
      codexVersion: pinned ? targetVersion : undefined,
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
            stdout: JSON.stringify(
              scenario === 'latest' ? 'invalid' : targetVersion,
            ),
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
              (scenario === 'version' ? '0.159.3' : targetVersion) +
              '\n',
        }
      },
    }

    if (scenario === 'version' || scenario === 'latest') {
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

    assert.equal(manifest.codexVersion, targetVersion)

    assert.deepEqual(progress, [
      '准备 Windows EXE 运行依赖…',
      ...(pinned ? [] : ['查询 Codex CLI 最新稳定版…']),
      '下载并安装 Codex CLI ' + targetVersion + '，准备内置 Windows EXE…',
      '校验包内 Codex CLI ' + targetVersion + '…',
      '已内置 Codex CLI ' + targetVersion + '，EXE 安装时无需下载 CLI',
    ])

    assert.equal(
      calls.some((args) => args.includes('@openai/codex@latest')),
      !pinned,
    )

    assert.ok(
      calls.some((args) => args.includes('@openai/codex@' + targetVersion)),
    )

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
  })
}
