import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import ts from 'typescript'
import type { PickedAttachment } from '../src/services/attachmentPicker'

/** 编译实际 App 分支，验证授权与系统选择器的调用顺序。
 * @param environment 本次测试的原生与权限依赖。
 */
function appPicker(environment: {
  plus: unknown
  uni: unknown
  request: () => Promise<void>
}) {
  const path = new URL('../src/services/attachmentPicker.ts', import.meta.url)
  const originalRequire = createRequire(path)
  const { initPreContext, preJs } = originalRequire(
    '@dcloudio/uni-cli-shared/dist/preprocess',
  )

  initPreContext('app')
  const source = preJs(readFileSync(path, 'utf8'), path.pathname)
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const result = {
    exports: {} as {
      pickAttachments: (kind: 'image' | 'file') => Promise<PickedAttachment[]>
    },
  }

  new Script(compiled).runInNewContext({
    exports: result.exports,
    module: result,
    plus: {
      nativeUI: {
        actionSheet: (
          _style: unknown,
          callback: (result: { index: number }) => void,
        ) => callback({ index: 2 }),
      },
      ...(environment.plus as object),
    },
    uni: environment.uni,
    require: (id: string) => {
      if (id === './attachmentPermissions') {
        return {
          requestImageAccess: environment.request,
          requestFileAccess: environment.request,
        }
      }

      return originalRequire(id)
    },
  })

  return result.exports.pickAttachments
}

for (const kind of ['image', 'file'] as const) {
  test(`App 添加${kind === 'image' ? '图片' : '文件'}必须等待授权，拒绝时不打开空选择页`, async () => {
    let complete: (() => void) | undefined
    let started = 0
    let permissions = 0
    let refused = false
    const activity: {
      onActivityResult?: (
        request: number,
        result: number,
        data: unknown,
      ) => void
    } = {}
    const picker = appPicker({
      plus: {
        os: { name: 'Android' },
        android: {
          runtimeMainActivity: () => activity,
          importClass: () => undefined,
          newObject: () => ({}),
          invoke: (_object: unknown, method: string, ...args: unknown[]) => {
            if (method === 'startActivityForResult') {
              started++

              assert.equal(permissions, 1)

              activity.onActivityResult!(Number(args[1]), 0, null)
            }
          },
        },
      },
      uni: {
        chooseImage: (options: {
          fail: (value: { errMsg: string }) => void
        }) => {
          started++

          assert.equal(permissions, 1)

          options.fail({ errMsg: 'chooseImage:fail cancel' })
        },
      },
      request: () => {
        permissions++

        if (refused) {
          return Promise.reject(new Error('未授权，请允许读取照片和文件'))
        }

        return new Promise<void>((resolve) => {
          complete = resolve
        })
      },
    })
    const selecting = picker(kind)

    await Promise.resolve()

    assert.equal(permissions, 1)

    assert.equal(started, 0)

    complete!()

    assert.deepEqual(Array.from(await selecting), [])

    assert.equal(started, 1)

    assert.equal(activity.onActivityResult, undefined)

    refused = true

    await assert.rejects(picker(kind), new RegExp('未授权'))

    assert.equal(started, 1)
  })
}

for (const index of [0, 1, 2]) {
  test(`App 图片来源菜单直接处理${index === 0 ? '取消' : index === 1 ? '拍摄' : '相册'}`, async () => {
    let permissions = 0
    let selections = 0
    const picker = appPicker({
      plus: {
        os: { name: 'Android' },
        nativeUI: {
          actionSheet: (
            _style: unknown,
            callback: (result: { index: number }) => void,
          ) => callback({ index }),
        },
      },
      uni: {
        chooseImage: (options: {
          sourceType: string[]
          fail: (value: { errMsg: string; code?: number }) => void
        }) => {
          selections++

          assert.deepEqual(Array.from(options.sourceType), [
            index === 1 ? 'camera' : 'album',
          ])

          options.fail({ errMsg: 'chooseImage:fail cancel' })
        },
      },
      request: async () => {
        permissions++
      },
    })

    assert.deepEqual(Array.from(await picker('image')), [])

    assert.equal(permissions, index === 0 ? 0 : 1)

    assert.equal(selections, index === 0 ? 0 : 1)
  })
}

test('图片来源菜单异常仍保留失败，不能按取消忽略', async () => {
  const picker = appPicker({
    plus: {
      nativeUI: {
        actionSheet: (
          _style: unknown,
          callback: (result: { index: number }) => void,
        ) => callback({ index: 99 }),
      },
    },
    uni: {},
    request: async () => {},
  })

  await assert.rejects(picker('image'), new RegExp('无法选择图片来源'))
})

for (const result of [
  { errMsg: 'chooseImage:fail cancel', cancelled: true },
  { errMsg: 'chooseImage:fail User cancelled', code: 12, cancelled: true },
  { errMsg: 'chooseImage:fail User Canceled', cancelled: true },
  { errMsg: 'chooseImage:fail CANCEL', cancelled: true },
  {
    errMsg: 'chooseImage:fail 用户取消,https://ask.dcloud.net.cn/article/282',
    code: -2,
    cancelled: true,
  },
  { errMsg: 'chooseImage:fail 取消选择图片', cancelled: true },
  { errMsg: 'chooseImage:fail No Permission', code: 12, cancelled: false },
  { errMsg: 'chooseImage:fail 没有权限', code: 8, cancelled: false },
  { errMsg: 'chooseImage:fail unknown error', cancelled: false },
  { errMsg: 'chooseImage:fail', code: 0, cancelled: false },
]) {
  test(`图片选择${result.cancelled ? '正常取消' : '保留错误'}：${result.errMsg}`, async () => {
    const picker = appPicker({
      plus: { os: { name: 'Android' } },
      uni: {
        chooseImage: (options: {
          fail: (value: { errMsg: string; code?: number }) => void
        }) => {
          options.fail(result)
        },
      },
      request: async () => {},
    })

    if (result.cancelled) {
      assert.deepEqual(Array.from(await picker('image')), [])
    } else {
      await assert.rejects(
        picker('image'),
        new RegExp('无法选择图片，请检查相册权限'),
      )
    }
  })
}
