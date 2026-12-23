import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('确认导入后显示加载并拦截重复操作，导入失败后恢复按钮', async (context) => {
  let confirmed = false
  let finishRestore!: (response: Response) => void
  const archive = new Blob(['test backup'], { type: 'application/zip' })
  const pick = context.mock.fn(async () => [
    {
      name: 'backup.zip',
      size: archive.size,
      blob: archive,
      dispose: context.mock.fn(),
    },
  ])
  const fetchBackup = context.mock.fn((path: string, options: RequestInit) => {
    assert.equal(path, '/container/backup')

    assert.equal(options.body, archive)

    return new Promise<Response>((resolve) => {
      finishRestore = resolve
    })
  })
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/settings/DockerBackupCard.vue',
      import.meta.url,
    ),
    {
      '@/store/preferences': {
        usePreferencesStore: () => ({
          agentUrl: 'ws://localhost/agent',
          agentToken: 'test-token',
        }),
      },
      '@/services/attachmentPicker': { pickAttachments: pick },
      '@/services/dialog': { showDialog: async () => ({ confirm: confirmed }) },
      '@/services/message': { message: { success: context.mock.fn() } },
    },
    {
      Error,
      URL,
      window: { location: new URL('http://localhost/') },
      fetch: fetchBackup,
    },
    'h5',
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () => h(component, { connected: true }),
  })

  app.mount(root)

  context.after(() => app.unmount())
  const restore = find(
    root,
    (item) => item.type === 'button' && item.text.includes('导入配置备份'),
  )!
  const download = find(
    root,
    (item) => item.type === 'button' && item.text.includes('下载配置备份'),
  )!
  const importFile = restore.props.onClick as () => Promise<void>

  await importFile()

  assert.equal(fetchBackup.mock.callCount(), 0)

  assert.equal(restore.props.loading, false)

  confirmed = true
  const pending = importFile()

  await new Promise<void>((ready) => setImmediate(ready))

  assert.equal(restore.props.loading, true)

  assert.equal(restore.props.disabled, true)

  assert.equal(download.props.disabled, true)

  assert.match(restore.text, new RegExp('正在导入'))

  await importFile()

  assert.equal(pick.mock.callCount(), 2)

  assert.equal(fetchBackup.mock.callCount(), 1)

  finishRestore(Response.json({ error: '备份格式无效' }, { status: 422 }))

  await pending

  await nextTick()

  assert.equal(restore.props.loading, false)

  assert.equal(restore.props.disabled, false)

  assert.equal(download.props.disabled, false)

  assert.equal(
    find(root, (item) => item.props.role === 'alert')?.text,
    '备份格式无效',
  )
})
