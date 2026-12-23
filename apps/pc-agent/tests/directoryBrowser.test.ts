import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  existsSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, parse, resolve } from 'node:path'
import {
  accessibleDirectoryRoots,
  browseDirectories,
  createDirectory,
} from '../src/project/DirectoryBrowser'
import { setServerProjectDirectory } from '../src/project/ServerProjectDirectory'
import { findProjectDirectories } from '../src/project/ProjectDirectorySearch'

test('按模糊路径逐级查找现有目录，保留多个候选并跳过文件', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-directory-search-'))
  const project = join(root, 'Project')
  const first = join(project, '503-demo')
  const second = join(project, '503-second')
  const signal = new AbortController().signal

  context.after(() => rmSync(root, { recursive: true, force: true }))

  mkdirSync(first, { recursive: true })

  mkdirSync(second)

  mkdirSync(join(root, 'other', '503-elsewhere'), { recursive: true })

  writeFileSync(join(project, '503-file'), '')

  const expected = [
    { name: '503-demo', path: first },
    { name: '503-second', path: second },
  ]

  assert.deepEqual(
    await findProjectDirectories(join(project, '503....'), [], signal),
    expected,
  )

  assert.deepEqual(
    await findProjectDirectories(first, [], signal),
    expected.slice(0, 1),
  )

  assert.deepEqual(
    await findProjectDirectories(join(project, 'missing…'), [], signal),
    [],
  )

  assert.deepEqual(
    await findProjectDirectories(project + '/../503', [], signal),
    [],
  )

  if (process.platform === 'win32') {
    const drive = parse(root).root
    const location =
      drive[0] + '盘 ' + root.slice(drive.length) + '\\Project 503....'

    assert.deepEqual(
      await findProjectDirectories(location, [], signal),
      expected,
    )
  }
})

test('用户目录入口由电脑端解析，Windows 和 Mac 返回实际主目录', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-directory-home-'))
  const key = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  const previous = process.env[key]

  process.env[key] = root

  context.after(() => {
    if (previous === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = previous
    }

    assert.equal(dirname(resolve(root)), resolve(tmpdir()))

    rmSync(root, { recursive: true, force: true })
  })

  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    const page = await browseDirectories('~', undefined, platform)

    assert.equal(page.path, resolve(homedir()))

    assert.equal(page.platform, platform)

    assert.ok(page.entries.every((entry) => entry.path.startsWith(page.path)))
  }
})

test('Docker 选择器优先打开服务器项目，显示服务器路径并保留旧项目卷', async (context) => {
  const home = mkdtempSync(join(tmpdir(), 'coder-directory-docker-'))

  context.after(() => rmSync(home, { recursive: true, force: true }))
  const hostPath = '/srv/team projects'
  const server = join(home, 'server-projects', 'srv', 'team projects')
  const existing = join(home, 'projects')
  const configuration = join(home, 'configuration')
  const environment = {
    CODER_DOCKER: '1',
    CODER_HOST_PROJECTS: hostPath,
    CODER_CONFIG_DIR: configuration,
  }

  mkdirSync(join(server, 'api'), { recursive: true })

  mkdirSync(existing)

  mkdirSync(configuration)

  const roots = await browseDirectories('', undefined, 'linux', {
    home,
    environment,
  })

  assert.deepEqual(roots.entries, [
    { name: '服务器项目 · ' + hostPath, path: server },
    { name: '容器项目', path: existing },
  ])
  const current = await browseDirectories('~', undefined, 'linux', {
    home,
    environment,
  })

  assert.equal(current.path, server)

  assert.equal(current.displayPath, hostPath)

  assert.equal(current.parentPath, '')

  assert.equal(current.directoryScope, 'docker')
  const child = await browseDirectories(
    current.entries[0].path,
    undefined,
    'linux',
    { home, environment },
  )

  assert.equal(child.displayPath, hostPath + '/api')

  assert.equal(child.parentPath, server)

  assert.deepEqual(
    setServerProjectDirectory(hostPath + '/api', { home, environment }),
    {
      root: hostPath,
      path: hostPath + '/api',
    },
  )

  assert.equal(
    (await browseDirectories('~', undefined, 'linux', { home, environment }))
      .path,
    child.path,
  )

  assert.throws(
    () => setServerProjectDirectory('/srv/elsewhere', { home, environment }),
    new RegExp('已挂载'),
  )

  symlinkSync(
    existing,
    join(server, 'outside'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )

  assert.throws(
    () =>
      setServerProjectDirectory(hostPath + '/outside', { home, environment }),
    new RegExp('链接指向'),
  )

  rmdirSync(child.path)

  assert.equal(
    (await browseDirectories('~', undefined, 'linux', { home, environment }))
      .path,
    server,
  )

  const old = await browseDirectories('~', undefined, 'linux', {
    home,
    environment: { CODER_DOCKER: '1' },
  })

  assert.equal(old.path, existing)

  assert.equal(old.displayPath, undefined)
})

test('Mac 系统磁盘及其 Volumes 链接只展示一次，同名独立磁盘保留', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-directory-roots-'))

  context.after(() => {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()))

    rmSync(root, { recursive: true, force: true })
  })
  const system = join(root, 'system')
  const external = join(root, 'external')
  const alias = join(root, 'Macintosh HD')

  mkdirSync(system)

  mkdirSync(external)

  symlinkSync(system, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const entries = await accessibleDirectoryRoots([
    { name: 'Macintosh HD', path: system },
    { name: 'Macintosh HD', path: alias },
    { name: 'Macintosh HD', path: external },
    { name: '已移除磁盘', path: join(root, 'missing') },
  ])

  assert.deepEqual(entries, [
    { name: 'Macintosh HD', path: system },
    { name: 'Macintosh HD', path: external },
  ])
})

test('新建电脑文件夹返回可选中的目录，重名和穿越请求失败且不创建额外目录', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-directory-create-'))

  context.after(() => {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()))

    rmSync(root, { recursive: true, force: true })
  })
  const result = await createDirectory(root, 'Mac 项目')

  assert.equal(result.path, join(root, 'Mac 项目'))

  assert.equal(existsSync(result.path), true)

  await assert.rejects(createDirectory(root, 'Mac 项目'), new RegExp('已存在'))

  await assert.rejects(
    createDirectory(root, '../outside'),
    new RegExp('有效的文件夹名称'),
  )

  assert.deepEqual(
    (await browseDirectories(root)).entries.map((entry) => entry.name),
    ['Mac 项目'],
  )
})

test('目录浏览包含文件夹链接，忽略普通文件和失效链接，打开链接仍只返回一层目录', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-directory-links-'))

  context.after(() => {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()))

    rmSync(root, { recursive: true, force: true })
  })
  const browser = join(root, 'browser')
  const target = join(root, 'target')
  const missing = join(root, 'missing')
  const alias = join(browser, '项目链接')
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'

  mkdirSync(browser)

  mkdirSync(join(target, '子目录'), { recursive: true })

  mkdirSync(missing)

  symlinkSync(target, alias, linkType)

  symlinkSync(missing, join(browser, '失效链接'), linkType)

  rmdirSync(missing)

  writeFileSync(join(browser, 'file.txt'), 'fixture-only')
  const page = await browseDirectories(browser)

  assert.deepEqual(page.entries, [{ name: '项目链接', path: alias }])
  const linked = await browseDirectories(alias)

  assert.equal(linked.path, alias)

  assert.deepEqual(linked.entries, [
    { name: '子目录', path: join(alias, '子目录') },
  ])
})
