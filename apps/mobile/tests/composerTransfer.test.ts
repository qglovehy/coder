import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import ts from 'typescript'
import { normalizeTarget } from '@dcloudio/uni-shared'
import { h, nextTick, reactive, ref, type SetupContext } from 'vue'
import { message, messageNotice } from '../src/services/message'
import type { AttachmentDraft } from '../src/composables/useAttachments'
import {
  captureBrowserTransfer,
  LocalImageTransferError,
  readBrowserTransfer,
} from '../src/services/browserTransfer'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

/** 运行真实 H5 输入框和拖放处理，替换无关菜单与语音能力。
 * @param read 本次测试使用的附件读取器。
 * @param readText 事件缺少纯文本时使用的独立剪贴板读取器。
 * @param platform 本次运行的输入控件平台。
 * @param convert 长文本附件转换及同步结果回调。
 */
async function mountComposer(
  read = readBrowserTransfer,
  readText: () => Promise<string> = async () => '',
  platform: 'h5' | 'app' = 'h5',
  convert?: (text: string, complete: (converted: boolean) => void) => void,
) {
  const stub = { render: () => null }
  const popover = {
    usePopoverPosition: () => ({ style: ref({}), anchorId: 'input' }),
  }
  const speechState = {
    listening: ref(false),
    partial: ref(''),
    append: () => {},
    disabled: () => false,
    stop: (_complete: (completed: boolean) => void | Promise<void>) =>
      void _complete,
  }
  const attachmentMenu = compileComponent(
    new URL(
      '../src/pages/workspace/components/composer/ComposerAttachmentMenu.vue',
      import.meta.url,
    ),
    {
      '@/components/AppIcon.vue': stub,
      '@/components/MotionPresence.vue': {
        props: ['visible'],
        setup:
          (props: { visible: boolean }, { slots }: SetupContext) =>
          () =>
            props.visible ? h('view', slots.default?.()) : null,
      },
      '@/composables/usePopoverPosition': popover,
    },
    {},
    platform,
  )
  const screenshotSuggestion = compileComponent(
    new URL(
      '../src/pages/workspace/components/composer/ScreenshotSuggestion.vue',
      import.meta.url,
    ),
    { '@/components/AppIcon.vue': stub },
    {},
    platform,
  )
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/composer/ComposerBar.vue',
      import.meta.url,
    ),
    {
      './PromptQueue.vue': stub,
      './ComposerAttachmentMenu.vue': attachmentMenu,
      './PermissionControl.vue': stub,
      '@/components/ModelControls.vue': {
        props: ['disabled'],
        setup: (props: { disabled: boolean }) => () =>
          h('button', {
            'aria-label': '模型设置入口',
            disabled: props.disabled,
          }),
      },
      './ContextRing.vue': stub,
      './SkillMenu.vue': stub,
      './ScreenshotSuggestion.vue': screenshotSuggestion,
      '@/components/AppIcon.vue': stub,
      '@/components/AttachmentStrip.vue': stub,
      '@/components/AttachmentPreview.vue': stub,
      '@/services/browserTransfer': {
        captureBrowserTransfer,
        LocalImageTransferError,
        readBrowserClipboardText: readText,
        readBrowserTransfer: read,
      },
      '@/services/message': { message },
      '@/composables/useComposerInput': {
        useComposerInput: (options: { update: (text: string) => void }) => ({
          menuVisible: ref(false),
          matches: ref([]),
          activeIndex: ref(0),
          update: options.update,
          focus: () => {},
        }),
      },
      '@/composables/usePopoverPosition': popover,
      '@/composables/useSpeechInput': {
        useSpeechInput: (options: {
          append: (text: string) => void
          disabled: () => boolean
        }) => {
          speechState.append = options.append

          speechState.disabled = options.disabled

          return {
            error: ref(''),
            listening: speechState.listening,
            partial: speechState.partial,
            seconds: ref(1),
            volume: ref(40),
            toggle: () => {},
            stop: (complete: (completed: boolean) => void | Promise<void>) =>
              speechState.stop(complete),
          }
        },
      },
    },
    { Error },
    platform,
  )
  const state = reactive({
    disabled: false,
    captureDisabled: false,
    speechDisabled: undefined as boolean | undefined,
    singleScreen: false,
    submittingGuidance: false,
    draftEditable: false,
    busy: false,
    canSteer: true,
    queueAvailable: true,
    sending: false,
    stopAvailable: false,
    accessHint: '',
    attachmentLoading: false,
    projectSelectionAvailable: false,
    projectPicking: false,
    modelValue: 'draft',
    speechAvailable: false,
    speechContext: 'computer:project:thread',
  })
  const files: File[][] = []
  const attachments = ref<AttachmentDraft[]>([])
  const suggestion = ref<{ name: string; preview: string } | null>(null)
  const screenshotAccepted = ref(true)
  const screenshot = {
    suggestion,
    error: ref(''),
    add: () => {
      const file = suggestion.value

      suggestion.value = null

      if (!file || !screenshotAccepted.value) {
        return false
      }

      attachments.value = [
        ...attachments.value,
        { ...file, key: file.name } as AttachmentDraft,
      ]

      return true
    },
    dismiss: () => {
      suggestion.value = null
    },
  }
  const sent: string[] = []
  const accessRequests: string[] = []
  const stops: string[] = []
  const picked: ('image' | 'file')[] = []
  const documentListeners = new Map<string, (event: unknown) => void>()
  const fakeDocument = {
    addEventListener: (name: string, listener: (event: unknown) => void) => {
      documentListeners.set(name, listener)
    },
    removeEventListener: (name: string) => {
      documentListeners.delete(name)
    },
  }
  let projectSelections = 0
  const listeners = new Map<string, (event: unknown) => void>()
  const root = node('root')
  const app = renderer((type) => {
    const element = Object.assign(node(type), {
      style: {},
      ownerDocument: fakeDocument,
      addEventListener: (name: string, listener: (event: unknown) => void) => {
        listeners.set(name, listener)

        element.props['on' + name[0].toUpperCase() + name.slice(1)] = listener
      },
      removeEventListener: (name: string) => {
        listeners.delete(name)

        delete element.props['on' + name[0].toUpperCase() + name.slice(1)]
      },
      scrollHeight: 34,
      selectionStart: 5,
      selectionEnd: 5,
      focus: () => {},
      setSelectionRange: (start: number, end: number) => {
        element.selectionStart = start

        element.selectionEnd = end
      },
      // 模拟 textarea 按选区插入文字及移动光标，实际结果通过受控草稿验证。
      setRangeText: (text: string, start: number, end: number) => {
        const value = String(element.props.value || '')

        element.props.value = value.slice(0, start) + text + value.slice(end)

        element.selectionStart = element.selectionEnd = start + text.length
      },
    })

    Object.defineProperty(element, 'value', {
      get: () => String(element.props.value || ''),
      set: (value: string) => {
        element.props.value = value
      },
    })

    return element
  }).createApp({
    render: () =>
      h(component, {
        ...state,
        stopping: false,
        attachments: attachments.value,
        attachmentError: '',
        screenshot,
        context: null,
        canCompact: false,
        compacting: false,
        models: [],
        model: '',
        effort: '',
        fast: false,
        history: [],
        skills: [],
        skillsLoading: false,
        skillsError: '',
        queuedPrompts: [],
        queueSending: false,
        onAddFiles: (added: File[]) => files.push(added),
        onPickAttachment: (kind: 'image' | 'file') => picked.push(kind),
        onSelectProject: () => projectSelections++,
        onSend: () => sent.push(state.modelValue),
        onAccess: () => accessRequests.push(state.modelValue),
        onStop: () => stops.push(state.modelValue),
        onConvertText: convert,
        'onUpdate:modelValue': (text: string) => {
          state.modelValue = text
        },
      }),
  })

  app.mount(root)

  await nextTick()

  return {
    app,
    state,
    speechState,
    attachments,
    screenshotAccepted,
    suggestion,
    files,
    root,
    listeners,
    documentListeners,
    sent,
    accessRequests,
    stops,
    picked,
    projectSelections: () => projectSelections,
  }
}

test('App 输入框显示截图快捷操作，同一张图只提交一次，添加失败保留原稿', async () => {
  const f = await mountComposer(undefined, undefined, 'app')
  const file = { name: '截图.png', preview: 'screenshot-preview' }
  const action = (predicate: Parameters<typeof find>[1]) =>
    find(f.root, predicate)!.props.onClick as () => void
  const quickSend = () =>
    action((entry) => entry.props.class === 'screenshot-send')

  try {
    f.state.singleScreen = true

    f.state.modelValue = ''

    f.suggestion.value = file

    await nextTick()
    const composer = find(
      f.root,
      (entry) => entry.props.class === 'single-screen-composer-content',
    )!

    const row = composer.children.find(
      (entry) => entry.props.class === 'composer-screenshot',
    )!
    const editor = composer.children.find(
      (entry) =>
        typeof entry.props.class === 'string' &&
        entry.props.class.split(' ').includes('composer-input-surface'),
    )
    const adjacent = composer.children.slice(composer.children.indexOf(row) + 1)

    assert.equal(adjacent[0], editor)

    assert.ok(find(row, (entry) => entry.props['aria-label'] === '最近截图'))

    assert.ok(find(row, (entry) => entry.text === '要发送这张截图吗？'))

    assert.ok(find(row, (entry) => entry.props.mode === 'aspectFit'))

    assert.ok(find(row, (entry) => entry.text === '发送截图'))
    const send = quickSend()

    send()

    send()

    assert.equal(f.attachments.value.length, 1)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.deepEqual(f.sent, [''])

    f.suggestion.value = file

    await nextTick()

    action(
      (entry) => entry.props['aria-label'] === '添加截图 截图.png 到输入框',
    )()

    assert.equal(f.attachments.value.length, 2)

    assert.equal(f.sent.length, 1)

    f.screenshotAccepted.value = false

    f.state.modelValue = '保留草稿'

    f.suggestion.value = file

    await nextTick()

    quickSend()()

    await nextTick()

    assert.equal(f.state.modelValue, '保留草稿')

    assert.equal(f.sent.length, 1)

    f.suggestion.value = file

    f.state.submittingGuidance = true

    await nextTick()

    quickSend()()

    assert.equal(f.suggestion.value?.name, file.name)

    assert.equal(f.sent.length, 1)
  } finally {
    f.app.unmount()
  }
})

for (const platform of ['h5', 'app'] as const) {
  if (platform === 'h5') {
    test('录音界面仍可从剪贴板添加附件', async () => {
      const pastedFile = { name: 'clipboard-image.png' } as File
      let finishRead: (files: File[]) => void = () => {}
      const pendingRead = new Promise<File[]>((resolve) => {
        finishRead = resolve
      })
      const f = await mountComposer(() => pendingRead)

      try {
        f.state.singleScreen = true

        f.state.speechAvailable = true

        f.speechState.listening.value = true

        await nextTick()

        const paste = f.documentListeners.get('paste')

        assert.ok(paste)

        const event = {
          clipboardData: {
            files: [pastedFile],
            items: [],
            getData: () => '',
          },
          target: node('outside-composer'),
          preventDefault: () => {},
        } as unknown as ClipboardEvent

        paste({
          ...event,
          target: { closest: () => node('external-input') },
        })

        assert.deepEqual(f.files, [])

        paste(event)

        await nextTick()

        assert.equal(f.speechState.disabled(), false)

        assert.equal(f.speechState.listening.value, true)

        finishRead([pastedFile])

        await new Promise((resolve) => setTimeout(resolve, 0))

        f.state.captureDisabled = true

        f.state.sending = true

        f.state.attachmentLoading = true

        f.state.speechDisabled = false

        await nextTick()

        assert.equal(f.speechState.disabled(), false)

        assert.equal(f.speechState.listening.value, true)

        assert.deepEqual(f.files, [[pastedFile]])

        f.speechState.listening.value = false

        assert.equal(f.documentListeners.has('paste'), false)
      } finally {
        f.app.unmount()
      }
    })

    test('有识别中的文字时可点击发送，识别完成后只提交一次', async () => {
      const f = await mountComposer()
      let finishSpeech:
        ((completed: boolean) => void | Promise<void>) | undefined
      let stopCount = 0

      try {
        f.state.singleScreen = true

        f.state.modelValue = ''

        f.state.speechAvailable = true

        f.speechState.listening.value = true

        f.speechState.partial.value = '识别中的内容'

        f.speechState.stop = (complete) => {
          stopCount++

          finishSpeech = complete
        }

        await nextTick()

        const sendButton = find(f.root, (entry) =>
          String(entry.props.class).includes('submit-button'),
        )!

        assert.equal(sendButton.props.disabled, false)

        const click = sendButton.props.onClick as () => void

        click()

        click()

        await nextTick()

        assert.equal(stopCount, 1)

        assert.equal(sendButton.props.disabled, true)

        assert.deepEqual(f.sent, [])

        f.speechState.append('最终识别内容')

        f.speechState.listening.value = false

        await finishSpeech?.(true)

        assert.deepEqual(f.sent, ['最终识别内容'])

        f.state.modelValue = '已有草稿'

        f.speechState.listening.value = true

        await nextTick()

        click()

        f.speechState.listening.value = false

        await finishSpeech?.(false)

        assert.deepEqual(f.sent, ['最终识别内容'])

        assert.equal(f.state.modelValue, '已有草稿')
      } finally {
        f.app.unmount()
      }
    })
  }

  test(`${platform} 录音时以输入区显示草稿和识别文字，结束后将识别结果接在草稿后`, async () => {
    const f = await mountComposer(undefined, undefined, platform)

    try {
      f.state.singleScreen = platform === 'h5'

      f.speechState.listening.value = true

      f.speechState.partial.value = '继续补充'

      await nextTick()

      assert.equal(find(f.root, 'textarea'), undefined)
      const frame = find(f.root, (entry) =>
        String(entry.props.class).split(' ').includes('composer-speech-active'),
      )!

      assert.ok(frame)

      assert.equal(
        find(frame, (entry) => entry.props.class === 'composer-glow'),
        undefined,
      )

      const status = find(
        frame,
        (entry) => String(entry.props.class).split(' ').includes('speech-status'),
      )!

      assert.ok(status)

      assert.equal(
        find(status, (entry) => entry.props.class === 'speech-draft')?.text,
        'draft',
      )

      assert.equal(
        find(status, (entry) => entry.props.class === 'speech-partial')?.text,
        '继续补充',
      )

      f.speechState.append('继续补充')

      await nextTick()

      assert.equal(f.state.modelValue, 'draft\n继续补充')

      f.speechState.listening.value = false

      await nextTick()

      assert.equal(
        find(f.root, (entry) =>
          String(entry.props.class).includes('composer-speech-active'),
        ),
        undefined,
      )

      assert.equal(find(f.root, 'textarea')?.props.value, 'draft\n继续补充')
    } finally {
      f.app.unmount()
    }
  })

  test(`${platform} 输入区外框随文字输入焦点切换`, async () => {
    const f = await mountComposer(undefined, undefined, platform)
    const editor = find(f.root, (entry) => entry.type === 'textarea')!
    const frame = find(f.root, (entry) =>
      String(entry.props.class).split(' ').includes('composer-surface'),
    )!

    try {
      assert.doesNotMatch(String(frame.props.class), new RegExp('is-focused'))

      ;(editor.props.onFocus as () => void)()

      await nextTick()

      assert.match(String(frame.props.class), new RegExp('is-focused'))

      ;(editor.props.onBlur as () => void)()

      await nextTick()

      assert.doesNotMatch(String(frame.props.class), new RegExp('is-focused'))
    } finally {
      f.app.unmount()
    }
  })

  test(`${platform} 输入框只在语音识别已配置时显示麦克风`, async () => {
    const f = await mountComposer(undefined, undefined, platform)

    /** 查找输入框中的语音按钮。 */
    const microphone = () =>
      find(f.root, (entry) => entry.props['aria-label'] === '语音转文字')

    try {
      assert.equal(microphone(), undefined)

      f.state.speechAvailable = true

      await nextTick()

      assert.ok(microphone())

      f.state.speechAvailable = false

      await nextTick()

      assert.equal(microphone(), undefined)
    } finally {
      f.app.unmount()
    }
  })

  test(`${platform} 草稿中的技能显示为可移除标签，正文编辑保留完整引用`, async () => {
    const f = await mountComposer(undefined, undefined, platform)
    const skill =
      '[$side-hustle-test](C:/My Skills (local)/side-hustle-test/SKILL.md)'
    const another = '[$another](/skills/another/SKILL.md)'
    const original = '已有问题 ' + skill + '补充问题 ' + another + ' '
    const edited = '请比较这两个方案\n先看第一个'

    try {
      f.state.modelValue = original

      await nextTick()

      const input = find(f.root, 'textarea')!
      const label = find(f.root, (entry) => entry.text === '$side-hustle-test')

      assert.equal(label?.props.class, 'composer-skill-name')

      assert.equal(input.props.value, '已有问题 补充问题 ')

      assert.equal(f.state.modelValue, original)

      ;(input.props.onInput as (event: unknown) => void)({
        detail: { value: edited },
      })

      await nextTick()

      assert.equal(f.state.modelValue, skill + ' ' + another + ' ' + edited)

      assert.equal(input.props.value, edited)

      const remove = find(
        f.root,
        (entry) => entry.props['aria-label'] === '移除技能 side-hustle-test',
      )!

      await (remove.props.onClick as () => Promise<void>)()

      await nextTick()

      assert.equal(f.state.modelValue, another + ' ' + edited)

      assert.equal(
        find(f.root, (entry) => entry.text === '$side-hustle-test'),
        undefined,
      )

      assert.ok(find(f.root, (entry) => entry.text === '$another'))
    } finally {
      f.app.unmount()
    }
  })

  test(`${platform} 输入框加号可选择项目目录，未选择项目时仍能使用，文件入口保持独立`, async () => {
    const f = await mountComposer(undefined, undefined, platform)

    try {
      f.state.disabled = true

      f.state.projectSelectionAvailable = true

      await nextTick()

      const trigger = find(
        f.root,
        (item) => item.props.class === 'icon-button attachment-trigger',
      )!

      assert.equal(trigger.props.disabled, false)

      assert.equal(trigger.props['aria-label'], '添加图片、文件或项目')

      ;(trigger.props.onClick as () => void)()

      await nextTick()

      const directory = find(
        f.root,
        (item) => item.text === '选择项目目录',
      )!.parent!
      const file = find(f.root, (item) => item.text === '添加文件')!.parent!

      assert.equal(file.props.disabled, true)

      ;(directory.props.onClick as () => void)()

      await nextTick()

      assert.equal(f.projectSelections(), 1)

      assert.deepEqual(f.picked, [])

      assert.equal(
        find(f.root, (item) => item.text === '选择项目目录'),
        undefined,
      )

      f.state.disabled = false

      await nextTick()

      for (const [label, kind] of [
        ['添加文件', 'file'],
        ['添加图片', 'image'],
      ] as const) {
        const toggleMenu = trigger.props.onClick as () => void

        toggleMenu()

        await nextTick()

        const button = find(f.root, (item) => item.text === label)!.parent!

        assert.equal(button.props.disabled, false)

        ;(button.props.onClick as () => void)()

        await nextTick()

        assert.equal(f.picked.at(-1), kind)
      }

      assert.equal(f.projectSelections(), 1)

      ;(trigger.props.onClick as () => void)()

      await nextTick()

      const previousDirectory = find(
        f.root,
        (item) => item.text === '选择项目目录',
      )!.parent!

      f.state.projectPicking = true

      f.state.projectSelectionAvailable = false

      await nextTick()

      assert.equal(trigger.props.disabled, true)

      assert.equal(trigger.props['aria-busy'], true)

      assert.equal(trigger.props['aria-label'], '正在选择目录')

      ;(previousDirectory.props.onClick as () => void)()

      assert.equal(f.projectSelections(), 1, '旧菜单不能再次打开选择窗口')

      assert.deepEqual(f.picked, ['file', 'image'])

      f.state.projectPicking = false

      f.state.disabled = true

      await nextTick()

      assert.equal(trigger.props.disabled, true, '断线后不能打开添加菜单')
    } finally {
      f.app.unmount()
    }
  })
}

/** 执行项目实际安装的 uni-app 事件转换，避免原生 DragEvent 替身掩盖丢失文件的问题。
 * @param event 系统文件拖到 uni-view 上产生的原始事件。
 */
function uniDropEvent(event: unknown): { dataTransfer?: DataTransfer } {
  const require = createRequire(import.meta.url)
  const source = readFileSync(
    require.resolve('@dcloudio/uni-h5/dist/uni-h5.es.js'),
    'utf8',
  )
  const parsed = ts.createSourceFile(
    'uni-h5.js',
    source,
    ts.ScriptTarget.ES2022,
  )
  const names = new Set([
    'isBuiltInElement',
    'findUniTarget',
    'createNativeEvent',
    'wrapperEvent',
  ])
  const functions = parsed.statements
    .filter(
      (statement) =>
        ts.isFunctionDeclaration(statement) &&
        names.has(statement.name?.text || ''),
    )
    .map((statement) => statement.getText(parsed))

  assert.equal(functions.length, names.size)

  return new Script(
    functions.join('\n') + '\ncreateNativeEvent(event)',
  ).runInNewContext({
    event,
    normalizeTarget,
    extend: Object.assign,
  })
}

test('uni-view 转换会丢失拖放文件，输入框通过原生 DOM 接收桌面文件和微信图片，卸载时移除监听', async () => {
  for (const source of ['desktop', 'wechat']) {
    const { app, root, files, listeners } = await mountComposer()
    const composer = find(root, (item) => item.props.onDrop !== undefined)!
    const file =
      source === 'desktop'
        ? new File(['document'], '桌面文档.txt', { type: 'text/plain' })
        : new File(
            [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])],
            '微信图片.dat',
          )
    const target = Object.assign(composer, { tagName: 'UNI-VIEW' })
    const transfer = {
      files: source === 'desktop' ? [file] : [],
      items: [{ kind: 'file', getAsFile: () => file }],
      getData: () => '',
      dropEffect: 'none',
    }
    let prevented = false
    const event = {
      type: 'drop',
      timeStamp: 1,
      currentTarget: target,
      target,
      dataTransfer: transfer,
      preventDefault: () => {
        prevented = true
      },
      stopPropagation: () => {},
    }

    try {
      assert.equal(uniDropEvent(event).dataTransfer, undefined)

      assert.equal(typeof listeners.get('drop'), 'function')

      listeners.get('dragover')!(event)

      assert.equal(prevented, true)

      assert.equal(transfer.dropEffect, 'copy')

      prevented = false

      listeners.get('drop')!(event)

      assert.equal(prevented, true)

      await new Promise<void>((resolve) => setImmediate(resolve))

      assert.equal(files.length, 1)

      assert.equal(files[0].length, 1)

      assert.equal(
        files[0][0].name,
        source === 'desktop' ? '桌面文档.txt' : '微信图片.png',
      )

      assert.equal(
        await files[0][0].arrayBuffer().then((buffer) => buffer.byteLength),
        file.size,
      )
    } finally {
      app.unmount()
    }

    assert.equal(listeners.size, 0)
  }
})

for (const platform of ['h5', 'app'] as const) {
  test(`${platform} 没有接入时发送按钮打开接入面板，保留草稿和附件`, async () => {
    const f = await mountComposer(undefined, undefined, platform)

    try {
      f.state.singleScreen = true

      f.state.accessHint = '请先登录或配置接入'

      f.state.disabled = true

      f.state.draftEditable = true

      f.state.modelValue = ''

      await nextTick()
      const button = find(
        f.root,
        (item) => item.props.class === 'submit-button',
      )!

      assert.equal(button.props.disabled, false)

      assert.match(
        String(button.props['aria-label']),
        new RegExp('打开模型与接入'),
      )

      ;(button.props.onClick as () => void)()

      assert.deepEqual(f.accessRequests, [''])

      f.state.modelValue = '登录后再发送'

      f.attachments.value = [{ key: 'keep' } as AttachmentDraft]

      await nextTick()

      ;(button.props.onClick as () => void)()

      assert.deepEqual(f.accessRequests, ['', '登录后再发送'])

      assert.deepEqual(f.sent, [])

      assert.equal(f.state.modelValue, '登录后再发送')

      assert.equal(find(f.root, (item) => item.props.class === 'composer-access-notice')!.text.trim(), '请先登录或配置接入')

      assert.equal(f.attachments.value[0].key, 'keep')

      f.state.accessHint = ''

      f.state.disabled = false

      await nextTick()

      assert.equal(button.props['aria-label'], '发送任务')

      assert.equal(find(f.root, (item) => item.props.class === 'composer-access-notice'), undefined)

      ;(button.props.onClick as () => void)()

      assert.deepEqual(f.sent, ['登录后再发送'])
    } finally {
      f.app.unmount()
    }
  })

  test(`${platform} 只在发送期间转圈，接收成功后等待回复时可停止或继续排队`, async () => {
    const f = await mountComposer(undefined, undefined, platform)
    const spinner = () =>
      find(f.root, (item) =>
        String(item.props.class).includes('submit-loading'),
      )

    try {
      f.state.sending = true

      await nextTick()

      assert.ok(spinner())

      assert.equal(
        find(f.root, (item) => item.props['aria-label'] === '正在发送任务')!
          .props.disabled,
        true,
      )

      f.state.sending = false

      f.state.busy = true

      f.state.stopAvailable = true

      f.state.modelValue = ''

      await nextTick()

      assert.equal(spinner(), undefined)
      const stop = find(
        f.root,
        (item) => item.props['aria-label'] === '停止任务',
      )!

      assert.equal(stop.props.disabled, false)

      ;(stop.props.onClick as () => void)()

      assert.deepEqual(f.stops, [''])

      f.state.modelValue = '补充要求'

      await nextTick()

      assert.equal(spinner(), undefined)
      const queue = find(
        f.root,
        (item) => item.props['aria-label'] === '加入待发送列表',
      )!

      assert.equal(queue.props.disabled, false)

      ;(queue.props.onClick as () => void)()

      assert.deepEqual(f.sent, ['补充要求'])
    } finally {
      f.app.unmount()
    }
  })

  test(`${platform} 暂时只读时可继续编辑草稿，发送保持禁用，恢复后保留输入`, async () => {
    const { app, state, root } = await mountComposer(
      undefined,
      undefined,
      platform,
    )

    try {
      state.disabled = true

      await nextTick()

      assert.equal(find(root, 'textarea')!.props.disabled, true)

      state.draftEditable = true

      await nextTick()
      const input = find(root, 'textarea')!

      assert.equal(input.props.disabled, false)

      ;(input.props.onInput as (event: unknown) => void)({
        detail: { value: '切换到 Codex 后继续输入' },
      })

      await nextTick()

      assert.equal(state.modelValue, '切换到 Codex 后继续输入')

      assert.equal(
        find(root, (element) => element.props['aria-label'] === '发送任务')!
          .props.disabled,
        true,
      )

      state.disabled = false

      await nextTick()

      assert.equal(find(root, 'textarea')!.props.value, state.modelValue)

      assert.equal(
        find(root, (element) => element.props['aria-label'] === '发送任务')!
          .props.disabled,
        false,
      )
    } finally {
      app.unmount()
    }
  })
}

test('输入框快捷键提示随引导和排队能力变化，不向 Deep Code 提示不支持的引导', async () => {
  const { app, state, root } = await mountComposer()
  const footnote = () =>
    find(root, (element) => element.props.class === 'composer-footnote')!

  /** 汇总嵌套文本以验证用户实际看到的快捷键提示。
   * @param element 当前渲染节点。
   */
  function visibleText(element: ReturnType<typeof node>): string {
    return element.text + element.children.map(visibleText).join(' ')
  }

  try {
    assert.match(
      visibleText(footnote()),
      new RegExp('Ctrl \\/ ⌘ \\+ Enter 引导'),
    )

    state.busy = true

    state.canSteer = false

    await nextTick()

    assert.match(
      visibleText(footnote()),
      new RegExp('Ctrl \\/ ⌘ \\+ Enter 排队'),
    )

    assert.doesNotMatch(visibleText(footnote()), new RegExp('引导'))

    state.queueAvailable = false

    await nextTick()

    assert.doesNotMatch(visibleText(footnote()), new RegExp('Ctrl'))

    state.queueAvailable = true

    state.busy = false

    await nextTick()

    assert.match(visibleText(footnote()), new RegExp('Enter 发送'))

    assert.doesNotMatch(visibleText(footnote()), new RegExp('Ctrl|引导|排队'))
  } finally {
    app.unmount()
  }
})

test('App 全能模式空输入框保持单行，多行草稿可展开并在清空后收起', async () => {
  const { app, state, root } = await mountComposer(undefined, undefined, 'app')
  const editor = () => find(root, 'textarea')!

  try {
    state.singleScreen = true

    state.modelValue = ''

    await nextTick()

    const lineChange = editor().props.onLinechange as (event: {
      detail: { height: number; lineCount: number }
    }) => void

    lineChange({ detail: { height: 56, lineCount: 2 } })

    await nextTick()

    assert.equal((editor().props.style as { height: string }).height, '34px')

    state.modelValue = '第一行\n第二行'

    await nextTick()

    lineChange({ detail: { height: 56, lineCount: 2 } })

    await nextTick()

    assert.equal((editor().props.style as { height: string }).height, '56px')

    state.modelValue = ''

    await nextTick()

    assert.equal((editor().props.style as { height: string }).height, '34px')
  } finally {
    app.unmount()
  }
})

test('输入框在任务执行时开放模型入口，提交或上传期间避免更改本次设置', async () => {
  const { app, state, root } = await mountComposer()

  try {
    state.busy = true

    await nextTick()

    assert.equal(
      find(root, (element) => element.props['aria-label'] === '模型设置入口')!
        .props.disabled,
      false,
    )

    state.sending = true

    await nextTick()

    assert.equal(
      find(root, (element) => element.props['aria-label'] === '模型设置入口')!
        .props.disabled,
      true,
    )

    state.sending = false

    state.attachmentLoading = true

    await nextTick()

    assert.equal(
      find(root, (element) => element.props['aria-label'] === '模型设置入口')!
        .props.disabled,
      true,
    )
  } finally {
    app.unmount()
  }
})

/** 在真实输入框上拖入只有文件条目的微信临时图片。
 * @param root 输入框渲染树。
 */
function dropImage(root: ReturnType<typeof node>) {
  const file = new File(
    [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])],
    'wechat.dat',
  )
  const drop = find(root, (item) => item.props.onDrop !== undefined)!.props
    .onDrop as (event: unknown) => void
  let prevented = false

  drop({
    preventDefault: () => {
      prevented = true
    },
    dataTransfer: {
      files: [],
      items: [{ kind: 'file', getAsFile: () => file }],
    },
  })

  assert.equal(prevented, true)
}

test('H5 微信拖放加入图片、失败用自动消失的 toast，普通文字粘贴保留', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })

  context.after(() => message.close())
  const { app, files, root } = await mountComposer()

  try {
    const paste = find(root, 'textarea')!.props.onPaste as (
      event: unknown,
    ) => void
    let prevented = false

    paste({
      target: find(root, 'textarea'),
      preventDefault: () => {
        prevented = true
      },
      clipboardData: { files: [], items: [], getData: () => '' },
    })

    assert.equal(prevented, false)

    dropImage(root)

    await nextTick()

    assert.equal(
      find(root, (item) => item.props['aria-label'] === '发送任务')!.props
        .disabled,
      true,
    )

    await new Promise<void>((resolve) => setImmediate(resolve))

    await nextTick()

    assert.equal(files.length, 1)

    assert.equal(files[0][0].name, 'wechat.png')

    assert.equal(files[0][0].type, 'image/png')

    assert.equal(
      find(root, (item) => item.props['aria-label'] === '发送任务')!.props
        .disabled,
      false,
    )
    const drop = find(root, (item) => item.props.onDrop !== undefined)!.props
      .onDrop as (event: unknown) => void

    drop({
      preventDefault: () => {},
      dataTransfer: { files: [], items: [], getData: () => '' },
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    await nextTick()

    assert.equal(messageNotice.value?.type, 'warning')

    assert.match(
      messageNotice.value?.text || '',
      new RegExp('未收到可读取的图片或文件'),
    )

    assert.equal(
      find(root, (item) => item.props.role === 'alert'),
      undefined,
    )

    assert.equal(find(root, 'textarea')!.props.value, 'draft')

    assert.equal(files.length, 1)

    context.mock.timers.tick(2999)

    assert.ok(messageNotice.value)

    context.mock.timers.tick(1)

    assert.equal(messageNotice.value, null)
  } finally {
    app.unmount()
  }
})

test('微信仅传本地图片路径时不弹提示、不添加附件，草稿和后续拖入保持可用', async (context) => {
  const request = context.mock.method(globalThis, 'fetch')

  for (const url of ['file:///C:/WeChat/image.jpg', 'C:\\WeChat\\image.jpg']) {
    for (const source of ['drop', 'paste']) {
      message.close()

      if (source === 'paste') {
        message.info('已有操作提示')
      }
      const notice = messageNotice.value
      const { app, state, files, root } = await mountComposer()
      const data = {
        files: [],
        items: [],
        getData: (format: string) => (format === 'text/plain' ? url : ''),
      }
      let prevented = false
      const event = {
        target: find(root, 'textarea'),
        dataTransfer: data,
        clipboardData: data,
        preventDefault: () => {
          prevented = true
        },
      }

      try {
        const handler = (
          source === 'drop'
            ? find(root, (item) => item.props.onDrop !== undefined)!.props
                .onDrop
            : find(root, 'textarea')!.props.onPaste
        ) as (event: unknown) => void

        handler(event)

        await new Promise<void>((resolve) => setImmediate(resolve))

        await nextTick()

        assert.equal(messageNotice.value, notice)

        assert.equal(request.mock.callCount(), 0)

        assert.equal(files.length, 0)

        assert.equal(state.modelValue, 'draft')

        assert.equal(prevented, source === 'drop')

        assert.equal(
          find(root, (item) => item.props['aria-label'] === '发送任务')!.props
            .disabled,
          false,
        )

        dropImage(root)

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.equal(files.length, 1)

        assert.equal(files[0][0].name, 'wechat.png')
      } finally {
        app.unmount()

        message.close()
      }
    }
  }
})

test('浏览器拦截拖入图片链接时，保留草稿并省略粘贴提示', async (context) => {
  const request = context.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('Failed to fetch')
  })
  const { app, root, state, files } = await mountComposer()
  const handler = find(root, (item) => item.props.onDrop !== undefined)!.props
    .onDrop as (event: unknown) => void

  message.close()

  try {
    handler({
      target: find(root, 'textarea'),
      dataTransfer: {
        files: [],
        items: [],
        getData: (format: string) =>
          format === 'text/uri-list' ? 'https://fixture.invalid/image.png' : '',
      },
      preventDefault: () => {},
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(request.mock.callCount(), 1)

    assert.equal(files.length, 0)

    assert.equal(state.modelValue, 'draft')

    assert.equal(messageNotice.value, null)
  } finally {
    app.unmount()

    message.close()
  }
})

test('微信多条图文复制保留默认文字粘贴，files/items 中的全部图片仍添加为附件', async () => {
  const plain =
    ' L1Y🌙\r\n2026年10月09日 11:42\r\n下面的卡片内容左右间距与顶部卡片统一\r\n\r\n' +
    'L1Y🌙\r\n2026年10月09日 11:42\r\n[图片] 微信图片_20261009114254_613.dat\r\n\r\n' +
    'L1Y🌙\r\n2026年10月09日 11:44\r\n这个太像按钮了，标签左右间距24px'

  for (const source of ['files', 'items']) {
    for (const text of [plain, ' \r\n', '']) {
      const { app, files, root } = await mountComposer()
      const images = Array.from(
        { length: 4 },
        (_, index) =>
          new File(
            [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])],
            '微信图片_' + index + '.dat',
          ),
      )
      const paste = find(root, 'textarea')!.props.onPaste as (
        event: unknown,
      ) => void
      let prevented = false

      try {
        paste({
          target: find(root, 'textarea'),
          preventDefault: () => {
            prevented = true
          },
          clipboardData: {
            files: source === 'files' ? images : [],
            items: images.map((file) => ({
              kind: 'file',
              getAsFile: () => file,
            })),
            getData: (format: string) => (format === 'text/plain' ? text : ''),
          },
        })

        assert.equal(prevented, !text, '有文字时保留默认粘贴，仅图片时拦截')

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.equal(files.length, 1)

        assert.deepEqual(
          files[0].map((file) => [file.name, file.type]),
          images.map((_, index) => ['微信图片_' + index + '.png', 'image/png']),
        )
      } finally {
        app.unmount()
      }
    }
  }
})

test('粘贴本应用复制的图文时优先使用全部原图，不把剪贴板首张 PNG 重复添加', async (context) => {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const url = 'data:image/png;base64,' + Buffer.from(bytes).toString('base64')
  const images = ['一.png', '二.png', '三.png'].map((name) => ({
    getAttribute: (attribute: string) => (attribute === 'src' ? url : name),
  }))
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser')

  // Supply parsed clipboard nodes to isolate attachment selection from DOM parsing.
  Object.defineProperty(globalThis, 'DOMParser', {
    configurable: true,
    value: class {
      /** Return parsed inline image nodes from the clipboard fragment.
       * @param html Message fragment captured during the paste event.
       */
      parseFromString(html: string) {
        assert.ok(html.includes('data-coder-message="1"'))

        return { querySelector: () => ({ querySelectorAll: () => images }) }
      }
    },
  })

  context.after(() => {
    if (descriptor) {
      Object.defineProperty(globalThis, 'DOMParser', descriptor)
    } else {
      Reflect.deleteProperty(globalThis, 'DOMParser')
    }
  })
  const { app, files, root } = await mountComposer()
  let prevented = false

  try {
    const paste = find(root, 'textarea')!.props.onPaste as (
      event: unknown,
    ) => void

    paste({
      target: find(root, 'textarea'),
      preventDefault: () => {
        prevented = true
      },
      clipboardData: {
        files: [new File([bytes], 'native.png', { type: 'image/png' })],
        getData: (format: string) =>
          format === 'text/html'
            ? '<div data-coder-message="1">原图与文字</div>'
            : format === 'text/plain'
              ? '原始文字'
              : '',
      },
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(prevented, false, '保留浏览器的原生文字粘贴')

    assert.equal(files.length, 1)

    assert.deepEqual(
      files[0].map((file) => file.name),
      ['一.png', '二.png', '三.png'],
    )
  } finally {
    app.unmount()

    message.close()
  }
})

test('图文混合粘贴即使图片读取失败也保留默认文字粘贴，并明确提示图片错误', async () => {
  const { app, files, root } = await mountComposer()
  const paste = find(root, 'textarea')!.props.onPaste as (
    event: unknown,
  ) => void
  let prevented = false

  try {
    paste({
      preventDefault: () => {
        prevented = true
      },
      clipboardData: {
        files: [new File([], '微信图片.dat')],
        getData: (format: string) =>
          format === 'text/plain' ? '需要保留的聊天文字' : '',
      },
    })

    assert.equal(prevented, false)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(files.length, 0)

    assert.equal(messageNotice.value?.type, 'warning')

    assert.match(messageNotice.value?.text || '', new RegExp('为空'))
  } finally {
    app.unmount()

    message.close()
  }
})

test('粘贴事件仅暴露图片时独立读取聊天文字，替换选区并同步受控草稿与光标', async () => {
  const text = 'L1Y🌙\r\n2026年10月09日 11:42\r\n标签左右间距24px'
  let reads = 0
  const { app, state, files, root } = await mountComposer(
    readBrowserTransfer,
    async () => {
      reads++

      return text
    },
  )
  const target = find(root, 'textarea')! as unknown as HTMLTextAreaElement

  target.selectionStart = 1

  target.selectionEnd = 4

  try {
    const paste = find(root, 'textarea')!.props.onPaste as (
      event: unknown,
    ) => void

    paste({
      target,
      preventDefault: () => {},
      clipboardData: {
        files: Array.from(
          { length: 4 },
          () =>
            new File(
              [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])],
              '微信图片.dat',
            ),
        ),
        getData: () => '',
      },
    })

    assert.equal(reads, 1, '文字读取在用户粘贴事件内立即发起')

    await new Promise<void>((resolve) => setImmediate(resolve))

    await nextTick()
    const normalized = text.replace(new RegExp('\\r\\n', 'g'), '\n')

    assert.equal(state.modelValue, 'd' + normalized + 't')

    assert.equal(target.value, state.modelValue)

    assert.equal(target.selectionStart, 1 + normalized.length)

    assert.equal(target.selectionEnd, target.selectionStart)

    assert.equal(files[0].length, 4)
  } finally {
    app.unmount()
  }
})

test('独立剪贴板读取失败明确提示，图片仍可添加，草稿不被清空', async () => {
  const { app, state, files, root } = await mountComposer(
    readBrowserTransfer,
    async () => {
      throw new Error('请允许浏览器读取剪贴板')
    },
  )

  try {
    const paste = find(root, 'textarea')!.props.onPaste as (
      event: unknown,
    ) => void

    paste({
      target: find(root, 'textarea'),
      preventDefault: () => {},
      clipboardData: {
        files: [new File(['document'], '文档.txt')],
        getData: () => '',
      },
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(state.modelValue, 'draft')

    assert.equal(files.length, 1)

    assert.match(
      messageNotice.value?.text || '',
      new RegExp('允许浏览器读取剪贴板'),
    )
  } finally {
    app.unmount()

    message.close()
  }
})

test('长剪贴板文字完整转换，纯图片粘贴保留草稿和选区', async () => {
  for (const text of ['', 'x'.repeat(50010)]) {
    const converted: string[] = []
    const { app, state, root } = await mountComposer(
      readBrowserTransfer,
      async () => text,
      'h5',
      (value, complete) => {
        converted.push(value)

        complete(true)
      },
    )
    const target = find(root, 'textarea')! as unknown as HTMLTextAreaElement

    target.selectionStart = 1

    target.selectionEnd = 4

    try {
      const paste = find(root, 'textarea')!.props.onPaste as (
        event: unknown,
      ) => void

      paste({
        target,
        preventDefault: () => {},
        clipboardData: {
          files: [new File(['document'], '文档.txt')],
          getData: () => '',
        },
      })

      await new Promise<void>((resolve) => setImmediate(resolve))

      await nextTick()

      assert.equal(state.modelValue, text ? '' : 'draft')

      assert.equal(target.value, state.modelValue)

      assert.deepEqual(converted, text ? ['d' + text + 't'] : [])

      assert.equal(target.selectionStart, 1)

      assert.equal(target.selectionEnd, 4)
    } finally {
      app.unmount()
    }
  }
})

test('独立读取文字期间编辑、移动选区、切换会话或卸载，不覆盖当前草稿或串入文字', async () => {
  for (const change of ['edit', 'selection', 'context', 'unmount']) {
    let release!: (text: string) => void
    const pending = new Promise<string>((resolve) => {
      release = resolve
    })
    const { app, state, root } = await mountComposer(
      readBrowserTransfer,
      () => pending,
    )
    const target = find(root, 'textarea')! as unknown as HTMLTextAreaElement

    try {
      const paste = find(root, 'textarea')!.props.onPaste as (
        event: unknown,
      ) => void

      paste({
        target,
        preventDefault: () => {},
        clipboardData: {
          files: [new File(['document'], '文档.txt')],
          getData: () => '',
        },
      })

      if (change === 'edit') {
        state.modelValue = '新草稿'
      } else if (change === 'selection') {
        target.selectionStart = target.selectionEnd = 0
      } else if (change === 'context') {
        state.speechContext = 'other-thread'
      } else {
        app.unmount()
      }

      await nextTick()

      release('旧剪贴板文字')

      await new Promise<void>((resolve) => setImmediate(resolve))

      assert.equal(state.modelValue, change === 'edit' ? '新草稿' : 'draft')
    } finally {
      if (change !== 'unmount') {
        app.unmount()
      }

      message.close()
    }
  }
})

test('读取中重复拖入、切换会话再切回、输入框卸载均不串入旧附件', async () => {
  for (const unmount of [false, true]) {
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    let reads = 0
    const { app, state, files, root } = await mountComposer(
      async (transfer) => {
        reads++

        await pending

        return readBrowserTransfer(transfer)
      },
    )

    try {
      dropImage(root)

      dropImage(root)

      assert.equal(reads, 1)

      if (unmount) {
        app.unmount()
      } else {
        state.speechContext = 'other-thread'

        await nextTick()

        state.speechContext = 'computer:project:thread'

        await nextTick()
      }

      release()

      await new Promise<void>((resolve) => setImmediate(resolve))

      await nextTick()

      assert.equal(files.length, 0)
    } finally {
      if (!unmount) {
        app.unmount()
      }
    }
  }
})

test('APP and H5 convert long text after composition and preserve input on failure', async () => {
  for (const platform of ['app', 'h5'] as const) {
    const converted: string[] = []
    let accept = true
    const { app, root, state } = await mountComposer(
      undefined,
      undefined,
      platform,
      (text, complete) => {
        converted.push(text)

        complete(accept)
      },
    )
    const input = find(root, (item) => item.props.onInput !== undefined)!
    const text = '\u4e2d\u6587\u{1f600}'.repeat(18000) + '\r\n end '

    try {
      const onInput = input.props.onInput as (event: unknown) => void

      onInput({ detail: { value: text, isComposing: true } })

      await nextTick()

      assert.equal(converted.length, 0)

      assert.equal(state.modelValue, text)

      onInput({ detail: { value: text } })

      await nextTick()

      assert.deepEqual(converted, [text])

      assert.equal(state.modelValue, '')

      accept = false
      const current = find(root, (item) => item.props.onInput !== undefined)!

      ;(current.props.onInput as (event: unknown) => void)({
        detail: { value: text },
      })

      await nextTick()

      assert.equal(state.modelValue, text)
    } finally {
      app.unmount()
    }
  }
})
