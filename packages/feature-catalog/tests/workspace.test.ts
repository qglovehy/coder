import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseWorkspaceCall,
  workspaceFeatures,
  workspaceFeaturesFor,
  workspaceCatalog,
  type WorkspaceHandlers,
  threadUsageWorkspaceVersion,
  workspaceQueriesVersion,
  workspacePermissionsVersion,
  workspaceDirectoriesVersion,
  workspaceProjectRenameVersion,
  workspaceKnowledgeCaptureVersion,
  workspaceProjectRemoveVersion,
  workspaceManagementVersion,
  automaticCalls,
  projectRename,
} from '../src/workspace'

test('代理和工作区逐项校验并执行公开示例，未声明的操作和参数被拒绝', async () => {
  const handlers: WorkspaceHandlers = {
    'project.list': async () => 'project.list',
    'project.remove': async () => 'project.remove',
    'thread.status': async () => 'thread.status',
    'thread.usage': async () => 'thread.usage',
    'thread.context': async () => 'thread.context',
    'thread.stop': async () => 'thread.stop',
    'agent.switch': async () => 'agent.switch',
    'agent.list': async () => 'agent.list',
    'thread.knowledge': async () => 'thread.knowledge',
    'thread.permission': async () => 'thread.permission',
    'thread.compact': async () => 'thread.compact',
    'thread.send': async () => 'thread.send',
    'settings.open': async () => 'settings.open',
    'settings.read': async () => 'settings.read',
    'settings.update': async () => 'settings.update',
    'chat.new': async () => 'chat.new',
    'thread.new': async () => 'thread.new',
    'model.switch': async () => 'model.switch',
    'thread.open': async () => 'thread.open',
    'thread.archive': async () => 'thread.archive',
    'skill.list': async () => 'skill.list',
    'skill.read': async () => 'skill.read',
    'skill.create': async () => 'skill.create',
    'skill.update': async () => 'skill.update',
    'skill.delete': async () => 'skill.delete',
    'agent.update': async () => 'agent.update',
    'agent.create': async () => 'agent.create',
    'project.task': async () => 'project.task',
    'project.add': async () => 'project.add',
    'knowledge.export': async () => 'knowledge.export',
    'knowledge.import': async () => 'knowledge.import',
    'knowledge.capture': async () => 'knowledge.capture',
    'note.add': async () => 'note.add',
    'mcp.list': async () => 'mcp.list',
    'mcp.manage': async () => 'mcp.manage',
    'schedule.list': async () => 'schedule.list',
    'schedule.create': async () => 'schedule.create',
    'schedule.manage': async () => 'schedule.manage',
  }
  const catalog = workspaceCatalog(
    { allowed: () => true, confirm: async () => true, scope: () => 'test' },
    handlers,
  )

  assert.equal(catalog.list().length, 38)

  const remove = { id: 'project.remove', args: { project: 'CodeR 测试' } }
  const previous = workspaceFeaturesFor(workspaceKnowledgeCaptureVersion)!
  const latest = workspaceFeaturesFor(workspaceProjectRemoveVersion)!

  assert.deepEqual(
    latest.filter(({ id }) => id !== remove.id),
    previous,
  )

  assert.equal(latest.find(({ id }) => id === remove.id)?.effect, 'change')

  assert.equal(automaticCalls([remove], '移除这个项目 CodeR 测试'), false)

  const management = workspaceFeaturesFor(workspaceManagementVersion)!
  const managementIds = (id: string) =>
    id.startsWith('mcp.') || id.startsWith('schedule.')

  assert.deepEqual(
    management.filter(({ id }) => !managementIds(id)),
    latest,
  )

  assert.deepEqual(
    management.filter(({ id }) => managementIds(id)).map(({ id }) => id),
    [
      'mcp.list',
      'mcp.manage',
      'schedule.list',
      'schedule.create',
      'schedule.manage',
    ],
  )

  assert.equal(automaticCalls([{ id: 'mcp.list', args: {} }], '查看 MCP'), true)

  assert.equal(
    automaticCalls(
      [{ id: 'mcp.manage', args: { operation: 'enable' } }],
      '启用 MCP',
    ),
    false,
  )

  assert.equal(
    workspaceFeaturesFor(workspaceProjectRenameVersion)?.some(
      ({ id }) => id === 'knowledge.capture',
    ),
    false,
  )

  assert.equal(
    workspaceFeaturesFor(workspaceKnowledgeCaptureVersion)?.some(
      ({ id }) => id === 'knowledge.capture',
    ),
    true,
  )

  assert.equal(
    workspaceFeaturesFor(workspaceQueriesVersion)?.some(
      ({ id }) => id === 'thread.permission',
    ),
    false,
  )

  assert.equal(
    workspaceFeaturesFor(workspacePermissionsVersion)?.find(
      ({ id }) => id === 'thread.permission',
    )?.effect,
    'change',
  )

  assert.equal(
    workspaceFeaturesFor(workspaceDirectoriesVersion)?.some(
      ({ id }) => id === projectRename.id,
    ),
    false,
  )

  assert.equal(
    workspaceFeaturesFor(workspaceProjectRenameVersion)?.some(
      ({ id }) => id === projectRename.id,
    ),
    true,
  )

  for (const id of ['agent.list', 'thread.context']) {
    assert.equal(
      workspaceFeaturesFor(threadUsageWorkspaceVersion)?.some(
        (item) => item.id === id,
      ),
      false,
    )

    assert.equal(
      workspaceFeaturesFor(workspaceQueriesVersion)?.find(
        (item) => item.id === id,
      )?.effect,
      'read',
    )
  }

  assert.equal(
    parseWorkspaceCall({
      id: 'agent.update',
      args: { agent: '日报助手', description: '' },
    }).args.description,
    '',
  )

  assert.equal(
    workspaceFeaturesFor(7)?.some(({ id }) => id === 'thread.usage'),
    false,
  )

  assert.equal(
    workspaceFeaturesFor(threadUsageWorkspaceVersion)?.some(
      ({ id, effect }) => id === 'thread.usage' && effect === 'read',
    ),
    true,
  )

  assert.equal(
    workspaceFeaturesFor(5)?.some(({ id }) => id === 'thread.stop'),
    false,
  )

  assert.equal(
    workspaceFeaturesFor(6)?.some(({ id }) => id === 'thread.stop'),
    true,
  )

  for (const { id, example } of workspaceFeatures) {
    const call = parseWorkspaceCall({ id, args: example })

    assert.equal(await catalog.prepare(call).execute(), id)
  }

  assert.throws(() =>
    parseWorkspaceCall({ id: 'chat.new', args: {}, confirmed: true }),
  )

  assert.throws(() => parseWorkspaceCall({ id: 'app.run', args: {} }))

  for (const args of [
    { destination: 'profile:personality' },
    { destination: 'source:document', section: '笔记分组' },
    { destination: 'knowledge', markdown: '' },
  ]) {
    assert.throws(() =>
      parseWorkspaceCall({
        id: 'knowledge.capture',
        args: {
          title: '资料分析',
          markdown: '分析正文',
          ...args,
        },
      }),
    )
  }

  assert.throws(() =>
    parseWorkspaceCall({ id: 'thread.archive', args: { project: 'a' } }),
  )
})
