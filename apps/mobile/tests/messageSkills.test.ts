import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import { skillReferences } from '@coder/protocol/skillReferences'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

const path = String.raw`C:\Users\y2545.YZQ\.codex\skills\frontend-code-zip\SKILL.md`
const reference = '[$frontend-code-zip](' + path + ')'

test('识别截图中的 Windows 技能引用，保留文字位置和原始路径', () => {
  const text = '请按 ' + reference + '\n打包'

  assert.deepEqual(skillReferences(text), [
    {
      name: 'frontend-code-zip',
      path,
      start: 3,
      end: 3 + reference.length,
    },
  ])
})

test('技能路径支持空格、嵌套括号、UNC、POSIX 和尖括号', () => {
  for (const path of [
    'C:/my skills (old (copy))/frontend/SKILL.md',
    String.raw`\\server\my skills (copy)\frontend\SKILL.md`,
    '/home/user/my skills (copy)/frontend/SKILL.md',
  ]) {
    for (const target of [path, '<' + path + '>']) {
      const text = '[$frontend](' + target + ') 和 ' + reference
      const references = skillReferences(text)

      assert.equal(references.length, 2)

      assert.equal(references[0].path, path)

      assert.equal(references[1].name, 'frontend-code-zip')
    }
  }
})

test('普通文字、网页、应用、相对路径和不完整引用不被当作技能', () => {
  for (const text of [
    '普通 **文字** <script>alert(1)</script>',
    '[$应用](app://connector)',
    '[$网页](https://example.com/SKILL.md)',
    '[$skill](relative/SKILL.md)',
    '[$skill](C:/skills/README.md)',
    '[$skill](C:/skills/SKILL.md',
    '[$skill](C:/skills/\nSKILL.md)',
  ]) {
    assert.deepEqual(skillReferences(text), [])
  }
})

for (const platform of ['h5', 'app'] as const) {
  test(`${platform} 用户消息和历史技能显示为标签，更新后保留普通文字`, async () => {
    const stub = { render: () => h('stub') }
    const component = compileComponent(
      new URL(
        '../src/pages/workspace/components/chat/MessageContent.vue',
        import.meta.url,
      ),
      {
        '@/components/AppScrollView.vue': stub,
        '@/components/MarkdownContent.vue': stub,
        '@/components/MixedAnswerContent.vue': stub,
        '@/components/CollapsePanel.vue': stub,
        '@/components/AppIcon.vue': stub,
        './MessageAttachments.vue': stub,
        './MessageImage.vue': stub,
        '@/composables/useWebPage': { useWebPage: () => ({ open: () => {} }) },
        '@/services/resourceLinks': { openMessageResource: () => {} },
        '@/services/toolPresentation': { toolHeading: () => '' },
      },
      {},
      platform,
    )
    const text = ref('请按 ' + reference + '\n打包')
    const root = node('root')
    const app = renderer().createApp({
      render: () =>
        h(component, {
          item: { id: 'history', type: 'userMessage', text: text.value },
          expanded: false,
          projectId: 'project',
        }),
    })

    app.mount(root)

    try {
      const badge = find(
        root,
        (item) => item.props.class === 'skill-reference',
      )!

      assert.ok(badge)

      assert.equal(badge.text, '$frontend-code-zip')

      assert.equal(badge.props['data-tooltip'], path)

      assert.ok(find(root, (item) => item.text === '请按 '))

      assert.ok(find(root, (item) => item.text === '\n打包'))

      text.value = '**普通文字** [$应用](app://connector)'

      await nextTick()

      assert.equal(
        find(root, (item) => item.props.class === 'skill-reference'),
        undefined,
      )

      assert.ok(find(root, (item) => item.text === text.value))
    } finally {
      app.unmount()
    }
  })
}
