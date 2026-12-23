import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, nextTick, ref } from 'vue'
import { useComposerInput } from '../src/composables/useComposerInput'

test('会话框可按技能名称、中文名及原始说明检索，选中后插入真实桌面路径', async () => {
  const scope = effectScope()
  const text = ref('/frontend')
  const path = 'C:/Users/example/.codex/skills/frontend-code-zip/SKILL.md'
  const skills = [
    {
      name: 'frontend-code-zip',
      displayName: 'Frontend Zip',
      description: 'Package verified workspace source',
      path,
      enabled: true,
    },
    {
      name: 'hidden',
      displayName: 'Hidden',
      description: 'Disabled',
      path: 'C:/skills/hidden/SKILL.md',
      enabled: false,
    },
  ]
  let loads = 0
  const input = scope.run(() =>
    useComposerInput({
      text: () => text.value,
      history: () => [],
      skills: () => skills,
      disabled: () => false,
      update: (value) => {
        text.value = value
      },
      send: () => {},
      busy: () => false,
      steer: () => {},
      loadSkills: () => {
        loads++
      },
      canCompact: () => true,
      compact: () => {},
    }),
  )!

  try {
    input.focus()

    await nextTick()

    assert.equal(loads, 1)

    for (const query of ['/frontend-code-zip', '/前端源码', '/verified']) {
      text.value = query

      await nextTick()

      assert.equal(input.matches.value[0].name, 'frontend-code-zip')
    }

    let prevented = false

    input.onKeydown({
      key: 'Enter',
      preventDefault: () => {
        prevented = true
      },
    } as KeyboardEvent)

    assert.equal(prevented, true)

    assert.equal(text.value, '[$frontend-code-zip](' + path + ') ')

    assert.equal(input.menuVisible.value, false)

    text.value = '/hidden'

    await nextTick()

    input.choose(input.matches.value[0])

    assert.equal(text.value, '/hidden')
  } finally {
    scope.stop()
  }
})
