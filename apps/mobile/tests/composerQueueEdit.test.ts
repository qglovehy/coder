import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'
import type { QueuedPrompt } from '../src/composables/usePromptQueue'
import type { useComposerInput } from '../src/composables/useComposerInput'
import type { RemoteQueuedPrompt } from '../src/types/protocol'

/** 点击真实模板按钮，提供阻止冒泡的原生事件接口。
 * @param element 内存渲染器中的队列按钮。
 */
function clickQueueButton(element: HostNode) {
  const click = element.props.onClick as (event: unknown) => void

  click({
    stopPropagation: () => {},
  })
}

for (const platform of ['h5', 'app'] as const) {
  test(`${platform} 电脑队列使用公共引导图标，使用编辑图标，发送中禁用操作`, async () => {
    const icon = compileComponent(
      new URL('../src/components/AppIcon.vue', import.meta.url),
      {},
      {},
      platform,
    )
    const queue = compileComponent(
      new URL(
        '../src/pages/workspace/components/composer/PromptQueue.vue',
        import.meta.url,
      ),
      { '@/components/AppIcon.vue': icon },
      {},
      platform,
    )
    const status = ref<'pending' | 'sending'>('pending')
    const canSteer = ref(true)
    const movingToNewThread = ref(false)
    const newThreadSending = ref(new Set<string>())
    const events: string[] = []
    const root = node('root')
    const app = renderer().createApp({
      render: () =>
        h(queue, {
          remote: true,
          entries: [
            {
              id: 'remote',
              text: '电脑已接管内容\n第二行\r\n第三行',
              attachments: [],
              status: status.value,
              error: movingToNewThread.value
                ? '请用左侧图标继续发送到新会话'
                : '',
              movingToNewThread: movingToNewThread.value,
            },
          ],
          busy: true,
          disabled: false,
          sending: false,
          canSteer: canSteer.value,
          canSendInNewThread: true,
          newThreadSending: newThreadSending.value,
          onSend: (id: string) => events.push('steer:' + id),
          onSendInNewThread: (id: string) => events.push('new-thread:' + id),
          onEdit: (id: string) => events.push('edit:' + id),
          onRemove: (id: string) => events.push('remove:' + id),
        }),
    })

    app.mount(root)

    try {
      const preview = find(root, (item) => item.props.class === 'queue-text')!

      assert.equal(preview.type, 'view')

      assert.equal(preview.text, '电脑已接管内容 第二行 第三行')

      assert.equal(
        preview.props['data-tooltip'],
        '电脑已接管内容\n第二行\r\n第三行',
      )

      const steer = find(
        root,
        (item) => item.props['aria-label'] === '立即引导当前任务',
      )!
      const edit = find(
        root,
        (item) => item.props['aria-label'] === '编辑待发送文字（保留附件）',
      )!
      const newThread = find(
        root,
        (item) => item.props['aria-label'] === '在新会话发送',
      )!

      assert.equal(
        find(steer, 'image')?.props.src,
        '/static/icons/steer.' + (platform === 'h5' ? 'svg' : 'png'),
      )

      assert.equal(
        find(edit, 'image')?.props.src,
        '/static/icons/edit.' + (platform === 'h5' ? 'svg' : 'png'),
      )

      assert.equal(
        find(newThread, 'image')?.props.src,
        '/static/icons/chat-plus.' + (platform === 'h5' ? 'svg' : 'png'),
      )

      clickQueueButton(steer)

      clickQueueButton(edit)

      assert.deepEqual(events, ['steer:remote', 'edit:remote'])

      clickQueueButton(
        find(root, (item) => item.props['aria-label'] === '删除待发送内容')!,
      )

      assert.deepEqual(events, ['steer:remote', 'edit:remote', 'remove:remote'])

      clickQueueButton(newThread)

      assert.equal(events.at(-1), 'new-thread:remote')

      newThreadSending.value.add('remote')

      await nextTick()

      assert.equal(newThread.props.disabled, true)

      assert.equal(steer.props.disabled, true)

      assert.equal(edit.props.disabled, true)

      movingToNewThread.value = true

      await nextTick()

      assert.equal(
        find(root, (item) => item.props.role === 'alert'),
        undefined,
      )

      assert.equal(
        find(root, (item) => item.props.role === 'status')?.text,
        '正在发送...',
      )

      newThreadSending.value.delete('remote')

      await nextTick()

      const retry = find(
        root,
        (item) => item.props['aria-label'] === '重试发送到新会话',
      )!

      assert.equal(retry.props.disabled, false)

      assert.equal(
        find(root, (item) => item.props.role === 'status'),
        undefined,
      )

      clickQueueButton(retry)

      assert.equal(events.at(-1), 'new-thread:remote')

      movingToNewThread.value = false

      canSteer.value = false

      await nextTick()

      assert.equal(steer.props.disabled, true)

      assert.equal(edit.props.disabled, false)

      status.value = 'sending'

      await nextTick()

      assert.equal(edit.props.disabled, true)
    } finally {
      app.unmount()
    }
  })
}

test('引导左侧仅显示上移箭头，首项和发送中不可移动，不跨越未同步内容', async () => {
  const entries = ref(
    ['one', 'two', 'three'].map((id) => ({
      id,
      kind: id === 'two' ? ('compact' as const) : undefined,
      text: id,
      attachments: [],
      status: 'pending' as 'pending' | 'sending',
      error: '',
      remote: true,
    })),
  )
  const sending = ref(false)
  const moved: string[][] = []
  const removed: string[] = []
  const queue = compileComponent(
    new URL(
      '../src/pages/workspace/components/composer/PromptQueue.vue',
      import.meta.url,
    ),
    {
      '@/components/AppIcon.vue': { render: () => null },
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(queue, {
        entries: entries.value,
        busy: true,
        disabled: false,
        sending: sending.value,
        canSteer: true,
        canSendInNewThread: true,
        onMove: (...values: string[]) => moved.push(values),
        onRemove: (id: string) => removed.push(id),
      }),
  })

  app.mount(root)

  try {
    const first = find(
      root,
      (item) => item.props['aria-label'] === '上移待发送内容',
    )!
    const row = find(
      root,
      (item) => item.props.class === 'queue-text' && item.text === 'two',
    )!.parent!
    const up = find(
      row,
      (item) => item.props['aria-label'] === '上移待发送内容',
    )!

    assert.equal(first.props.disabled, true)

    assert.equal(
      find(root, (item) => item.props['aria-label'] === '下移待发送内容'),
      undefined,
    )

    clickQueueButton(up)

    assert.deepEqual(moved, [['two', 'one']])

    for (const label of [
      '在新会话发送',
      '立即引导当前任务',
      '编辑待发送文字（保留附件）',
    ]) {
      assert.equal(
        find(row, (item) => item.props['aria-label'] === label),
        undefined,
      )
    }

    const remove = find(
      row,
      (item) => item.props['aria-label'] === '删除待发送内容',
    )!

    assert.equal(remove.props.disabled, false)

    clickQueueButton(remove)

    assert.deepEqual(removed, ['two'])

    entries.value[0].status = 'sending'

    await nextTick()

    assert.equal(up.props.disabled, true)

    clickQueueButton(up)

    assert.equal(moved.length, 1)

    entries.value[0].status = 'pending'

    entries.value[0].remote = false

    await nextTick()

    assert.equal(up.props.disabled, true)

    sending.value = true

    await nextTick()

    assert.equal(up.props.disabled, true)
  } finally {
    app.unmount()
  }
})

test('手机排队编辑回填后同步输入控件，连续编辑相同文字也能展示并继续修改', async () => {
  const stub = { render: () => null }
  const queue = compileComponent(
    new URL(
      '../src/pages/workspace/components/composer/PromptQueue.vue',
      import.meta.url,
    ),
    { '../../../../components/AppIcon.vue': stub },
  )
  const steerAllButton = compileComponent(
    new URL(
      '../src/pages/workspace/components/composer/QueueSteerAllButton.vue',
      import.meta.url,
    ),
    { '@/components/AppIcon.vue': stub },
  )
  const composer = compileComponent(
    new URL(
      '../src/pages/workspace/components/composer/ComposerBar.vue',
      import.meta.url,
    ),
    {
      './PromptQueue.vue': queue,
      './QueueSteerAllButton.vue': steerAllButton,
      './ComposerAttachmentMenu.vue': stub,
      '@/components/ModelControls.vue': stub,
      './PermissionControl.vue': stub,
      './ContextRing.vue': stub,
      './SkillMenu.vue': stub,
      './ScreenshotSuggestion.vue': stub,
      '../../../../components/AppIcon.vue': stub,
      '../../../../components/AttachmentStrip.vue': stub,
      '../../../../components/AttachmentPreview.vue': stub,
      '../../../../composables/useComposerInput': {
        useComposerInput: (
          options: Parameters<typeof useComposerInput>[0],
        ) => ({
          menuVisible: ref(false),
          matches: ref([]),
          activeIndex: ref(0),
          update: options.update,
          focus: () => {},
        }),
      },
      '../../../../composables/usePopoverPosition': {
        usePopoverPosition: () => ({ style: ref({}), anchorId: 'input' }),
      },
      '../../../../composables/useSpeechInput': {
        useSpeechInput: () => ({ error: ref(''), listening: ref(false) }),
      },
    },
    {},
    'app',
  )
  const draft = ref('')
  const entries = ref<QueuedPrompt[]>([])
  const remoteEntries = ref<RemoteQueuedPrompt[]>([])
  const remoteEvents: string[] = []
  const steeringAll = ref(false)
  const input = ref<{ restoreInput: () => Promise<void> } | null>(null)
  const root = node('root')
  /** 查找输入框上方的批量引导按钮。 */
  const findSteerAll = () =>
    find(root, (item) =>
      String(item.props.class).split(' ').includes('composer-steer-all'),
    )

  const app = renderer().createApp({
    render: () =>
      h(composer, {
        ref: input,
        modelValue: draft.value,
        'onUpdate:modelValue': (value: string) => {
          draft.value = value
        },
        queuedPrompts: entries.value,
        remotePrompts: remoteEntries.value,
        steeringAll: steeringAll.value,
        onSteerAllQueued: () => {
          remoteEvents.push('steer-all')

          steeringAll.value = true
        },
        onEditRemote: (id: string) => remoteEvents.push('edit:' + id),
        onSteerRemote: (id: string) => remoteEvents.push('steer:' + id),
        onEditQueued: async (id: string) => {
          draft.value = entries.value.find((entry) => entry.id === id)!.text

          entries.value = entries.value.filter((entry) => entry.id !== id)

          await input.value!.restoreInput()
        },
        screenshot: { suggestion: ref(null), error: ref('') },
        attachments: [],
        attachmentError: '',
        attachmentLoading: false,
        context: null,
        canCompact: false,
        compacting: false,
        busy: true,
        disabled: false,
        stopping: false,
        sending: false,
        models: [],
        model: '',
        effort: '',
        fast: false,
        history: [],
        skills: [],
        skillsLoading: false,
        skillsError: '',
        speechContext: '',
        queueSending: false,
        canSteer: true,
      }),
  })

  app.mount(root)

  try {
    for (const id of ['first', 'second']) {
      const oldInput = find(root, 'textarea')!

      entries.value = [
        {
          id,
          context: 'project:thread',
          text: '排队文字\n第二行',
          attachments: [],
          model: '',
          effort: '',
          status: 'pending',
          error: '',
        },
      ]

      await nextTick()

      const edit = find(
        root,
        (item) => item.props['aria-label'] === '在输入框重新编辑文字和附件',
      )!

      clickQueueButton(edit)

      await new Promise<void>((resolve) => setImmediate(resolve))

      await nextTick()

      const restored = find(root, 'textarea')!

      assert.notEqual(restored, oldInput)

      assert.equal(restored.props.value, '排队文字\n第二行')

      assert.equal(restored.props.focus, true)

      assert.equal(entries.value.length, 0)

      const update = restored.props.onInput as (event: unknown) => void

      update({ detail: { value: '编辑后的文字' } })

      assert.equal(draft.value, '编辑后的文字')

      await nextTick()

      assert.equal(find(root, 'textarea'), restored)

      draft.value = ''

      await nextTick()
    }

    remoteEntries.value = [
      {
        id: 'remote',
        projectId: 'p',
        threadId: 't',
        text: '已同步的内容',
        attachments: [],
        status: 'pending',
        error: '',
      },
    ]

    await nextTick()

    const remoteEdit = find(
      root,
      (item) => item.props['aria-label'] === '编辑待发送文字（保留附件）',
    )!

    clickQueueButton(remoteEdit)

    const remoteSteer = find(
      root,
      (item) => item.props['aria-label'] === '立即引导当前任务',
    )!

    clickQueueButton(remoteSteer)

    assert.deepEqual(remoteEvents, ['edit:remote', 'steer:remote'])

    assert.equal(findSteerAll(), undefined)

    remoteEntries.value = [
      ...remoteEntries.value,
      { ...remoteEntries.value[0]!, id: 'second-remote', text: '第二条引导' },
    ]

    await nextTick()

    const sendAll = findSteerAll()

    assert.ok(sendAll)

    assert.ok(find(sendAll, (item) => item.text === '发送全部引导'))

    clickQueueButton(sendAll)

    await nextTick()

    assert.deepEqual(remoteEvents, ['edit:remote', 'steer:remote', 'steer-all'])

    assert.equal(sendAll.props.disabled, true)

    remoteEntries.value = remoteEntries.value.slice(1)

    await nextTick()

    assert.equal(findSteerAll(), undefined)

    assert.equal(
      find(root, (item) => item.props.class === 'queue-owner'),
      undefined,
    )
  } finally {
    app.unmount()
  }
})
