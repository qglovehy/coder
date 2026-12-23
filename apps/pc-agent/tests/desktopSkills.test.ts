import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DesktopSkills, readDesktopSkills } from '../src/services/DesktopSkills'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { codexThreadInstructions } from '../src/config/codex'
import type { CodexSkillsList } from '../src/codex/types'

const cwd = join(tmpdir(), 'coder-skills-project')
const original = join(tmpdir(), 'desktop-skills/frontend-code-zip/SKILL.md')
const sharedDirectory = join(process.env.CODER_CONFIG_DIR!, 'skills')

/** 提供原生技能 RPC 边界，不接触用户的 CLI、授权和配置。 */
class SkillRpc extends CodexRpcClient {
  calls: { method: string; params: unknown }[] = []
  rejected = false
  catalog: CodexSkillsList = { data: [{ cwd, skills: [], errors: [] }] }

  /** 仅响应技能扫描与额外目录注册，拒绝意外的模型或账号请求。
   * @param method 原生请求方法。
   * @param params 发送到 CLI 的参数。
   */
  override async request<T>(method: string, params?: unknown): Promise<T> {
    this.calls.push({ method, params })

    if (method === 'initialize') {
      return {} as T
    }

    if (method === 'skills/extraRoots/set') {
      if (this.rejected) {
        throw new Error('Unsupported method')
      }

      return {} as T
    }

    assert.equal(method, 'skills/list')

    return this.catalog as T
  }

  /** 初始化测试没有连接真实 CLI，忽略用于确认握手的通知。 */
  override notify() {}
}

/** 构造原生扫描元数据，保留调用所需的原路径。
 * @param path 技能文件路径。
 * @param enabled 原生启用状态。
 * @param scope 原生技能作用域。
 */
function skill(path = original, enabled = true, scope = 'user') {
  return {
    name: 'frontend-code-zip',
    path,
    enabled,
    scope,
    description: 'Package frontend source',
    interface: { displayName: 'Frontend Zip' },
  }
}

for (const account of ['codex', 'codex2', 'codex3', 'api-codex']) {
  test(`${account} 创建技能时写入同一 CodeR 共享目录`, () => {
    const config = join(tmpdir(), 'coder-configuration')
    const desktop = join(tmpdir(), 'desktop-codex')
    const apiHome = join(config, 'api', 'test', 'cli')
    const instructions = codexThreadInstructions('保留用户偏好', {
      CODER_CONFIG_DIR: config,
      CODER_CODEX_PROFILE: account,
      CODEX_HOME: desktop,
      CODER_DESKTOP_HOME: desktop,
      ...(account === 'api-codex' ? { CODER_CODEX_HOME: apiHome } : {}),
    })
    const expected = join(config, 'skills', '<技能名>')

    assert.ok(instructions.includes(expected))

    assert.ok(instructions.includes('保留用户偏好'))

    assert.ok(!instructions.includes(desktop))

    assert.ok(!instructions.includes(apiHome))
  })

  test(`${account} 合并完整桌面目录、插件名称与原路径，不丢失代理已有技能`, async () => {
    const rpc = new SkillRpc()
    const source: CodexSkillsList = {
      data: [
        {
          cwd,
          skills: [
            skill(),
            {
              ...skill(join(tmpdir(), 'plugins/pdf/SKILL.md')),
              name: 'pdf:pdf',
            },
          ],
          errors: [],
        },
      ],
    }

    rpc.catalog.data[0].skills = [
      {
        ...skill(join(tmpdir(), account, 'skills/custom/SKILL.md')),
        name: 'local',
      },
    ]
    const bridge = new DesktopSkills(rpc, async () => source)
    const adapter = new CodexAdapter(rpc, undefined, bridge)
    const result = await adapter.listSkills(cwd, true)

    assert.deepEqual(
      result.skills.map((entry) => entry.name),
      ['local', 'frontend-code-zip', 'pdf:pdf'],
    )

    assert.equal(
      result.skills[1].path,
      original.replace(new RegExp('\\\\', 'g'), '/'),
    )

    assert.ok(result.skills.every((entry) => entry.enabled))

    assert.deepEqual(result.errors, [])

    assert.equal(rpc.calls[0].method, 'skills/extraRoots/set')

    assert.deepEqual(rpc.calls[1], {
      method: 'skills/list',
      params: { cwds: [cwd], forceReload: true },
    })

    await adapter.listSkills(cwd, true)

    assert.equal(
      rpc.calls.filter((entry) => entry.method === 'skills/extraRoots/set')
        .length,
      1,
    )
  })
}

test('相同路径去重、同名不同路径保留；两端禁用状态不被同步开启，错误如实显示', async () => {
  const rpc = new SkillRpc()
  const disabled = join(tmpdir(), 'desktop-skills/disabled/SKILL.md')

  rpc.catalog.data[0] = {
    cwd,
    skills: [
      skill(original, false),
      skill(disabled),
      skill(join(tmpdir(), 'another-same-name/SKILL.md')),
    ],
    errors: [{ path: 'bad', message: 'metadata error' }],
  }
  const bridge = new DesktopSkills(rpc, async () => ({
    data: [
      {
        cwd,
        skills: [skill(), skill(disabled, false)],
        errors: [{ path: 'bad', message: 'metadata error' }],
      },
    ],
  }))
  const result = await new CodexAdapter(rpc, undefined, bridge).listSkills(cwd)

  assert.equal(result.skills.length, 3)

  assert.deepEqual(
    result.skills.map((entry) => entry.enabled),
    [false, false, true],
  )

  assert.deepEqual(result.errors, ['metadata error'])
  const roots = (rpc.calls[0].params as { extraRoots: string[] }).extraRoots

  assert.ok(!roots.includes(join(tmpdir(), 'desktop-skills/disabled')))
})

test('项目技能不注册为全局目录；删除与禁用后移除额外目录，不留下旧技能', async () => {
  const rpc = new SkillRpc()
  const bridge = new DesktopSkills(rpc)

  await bridge.register({
    data: [
      {
        cwd,
        skills: [
          skill(),
          skill(join(cwd, '.agents/skills/repo/SKILL.md'), true, 'repo'),
        ],
        errors: [],
      },
    ],
  })

  assert.deepEqual(rpc.calls[0].params, {
    extraRoots: [
      sharedDirectory,
      join(tmpdir(), 'desktop-skills/frontend-code-zip'),
    ].sort(),
  })

  await bridge.register({
    data: [{ cwd, skills: [skill(original, false)], errors: [] }],
  })

  assert.deepEqual(rpc.calls[1].params, { extraRoots: [sharedDirectory] })
})

test('扫描与注册失败不伪装完整同步，保留代理目录且未注册的新技能不可执行', async () => {
  const rpc = new SkillRpc()

  rpc.catalog.data[0].skills = [
    { ...skill(join(tmpdir(), 'local/SKILL.md')), name: 'local' },
  ]
  let bridge = new DesktopSkills(rpc, async () => {
    throw new Error('desktop unavailable')
  })
  let result = await new CodexAdapter(rpc, undefined, bridge).listSkills(cwd)

  assert.equal(result.skills.length, 1)

  assert.match(result.errors[0], new RegExp('desktop unavailable'))

  assert.deepEqual(rpc.calls[0], {
    method: 'skills/extraRoots/set',
    params: { extraRoots: [sharedDirectory] },
  })

  rpc.rejected = true

  bridge = new DesktopSkills(rpc, async () => ({
    data: [{ cwd, skills: [skill()], errors: [] }],
  }))

  result = await new CodexAdapter(rpc, undefined, bridge).listSkills(cwd)

  assert.equal(
    result.skills.find((entry) => entry.name === 'frontend-code-zip')!.enabled,
    false,
  )

  assert.match(result.errors[0], new RegExp('Unsupported method'))
})

test('并发读取复用同一项目扫描，不把其他项目的结果或目录混入', async () => {
  const rpc = new SkillRpc()
  const calls: string[] = []
  let complete!: (value: CodexSkillsList) => void
  const bridge = new DesktopSkills(rpc, (project) => {
    calls.push(project)

    return new Promise((resolve) => {
      complete = resolve
    })
  })
  const first = bridge.list(cwd)
  const second = bridge.list(cwd)

  complete({ data: [{ cwd, skills: [skill()], errors: [] }] })

  assert.deepEqual(await first, await second)

  assert.deepEqual(calls, [cwd])
})

test('桌面目录只在初始化读取，切换项目后仍读取代理新建的技能', async () => {
  const rpc = new SkillRpc()
  const nextProject = join(tmpdir(), 'coder-skills-next-project')
  const localPath = join(tmpdir(), '.coder/cli/codex/skills/new/SKILL.md')
  const projectPath = join(cwd, '.agents/skills/repo/SKILL.md')
  const scans: string[] = []
  const bridge = new DesktopSkills(rpc, async (project) => {
    scans.push(project)

    return {
      data: [
        {
          cwd: project,
          skills: [skill(), skill(projectPath, true, 'repo')],
          errors: [],
        },
      ],
    }
  })
  const adapter = new CodexAdapter(rpc, undefined, bridge)

  await adapter.initialize()

  rpc.catalog = {
    data: [
      {
        cwd: nextProject,
        skills: [{ ...skill(localPath), name: 'new' }],
        errors: [],
      },
    ],
  }
  const refreshed = await adapter.listSkills(nextProject, true)

  assert.deepEqual(scans, [process.cwd()])

  assert.deepEqual(
    refreshed.skills.map((entry) => entry.path),
    [localPath, original].map((path) =>
      path.replace(new RegExp('\\\\', 'g'), '/'),
    ),
  )

  assert.deepEqual(rpc.calls.at(-1), {
    method: 'skills/list',
    params: { cwds: [nextProject], forceReload: true },
  })
})

test('桌面初始化读取失败后可以重试，成功的目录不会重复读取', async () => {
  const rpc = new SkillRpc()
  let reads = 0
  const bridge = new DesktopSkills(rpc, async () => {
    reads++

    if (reads === 1) {
      throw new Error('desktop temporarily unavailable')
    }

    return { data: [{ cwd, skills: [skill()], errors: [] }] }
  })

  await assert.rejects(
    bridge.list(cwd),
    new RegExp('desktop temporarily unavailable'),
  )

  await bridge.list(cwd)

  await bridge.list(cwd)

  assert.equal(reads, 2)
})

test('不为不存在的桌面目录创建配置或授权文件，显式配置错误可见', async () => {
  const home = join(tmpdir(), 'coder-missing-desktop-' + randomUUID())
  const result = await readDesktopSkills(cwd, {
    CODER_DESKTOP_HOME: home,
    CODEX_BIN: 'must-not-start',
  })

  assert.equal(existsSync(home), false)

  assert.equal(result.data[0].skills.length, 0)

  assert.match(result.data[0].errors[0].message, new RegExp('桌面目录不存在'))

  await assert.rejects(
    readDesktopSkills(cwd, { CODER_DESKTOP_HOME: 'relative' }),
    new RegExp('绝对路径'),
  )
})
