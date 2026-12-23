import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

/**
 * 收集源码中的 TypeScript 与 Vue 文件。
 * @param directory 要扫描的源码目录。
 */
function collect(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)

    return entry.isDirectory()
      ? collect(path)
      : new RegExp('\\.(ts|vue|mjs)$').test(path)
        ? [path]
        : []
  })
}

const problems = []

for (const path of [
  'apps/mobile/src',
  'apps/mobile/tests',
  'apps/pc-agent/src',
  'apps/pc-agent/tests',
  'apps/plugin-host/src',
  'packages/plugin-sdk/src',
  'packages/plugin-harness/src',
  'packages/rag/src',
  'packages/rag/tests',
  'packages/plugin-ui/src',
  'packages/mixed-answer/src',
  'packages/mixed-answer/vue',
  'packages/mixed-answer/tests',
  'plugins',
  'apps/relay-server/src',
  'apps/relay-server/tests',
  'scripts',
].flatMap(collect)) {
  const source = readFileSync(path, 'utf8')
  const body = path.endsWith('.vue')
    ? new RegExp('<script[^>]*>([\\s\\S]*?)<\\/script>').exec(source)?.[1] || ''
    : source
  const ast = ts.createSourceFile(
    path + '.ts',
    body,
    ts.ScriptTarget.Latest,
    true,
  )

  /**
   * 验证具名函数、类方法和构造函数的文档及参数说明。
   * @param node 当前遍历到的 TypeScript 语法节点。
   */
  function visit(node) {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node)
    ) {
      const doc = ts
        .getJSDocCommentsAndTags(node)
        .find((comment) => ts.isJSDoc(comment))
      const name = node.name?.getText(ast) || 'constructor'

      if (!doc?.comment) {
        problems.push(path + ': ' + name + ' 缺少函数说明')
      }

      for (const parameter of node.parameters) {
        const parameterName = parameter.name.getText(ast)
        const tag = doc?.tags?.find(
          (tag) =>
            ts.isJSDocParameterTag(tag) &&
            tag.name.getText(ast) === parameterName,
        )

        if (!tag?.comment) {
          problems.push(
            path + ': ' + name + ' 的 ' + parameterName + ' 缺少 @param 说明',
          )
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(ast)
}

if (problems.length) {
  console.error(problems.join('\n'))

  process.exitCode = 1
} else {
  console.log('函数注释和参数说明检查通过')
}
