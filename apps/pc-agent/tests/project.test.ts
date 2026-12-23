import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'
import type { CodexThreadList } from '../src/codex/types'
import { browseDirectories } from '../src/project/DirectoryBrowser'
import { ProjectDiscovery } from '../src/project/ProjectDiscovery'
import { ProjectRegistry } from '../src/project/ProjectRegistry'
import { assistantWorkProject } from '../../../packages/feature-catalog/src/workspace'

/** 创建隔离电脑目录，检查绝对位置后清理测试文件。
 * @param context 当前测试的清理生命周期。
 */
function createDirectory(context: { after: (callback: () => void) => void }) {
  const directory = mkdtempSync(join(tmpdir(), 'coder-project-'))

  context.after(() => {
    if (
      dirname(resolve(directory)) !== resolve(tmpdir()) ||
      !directory.startsWith(join(tmpdir(), 'coder-project-'))
    ) {
      throw new Error('测试目录不在指定临时根目录内')
    }

    rmSync(directory, { recursive: true, force: true })
  })

  return directory
}

test('小R工作目录可重复领取和重启恢复，项目菜单保持原有项目', (context) => {
  const root = createDirectory(context)
  const storage = join(root, 'projects.json')
  const registry = new ProjectRegistry([], storage)
  const repo = registry.add(root, '项目')
  const work = registry.ensureAssistantWorkspace()

  assert.equal(work.id, assistantWorkProject.id)

  assert.equal(work.path, join(root, 'chats', 'assistant-workspace', 'tasks'))

  assert.deepEqual(registry.ensureAssistantWorkspace(), work)

  assert.deepEqual(registry.add(work.path, '重复添加'), work)

  assert.deepEqual(registry.list(), [repo])

  const restored = new ProjectRegistry([], storage)

  assert.equal(restored.resolve(work.id), work.path)

  assert.equal(restored.catalog().find(({ id }) => id === work.id)?.hidden, true)

  assert.deepEqual(restored.list(), [repo])
})

test('独立聊天复用专用目录，重启后分类与会话目录保持一致', (context) => {
  const root = createDirectory(context)
  const storage = join(root, 'projects.json')
  const projectPath = join(root, 'repository')

  mkdirSync(projectPath)
  const registry = new ProjectRegistry(
    [{ id: 'repo', name: '项目', path: projectPath }],
    storage,
  )
  const chat = registry.ensureChat()

  assert.equal(chat.id, 'general-chat')

  assert.equal(chat.name, '聊天')

  assert.equal(chat.path, join(root, 'chats'))

  assert.notEqual(chat.path, projectPath)

  assert.deepEqual(registry.ensureChat(), chat)

  assert.equal(registry.list().length, 2)

  const restored = new ProjectRegistry([], storage)

  assert.deepEqual(restored.ensureChat(), chat)

  assert.equal(restored.resolve(chat.id), chat.path)

  assert.equal(restored.list().length, 1)
})

test('聊天目录先被扫描、添加或重复注册后，新聊天仍返回唯一可解析的分类', (context) => {
  for (const source of ['discover', 'add', 'duplicate-config']) {
    const root = createDirectory(context)
    const path = join(root, 'chats')
    const storage = join(root, 'projects.json')

    mkdirSync(path)

    if (source === 'duplicate-config') {
      writeFileSync(
        storage,
        JSON.stringify([
          { id: 'directory-chat', name: '聊天', path },
          { id: 'general-chat', name: '聊天', path },
          { id: 'general-chat', name: '聊天', path },
        ]),
      )
    }
    const registry = new ProjectRegistry([], storage)

    if (source === 'discover') {
      registry.remember(path, '聊天')
    } else if (source === 'add') {
      const added = registry.add(path, '聊天')

      assert.equal(added.id, 'general-chat')

      assert.equal(registry.resolve(added.id), path)
    }
    const chat = registry.ensureChat()

    assert.equal(chat.id, 'general-chat')

    assert.equal(registry.resolve(chat.id), path)

    assert.deepEqual(registry.list(), [chat])

    registry.discover(path, '不应覆盖聊天分类的目录名')

    assert.equal(registry.list()[0].name, '聊天')

    registry.ensureChat()

    assert.equal(JSON.parse(readFileSync(storage, 'utf8')).length, 1)

    const restarted = new ProjectRegistry([], storage)

    assert.equal(restarted.resolve('general-chat'), path)

    assert.deepEqual(
      restarted.catalog().map((project) => project.id),
      ['general-chat'],
    )
  }
})

class HistoryRpc extends CodexRpcClient {
  calls: Record<string, unknown>[] = []

  /** 提供跨两页的历史记录，用于检查缺失目录和来源查询。
   * @param directories 两页分别出现的电脑目录。
   * @param repeat 是否模拟服务器重复返回同一个游标。
   */
  constructor(
    private directories: string[],
    private repeat = false,
  ) {
    super()
  }

  /** 模拟 app-server 分页，记录实际请求参数。
   * @param method app-server 方法。
   * @param params 客户端发送的查询参数。
   */
  override async request<T>(method: string, params: unknown): Promise<T> {
    assert.equal(method, 'thread/list')
    const query = params as Record<string, unknown>

    this.calls.push(query)

    await new Promise<void>((done) => setImmediate(done))

    return {
      data: [
        {
          id: query.cursor ? 'older' : 'latest',
          cwd: this.directories[query.cursor ? 1 : 0],
        },
      ],
      nextCursor: this.repeat || !query.cursor ? 'next-page' : null,
    } as CodexThreadList as T
  }
}

test('跨页发现历史项目，包含 app-server 来源并补充桌面名称，并发只扫描一次', async (context) => {
  const directory = createDirectory(context)
  const first = join(directory, 'current')
  const older = join(directory, 'older')
  const metadata = join(directory, 'desktop-state.json')

  writeFileSync(
    metadata,
    JSON.stringify({
      'local-projects': { legacy: { name: '工具链', rootPaths: [older] } },
    }),
    'utf8',
  )
  const registry = new ProjectRegistry([
    { id: 'current', name: '当前', path: first },
  ])
  const rpc = new HistoryRpc([first, older])
  const discovery = new ProjectDiscovery(
    new CodexAdapter(rpc),
    registry,
    metadata,
  )
  const [projects, second] = await Promise.all([
    discovery.list(),
    discovery.list(),
  ])

  assert.deepEqual(second, projects)

  assert.equal(rpc.calls.length, 2)

  assert.deepEqual(rpc.calls[0].sourceKinds, [
    'cli',
    'vscode',
    'exec',
    'appServer',
    'unknown',
  ])

  assert.deepEqual(rpc.calls[0].modelProviders, [])

  assert.equal(rpc.calls[0].cwd, undefined)

  assert.equal(rpc.calls[1].cursor, 'next-page')

  assert.equal(
    projects.find((project) => project.path === older)?.name,
    '工具链',
  )

  await discovery.list()

  assert.equal(rpc.calls.length, 2)
})

test('重复分页游标立即结束并可再次刷新，无桌面配置也可发现项目', async (context) => {
  const directory = createDirectory(context)
  const rpc = new HistoryRpc([directory, join(directory, 'older')], true)
  const discovery = new ProjectDiscovery(
    new CodexAdapter(rpc),
    new ProjectRegistry([]),
  )

  await assert.rejects(discovery.list(), new RegExp('游标重复'))

  assert.equal(rpc.calls.length, 2)

  await assert.rejects(discovery.list(), new RegExp('游标重复'))

  assert.equal(rpc.calls.length, 4)
})

test('手机目录保存在电脑配置，重启后复用，拒绝相对路径、文件和不存在目录', (context) => {
  const directory = createDirectory(context)
  const workspace = join(directory, '工作目录')
  const storage = join(directory, 'projects.local.json')

  mkdirSync(workspace)
  const registry = new ProjectRegistry([], storage)
  const project = registry.add(workspace, '手机项目')

  assert.equal(registry.add(join(workspace, '.'), '重复').id, project.id)

  assert.equal(registry.list().length, 1)

  assert.deepEqual(new ProjectRegistry([], storage).list(), [project])

  assert.equal(JSON.parse(readFileSync(storage, 'utf8'))[0].name, '手机项目')

  assert.throws(() => registry.add('relative', '项目'), new RegExp('绝对目录'))

  assert.throws(() => registry.add(storage, '项目'), new RegExp('不是文件夹'))

  assert.throws(
    () => registry.add(join(directory, 'missing'), '项目'),
    new RegExp('不存在'),
  )
})

test('移除配置、手机及历史项目只隐藏列表，刷新和重启后保持，重新添加恢复原标识', async (context) => {
  const directory = createDirectory(context)
  const storage = join(directory, 'projects.local.json')
  const configured = {
    id: 'configured',
    name: '配置项目',
    path: join(directory, 'configured'),
  }
  const manualPath = join(directory, 'manual')
  const historyPath = join(directory, 'history')

  for (const path of [configured.path, manualPath, historyPath]) {
    mkdirSync(path)

    writeFileSync(join(path, 'keep.txt'), '保留内容', 'utf8')
  }
  const registry = new ProjectRegistry([configured], storage)
  const manual = registry.add(manualPath, '手机项目')

  registry.discover(historyPath)
  const history = registry
    .list()
    .find((project) => project.path === historyPath)!

  for (const project of [configured, manual, history]) {
    registry.remove(project.id)

    assert.equal(registry.resolve(project.id), project.path)

    assert.equal(
      readFileSync(join(project.path, 'keep.txt'), 'utf8'),
      '保留内容',
    )
  }

  assert.deepEqual(registry.list(), [])

  assert.deepEqual(registry.reorder([]), [])
  const restarted = new ProjectRegistry([configured], storage)
  const discovery = new ProjectDiscovery(
    new CodexAdapter(new HistoryRpc([manualPath, historyPath])),
    restarted,
  )

  assert.deepEqual(await discovery.list(true), [])

  assert.equal(restarted.list(true).length, 3)

  assert.equal(restarted.add(manualPath, '重新添加').id, manual.id)

  assert.deepEqual(
    restarted.list().map((project) => project.id),
    [manual.id],
  )

  assert.deepEqual(
    new ProjectRegistry([configured], storage)
      .list()
      .map((project) => project.id),
    [manual.id],
  )

  assert.throws(() => restarted.reorder([configured.id]), new RegExp('刷新'))

  assert.throws(() => restarted.remove('missing'), new RegExp('不存在'))
})

test('移除项目持久化失败时保持列表，损坏的隐藏配置不能静默忽略', (context) => {
  const directory = createDirectory(context)
  const project = { id: 'project', name: '项目', path: directory }
  const storage = join(directory, 'missing', 'projects.json')
  const registry = new ProjectRegistry([project], storage)

  assert.throws(() => registry.remove(project.id), new RegExp('ENOENT'))

  assert.deepEqual(registry.list(), [project])
  const invalidStorage = join(directory, 'invalid.json')

  writeFileSync(
    invalidStorage + '.hidden.json',
    JSON.stringify(['relative']),
    'utf8',
  )

  assert.throws(
    () => new ProjectRegistry([project], invalidStorage),
    new RegExp('配置格式无效'),
  )
})

test('重新加入尚未在重启后发现的已移除目录，清除持久化隐藏状态', (context) => {
  const directory = createDirectory(context)
  const storage = join(directory, 'projects.local.json')
  const registry = new ProjectRegistry([], storage)

  registry.discover(directory)
  const project = registry.list()[0]

  registry.remove(project.id)
  const restarted = new ProjectRegistry([], storage)

  assert.deepEqual(restarted.list(true), [])

  assert.equal(restarted.add(directory, '恢复目录').id, project.id)

  assert.equal(new ProjectRegistry([], storage).list()[0].id, project.id)
})

test('新增项目置顶并保留已有顺序，刷新桌面排序和重启后仍保持，重复添加不移动', (context) => {
  const directory = createDirectory(context)
  const storage = join(directory, 'projects.local.json')
  const initial = ['first', 'second', 'third'].map((id) => ({
    id,
    name: id,
    path: join(directory, id),
  }))
  const workspace = join(directory, 'new')
  const latest = join(directory, 'latest')

  mkdirSync(workspace)

  mkdirSync(latest)

  for (const manual of [false, true]) {
    const file = manual ? storage + '.manual' : storage
    const registry = new ProjectRegistry(initial, file)

    registry.importDesktopOrder(
      initial.map((project) => project.path).reverse(),
    )

    if (manual) {
      registry.reorder(['second', 'first', 'third'])
    }
    const previous = registry.list().map((project) => project.id)
    const added = registry.add(workspace, '新项目')
    const newest = registry.add(latest, '最新项目')
    const expected = [newest.id, added.id, ...previous]

    registry.importDesktopOrder(initial.map((project) => project.path))

    assert.deepEqual(
      registry.list().map((project) => project.id),
      expected,
    )

    registry.add(workspace, '重复添加')

    assert.deepEqual(
      registry.list().map((project) => project.id),
      expected,
    )

    const restarted = new ProjectRegistry(initial, file)

    restarted.importDesktopOrder(initial.map((project) => project.path))

    assert.deepEqual(
      restarted.list().map((project) => project.id),
      expected,
    )
  }
})

test('电脑目录浏览只返回一层文件夹，每页最多 100 项并检查游标', async (context) => {
  const directory = createDirectory(context)

  for (let index = 0; index < 105; index++) {
    mkdirSync(join(directory, 'folder-' + index))
  }

  writeFileSync(join(directory, 'file.txt'), '不返回文件', 'utf8')
  const first = await browseDirectories(directory)
  const second = await browseDirectories(directory, first.nextCursor!)

  assert.equal(first.entries.length, 100)

  assert.equal(second.entries.length, 5)

  assert.equal(second.nextCursor, null)

  assert.equal(first.parentPath, dirname(directory))

  assert.equal(
    new Set([...first.entries, ...second.entries].map((entry) => entry.path))
      .size,
    105,
  )

  await assert.rejects(
    browseDirectories(directory, '-1'),
    new RegExp('游标无效'),
  )

  await assert.rejects(browseDirectories('relative'), new RegExp('绝对目录'))
})

test('Mac 目录浏览返回系统标识和可选的 Macintosh HD 根入口', async () => {
  const page = await browseDirectories('', undefined, 'darwin')

  assert.equal(page.platform, 'darwin')

  assert.equal(page.path, '')

  assert.equal(page.parentPath, null)

  assert.ok(page.entries.some((entry) => entry.name === 'Macintosh HD'))
})

test('桌面初始排序可读取，手机改名和手动顺序重启后保持且不覆盖桌面文件', async (context) => {
  const directory = createDirectory(context)
  const first = join(directory, 'first')
  const second = join(directory, 'second')
  const metadata = join(directory, 'desktop.json')
  const storage = join(directory, 'projects.local.json')
  const desktop = JSON.stringify({
    'project-order': ['older', 'current'],
    'local-projects': {
      current: { name: '桌面一', rootPaths: [first] },
      older: { name: '桌面二', rootPaths: [second] },
    },
  })

  writeFileSync(metadata, desktop, 'utf8')
  const initial = [
    { id: 'first', name: '一', path: first },
    { id: 'second', name: '二', path: second },
  ]
  const registry = new ProjectRegistry(initial, storage)
  const discovery = new ProjectDiscovery(
    new CodexAdapter(new HistoryRpc([first, second])),
    registry,
    metadata,
  )

  assert.deepEqual(
    (await discovery.list()).map((project) => project.id),
    ['second', 'first'],
  )

  registry.rename('first', '手机改名')

  registry.reorder(['first', 'second'])

  await discovery.list(true)

  assert.deepEqual(
    registry.list().map((project) => project.name),
    ['手机改名', '桌面二'],
  )

  assert.deepEqual(
    new ProjectRegistry(initial, storage).list().map((project) => project.id),
    ['first', 'second'],
  )

  assert.equal(new ProjectRegistry(initial, storage).list()[0].name, '手机改名')

  assert.equal(readFileSync(metadata, 'utf8'), desktop)

  assert.throws(() => registry.reorder(['first', 'first']), new RegExp('刷新'))

  assert.throws(() => registry.rename('first', ' '), new RegExp('100'))
})
