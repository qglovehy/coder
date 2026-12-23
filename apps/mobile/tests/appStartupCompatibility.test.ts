import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createContext, Script } from 'node:vm'
import ts from 'typescript'

/** 在不支持正则后顾断言的 App 环境执行模块。
 * @param path 相对于测试文件的源码路径。
 */
function loadModule<T>(path: string) {
  const exports = {} as T
  const compiled = ts.transpileModule(
    readFileSync(new URL(path, import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2019,
      },
    },
  ).outputText

  new Script(compiled).runInNewContext({
    exports,
    RegExp: class extends RegExp {
      /** 模拟旧版引擎创建正则及 matchAll 复制正则的行为。
       * @param pattern 表达式文本或已有正则。
       * @param flags 匹配标志。
       */
      constructor(pattern: string | RegExp, flags?: string) {
        if (String(pattern).includes('(?<')) {
          throw new SyntaxError('App 不支持后顾断言')
        }

        super(pattern, flags)
      }
    },
  })

  return exports
}

test('旧版 App 缺少 Object.hasOwn 时仍可加载工作台和校验功能参数', async () => {
  const { buildSync } = await import('esbuild')
  const workspaceEntry = fileURLToPath(
    new URL(
      '../../../packages/feature-catalog/src/workspace.ts',
      import.meta.url,
    ),
  )
  const promptLibrary = fileURLToPath(
    new URL('../../../packages/protocol/src/promptLibrary.ts', import.meta.url),
  )
  const result = buildSync({
    entryPoints: [workspaceEntry],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'workspace',
    target: 'es2019',
    alias: { '@coder/protocol/promptLibrary': promptLibrary },
  })
  const runtime = createContext()

  new Script('delete Object.hasOwn').runInContext(runtime)

  new Script(result.outputFiles[0].text).runInContext(runtime)

  assert.equal(
    new Script('workspace.assistantWorkProject.id').runInContext(runtime),
    'assistant-workspace',
  )

  assert.equal(
    new Script(
      'workspace.parseWorkspaceCall({ id: "settings.update", args: { memory: true } }).args.memory',
    ).runInContext(runtime),
    true,
  )

  assert.throws(
    () =>
      new Script(
        'workspace.parseWorkspaceCall({ id: "settings.update", args: { unknown: true } })',
      ).runInContext(runtime),
    { code: 'invalid_call' },
  )
})

test('App 启动加载笔记模块，保留相邻截图并忽略转义文本', () => {
  const notes = loadModule<
    typeof import('../src/pages/workspace/components/knowledge/noteMarkdown')
  >('../src/pages/workspace/components/knowledge/noteMarkdown.ts')
  const id = '12345678-1234-1234-1234-123456789012'
  const image = '![截图](./' + id + ')'
  const draft = '![截图](note-draft:pending "说明")'
  const source = image + draft + '\\' + draft

  assert.equal(notes.restoreNoteMarkdown(source, [id]), source)

  assert.equal(
    notes.restoreNoteMarkdown('\\' + image, [id]),
    '\\' + image + '\n\n' + image,
  )

  assert.deepEqual(
    Array.from(notes.noteImages(source), ([text]) => text),
    [image, draft],
  )

  assert.equal(
    notes.replaceNoteImages(source, (text, src, title) =>
      src === 'note-draft:pending' ? 'uploaded' + title : text,
    ),
    image + 'uploaded "说明"\\' + draft,
  )
})

test('旧版 App 识别数字引用，保留转义、图片、链接和代码', () => {
  const { mixedAnswerReferences } = loadModule<
    typeof import('../../../packages/mixed-answer/src/mixedAnswer')
  >('../../../packages/mixed-answer/src/mixedAnswer.ts')
  const tail = ' \\[3] ![4] [5](url) `[6]`'
  const result = mixedAnswerReferences('[1] [2]' + tail, (n) => n === 1)

  assert.equal(result.text, '[1] ' + tail)

  assert.deepEqual([...result.numbers], [1])
})

test('App 的 Markdown 解码库在没有 atob 和 Buffer 时也能初始化', async () => {
  const { loadConfigFromFile } = await import('vite')
  const { buildSync } = await import('esbuild')
  const previous = process.env.UNI_PLATFORM

  try {
    process.env.UNI_PLATFORM = 'app'
    const loaded = await loadConfigFromFile(
      { command: 'build', mode: 'production' },
      fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    )
    const alias = loaded?.config.resolve?.alias

    assert.ok(alias && !Array.isArray(alias) && alias.entities)

    const result = buildSync({
      entryPoints: [alias.entities],
      bundle: true,
      write: false,
      format: 'iife',
      globalName: 'entities',
    })
    const decoder = new Script(
      result.outputFiles[0].text + '\nentities',
    ).runInNewContext({})

    assert.equal(decoder.decodeHTML('&amp;&#x4e2d;'), '&中')

    assert.equal(decoder.decodeHTMLStrict('&copy;'), '©')
  } finally {
    if (previous === undefined) {
      delete process.env.UNI_PLATFORM
    } else {
      process.env.UNI_PLATFORM = previous
    }
  }
})
