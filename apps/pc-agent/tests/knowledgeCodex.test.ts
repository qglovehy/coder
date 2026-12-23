import assert from 'node:assert/strict'
import childProcess, { type ExecFileOptions } from 'node:child_process'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { privateConfigMigrationMarker } from '../../../config/local.mjs'
import { completeWithKnowledgeCodex } from '../src/services/KnowledgeCodex'
import { executeAssistantCli } from '../src/services/AssistantCli'
import { createModelDirectory } from '../src/services/KnowledgeModelDirectory'
import { toolBuildExample } from '../src/services/AssistantWorkflow'

test('模型工作目录跟随迁移指向，数据盘离线时不回写旧位置', async (t) => {
  const root = await fs.realpath(
    await fs.mkdtemp(join(tmpdir(), 'coder-model-test-')),
  )

  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const source = join(root, 'old', '.coder')
  const target = join(root, 'new', '.coder')
  const id = randomUUID()
  const env = { CODER_CONFIG_DIR: source }

  await fs.mkdir(dirname(source))

  await fs.writeFile(
    source + '.location.json',
    JSON.stringify({ id, target, previous: [] }),
  )

  await assert.rejects(createModelDirectory(env), new RegExp('数据盘未连接'))

  await fs.mkdir(target, { recursive: true })

  await fs.writeFile(
    join(target, privateConfigMigrationMarker),
    JSON.stringify({ id, source, target }),
  )
  const first = await createModelDirectory(env)
  const second = await createModelDirectory(env)

  assert.equal(dirname(first.directory), join(target, 'tmp', 'models'))

  assert.notEqual(first.directory, second.directory)

  const assistant = await createModelDirectory(env, 'assistant')

  assert.equal(
    dirname(assistant.directory),
    join(target, 'chats', 'assistant-workspace'),
  )

  await assert.rejects(fs.access(source), { code: 'ENOENT' })
})

test('小R原生 CLI 在专属目录编写工具，只接收合规的成品文件', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'coder-tool-draft-'))
  const run = childProcess.execFile
  const directories = new Set<string>()
  let output = 'validated'
  const cli = t.mock.method(
    childProcess,
    'execFile',
    (
      binary: string,
      args: string[],
      options: ExecFileOptions,
      callback: () => void,
    ) => {
      const cwd = String(options.cwd)

      assert.equal(dirname(cwd), join(root, 'chats', 'assistant-workspace'))

      assert.equal(options.env?.CODEX_HOME, join(root, 'cli', 'codex2'))

      assert.equal(options.env?.TEMP, cwd)

      assert.ok(args.includes('default_permissions="coder-tool-draft"'))

      assert.ok(
        args.includes('permissions.coder-tool-draft.network.enabled=false'),
      )

      assert.ok(args.includes('shell_environment_policy.inherit="none"'))

      assert.ok(
        args.some((arg) => arg.includes('enabled_tools=["verify_sample"]')),
      )

      assert.equal(args.includes('shell_tool'), false)

      assert.ok(args.includes('approval_policy="never"'))

      directories.add(cwd)

      return run(
        binary,
        [
          '-e',
          `
        const assert = require('node:assert/strict');
        const fs = require('node:fs');
        const request = JSON.parse(fs.readFileSync('request.json', 'utf8'));
        assert.equal(request.documents[0].text, 'example input');
        const example = JSON.parse(fs.readFileSync('example.json', 'utf8'));
        if (process.argv[1] === 'validated') {
          fs.writeFileSync('tool.json', JSON.stringify(example));
        } else if (process.argv[1] === 'linked') {
          fs.linkSync('example.json', 'tool.json');
        }
        console.log('The final chat message is not the artifact.');
      `,
          output,
        ],
        options,
        callback,
      )
    },
  )

  syncBuiltinESMExports()

  t.after(async () => {
    cli.mock.restore()

    syncBuiltinESMExports()

    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const draft = () =>
    executeAssistantCli(
      {
        provider: 'codex2',
        model: 'fixture',
        environment: {
          ...process.env,
          CODER_CONFIG_DIR: root,
          CODEX_BIN: process.execPath,
        },
      },
      '按示例编写',
      JSON.stringify({
        documents: [{ name: 'example.txt', text: 'example input' }],
      }),
      { example: JSON.stringify(toolBuildExample) },
    )

  assert.deepEqual(JSON.parse(await draft()), toolBuildExample)

  output = 'missing'

  await assert.rejects(draft(), new RegExp('未交付 tool\\.json'))

  output = 'linked'

  await assert.rejects(draft(), new RegExp('文件类型或大小无效'))

  assert.equal(directories.size, 3)
})

test('模型临时目录持续被占用时保留原始结果、失败和超时，日志不暴露路径', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'coder-model-test-'))
  const timeout = new AbortController()
  const directories = new Set<string>()
  const run = childProcess.execFile
  const remove = fs.rm
  const warn = t.mock.method(console, 'warn', () => {})
  const closed = new Set<string>()
  const cleaned: string[] = []
  const exits: Promise<void>[] = []
  let script = 'console.log("有效结果")'
  const cli = t.mock.method(
    childProcess,
    'execFile',
    (
      file: string,
      _args: string[],
      options: ExecFileOptions,
      callback: () => void,
    ) => {
      const cwd = String(options.cwd)

      assert.equal(dirname(cwd), join(root, 'tmp', 'models'))

      assert.match(basename(cwd), new RegExp('^request-\\w+$'))

      for (const key of ['TEMP', 'TMP', 'TMPDIR']) {
        assert.equal(options.env?.[key], cwd)
      }

      directories.add(cwd)
      const child = run(file, ['-e', script], options, callback)

      if (directories.size === 3) {
        child.once('spawn', () =>
          timeout.abort(new DOMException('超时', 'TimeoutError')),
        )
      }

      exits.push(
        new Promise<void>((resolve) =>
          child.once('close', () => {
            closed.add(cwd)

            resolve()
          }),
        ),
      )

      return child
    },
  )
  const cleanup = t.mock.method(
    fs,
    'rm',
    async (...args: Parameters<typeof remove>) => {
      if (!directories.has(String(args[0]))) {
        return remove(...args)
      }

      assert.ok((args[1]?.maxRetries ?? 0) > 0)

      assert.ok(closed.has(String(args[0])))

      cleaned.push(String(args[0]))
      throw Object.assign(new Error('目录被占用 ' + args[0]), { code: 'EBUSY' })
    },
  )

  syncBuiltinESMExports()

  t.after(async () => {
    cli.mock.restore()

    cleanup.mock.restore()

    syncBuiltinESMExports()

    await remove(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const complete = (signal?: AbortSignal) =>
    completeWithKnowledgeCodex(
      'codex',
      'test',
      '生成工具',
      '今日新闻',
      { ...process.env, CODEX_BIN: process.execPath, CODER_CONFIG_DIR: root },
      undefined,
      signal,
    )

  assert.equal(await complete(), '有效结果')

  script = 'process.exitCode = 1'

  await assert.rejects(complete(), new RegExp('Codex 模型请求失败'))

  script = 'setTimeout(() => {}, 5000)'

  await assert.rejects(complete(timeout.signal), new RegExp('模型响应超时'))

  await Promise.all(exits)

  assert.equal(directories.size, 3)

  assert.deepEqual(cleaned, [...directories])

  assert.equal(warn.mock.callCount(), 3)

  for (const call of warn.mock.calls) {
    assert.deepEqual(call.arguments, ['模型临时目录清理失败', 'EBUSY'])
  }
})
