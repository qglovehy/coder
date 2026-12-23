import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import ts from 'typescript'

/** 执行真实 App 保存分支，隔离系统窗口和文件写入。
 * @param cancel 是否模拟用户取消。
 * @param fail 是否模拟写入失败。
 */
function nativeSave(cancel = false, fail = false) {
  const path = new URL('../src/services/saveExportFile.ts', import.meta.url)
  const require = createRequire(path)
  const {
    initPreContext,
    preJs,
  } = require('@dcloudio/uni-cli-shared/dist/preprocess')

  initPreContext('app')

  const code = ts.transpileModule(
    preJs(readFileSync(path, 'utf8'), path.pathname),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText
  const output: Buffer[] = []
  const activity: {
    onActivityResult?: (request: number, result: number, data: unknown) => void
  } = {}
  const previous = () => {}

  activity.onActivityResult = previous

  let closed = 0
  let filename = ''
  const result = {
    exports: {} as {
      saveExportFile: (
        name: string,
        data: Uint8Array,
        mime: string,
      ) => Promise<boolean>
    },
  }

  new Script(code).runInNewContext({
    exports: result.exports,
    module: result,
    require: () => ({}),
    Uint8Array,
    uni: {
      arrayBufferToBase64: (data: ArrayBuffer) =>
        Buffer.from(data).toString('base64'),
    },
    plus: {
      os: { name: 'Android' },
      android: {
        runtimeMainActivity: () => activity,
        importClass: () => {},
        newObject: () => ({}),
        invoke: (_target: unknown, method: string, ...args: unknown[]) => {
          if (method === 'putExtra') {
            filename = String(args[1])
          }

          if (method === 'startActivityForResult') {
            activity.onActivityResult!(Number(args[1]), cancel ? 0 : -1, {})
          }

          if (method === 'openOutputStream') {
            return {}
          }

          if (method === 'decode') {
            return Buffer.from(String(args[0]), 'base64')
          }

          if (method === 'write') {
            if (fail) {
              throw new Error('disk full')
            }

            output.push(args[0] as Buffer)
          }

          if (method === 'close') {
            closed++
          }

          return {}
        },
      },
    },
  })

  return {
    save: result.exports.saveExportFile,
    output,
    activity,
    previous,
    closed: () => closed,
    filename: () => filename,
  }
}

test('App Android 系统另存为保留 UTF-8 文件名和完整二进制，写完关闭流并恢复回调', async () => {
  const target = nativeSave()
  const bytes = Uint8Array.from(Buffer.alloc(100_001, 199))

  assert.equal(await target.save('会话.zip', bytes, 'application/zip'), true)

  assert.deepEqual(Buffer.concat(target.output), Buffer.from(bytes))

  assert.equal(target.filename(), '会话.zip')

  assert.equal(target.closed(), 1)

  assert.equal(target.activity.onActivityResult, target.previous)
})

test('App 取消导出不写文件，写入失败明确报错并关闭流', async () => {
  const cancel = nativeSave(true)

  assert.equal(
    await cancel.save('会话.md', Uint8Array.of(1), 'text/markdown'),
    false,
  )

  assert.equal(cancel.output.length, 0)

  const failed = nativeSave(false, true)

  await assert.rejects(
    failed.save('会话.md', Uint8Array.of(1), 'text/markdown'),
    new RegExp('保存失败'),
  )

  assert.equal(failed.closed(), 1)
})
