import assert from 'node:assert/strict'
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  appendFile,
  rename,
  rm,
  symlink,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { resolveAgentCodexHome, resolveCodexBinary } from '../src/config/codex'
import { DesktopHistorySync } from '../src/services/DesktopHistorySync'
import type { CodexThread } from '../src/codex/types'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'

test('恢复桌面归档只移动 CodeR 副本，拒绝直接恢复桌面原件', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'coder-unarchive-'))
  const source = join(root, 'desktop')
  const target = join(root, 'agent')
  const id = '019a0000-0000-7000-8000-000000000019'
  const name = 'rollout-2026-10-26T10-00-00-' + id + '.jsonl'
  const original = join(source, 'archived_sessions', name)
  const copy = join(target, 'archived_sessions', name)
  const active = join(target, 'sessions', '2026', '10', '26', name)
  const content = '{"type":"session_meta"}\n'

  context.after(() => {
    assert.equal(dirname(root), tmpdir())

    return rm(root, { recursive: true, force: true })
  })
  const environment = {
    CODER_DESKTOP_HOME: source,
    CODER_CODEX_HOME: target,
    CODER_CODEX_PROFILE: 'codex',
  }

  for (const [key, value] of Object.entries(environment)) {
    const previous = process.env[key]

    context.after(() => {
      if (previous === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = previous
      }
    })

    process.env[key] = value
  }

  await mkdir(dirname(original), { recursive: true })

  await writeFile(original, content)

  const sync = new DesktopHistorySync(source, target)

  assert.equal(await sync.sync(), 1)

  const rpc = new CodexRpcClient()
  const request = context.mock.method(
    rpc,
    'request',
    async (method: string, params: unknown) => {
      assert.equal(method, 'thread/unarchive')

      assert.deepEqual(params, { threadId: id })

      await mkdir(dirname(active), { recursive: true })

      await rename(copy, active)
    },
  )
  const adapter = new CodexAdapter(rpc, sync)

  await assert.rejects(
    adapter.unarchiveThread({ id, cwd: root, path: original }),
    new RegExp('独立归档目录'),
  )

  await adapter.unarchiveThread({ id, cwd: root, path: copy })

  await adapter.unarchiveThread({ id, cwd: root, path: active })

  assert.equal(request.mock.callCount(), 1)

  assert.equal(await new DesktopHistorySync(source, target).sync(), 0)

  assert.equal(await readFile(original, 'utf8'), content)

  assert.equal(await readFile(active, 'utf8'), content)

  await assert.rejects(readFile(copy), { code: 'ENOENT' })
})

test('空桌面日志不导入也不覆盖已有历史，写入完成后可再次正常同步', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-empty-history-'))
  const source = join(root, 'desktop')
  const target = join(root, 'cli')
  const id = '019a0000-0000-7000-8000-000000000019'
  const path = join('sessions', 'rollout-2026-10-26T10-00-00-' + id + '.jsonl')
  const sync = new DesktopHistorySync(source, target)

  context.after(() => {
    assert.equal(dirname(root), tmpdir())

    return rm(root, { recursive: true, force: true })
  })

  await mkdir(dirname(join(source, path)), { recursive: true })

  await writeFile(join(source, path), '')

  assert.equal(await sync.sync(), 0)

  await assert.rejects(readFile(join(target, path)), { code: 'ENOENT' })

  await writeFile(join(source, path), '{"type":"session_meta"}\n')

  assert.equal(await sync.sync(), 1)

  await writeFile(join(source, path), '')

  await assert.rejects(sync.sync(id), new RegExp('未覆盖'))

  assert.equal(
    await readFile(join(target, path), 'utf8'),
    '{"type":"session_meta"}\n',
  )
})

test(
  'Windows npm CLI 入口解析到原生程序，不依赖旧电脑桌面文件且显式配置优先',
  { skip: process.platform !== 'win32' },
  async (context) => {
    const directory = await mkdtemp(join(tmpdir(), 'codex-npm-resolve-'))
    const binary = join(
      directory,
      'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/test/codex/codex.exe',
    )

    context.after(() => rm(directory, { recursive: true, force: true }))

    await mkdir(dirname(binary), { recursive: true })

    await writeFile(binary, 'isolated-binary-placeholder')

    await writeFile(join(directory, 'codex.cmd'), 'isolated-shim-placeholder')

    assert.equal(resolveCodexBinary({ PATH: directory }), binary)

    assert.equal(
      resolveCodexBinary({ PATH: directory, CODEX_BIN: 'explicit.exe' }),
      'explicit.exe',
    )
  },
)

test('桌面可用标记按现存日志匹配，接管和归档保留，来源删除后清除', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-history-test-'))
  const source = join(root, 'desktop')
  const target = join(root, 'cli')
  const id = '019a0000-0000-7000-8000-000000000009'
  const name = 'rollout-2026-10-02T10-00-00-' + id + '.jsonl'
  const session = join(source, 'sessions', name)
  const archived = join(source, 'archived_sessions', name)
  const sync = new DesktopHistorySync(source, target)
  const desktop: CodexThread = { id, cwd: root, name: '远程名称' }
  const remote: CodexThread = { id: 'remote-only', cwd: root }

  context.after(() => {
    assert.equal(dirname(root), tmpdir())

    return rm(root, { recursive: true, force: true })
  })

  await sync.decorateThreads([desktop, remote])

  assert.equal(desktop.desktopAvailable, false)

  await mkdir(dirname(session), { recursive: true })

  await mkdir(dirname(archived), { recursive: true })

  await writeFile(session, 'history\n')

  await writeFile(
    join(source, 'session_index.jsonl'),
    JSON.stringify({ id, thread_name: '桌面名称' }) + '\n',
  )

  await sync.decorateThreads([desktop, remote])

  assert.equal(desktop.desktopAvailable, true)

  assert.equal(remote.desktopAvailable, false)

  await sync.sync()

  await sync.claim(id)

  await sync.decorateThreads([desktop])

  assert.equal(desktop.desktopAvailable, true)

  assert.equal(desktop.name, '远程名称')

  await rename(session, archived)

  await sync.decorateThreads([desktop])

  assert.equal(desktop.desktopAvailable, true)

  assert.equal(await sync.hasDesktopThread(id), true)

  await rm(archived)

  await sync.decorateThreads([desktop])

  assert.equal(desktop.desktopAvailable, false)

  assert.equal(await sync.hasDesktopThread(id), false)

  assert.equal(
    await readFile(join(target, 'sessions', name), 'utf8'),
    'history\n',
  )
})

test('Codex2 和 Codex3 的默认目录独立，拒绝与其他账号共用、嵌套或通过目录链接重合', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-two-accounts-'))

  context.after(() => rm(root, { recursive: true, force: true }))
  const environment = { CODER_CONFIG_DIR: root }
  const primary = resolveAgentCodexHome(environment)
  const secondary = resolveAgentCodexHome({
    ...environment,
    CODER_CODEX_PROFILE: 'codex2',
  })
  const tertiary = resolveAgentCodexHome({
    ...environment,
    CODER_CODEX_PROFILE: 'codex3',
  })

  assert.equal(primary, join(root, 'cli', 'codex'))

  assert.equal(secondary, join(root, 'cli', 'codex2'))

  assert.equal(tertiary, join(root, 'cli', 'codex3'))

  await mkdir(primary, { recursive: true })

  for (const path of [primary, join(primary, 'nested'), join(root, 'cli')]) {
    assert.throws(
      () =>
        resolveAgentCodexHome({
          ...environment,
          CODER_CODEX_PROFILE: 'codex2',
          CODER_CODEX2_HOME: path,
        }),
      new RegExp('不能与'),
    )
  }

  assert.throws(
    () => resolveAgentCodexHome({ ...environment, CODER_CODEX2_HOME: primary }),
    new RegExp('不能与'),
  )

  assert.throws(
    () =>
      resolveAgentCodexHome({
        ...environment,
        CODER_CODEX_PROFILE: 'codex3',
        CODER_CODEX3_HOME: secondary,
      }),
    new RegExp('不能与'),
  )

  const alias = join(root, 'primary-alias')

  await symlink(
    primary,
    alias,
    process.platform === 'win32' ? 'junction' : 'dir',
  )

  assert.throws(
    () =>
      resolveAgentCodexHome({
        ...environment,
        CODER_CODEX_PROFILE: 'codex2',
        CODER_CODEX2_HOME: alias,
      }),
    new RegExp('不能与'),
  )

  assert.throws(
    () =>
      resolveAgentCodexHome({
        ...environment,
        CODER_CODEX_PROFILE: 'codex2',
        CODER_CODEX2_HOME: 'relative',
      }),
    new RegExp('绝对路径'),
  )
})

test('代理不继承桌面 CODEX_HOME，拒绝共用或嵌套授权目录', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'coder-home-isolation-'))

  t.after(() => rm(root, { recursive: true, force: true }))
  const environment = { CODER_CONFIG_DIR: join(root, '.coder') }

  assert.equal(
    resolveAgentCodexHome({
      ...environment,
      CODEX_HOME: join(homedir(), '.codex'),
    }),
    join(environment.CODER_CONFIG_DIR, 'cli', 'codex'),
  )

  assert.throws(
    () =>
      resolveAgentCodexHome({
        ...environment,
        CODER_CODEX_HOME: join(homedir(), '.codex'),
      }),
    new RegExp('不能与'),
  )

  assert.throws(
    () =>
      resolveAgentCodexHome({
        ...environment,
        CODER_CODEX_HOME: join(homedir(), '.codex', 'cli'),
      }),
    new RegExp('不能与'),
  )

  assert.throws(
    () =>
      resolveAgentCodexHome({ ...environment, CODER_CODEX_HOME: 'relative' }),
    new RegExp('绝对路径'),
  )
})

test('桌面会话单向同步，授权和 CLI 自建会话保留，重复同步不重复追加名称', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-history-test-'))
  const source = join(root, 'desktop')
  const target = join(root, 'cli')
  const id = '019a0000-0000-7000-8000-000000000001'
  const path = join(
    'sessions',
    '2026',
    '10',
    '02',
    'rollout-2026-10-02T10-00-00-' + id + '.jsonl',
  )
  const session = join(source, path)
  const sync = new DesktopHistorySync(source, target)

  context.after(() => rm(root, { recursive: true, force: true }))

  await mkdir(dirname(session), { recursive: true })

  await mkdir(target, { recursive: true })

  await writeFile(session, '{"type":"session_meta"}\n')

  await writeFile(join(source, 'auth.json'), 'desktop-auth')

  await writeFile(join(source, 'config.toml'), 'desktop-config')

  await writeFile(join(source, 'state_5.sqlite'), 'desktop-database')

  await writeFile(join(target, 'auth.json'), 'cli-auth')

  const index =
    JSON.stringify({
      id,
      thread_name: '桌面会话',
      updated_at: '2026-10-02T10:00:00Z',
    }) + '\n'

  await writeFile(join(source, 'session_index.jsonl'), index)

  assert.equal(await sync.sync(), 1)

  assert.equal(
    await readFile(join(target, path), 'utf8'),
    '{"type":"session_meta"}\n',
  )

  assert.equal(await readFile(join(target, 'auth.json'), 'utf8'), 'cli-auth')

  await assert.rejects(readFile(join(target, 'config.toml')), {
    code: 'ENOENT',
  })

  await assert.rejects(readFile(join(target, 'state_5.sqlite')), {
    code: 'ENOENT',
  })

  assert.equal(await sync.sync(), 0)

  assert.equal(
    await readFile(join(target, 'session_index.jsonl'), 'utf8'),
    index,
  )

  const importedThread = { id, cwd: root, name: null as string | null }

  await sync.decorateThreads([importedThread])

  assert.equal(importedThread.name, '桌面会话')

  await appendFile(session, '{"type":"event_msg"}\n')

  assert.equal(await sync.sync(), 1)

  await appendFile(join(target, path), 'cli-local-turn\n')

  await appendFile(session, 'desktop-new-turn\n')

  assert.equal(await sync.sync(), 0)

  assert.match(
    await readFile(join(target, path), 'utf8'),
    new RegExp('cli-local-turn'),
  )

  assert.doesNotMatch(
    await readFile(join(target, path), 'utf8'),
    new RegExp('desktop-new-turn'),
  )
})

test('CLI 恢复后的副本跨重启保持独立，源端未写完日志延迟同步', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-history-test-'))
  const source = join(root, 'desktop')
  const target = join(root, 'cli')
  const id = '019a0000-0000-7000-8000-000000000002'
  const path = join('sessions', 'rollout-2026-10-02T10-00-00-' + id + '.jsonl')
  const session = join(source, path)
  const sync = new DesktopHistorySync(source, target)

  context.after(() => rm(root, { recursive: true, force: true }))

  await mkdir(dirname(session), { recursive: true })

  await writeFile(session, 'complete\nincomplete')

  assert.equal(await sync.sync(), 0)

  await assert.rejects(readFile(join(target, path)), { code: 'ENOENT' })

  await appendFile(session, '\n')

  assert.equal(await sync.sync(), 1)

  await sync.claim(id)

  await appendFile(session, 'desktop-new\n')

  assert.equal(await new DesktopHistorySync(source, target).sync(), 0)

  const renamedThread = { id, cwd: root, name: 'CLI 名称' }

  await new DesktopHistorySync(source, target).decorateThreads([renamedThread])

  assert.equal(renamedThread.name, 'CLI 名称')

  assert.equal(
    await readFile(join(target, path), 'utf8'),
    'complete\nincomplete\n',
  )
})

test('桌面归档移动到独立副本，CLI 自己归档的会话不被恢复', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-history-test-'))
  const source = join(root, 'desktop')
  const target = join(root, 'cli')
  const name =
    'rollout-2026-10-02T10-00-00-019a0000-0000-7000-8000-000000000003.jsonl'
  const sync = new DesktopHistorySync(source, target)

  context.after(() => rm(root, { recursive: true, force: true }))

  await mkdir(join(source, 'sessions'), { recursive: true })

  await mkdir(join(source, 'archived_sessions'), { recursive: true })

  await writeFile(join(source, 'sessions', name), 'history\n')

  await sync.sync()

  await rename(
    join(source, 'sessions', name),
    join(source, 'archived_sessions', name),
  )

  assert.equal(await sync.sync(), 1)

  await assert.rejects(readFile(join(target, 'sessions', name)), {
    code: 'ENOENT',
  })

  assert.equal(
    await readFile(join(target, 'archived_sessions', name), 'utf8'),
    'history\n',
  )

  await rename(
    join(target, 'archived_sessions', name),
    join(target, 'sessions', name),
  )

  await appendFile(join(source, 'archived_sessions', name), 'desktop-new\n')

  assert.equal(await sync.sync(), 0)

  assert.equal(
    await readFile(join(target, 'sessions', name), 'utf8'),
    'history\n',
  )
})

test('主动覆盖只替换选中会话，接管标记、远程修改与远程改名不再阻止同步', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-history-test-'))
  const source = join(root, 'desktop')
  const target = join(root, 'cli')
  const id = '019a0000-0000-7000-8000-000000000004'
  const otherId = '019a0000-0000-7000-8000-000000000005'
  const path = join('sessions', 'rollout-2026-10-02T10-00-00-' + id + '.jsonl')
  const otherPath = join(
    'sessions',
    'rollout-2026-10-02T10-00-00-' + otherId + '.jsonl',
  )
  const sync = new DesktopHistorySync(source, target)

  context.after(() => {
    assert.equal(dirname(root), tmpdir())

    return rm(root, { recursive: true, force: true })
  })

  await mkdir(join(source, 'sessions'), { recursive: true })

  await writeFile(join(source, path), 'desktop-original\n')

  await writeFile(join(source, otherPath), 'other-original\n')

  await writeFile(
    join(source, 'session_index.jsonl'),
    JSON.stringify({ id, thread_name: '桌面标题' }) + '\n',
  )

  assert.equal(await sync.hasDesktopThread(id), true)

  assert.equal(await sync.hasDesktopThread('missing'), false)

  await sync.sync()

  await sync.claim(id)

  await sync.claim(otherId)

  await appendFile(join(target, path), 'remote-only\n')

  await appendFile(join(target, otherPath), 'other-remote-only\n')

  await appendFile(
    join(target, 'session_index.jsonl'),
    JSON.stringify({ id, thread_name: '远程标题' }) + '\n',
  )

  await appendFile(join(source, path), 'desktop-latest\n')

  await appendFile(join(source, otherPath), 'other-desktop-latest\n')

  assert.equal(await sync.sync(), 0)

  assert.deepEqual(await Promise.all([sync.claim(id), sync.sync(id)]), [
    undefined,
    1,
  ])

  assert.equal(
    await readFile(join(target, path), 'utf8'),
    'desktop-original\ndesktop-latest\n',
  )

  assert.equal(
    await readFile(join(target, otherPath), 'utf8'),
    'other-original\nother-remote-only\n',
  )

  assert.equal(
    JSON.parse(
      (await readFile(join(target, 'session_index.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .at(-1)!,
    ).thread_name,
    '桌面标题',
  )

  await sync.claim(id)

  const renamed = { id, cwd: root, name: '远程标题' }

  await sync.decorateThreads([renamed], true)

  assert.equal(renamed.name, '桌面标题')

  await appendFile(join(target, path), 'remote-after-reload\n')

  assert.equal(await new DesktopHistorySync(source, target).sync(id), 1)

  assert.equal(
    await readFile(join(target, path), 'utf8'),
    'desktop-original\ndesktop-latest\n',
  )
})

test('主动覆盖拒绝未写完的来源，失败后的排队重试可恢复缺失副本和桌面归档位置', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-history-test-'))
  const source = join(root, 'desktop')
  const target = join(root, 'cli')
  const id = '019a0000-0000-7000-8000-000000000006'
  const name = 'rollout-2026-10-02T10-00-00-' + id + '.jsonl'
  const sync = new DesktopHistorySync(source, target)

  context.after(() => {
    assert.equal(dirname(root), tmpdir())

    return rm(root, { recursive: true, force: true })
  })

  await mkdir(join(source, 'sessions'), { recursive: true })

  await mkdir(join(source, 'archived_sessions'), { recursive: true })

  await writeFile(join(source, 'sessions', name), 'complete\n')

  await sync.sync()

  await sync.claim(id)

  await appendFile(join(target, 'sessions', name), 'remote-only\n')

  await appendFile(join(source, 'sessions', name), 'incomplete')

  await assert.rejects(sync.sync(id), new RegExp('正在写入'))

  assert.equal(
    await readFile(join(target, 'sessions', name), 'utf8'),
    'complete\nremote-only\n',
  )

  await appendFile(join(source, 'sessions', name), '\n')

  const failed = sync.sync(id)
  const retried = sync.sync(id)

  assert.deepEqual(await Promise.all([failed, retried]), [1, 1])

  await rename(
    join(source, 'sessions', name),
    join(source, 'archived_sessions', name),
  )

  assert.equal(await sync.sync(id), 1)

  await assert.rejects(readFile(join(target, 'sessions', name)), {
    code: 'ENOENT',
  })

  assert.equal(
    await readFile(join(target, 'archived_sessions', name), 'utf8'),
    'complete\nincomplete\n',
  )

  await rm(join(target, 'archived_sessions', name))

  assert.equal(await sync.sync(id), 1)
})
