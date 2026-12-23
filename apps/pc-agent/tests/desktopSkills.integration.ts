import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DesktopSkills, readDesktopSkills } from '../src/services/DesktopSkills'
import { SkillManagement } from '../src/services/SkillManagement'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { JsonLineBuffer } from '../src/codex/JsonLineBuffer'
import { resolveCodexBinary } from '../src/config/codex'
import type { CodexSkillsList } from '../src/codex/types'
import type { TestContext } from 'node:test'

/** 启动仅用于技能发现的原生 Codex app-server。
 * @param context 当前集成测试的生命周期。
 * @param home 该原生进程独立的 Codex 目录。
 */
function startSkillServer(context: TestContext, home: string) {
  const rpc = new CodexRpcClient()
  const child = spawn(
    resolveCodexBinary(),
    ['app-server', '--listen', 'stdio://'],
    {
      cwd: process.cwd(),
      env: { ...process.env, CODEX_HOME: home },
      windowsHide: true,
      stdio: 'pipe',
    },
  )
  const closed = once(child, 'close')
  const lines = new JsonLineBuffer((line) => rpc.handleLine(line))

  child.stdout
    .setEncoding('utf8')
    .on('data', (chunk: string) => lines.push(chunk))

  child.stderr.resume()

  rpc.attachInput(child.stdin)

  context.after(async () => {
    rpc.dispose()

    child.kill()

    await closed
  })

  return rpc
}

/** 创建含有有效元数据的测试技能。
 * @param directory 存放技能文件夹的目录。
 * @param name 技能文件夹与技能 ID。
 */
function writeSkill(directory: string, name: string) {
  const root = join(directory, name)
  const file = join(root, 'SKILL.md')

  mkdirSync(root, { recursive: true })

  writeFileSync(
    file,
    `---\nname: ${name}\ndescription: Tests local skill discovery\n---\n\nLocal test skill.\n`,
    'utf8',
  )

  return file.replace(new RegExp('\\\\', 'g'), '/')
}

test(
  '真实 Codex 桌面技能完整合并至隔离代理，原目录可发现且不调用模型',
  { timeout: 30000 },
  async (context) => {
    const root = mkdtempSync(join(tmpdir(), 'coder-desktop-skills-'))
    const source = await readDesktopSkills(process.cwd())
    const rpc = startSkillServer(context, root)

    context.after(async () => {
      assert.equal(dirname(resolve(root)), resolve(tmpdir()))

      rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      })
    })
    const adapter = new CodexAdapter(
      rpc,
      undefined,
      new DesktopSkills(rpc, async () => source, join(root, 'shared-skills')),
    )

    await adapter.initialize()
    const createdPath = writeSkill(
      join(root, 'skills'),
      'coder-local-integration',
    )

    const result = await adapter.listSkills(process.cwd(), true)
    const desktop = source.data
      .flatMap((entry) => entry.skills)
      .filter((entry) => entry.scope?.toLowerCase() !== 'repo')

    assert.ok(desktop.length > 0)

    const created = result.skills.find(
      (entry) => entry.name === 'coder-local-integration',
    )

    assert.equal(created?.path, createdPath)

    assert.ok(created?.enabled)

    for (const skill of desktop) {
      const synced = result.skills.find(
        (entry) =>
          entry.path === skill.path.replace(new RegExp('\\\\', 'g'), '/'),
      )

      assert.ok(synced, skill.name)

      assert.equal(synced.name, skill.name)

      assert.equal(synced.enabled, skill.enabled)
    }
    const native = await rpc.request<CodexSkillsList>('skills/list', {
      cwds: [process.cwd()],
      forceReload: true,
    })
    const paths = new Set(
      native.data.flatMap((entry) =>
        entry.skills.map((skill) =>
          skill.path.replace(new RegExp('\\\\', 'g'), '/'),
        ),
      ),
    )

    for (const skill of desktop.filter((entry) => entry.enabled)) {
      assert.ok(
        paths.has(skill.path.replace(new RegExp('\\\\', 'g'), '/')),
        skill.name + ' must be available to the running agent',
      )
    }

    assert.deepEqual(result.errors, [])

    console.log(
      `Verified desktop skills: ${desktop.length}; merged catalog: ${result.skills.length}`,
    )
  },
)

test(
  '已启动的两个 Codex 接入发现同一共享技能，原账号技能和路径仍可用',
  { timeout: 30000 },
  async (context) => {
    const root = mkdtempSync(join(tmpdir(), 'coder-shared-skills-'))
    const sharedDirectory = join(root, 'skills')
    const cwd = join(root, 'workspace')

    mkdirSync(cwd)

    const accounts = ['codex', 'api-codex'].map((name) => {
      const home = join(root, 'cli', name)

      mkdirSync(home, { recursive: true })

      const rpc = startSkillServer(context, home)
      const bridge = new DesktopSkills(
        rpc,
        async () => ({ data: [] }),
        sharedDirectory,
      )

      return { home, rpc, adapter: new CodexAdapter(rpc, undefined, bridge) }
    })

    context.after(() =>
      rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      }),
    )

    const legacy = writeSkill(
      join(accounts[0].home, 'skills'),
      'coder-legacy-integration',
    )

    await Promise.all(accounts.map(({ adapter }) => adapter.initialize()))

    await Promise.all(
      accounts.map(({ rpc }) =>
        rpc.request<CodexSkillsList>('skills/list', { cwds: [cwd] }),
      ),
    )

    const name = 'coder-shared-integration'
    const manager = new SkillManagement(
      sharedDirectory,
      join(root, 'desktop'),
      async () => ({ data: [] }),
    )
    const skill = manager.save({
      name,
      description: 'Tests live loading from settings',
      body: 'Local test skill.',
    })
    const created = join(sharedDirectory, name, 'SKILL.md').replace(
      new RegExp('\\\\', 'g'),
      '/',
    )

    for (const [index, { adapter, rpc }] of accounts.entries()) {
      const native = await rpc.request<CodexSkillsList>('skills/list', {
        cwds: [cwd],
      })

      assert.ok(
        native.data.some((entry) =>
          entry.skills.some((skill) => skill.name === name && skill.enabled),
        ),
      )

      const result = await adapter.listSkills(cwd)

      assert.equal(
        result.skills.find((skill) => skill.name === name)?.path,
        created,
      )

      assert.equal(
        result.skills.some((skill) => skill.path === legacy),
        index === 0,
      )
    }

    const updated = manager.save({
      ...skill,
      name: 'coder-shared-updated',
      body: 'Updated skill instructions.',
    })

    for (const { adapter } of accounts) {
      const skills = (await adapter.listSkills(cwd)).skills

      assert.equal(
        skills.find((entry) => entry.path === created)?.name,
        updated.name,
      )
    }

    manager.delete({ id: updated.id, revision: updated.revision })

    for (const { adapter } of accounts) {
      assert.equal(
        (await adapter.listSkills(cwd)).skills.some(
          (skill) => skill.path === created,
        ),
        false,
      )
    }
  },
)
