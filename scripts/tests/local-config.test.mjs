import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { migrateConfiguration } from '../migrate-config.mjs'
import { distributablePath, exportSource } from '../export-source.mjs'
import { privateConfigDirectory, projectRoot } from '../../config/local.mjs'

/** 创建隔离测试目录，清理前确认绝对路径边界。
 * @param context 当前测试上下文。
 */
function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'coder-config-test-'))

  context.after(() => {
    const target = resolve(root)

    assert.ok(
      target.startsWith(resolve(tmpdir()) + sep) &&
        target.includes('coder-config-test-'),
    )

    rmSync(target, { recursive: true, force: true })
  })

  return root
}

/** 写入一个只含虚构测试配置的文件。
 * @param root 隔离目录。
 * @param name 相对文件名。
 * @param content 测试内容。
 */
function put(root, name, content) {
  const path = join(root, name)

  mkdirSync(dirname(path), { recursive: true })

  writeFileSync(path, content, 'utf8')
}

test('Codex 保存路径覆盖继承旧版本，清空后恢复自动发现，其他环境覆盖保持优先', (context) => {
  const root = fixture(context)
  const file = join(root, 'agent.env')
  const moduleUrl = pathToFileURL(join(projectRoot, 'config/local.mjs')).href
  const script =
    'const m=await import(process.argv[1]);m.loadLocalAgentEnvironment(process.argv[2]);console.log(JSON.stringify({binary:process.env.CODEX_BIN,port:process.env.AGENT_PORT}))'

  for (const saved of ['./tools/new-codex.exe', '', undefined]) {
    writeFileSync(
      file,
      'AGENT_PORT=8787\n' +
        (saved === undefined
          ? ''
          : 'CODEX_BIN=' + JSON.stringify(saved) + '\n'),
    )
    const actual = JSON.parse(
      execFileSync(
        process.execPath,
        ['--input-type=module', '-e', script, moduleUrl, file],
        {
          env: {
            ...process.env,
            CODEX_BIN: 'inherited-old-codex.exe',
            AGENT_PORT: '9999',
          },
          encoding: 'utf8',
        },
      ),
    )

    assert.equal(
      actual.binary,
      saved === undefined
        ? 'inherited-old-codex.exe'
        : saved
          ? resolve(projectRoot, saved)
          : '',
    )

    assert.equal(actual.port, '9999')
  }
})

test('Codex API 子进程的项目文件按接入隔离，不覆盖主代理项目目录', (context) => {
  const root = fixture(context)
  const moduleUrl = pathToFileURL(join(projectRoot, 'config/local.mjs')).href
  const script =
    'const m=await import(process.argv[1]);console.log(m.agentLocalProjectsFile())'
  const first = 'api-' + 'a'.repeat(32)
  const second = 'api-' + 'b'.repeat(32)
  const files = [first, second, ''].map((id) =>
    execFileSync(
      process.execPath,
      ['--input-type=module', '-e', script, moduleUrl],
      {
        env: {
          ...process.env,
          CODER_CONFIG_DIR: root,
          CODER_API_CONNECTION_ID: id,
        },
        encoding: 'utf8',
      },
    ).trim(),
  )

  assert.equal(files[0], join(root, 'agent', first, 'projects.json'))

  assert.equal(files[1], join(root, 'agent', second, 'projects.json'))

  assert.equal(files[2], join(root, 'projects.local.json'))
})

test('首次启动在用户目录生成全部配置模板与稳定随机口令，移动项目不改变口令', (context) => {
  const temporary = fixture(context)
  const root = join(temporary, 'source')
  const privateDirectory = join(temporary, 'private')
  const files = [
    'config/local.mjs',
    'apps/pc-agent/.env.example',
    'apps/pc-agent/.env.deepseek.example',
    'apps/pc-agent/.env.grok.example',
    'apps/pc-agent/.env.claude.example',
    'apps/relay-server/.env.example',
    'apps/mobile/pack.android.example.json',
  ]

  for (const name of files) {
    mkdirSync(dirname(join(root, name)), { recursive: true })

    copyFileSync(join(projectRoot, name), join(root, name))
  }

  const script =
    'const m=await import(process.argv[1]);m.loadLocalAgentEnvironment();console.log(m.privateConfigDirectory())'
  const env = { ...process.env, CODER_CONFIG_DIR: privateDirectory }

  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      script,
      pathToFileURL(join(root, 'config/local.mjs')).href,
    ],
    { env },
  )
  const initial = readFileSync(join(privateDirectory, 'agent.env'), 'utf8')

  assert.match(initial, new RegExp('^AGENT_TOKEN=[a-f\\d]{48}$', 'm'))

  assert.equal(existsSync(join(root, 'apps/pc-agent/.env')), false)

  assert.equal(
    JSON.parse(readFileSync(join(privateDirectory, 'remote.json'), 'utf8'))
      .relayEnabled,
    false,
  )

  assert.equal(existsSync(join(privateDirectory, 'agent.kimi.env')), false)

  assert.equal(
    readFileSync(join(privateDirectory, 'agent.grok.env'), 'utf8'),
    readFileSync(join(root, 'apps/pc-agent/.env.grok.example'), 'utf8'),
  )

  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      script,
      pathToFileURL(join(root, 'config/local.mjs')).href,
    ],
    { env },
  )

  assert.equal(
    readFileSync(join(privateDirectory, 'agent.env'), 'utf8'),
    initial,
  )

  const moved = join(temporary, 'moved-source')

  renameSync(root, moved)

  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      script,
      pathToFileURL(join(moved, 'config/local.mjs')).href,
    ],
    { env },
  )

  assert.equal(
    readFileSync(join(privateDirectory, 'agent.env'), 'utf8'),
    initial,
  )
})

test('迁移集中配置、转换项目内 CLI 路径，并在第二次运行保持幂等', (context) => {
  const temporary = fixture(context)
  const root = join(temporary, 'source')
  const privateDirectory = join(temporary, 'private')

  put(
    root,
    'apps/pc-agent/.env',
    'AGENT_TOKEN=fake-private-token\nCODEX_BIN=' +
      JSON.stringify(join(root, 'dist/codex.exe')) +
      '\n',
  )

  put(
    root,
    'apps/pc-agent/config/projects.json',
    '[{"id":"mine","path":"D:/private-project"}]',
  )

  put(
    root,
    'config/remote.json',
    '{"relayEnabled":true,"relayUrl":"wss://relay.example.com","deviceId":"mine"}',
  )

  assert.equal(migrateConfiguration(root, privateDirectory).migratedFiles, 3)

  assert.equal(existsSync(join(root, 'apps/pc-agent/.env')), false)

  assert.match(
    readFileSync(join(privateDirectory, 'agent.env'), 'utf8'),
    new RegExp('CODEX_BIN="\\.\\/dist\\/codex.exe"'),
  )

  assert.equal(
    JSON.parse(readFileSync(join(root, 'config/remote.json'), 'utf8'))
      .relayEnabled,
    false,
  )

  assert.equal(migrateConfiguration(root, privateDirectory).migratedFiles, 0)
})

test('迁移遇到目标冲突时不移除任何源配置，拒绝向项目内部迁移', (context) => {
  const temporary = fixture(context)
  const root = join(temporary, 'source')
  const privateDirectory = join(temporary, 'private')

  put(root, 'apps/pc-agent/.env', 'AGENT_TOKEN=fake-original')

  put(privateDirectory, 'agent.env', 'AGENT_TOKEN=fake-other')

  assert.throws(
    () => migrateConfiguration(root, privateDirectory),
    new RegExp('未覆盖任何源文件'),
  )

  assert.equal(
    readFileSync(join(root, 'apps/pc-agent/.env'), 'utf8'),
    'AGENT_TOKEN=fake-original',
  )

  assert.throws(
    () => migrateConfiguration(root, join(root, 'private')),
    new RegExp('不能嵌套'),
  )
})

test('源码交付保留模板和工作区改动，拒绝已跟踪密钥文件、日志、证书和硬编码真实密钥', (context) => {
  const temporary = fixture(context)
  const root = join(temporary, 'source')
  const privateDirectory = join(temporary, 'private')
  const output = join(temporary, 'delivery')

  put(root, 'src/app.ts', 'export const current = "uncommitted-source"')

  put(root, 'Start-CodeR.command', '\uFEFF#!/bin/bash\r\nset -e\r\n')

  put(root, '.env.example', 'AGENT_TOKEN=')

  put(root, '.env', 'AGENT_TOKEN=fake-token')

  put(root, 'logs/private.log', 'fake-private-log')

  put(
    root,
    'config/remote.json',
    '{"relayEnabled":true,"relayUrl":"wss://personal.example.com"}',
  )

  put(privateDirectory, 'agent.env', 'AGENT_TOKEN=fake-long-unique-test-secret')

  put(
    root,
    'src/leak.ts',
    'export const invalid = "fake-long-unique-test-secret"',
  )

  execFileSync('git', ['init', '-q'], { cwd: root })

  execFileSync('git', ['add', '.'], { cwd: root })

  assert.throws(
    () => exportSource(output, root, privateDirectory),
    new RegExp('包含真实配置密钥'),
  )

  assert.equal(existsSync(output), false)

  unlinkSync(join(root, 'src/leak.ts'))

  exportSource(output, root, privateDirectory)

  assert.equal(
    readFileSync(join(output, 'Start-CodeR.command'), 'utf8'),
    '#!/bin/bash\nset -e\n',
  )

  assert.equal(existsSync(join(output, '.env')), false)

  assert.equal(existsSync(join(output, '.env.example')), true)

  assert.equal(existsSync(join(output, 'logs/private.log')), false)

  assert.match(
    readFileSync(join(output, 'src/app.ts'), 'utf8'),
    new RegExp('uncommitted-source'),
  )

  assert.equal(
    JSON.parse(readFileSync(join(output, 'config/remote.json'), 'utf8'))
      .relayEnabled,
    false,
  )

  assert.equal(distributablePath('apps/mobile/certificates/release.jks'), false)

  assert.equal(distributablePath('apps/pc-agent/.env.kimi.example'), true)

  assert.equal(distributablePath('private/.ENV'), false)

  assert.equal(distributablePath('configuration/agent.env.next'), false)

  const secondOutput = join(temporary, 'delivery-again')

  exportSource(secondOutput, output, privateDirectory)

  assert.match(
    readFileSync(join(secondOutput, 'src/app.ts'), 'utf8'),
    new RegExp('uncommitted-source'),
  )

  assert.equal(existsSync(join(secondOutput, '.env.example')), true)
})

test('私有配置拒绝使用源码目录及其后代', () => {
  assert.throws(
    () => privateConfigDirectory({ CODER_CONFIG_DIR: projectRoot }),
    new RegExp('源码'),
  )

  assert.throws(
    () =>
      privateConfigDirectory({
        CODER_CONFIG_DIR: join(projectRoot, 'private', 'not-created'),
      }),
    new RegExp('源码'),
  )
})
