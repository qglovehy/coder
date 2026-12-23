import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import ts from 'typescript'
import { effectScope, nextTick, ref } from 'vue'
import type { useScreenshotSuggestion } from '../src/composables/useScreenshotSuggestion'

test('截图预览跨前后台、时间流逝与新截图保持，只有手动关闭才释放', async () => {
  const path = new URL(
    '../src/composables/useScreenshotSuggestion.ts',
    import.meta.url,
  )
  const require = createRequire(path)
  const hooks: Record<string, () => void> = {}
  const visible = ref(true)
  let check: () => void = () => {}
  let disposed = 0
  let currentId = 'first'
  let disabled = false
  const accepted: unknown[] = []
  const file = {
    name: '截图.png',
    preview: 'preview',
    dispose: () => {
      disposed++
    },
  }
  const result = {
    exports: {} as { useScreenshotSuggestion: typeof useScreenshotSuggestion },
  }
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const mocks = {
    vue: {
      ...require('vue'),
      onMounted: (callback: () => void) => {
        hooks.mount = callback
      },
      onBeforeUnmount: (callback: () => void) => {
        hooks.dispose = callback
      },
    },
    '../services/recentScreenshot': {
      screenshotSupported: () => true,
      readRecentScreenshot: () => ({ id: currentId, createdAt: 1 }),
      cacheRecentScreenshot: () => file,
    },
    '../services/platform': {
      applicationVisible: visible,
      readSetting: (key: string) => (key.endsWith('enabled') ? '1' : ''),
      writeSetting: () => {},
    },
  }

  new Script(compiled).runInNewContext({
    exports: result.exports,
    module: result,
    require: (id: keyof typeof mocks) => mocks[id],
    setInterval: (callback: () => void) => {
      check = callback

      return 1
    },
    clearInterval: () => {},
  })
  const scope = effectScope()
  const suggestion = scope.run(() =>
    result.exports.useScreenshotSuggestion(
      (files) => {
        accepted.push(...files)

        return true
      },
      () => disabled,
    ),
  )!

  try {
    hooks.mount()

    assert.equal(suggestion.suggestion.value?.preview, 'preview')

    currentId = 'newer'

    check()

    visible.value = false

    await nextTick()

    visible.value = true

    await nextTick()

    assert.equal(suggestion.suggestion.value, file)

    assert.equal(disposed, 0)

    suggestion.dismiss()

    assert.equal(suggestion.suggestion.value, null)

    assert.equal(disposed, 1)

    check()

    disabled = true

    assert.equal(suggestion.add(), false)

    assert.equal(suggestion.suggestion.value, file)

    disabled = false

    assert.equal(suggestion.add(), true)

    assert.equal(suggestion.add(), false)

    assert.deepEqual(accepted, [file])

    assert.equal(disposed, 1)
  } finally {
    hooks.dispose()

    scope.stop()
  }
})
