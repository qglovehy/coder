import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  protectJavaScript,
  rewriteReleaseImports,
  verifyRelease,
  dependencyNotices,
  writeReleaseDependencyLock,
} from '../prepare-release.mjs'
import { writeReleaseZip, releasePackageName } from '../pack-release.mjs'
import { bundleWindowsDesktop } from '../bundle-windows-desktop.mjs'

/** 创建隔离发布目录；不读取用户账号或启动真实 CLI。
 * @param context 测试生命周期。
 */
function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'coder-release-test-'))

  context.after(() => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

    rmSync(root, { recursive: true, force: true })
  })

  return root
}

test('正式包锁定间接依赖并拒绝未同步的依赖声明', (context) => {
  const root = fixture(context)
  const destination = join(root, 'prepared')
  const protocol = join(destination, 'packages/protocol')
  const lockFile = 'package-lock.json'
  const locked = readFileSync(
    new URL('../release-dependencies/package-lock.json', import.meta.url),
    'utf8',
  ).replaceAll('\r\n', '\n')
  const { packages } = JSON.parse(locked)
  const inferencePackages = Object.keys(packages).filter((name) =>
    new RegExp(
      '(?:^|\\/)(?:@huggingface\\/transformers|onnxruntime-(?:node|web|common))(?:\\/|$)',
    ).test(name),
  )

  assert.deepEqual(inferencePackages, [])
  const project = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  )
  const agent = JSON.parse(
    readFileSync(
      new URL('../../apps/pc-agent/package.json', import.meta.url),
      'utf8',
    ),
  )
  const rag = JSON.parse(
    readFileSync(
      new URL('../../packages/rag/package.json', import.meta.url),
      'utf8',
    ),
  )
  const pluginHost = JSON.parse(
    readFileSync(
      new URL('../../apps/plugin-host/package.json', import.meta.url),
      'utf8',
    ),
  )
  const agentDependencies = { ...agent.dependencies }

  delete agentDependencies['@coder/rag']

  delete agentDependencies['@coder/mixed-answer']

  const manifest = {
    ...packages[''],
    dependencies: {
      archiver: project.devDependencies.archiver,
      '@modelcontextprotocol/sdk':
        project.dependencies['@modelcontextprotocol/sdk'],
      yauzl: project.dependencies.yauzl,
      ...agentDependencies,
      ...pluginHost.dependencies,
      ...rag.dependencies,
      '@coder/protocol': 'file:packages/protocol',
    },
  }

  mkdirSync(protocol, { recursive: true })

  writeFileSync(
    join(protocol, 'package.json'),
    JSON.stringify(packages['packages/protocol']),
  )

  writeFileSync(join(destination, 'package.json'), JSON.stringify(manifest))

  writeReleaseDependencyLock(destination)

  assert.equal(readFileSync(join(destination, lockFile), 'utf8'), locked)

  manifest.dependencies.nodemailer = '0.0.0'

  writeFileSync(join(destination, 'package.json'), JSON.stringify(manifest))

  assert.throws(
    () => writeReleaseDependencyLock(destination),
    new RegExp('正式包依赖声明已变化'),
  )

  assert.equal(readFileSync(join(destination, lockFile), 'utf8'), locked)
})

test('npm 包压缩混淆后 ESM 导出与业务字段保持正确，不生成源码映射', async (context) => {
  const root = fixture(context)
  const code = await protectJavaScript(
    'export function describe(value: number) { return { status: "ready-to-use", result: value + 1 } }',
    { loader: 'ts' },
  )

  writeFileSync(join(root, 'compiled.mjs'), code)
  const module = await import(pathToFileURL(join(root, 'compiled.mjs')).href)

  assert.deepEqual(module.describe(41), { status: 'ready-to-use', result: 42 })

  assert.doesNotMatch(
    code,
    new RegExp('ready-to-use|sourceMappingURL|value: number'),
  )
})

test('电脑操作 MCP 发布混淆后仍可握手与发现工具，原生驱动列入交付', async (context) => {
  const root = fixture(context)
  const server = join(root, 'scripts/computer-use.mjs')
  const source = fileURLToPath(new URL('../computer-use.mjs', import.meta.url))

  mkdirSync(join(root, 'scripts'))

  mkdirSync(join(root, 'config'))

  writeFileSync(
    join(root, 'config/local.mjs'),
    readFileSync(new URL('../../config/local.mjs', import.meta.url)),
  )

  writeFileSync(server, await protectJavaScript(readFileSync(source, 'utf8')))

  const output = execFileSync(process.execPath, [server], {
    encoding: 'utf8',
    windowsHide: true,
    input:
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize' },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      ]
        .map((request) => JSON.stringify(request))
        .join('\n') + '\n',
  })
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))

  assert.equal(output[0].result.serverInfo.name, 'coder-computer')

  assert.equal(output[1].result.tools[0].name, 'computer')

  const preparation = readFileSync(
    new URL('../prepare-release.mjs', import.meta.url),
    'utf8',
  )

  assert.match(
    preparation,
    new RegExp("const runtimeScripts = \\[[\\s\\S]*?'computer-use\\.mjs'"),
  )

  assert.match(
    preparation,
    new RegExp(
      "const windowsScripts = \\[[\\s\\S]*?'computer-use-windows\\.ps1'",
    ),
  )

  assert.match(
    preparation,
    new RegExp(
      "const windowsScripts = \\[[\\s\\S]*?'computer-use-session\\.ps1'",
    ),
  )

  assert.match(
    preparation,
    new RegExp(
      "const windowsScripts = \\[[\\s\\S]*?'computer-use-session\\.vbs'",
    ),
  )

  assert.match(preparation, new RegExp("'scripts\\/computer-use-macos\\.jxa'"))

  const required = JSON.parse(
    readFileSync(new URL('../delivery-files.json', import.meta.url), 'utf8'),
  )

  for (const name of [
    'computer-use.mjs',
    'computer-use-macos.jxa',
    'computer-use-windows.ps1',
    'computer-use-overlay.ps1',
    'computer-use-session.ps1',
    'computer-use-session.vbs',
  ]) {
    assert.ok(
      required.includes('scripts/' + name),
      '交付清单缺少桌面驱动：' + name,
    )
  }
})

test('Deep Code 原生引擎桥包含在交付清单，编译后路径仍指向同一运行脚本', () => {
  const required = JSON.parse(
    readFileSync(new URL('../delivery-files.json', import.meta.url), 'utf8'),
  )
  const preparation = readFileSync(
    new URL('../prepare-release.mjs', import.meta.url),
    'utf8',
  )

  assert.ok(required.includes('scripts/deepcode-runner.mjs'))

  assert.match(
    preparation,
    new RegExp("const runtimeScripts = \\[[\\s\\S]*?'deepcode-runner\\.mjs'"),
  )
  const file = fileURLToPath(
    new URL(
      '../../apps/pc-agent/src/deepseek/DeepCodeAdapter.ts',
      import.meta.url,
    ),
  )
  const compiled = rewriteReleaseImports(readFileSync(file, 'utf8'), file)

  assert.match(
    compiled,
    new RegExp(
      '\\.\\.\\/\\.\\.\\/\\.\\.\\/\\.\\.\\/scripts\\/deepcode-runner\\.mjs',
    ),
  )
})

test('受管理 CLI 模块经过编译混淆后全部使用发布包入口，不引用源码', async (context) => {
  const root = fixture(context)
  const directory = join(root, 'apps/pc-agent/app/services')

  mkdirSync(directory, { recursive: true })

  writeFileSync(
    join(directory, 'ManagedCliService.mjs'),
    'export class ManagedCliService { constructor(provider, entry, environment) { this.provider=provider; this.entry=entry; this.environment=environment; } } export const managedCliPort=(value)=>Number(value);',
  )
  const file = fileURLToPath(
    new URL(
      '../../apps/pc-agent/src/services/ManagedCliServices.ts',
      import.meta.url,
    ),
  )
  const output = join(directory, 'ManagedCliServices.mjs')

  writeFileSync(
    output,
    await protectJavaScript(
      rewriteReleaseImports(readFileSync(file, 'utf8'), file),
      { loader: 'ts' },
    ),
  )
  const module = await import(pathToFileURL(output).href)
  const result = module.managedCliServices(
    { AGENT_MANAGED_CLIS: '1' },
    'test-token',
    8787,
  )

  for (const [provider, service] of result.services) {
    assert.equal(service.entry.includes('/src/'), false)

    assert.equal(service.entry.includes('\\src\\'), false)

    assert.ok(
      service.entry.endsWith(
        join(
          'app',
          ...(provider === 'codex2' || provider === 'codex3' ? [] : [provider]),
          'main.mjs',
        ),
      ),
    )

    assert.equal(service.environment.AGENT_MANAGED_CHILD, '1')
  }

  assert.deepEqual(
    [...result.services.keys()],
    ['deepseek', 'codex2', 'codex3', 'grok', 'claude', 'gemini'],
  )
})

test('真实授权校验经过发布转换和混淆后仍接受 Grok 官方域名并拒绝伪造地址', async (context) => {
  const root = fixture(context)
  const file = new URL(
    '../../packages/protocol/src/cliAuthentication.ts',
    import.meta.url,
  )
  const source = readFileSync(file, 'utf8')
  const rewritten = rewriteReleaseImports(source, fileURLToPath(file))
  const dependency = fileURLToPath(
    new URL('../../packages/protocol/src/apiConnections.ts', import.meta.url),
  )

  for (const browser of [false, true]) {
    const output = join(root, browser ? 'browser.mjs' : 'node.mjs')

    writeFileSync(
      join(root, 'apiConnections.mjs'),
      await protectJavaScript(
        rewriteReleaseImports(readFileSync(dependency, 'utf8'), dependency),
        { loader: 'ts', browser },
      ),
    )

    writeFileSync(
      output,
      await protectJavaScript(rewritten, { loader: 'ts', browser }),
    )
    const { cliAuthorizationUrl } = await import(pathToFileURL(output).href)

    for (const url of [
      'https://auth.x.ai/device?user_code=TEST-1234',
      'https://accounts.x.ai/device?user_code=TEST-1234',
      'https://grok.com/device',
    ]) {
      assert.equal(cliAuthorizationUrl('grok', url), url)
    }

    assert.equal(
      cliAuthorizationUrl('codex', 'https://auth.openai.com/codex/device'),
      'https://auth.openai.com/codex/device',
    )

    for (const url of [
      'https://auth.x.ai.attacker.invalid/device',
      'https://attacker-grok.com/device',
      'https://user@auth.x.ai/device',
      'http://auth.x.ai/device',
      'https://auth.openai.com/device',
    ]) {
      assert.throws(
        () => cliAuthorizationUrl('grok', url),
        new RegExp('无效授权地址'),
      )
    }
  }
})

test(
  '正式包编译混淆保留温度查询脚本与权限错误，不把拒绝访问转换成无传感器',
  {
    skip: process.platform !== 'win32',
  },
  async (context) => {
    const root = fixture(context)
    const file = fileURLToPath(
      new URL(
        '../../apps/pc-agent/src/services/ComputerTemperature.ts',
        import.meta.url,
      ),
    )
    const source = readFileSync(file, 'utf8')
    const protocol = fileURLToPath(
      new URL(
        '../../packages/protocol/src/temperatureReminders.ts',
        import.meta.url,
      ),
    )

    writeFileSync(
      join(root, 'temperatureReminders.mjs'),
      await protectJavaScript(
        rewriteReleaseImports(readFileSync(protocol, 'utf8'), protocol),
        { loader: 'ts' },
      ),
    )

    writeFileSync(
      join(root, 'ComputerTemperature.mjs'),
      await protectJavaScript(
        rewriteReleaseImports(source, file).replace(
          "'@coder/protocol/temperatureReminders'",
          "'./temperatureReminders.mjs'",
        ),
        { loader: 'ts' },
      ),
    )
    const { readComputerTemperature } = await import(
      pathToFileURL(join(root, 'ComputerTemperature.mjs')).href
    )
    const expectedCommand = source.match(
      new RegExp('const temperatureCommand = String.raw`([\\s\\S]*?)`'),
    )[1]
    let command = ''

    context.mock.method(console, 'warn', () => {})

    const result = await readComputerTemperature(
      undefined,
      async (executable, args) => {
        if (executable === 'nvidia-smi.exe') {
          throw Object.assign(new Error('Command failed'), {
            stdout: 'NVIDIA-SMI: insufficient permissions',
          })
        }

        command = Buffer.from(
          args[args.indexOf('-EncodedCommand') + 1],
          'base64',
        ).toString('utf16le')

        return {
          stdout: JSON.stringify({
            samples: [],
            failures: [
              { source: 'acpi', message: '拒绝访问', permissionDenied: true },
            ],
          }),
          stderr: '',
        }
      },
    )

    assert.equal(
      command.replaceAll('\r\n', '\n'),
      expectedCommand.replaceAll('\r\n', '\n'),
    )

    assert.equal(result.status, 'error')

    assert.match(result.reason, new RegExp('运行权限'))

    assert.equal(result.celsius, null)

    for (const direct of [false, true]) {
      const fallback = await readComputerTemperature(
        undefined,
        async (executable, args) => {
          if (executable === 'nvidia-smi.exe') {
            return { stdout: '', stderr: '' }
          }

          const prelude = `
$ProgressPreference = 'SilentlyContinue'
function Get-CimInstance {
    param($Namespace, $ClassName, $Filter, $OperationTimeoutSec)
    if ($ClassName -eq 'MSAcpi_ThermalZoneTemperature') {
        ${direct ? "return [pscustomobject]@{ InstanceName = 'TZ01'; CurrentTemperature = 3192 }" : "throw 'Access denied'"}
    }
    if ($ClassName -eq 'Win32_PerfFormattedData_Counters_ThermalZoneInformation') {
        ${direct ? "throw 'Fallback must not run when direct thermal data is available'" : "return @(0, 273, 329, 424, $null) | ForEach-Object { [pscustomobject]@{ Name = 'TZ' + [string]$_; Temperature = $_ } }"}
    }
    throw 'Invalid namespace'
}
`
          const encoded = Buffer.from(prelude + command, 'utf16le').toString(
            'base64',
          )
          const stdout = execFileSync(
            executable,
            [...args.slice(0, args.indexOf('-EncodedCommand') + 1), encoded],
            { encoding: 'utf8', windowsHide: true, timeout: 10000 },
          )

          return { stdout, stderr: '' }
        },
      )

      assert.equal(fallback.status, 'available')

      assert.equal(fallback.source, 'acpi')

      assert.equal(fallback.celsius, direct ? 46.1 : 55.9)

      assert.equal(fallback.thermalZones.length, 1)

      assert.equal(
        fallback.thermalZones[0].id,
        direct ? 'acpi:TZ01' : 'acpi:performance:TZ329',
      )

      assert.equal(fallback.reason, undefined)
    }
  },
)

test('编译路径兼容动态子服务、跨模块导入和 Mac 多 CLI 启动入口', (context) => {
  const root = fixture(context)
  const file = join(root, 'apps/pc-agent/src/services/sample.ts')

  mkdirSync(dirname(file), { recursive: true })

  writeFileSync(join(dirname(file), 'other.ts'), 'export const value = 1')

  writeFileSync(
    join(dirname(file), 'thread.handler.ts'),
    'export const handler = 1',
  )
  const source = `import { value } from './other';
import { handler } from './thread.handler';
const worker = new URL('../' + provider + '/main.ts', import.meta.url);
const entry = 'src/claude/launch.ts';`
  const compiled = rewriteReleaseImports(source, file)

  assert.match(compiled, new RegExp('\\.\\/other\\.mjs'))

  assert.match(compiled, new RegExp('\\.\\/thread\\.handler\\.mjs'))

  assert.match(compiled, new RegExp('\\/main\\.mjs'))

  assert.match(compiled, new RegExp('app\\/claude\\/launch\\.mjs'))
  const helper = rewriteReleaseImports(
    "const config = await import('../apps/pc-agent/src/config/codex.ts')",
    join(root, 'scripts/helper.mjs'),
  )

  assert.match(
    helper,
    new RegExp('apps\\/pc-agent\\/app\\/config\\/codex\\.mjs'),
  )
})

test('只对模块引用补全入口，业务中的点号和相对路径保持原值', (context) => {
  const root = fixture(context)
  const file = join(root, 'sample.ts')

  writeFileSync(join(root, 'index.ts'), 'export const value = 1')

  writeFileSync(join(root, 'other.ts'), 'export const other = 2')
  const compiled = rewriteReleaseImports(
    `export const dot = '.';
export const path = './other';
export { value } from '.';
const dynamic = import('./other');
const required = require('./other');
const asset = new URL('./other', import.meta.url);`,
    file,
  )

  assert.match(compiled, new RegExp("dot = '\\.'"))

  assert.match(compiled, new RegExp("path = '\\.\\/other'"))

  assert.match(compiled, new RegExp('from "\\.\\/index\\.mjs"'))

  assert.match(compiled, new RegExp('import\\("\\.\\/other\\.mjs"\\)'))

  assert.match(compiled, new RegExp('require\\("\\.\\/other\\.mjs"\\)'))

  assert.match(
    compiled,
    new RegExp('new URL\\("\\.\\/other\\.mjs", import\\.meta\\.url\\)'),
  )
})

test('独立 RAG 包随正式产物编译并通过本地模块路径加载', () => {
  const agentFile = fileURLToPath(
    new URL(
      '../../apps/pc-agent/src/services/SoulMemoryIndex.ts',
      import.meta.url,
    ),
  )
  const indexFile = fileURLToPath(
    new URL('../../packages/rag/src/index.ts', import.meta.url),
  )
  const agent = rewriteReleaseImports(
    readFileSync(agentFile, 'utf8'),
    agentFile,
  )
  const index = rewriteReleaseImports(
    readFileSync(indexFile, 'utf8'),
    indexFile,
  )

  assert.match(
    agent,
    new RegExp(
      'from "\\.\\.\\/\\.\\.\\/\\.\\.\\/\\.\\.\\/packages\\/rag\\/app\\/index\\.mjs"',
    ),
  )

  assert.match(index, new RegExp('from "\\.\\/RagIndex\\.mjs"'))
})

test('混淆后保留 npm 第三方许可证且不把依赖源码写入声明', (context) => {
  const root = fixture(context)
  const folder = join(root, 'node_modules/@fixture/library')

  mkdirSync(folder, { recursive: true })

  writeFileSync(
    join(folder, 'package.json'),
    '{"name":"@fixture/library","version":"1.0.0"}',
  )

  writeFileSync(join(folder, 'LICENSE'), 'fixture-license-copyright')

  writeFileSync(join(folder, 'index.js'), 'fixture-source-must-stay-private')
  const notice = dependencyNotices([join(root, 'node_modules')])

  assert.match(notice, new RegExp('@fixture\\/library@1\\.0\\.0'))

  assert.match(notice, new RegExp('fixture-license-copyright'))

  assert.doesNotMatch(notice, new RegExp('fixture-source-must-stay-private'))
})

test('发布校验拒绝原始源码、Source Map、私有环境文件及无法访问的网页资源', (context) => {
  const root = fixture(context)

  mkdirSync(join(root, 'scripts'))

  writeFileSync(join(root, 'scripts/delivery-files.json'), '["release.json"]')

  writeFileSync(join(root, 'release.json'), '{}')

  assert.equal(verifyRelease(root).files, 2)

  for (const name of [
    'sample.ts',
    'sample.vue',
    'sample.js.map',
    '.env',
    '.env.local',
  ]) {
    const path = join(root, name)

    writeFileSync(path, 'fixture-only-private-content')

    assert.throws(() => verifyRelease(root), new RegExp('源码或私有配置'))

    rmSync(path)
  }

  const assets = join(root, 'web/assets')

  mkdirSync(assets, { recursive: true })
  const hiddenChunk = join(assets, '..-node_modules-mermaid-flowchart.hash.js')

  writeFileSync(hiddenChunk, 'export default {}')

  assert.throws(
    () => verifyRelease(root),
    new RegExp('正式网页资源文件名不能以点开头'),
  )

  rmSync(hiddenChunk)

  writeFileSync(
    join(assets, 'external-node_modules-mermaid-flowchart.hash.js'),
    'export default {}',
  )

  assert.equal(verifyRelease(root).files, 3)

  rmSync(join(root, 'release.json'))

  assert.throws(() => verifyRelease(root), new RegExp('不完整'))
})

test('声明收集保留 COPYING、嵌套许可证和同包不同副本的声明，忽略业务文件', (context) => {
  const root = fixture(context)
  const folders = ['first', 'second'].map((name) => join(root, name, 'library'))

  for (const [index, folder] of folders.entries()) {
    mkdirSync(join(folder, 'licenses/nested'), { recursive: true })

    writeFileSync(
      join(folder, 'package.json'),
      JSON.stringify({ name: 'library', version: '1.0.0' }),
    )

    writeFileSync(join(folder, 'COPYING'), 'copying-' + index)

    writeFileSync(
      join(folder, 'licenses/nested/dependency.txt'),
      'nested-' + index,
    )

    writeFileSync(join(folder, 'index.js'), 'private-business-code')
  }
  const notice = dependencyNotices([join(root, 'first'), join(root, 'second')])

  for (const expected of ['copying-0', 'copying-1', 'nested-0', 'nested-1']) {
    assert.ok(notice.includes(expected))
  }

  assert.equal(notice.split('library@1.0.0').length - 1, 1)

  assert.ok(!notice.includes('private-business-code'))
})

test('正式包拒绝旧字体、Claude 图形标志和内置 Mihomo', (context) => {
  const root = fixture(context)

  mkdirSync(join(root, 'scripts'))

  writeFileSync(join(root, 'scripts/delivery-files.json'), '[]')

  for (const name of [
    'web/static/fonts/AlibabaPuHuiTi-3-55-RegularL3.woff2',
    'web/static/icons/claude.svg',
    'runtime/mihomo/win32-x64/mihomo.exe',
  ]) {
    const file = join(root, name)

    mkdirSync(dirname(file), { recursive: true })

    writeFileSync(file, 'retired-asset')

    assert.throws(() => verifyRelease(root), new RegExp('已停止分发'))

    rmSync(file)
  }
})

test('Windows 桌面依赖下载超时时切换官方地址并报告校验失败', async (context) => {
  const root = fixture(context)
  const calls = []

  await assert.rejects(
    bundleWindowsDesktop(join(root, 'prepared'), root, {
      cacheDirectory: root,
      /** 忽略测试下载日志，由断言核对错误中的地址。 */
      log() {},
      request: async (url) => {
        calls.push(new URL(url).hostname)

        if (calls.length === 1) {
          throw new DOMException('test timeout', 'TimeoutError')
        }

        return new Response('invalid NuGet archive')
      },
    }),
    new RegExp(
      'microsoft\\.web\\.webview2.*api\\.nuget\\.org 下载超时.*globalcdn\\.nuget\\.org SHA-256 校验失败',
    ),
  )

  assert.deepEqual(calls, ['api.nuget.org', 'globalcdn.nuget.org'])
})

test('发布校验拒绝 PC Agent 启动链中漏打包的相对模块', (context) => {
  const root = fixture(context)
  const agent = join(root, 'apps/pc-agent/app')
  const scripts = join(root, 'scripts')

  mkdirSync(agent, { recursive: true })

  mkdirSync(scripts)

  writeFileSync(join(scripts, 'delivery-files.json'), '[]')

  writeFileSync(join(agent, 'main.mjs'), "import './project.mjs'")

  writeFileSync(
    join(agent, 'project.mjs'),
    "export { writeDockerJson } from '../../../scripts/docker-data.mjs'",
  )

  assert.throws(
    () => verifyRelease(root),
    new RegExp('project\\.mjs.*docker-data\\.mjs'),
  )

  writeFileSync(
    join(scripts, 'docker-data.mjs'),
    'export function writeDockerJson() {}',
  )

  assert.equal(verifyRelease(root).files, 4)
})

test('archiver ZIP 保留 Mac 双架构 Node 与双击入口的执行权限，路径带空格仍完整', async (context) => {
  const root = fixture(context)
  const directory = join(root, 'App With Spaces')
  const names = [
    'Start-CodeR.command',
    'runtime/node-darwin-x64/node',
    'runtime/node-darwin-arm64/node',
    'web/index.html',
  ]

  for (const name of names) {
    mkdirSync(dirname(join(directory, name)), { recursive: true })

    writeFileSync(join(directory, name), 'fixture-only')
  }
  const file = join(root, 'release.zip')

  assert.equal((await writeReleaseZip(directory, file)).files, names.length)
  const bytes = readFileSync(file)
  let cursor = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  const modes = new Map()

  while (bytes.readUInt32LE(cursor) === 0x02014b50) {
    const length = bytes.readUInt16LE(cursor + 28)
    const name = bytes
      .subarray(cursor + 46, cursor + 46 + length)
      .toString('utf8')

    modes.set(name, bytes.readUInt32LE(cursor + 38) >>> 16)

    cursor +=
      46 +
      length +
      bytes.readUInt16LE(cursor + 30) +
      bytes.readUInt16LE(cursor + 32)
  }

  assert.equal(modes.get('CodeR/Start-CodeR.command'), 0o100755)

  assert.equal(modes.get('CodeR/runtime/node-darwin-x64/node'), 0o100755)

  assert.equal(modes.get('CodeR/runtime/node-darwin-arm64/node'), 0o100755)

  assert.equal(modes.get('CodeR/web/index.html'), 0o100644)
})

test('移除通用打包入口和旧命令，正式入口继续生成正式包', () => {
  const root = new URL('../../', import.meta.url)
  const metadata = JSON.parse(
    readFileSync(new URL('package.json', root), 'utf8'),
  )

  assert.equal(metadata.scripts['pack:source'], undefined)

  assert.equal(metadata.scripts['pack:release'], undefined)

  assert.equal(existsSync(new URL('Pack-CodeR.cmd', root)), false)

  assert.equal(existsSync(new URL('Pack-CodeR.vbs', root)), false)

  assert.match(
    readFileSync(new URL('Pack-CodeR-Release.cmd', root), 'utf8'),
    new RegExp('scripts\\\\pack-release\\.ps1'),
  )

  assert.match(
    readFileSync(new URL('Pack-CodeR-Release.vbs', root), 'utf8'),
    new RegExp('Pack-CodeR-Release\\.cmd'),
  )

  assert.match(
    readFileSync(new URL('Pack-CodeR-Release.command', root), 'utf8'),
    new RegExp('scripts\\/pack-release\\.mjs'),
  )

  for (const [system, label] of [
    ['windows', 'Windows'],
    ['macos', 'macOS-arm64'],
    ['macos-intel', 'macOS-x64'],
    ['linux', 'Linux-amd64'],
    ['linux-arm64', 'Linux-arm64'],
  ]) {
    assert.match(
      releasePackageName(system),
      new RegExp('^CodeR-Release-\\d+-' + label + '\\.zip$'),
    )
  }

  assert.throws(() => releasePackageName('unknown'), new RegExp('系统无效'))
})

for (const flavor of ['release']) {
  test(
    flavor +
      ' Windows VBS 打包入口支持特殊路径并传递失败状态，缺失入口时明确报错',
    {
      skip: process.platform !== 'win32',
    },
    (context) => {
      const root = fixture(context)
      const directory = join(root, "中文 CodeR's App & test")

      mkdirSync(directory)
      const stem = 'Pack-CodeR-Release'
      const launcher = join(directory, stem + '.vbs')

      writeFileSync(
        launcher,
        readFileSync(new URL('../../' + stem + '.vbs', import.meta.url)),
      )
      const entry = join(directory, stem + '.cmd')

      for (const code of [0, 23]) {
        writeFileSync(
          entry,
          '@echo off\r\necho %* >executed.txt\r\nexit /b ' + code + '\r\n',
        )
        let status = 0

        try {
          execFileSync('cscript.exe', ['//NoLogo', launcher], {
            cwd: root,
            windowsHide: true,
            stdio: 'pipe',
          })
        } catch (error) {
          status = error.status
        }

        assert.equal(status, code)

        assert.equal(
          readFileSync(join(directory, 'executed.txt'), 'utf8').trim(),
          '-SkipLinux -PrepareRuntimes -CodexVersion 0.179.0',
        )
      }

      rmSync(entry)

      assert.throws(
        () =>
          execFileSync('cscript.exe', ['//NoLogo', launcher], {
            cwd: root,
            windowsHide: true,
            stdio: 'pipe',
          }),
        (error) => {
          assert.equal(error.status, 1)

          assert.match(error.stderr.toString(), new RegExp('Missing file:'))

          return true
        },
      )
    },
  )
}

test('会话、助手和协议引用随程序提供的混排模块与功能清单', () => {
  for (const [path, target] of [
    [
      'apps/pc-agent/src/services/PersonalAssistant.ts',
      '../../../../packages/mixed-answer/app/index.mjs',
    ],
    [
      'apps/pc-agent/src/services/MixedAnswers.ts',
      '../../../../packages/mixed-answer/app/index.mjs',
    ],
    [
      'packages/protocol/src/mixedAnswer.ts',
      '../../mixed-answer/app/mixedAnswer.mjs',
    ],
    ['packages/mixed-answer/src/index.ts', './instruction.mjs'],
    [
      'apps/pc-agent/src/services/AssistantFeatures.ts',
      '../../../../packages/feature-catalog/app/workspace.mjs',
    ],
    ['packages/feature-catalog/src/workspace.ts', './schema.mjs'],
    [
      'packages/feature-catalog/src/management.ts',
      '../../protocol/app/taskSchedule.mjs',
    ],
    [
      'apps/pc-agent/src/services/PersonalAssistant.ts',
      '../../../../packages/agent-team/app/index.mjs',
    ],
  ]) {
    const file = fileURLToPath(new URL('../../' + path, import.meta.url))
    const code = rewriteReleaseImports(readFileSync(file, 'utf8'), file)

    assert.ok(code.includes('"' + target + '"'), path + ' → ' + target)
  }
})
