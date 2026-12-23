import { execFile } from 'node:child_process'
import { isDeepStrictEqual, promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { transform } from 'esbuild'
import JavaScriptObfuscator from 'javascript-obfuscator'
import { projectRoot, privateConfigDirectory } from '../config/local.mjs'
import { exportSource } from './export-source.mjs'
import { embeddingInstallAsset } from './package-files.mjs'
import { bundleNodeRuntime, deliveryFileCount } from './prepare-delivery.mjs'
import { bundleWindowsDesktop } from './bundle-windows-desktop.mjs'

const execute = promisify(execFile)
const runtimeScripts = [
  'docker-backup.mjs',
  'docker-control.mjs',
  'docker-data.mjs',
  'docker-server.mjs',
  'docker-runtime.mjs',
  'docker-manager.mjs',
  'docker-cli.mjs',
  'deepcode-runner.mjs',
  'computer-use.mjs',
  'storage-maintenance.mjs',
  'platform-runtime.mjs',
  'local-storage-status.mjs',
  'package-files.mjs',
  'archive.mjs',
  'process-control.mjs',
  'linux-service.mjs',
  'installation-guard.mjs',
  'export-source.mjs',
  'uninstall.mjs',
  'windows-native-uninstall.mjs',
  'uninstall-core.mjs',
  'uninstall-platform.mjs',
  'uninstall-server.mjs',
  'uninstall-worker.mjs',
  'installer-server.mjs',
  'first-start-config.mjs',
  'first-start-mac.mjs',
  'mac-offline-dependencies.mjs',
  'first-start-linux.mjs',
  'install-linux.mjs',
  'linux-web.mjs',
  'linux-proxy.mjs',
  'agent-startup-mac.mjs',
  'desktop-mode.mjs',
  'windows-desktop.mjs',
  'agent-startup-linux.mjs',
  'start-workspace-services.mjs',
  'account-shortcut-config.mjs',
  'release-web.mjs',
  'start-release-web.mjs',
  'web-port.mjs',
]
const windowsScripts = [
  'computer-use-windows.ps1',
  'computer-use-overlay.ps1',
  'computer-use-session.ps1',
  'computer-use-session.vbs',
  'show-uninstaller.ps1',
  'uninstall-windows.ps1',
  'windows-native-installer.ps1',
  'show-installer.ps1',
  'setup-runtime.ps1',
  'first-start.ps1',
  'start-agent.ps1',
  'start-mobile-chrome.ps1',
  'install-desktop-shortcut.ps1',
  'install-desktop-action.ps1',
  'desktop-action.ps1',
  'select-directory.ps1',
  'select-desktop-file.ps1',
  'agent-startup.ps1',
  'install-agent-boot-task.ps1',
  'open-desktop-resource.ps1',
  'open-local-workbench.ps1',
  'start-codex-cli.ps1',
  'switch-codex-account.ps1',
  'update-codex-cli.ps1',
  'cleanup-codex-cli.ps1',
]

/** 收集一个受控目录下的普通文件，拒绝目录链接。
 * @param directory 打包流程创建或源码导出的目录。
 */
export function releaseFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = join(directory, entry.name)

    if (entry.isSymbolicLink()) {
      throw new Error('正式发布不允许文件链接：' + file)
    }

    return entry.isDirectory() ? releaseFiles(file) : [file]
  })
}

/** 汇总 npm 依赖的许可证，压缩混淆去掉代码注释后仍保留分发声明。
 * @param directories 前端与根工程安装的依赖目录。
 */
export function dependencyNotices(directories) {
  const notices = new Map()

  /** 只读取许可证文件和专用声明目录，不混入依赖业务源码。
   * @param directory 当前包根目录或声明子目录。
   * @param nested 是否位于专用声明目录。
   */
  function legalFiles(directory, nested = false) {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const file = join(directory, entry.name)
      const legal = new RegExp(
        '^(?:licen[cs]es?|notices?|copying|copyrights?|third[-_ ]?party(?:[-_ ]?(?:notices?|licen[cs]es?))?)(?:[._ -].*)?$',
        'i',
      ).test(entry.name)

      if (entry.isSymbolicLink()) {
        return []
      }

      if (entry.isDirectory()) {
        return nested || legal ? legalFiles(file, true) : []
      }

      return entry.isFile() && (nested || legal)
        ? [readFileSync(file, 'utf8')]
        : []
    })
  }

  /** 遍历实际依赖包，只读取许可证及包名，不交付依赖源码。
   * @param directory 当前 node_modules 或作用域目录。
   */
  function collect(directory) {
    if (!existsSync(directory)) {
      return
    }

    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) {
        continue
      }
      const folder = join(directory, entry.name)

      if (entry.name.startsWith('@')) {
        collect(folder)

        continue
      }
      const manifest = join(folder, 'package.json')

      if (!existsSync(manifest)) {
        continue
      }
      const metadata = JSON.parse(readFileSync(manifest, 'utf8'))
      const key = metadata.name + '@' + metadata.version
      const licenses = legalFiles(folder)

      if (licenses.length) {
        const content = notices.get(key) || new Set()

        for (const license of licenses) {
          content.add(license)
        }

        notices.set(key, content)
      }

      collect(join(folder, 'node_modules'))
    }
  }

  for (const directory of directories) {
    collect(directory)
  }

  return (
    [...notices.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, notice]) => key + '\n\n' + [...notice].sort().join('\n\n'))
      .join('\n\n--------------------\n\n') + '\n'
  )
}

/** 只调整编译产物的模块路径，不改动原源码；混淆由 npm 包完成。
 * @param source 需要编译的模块文本。
 * @param file 模块原位置，供无扩展名的相对导入解析使用。
 */
export function rewriteReleaseImports(source, file) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const result = ts.transform(ast, [
    (context) => {
      /** 递归调整静态导入及 fork/new URL 使用的固定路径字符串。
       * @param item 当前语法节点。
       */
      function visit(item) {
        if (ts.isStringLiteral(item)) {
          let value = item.text
          const parent = item.parent
          const moduleReference =
            ((ts.isImportDeclaration(parent) ||
              ts.isExportDeclaration(parent)) &&
              parent.moduleSpecifier === item) ||
            (ts.isCallExpression(parent) &&
              parent.arguments[0] === item &&
              (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
                (ts.isIdentifier(parent.expression) &&
                  parent.expression.text === 'require'))) ||
            (ts.isNewExpression(parent) &&
              ts.isIdentifier(parent.expression) &&
              parent.expression.text === 'URL' &&
              parent.arguments?.[0] === item &&
              parent.arguments[1]?.getText(ast) === 'import.meta.url')

          if (
            moduleReference &&
            value.startsWith('.') &&
            existsSync(resolve(dirname(file), value + '.ts'))
          ) {
            value += '.mjs'
          }

          if (
            moduleReference &&
            value.startsWith('.') &&
            value.endsWith('.js') &&
            existsSync(resolve(dirname(file), value.slice(0, -3) + '.ts'))
          ) {
            value = value.slice(0, -3) + '.mjs'
          }

          if (
            moduleReference &&
            value.startsWith('.') &&
            existsSync(resolve(dirname(file), value, 'index.ts'))
          ) {
            value += '/index.mjs'
          }

          if (
            moduleReference &&
            (value === '@coder/rag' || value === '@coder/mixed-answer/source')
          ) {
            const name = value === '@coder/rag' ? 'rag' : 'mixed-answer'
            const workspace = new RegExp(
              '^(.*)\\/(?:apps|packages)\\/[^/]+\\/src\\/',
            ).exec(file.replaceAll('\\', '/'))?.[1]

            if (workspace) {
              const path = relative(
                dirname(file),
                join(workspace, 'packages', name, 'app/index.mjs'),
              ).replaceAll('\\', '/')

              value = path.startsWith('.') ? path : './' + path
            }
          }

          value = value
            .replaceAll('apps/pc-agent/src/', 'apps/pc-agent/app/')
            .replaceAll('packages/protocol/src/', 'packages/protocol/app/')
            .replaceAll('packages/plugin-sdk/src/', 'packages/plugin-sdk/app/')
            .replaceAll(
              'packages/plugin-harness/src/',
              'packages/plugin-harness/app/',
            )
            .replaceAll('apps/plugin-host/src/', 'apps/plugin-host/app/')
            .replaceAll('agent-team/src/', 'agent-team/app/')
            .replaceAll('feature-catalog/src/', 'feature-catalog/app/')
            .replaceAll('mixed-answer/src/', 'mixed-answer/app/')
            .replaceAll('plugin-sdk/src/', 'plugin-sdk/app/')

          if (
            value.startsWith('src/') &&
            file.replaceAll('\\', '/').includes('/apps/pc-agent/src/')
          ) {
            value = 'app/' + value.slice(4)
          }

          if (value.endsWith('.ts')) {
            value = value.slice(0, -3) + '.mjs'
          }

          if (value !== item.text) {
            return ts.factory.createStringLiteral(value)
          }
        }

        return ts.visitEachChild(item, visit, context)
      }

      return (root) => ts.visitNode(root, visit)
    },
  ])

  try {
    return ts.createPrinter().printFile(result.transformed[0])
  } finally {
    result.dispose()
  }
}

/** 使用 esbuild 压缩、javascript-obfuscator 混淆，保留 API 字段及 ESM 导出名。
 * @param source JavaScript 或 TypeScript 源文本。
 * @param options 编译语言及浏览器/Node 目标。
 */
export async function protectJavaScript(source, options = {}) {
  const compiled = await transform(source, {
    loader: options.loader || 'js',
    target: options.browser ? 'es2020' : 'node24',
    format: 'esm',
    minify: true,
    sourcemap: false,
    legalComments: 'none',
  })

  return (
    JavaScriptObfuscator.obfuscate(compiled.code, {
      target: options.browser ? 'browser-no-eval' : 'node',
      compact: true,
      identifierNamesGenerator: 'hexadecimal',
      renameGlobals: false,
      renameProperties: false,
      stringArray: true,
      stringArrayEncoding: ['base64'],
      stringArrayThreshold: 0.65,
      controlFlowFlattening: false,
      deadCodeInjection: false,
      selfDefending: false,
      debugProtection: false,
      disableConsoleOutput: false,
      sourceMap: false,
      seed: 181026,
    }).getObfuscatedCode() + '\n'
  )
}

/** 写入新发布目录中的一个文件，自动创建父目录。
 * @param destination 本次独立发布目录。
 * @param name 由打包流程指定的相对路径。
 * @param content 文件内容。
 */
function put(destination, name, content) {
  const file = join(destination, name)

  mkdirSync(dirname(file), { recursive: true })

  writeFileSync(file, content)
}

/** 写入固定的正式包锁文件，避免每次发布重新解析间接依赖。
 * @param destination 已生成正式包和共享协议的 package.json 的目录。
 * @param root 项目根目录，包含随源码维护的正式包锁文件。
 */
export function writeReleaseDependencyLock(destination, root = projectRoot) {
  const content = readFileSync(
    join(root, 'scripts/release-dependencies/package-lock.json'),
    'utf8',
  ).replaceAll('\r\n', '\n')
  const lock = JSON.parse(content)

  if (Object.keys(lock.packages ?? {}).some(embeddingInstallAsset)) {
    throw new Error('正式包依赖锁文件包含可选向量推理运行库')
  }

  for (const name of ['', 'packages/protocol']) {
    const manifest = JSON.parse(
      readFileSync(join(destination, name, 'package.json'), 'utf8'),
    )
    const selected = lock.packages?.[name]

    if (
      lock.lockfileVersion !== 3 ||
      !selected ||
      [
        'name',
        'version',
        'engines',
        'dependencies',
        'optionalDependencies',
        'peerDependencies',
        'peerDependenciesMeta',
      ].some((key) => !isDeepStrictEqual(manifest[key], selected[key]))
    ) {
      throw new Error(
        '正式包依赖声明已变化，请同步 scripts/release-dependencies/package-lock.json：' +
          (name || 'package.json'),
      )
    }
  }

  put(destination, 'package-lock.json', content)
}

/** 检查 PC Agent 启动时静态导入的相对模块是否随包交付。
 * @param directory 编译后的独立发布目录。
 * @param files 发布目录内的普通文件集合。
 */
function verifyAgentImports(directory, files) {
  const entry = join(directory, 'apps/pc-agent/app/main.mjs')
  const pending = files.has(entry) ? new Set([entry]) : new Set()

  for (const file of pending) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
    )

    for (const statement of source.statements) {
      if (
        !ts.isImportDeclaration(statement) &&
        !ts.isExportDeclaration(statement)
      ) {
        continue
      }

      const specifier = statement.moduleSpecifier

      if (!specifier || !ts.isStringLiteral(specifier)) {
        continue
      }

      const name = specifier.text

      if (!name.startsWith('./') && !name.startsWith('../')) {
        continue
      }

      const target = resolve(dirname(file), name)

      if (!files.has(target)) {
        throw new Error(
          '正式发布模块缺失：' + relative(directory, file) + ' → ' + name,
        )
      }

      if (new RegExp('\\.m?js$').test(target)) {
        pending.add(target)
      }
    }
  }
}

/** 检查自有程序不含原始源码、开发文件或 Source Map，且启动模块完整。
 * @param directory 编译后的独立发布目录。
 */
export function verifyRelease(directory) {
  directory = resolve(directory)
  const files = releaseFiles(directory)

  for (const file of files) {
    const name = relative(directory, file).replaceAll('\\', '/')

    if (
      name.startsWith('runtime/mihomo/') ||
      new RegExp('(?:^|/)AlibabaPuHuiTi[^/]*\\.(?:woff2?|ttf|otf)$', 'i').test(
        name,
      ) ||
      new RegExp('(?:^|/)icons/claude\\.(?:svg|png)$', 'i').test(name)
    ) {
      throw new Error('正式包包含已停止分发的第三方资源：' + name)
    }

    if (embeddingInstallAsset(name)) {
      throw new Error('正式包包含向量模型或推理运行库：' + name)
    }

    if (name.startsWith('runtime/')) {
      continue
    }

    if (
      name.startsWith('web/assets/') &&
      name.split('/').some((part) => part.startsWith('.'))
    ) {
      throw new Error('正式网页资源文件名不能以点开头：' + name)
    }

    if (
      new RegExp(
        '(?:^|\\/)(?:src|tests|docs|\\.git|node_modules)(?:\\/|$)|\\.(?:ts|vue|map|cs)$',
      ).test(name) ||
      (new RegExp('(?:^|\\/)\\.env(?:\\..*)?$').test(name) &&
        !name.endsWith('.example'))
    ) {
      throw new Error('正式包包含源码或私有配置：' + name)
    }
  }
  const required = JSON.parse(
    readFileSync(join(directory, 'scripts/delivery-files.json'), 'utf8'),
  )

  for (const name of required) {
    if (!existsSync(join(directory, name))) {
      throw new Error('正式发布文件不完整：' + name)
    }
  }

  verifyAgentImports(directory, new Set(files))

  return { files: deliveryFileCount(directory) }
}

/** 生成不含原始源码的运行目录；Windows/Mac 共用 ESM 产物和平台运行依赖锁文件。
 * @param destination 不存在且位于项目之外的发布目录。
 * @param options 源码、配置、运行环境、Windows 桌面组件和可选网页构建动作。
 */
export async function prepareRelease(destination, options = {}) {
  const root = options.root || projectRoot

  const source = join(
    dirname(resolve(destination)),
    '.release-source-' + randomUUID(),
  )

  exportSource(
    source,
    root,
    options.privateDirectory || privateConfigDirectory(),
  )

  try {
    if (
      existsSync(destination) ||
      (!isAbsolute(relative(root, resolve(destination))) &&
        !relative(root, resolve(destination)).startsWith('..' + sep))
    ) {
      throw new Error('正式发布目录必须在项目之外且尚不存在')
    }

    mkdirSync(destination, { recursive: true })

    console.log('编译并混淆电脑代理、共享协议和安装程序…')

    for (const name of [
      'apps/pc-agent/src',
      'packages/protocol/src',
      'packages/feature-catalog/src',
      'packages/agent-team/src',
      'packages/mixed-answer/src',
      'packages/rag/src',
      'packages/plugin-sdk/src',
      'packages/plugin-harness/src',
      'apps/plugin-host/src',
      'apps/relay-server/src',
    ]) {
      for (const file of releaseFiles(join(source, name))) {
        if (
          !new RegExp('\\.(?:ts|mjs)$').test(file) ||
          file.endsWith('.d.ts')
        ) {
          continue
        }
        const target = relative(source, file)
          .replaceAll('\\', '/')
          .replace('/src/', '/app/')
          .replace(new RegExp('\\.ts$'), '.mjs')
        const content = rewriteReleaseImports(readFileSync(file, 'utf8'), file)

        put(
          destination,
          target,
          await protectJavaScript(content, {
            loader: file.endsWith('.ts') ? 'ts' : 'js',
          }),
        )
      }
    }

    for (const file of releaseFiles(join(source, 'plugins'))) {
      const target = relative(source, file).replaceAll('\\', '/')

      if (file.endsWith('.mjs')) {
        put(
          destination,
          target,
          await protectJavaScript(readFileSync(file, 'utf8')),
        )
      } else if (file.endsWith('.json')) {
        put(destination, target, readFileSync(file, 'utf8'))
      }
    }

    for (const file of ['package.json', 'package-lock.json']) {
      const name = 'scripts/embedding-runtime/' + file

      put(
        destination,
        name,
        readFileSync(join(source, name), 'utf8').replaceAll('\r\n', '\n'),
      )
    }

    for (const name of [
      'config/local.mjs',
      ...runtimeScripts.map((file) => 'scripts/' + file),
    ]) {
      put(
        destination,
        name,
        await protectJavaScript(
          rewriteReleaseImports(
            readFileSync(join(source, name), 'utf8'),
            join(source, name),
          ),
        ),
      )
    }

    for (const name of [
      'LICENSE',
      'NOTICE',
      'THIRD_PARTY_NOTICES.md',
      'third-party/npm-inventory.json',
      'third-party/elkjs-LICENSE.md',
      'third-party/elkjs-SOURCE.md',
      'Start-CodeR.cmd',
      'Start-CodeR.vbs',
      'Start-CodeR.command',
      'Start-CodeR.sh',
      'Uninstall-CodeR.cmd',
      'Uninstall-CodeR.vbs',
      'Uninstall-CodeR.command',
      ...windowsScripts.map((file) => 'scripts/' + file),
      'scripts/computer-use-macos.jxa',
      'scripts/desktop-action.vbs',
      'apps/pc-agent/.env.example',
      'apps/pc-agent/.env.deepseek.example',
      'apps/pc-agent/.env.grok.example',
      'apps/pc-agent/.env.claude.example',
      'apps/relay-server/.env.example',
      'apps/mobile/pack.android.example.json',
    ]) {
      put(destination, name, readFileSync(join(source, name)))
    }

    for (const name of [
      'windows.ps1',
      'window.xaml',
      'macos.jxa',
      'macos-motion.jxa',
      'macos-sprite.jxa',
      'macos-effects.jxa',
      'macos-face.jxa',
      'macos-accessories.jxa',
      'macos-menu.jxa',
      'sprite.ps1',
      'motion.ps1',
      'effects.ps1',
      'face.ps1',
      'accessories.ps1',
      'menu.ps1',
      'menu.xaml',
      'motions.json',
      'faces.json',
      'lights.json',
      'fire.json',
      'accessories.json',
      'menu.json',
      'xiaoma.png',
      'xiaoma-body.png',
      'xiaoma-left-arm.png',
      'xiaoma-right-arm.png',
      'xiaoma.zip',
    ]) {
      const file = 'scripts/desktop-pet/' + name

      put(destination, file, readFileSync(join(source, file)))
    }

    for (const name of ['setup.html', 'setup.css', 'setup.js', 'coder']) {
      put(
        destination,
        'docker/' + name,
        readFileSync(join(source, 'docker', name)),
      )
    }

    for (const file of releaseFiles(join(source, 'scripts/installer'))) {
      const name =
        'scripts/installer/' + relative(join(source, 'scripts/installer'), file)

      put(
        destination,
        name,
        file.endsWith('.js')
          ? await protectJavaScript(readFileSync(file, 'utf8'), {
              browser: true,
            })
          : readFileSync(file),
      )
    }

    for (const file of releaseFiles(join(source, 'scripts/assets'))) {
      if (new RegExp('\\.(ico|icns)$').test(file)) {
        put(
          destination,
          'scripts/assets/' + relative(join(source, 'scripts/assets'), file),
          readFileSync(file),
        )
      }
    }

    put(
      destination,
      'third-party/npm-NOTICES.txt',
      dependencyNotices([
        join(root, 'node_modules'),
        join(root, 'apps/mobile/node_modules'),
        join(root, 'third-party/npm-reviewed'),
      ]),
    )

    put(
      destination,
      'config/remote.json',
      '{"relayEnabled":false,"relayUrl":"","deviceId":"my-pc"}\n',
    )

    put(destination, 'apps/pc-agent/config/projects.json', '[]\n')
    const agentPackage = JSON.parse(
      readFileSync(join(source, 'apps/pc-agent/package.json'), 'utf8'),
    )
    const pluginHostPackage = JSON.parse(
      readFileSync(join(source, 'apps/plugin-host/package.json'), 'utf8'),
    )
    const ragPackage = JSON.parse(
      readFileSync(join(source, 'packages/rag/package.json'), 'utf8'),
    )
    const agentDependencies = { ...agentPackage.dependencies }

    delete agentDependencies['@coder/rag']

    delete agentDependencies['@coder/mixed-answer']

    const metadata = JSON.parse(
      readFileSync(join(source, 'packages/protocol/package.json'), 'utf8'),
    )

    put(
      destination,
      'packages/protocol/package.json',
      JSON.stringify(
        { ...metadata, exports: { './*': './app/*.mjs' } },
        null,
        2,
      ),
    )

    put(
      destination,
      'packages/rag/package.json',
      JSON.stringify(
        {
          ...ragPackage,
          exports: { '.': './app/index.mjs' },
          scripts: undefined,
          devDependencies: undefined,
        },
        null,
        2,
      ),
    )

    for (const name of ['pc-agent', 'relay-server', 'mobile']) {
      put(
        destination,
        'apps/' + name + '/package.json',
        JSON.stringify({ name, private: true, type: 'module' }),
      )
    }

    put(
      destination,
      'package.json',
      JSON.stringify(
        {
          name: 'coder-release',
          version: '1.0.0',
          private: true,
          type: 'module',
          engines: { node: '>=24' },
          dependencies: {
            archiver: JSON.parse(
              readFileSync(join(root, 'package.json'), 'utf8'),
            ).devDependencies.archiver,
            '@modelcontextprotocol/sdk': JSON.parse(
              readFileSync(join(root, 'package.json'), 'utf8'),
            ).dependencies['@modelcontextprotocol/sdk'],
            yauzl: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
              .dependencies.yauzl,
            ...agentDependencies,
            ...pluginHostPackage.dependencies,
            ...ragPackage.dependencies,
            '@coder/protocol': 'file:packages/protocol',
          },
        },
        null,
        2,
      ),
    )

    writeReleaseDependencyLock(destination, root)

    console.log('构建正式网页并混淆浏览器 JS…')

    if (options.buildWeb) {
      await options.buildWeb(join(destination, 'web'))
    } else {
      const cli = [
        join(
          root,
          'apps/mobile/node_modules/@dcloudio/vite-plugin-uni/bin/uni.js',
        ),
        join(root, 'node_modules/@dcloudio/vite-plugin-uni/bin/uni.js'),
      ].find(existsSync)

      if (!cli) {
        throw new Error('缺少前端构建依赖，请先安装项目依赖')
      }

      await execute(
        process.execPath,
        [cli, 'build', '-p', 'h5', '--config', 'vite.release.config.ts'],
        {
          cwd: join(root, 'apps/mobile'),
          env: {
            ...process.env,
            UNI_OUTPUT_DIR: join(resolve(destination), 'web'),
            VITE_CODER_RELEASE: '1',
          },
          maxBuffer: 8 * 1024 * 1024,
        },
      )
    }

    for (const file of releaseFiles(join(destination, 'web'))) {
      if (file.endsWith('.map')) {
        rmSync(file)
      } else if (file.endsWith('.js')) {
        writeFileSync(
          file,
          await protectJavaScript(readFileSync(file, 'utf8'), {
            browser: true,
          }),
        )
      } else if (file.endsWith('.html')) {
        let content = readFileSync(file, 'utf8')

        for (const match of content.matchAll(
          new RegExp(
            '<script(?![^>]*\\bsrc=)[^>]*>([\\s\\S]*?)<\\/script>',
            'g',
          ),
        )) {
          if (match[1].trim()) {
            content = content.replace(
              match[0],
              match[0].replace(
                match[1],
                await protectJavaScript(match[1], { browser: true }),
              ),
            )
          }
        }

        writeFileSync(file, content)
      }
    }

    const desktopFiles =
      options.windowsDesktop === false
        ? []
        : await bundleWindowsDesktop(destination, source)
    const id = createHash('sha256')

    for (const file of releaseFiles(destination).sort()) {
      id.update(readFileSync(file))
    }

    put(
      destination,
      'release.json',
      JSON.stringify({
        product: 'CodeR',
        id: id.digest('hex'),
        builtAt: new Date().toISOString(),
        platforms: [
          'win32-x64',
          'darwin-x64',
          'darwin-arm64',
          'linux-x64',
          'linux-arm64',
        ],
      }),
    )
    const required = JSON.parse(
      readFileSync(join(source, 'scripts/delivery-files.json'), 'utf8'),
    )
      .map((name) =>
        name
          .replace('apps/pc-agent/src/main.ts', 'apps/pc-agent/app/main.mjs')
          .replace('apps/plugin-host/src/', 'apps/plugin-host/app/')
          .replace('packages/rag/src/', 'packages/rag/app/')
          .replace(
            'packages/plugin-harness/src/',
            'packages/plugin-harness/app/',
          )
          .replace(new RegExp('\\.ts$'), '.mjs')
          .replace(
            'apps/mobile/src/static/coder-logo.svg',
            'web/static/coder-logo.svg',
          ),
      )
      .concat(
        'release.json',
        'web/index.html',
        'scripts/embedding-runtime/package.json',
        'scripts/embedding-runtime/package-lock.json',
        'scripts/release-web.mjs',
        'scripts/start-release-web.mjs',
        'scripts/windows-desktop.mjs',
        ...desktopFiles,
      )

    put(
      destination,
      'scripts/delivery-files.json',
      JSON.stringify(required, null, 2),
    )

    if (options.runtimeDirectory !== false) {
      bundleNodeRuntime(
        join(destination, 'runtime/node'),
        options.runtimeDirectory || dirname(process.execPath),
      )
    }

    return verifyRelease(destination)
  } finally {
    if (
      dirname(source) === dirname(resolve(destination)) &&
      source.includes('.release-source-')
    ) {
      rmSync(source, { recursive: true, force: true })
    }
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (!process.argv[2]) {
    throw new Error('请指定新的项目外发布目录')
  }

  console.log(
    JSON.stringify(
      await prepareRelease(resolve(process.argv[2]), {
        runtimeDirectory: process.argv[3],
      }),
    ),
  )
}
