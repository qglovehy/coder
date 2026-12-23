import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkspacePlugins } from '../../../packages/plugin-harness/src/WorkspacePlugins'
import { PluginUploads } from '../../../packages/plugin-harness/src/PluginUploads'
import { uploadPluginPackage } from '../../mobile/src/services/pluginPackage'
import type { PluginInfo } from '../../../packages/plugin-sdk/src/index'

const archiver = createRequire(import.meta.url)('archiver')

/** 创建插件包，覆盖普通、套一层目录和 macOS 归档布局。
 * @param prefix ZIP 内插件根目录。
 * @param extra 追加恶意或损坏内容的测试回调。
 * @param version 供重新导入时识别新代码的版本号。
 * @param startupError 新版本启动时抛出的测试错误。
 */
async function archive(
  prefix = '',
  extra?: (zip: ReturnType<typeof archiver>) => void,
  version = '1',
  startupError?: string,
): Promise<Buffer> {
  const zip = archiver('zip', { zlib: { level: 1 } })
  const chunks: Buffer[] = []
  const done = new Promise<Buffer>((resolve, reject) => {
    zip.on('data', (chunk: Buffer) => chunks.push(chunk))

    zip.on('error', reject)

    zip.on('end', () => resolve(Buffer.concat(chunks)))
  })

  zip.append(
    JSON.stringify({
      apiVersion: 1,
      id: 'warehouse',
      name: '库存',
      version,
      entry: 'index.mjs',
      capabilities: [],
    }),
    { name: prefix + 'plugin.json' },
  )

  zip.append(
    startupError
      ? 'export function createPlugin(){throw new Error(' +
          JSON.stringify(startupError) +
          ')}'
      : 'import { title } from "./view.mjs"; export function createPlugin(){return {view:()=>({title})}}',
    { name: prefix + 'index.mjs' },
  )

  zip.append(
    `export const title = ${JSON.stringify(version === '1' ? '库存' : '新版库存')}`,
    {
      name: prefix + 'view.mjs',
    },
  )

  extra?.(zip)

  await zip.finalize()

  return done
}

/** 建立独立上传和插件宿主，测试结束只清理该临时目录。
 * @param context 测试生命周期。
 */
function workspace(context: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'coder-plugin-package-'))
  const plugins = new WorkspacePlugins(directory, {
    conversation: () => undefined,
    enqueue: async () => ({}),
    changed: () => {},
  })
  const owner = {}
  const threads = new Set<string>()

  context.after(() => {
    plugins.close()

    assert.ok(directory.startsWith(join(tmpdir(), 'coder-plugin-package-')))

    rmSync(directory, { recursive: true, force: true })
  })

  return { directory, plugins, owner, threads }
}

/** 将真实浏览器上传客户端接到认证后的插件边界。
 * @param bytes 已生成的 ZIP。
 * @param target 隔离工作区和连接。
 */
function install(bytes: Buffer, target: ReturnType<typeof workspace>) {
  const file = {
    name: '库存.zip',
    size: bytes.length,
    mime: 'application/zip',
    preview: '',
    read: async () => bytes.toString('base64'),
    dispose: () => {},
  }

  return uploadPluginPackage(
    file,
    (action, input) =>
      target.plugins.handle(action, input, target.threads, target.owner),
    () => {},
  )
}

for (const prefix of ['', '库存插件/']) {
  test(
    '真实文件上传安装 ZIP ' + (prefix || '根目录') + '，保持停用且重启可恢复',
    async (context) => {
      const target = workspace(context)
      const bytes = await archive(prefix, (zip) => {
        zip.append('metadata', { name: '__MACOSX/._库存' })

        zip.append('metadata', { name: prefix + '.DS_Store' })
      })
      const list = (await install(bytes, target)) as PluginInfo[]

      assert.equal(
        list.find((plugin) => plugin.manifest.id === 'warehouse')?.enabled,
        false,
      )

      assert.ok(
        readFileSync(
          join(
            target.directory,
            'installed',
            readdirSync(join(target.directory, 'installed'))[0],
            'plugin.json',
          ),
          'utf8',
        ).includes('warehouse'),
      )

      assert.deepEqual(readdirSync(join(target.directory, 'uploads')), [])

      await assert.rejects(install(bytes, target), new RegExp('已存在'))

      await target.plugins.handle(
        'plugins.enable',
        { pluginId: 'warehouse', enabled: true },
        target.threads,
        target.owner,
      )

      const view = await target.plugins.handle(
        'plugins.view',
        { pluginId: 'warehouse' },
        target.threads,
        target.owner,
      )

      assert.equal((view as { title: string }).title, '库存')

      target.plugins.close()

      const reopened = new WorkspacePlugins(target.directory, {
        conversation: () => undefined,
        enqueue: async () => ({}),
        changed: () => {},
      })

      context.after(() => reopened.close())

      const restored = (await reopened.handle(
        'plugins.list',
        {},
        new Set(),
      )) as PluginInfo[]

      assert.equal(
        restored.find((plugin) => plugin.manifest.id === 'warehouse')?.enabled,
        true,
      )
    },
  )
}

test('直接导入新版工具，保留启用状态并重新加载入口及依赖', async (context) => {
  const target = workspace(context)
  const plugin = { pluginId: 'warehouse' }

  await install(await archive(), target)

  await target.plugins.handle(
    'plugins.enable',
    { ...plugin, enabled: true },
    target.threads,
    target.owner,
  )

  assert.equal(
    (
      (await target.plugins.handle(
        'plugins.view',
        plugin,
        target.threads,
        target.owner,
      )) as { title: string }
    ).title,
    '库存',
  )

  const broken = await archive(
    '',
    (zip) => zip.append('无效', { name: 'NUL.txt' }),
    '2',
  )

  await assert.rejects(install(broken, target))

  await assert.rejects(
    install(await archive('', undefined, '2', '启动失败'), target),
    new RegExp('已保留旧版.*启动失败'),
  )

  assert.deepEqual(
    await target.plugins.handle(
      'plugins.view',
      plugin,
      target.threads,
      target.owner,
    ),
    { title: '库存' },
  )

  const updated = (await install(
    await archive('', undefined, '2'),
    target,
  )) as PluginInfo[]

  assert.equal(
    updated.find(({ manifest }) => manifest.id === 'warehouse')?.enabled,
    true,
  )

  assert.equal(
    (
      (await target.plugins.handle(
        'plugins.view',
        plugin,
        target.threads,
        target.owner,
      )) as { title: string }
    ).title,
    '新版库存',
  )

  assert.equal(readdirSync(join(target.directory, 'installed')).length, 1)

  target.plugins.close()

  const reopened = new WorkspacePlugins(target.directory, {
    conversation: () => undefined,
    enqueue: async () => ({}),
    changed: () => {},
  })

  context.after(() => reopened.close())

  assert.deepEqual(
    await reopened.handle('plugins.view', plugin, target.threads, target.owner),
    { title: '新版库存' },
  )
})

test('损坏、链接、Windows 保留名、大小写冲突和解压超限均拒绝，不留下半安装', async (context) => {
  const target = workspace(context)
  const bad = [
    Buffer.from('not a zip'),
    await archive('', (zip) => zip.symlink('escape', '../../outside')),
    await archive('', (zip) => zip.append('bad', { name: 'NUL.txt' })),
    await archive('', (zip) => {
      zip.append('bad', { name: 'A/x' })

      zip.append('bad', { name: 'a/y' })
    }),
    await archive('', (zip) =>
      zip.append(Buffer.alloc(20 * 1024 * 1024 + 1), { name: 'large' }),
    ),
  ]

  for (const bytes of bad) {
    await assert.rejects(install(bytes, target))

    assert.deepEqual(readdirSync(join(target.directory, 'installed')), [])

    assert.deepEqual(readdirSync(join(target.directory, 'uploads')), [])
  }

  const traversal = await archive('', (zip) =>
    zip.append('bad', { name: 'xx/bad.txt' }),
  )
  let offset = traversal.indexOf('xx/bad.txt')

  while (offset !== -1) {
    traversal.write('../bad.txt', offset)

    offset = traversal.indexOf('xx/bad.txt', offset + 1)
  }

  await assert.rejects(install(traversal, target))

  assert.deepEqual(readdirSync(join(target.directory, 'installed')), [])
})

test('上传绑定连接、限制大小和顺序，未完成不能安装，取消可释放文件', (context) => {
  const target = workspace(context)
  const uploads = new PluginUploads(join(target.directory, 'standalone'))

  context.after(() => uploads.close())

  assert.throws(
    () =>
      uploads.begin(target.owner, {
        name: '插件.zip',
        size: 20 * 1024 * 1024 + 1,
      }),
    new RegExp('20 MB'),
  )

  const { id } = uploads.begin(target.owner, { name: '插件.zip', size: 3 })

  assert.throws(
    () => uploads.chunk({}, { id, offset: 0, data: 'YWJj' }),
    new RegExp('失效'),
  )

  assert.throws(
    () => uploads.chunk(target.owner, { id, offset: 1, data: 'YWJj' }),
    new RegExp('顺序'),
  )

  assert.throws(() => uploads.finish(target.owner, id), new RegExp('完整'))

  uploads.chunk(target.owner, { id, offset: 0, data: 'YWJj' })

  uploads.cancel(target.owner, id)

  assert.deepEqual(readdirSync(join(target.directory, 'standalone')), [])
})
