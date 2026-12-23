import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { useProjectManagement } from '../src/composables/useProjectManagement'
import { useProjectStore } from '../src/store/project'
import { usePreferencesStore } from '../src/store/preferences'
import { transport } from '../src/services/transport'
import { dialogNotice, resolveDialog } from '../src/services/dialog'
import { message } from '../src/services/message'

for (const scenario of [
  'cancel',
  'success',
  'failure',
  'old-agent',
  'switch-agent',
]) {
  test(`移除项目确认与错误处理：${scenario}`, async (context) => {
    setActivePinia(createPinia())

    context.after(() => message.close())
    const projects = useProjectStore()
    const preferences = usePreferencesStore()

    preferences.agentUrl = 'ws://original'

    projects.groups = ['first', 'second'].map((id) => ({
      id,
      name: id,
      path: 'D:/Project/' + id,
      threads: [],
      nextCursor: null,
      loading: false,
      loaded: true,
      collapsed: true,
      error: '',
    }))

    projects.currentProjectId = 'first'
    const calls: string[] = []

    context.mock.method(
      transport,
      'request',
      async (action: string, payload: unknown) => {
        calls.push(action)

        if (action === 'device.status') {
          return {
            capabilities: scenario === 'old-agent' ? [] : ['project.remove'],
          }
        }

        assert.equal(action, 'project.remove')

        assert.deepEqual(payload, { projectId: 'first' })

        if (scenario === 'failure') {
          throw new Error('保存失败')
        }

        return [{ id: 'second', name: 'second' }]
      },
    )
    const management = useProjectManagement(projects, {
      disabled: () => false,
      removed: projects.removeProject,
    })
    const removal = management.remove(projects.groups[0])

    assert.equal(management.removing.value, true)

    assert.match(
      dialogNotice.value!.content,
      new RegExp('文件和历史会话会保留'),
    )

    await management.remove(projects.groups[1])

    if (scenario === 'switch-agent') {
      preferences.agentUrl = 'ws://other'
    }

    resolveDialog(dialogNotice.value!.id, scenario !== 'cancel')

    await removal

    assert.equal(management.removing.value, false)

    assert.deepEqual(
      projects.groups.map((project) => project.id),
      scenario === 'success' ? ['second'] : ['first', 'second'],
    )

    assert.equal(
      projects.currentProjectId,
      scenario === 'success' ? 'second' : 'first',
    )

    assert.equal(
      management.error.value,
      scenario === 'failure'
        ? '保存失败'
        : scenario === 'old-agent'
          ? '电脑代理版本过旧，请重启电脑代理后重试移除项目'
          : '',
    )

    assert.deepEqual(
      calls,
      scenario === 'cancel' || scenario === 'switch-agent'
        ? []
        : scenario === 'old-agent'
          ? ['device.status']
          : ['device.status', 'project.remove'],
    )
  })
}

test('移除最后一个项目清空选择，早于移除发出的列表响应不能恢复项目', async (context) => {
  setActivePinia(createPinia())
  const projects = useProjectStore()
  let finish!: (projects: unknown) => void

  context.mock.method(
    transport,
    'request',
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const refresh = projects.refresh()

  projects.currentProjectId = 'removed'

  projects.removeProject('removed')

  finish([{ id: 'removed', name: '已经移除' }])

  await refresh

  assert.equal(projects.currentProjectId, '')

  assert.equal(projects.refreshing, false)

  assert.deepEqual(projects.groups, [])
})
