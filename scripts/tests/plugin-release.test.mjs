import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import ts from 'typescript'
import { rewriteReleaseImports } from '../prepare-release.mjs'

test('插件模块转为发布路径后仍可启动独立进程、加载内置插件并渲染会话视图', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-plugin-release-'))
  const source = fileURLToPath(new URL('../../', import.meta.url))
  const files = [
    'config/local.mjs',
    'packages/plugin-harness/src/PluginHarness.ts',
    'packages/plugin-harness/src/WorkspacePlugins.ts',
    'packages/plugin-harness/src/cli.ts',
    'packages/plugin-harness/src/mcp-bridge.mjs',
    'apps/plugin-host/src/main.mjs',
    'apps/plugin-host/src/text-tools.mjs',
    'apps/plugin-host/src/assistant-feed.mjs',
    'apps/plugin-host/src/assistant-tools.mjs',
    'apps/plugin-host/src/assistant-code.mjs',
    'apps/plugin-host/src/assistant-draft.mjs',
    'apps/plugin-host/src/assistant-draft-mcp.mjs',
    'apps/plugin-host/src/storage.mjs',
    'apps/plugin-host/src/archive.mjs',
    'apps/plugin-host/src/secrets.mjs',
    'packages/plugin-harness/src/PluginUploads.ts',
    'plugins/scheduler/plugin.json',
    'plugins/scheduler/index.mjs',
    'plugins/mcp-connector/plugin.json',
    'plugins/mcp-connector/index.mjs',
    'plugins/mcp-connector/config.mjs',
    'plugins/mcp-connector/client.mjs',
    'plugins/mcp-connector/automation.mjs',
    'plugins/mcp-connector/repair-policy.mjs',
    'plugins/mcp-connector/views.mjs',
  ]
  const required = JSON.parse(
    readFileSync(join(source, 'scripts/delivery-files.json'), 'utf8'),
  )

  context.after(async () => {
    await delay(150)

    assert.ok(root.startsWith(join(tmpdir(), 'coder-plugin-release-')))

    rmSync(root, { recursive: true, force: true })
  })

  for (const name of files) {
    assert.ok(required.includes(name), '交付清单缺少插件文件：' + name)
    const target = join(
      root,
      name.replace('/src/', '/app/').replace(new RegExp('\\.ts$'), '.mjs'),
    )
    const file = join(source, name)
    const text = readFileSync(file, 'utf8')

    mkdirSync(dirname(target), { recursive: true })

    writeFileSync(
      target,
      name.endsWith('.json')
        ? text
        : ts.transpileModule(
            rewriteReleaseImports(text, file).replace(
              new RegExp(
                '([\'"])(@modelcontextprotocol\\/sdk\\/[^\'"]+|cheerio|quickjs-emscripten-core|@jitl\\/quickjs-wasmfile-release-sync)\\1',
                'g',
              ),
              (_match, quote, specifier) =>
                quote + import.meta.resolve(specifier) + quote,
            ),
            {
              compilerOptions: {
                target: ts.ScriptTarget.ES2022,
                module: ts.ModuleKind.ESNext,
              },
            },
          ).outputText,
    )
  }
  const { PluginHarness } = await import(
    pathToFileURL(join(root, 'packages/plugin-harness/app/PluginHarness.mjs'))
      .href
  )
  const harness = new PluginHarness({
    directory: join(root, 'private'),
    changed: () => {},
    enqueue: async () => ({}),
  })

  context.after(() => harness.close())
  const list = await harness.list()

  assert.ok(list.some((item) => item.manifest.id === 'scheduler'))

  assert.equal(
    list.find((item) => item.manifest.id === 'mcp-connector').enabled,
    false,
  )

  await harness.request('enable', { pluginId: 'mcp-connector', enabled: true })

  assert.equal(
    (await harness.request('view', { pluginId: 'mcp-connector' })).title,
    'MCP 连接',
  )

  await harness.request('enable', { pluginId: 'scheduler', enabled: true })
  const view = await harness.request('view', {
    pluginId: 'scheduler',
    context: harness.context({ projectId: 'p', threadId: 't', settings: {} }),
  })

  assert.equal(view.title, '定时发送')

  assert.equal(view.fields[1].type, 'datetime')
  const custom = await harness.request('assistant.createTool', {
    definition: {
      name: '加税计算',
      description: '将金额增加 25%',
      recipe: {
        type: 'code',
        input: 'text',
        code: '({text}) => String(Number(text) * 1.25)',
      },
    },
    sample: { text: '4', expected: '5' },
  })

  assert.deepEqual(
    await harness.request('tool.call', {
      name: custom.pluginId + '__run',
      arguments: { text: '8' },
    }),
    { text: '10' },
  )
  const { pluginServers } = await import(
    pathToFileURL(join(root, 'packages/plugin-harness/app/cli.mjs')).href
  )

  assert.ok(
    pluginServers().coder_plugins.args[0].endsWith(
      join('app', 'mcp-bridge.mjs'),
    ),
  )
})
