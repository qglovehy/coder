import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileStyle } from '@vue/compiler-sfc'

const path = new URL('../src/styles/codex.scss', import.meta.url)
const style = compileStyle({
  source: readFileSync(path, 'utf8'),
  filename: path.pathname,
  id: 'link-buttons',
  preprocessLang: 'scss',
})

test('文字链接不受全局胶囊圆角影响，普通按钮保留胶囊样式', () => {
  assert.deepEqual(style.errors, [])
  const pillSelectors: string[] = []

  style.rawResult!.root.walkRules((rule) => {
    rule.walkDecls('border-radius', (declaration) => {
      if (declaration.important && declaration.value === 'var(--radius-pill)') {
        pillSelectors.push(rule.selector)
      }
    })
  })

  assert.equal(pillSelectors.length, 1)

  assert.match(pillSelectors[0], new RegExp(':is\\(button, uni-button\\)'))

  for (const name of [
    'remote-address-action',
    'text-button',
    'api-text-button',
  ]) {
    assert.ok(pillSelectors[0].includes(`:not(.${name})`), name)
  }
})

test('复制诊断、地址和 API 文字操作明确使用直角，覆盖跨端按钮默认圆角', () => {
  assert.deepEqual(style.errors, [])
  const squareSelectors: string[] = []

  style.rawResult!.root.walkRules((rule) => {
    rule.walkDecls('border-radius', (declaration) => {
      if (
        declaration.value === 'var(--radius-none)' &&
        rule.selector.startsWith('.workspace ')
      ) {
        squareSelectors.push(rule.selector)
      }
    })
  })

  assert.ok(
    squareSelectors.includes(
      '.workspace :is(.remote-address-action, .text-button, .api-text-button)',
    ),
  )
})
