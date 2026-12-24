import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { WebSocket } from 'ws'
import { selectNativeDirectory } from '../src/project/NativeDirectoryPicker'
import { AgentGateway } from '../src/websocket/AgentGateway'

for (const platform of ['win32', 'darwin']) {
  test(
    platform + ' 系统目录选择保留中文、空格与特殊字符，取消不产生目录',
    async () => {
      const path =
        platform === 'win32'
          ? "C:\\用户目录\\项目's & tools"
          : "/Users/测试/项目's & tools"
      let inspected = ''
      const options = {
        platform,
        windows: async (kind: 'directoryPicker') => {
          assert.equal(kind, 'directoryPicker')

          return path
        },
        command: async (
          file: string,
          args: string[],
          settings: { timeout: number },
        ) => {
          assert.equal(file, '/usr/bin/osascript')

          assert.deepEqual(args.slice(0, 3), ['-l', 'JavaScript', '-e'])

          const order: string[] = []
          const panel = {
            canChooseDirectories: false,
            canChooseFiles: true,
            allowsMultipleSelection: true,
            canCreateDirectories: false,
            treatsFilePackagesAsDirectories: false,
            prompt: '',
            hidesOnDeactivate: true,
            level: 0,
            get orderFrontRegardless() {
              order.push('front')

              return undefined
            },
            get runModal() {
              order.push('modal')

              return 1
            },
            URL: { path },
          }
          const imported: string[] = []
          const selected = runInNewContext(args[3] + '\nrun()', {
            ObjC: {
              import: (name: string) => imported.push(name),
              unwrap: (value: unknown) => value,
            },
            $: {
              NSApplication: {
                sharedApplication: {
                  setActivationPolicy: () => {},
                  respondsToSelector: (selector: string) =>
                    selector === 'activate',
                  get activate() {
                    order.push('activate')

                    return undefined
                  },
                  activateIgnoringOtherApps: () =>
                    assert.fail('新版 macOS 应使用 activate'),
                },
              },
              NSOpenPanel: { openPanel: panel },
              NSModalResponseOK: 1,
              NSModalPanelWindowLevel: 8,
              NSApplicationActivationPolicyAccessory: 1,
            },
          })

          assert.deepEqual(imported, ['AppKit'])

          assert.deepEqual(order, ['activate', 'front', 'modal'])

          assert.equal(panel.hidesOnDeactivate, false)

          assert.equal(panel.level, 8)

          assert.equal(panel.canChooseDirectories, true)

          assert.equal(panel.canChooseFiles, false)

          assert.equal(panel.allowsMultipleSelection, false)

          assert.equal(panel.treatsFilePackagesAsDirectories, true)

          assert.equal(panel.canCreateDirectories, true)

          assert.equal(panel.prompt, '选择目录')

          assert.equal(selected, path)

          assert.equal(settings.timeout, 310000)

          return { stdout: path + '\n' }
        },
        inspect: async (selected: string) => {
          inspected = selected

          return { isDirectory: () => true }
        },
      }

      assert.deepEqual(await selectNativeDirectory(options), {
        path,
        name: "项目's & tools",
      })

      assert.equal(inspected, path)

      assert.equal(
        await selectNativeDirectory({
          ...options,
          windows: async () => null,
          command: async () => ({ stdout: '\n' }),
        }),
        null,
      )
    },
  )
}

test('Mac 目录窗口取消不读取所选路径，也不访问文件系统', async () => {
  const result = await selectNativeDirectory({
    platform: 'darwin',
    command: async (_file, args) => {
      const steps: string[] = []
      const panel = {
        get orderFrontRegardless() {
          steps.push('front')

          return undefined
        },
        get runModal() {
          steps.push('modal')

          return 0
        },
        /** 取消时系统没有选中 URL，不能读取它。 */
        get URL(): never {
          throw new Error('取消后不应读取 URL')
        },
      }
      const selected = runInNewContext(args[3] + '\nrun()', {
        ObjC: { import: () => {}, unwrap: (value: unknown) => value },
        $: {
          NSApplication: {
            sharedApplication: {
              setActivationPolicy: () => {},
              respondsToSelector: () => false,
              activateIgnoringOtherApps: (flag: boolean) => {
                assert.equal(flag, true)

                steps.push('legacyActivate')
              },
            },
          },
          NSOpenPanel: { openPanel: panel },
          NSModalResponseOK: 1,
          NSModalPanelWindowLevel: 8,
        },
      })

      assert.equal(selected, '')

      assert.deepEqual(steps, ['legacyActivate', 'front', 'modal'])

      return { stdout: selected + '\n' }
    },
    inspect: async () => assert.fail('取消后不应校验目录'),
  })

  assert.equal(result, null)
})

test('原生窗口拒绝无效路径与文件，失败后允许重新选择', async () => {
  for (const value of [
    undefined,
    'relative',
    '/bad\0path',
    '/a'.repeat(2000),
  ]) {
    await assert.rejects(
      selectNativeDirectory({ platform: 'win32', windows: async () => value }),
      new RegExp('有效目录'),
    )
  }

  await assert.rejects(
    selectNativeDirectory({
      platform: 'darwin',
      command: async () => ({ stdout: '/not-a-directory\n' }),
      inspect: async () => ({ isDirectory: () => false }),
    }),
    new RegExp('有效目录'),
  )

  await assert.rejects(
    selectNativeDirectory({
      platform: 'darwin',
      command: async () => {
        throw new Error('not authorized to send Apple events')
      },
    }),
    new RegExp('not authorized'),
  )

  assert.equal(
    await selectNativeDirectory({
      platform: 'win32',
      windows: async () => null,
    }),
    null,
  )
})

test('重复请求不会打开第二个窗口，取消后释放状态，其他系统明确拒绝', async () => {
  let finish!: (path: null) => void
  const pending = selectNativeDirectory({
    platform: 'win32',
    windows: () => new Promise((ready) => (finish = ready)),
  })

  await assert.rejects(
    selectNativeDirectory({ platform: 'win32', windows: async () => null }),
    new RegExp('窗口已打开'),
  )

  finish(null)

  assert.equal(await pending, null)

  await assert.rejects(
    selectNativeDirectory({ platform: 'linux' }),
    new RegExp('Linux 服务器请使用目录浏览'),
  )
})

test(
  '目录窗口通过统一网关鉴权且独立于 CLI，取消正常返回',
  { timeout: 10000 },
  async (context) => {
    let opened = 0
    let handled = 0
    const gateway = new AgentGateway(0, 'directory-fixture-token', async () => {
      opened++

      return null
    })

    gateway.listen(async () => {
      handled++

      throw new Error('CLI 尚未启动')
    })

    await gateway.ready()
    let socket = new WebSocket('ws://127.0.0.1:' + gateway.port)

    context.after(() => {
      socket.terminate()

      gateway.close()
    })

    await once(socket, 'open')

    /** 向真实网关发送单次请求并读取响应。
     * @param action 目录选择或鉴权操作。
     * @param payload 对应的请求参数。
     */
    async function request(action: string, payload = {}) {
      const response = once(socket, 'message')

      socket.send(
        JSON.stringify({
          version: 1,
          type: 'request',
          requestId: action,
          action,
          payload,
        }),
      )

      return JSON.parse(String((await response)[0]))
    }

    const rejected = once(socket, 'close')

    assert.match(
      (await request('directory.select')).error.message,
      new RegExp('口令'),
    )

    assert.equal(opened, 0)

    await rejected

    socket = new WebSocket('ws://127.0.0.1:' + gateway.port)

    await once(socket, 'open')

    await request('device.auth', { token: 'directory-fixture-token' })

    assert.equal((await request('directory.select')).payload, null)

    assert.equal(opened, 1)

    assert.equal(handled, 0)
  },
)
