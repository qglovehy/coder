import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import {
  mkdirSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  knowledgeTransferBytes,
  type KnowledgeBackupExport,
  type KnowledgeBackupRestore,
  type KnowledgeSnapshot,
  type KnowledgeSource,
} from '@coder/protocol/personalKnowledge'
import { PersonalKnowledge } from '../src/services/PersonalKnowledge'
import { KnowledgeOriginals } from '../src/services/KnowledgeOriginals'
import { KnowledgeSources } from '../src/services/KnowledgeSources'
import { KnowledgeStorage } from '../src/services/KnowledgeStorage'
import { AttachmentStore, type StoredAttachment } from '../src/services/AttachmentStore'
import { PersonalAssistant } from '../src/services/PersonalAssistant'
import type { AgentClient } from '../src/websocket/AgentGateway'
import type { AssistantOperation } from '@coder/protocol/assistant'
import { assistantAttachmentScope } from '@coder/protocol/attachments'
import { workspaceKnowledgeCaptureVersion } from '../../../packages/feature-catalog/src/workspace'

const model = { id: 'fixture', label: '测试模型' }
const meta = {
  title: '星图项目制度',
  type: 'work',
  date: '2026-12-05',
  daily: false,
  text: '',
}

test('小R确认归档时复制指定原件，资料编辑可续加附件并回滚失败的修改', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'assistant-capture-originals-'))
  const body = '## 结论\n\n已核对材料'
  const capture = {
    destination: 'source:document',
    title: '资料分析',
    markdown: body,
  }
  let response: unknown
  const models = {
    list: () => [{ id: model.id, label: model.label, efforts: [] }],
    complete: async () => JSON.stringify(response),
  }
  const library = new PersonalKnowledge(models, join(directory, 'library'))
  const store = new AttachmentStore(join(directory, 'uploads'))
  const assistant = new PersonalAssistant(
    join(directory, 'assistant.json'),
    models,
    () => {},
    undefined,
    undefined,
    library,
    undefined,
    store,
  )

  t.after(() => {
    assistant.close()

    store.close()

    library.close()

    rmSync(directory, { recursive: true, force: true })
  })

  const connection = { socket: new EventEmitter() } as AgentClient
  const files = ['GlassStudio.html', '参考.txt'].map((name) => {
    const data = Buffer.from('原始材料：' + name)
    const { id } = store.begin(connection, assistantAttachmentScope, {
      name,
      size: data.length,
      mime: name.endsWith('.html') ? 'text/html' : 'text/plain',
    })

    store.chunk(connection, assistantAttachmentScope, {
      id,
      offset: 0,
      data: data.toString('base64'),
    })

    store.finish(connection, assistantAttachmentScope, id)

    return store.resolve(connection, assistantAttachmentScope, [id])[0]
  })
  const apply = (operation: AssistantOperation, attachments: StoredAttachment[] = []) =>
    assistant.apply(
      { ...operation, requestId: randomUUID(), revision: assistant.state().revision },
      undefined, undefined, undefined, attachments,
    )
  const workspace = { version: workspaceKnowledgeCaptureVersion, context: 'capture-test' }
  const list = (id: string, kind = 'source') =>
    library.handle('knowledge.articleAttachments', { id, kind }) as {
      id: string
      name: string
    }[]

  for (const scenario of [
    { args: {}, expected: files.map(({ name }) => name) },
    { args: { attachmentNames: files[0].name }, expected: [files[0].name] },
    { args: { saveAttachments: false }, expected: [] },
    { args: { attachmentNames: '不在本轮.txt' }, expected: undefined },
  ]) {
    response = { feature: { id: 'knowledge.capture', args: { ...capture, ...scenario.args } } }
    const turn = apply({
      kind: 'send',
      session: 'capture-session',
      text: '分析材料并分类保存到知识库',
      fallback: { id: model.id, effort: '' },
      workspace,
    }, files).turns.at(-1)!

    for (let i = 0; i < 50 && !assistant.state().turns.at(-1)?.completedAt; i++) {
      await delay(5)
    }
    const proposal = assistant.state().turns.at(-1)!

    if (!scenario.expected) {
      assert.equal(proposal.feature, undefined)

      assert.match(proposal.error!, new RegExp('指定附件'))
      continue
    }

    assert.equal(proposal.feature?.status, 'pending')
    const completed = assistant.apply({
      kind: 'feature',
      target: turn.id,
      context: workspace.context,
      status: 'running',
      knowledgeCapture: { markdown: body + '\n\n已修改', attachmentIds: [] },
      requestId: randomUUID(),
      revision: assistant.state().revision,
    }, undefined, undefined, undefined, [], undefined, { images: [] }).turns.at(-1)!

    assert.equal(completed.feature?.status, 'completed')

    assert.equal(completed.feature?.call.args.markdown, body + '\n\n已修改')
    const id = completed.feature?.knowledgeEntry?.id

    if (scenario.expected.length) {
      assert.ok(id)

      assert.deepEqual(list(id).map(({ name }) => name), scenario.expected)
    }
  }

  const records = (library.handle('knowledge.status', {}) as KnowledgeSnapshot).sources
  const single = records.find(({ id }) => list(id).length === 1)!
  const extra = files[1]

  assert.throws(() => library.handle(
    'knowledge.editSource', { id: single.id, title: '' }, undefined, undefined, [extra],
  ))

  assert.deepEqual(list(single.id).map(({ name }) => name), [files[0].name])

  const edit = { ...single, type: 'publication', text: '新增附件后修改的正文' }

  for (let i = 0; i < 2; i++) {
    library.handle('knowledge.editSource', edit, undefined, undefined, [extra])
  }

  const saved = list(single.id)

  assert.equal(
    (library.handle('knowledge.source', { id: single.id }) as { type: string })
      .type,
    'publication',
  )

  assert.deepEqual(saved.map(({ name }) => name), files.map(({ name }) => name))

  const probe = library as unknown as {
    revealArticleFile: (path: string, select: boolean) => Promise<void>
    articleDirectory: (input: { id: string; kind: 'source' }) => string
  }
  const article = { id: single.id, kind: 'source' as const }
  const copied = join(probe.articleDirectory(article), 'article-attachments', saved[1].id, extra.name)

  const reveal = t.mock.method(probe, 'revealArticleFile', async (path, select) => {
    assert.equal(path, copied)

    assert.notEqual(path, extra.path)

    assert.equal(select, true)
  })

  const html = await library.handle('knowledge.articleAttachmentPreview', {
    id: single.id, kind: 'source', attachmentId: saved[0].id,
  }) as { kind: string; page: { format: string; url: string; text: string } }

  assert.equal(html.kind, 'text')

  assert.equal(html.page.format, 'html')

  assert.equal(html.page.url, 'GlassStudio.html')

  assert.match(html.page.text, new RegExp('原始材料'))

  const chunk = library.handle('knowledge.articleAttachmentRead', {
    id: single.id, kind: 'source', attachmentId: saved[0].id, offset: 0,
  }) as { data: string; offset: number }

  assert.equal(chunk.offset, files[0].size)

  assert.equal(Buffer.from(chunk.data, 'base64').toString(), '原始材料：GlassStudio.html')

  rmSync(extra.path)

  if ((library.handle('knowledge.status', {}) as KnowledgeSnapshot).nativeOpen) {
    await library.handle('knowledge.articleAttachmentOpen', {
      ...article, attachmentId: saved[1].id, reveal: true,
    })

    assert.equal(reveal.mock.callCount(), 1)
  }

  assert.deepEqual(await library.handle('knowledge.articleAttachmentOpen', {
    id: single.id, kind: 'source', attachmentId: saved[1].id,
  }), { text: '原始材料：' + extra.name, truncated: false })

  const removal = { ...edit, removeOriginalAttachmentIds: [saved[1].id] }

  assert.throws(() => library.handle('knowledge.editSource', { ...removal, title: '' }))

  assert.deepEqual(list(single.id), saved)

  assert.equal(existsSync(copied), true)

  const removed = library.handle('knowledge.editSource', removal) as {
    removedOriginalAttachmentIds: string[]
  }

  assert.deepEqual(removed.removedOriginalAttachmentIds, [saved[1].id])

  assert.deepEqual(list(single.id), [saved[0]])

  assert.equal(existsSync(copied), false)

  assert.throws(() => library.handle('knowledge.articleAttachmentRead', {
    id: single.id, kind: 'source', attachmentId: saved[1].id, offset: 0,
  }), new RegExp('没有该附件'))

  const documents = { category: 'work', title: '笔记附件', markdown: '原正文' }
  const note = library.handle(
    'knowledge.createNote', documents, undefined, undefined, [files[0]],
  ) as { id: string }
  const [noteAttachment] = list(note.id, 'document')

  library.handle('knowledge.editNote', {
    ...documents,
    ...note,
    markdown: '更新的正文',
    removeOriginalAttachmentIds: [noteAttachment.id],
  })

  assert.deepEqual(list(note.id, 'document'), [])

  assert.deepEqual(list(single.id), [saved[0]])
})

test('资料的随附原件在编辑后仍可打开，保存失败不发布半条记录', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'knowledge-originals-'))
  const library = new PersonalKnowledge(
    { list: () => [], complete: async () => '' },
    join(directory, 'library'),
  )

  t.after(() => {
    library.close()

    rmSync(directory, { recursive: true, force: true })
  })

  const path = join(directory, '验收.txt')
  const text = '附件中的原始记录'

  writeFileSync(path, text)

  const original: StoredAttachment = {
    id: '10000000-0000-4000-8000-000000000001',
    name: '验收.txt',
    path,
    projectId: 'assistant',
    size: Buffer.byteLength(text),
    mime: 'text/plain',
    kind: 'file',
  }
  const args = {
    destination: 'source:document',
    title: '交付分析',
    markdown: '## 结论\n\n保留验收记录',
  }
  const time = Date.now()

  assert.throws(
    () =>
      library.capture(
        args,
        [original, { ...original, size: 1 }],
        'bad-turn',
        time,
      ),
    new RegExp('原附件已变化'),
  )

  assert.equal(
    (library.handle('knowledge.status', {}) as KnowledgeSnapshot).sources
      .length,
    0,
  )

  const saved = library.capture(args, [original], 'test-turn', time)
  const source = library.handle('knowledge.source', saved) as KnowledgeSource
  const [file] = library.handle('knowledge.articleAttachments', {
    ...saved,
    kind: 'source',
  }) as { id: string; name: string; path?: string }[]

  assert.equal(file.name, original.name)

  assert.equal(file.path, undefined)

  library.handle('knowledge.editSource', { ...source, text: '## 更新后的结论' })

  assert.deepEqual(
    await library.handle('knowledge.articleAttachmentOpen', {
      ...saved,
      kind: 'source',
      attachmentId: file.id,
    }),
    { text, truncated: false },
  )

  const other = library.capture(
    { destination: 'work', title: '项目笔记', markdown: '正文' },
    [original],
    'note-turn',
    time,
  )

  await assert.rejects(
    library.handle('knowledge.articleAttachmentOpen', {
      ...other,
      kind: 'document',
      attachmentId: file.id,
    }) as Promise<unknown>,
    new RegExp('此条目没有该附件'),
  )
})

test('助手确认录入校验图片引用，重复提交同一提议只保留首次保存的条目', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'knowledge-capture-'))
  const library = new PersonalKnowledge(
    { list: () => [], complete: async () => '' },
    directory,
  )

  t.after(() => {
    library.close()

    rmSync(directory, { recursive: true, force: true })
  })
  const files = {
    images: [{ name: '截图.png', mime: 'image/png', bytes: Buffer.from([1]) }],
  }
  const draft = {
    destination: 'source:document',
    title: '确认前的标题',
    markdown: '正文\n\n![截图](note-upload:0)',
  }
  const time = Date.now()

  assert.throws(
    () => library.capture(draft, [], 'failed-capture', time, { images: [] }),
    new RegExp('正文图片未上传完整'),
  )

  assert.deepEqual(
    (library.handle('knowledge.status', {}) as KnowledgeSnapshot).sources,
    [],
  )
  const saved = library.capture(draft, [], 'same-capture', time, files)
  const repeated = library.capture(
    { ...draft, markdown: '重复请求的正文' },
    [],
    'same-capture',
    time,
    { images: [] },
  )

  assert.deepEqual(repeated, saved)

  assert.equal(
    (library.handle('knowledge.status', {}) as KnowledgeSnapshot).sources
      .length,
    1,
  )
})

/** Generate a minimal Word document for the library import tests. */
async function word() {
  const archive = createRequire(import.meta.url)('archiver')('zip')
  const output = new PassThrough()
  const chunks: Buffer[] = []
  const result = new Promise<Buffer>((resolve, reject) => {
    output.on('data', (chunk) => chunks.push(chunk))

    output.once('error', reject)

    archive.once('error', reject)

    output.once('end', () => resolve(Buffer.concat(chunks)))
  })

  archive.pipe(output)

  archive.append(
    '<w:document><w:body><w:p><w:r><w:t>星图项目使用两人审批 &amp; 留存记录。</w:t></w:r></w:p></w:body></w:document>',
    { name: 'word/document.xml' },
  )

  await archive.finalize()

  return result
}

/** Send one small file using the same stages as the browser and installed app.
 * @param library 被测的资料库。
 * @param name 上传的原文件名。
 * @param bytes 模拟原件的文件数据。
 * @param title 保存后的资料标题。
 * @param classification Optional source category and speaker attribution.
 */
async function upload(
  library: PersonalKnowledge,
  name: string,
  bytes: Buffer,
  title = meta.title,
  classification?: Pick<KnowledgeSource, 'type' | 'selfSpeaker'>,
) {
  const begin = library.handle('knowledge.fileBegin', {
    name,
    size: bytes.length,
  }) as { id: string }
  const { id } = begin

  assert.ok(id)

  for (
    let offset = 0;
    offset < bytes.length;
    offset += knowledgeTransferBytes
  ) {
    const part = bytes.subarray(offset, offset + knowledgeTransferBytes)
    const chunk = { id, offset, data: part.toString('base64') }

    assert.deepEqual(library.handle('knowledge.fileChunk', chunk), {
      offset: offset + part.length,
    })

    assert.deepEqual(library.handle('knowledge.fileChunk', chunk), {
      offset: offset + part.length,
    })
  }

  return (await library.handle('knowledge.fileFinish', {
    ...meta,
    ...classification,
    title,
    id,
  })) as { id: string }
}

test('整库导出 ZIP 包含原件、笔记截图和其他模块，排除链接及未发布文件', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-knowledge-export-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const desktop = join(directory, '桌面')
  const root = join(directory, 'library')
  const external = join(directory, '外部项目')
  const library = new PersonalKnowledge(
    { list: () => [], complete: async () => '' },
    root,
    undefined,
    undefined,
    async () => desktop,
  )

  mkdirSync(desktop)

  mkdirSync(external)
  const original = await word()

  const saved = await upload(library, '合同.docx', original)
  const project = (await library.handle('knowledge.folderAdd', {
    path: external,
  })) as { id: string }
  const screenshot = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  )
  const note = library.handle(
    'knowledge.createNote',
    {
      category: 'knowledge',
      title: '课程笔记',
      section: '第一节',
      markdown: '![截图](note-upload:0 "[width=240]")',
    },
    {
      images: [{ name: '截图.png', mime: 'image/png', bytes: screenshot }],
    },
  ) as { id: string }
  const created = library.handle('knowledge.document', { id: note.id }) as {
    markdown: string
    images: { id: string }[]
  }
  const [image] = created.images
  const source = library.handle(
    'knowledge.import',
    {
      title: '提示词优化',
      type: 'other',
      date: '2026-12-05',
      daily: false,
      format: 'markdown',
      text: '## <u>提示词</u>\n\n![截图](note-upload:0 "[width=320]")',
    },
    { images: [{ name: '截图.png', mime: 'image/png', bytes: screenshot }] },
  ) as { id: string }

  assert.ok(
    created.markdown.includes('![截图](./' + image.id + ' "[width=240]")'),
  )

  library.handle('knowledge.editNote', {
    id: note.id,
    title: '课程笔记',
    section: '第一节',
    markdown: '课堂记录\n\n![截图](./' + image.id + ' "[width=320]")',
    keepImages: [image.id],
  })

  const [reportId] = note.id.split('/')
  const noteRecord = join(root, 'reports', reportId, 'report.json')
  const noteMetadata = JSON.parse(readFileSync(noteRecord, 'utf8'))
  // Simulate a second screenshot present in the archive but absent from the image list.
  const legacyId = '10000000-0000-4000-8000-000000000001'
  const unrelatedId = '10000000-0000-4000-8000-000000000002'
  const reportDirectory = join(root, 'reports', reportId)

  writeFileSync(join(reportDirectory, legacyId), screenshot)

  writeFileSync(join(reportDirectory, unrelatedId), screenshot)

  writeFileSync(
    join(root, 'reports', note.id + '.md'),
    '\n![截图](./' + legacyId + ')\n',
    { flag: 'a' },
  )

  // Older versions deleted the Markdown and per-category fields without removing the category.
  writeFileSync(
    noteRecord,
    JSON.stringify({ ...noteMetadata, categories: ['knowledge', 'work'] }),
  )

  const report = join(root, 'reports', 'daily-2026-12-05')
  const staging = join(root, 'sources', '.upload-pending')

  mkdirSync(report)

  writeFileSync(join(report, 'daily.md'), '每日总结')

  writeFileSync(
    join(report, 'report.json'),
    JSON.stringify({ date: '2026-12-05', categories: ['daily'] }),
  )

  mkdirSync(staging)

  writeFileSync(join(staging, 'original'), '未上传完成')

  writeFileSync(join(external, 'private.txt'), '项目文件')

  symlinkSync(external, join(root, 'linked-project'), 'junction')

  writeFileSync(
    join(root, 'analysis.json'),
    '{"id":"00000000-0000-4000-8000-000000000001","status":"ready","questions":[],"findings":[]}',
  )

  writeFileSync(join(root, 'settings.json'), '{"dailyEnabled":false}')

  const first = library.handle('knowledge.export', {}) as Promise<{
    name: string
  }>

  await assert.rejects(
    async () => library.handle('knowledge.export', {}),
    new RegExp('正在导出'),
  )

  const { name } = await first
  const zip = await createRequire(import.meta.url)('yauzl').openPromise(
    join(desktop, name),
  )
  const files = new Map<string, Buffer>()

  for await (const entry of zip.eachEntry()) {
    if (entry.fileName.endsWith('/')) {
      continue
    }
    const stream = await zip.openReadStreamPromise(entry)
    const chunks: Buffer[] = []

    for await (const chunk of stream) {
      chunks.push(chunk)
    }

    files.set(entry.fileName, Buffer.concat(chunks))
  }
  const markdown = files
    .get('个人知识库/reports/' + note.id + '.md')!
    .toString()

  assert.match(markdown, new RegExp('课程笔记'))

  assert.ok(
    markdown.includes('课堂记录\n\n![截图](./' + image.id + ' "[width=320]")'),
    markdown,
  )

  assert.deepEqual(
    files.get('个人知识库/reports/' + reportId + '/' + image.id),
    screenshot,
    [...files.keys()].join('\n'),
  )

  assert.equal(
    files.get('个人知识库/reports/daily-2026-12-05/daily.md')?.toString(),
    '每日总结',
  )

  assert.ok(files.has('个人知识库/analysis.json'))

  assert.ok(files.has('个人知识库/settings.json'))

  assert.ok(
    [...files].some(
      ([path, content]) =>
        path.endsWith('/原件 - 合同.docx') && content.equals(original),
    ),
  )

  assert.ok(
    [...files.keys()].every(
      (path) =>
        !new RegExp('\\.upload-|linked-project|private\\.txt').test(path),
    ),
  )

  assert.match(name, new RegExp('^个人知识库 .+\\.zip$'))
  const later = (await library.handle('knowledge.export', {})) as {
    name: string
  }

  assert.notEqual(later.name, name)

  assert.deepEqual(readdirSync(desktop).sort(), [name, later.name].sort())

  const restoredConfig = join(directory, 'private')
  const restoredRoot = join(restoredConfig, 'restored')
  let backupDesktop = restoredConfig

  mkdirSync(restoredConfig)
  const restored = new PersonalKnowledge(
    { list: () => [], complete: async () => '' },
    restoredRoot,
    undefined,
    undefined,
    async () => backupDesktop,
  )
  const old = await upload(restored, '旧合同.docx', original)

  /** Transfer a selected ZIP through the authenticated library protocol.
   * @param bytes ZIP 文件内容。
   */
  function stageBackup(bytes: Buffer) {
    const { id } = restored.handle('knowledge.backupBegin', {
      name: '备份.zip',
      size: bytes.length,
    }) as { id: string }

    assert.ok(id)

    for (
      let offset = 0;
      offset < bytes.length;
      offset += knowledgeTransferBytes
    ) {
      const chunk = bytes.subarray(offset, offset + knowledgeTransferBytes)

      assert.deepEqual(
        restored.handle('knowledge.backupChunk', {
          id,
          offset,
          data: chunk.toString('base64'),
        }),
        { offset: offset + chunk.length },
      )
    }

    return id
  }

  const invalid = stageBackup(original)

  await assert.rejects(
    async () =>
      restored.handle('knowledge.backupRestore', {
        id: invalid,
        confirmed: true,
      }),
    new RegExp('ZIP'),
  )

  assert.ok(
    (restored.handle('knowledge.status', {}) as KnowledgeSnapshot).sources.some(
      ({ id }) => id === old.id,
    ),
  )

  writeFileSync(join(root, 'settings.json'), '{')
  const corrupt = (await library.handle('knowledge.export', {})) as {
    name: string
  }
  const corruptPath = join(desktop, corrupt.name)
  const corruptUpload = stageBackup(readFileSync(corruptPath))

  rmSync(corruptPath)

  await assert.rejects(
    async () =>
      restored.handle('knowledge.backupRestore', {
        id: corruptUpload,
        confirmed: true,
      }),
    new RegExp('备份内容不完整或格式无效'),
  )

  writeFileSync(join(root, 'settings.json'), '{"dailyEnabled":false}')

  // A note with metadata and images is still expected to have its Markdown body.
  rmSync(join(root, 'reports', note.id + '.md'))
  const incomplete = (await library.handle('knowledge.export', {})) as {
    name: string
  }
  const incompletePath = join(desktop, incomplete.name)
  const incompleteUpload = stageBackup(readFileSync(incompletePath))

  rmSync(incompletePath)

  await assert.rejects(
    async () =>
      restored.handle('knowledge.backupRestore', {
        id: incompleteUpload,
        confirmed: true,
      }),
    new RegExp('备份内容不完整或格式无效'),
  )

  const bytes = readFileSync(join(desktop, name))
  const unsafeDesktop = stageBackup(bytes)

  await assert.rejects(
    async () =>
      restored.handle('knowledge.backupRestore', {
        id: unsafeDesktop,
        confirmed: true,
      }),
    new RegExp('桌面位于 CodeR 安装或数据目录内'),
  )

  assert.deepEqual(
    (restored.handle('knowledge.status', {}) as KnowledgeSnapshot).sources.map(
      ({ id }) => id,
    ),
    [old.id],
  )

  backupDesktop = desktop
  const archive = stageBackup(bytes)
  const result = (await restored.handle('knowledge.backupRestore', {
    id: archive,
    confirmed: true,
  })) as { previousBackup: string; detachedFolders: number }

  assert.match(result.previousBackup, new RegExp('^导入前知识库备份 .+\\.zip$'))

  assert.equal(result.detachedFolders, 1)

  assert.deepEqual(
    readdirSync(desktop).sort(),
    [name, later.name, result.previousBackup].sort(),
  )
  const snapshot = restored.handle('knowledge.status', {}) as KnowledgeSnapshot

  assert.equal(
    snapshot.sources.find(({ id }) => id === saved.id)?.file?.name,
    '合同.docx',
  )

  assert.ok(
    snapshot.sources.some(({ id, folder }) => id === project.id && !folder),
  )

  assert.deepEqual(
    await restored.handle('knowledge.folderAdd', { path: external }),
    project,
  )

  assert.deepEqual(
    restored.handle('knowledge.fileRead', { id: saved.id, offset: 0 }),
    {
      data: original.toString('base64'),
      offset: original.length,
    },
  )

  assert.equal(snapshot.settings.dailyEnabled, false)

  const restoredSource = restored.handle('knowledge.source', {
    id: source.id,
  }) as {
    text: string
    images: { id: string; mime: string }[]
  }
  const [picture] = restoredSource.images

  assert.equal(picture.mime, 'image/png')

  assert.equal(
    restoredSource.text,
    '## <u>提示词</u>\n\n![截图](./' + picture.id + ' "[width=320]")',
  )

  assert.deepEqual(
    restored.handle('knowledge.sourceImage', {
      id: source.id,
      imageId: picture.id,
    }),
    { data: screenshot.toString('base64') },
  )

  assert.ok(
    snapshot.documents.some(({ id }) => id === 'daily-2026-12-05/daily'),
  )

  assert.deepEqual(
    JSON.parse(
      readFileSync(
        join(restoredRoot, 'reports', reportId, 'report.json'),
        'utf8',
      ),
    ).categories,
    ['knowledge'],
  )

  assert.deepEqual(
    restored.handle('knowledge.noteImage', { id: note.id, imageId: image.id }),
    {
      data: screenshot.toString('base64'),
    },
  )

  assert.deepEqual(
    restored.handle('knowledge.noteImage', { id: note.id, imageId: legacyId }),
    { data: screenshot.toString('base64') },
  )

  assert.throws(
    () =>
      restored.handle('knowledge.noteImage', {
        id: note.id,
        imageId: unrelatedId,
      }),
    new RegExp('笔记图片不存在'),
  )

  // Simulate removing CodeR's private data and reinstalling with an empty library.
  rmSync(restoredConfig, { recursive: true })

  mkdirSync(restoredConfig)
  const desktopCopy = stageBackup(
    readFileSync(join(desktop, result.previousBackup)),
  )

  assert.deepEqual(
    await restored.handle('knowledge.backupRestore', {
      id: desktopCopy,
      confirmed: true,
    }),
    { previousBackup: undefined, detachedFolders: 0 },
  )

  assert.deepEqual(
    (restored.handle('knowledge.status', {}) as KnowledgeSnapshot).sources.map(
      ({ id }) => id,
    ),
    [old.id],
  )
})

test('服务端整库备份可分块下载和还原，替换前在持久目录保存旧库', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-server-knowledge-'))
  const previousDocker = process.env.CODER_DOCKER
  const models = { list: () => [], complete: async () => '' }

  if (process.platform === 'linux' && previousDocker !== '1') {
    const native = new PersonalKnowledge(models, join(directory, 'native'))
    const status = native.handle('knowledge.status', {}) as KnowledgeSnapshot

    assert.equal(status.desktopExport, false)

    assert.equal(status.backupDownload, true)

    assert.equal(status.backupImport, true)
  }

  process.env.CODER_DOCKER = '1'

  t.after(() => {
    if (previousDocker === undefined) {
      delete process.env.CODER_DOCKER
    } else {
      process.env.CODER_DOCKER = previousDocker
    }

    rmSync(directory, { recursive: true, force: true })
  })
  const source = new PersonalKnowledge(models, join(directory, 'source'))
  const target = new PersonalKnowledge(models, join(directory, 'target'))
  const status = source.handle('knowledge.status', {}) as KnowledgeSnapshot

  assert.equal(status.desktopExport, false)

  assert.equal(status.backupDownload, true)

  assert.equal(status.backupImport, true)

  const original = randomBytes(knowledgeTransferBytes * 2)
  const saved = await upload(source, '项目原件.xlsx', original)
  const old = await upload(target, '旧库.xlsx', Buffer.from('old'))
  const owner = {}
  const download = (await source.handle(
    'knowledge.export',
    {},
    undefined,
    owner,
  )) as KnowledgeBackupExport
  const input = { id: download.id, offset: 0 }

  assert.ok(download.size > knowledgeTransferBytes)

  assert.throws(
    () => source.handle('knowledge.backupRead', input, undefined, {}),
    new RegExp('下载已失效'),
  )

  assert.deepEqual(
    source.handle(
      'knowledge.backupRead',
      { ...input, offset: -1 },
      undefined,
      owner,
    ),
    { error: '文件读取位置无效' },
  )

  const { id } = target.handle('knowledge.backupBegin', download) as {
    id: string
  }

  for (
    let offset = 0;
    offset < download.size;
    offset += knowledgeTransferBytes
  ) {
    const chunk = source.handle(
      'knowledge.backupRead',
      { id: download.id, offset },
      undefined,
      owner,
    ) as { data: string; offset: number }

    assert.deepEqual(
      target.handle('knowledge.backupChunk', { id, offset, data: chunk.data }),
      { offset: chunk.offset },
    )
  }

  await source.handle(
    'knowledge.backupDownloadClose',
    { id: download.id },
    undefined,
    owner,
  )

  assert.throws(
    () => source.handle('knowledge.backupRead', input, undefined, owner),
    new RegExp('下载已失效'),
  )

  await assert.rejects(
    async () => target.handle('knowledge.backupRestore', { id }),
    new RegExp('请确认导入'),
  )

  const restored = (await target.handle('knowledge.backupRestore', {
    id,
    confirmed: true,
  })) as KnowledgeBackupRestore

  assert.equal(
    restored.previousBackupDirectory,
    join(process.env.CODER_CONFIG_DIR!, 'knowledge-backups'),
  )

  assert.ok(restored.previousBackup)
  const previous = readFileSync(
    join(restored.previousBackupDirectory!, restored.previousBackup),
  )
  const snapshot = target.handle('knowledge.status', {}) as KnowledgeSnapshot

  assert.deepEqual(
    snapshot.sources.map(({ id }) => id),
    [saved.id],
  )

  const restoredFile = target.handle('knowledge.fileRead', {
    id: saved.id,
    offset: knowledgeTransferBytes,
  }) as { data: string }

  assert.deepEqual(
    Buffer.from(restoredFile.data, 'base64'),
    original.subarray(knowledgeTransferBytes),
  )

  const rollback = new PersonalKnowledge(models, join(directory, 'rollback'))
  const uploadId = (
    rollback.handle('knowledge.backupBegin', {
      name: restored.previousBackup,
      size: previous.length,
    }) as { id: string }
  ).id

  rollback.handle('knowledge.backupChunk', {
    id: uploadId,
    offset: 0,
    data: previous.toString('base64'),
  })

  await rollback.handle('knowledge.backupRestore', {
    id: uploadId,
    confirmed: true,
  })

  assert.deepEqual(
    (rollback.handle('knowledge.status', {}) as KnowledgeSnapshot).sources.map(
      ({ id }) => id,
    ),
    [old.id],
  )

  const interrupted = (await source.handle(
    'knowledge.export',
    {},
    undefined,
    owner,
  )) as KnowledgeBackupExport

  await source.disconnectBackupDownload(owner)

  assert.throws(
    () =>
      source.handle(
        'knowledge.backupRead',
        { id: interrupted.id, offset: 0 },
        undefined,
        owner,
      ),
    new RegExp('下载已失效'),
  )
})

test('文档原件按 Office 类型保存，可按原名读取，索引覆盖新旧目录', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-office-files-'))
  const models = { list: () => [], complete: async () => '' }
  const library = new PersonalKnowledge(models, directory)
  const root = join(directory, 'sources')
  const samples = [
    ['Word', '合同.docx', await word()],
    ['Excel', '季度表.xlsx', Buffer.from([80, 75, 0, 128, 254])],
    ['PPT', '培训.pptx', Buffer.from([80, 75, 4, 220, 1])],
  ] as const

  t.after(() => rmSync(directory, { recursive: true, force: true }))

  for (const [category, name, bytes] of samples) {
    const { id } = await upload(library, name, bytes, name, {
      type: 'document',
    })
    const parent = join(root, '文档资料', category)
    const [record] = readdirSync(parent)
    const folder = join(parent, record)
    const original = join(folder, '原件 - ' + name)

    assert.ok(record.includes(name))

    assert.deepEqual(readFileSync(original), bytes)

    if (category === 'Word') {
      renameSync(original, join(folder, 'original.docx'))

      renameSync(folder, join(root, id))
    }

    const reopened = new PersonalKnowledge(models, directory)

    assert.deepEqual(reopened.handle('knowledge.fileRead', { id, offset: 0 }), {
      data: bytes.toString('base64'),
      offset: bytes.length,
    })
  }
  const storage = new KnowledgeStorage(directory)
  const sources = new KnowledgeSources(
    storage,
    new KnowledgeOriginals(() => root),
    () => false,
  )

  assert.equal(sources.writeIndex(), root)
  const index = readFileSync(join(root, '资料索引.md'), 'utf8')

  assert.match(index, new RegExp('## 文档资料 \\/ Word'))

  assert.match(
    index,
    new RegExp('\\[合同\\.docx\\]\\(\\.\\/[a-f\\d]{64}\\/\\)'),
  )

  assert.match(index, new RegExp('## 文档资料 \\/ Excel'))

  assert.match(index, new RegExp('## 文档资料 \\/ PPT'))
})

/** Wait for the asynchronous answer without sending any model content in a test failure.
 * @param library 被测的资料库。
 * @param id 问答任务标识。
 */
test('uses a WeChat transcript and its speaker attribution as cited profile evidence', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-chat-profile-'))
  const text = '小周：先看交付风险。\n小李：我同意。'
  let citeReview = false
  const library = new PersonalKnowledge(
    {
      list: () => [model],
      complete: async (_id, _instruction, input) => {
        const [source, review] = JSON.parse(input).sources

        assert.equal(source.text, text)

        assert.equal(source.selfSpeaker, '小周')

        assert.equal(review.text, '复盘记录显示提前评估了交付风险。')

        return JSON.stringify({
          findings: [
            {
              category: 'reasoning',
              markdown: '提议先评估风险。',
              sources: citeReview
                ? [source.id, review.id]
                : [source.id, source.id],
            },
          ],
        })
      },
    },
    directory,
  )

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { id } = await upload(
    library,
    '对话.txt',
    Buffer.from(text),
    '交付讨论',
    { type: 'conversation', selfSpeaker: '小周' },
  )

  const review = library.handle('knowledge.import', {
    ...meta,
    title: '项目复盘',
    text: '复盘记录显示提前评估了交付风险。',
  }) as { id: string }
  const request = { modelId: model.id, sourceIds: [id, review.id] }

  assert.throws(
    () =>
      library.handle('knowledge.analyze', { ...request, sourceIds: [id, id] }),
    new RegExp('至少需要两份'),
  )

  library.handle('knowledge.analyze', request)

  for (let attempt = 0; attempt < 80; attempt++) {
    const { analysis } = library.handle(
      'knowledge.status',
      {},
    ) as KnowledgeSnapshot

    if (analysis?.status !== 'running') {
      if (!citeReview) {
        assert.equal(analysis?.status, 'failed')

        assert.match(analysis.error || '', new RegExp('只引用了一份'))

        citeReview = true

        library.handle('knowledge.analyze', request)

        continue
      }

      assert.equal(analysis?.status, 'ready')

      assert.deepEqual(analysis.findings[0].sources, [id, review.id])

      return
    }

    await delay(10)
  }

  assert.fail('聊天记录画像分析超时')
})

test('preserves Word and unfamiliar formats and searches files and manually saved notes', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-knowledge-files-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const library = new PersonalKnowledge(
    { list: () => [], complete: async () => '' },
    directory,
  )
  const docx = await word()
  const saved = await upload(library, '制度.docx', docx)
  const binary = Buffer.from([0, 255, 128, 10, 0])
  const attachment = await upload(library, '任意扩展.abc', binary, '无关记账')

  assert.deepEqual(
    library.handle('knowledge.fileRead', { id: saved.id, offset: 0 }),
    { data: docx.toString('base64'), offset: docx.length },
  )

  assert.deepEqual(
    library.handle('knowledge.fileRead', { id: attachment.id, offset: 0 }),
    { data: binary.toString('base64'), offset: binary.length },
  )
  const state = library.handle('knowledge.status', {}) as KnowledgeSnapshot

  assert.equal(state.sources.find(({ id }) => id === attachment.id)?.bytes, 0)

  assert.ok(state.sources.find(({ id }) => id === saved.id)?.bytes)

  assert.deepEqual(
    library.handle('knowledge.fileRead', { id: saved.id, offset: -1 }),
    { error: '文件读取位置无效' },
  )

  const note = library.handle('knowledge.createNote', {
    category: 'work',
    title: '星图项目发版',
    markdown: '星图项目周五发版。',
  }) as { id: string }

  const matching = (await library.handle('knowledge.search', {
    query: '星图项目周五发版',
  })) as { entries: { id: string }[] }

  assert.ok(matching.entries.some(({ id }) => id === note.id))

  library.handle('knowledge.import', {
    ...meta,
    title: '独立链接',
    type: 'cloud',
    url: 'https://example.com/?secret=' + encodeURIComponent('秘密访问口令'),
  })

  for (let index = 0; index < 42; index++) {
    library.handle('knowledge.createNote', {
      category: 'work',
      title: '记录 ' + index,
      markdown: '分页测试关键词',
    })
  }
  const page = (await library.handle('knowledge.search', {
    query: '分页测试关键词',
  })) as { entries: { id: string }[]; next: number }

  assert.equal(page.entries.length, 40)
  const rest = (await library.handle('knowledge.search', {
    query: '分页测试关键词',
    offset: page.next,
  })) as typeof page

  assert.equal(rest.next, null)

  assert.equal(
    new Set([...page.entries, ...rest.entries].map((item) => item.id)).size,
    42,
  )
})

test('registers project paths and retrieves current evidence from the original directory', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-knowledge-folder-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const project = join(directory, 'project')
  const notes = join(project, '设计')
  const dependencies = join(project, 'node_modules')

  mkdirSync(notes, { recursive: true })

  mkdirSync(dependencies)

  writeFileSync(join(notes, 'ERP 改造.md'), 'ERP 改造在周五验证。')

  writeFileSync(join(dependencies, 'ERP.md'), '依赖缓存中的无关内容')
  const library = new PersonalKnowledge(
    {
      list: () => [model],
      complete: async (_id, _instruction, input) => {
        const { evidence } = JSON.parse(input)

        assert.equal(evidence.length, 1)

        assert.match(evidence[0].text, new RegExp('ERP 改造在周五验证'))

        assert.doesNotMatch(
          input,
          new RegExp('依赖缓存|coder-knowledge-folder'),
        )

        return JSON.stringify({ answer: '周五验证 [1]', citations: [1] })
      },
    },
    join(directory, 'library'),
  )

  const created = (await library.handle('knowledge.folderAdd', {
    path: project,
  })) as { id: string }
  const { id } = created

  assert.deepEqual(
    await library.handle('knowledge.folderAdd', {
      path: project,
      date: '2026-01-01',
    }),
    created,
  )

  const state = library.handle('knowledge.status', {}) as KnowledgeSnapshot

  assert.deepEqual(state.sources[0].folder, { path: project })

  assert.ok(
    readdirSync(join(directory, 'library', 'sources'), {
      recursive: true,
    }).every((name) => !String(name).includes('ERP 改造.md')),
  )

  writeFileSync(
    join(notes, 'ERP 改造.md'),
    'ERP 改造在周五验证。新增验收记录。',
  )
  const listed = (await library.handle('knowledge.folderList', {
    id,
    path: '设计',
  })) as { entries: { name: string; path: string }[] }
  const relative = listed.entries[0].path

  assert.equal(listed.entries[0].name, 'ERP 改造.md')
  const preview = (await library.handle('knowledge.folderPreview', {
    id,
    path: relative,
  })) as { text: string }

  assert.match(preview.text, new RegExp('新增验收记录'))

  await assert.rejects(
    library.handle('knowledge.folderPreview', {
      id,
      path: '../outside',
    }) as Promise<unknown>,
    new RegExp('路径无效'),
  )

  library.handle('knowledge.import', {
    ...meta,
    text: 'ERP 私人资料不应参与项目问答',
  })

  const context = await library.conversationContext('ERP 改造什么时候验证？', [
    'folder:' + id,
  ])

  assert.match(context ?? '', new RegExp('新增验收记录'))

  assert.doesNotMatch(context ?? '', new RegExp('依赖缓存|私人资料'))

  assert.deepEqual(library.handle('knowledge.deleteSource', { id }), { id })

  assert.deepEqual(library.handle('knowledge.deleteSource', { id }), { id })

  assert.throws(
    () => library.handle('knowledge.source', { id }),
    new RegExp('资料不存在'),
  )

  assert.match(
    readFileSync(join(notes, 'ERP 改造.md'), 'utf8'),
    new RegExp('周五'),
  )
})

test('requires confirmation for large uploaded files and only registers large project paths', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-import-size-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const project = join(directory, 'project')
  const file = join(project, 'large.bin')

  mkdirSync(project)

  writeFileSync(file, '')
  const size = 1024 ** 3 + 1

  truncateSync(file, size)
  const library = new PersonalKnowledge(
    { list: () => [], complete: async () => '' },
    join(directory, 'library'),
  )

  const registered = (await library.handle('knowledge.folderAdd', {
    path: project,
  })) as { id: string }

  assert.ok(registered.id)

  assert.match(
    (
      library.handle('knowledge.fileBegin', { name: 'large.bin', size }) as {
        error: string
      }
    ).error,
    new RegExp('确认添加'),
  )

  assert.equal(
    (library.handle('knowledge.status', {}) as KnowledgeSnapshot).sources
      .length,
    1,
  )

  assert.equal(library.busy, false)
})
