import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import ts from 'typescript'
import { effectScope, nextTick, ref } from 'vue'
import {
  composerContext,
  readComposerArchive,
  writeComposerArchive,
} from '../src/services/composerDrafts'
import type {
  AttachmentDraft,
  useAttachments,
} from '../src/composables/useAttachments'
import type { QueuedPrompt } from '../src/composables/usePromptQueue'
import type { useComposerDrafts } from '../src/composables/useComposerDrafts'
import type { RemotePromptDraft } from '../src/composables/useRemotePromptDrafts'
import type { DraftFileMetadata } from '../src/services/draftFiles'

/** 隔离实际手机文件与配置存储，运行真实草稿协调逻辑。
 * @param disk 重启前后共用的配置和二进制文件仓库。
 */
function fixture(disk: {
  json: string
  files: Map<string, string>
  failWrite?: boolean
  failFile?: boolean
  copyGate?: Promise<void>
}) {
  const path = new URL(
    '../src/composables/useComposerDrafts.ts',
    import.meta.url,
  )
  const originalRequire = createRequire(path)
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText
  const closing: (() => void)[] = []
  const hidden: (() => void)[] = []
  const warnings: unknown[] = []
  const deleted: string[] = []
  const text = ref('')
  const files = ref<AttachmentDraft[]>([])
  const queue = ref<QueuedPrompt[]>([])
  const remoteQueue = ref<RemotePromptDraft[]>([])
  const context = ref(composerContext('pc-1', 'project', 'one'))
  let sequence = 0
  const mocks: Record<string, unknown> = {
    vue: {
      ...originalRequire('vue'),
      onBeforeUnmount: (callback: () => void) => closing.push(callback),
    },
    '@dcloudio/uni-app': {
      onHide: (callback: () => void) => hidden.push(callback),
    },
    '../services/message': {
      message: { warning: (value: unknown) => warnings.push(value) },
    },
    '../services/composerDrafts': {
      readComposerArchive: () => readComposerArchive(() => disk.json),
      writeComposerArchive: (
        value: Parameters<typeof writeComposerArchive>[0],
      ) =>
        writeComposerArchive(value, (_, json) => {
          if (disk.failWrite) {
            throw new Error('存储空间不足')
          }

          disk.json = json
        }),
    },
    '../services/draftFiles': {
      saveDraftFile: async (source: AttachmentDraft['source']) => {
        await disk.copyGate

        if (disk.failFile) {
          throw new Error('文件保存失败')
        }
        const id = 'private-file-' + ++sequence

        disk.files.set(id, await source.read())

        return { kind: 'app', id }
      },
      loadDraftFile: async (metadata: DraftFileMetadata) => {
        const id = metadata.reference?.id || ''

        if (!disk.files.has(id)) {
          throw new Error('保存的附件已丢失')
        }

        return {
          ...metadata,
          durable: metadata.reference,
          preview: id,
          read: async () => disk.files.get(id)!,
          dispose: () => {},
        }
      },
      deleteDraftFile: async (reference: { id: string }) => {
        deleted.push(reference.id)

        disk.files.delete(reference.id)
      },
    },
  }

  mocks['../store/composer'] = {
    useComposerStore: () => ({
      load: () =>
        (
          mocks['../services/composerDrafts'] as {
            readComposerArchive: typeof readComposerArchive
          }
        ).readComposerArchive(),
      save: (archive: Parameters<typeof writeComposerArchive>[0]) =>
        (
          mocks['../services/composerDrafts'] as {
            writeComposerArchive: typeof writeComposerArchive
          }
        ).writeComposerArchive(archive),
    }),
  }
  const module = {
    exports: {} as { useComposerDrafts: typeof useComposerDrafts },
  }

  new Script(compiled).runInNewContext({
    exports: module.exports,
    module,
    require: (id: string) => mocks[id] ?? originalRequire(id),
    Error,
  })
  const scope = effectScope()
  const attachments = {
    files,
    take: () => {
      const previous = files.value

      files.value = []

      return previous
    },
    restore: (selected: AttachmentDraft[]) => {
      files.value = [...selected]
    },
  } as unknown as ReturnType<typeof useAttachments>
  const drafts = scope.run(() =>
    module.exports.useComposerDrafts({
      text,
      attachments,
      queue,
      remoteQueue,
      context: () => context.value,
    }),
  )!

  return {
    text,
    files,
    queue,
    remoteQueue,
    context,
    drafts,
    warnings,
    deleted,
    hide: () => hidden.forEach((callback) => callback()),
    close: () => {
      closing.forEach((callback) => callback())

      scope.stop()
    },
  }
}

test('待发送草稿只能移入空目录，原目录和目标目录的内容互相隔离', async () => {
  const disk = { json: '', files: new Map<string, string>() }
  const local = fixture(disk)
  const source = local.context.value
  const occupied = composerContext('pc-1', 'occupied')
  const empty = composerContext('pc-1', 'empty')

  try {
    local.context.value = occupied

    await nextTick()

    local.text.value = '目标目录的已有草稿'

    local.context.value = source

    await nextTick()

    local.text.value = '准备派发的任务'

    assert.equal(local.drafts.canTransferTo(occupied), false)

    assert.equal(local.drafts.canTransferTo(empty), true)

    local.context.value = empty

    local.drafts.select(empty, true)

    assert.equal(local.text.value, '准备派发的任务')
    const saved = readComposerArchive(() => disk.json).drafts

    assert.equal(saved[occupied].text, '目标目录的已有草稿')

    assert.equal(saved[empty].text, '准备派发的任务')

    assert.equal(saved[source], undefined)
  } finally {
    local.close()
  }
})

/** 创建独立文件草稿用于验证所有权转移和恢复。
 * @param key 文件唯一标识。
 */
function image(key: string): AttachmentDraft {
  return {
    key,
    name: '截图.png',
    size: 3,
    mime: 'image/png',
    preview: 'temporary-preview',
    status: 'ready',
    progress: 0,
    error: '',
    removed: false,
    source: {
      name: '截图.png',
      size: 3,
      mime: 'image/png',
      preview: 'temporary-preview',
      read: async () => 'YWJj',
      dispose: () => {},
    },
  }
}

/** 等待元数据观察和异步文件复制完成。 */
async function settle() {
  for (let index = 0; index < 5; index++) {
    await nextTick()

    await Promise.resolve()
  }
}

test('旧 CLI 草稿与附件迁入统一会话，队列同时迁移，重复打开不覆盖新输入', async () => {
  const disk = { json: '', files: new Map<string, string>() }
  const app = fixture(disk)
  const previous = app.context.value
  const next = composerContext('pc-1', 'project', 'unified-chat')

  try {
    app.text.value = '旧聊天草稿'

    app.files.value.push(image('legacy-image'))

    app.queue.value.push({
      id: 'legacy-queue',
      context: previous,
      text: '待发送内容',
      model: 'model',
      effort: 'high',
      attachments: [],
      status: 'error',
      error: '等待确认',
    })

    await settle()

    app.context.value = next

    await settle()

    app.drafts.migrate(next, previous)

    assert.equal(app.text.value, '旧聊天草稿')

    assert.equal(app.files.value[0].key, 'legacy-image')

    assert.equal(app.queue.value[0].context, next)

    app.text.value = '统一聊天的新输入'

    app.drafts.migrate(next, previous)

    assert.equal(app.text.value, '统一聊天的新输入')

    assert.equal(
      readComposerArchive(() => disk.json).drafts[previous],
      undefined,
    )
  } finally {
    app.close()
  }
})

test('输入框与全部引导按电脑和会话隔离，重启恢复文件，配置不包含附件内容', async () => {
  const disk = { json: '', files: new Map<string, string>() }
  const app = fixture(disk)

  app.text.value = '会话一草稿'

  app.files.value.push(image('photo-one'))

  await settle()

  app.queue.value.push({
    id: 'queue-one',
    provider: 'codex2',
    context: app.context.value,
    text: '尚未发送的引导',
    afterCompaction: 'steer',
    attachments: [image('queue-photo')],
    model: 'model',
    effort: 'high',
    fast: true,
    status: 'pending',
    error: '',
  })

  await settle()

  app.context.value = composerContext('pc-1', 'project', 'two')

  await settle()

  assert.equal(app.text.value, '')

  assert.equal(app.files.value.length, 0)

  app.text.value = '会话二草稿'

  app.context.value = composerContext('pc-2', 'project', 'one')

  await settle()

  app.text.value = '另一台电脑的草稿'

  app.close()

  assert.doesNotMatch(
    disk.json,
    new RegExp('YWJj|temporary-preview|read|dispose'),
  )

  assert.equal(disk.files.size, 2)
  const reopened = fixture(disk)

  await settle()

  assert.equal(reopened.text.value, '会话一草稿')

  assert.equal(await reopened.files.value[0].source.read(), 'YWJj')

  assert.equal(reopened.queue.value[0].text, '尚未发送的引导')

  assert.equal(reopened.queue.value[0].provider, 'codex2')

  assert.equal(reopened.queue.value[0].afterCompaction, 'steer')

  assert.equal(
    await reopened.queue.value[0].attachments[0].source.read(),
    'YWJj',
  )

  reopened.context.value = composerContext('pc-1', 'project', 'two')

  await settle()

  assert.equal(reopened.text.value, '会话二草稿')

  reopened.close()
})

test('附件转入队列再回填不被删除，明确移除后提交元数据再清理文件', async () => {
  const disk = { json: '', files: new Map<string, string>() }
  const app = fixture(disk)

  app.files.value.push(image('photo'))

  await settle()
  const attached = app.files.value[0]

  app.queue.value.push({
    id: 'queue',
    context: app.context.value,
    text: '引导',
    attachments: [attached],
    model: '',
    effort: '',
    status: 'pending',
    error: '',
  })

  app.files.value = []

  await settle()

  assert.equal(disk.files.size, 1)
  const entry = app.queue.value[0]

  app.queue.value = []

  app.files.value = entry.attachments

  app.text.value = entry.text

  await settle()

  assert.equal(await app.files.value[0].source.read(), 'YWJj')

  assert.equal(app.deleted.length, 0)

  app.files.value[0].removed = true

  app.files.value = []

  await settle()

  assert.equal(disk.files.size, 0)

  assert.equal(
    JSON.parse(disk.json).drafts[app.context.value].attachments.length,
    0,
  )

  app.close()
})

test('未确认的发送恢复为需手动重试，丢失文件保留错误条目', async () => {
  const key = composerContext('pc-1', 'project', 'one')
  const disk = {
    json: JSON.stringify({
      version: 1,
      drafts: {
        [key]: {
          text: '原文',
          attachments: [
            {
              key: 'lost',
              name: '丢失.png',
              size: 3,
              mime: 'image/png',
              reference: { kind: 'app', id: 'lost-file' },
            },
          ],
        },
      },
      queue: [
        {
          id: 'sending',
          context: key,
          text: '发送未确认',
          attachments: [],
          model: '',
          effort: '',
          status: 'sending',
          error: '',
        },
      ],
    }),
    files: new Map<string, string>(),
  }
  const app = fixture(disk)

  await settle()

  assert.equal(app.queue.value[0].status, 'error')

  assert.match(app.queue.value[0].error, new RegExp('手动重试'))

  assert.equal(app.files.value[0].status, 'error')

  await assert.rejects(app.files.value[0].source.read(), new RegExp('丢失'))

  assert.equal(app.text.value, '原文')

  app.close()
})

test('新聊天首次创建会话将草稿迁移，存储失败不删除附件或已有存档', async () => {
  const disk = { json: '', files: new Map<string, string>(), failWrite: false }
  const app = fixture(disk)

  app.context.value = composerContext('pc-1', 'project')

  await settle()

  app.text.value = '新聊天'

  app.files.value.push(image('new-photo'))

  await settle()

  await app.drafts.promote(async () => {
    app.context.value = composerContext('pc-1', 'project', 'created')

    await nextTick()
  })

  assert.equal(app.text.value, '新聊天')

  assert.equal(app.files.value.length, 1)

  assert.equal(
    JSON.parse(disk.json).drafts[composerContext('pc-1', 'project')],
    undefined,
  )
  const saved = disk.json

  disk.failWrite = true

  app.files.value = []

  await settle()

  assert.equal(disk.json, saved)

  assert.equal(disk.files.size, 1)

  assert.ok(app.warnings.length)

  app.close()
})

test('损坏的草稿不被覆盖，文件保存失败不产生持续重试', async () => {
  const broken = { json: '{broken', files: new Map<string, string>() }
  const app = fixture(broken)

  app.text.value = '新输入'

  app.close()

  assert.equal(broken.json, '{broken')

  assert.equal(app.warnings.length, 1)
  const disk = { json: '', files: new Map<string, string>(), failFile: true }
  const second = fixture(disk)

  second.files.value.push(image('unsaved'))

  await settle()

  assert.equal(second.warnings.length, 1)

  assert.equal(
    JSON.parse(disk.json).drafts[second.context.value].attachments.length,
    1,
  )

  second.close()
})

test('附件复制完成晚于页面退出也补写引用，复制中不删除原文件', async () => {
  let complete!: () => void
  const disk = {
    json: '',
    files: new Map<string, string>(),
    copyGate: new Promise<void>((resolve) => {
      complete = resolve
    }),
  }
  const app = fixture(disk)
  const file = image('late-file')
  let released = 0

  file.source.dispose = () => released++

  app.files.value.push(file)

  await nextTick()

  app.close()

  assert.equal(released, 0)

  complete()

  await settle()

  assert.equal(released, 1)

  assert.ok(
    JSON.parse(disk.json).drafts[app.context.value].attachments[0].reference,
  )

  assert.equal(disk.files.size, 1)
})

test('保存附件不会提前删除仍用于上传读取的临时文件', async () => {
  const app = fixture({ json: '', files: new Map<string, string>() })
  const file = image('uploading-file')
  let released = 0

  file.status = 'uploading'

  file.source.dispose = () => released++

  app.files.value.push(file)

  await settle()

  assert.equal(released, 0)

  assert.equal(await app.files.value[0].source.read(), 'YWJj')

  app.files.value[0].source.dispose()

  app.files.value[0].removed = true

  app.files.value = []

  await settle()

  assert.equal(released, 1)

  app.close()
})

test('已交给电脑的待发送引导保留本机文件，重启可恢复，执行后删除持久文件', async () => {
  const disk = { json: '', files: new Map<string, string>() }
  const first = fixture(disk)
  const file = image('remote-file')

  first.files.value.push(file)

  await settle()

  first.remoteQueue.value.push({
    id: 'remote',
    context: first.context.value,
    text: '修改截图',
    attachments: [first.files.value[0]],
    model: '',
    effort: '',
    status: 'pending',
    error: '',
    remoteAttachments: [
      {
        id: 'uploaded',
        name: file.name,
        size: file.size,
        mime: file.mime,
        kind: 'image',
      },
    ],
  })

  first.files.value = []

  await settle()

  assert.equal(disk.files.size, 1)

  assert.equal(first.deleted.length, 0)

  first.close()
  const second = fixture(disk)

  await settle()

  assert.equal(second.remoteQueue.value.length, 1)

  assert.equal(
    await second.remoteQueue.value[0].attachments[0].source.read(),
    'YWJj',
  )

  second.remoteQueue.value = []

  await settle()

  assert.equal(disk.files.size, 0)

  assert.equal(second.deleted.length, 1)

  second.close()
})
