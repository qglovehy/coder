import assert from 'node:assert/strict'
import { on, once } from 'node:events'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { WebSocket } from 'ws'
import type { RemoteMessage } from '@coder/protocol/remote'
import type {
  ManagedSkillCatalog,
  ManagedSkillDocument,
} from '@coder/protocol/skillManagement'
import { ProjectRegistry } from '../src/project/ProjectRegistry'
import { SkillManagement } from '../src/services/SkillManagement'
import { ProviderGateway } from '../src/websocket/ProviderGateway'

/** 创建与个人技能和授权隔离的测试目录。
 * @param context 测试清理钩子。
 */
function fixture(context: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'coder-skill-management-'))
  const shared = join(root, 'coder', 'skills')
  const desktop = join(root, 'codex', 'skills')
  const plugin = join(root, 'plugins', 'audit', 'SKILL.md')
  const repository = join(root, 'project', 'SKILL.md')

  context.after(() => rmSync(root, { recursive: true, force: true }))
  const service = new SkillManagement(shared, desktop, async () => ({
    data: [
      {
        cwd: root,
        errors: [],
        skills: [
          {
            path: plugin,
            name: 'audit:report',
            description: 'Report audit status',
            enabled: true,
          },
          {
            path: repository,
            name: 'repo-only',
            description: 'Project-specific skill',
            enabled: true,
            scope: 'repo',
          },
        ],
      },
    ],
  }))

  return { service, shared, desktop, plugin, repository }
}

test('创建共享技能，编辑桌面技能保留其元数据和附件，删除后保留恢复副本', async (context) => {
  const { service, shared, desktop, plugin, repository } = fixture(context)
  const oldFolder = join(desktop, 'existing')
  const oldFile = join(oldFolder, 'SKILL.md')
  const oldText =
    '---\r\nname: existing\r\ndescription: >-\r\n  Original description\r\nmetadata:\r\n  owner: test\r\n---\r\n\r\nOriginal skill.\r\n'

  for (const path of [oldFile, plugin, repository]) {
    mkdirSync(dirname(path), { recursive: true })

    writeFileSync(path, oldText)
  }

  writeFileSync(join(oldFolder, 'reference.md'), 'Keep this file')

  const newSkill = service.save({
    name: 'daily-report',
    description: '编写日报：记录进展',
    body: '# 日报\n\n整理改动。',
  })
  const catalog = await service.list()

  assert.equal(newSkill.source, 'shared')

  assert.equal(newSkill.description, '编写日报：记录进展')

  assert.ok(existsSync(join(shared, 'daily-report', 'SKILL.md')))

  assert.ok(!catalog.skills.some(({ name }) => name === 'repo-only'))
  const system = catalog.skills.find(({ name }) => name === 'audit:report')!
  const existing = catalog.skills.find(({ name }) => name === 'existing')!

  assert.equal(system.editable, false)

  assert.equal(service.read(system.id).markdown, oldText)

  assert.throws(() => service.delete({ id: system.id }), new RegExp('不可修改'))
  const opened = service.read(existing.id)
  const updated = service.save({
    ...opened,
    name: 'updated-skill',
    body: 'Updated skill.\n',
  })

  assert.equal(opened.description, 'Original description')

  assert.equal(updated.id, opened.id)

  assert.match(updated.markdown, new RegExp('metadata:\\r?\\n {2}owner: test'))

  assert.match(updated.markdown, new RegExp('Updated skill'))

  assert.equal(
    readFileSync(join(oldFolder, 'reference.md'), 'utf8'),
    'Keep this file',
  )

  assert.throws(
    () => service.save({ ...opened, body: 'Old revision' }),
    new RegExp('发生变化'),
  )

  assert.throws(
    () => service.delete({ id: opened.id, revision: opened.revision }),
    new RegExp('发生变化'),
  )

  assert.deepEqual(
    service.delete({ id: updated.id, revision: updated.revision }),
    { deleted: true },
  )

  assert.equal(existsSync(oldFolder), false)
  const recovery = join(dirname(desktop), 'skills-trash')
  const [folder] = readdirSync(recovery)

  assert.equal(
    readFileSync(join(recovery, folder, 'reference.md'), 'utf8'),
    'Keep this file',
  )

  assert.ok(!(await service.list()).skills.some(({ id }) => id === updated.id))
})

test('拒绝重复名称和非授权路径，桌面扫描失败时仍能读取共享技能', async (context) => {
  const { shared, desktop } = fixture(context)
  const service = new SkillManagement(shared, desktop, async () => {
    throw new Error('scan offline')
  })
  const fields = { description: 'Example', body: 'Original.' }
  const created = service.save({ name: 'existing', ...fields })

  assert.throws(
    () => service.save({ name: '../escape', ...fields }),
    new RegExp('技能名称'),
  )

  assert.throws(
    () => service.save({ name: 'con', ...fields }),
    new RegExp('技能名称'),
  )

  assert.throws(
    () => service.save({ name: 'existing', ...fields }),
    new RegExp('同名'),
  )

  assert.throws(
    () => service.read('../existing/SKILL.md'),
    new RegExp('不存在'),
  )
  const outside = join(dirname(shared), 'outside')

  mkdirSync(outside)

  writeFileSync(join(outside, 'SKILL.md'), created.markdown)

  symlinkSync(outside, join(shared, 'linked'), 'junction')
  const catalog = await service.list()

  assert.match(catalog.warning!, new RegExp('暂时无法读取'))

  assert.deepEqual(
    catalog.skills.map(({ id }) => id),
    [created.id],
  )

  assert.equal(service.read(created.id).body, 'Original.\n')
})

/** 通过真实 WebSocket 发送业务请求，忽略其他客户端事件。
 * @param socket 已建立连接的 WebSocket。
 * @param action 设置协议操作。
 * @param payload 当前请求字段。
 */
async function request(
  socket: WebSocket,
  action: string,
  payload: object = {},
) {
  const requestId = randomUUID()
  const responses = on(socket, 'message')

  socket.send(
    JSON.stringify({ version: 1, type: 'request', requestId, action, payload }),
  )

  for await (const [raw] of responses) {
    const message = JSON.parse(raw.toString()) as RemoteMessage

    if (message.type === 'response' && message.requestId === requestId) {
      return message
    }
  }

  throw new Error('设置连接提前关闭')
}

test(
  '技能设置由认证的主代理处理，无需向当前 CLI 转发请求',
  { timeout: 10000 },
  async (context) => {
    const root = mkdtempSync(join(tmpdir(), 'coder-skill-gateway-'))
    const previous = process.env.CODER_DESKTOP_HOME

    process.env.CODER_DESKTOP_HOME = join(root, 'desktop')
    const gateway = new ProviderGateway(0, 'skill-test-token', 'codex', {})
    const sockets: WebSocket[] = []

    context.after(() => {
      if (previous === undefined) {
        delete process.env.CODER_DESKTOP_HOME
      } else {
        process.env.CODER_DESKTOP_HOME = previous
      }

      for (const socket of sockets) {
        socket.terminate()
      }

      gateway.close()

      rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    })
    const local = async () => {
      throw new Error('技能管理不应调用当前 CLI')
    }

    gateway.enableWorkspace(
      new ProjectRegistry([]),
      join(root, 'workspace'),
      local,
    )

    gateway.listen((message, client) => gateway.handle(message, client, local))

    await gateway.ready()
    const address = 'ws://127.0.0.1:' + gateway.port
    const blocked = new WebSocket(address)
    const socket = new WebSocket(address)

    sockets.push(blocked, socket)

    await Promise.all([once(blocked, 'open'), once(socket, 'open')])

    assert.match(
      (await request(blocked, 'settings.skills')).error?.message ?? '',
      new RegExp('连接口令'),
    )

    assert.equal(
      (await request(socket, 'device.auth', { token: 'skill-test-token' }))
        .error,
      undefined,
    )
    const created = await request(socket, 'settings.skillSave', {
      name: 'gateway-skill',
      description: 'Settings integration',
      body: '# Real request',
    })

    assert.equal(created.error, undefined)
    const skill = created.payload as ManagedSkillDocument
    const list = (await request(socket, 'settings.skills'))
      .payload as ManagedSkillCatalog

    assert.ok(list.skills.some(({ id }) => id === skill.id))

    assert.equal(
      (await request(socket, 'settings.skillRead', { id: skill.id })).error,
      undefined,
    )

    assert.equal(
      (
        await request(socket, 'settings.skillDelete', {
          id: skill.id,
          revision: skill.revision,
        })
      ).error,
      undefined,
    )
  },
)
