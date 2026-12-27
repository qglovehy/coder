import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, onMounted, ref, type SetupContext } from 'vue'
import type {
  KnowledgeNoteDraft,
  KnowledgePreviewEntry,
} from '../src/pages/workspace/components/knowledge/knowledgePreview'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

const directory = new URL(
  '../src/pages/workspace/components/knowledge/',
  import.meta.url,
)
const empty = { render: () => null }
const richEditor = {
  props: ['initialMarkdown', 'previewMarkdown', 'preview', 'readonly'],
  emits: ['ready', 'change'],
  setup: (props: Record<string, unknown>, { emit }: SetupContext) => {
    onMounted(() => emit('ready'))

    return () =>
      h('rich-editor', {
        ...props,
        onChange: (value: string) => emit('change', value),
      })
  },
}
const input = {
  props: ['modelValue', 'label'],
  emits: ['update:modelValue'],
  setup:
    (props: Record<string, unknown>, { emit }: SetupContext) =>
    () =>
      h('input', {
        ...props,
        onInput: (value: string) => emit('update:modelValue', value),
      }),
}
const component = compileComponent(new URL('KnowledgePreview.vue', directory), {
  '@/components/AppInput.vue': input,
  '@/components/AppLoadingState.vue': empty,
  '@/components/AppRichTextEditor.vue': richEditor,
  '@/components/AppFormDialog.vue': {
    props: ['title', 'scrollBody'],
    setup:
      (props: Record<string, unknown>, { slots, emit }: SetupContext) =>
      () =>
        h('dialog', { ...props, onClose: () => emit('close') }, [
          slots.heading?.() ?? h('text', props.title as string),
          slots.default?.(),
          slots.footer?.(),
        ]),
  },
  '@/components/AppSwitch.vue': empty,
  '@/components/AppSelect.vue': input,
  '@/composables/useWebPage': { useWebPage: () => ({ articleFile: ref() }) },
  '@/composables/useAttachments': {
    useAttachments: () => ({
      files: ref([]),
      picking: ref(false),
      error: ref(''),
    }),
  },
  './KnowledgeImport.vue': empty,
  './KnowledgeSourceHeading.vue': empty,
  './KnowledgeProjectFolder.vue': empty,
  './KnowledgeArticleAttachments.vue': empty,
  './KnowledgeNoteEditor.vue': compileComponent(
    new URL('KnowledgeNoteEditor.vue', directory),
    {
      '@/components/AppRichTextEditor.vue': richEditor,
      '@/components/RichTextPreview.vue': empty,
      './useKnowledgeImages': {
        useKnowledgeImages: () => ({
          imageSources: ref({}),
          picking: ref(false),
          failed: ref(false),
          error: ref(''),
          markSaved() {},
          draft: (markdown: string) => ({
            markdown,
            uploadedSources: [],
            upload: async () => [],
          }),
        }),
      },
    },
  ),
})

/** Mount the real note dialog with platform controls and persistence isolated.
 * @param entry Note returned by the library read request.
 * @param loading Whether the body request is still pending.
 */
function mount(entry: KnowledgePreviewEntry, loading = false) {
  const root = node('root')
  const preview = ref(entry)
  const pending = ref(loading)
  const connected = ref(true)
  const writes: { id?: string; draft: KnowledgeNoteDraft }[] = []
  let closes = 0
  let fail = false
  const app = renderer().createApp({
    render: () =>
      h(component, {
        preview: preview.value,
        loading: pending.value,
        sections: ['学习'],
        sources: [],
        editingSource: false,
        notePage: true,
        dailyAvailable: false,
        busy: false,
        connected: connected.value,
        preferredFormatModel: '',
        persistNote: async (draft: KnowledgeNoteDraft, id?: string) => {
          if (fail) {
            throw new Error('保存失败，请重试')
          }

          writes.push({ id, draft })

          return { id: id || 'created-note' }
        },
        onClose: () => closes++,
      }),
  })

  app.mount(root)

  return {
    root,
    preview,
    pending,
    connected,
    writes,
    get closes() {
      return closes
    },
    set fail(value: boolean) {
      fail = value
    },
    unmount: () => app.unmount(),
  }
}

/** Wait for editor readiness, saved revision tracking and asynchronous persistence. */
async function settle() {
  await nextTick()

  await new Promise((resolve) => setImmediate(resolve))

  await nextTick()
}

/** Activate an existing dialog action by its visible label.
 * @param root Mounted dialog tree.
 * @param label Existing action label.
 */
function click(root: ReturnType<typeof node>, label: string) {
  const button = find(
    root,
    (item) => item.type === 'button' && item.text.trim() === label,
  )

  assert.ok(button, label)

  assert.equal(button.props.disabled, false, label + ' is enabled')

  ;(button.props.onClick as () => void)()
}

for (const formattedMarkdown of [
  undefined,
  '# 已有笔记\n\n## 整理结果\n\n**重点**',
]) {
  test(`已有笔记默认预览且不产生保存请求：${formattedMarkdown ? '格式化正文' : '原始 Markdown'}`, async () => {
    const fixture = mount({
      documentId: 'existing',
      title: '已有笔记',
      section: '学习',
      text: '# 已有笔记\n\n## 章节\n\n**正文**',
      formattedMarkdown,
    })

    try {
      await settle()
      const editor = find(fixture.root, 'rich-editor')!

      assert.equal(editor.props.preview, true)

      assert.equal(
        editor.props.previewMarkdown,
        formattedMarkdown && '## 整理结果\n\n**重点**',
      )

      assert.ok(
        find(
          fixture.root,
          (item) => item.type === 'text' && item.text === '已有笔记',
        ),
      )

      assert.equal(find(fixture.root, 'input'), undefined)

      assert.equal(find(fixture.root, 'dialog')?.props.scrollBody, true)

      await new Promise((resolve) => setTimeout(resolve, 1300))

      assert.equal(fixture.writes.length, 0)

      click(fixture.root, '继续编辑')

      await settle()

      assert.equal(find(fixture.root, 'rich-editor')?.props.preview, false)

      click(fixture.root, '保存并关闭')

      await settle()

      assert.equal(fixture.closes, 1)

      assert.equal(fixture.writes.length, 0)
    } finally {
      fixture.unmount()
    }
  })
}

test('编辑保存后重新打开显示更新的预览，失败时保留草稿并允许重试', async () => {
  const fixture = mount({
    documentId: 'existing',
    title: '原标题',
    text: '原正文',
  })

  try {
    await settle()

    click(fixture.root, '继续编辑')

    await settle()

    ;(
      find(fixture.root, (item) => item.props.label === '条目标题')!.props
        .onInput as (value: string) => void
    )('更新标题')

    ;(
      find(fixture.root, 'rich-editor')!.props.onChange as (
        value: string,
      ) => void
    )('## 更新正文\n\n**重点**')

    await settle()

    fixture.fail = true

    click(fixture.root, '保存并关闭')

    await settle()

    assert.equal(fixture.closes, 0)

    assert.equal(fixture.writes.length, 0)

    assert.ok(
      find(
        fixture.root,
        (item) => item.props.role === 'alert' && item.text.includes('保存失败'),
      ),
    )

    fixture.fail = false

    click(fixture.root, '保存并关闭')

    await settle()

    assert.equal(fixture.closes, 1)

    assert.equal(fixture.writes.length, 1)

    assert.equal(fixture.writes[0].id, 'existing')

    assert.equal(fixture.writes[0].draft.title, '更新标题')

    assert.equal(fixture.writes[0].draft.markdown, '## 更新正文\n\n**重点**')
    const reopened = mount({
      documentId: 'existing',
      title: fixture.writes[0].draft.title,
      text: fixture.writes[0].draft.markdown,
    })

    try {
      await settle()

      assert.equal(find(reopened.root, 'rich-editor')?.props.preview, true)

      assert.equal(
        find(reopened.root, 'rich-editor')?.props.initialMarkdown,
        '## 更新正文\n\n**重点**',
      )

      assert.ok(
        find(
          reopened.root,
          (item) => item.type === 'text' && item.text === '更新标题',
        ),
      )
    } finally {
      reopened.unmount()
    }
  } finally {
    fixture.unmount()
  }
})

test('正文异步读取完成和切换笔记都回到预览，断连时不能进入编辑', async () => {
  const fixture = mount(
    { documentId: 'existing', title: '笔记', text: '' },
    true,
  )

  try {
    assert.equal(find(fixture.root, 'rich-editor'), undefined)

    fixture.preview.value = {
      documentId: 'existing',
      title: '笔记',
      text: '读到的正文',
    }

    fixture.pending.value = false

    await settle()

    assert.equal(find(fixture.root, 'rich-editor')?.props.preview, true)

    click(fixture.root, '继续编辑')

    await settle()

    fixture.preview.value = {
      documentId: 'next',
      title: '下一篇',
      text: '另一篇正文',
    }

    await settle()

    assert.equal(find(fixture.root, 'rich-editor')?.props.preview, true)

    fixture.connected.value = false

    await settle()

    assert.equal(
      find(
        fixture.root,
        (item) => item.type === 'button' && item.text.trim() === '继续编辑',
      )?.props.disabled,
      true,
    )

    assert.equal(fixture.writes.length, 0)
  } finally {
    fixture.unmount()
  }
})

test('新建笔记仍直接编辑，首次保存创建，后续保存复用新编号', async () => {
  const fixture = mount({ title: '新增条目', text: '', section: '学习' })

  try {
    await settle()

    assert.equal(find(fixture.root, 'rich-editor')?.props.preview, false)

    ;(
      find(fixture.root, (item) => item.props.label === '条目标题')!.props
        .onInput as (value: string) => void
    )('新笔记')

    ;(
      find(fixture.root, 'rich-editor')!.props.onChange as (
        value: string,
      ) => void
    )('第一版')

    await settle()

    click(fixture.root, '预览')

    await settle()

    click(fixture.root, '保存并关闭')

    await settle()

    assert.equal(fixture.writes[0].id, undefined)

    assert.equal(fixture.writes[0].draft.section, '学习')

    click(fixture.root, '继续编辑')

    await settle()

    ;(
      find(fixture.root, 'rich-editor')!.props.onChange as (
        value: string,
      ) => void
    )('第二版')

    await settle()

    click(fixture.root, '保存并关闭')

    await settle()

    assert.equal(fixture.writes[1].id, 'created-note')

    assert.equal(fixture.writes[1].draft.markdown, '第二版')
  } finally {
    fixture.unmount()
  }
})
