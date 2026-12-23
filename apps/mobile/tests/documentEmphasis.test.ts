import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'
import { findDocumentEmphasis } from '../src/services/documentEmphasis'

test('App 缺少 Unicode 属性转义时仍能加载知识库规则并解析中日韩标记', () => {
  const path = new URL('../src/services/documentEmphasis.ts', import.meta.url)
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2017,
    },
  }).outputText

  // 正则字面量在模块执行前就会被解析，替换构造器无法拦截它。
  assert.doesNotMatch(compiled, new RegExp('(?<!\\\\)\\\\[pP]\\{'))

  class NativeRegExp extends RegExp {
    /** 模拟运行环境的正则表达式构造器。
     * @param pattern 正则表达式或匹配模式。
     * @param flags 匹配标志。
     */
    constructor(pattern: string, flags?: string) {
      if (new RegExp('\\\\[pP]\\{').test(pattern)) {
        throw new SyntaxError('Invalid property name in character class')
      }

      super(pattern, flags)
    }
  }
  const exports = {} as { findDocumentEmphasis: typeof findDocumentEmphasis }

  new Script(compiled).runInNewContext({ exports, RegExp: NativeRegExp })

  for (const source of [
    '**标签：**正文',
    '**一阶问题： **具体问题',
    '*かな。*次',
    '__한글!__2',
    '**中文**正文',
    '**English:**word',
    '\\**转义：**正文',
    '前文 **标题：**A',
  ]) {
    for (const atStart of [true, false]) {
      const actual = exports.findDocumentEmphasis(source, atStart)

      assert.deepEqual(
        actual && { ...actual },
        findDocumentEmphasis(source, atStart),
        source,
      )
    }
  }
})
