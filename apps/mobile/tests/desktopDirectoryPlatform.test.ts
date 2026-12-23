import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const {
  initPreContext,
  preJs,
} = require('@dcloudio/uni-cli-shared/dist/preprocess')

for (const platform of ['h5', 'app', 'mp-weixin']) {
  test(platform + ' 仅 Windows 和 Mac 电脑网页启用系统目录窗口', () => {
    initPreContext(platform)
    const file = new URL('../src/services/platform.ts', import.meta.url)
    const code = ts.transpileModule(
      preJs(readFileSync(file, 'utf8'), file.pathname),
      { compilerOptions: { module: ts.ModuleKind.CommonJS } },
    ).outputText

    for (const [userAgent, maxTouchPoints, desktop] of [
      ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 0, true],
      ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 10, true],
      ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0, true],
      ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5, false],
      ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5, false],
      ['Mozilla/5.0 (Linux; Android 15) Mobile', 5, false],
      ['Mozilla/5.0 (Linux; Android 15) Tablet', 5, false],
    ] as const) {
      const result = { exports: {} as { isDesktopBrowser: () => boolean } }

      new Script(code).runInNewContext({
        exports: result.exports,
        module: result,
        require: () => ({ ref: () => ({}), storeStorage: {} }),
        navigator: { userAgent, maxTouchPoints },
      })

      assert.equal(
        result.exports.isDesktopBrowser(),
        platform === 'h5' && desktop,
        userAgent,
      )
    }
  })
}
