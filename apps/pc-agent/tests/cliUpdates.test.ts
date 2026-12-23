import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { CliUpdates, newerCliVersion } from '../src/services/CliUpdates'
import { ApiConnections } from '../src/api/ApiConnections'
import { ApiConnectionStore } from '../src/api/ApiConnectionStore'

test('CLI 稳定版本按数字比较，不把 1.10 排在 1.9 前面', () => {
  assert.equal(newerCliVersion('1.10.0', '1.9.9'), true)

  assert.equal(newerCliVersion('1.10.0', '1.10.0'), false)

  assert.equal(newerCliVersion('1.9.0', '1.10.0'), false)
})

test('新安装的 Deep Code 从设置下载，验证成功后才出现接入入口', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-deepcode-download-'))
  const file = join(directory, 'agent.deepseek.env')

  context.after(() => rmSync(directory, { recursive: true, force: true }))

  writeFileSync(
    file,
    'DEEPCODE_BIN=' + JSON.stringify(join(directory, 'missing.mjs')) + '\n',
  )
  const calls: string[][] = []
  const updates = new CliUpdates(
    directory,
    async (_binary, args) => {
      calls.push(args)

      if (args.includes('install')) {
        const prefix = args[args.indexOf('--prefix') + 1]
        const root = join(prefix, 'node_modules/@vegamo/deepcode-cli')

        mkdirSync(root, { recursive: true })

        writeFileSync(join(root, 'package.json'), '{"bin":"cli.js"}')

        writeFileSync(join(root, 'cli.js'), 'fixture-only')
      }

      return 'Deep Code 1.2.3'
    },
    async () => '1.2.3',
  )

  await updates.check('deepseek')
  const status = () =>
    updates.status().find((state) => state.provider === 'deepseek')!

  assert.equal(status().installed, false)

  assert.equal(status().installable, true)

  assert.equal(updates.hasProgram('deepseek'), false)

  assert.deepEqual(calls, [])

  updates.update('deepseek')

  for (let attempt = 0; attempt < 30 && status().updating; attempt++) {
    await new Promise<void>((ready) => setImmediate(ready))
  }

  assert.equal(status().error, '')

  assert.equal(status().installed, true)

  assert.equal(updates.hasProgram('deepseek'), true)

  assert.match(
    readFileSync(file, 'utf8'),
    new RegExp('tools\\/cli-versions\\/deepseek'),
  )
})

test('已下载并写入电脑配置的 Deep Code 能直接用于新的 API Key', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-deepcode-api-'))
  const binary = join(directory, 'deepcode-cli.mjs')
  const config = join(directory, 'agent.deepseek.env')

  context.after(() => rmSync(directory, { recursive: true, force: true }))

  writeFileSync(binary, 'fixture-only')

  writeFileSync(config, 'DEEPCODE_BIN=' + JSON.stringify(binary) + '\n')

  const api = new ApiConnections(
    { CODER_CONFIG_DIR: directory, PATH: '' },
    'fixture-token',
    8787,
    new ApiConnectionStore(join(directory, 'api-connections.json')),
  )

  try {
    const result = await api.save({
      revision: api.store.list().revision,
      name: 'Deep Code Key',
      apiKey: 'fixture-secret',
      type: 'deepseek',
      baseUrl: 'https://example.com/v1',
      model: 'deepseek-chat',
    })

    assert.equal(result.connections[0].keyConfigured, true)

    assert.equal(result.connections[0].type, 'deepseek')

    assert.equal(api.store.get(result.connections[0].id).apiKey, 'fixture-secret')
  } finally {
    api.close()

    await api.waitForExit()
  }
})

for (const provider of ['codex', 'deepseek'] as const) {
  for (const fail of [false, true]) {
    test(
      provider +
        ' 更新验证' +
        (fail ? '失败保留旧配置' : '成功原子切换配置且不改账号'),
      async (context) => {
        const directory = mkdtempSync(join(tmpdir(), 'coder-cli-updates-'))

        context.after(() => {
          assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

          rmSync(directory, { recursive: true, force: true })
        })
        const oldCodex = join(directory, 'old-codex.exe')
        const oldDeepCode = join(directory, 'old-deepcode.mjs')

        writeFileSync(oldDeepCode, 'fixture-only')

        writeFileSync(
          join(directory, 'agent.deepseek.env'),
          'DEEPCODE_BIN=' +
            JSON.stringify(oldDeepCode.replaceAll('\\', '/')) +
            '\n',
        )

        writeFileSync(oldCodex, 'fixture-only')

        const oldGrok = join(directory, 'old-grok.exe')

        writeFileSync(oldGrok, 'fixture-only')

        writeFileSync(
          join(directory, 'agent.grok.env'),
          'GROK_BIN=' + JSON.stringify(oldGrok.replaceAll('\\', '/')) + '\n',
        )

        writeFileSync(
          join(directory, 'agent.env'),
          'CODEX_BIN=' +
            JSON.stringify(oldCodex.replaceAll('\\', '/')) +
            '\nAGENT_TOKEN=fixture-only-token\n',
        )

        const config = join(
          directory,
          provider === 'codex' ? 'agent.env' : 'agent.' + provider + '.env',
        )
        const original = readFileSync(config, 'utf8')
        const commands: string[][] = []
        const updates = new CliUpdates(
          directory,
          async (binary, args) => {
            commands.push([binary, ...args])

            if (args.includes('install')) {
              const prefix = args[args.indexOf('--prefix') + 1]
              const native =
                provider === 'codex'
                  ? join(
                      prefix,
                      'node_modules/@openai/codex-native/vendor',
                      process.platform === 'win32' ? 'codex.exe' : 'codex',
                    )
                  : join(prefix, 'node_modules/@vegamo/deepcode-cli/cli.js')

              mkdirSync(dirname(native), { recursive: true })

              writeFileSync(native, 'fixture-only')

              if (provider === 'deepseek') {
                writeFileSync(
                  join(
                    prefix,
                    'node_modules/@vegamo/deepcode-cli/package.json',
                  ),
                  JSON.stringify({ bin: { deepcode: 'cli.js' } }),
                )
              }

              return ''
            }

            return binary.includes('cli-versions') ||
              args.some((argument) => argument.includes('cli-versions'))
              ? fail
                ? 'CLI 1.8.0'
                : 'CLI 1.10.0'
              : 'CLI 1.9.0'
          },
          async () => '1.10.0',
        )
        const checked = await updates.check()

        assert.ok(
          checked.find((state) => state.provider === provider)?.available,
        )

        updates.update(provider)

        assert.throws(() => updates.update(provider), new RegExp('无可执行'))

        assert.equal(
          updates.status().find((state) => state.provider === provider)
            ?.updating,
          true,
        )

        for (
          let attempt = 0;
          attempt < 20 && updates.status().some((state) => state.updating);
          attempt++
        ) {
          await new Promise<void>((resolveWait) => setImmediate(resolveWait))
        }

        const result = updates
          .status()
          .find((state) => state.provider === provider)!

        assert.equal(result.updating, false)

        const installation = commands.find((args) => args.includes('install'))!

        assert.ok(
          installation.includes('--registry=https://registry.npmjs.org'),
        )

        assert.ok(
          installation.includes(
            '--' +
              (provider === 'codex' ? '@openai' : '@vegamo') +
              ':registry=https://registry.npmjs.org',
          ),
        )

        assert.equal(
          commands.some(
            (args) => args.includes('logout') || args.includes('login'),
          ),
          false,
        )

        if (fail) {
          assert.match(result.error, new RegExp('校验失败'))

          assert.equal(readFileSync(config, 'utf8'), original)
        } else {
          assert.equal(result.current, '1.10.0')

          assert.equal(result.available, false)

          assert.equal(result.restartRequired, true)

          assert.throws(() => updates.update(provider), new RegExp('无可执行'))

          await updates.check()

          assert.equal(
            updates.status().find((item) => item.provider === provider)
              ?.restartRequired,
            true,
          )

          assert.match(readFileSync(config, 'utf8'), new RegExp('cli-versions'))

          assert.match(
            readFileSync(join(directory, 'agent.env'), 'utf8'),
            new RegExp('AGENT_TOKEN=fixture-only-token'),
          )
        }
      },
    )
  }
}

test('Deep Code 检查网络失败和下载失败均保留原程序路径，并可重新检查', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-deepcode-update-errors-'))

  context.after(() => {
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

    rmSync(directory, { recursive: true, force: true })
  })
  const binary = join(directory, 'deepcode.mjs')

  writeFileSync(binary, 'fixture')
  const file = join(directory, 'agent.deepseek.env')
  const original =
    'DEEPCODE_BIN=' + JSON.stringify(binary.replaceAll('\\', '/')) + '\n'

  writeFileSync(file, original)

  writeFileSync(join(directory, 'installation.json'), '{"deepseek":true}')
  let offline = true
  const updates = new CliUpdates(
    directory,
    async (_binary, args) => {
      if (args.includes('install')) {
        throw new Error('下载失败')
      }

      return '0.4.2'
    },
    async () => {
      if (offline) {
        throw new Error('网络不可用')
      }

      return '0.4.3'
    },
  )

  assert.equal(updates.check(), updates.check())

  await updates.check()
  const state = () =>
    updates.status().find((item) => item.provider === 'deepseek')!

  assert.match(state().error, new RegExp('网络不可用'))

  assert.equal(state().available, false)

  offline = false

  await updates.check()

  assert.equal(state().available, true)

  updates.update('deepseek')

  for (let attempt = 0; attempt < 20 && state().updating; attempt++) {
    await new Promise<void>((done) => setImmediate(done))
  }

  assert.match(state().error, new RegExp('下载失败'))

  assert.equal(readFileSync(file, 'utf8'), original)

  assert.equal(state().restartRequired, false)
})

test('Deep Code 外部程序路径覆盖配置时阻止无效更新，避免重启仍使用旧程序', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-deepcode-override-'))
  const previous = process.env.DEEPCODE_BIN
  const external = join(directory, 'external.mjs')
  const configured = join(directory, 'configured.mjs')

  writeFileSync(external, 'fixture')

  writeFileSync(configured, 'fixture')

  writeFileSync(
    join(directory, 'agent.deepseek.env'),
    'DEEPCODE_BIN=' + JSON.stringify(configured.replaceAll('\\', '/')) + '\n',
  )

  process.env.DEEPCODE_BIN = external

  context.after(() => {
    if (previous === undefined) {
      delete process.env.DEEPCODE_BIN
    } else {
      process.env.DEEPCODE_BIN = previous
    }

    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

    rmSync(directory, { recursive: true, force: true })
  })
  let installed = false
  const updates = new CliUpdates(
    directory,
    async (_binary, args) => {
      installed ||= args.includes('install')

      return '0.4.2'
    },
    async () => '0.4.3',
  )

  await updates.check()

  assert.throws(() => updates.update('deepseek'), new RegExp('移除该覆盖'))

  assert.equal(installed, false)
})

test('移除的接入不提供入口；网络失败显示检查失败而不标记已是最新', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-cli-choice-'))

  context.after(() => {
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

    rmSync(directory, { recursive: true, force: true })
  })

  writeFileSync(join(directory, 'agent.env'), 'CODEX_BIN="fixture-only"')
  const updates = new CliUpdates(
    directory,
    async () => 'CLI 1.0.0',
    async () => {
      throw new Error('网络不可用')
    },
  )

  const states = await updates.check()

  assert.match(states[0].error, new RegExp('网络不可用'))

  assert.equal(states[0].available, false)

  assert.equal(
    states.some((state) => String(state.provider) === 'kimi'),
    false,
  )

  assert.throws(() => updates.update('kimi'), new RegExp('无可执行'))

  assert.throws(() => updates.update('other'), new RegExp('无可执行'))
})

test('Claude 从设置触发下载并校验平台程序后才写入安装配置', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-claude-install-'))

  context.after(() => {
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

    rmSync(directory, { recursive: true, force: true })
  })
  const config = join(directory, 'agent.claude.env')
  const missing =
    'CLAUDE_BIN=' +
    JSON.stringify(join(directory, 'missing').replaceAll('\\', '/')) +
    '\n'

  writeFileSync(config, missing)
  const commands: string[][] = []
  const updates = new CliUpdates(
    directory,
    async (_binary, args) => {
      commands.push(args)

      if (args.includes('install')) {
        const prefix = args[args.indexOf('--prefix') + 1]
        const packageName = args.at(-1)!.slice(0, -'@1.2.3'.length)

        assert.match(
          packageName,
          new RegExp(
            '^@anthropic-ai/claude-code-' +
              process.platform +
              '-' +
              process.arch,
          ),
        )

        assert.ok(args.includes('--ignore-scripts'))
        const binary = join(
          prefix,
          'node_modules',
          packageName,
          process.platform === 'win32' ? 'claude.exe' : 'claude',
        )

        mkdirSync(dirname(binary), { recursive: true })

        writeFileSync(binary, 'fixture')
      }

      return '1.2.3 (Claude Code)'
    },
    async () => '1.2.3',
  )
  const state = () =>
    updates.status().find((item) => item.provider === 'claude')!

  await updates.check('claude')

  assert.equal(state().installable, true)

  assert.equal(updates.hasProgram('claude'), false)

  assert.deepEqual(commands, [])

  assert.equal(readFileSync(config, 'utf8'), missing)

  let changed = 0

  updates.update('claude', () => {
    changed++
  })

  for (let attempt = 0; attempt < 20 && state().updating; attempt++) {
    await new Promise<void>((ready) => setImmediate(ready))
  }

  assert.equal(state().error, '')

  assert.equal(state().installed, true)

  assert.equal(updates.hasProgram('claude'), true)

  assert.equal(changed, 1)

  assert.match(
    readFileSync(config, 'utf8'),
    new RegExp('tools\\/cli-versions\\/claude\\/'),
  )
})
