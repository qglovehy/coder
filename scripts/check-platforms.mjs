import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const {
  initPreContext,
  preHtml,
  preJs,
} = require('@dcloudio/uni-cli-shared/dist/preprocess')
const { parseVueCode } = require('@dcloudio/uni-cli-shared/dist/vue/parse')
const {
  parse,
  compileTemplate,
} = require('@dcloudio/uni-cli-shared/lib/@vue/compiler-sfc/dist/compiler-sfc.cjs.js')

/** 收集移动端源文件，避免构建产物参与检查。
 * @param directory 源文件目录。
 */
function collect(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)

    return entry.isDirectory()
      ? collect(path)
      : new RegExp('\\.(vue|ts)$').test(path)
        ? [path]
        : []
  })
}

const files = collect('apps/mobile/src')
const problems = []

process.env.UNI_INPUT_DIR = resolve('apps/mobile/src')

for (const platform of ['h5', 'mp-weixin', 'app']) {
  initPreContext(platform)

  for (const path of files) {
    // H5 专属虚拟列表仅在条件编译的 H5 分支引用。
    if (platform !== 'h5' && path.endsWith('H5VirtualList.vue')) {
      continue
    }

    const source = readFileSync(path, 'utf8')

    if (path.endsWith('.vue')) {
      const processed = preHtml(source, path)
      const { descriptor, errors } = parse(parseVueCode(processed).code, {
        filename: path,
      })

      problems.push(
        ...errors.map(
          (error) => `${platform}: ${path}: ${error.message || error}`,
        ),
      )

      if (descriptor.template) {
        const result = compileTemplate({
          source: descriptor.template.content,
          filename: path,
          id: 'static-platform-check',
          compilerOptions: { expressionPlugins: ['typescript'] },
        })

        problems.push(
          ...result.errors.map(
            (error) => `${platform}: ${path}: ${error.message || error}`,
          ),
        )
      }

      for (const block of [descriptor.script, descriptor.scriptSetup].filter(
        Boolean,
      )) {
        const script = preJs(block.content, path)
        const ast = ts.createSourceFile(
          path + '.ts',
          script,
          ts.ScriptTarget.Latest,
          true,
        )

        problems.push(
          ...ast.parseDiagnostics.map(
            (error) =>
              `${platform}: ${path}: ${ts.flattenDiagnosticMessageText(error.messageText, '\n')}`,
          ),
        )
      }
    } else {
      const ast = ts.createSourceFile(
        path,
        preJs(source, path),
        ts.ScriptTarget.Latest,
        true,
      )

      problems.push(
        ...ast.parseDiagnostics.map(
          (error) =>
            `${platform}: ${path}: ${ts.flattenDiagnosticMessageText(error.messageText, '\n')}`,
        ),
      )
    }
  }
}

// 仅检查真实 UTS 解析器与 Vue 虚拟脚本入口，不执行原生编译或 App 构建。
process.env.UNI_CLI_CONTEXT = resolve('apps/mobile')

process.env.UNI_PLATFORM = 'app'

process.env.UNI_UTS_PLATFORM = 'app-android'
const { uniUTSAppUniModulesPlugin } = require('@dcloudio/uni-cli-shared')
const utsPlugin = uniUTSAppUniModulesPlugin({
  x: false,
  isSingleThread: false,
  extApis: {},
})
const appPath = resolve('apps/mobile/src/App.vue')
const { descriptor: app } = parse(readFileSync(appPath, 'utf8'), {
  filename: appPath,
})
const appScript = ts.createSourceFile(
  appPath + '.ts',
  app.scriptSetup?.content || '',
  ts.ScriptTarget.Latest,
  true,
)

if (utsPlugin.name === 'uni:uts-uni_modules-placeholder') {
  problems.push('App: 缺少 UTS 编译器依赖，原生插件无法解析')
}

for (const statement of appScript.statements) {
  if (
    !ts.isImportDeclaration(statement) ||
    !ts.isStringLiteral(statement.moduleSpecifier) ||
    !statement.moduleSpecifier.text.includes('/uni_modules/')
  ) {
    continue
  }
  const specifier = statement.moduleSpecifier.text
  const id = specifier.startsWith('@/')
    ? resolve('apps/mobile/src', specifier.slice(2))
    : resolve('apps/mobile/src', specifier)
  const resolved = utsPlugin.resolveId?.(
    id,
    appPath + '?vue&type=script&setup=true&lang.ts',
  )

  if (typeof resolved !== 'string' || !resolved.endsWith('?uts-proxy')) {
    problems.push('App: 原生插件导入无法解析：' + specifier)
  }
}

if (problems.length) {
  console.error(problems.join('\n'))

  process.exitCode = 1
} else {
  console.log(
    'H5、小程序、App 条件编译、Vue 模板与 UTS 导入静态检查通过（未构建）',
  )
}
