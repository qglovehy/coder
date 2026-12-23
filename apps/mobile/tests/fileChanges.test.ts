import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, reactive, ref } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
import {
  diffLineCounts,
  parseFileChanges,
  turnFileChanges,
} from '../src/services/fileChanges'
import type { RemoteTurn } from '../src/types/protocol'

const diff = `diff --git a/src/sample.vue b/src/sample.vue
--- a/src/sample.vue
+++ b/src/sample.vue
@@ -1,2 +1,3 @@
 same
-before
+after
+added
diff --git a/removed.txt b/removed.txt
--- a/removed.txt
+++ /dev/null
@@ -1 +0,0 @@
-removed
diff --git a/picture.png b/picture.png
Binary files a/picture.png and b/picture.png differ
`

test('文件聚合正确统计真实增删、删除及二进制，不把文件头或正文的三重符号当作文件', () => {
  const files = parseFileChanges(diff)

  assert.deepEqual(
    files.map(({ path, added, removed }) => ({ path, added, removed })),
    [
      { path: 'src/sample.vue', added: 2, removed: 1 },
      { path: 'removed.txt', added: 0, removed: 1 },
      { path: 'picture.png', added: null, removed: null },
    ],
  )
  const tricky =
    '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n--- code\n+++ code\n--- a/b.txt\n+++ b/b.txt\n@@ -0,0 +1 @@\n+new'

  assert.deepEqual(
    parseFileChanges(tricky).map((file) => [
      file.path,
      file.added,
      file.removed,
    ]),
    [
      ['a.txt', 1, 1],
      ['b.txt', 1, 0],
    ],
  )

  assert.deepEqual(diffLineCounts('@@ -1,2 +1,2 @@\n-one\n+two'), {
    added: null,
    removed: null,
  })

  assert.deepEqual(diffLineCounts(''), { added: null, removed: null })
})

test('带空格、Git 八进制中文、重命名及旧代理的裸路径文件项均能恢复', () => {
  const chinese = String.raw`diff --git "a/\346\265\213\350\257\225.txt" "b/\346\265\213\350\257\225.txt"
--- "a/\346\265\213\350\257\225.txt"
+++ "b/\346\265\213\350\257\225.txt"
@@ -0,0 +1 @@
+new`

  assert.equal(parseFileChanges(chinese)[0].path, '测试.txt')

  assert.equal(
    parseFileChanges(
      'diff --git a/old file.txt b/new file.txt\nsimilarity index 100%\nrename from old file.txt\nrename to new file.txt',
    )[0].path,
    'new file.txt',
  )

  assert.deepEqual(
    parseFileChanges(
      'D:/project/a.vue\n@@ -1 +1 @@\n-old\n+new\nD:/project/b.vue\n@@ -0,0 +1 @@\n+added',
    ).map((file) => file.path),
    ['D:/project/a.vue', 'D:/project/b.vue'],
  )
})

test('优先使用本轮 diff 快照，历史合并同文件重复修改，失败文件不计入统计', () => {
  const turn: RemoteTurn = {
    id: 'turn',
    status: 'completed',
    items: [
      {
        id: 'first',
        type: 'fileChange',
        text: '',
        status: 'completed',
        changes: [{ path: 'a.vue', diff: '@@ -1 +1 @@\n-old\n+new' }],
      },
      {
        id: 'second',
        type: 'fileChange',
        text: '',
        status: 'completed',
        changes: [{ path: 'a.vue', diff: '@@ -1 +1 @@\n-new\n+final' }],
      },
      {
        id: 'failed',
        type: 'fileChange',
        text: '',
        status: 'failed',
        changes: [{ path: 'failed.vue', diff: '@@ -0,0 +1 @@\n+added' }],
      },
    ],
  }
  const history = turnFileChanges(turn, '')

  assert.equal(history.length, 1)

  assert.equal(history[0].added, 2)

  assert.equal(history[0].removed, 2)

  assert.equal(turnFileChanges(turn, diff).length, 3)

  assert.deepEqual(turnFileChanges(undefined, ''), [])
})

test('真实变更胶囊可展开详情，跨端遮罩点击关闭，切换会话关闭弹层', async () => {
  const state = reactive({ files: parseFileChanges(diff), threadId: 'first' })
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/FileChangesSummary.vue',
      import.meta.url,
    ),
    {
      '../../../../components/AppIcon.vue': { render: () => null },
      '../../../../composables/useOutsideDismiss': {
        useOutsideDismiss: () => undefined,
      },
      '../../../../composables/usePopoverPosition': {
        usePopoverPosition: () => ({ anchorId: 'changes-anchor', style: {} }),
      },
    },
  )
  const root = node('root')
  const app = renderer().createApp({ render: () => h(component, state) })

  app.mount(root)
  const pill = find(
    root,
    (element) => element.props['aria-label'] === '查看文件变更',
  )!

  assert.equal(pill.props['aria-expanded'], false)

  ;(pill.props.onClick as () => void)()

  await nextTick()
  const file = find(
    root,
    (element) => element.props['aria-label'] === '查看 src/sample.vue 的变更',
  )!

  assert.ok(file)

  ;(file.props.onClick as () => void)()

  await nextTick()
  const back = find(
    root,
    (element) => element.props['aria-label'] === '返回文件列表',
  )!

  assert.ok(back)

  assert.equal(pill.props['aria-expanded'], true)

  ;(back.props.onClick as () => void)()

  await nextTick()

  assert.equal(
    find(root, (element) => element.props['aria-label'] === '返回文件列表'),
    undefined,
  )
  const dismiss = find(
    root,
    (element) => element.props.class === 'changes-dismiss',
  )!

  assert.ok(dismiss)

  ;(dismiss.props.onClick as () => void)()

  await nextTick()

  assert.equal(pill.props['aria-expanded'], false)

  assert.equal(
    find(root, (element) => element.props['aria-label'] === '本轮文件变更'),
    undefined,
  )

  assert.equal(
    find(root, (element) => element.props.class === 'changes-dismiss'),
    undefined,
  )

  ;(pill.props.onClick as () => void)()

  await nextTick()

  assert.equal(pill.props['aria-expanded'], true)

  state.threadId = 'second'

  await nextTick()

  assert.equal(pill.props['aria-expanded'], false)

  app.unmount()
})

test('压缩上下文按真实项状态展示进度和完成提示，不生成额外可展开工具面板', async () => {
  const item = reactive({
    id: 'compact',
    type: 'contextCompaction',
    text: '',
    status: 'inProgress',
  })
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/MessageContent.vue',
      import.meta.url,
    ),
    {
      '../../../../components/AppIcon.vue': { render: () => null },
      '../../../../components/CollapsePanel.vue': {
        render: () => h('unexpected-panel'),
      },
      './MessageAttachments.vue': { render: () => null },
      '@/components/MarkdownContent.vue': { render: () => null },
      '@/components/MixedAnswerContent.vue': { render: () => null },
    },
  )
  const root = node('root')
  const expanded = ref(false)
  const app = renderer().createApp({
    render: () =>
      h(component, { item, expanded: expanded.value, projectId: 'project' }),
  })

  app.mount(root)

  assert.ok(find(root, (element) => element.text === '正在压缩上下文…'))

  item.status = 'completed'

  await nextTick()

  assert.ok(find(root, (element) => element.text === '上下文已自动压缩'))

  assert.equal(
    find(root, (element) => element.type === 'unexpected-panel'),
    undefined,
  )

  app.unmount()
})
