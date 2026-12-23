import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import ts from 'typescript'
import type * as LongText from '../src/services/longTextAttachment'

/** Compile each platform branch with only its available native globals.
 * @param platform Target uni-app platform.
 */
function loadLongText(platform: 'app' | 'h5') {
  const path = new URL('../src/services/longTextAttachment.ts', import.meta.url)
  const require = createRequire(path)
  const {
    initPreContext,
    preJs,
  } = require('@dcloudio/uni-cli-shared/dist/preprocess')

  initPreContext(platform)
  const source = preJs(readFileSync(path, 'utf8'), path.pathname)
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const result = { exports: {} as typeof LongText }

  new Script(compiled).runInNewContext({
    exports: result.exports,
    require,
    ...(platform === 'h5' ? { Blob } : {}),
    uni: {
      arrayBufferToBase64: (buffer: ArrayBuffer) =>
        Buffer.from(buffer).toString('base64'),
    },
  })

  return result.exports
}

test('long text thresholds count unicode characters and CRLF as one line', () => {
  const { isLongText } = loadLongText('app')

  assert.equal(isLongText('😀'.repeat(2000)), false)

  assert.equal(isLongText('😀'.repeat(2001)), true)

  for (const newline of ['\n', '\r', '\r\n']) {
    assert.equal(isLongText(Array(30).fill('line').join(newline)), false)

    assert.equal(isLongText(Array(31).fill('line').join(newline)), true)
  }
})

test('APP without Blob or TextEncoder and H5 both preserve full UTF8 text as a reusable file', async () => {
  for (const platform of ['app', 'h5'] as const) {
    const { createLongTextAttachment } = loadLongText(platform)
    const text = '  中文😀\r\n'.repeat(10000) + '\ud800 end '
    const file = createLongTextAttachment(
      text,
      new Date(2026, 9, 31, 12, 34, 56, 789),
    )
    const expected = Buffer.from(text, 'utf8')

    assert.match(file.name, new RegExp('20261031123456789\\.txt$'))

    assert.equal(file.mime, 'text/plain')

    assert.equal(file.size, expected.byteLength)

    assert.equal(await file.read(), expected.toString('base64'))

    assert.equal(await file.read(), expected.toString('base64'))

    if (platform === 'h5') {
      assert.deepEqual(Buffer.from(await file.blob!.arrayBuffer()), expected)
    } else {
      assert.equal(file.blob, undefined)
    }

    file.dispose()

    await assert.rejects(file.read(), new RegExp('.'))

    assert.throws(
      () => createLongTextAttachment('a'.repeat(20 * 1024 * 1024 + 1)),
      new RegExp('20 MB'),
    )
  }
})
