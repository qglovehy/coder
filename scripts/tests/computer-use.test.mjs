import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  mkdtempSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  computerTool,
  handleRequest,
  validateAction,
  desktopDriver,
  runDesktopAction,
  DesktopIndicatorSession,
  computerStopFile,
} from '../computer-use.mjs'

test('连续工具调用共用提示进程，轮次结束关闭；下轮重新显示，Esc 后禁止自动恢复', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-indicator-session-'))
  let starts = 0
  const session = new DesktopIndicatorSession({
    directory,
    platform: 'win32',
    spawn: (_program, _args, options) => {
      starts++

      return spawn(
        process.execPath,
        [
          '-e',
          `
        const fs = require('node:fs');
        let input = '';
        process.stdin.on('data', x => input += x);
        process.stdin.on('end', () => {
          const lease = JSON.parse(input)._control.indicatorLease;
          fs.writeFileSync(lease + '.ready', 'ready');
          const timer = setInterval(() => {
            if (!fs.existsSync(lease)) {
              clearInterval(timer);
              process.stdout.write(JSON.stringify({ok:true, indicatorClosed:true}));
            }
          }, 10);
        });
      `,
        ],
        options,
      )
    },
  })

  context.after(async () => {
    session.close()

    await session.exited

    assert.equal(dirname(resolve(directory)), resolve(tmpdir()))

    rmSync(directory, { recursive: true, force: true })
  })

  await session.ensure({ action: 'screenshot' })
  const first = session.id
  const pid = session.child.pid

  await session.ensure({ action: 'click' })

  await new Promise((done) => setTimeout(done, 100))

  await session.ensure({ action: 'type' })

  assert.equal(starts, 1)

  assert.equal(session.child.pid, pid)

  assert.equal(session.id, first)

  assert.ok(existsSync(session.lease + '.ready'))

  // The runtime ends the whole turn by releasing its lease, between tool calls.
  rmSync(session.lease)

  await session.exited

  assert.equal(existsSync(session.lease + '.ready'), false)

  await session.ensure({ action: 'screenshot' })

  assert.equal(starts, 2)

  assert.notEqual(session.id, first)

  session.close()

  await session.exited

  writeFileSync(join(directory, 'computer-use.cancelled'), 'cancelled')

  await assert.rejects(session.ensure({ action: 'screenshot' }), {
    errorCode: 'computer_use_cancelled',
  })

  assert.equal(starts, 2)

  const nextSession = new DesktopIndicatorSession({
    ...session.options,
    sessionScope: 'new-conversation',
  })

  context.after(async () => {
    nextSession.close()

    await nextSession.exited
  })

  await nextSession.ensure({ action: 'screenshot' })

  assert.equal(starts, 3)

  assert.ok(existsSync(join(directory, 'computer-use.cancelled')))

  writeFileSync(computerStopFile(directory, 'new-conversation'), 'cancelled')

  await assert.rejects(nextSession.ensure({ action: 'screenshot' }), {
    errorCode: 'computer_use_cancelled',
  })

  nextSession.close()

  await nextSession.exited
})

test('工具发现与初始化均说明自然语言用途、先截图及图片和权限限制', async () => {
  const initialized = await handleRequest({ id: 1, method: 'initialize' })
  const listed = await handleRequest({ id: 2, method: 'tools/list' })

  assert.equal(listed.result.tools[0], computerTool)

  for (const instructions of [
    initialized.result.instructions,
    computerTool.description,
  ]) {
    assert.match(instructions, new RegExp('Baidu Netdisk'))

    assert.match(instructions, new RegExp('screenshot'))

    assert.match(instructions, new RegExp('image', 'i'))

    assert.match(instructions, new RegExp('permission approvals'))

    assert.match(
      instructions,
      new RegExp('without.*extra CodeR confirmation dialog'),
    )

    assert.match(
      instructions,
      new RegExp('historical stop marker does not prove'),
    )
  }

  assert.match(
    initialized.result.instructions.slice(0, 512),
    new RegExp('screenshot'),
  )
})

for (const platform of ['win32', 'darwin']) {
  test(`${platform} 新会话不继承历史停止，原会话保持停止且恢复只解除自身限制`, async (context) => {
    const directory = mkdtempSync(join(tmpdir(), 'coder-computer-scoped-'))
    const previous = process.env.CODER_CONFIG_DIR

    process.env.CODER_CONFIG_DIR = directory

    context.after(() => {
      if (previous === undefined) {
        delete process.env.CODER_CONFIG_DIR
      } else {
        process.env.CODER_CONFIG_DIR = previous
      }

      assert.equal(dirname(resolve(directory)), resolve(tmpdir()))

      rmSync(directory, { recursive: true, force: true })
    })

    writeFileSync(computerStopFile(directory), 'legacy-stop')

    let cancel = true
    const nativeDriver = (_program, _args, options) =>
      spawn(
        process.execPath,
        [
          '-e',
          `
      const fs = require('node:fs');
      let input = '';
      process.stdin.on('data', value => input += value);
      process.stdin.on('end', () => {
        const action = JSON.parse(input);
        if (action.action === 'resume') { fs.rmSync(action._control.stopFile, {force: true}); }
        process.stdout.write(process.env.CODER_TEST_RESULT);
      });
    `,
        ],
        {
          ...options,
          env: {
            ...options.env,
            CODER_TEST_RESULT: JSON.stringify(
              cancel
                ? {
                    ok: false,
                    error: 'Local Esc',
                    errorCode: 'computer_use_cancelled',
                  }
                : { ok: true, width: 10, height: 10, image: '/9j/2Q==' },
            ),
          },
        },
      )

    await assert.rejects(
      runDesktopAction(
        { action: 'screenshot' },
        {
          platform,
          sessionScope: 'old-session',
          spawn: nativeDriver,
        },
      ),
      { errorCode: 'computer_use_cancelled' },
    )

    cancel = false

    assert.equal(
      (
        await runDesktopAction(
          { action: 'screenshot' },
          {
            platform,
            sessionScope: 'new-session',
            spawn: nativeDriver,
          },
        )
      ).ok,
      true,
    )

    assert.ok(existsSync(computerStopFile(directory, 'old-session')))

    assert.ok(existsSync(computerStopFile(directory)))

    await assert.rejects(
      runDesktopAction(
        { action: 'click', x: 1, y: 1 },
        {
          platform,
          sessionScope: 'old-session',
          spawn: () => assert.fail('原会话停止后不得继续输入'),
        },
      ),
      { errorCode: 'computer_use_cancelled' },
    )

    assert.equal(
      (
        await runDesktopAction(
          { action: 'resume' },
          {
            platform,
            sessionScope: 'old-session',
            spawn: nativeDriver,
          },
        )
      ).ok,
      true,
    )

    assert.equal(existsSync(computerStopFile(directory, 'old-session')), false)

    assert.ok(existsSync(computerStopFile(directory)))
  })
}

test('全部桌面动作校验，拒绝缺失坐标、额外脚本、非法按键和超长输入', () => {
  for (const input of [
    { action: 'screenshot' },
    { action: 'resume' },
    { action: 'click', x: 0, y: 20, button: 'right', clicks: 2 },
    { action: 'move', x: 0, y: 0 },
    { action: 'drag', x: 0, y: 0, toX: 10, toY: 10 },
    { action: 'scroll', x: 0, y: 0, delta: -2 },
    { action: 'type', text: '中文\n😀' },
    { action: 'key', keys: ['CTRL', 'A'] },
    { action: 'key', keys: ['CMD', 'A'] },
    { action: 'key', keys: ['COMMAND', 'SHIFT', 'A'] },
    { action: 'key', keys: ['OPTION', 'LEFT'] },
  ]) {
    assert.equal(validateAction(input), input)
  }

  for (const input of [
    null,
    [],
    {},
    { action: 'shell' },
    { action: 'click', x: -1, y: 0 },
    { action: 'click', x: 0 },
    { action: 'click', x: 1.5, y: 0 },
    { action: 'screenshot', command: 'anything' },
    { action: 'resume', confirmed: true },
    { action: 'resume', _control: { stopFile: 'ignored' } },
    { action: 'key', keys: ['CTRL', 'CTRL'] },
    { action: 'key', keys: ['ENTER;exit'] },
    { action: 'type', text: 'x'.repeat(4001) },
    { action: 'scroll', x: 0, y: 0, delta: 0 },
  ]) {
    assert.throws(() => validateAction(input))
  }
})

test('工具返回图像及坐标尺寸，驱动异常如实反馈并允许后续调用', async () => {
  const request = {
    id: 1,
    method: 'tools/call',
    params: { name: 'computer', arguments: { action: 'screenshot' } },
  }
  const result = await handleRequest(request, async () => ({
    ok: true,
    width: 1600,
    height: 900,
    image: 'fixture',
  }))

  assert.equal(result.result.content[1].mimeType, 'image/jpeg')

  assert.equal(JSON.parse(result.result.content[0].text).width, 1600)

  const operation = JSON.parse(result.result.content[0].text).computerOperation

  assert.match(operation.id, new RegExp('^[a-f0-9-]{36}$'))

  assert.equal(operation.action, 'screenshot')

  assert.ok(
    Date.parse(operation.startedAt) <= Date.parse(operation.completedAt),
  )

  const failure = await handleRequest(request, async () => {
    throw new Error('Desktop locked')
  })

  assert.equal(failure.result.isError, true)

  assert.match(failure.result.content[0].text, new RegExp('locked'))

  assert.equal(
    JSON.parse(failure.result.content[1].text).computerOperation.action,
    'screenshot',
  )

  assert.equal(
    (await handleRequest({ id: 2, method: 'tools/list' })).result.tools[0].name,
    'computer',
  )

  request.params.arguments = { action: 'click' }

  assert.equal(
    (
      await handleRequest(request, async () =>
        assert.fail('Invalid request reached native input'),
      )
    ).result.isError,
    true,
  )
})

test('Windows 系统桌面可访问状态与锁屏错误如实返回', async () => {
  const request = {
    id: 1,
    method: 'tools/call',
    params: { name: 'computer', arguments: { action: 'screenshot' } },
  }
  const result = await handleRequest(request, async () => ({
    ok: true,
    image: 'fixture',
    desktop: { accessible: true },
  }))
  const metadata = JSON.parse(result.result.content[0].text)

  assert.deepEqual(metadata.desktop, { accessible: true })

  const failure = await handleRequest(request, async () => {
    throw Object.assign(new Error('Windows desktop is locked'), {
      errorCode: 'windows_desktop_locked',
      desktop: { accessible: false },
    })
  })
  const state = JSON.parse(failure.result.content[1].text)

  assert.equal(failure.result.isError, true)

  assert.equal(state.errorCode, 'windows_desktop_locked')

  assert.deepEqual(state.desktop, { accessible: false })
})

test('桌面驱动按平台分发，拒绝不支持的系统和平台专用修饰键', async () => {
  assert.equal(desktopDriver('darwin').program, '/usr/bin/osascript')

  assert.match(
    desktopDriver('darwin').args.at(-1),
    new RegExp('computer-use-macos\\.jxa$'),
  )

  assert.match(
    desktopDriver('win32').args.at(-1),
    new RegExp('computer-use-windows\\.ps1$'),
  )

  assert.throws(() => desktopDriver('linux'), new RegExp('Windows or macOS'))

  for (const [platform, keys] of [
    ['win32', ['CMD', 'A']],
    ['darwin', ['WIN', 'A']],
  ]) {
    await assert.rejects(
      runDesktopAction(
        { action: 'key', keys },
        {
          platform,
          spawn: () => assert.fail('不支持的按键不能抵达系统驱动'),
        },
      ),
      new RegExp('modifier'),
    )
  }
})

test('macOS 真实子进程使用标准输入、独立截图目录和共享锁，成功或失败均清理临时文件', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-computer-contract-'))
  const previous = process.env.CODER_CONFIG_DIR

  process.env.CODER_CONFIG_DIR = directory

  context.after(() => {
    if (previous === undefined) {
      delete process.env.CODER_CONFIG_DIR
    } else {
      process.env.CODER_CONFIG_DIR = previous
    }

    assert.equal(dirname(resolve(directory)), resolve(tmpdir()))

    rmSync(directory, { recursive: true, force: true })
  })

  for (const kind of [
    'success',
    'permission',
    'invalid-image',
    'invalid-json',
    'start-failed',
  ]) {
    let temporary
    let received
    const native = runDesktopAction(
      { action: 'type', text: '中文😀 ` $() " 不作为命令参数' },
      {
        platform: 'darwin',
        spawn: (program, args, options) => {
          assert.equal(program, '/usr/bin/osascript')

          assert.equal(args[0], '-l')

          assert.equal(args[1], 'JavaScript')

          assert.equal(typeof options.stdio[3], 'number')

          temporary = options.env.CODER_COMPUTER_CAPTURE_DIR

          assert.ok(existsSync(temporary))

          assert.ok(existsSync(join(directory, 'computer-use.lock')))

          if (kind === 'start-failed') {
            throw new Error('start fixture failed')
          }

          const script = `
          let input = '';
          process.stdin.on('data', value => input += value);
          process.stdin.on('end', () => {
            const action = JSON.parse(input);
            const kind = process.env.CODER_TEST_DRIVER_RESULT;
            if (kind === 'invalid-json') { process.stdout.write('invalid'); return; }
            if (kind === 'permission') {
              process.stdout.write(JSON.stringify({ ok:false, error:'请确认系统弹窗', errorCode:'macos_accessibility_required', permissions:{ accessibility:false }, desktop:{ accessible:true } }));
              return;
            }
            process.stdout.write(JSON.stringify({ ok:true, width:10, height:10, image:kind === 'invalid-image' ? 'bad' : '/9j/2Q==', received:action }));
          });`
          const child = spawn(process.execPath, ['-e', script], {
            ...options,
            env: { ...options.env, CODER_TEST_DRIVER_RESULT: kind },
          })

          return child
        },
      },
    )

    if (kind === 'success') {
      const result = await native

      received = result.received

      assert.equal(received.text, '中文😀 ` $() " 不作为命令参数')

      assert.equal(
        readFileSync(
          join(
            directory,
            'computer-use-screenshots',
            result.screenshotId + '.jpg',
          ),
        ).toString('base64'),
        result.image,
      )
    } else if (kind === 'permission') {
      await assert.rejects(native, (error) => {
        assert.equal(error.errorCode, 'macos_accessibility_required')

        assert.equal(error.permissions.accessibility, false)

        assert.equal(error.desktop.accessible, true)

        return true
      })
    } else {
      await assert.rejects(
        native,
        kind === 'start-failed'
          ? new RegExp('start fixture failed')
          : kind === 'invalid-image'
            ? new RegExp('invalid screenshot')
            : new RegExp('JSON'),
      )
    }

    assert.equal(existsSync(temporary), false, kind + ' 必须清理私有截图目录')
  }
})

test('macOS 权限错误通过 MCP 返回，不丢失缺少的权限种类', async () => {
  const request = {
    id: 1,
    method: 'tools/call',
    params: { name: 'computer', arguments: { action: 'click', x: 1, y: 1 } },
  }
  const result = await handleRequest(request, async () => {
    throw Object.assign(new Error('请确认系统弹窗'), {
      errorCode: 'macos_accessibility_required',
      permissions: { accessibility: false, screenRecording: true },
    })
  })
  const state = JSON.parse(result.result.content[1].text)

  assert.equal(result.result.isError, true)

  assert.equal(state.errorCode, 'macos_accessibility_required')

  assert.deepEqual(state.permissions, {
    accessibility: false,
    screenRecording: true,
  })
})

test('原生 Esc 停止跨平台后续输入；明确恢复前保留原始停止状态', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-computer-cancel-'))
  const previous = process.env.CODER_CONFIG_DIR

  process.env.CODER_CONFIG_DIR = directory

  context.after(() => {
    if (previous === undefined) {
      delete process.env.CODER_CONFIG_DIR
    } else {
      process.env.CODER_CONFIG_DIR = previous
    }

    assert.equal(dirname(resolve(directory)), resolve(tmpdir()))

    rmSync(directory, { recursive: true, force: true })
  })
  let nativeResult = {
    ok: false,
    error: '用户按下 Esc',
    errorCode: 'computer_use_cancelled',
  }
  /** 用独立子进程返回原生协议结果，不向真实桌面发送输入。
   * @param _program 原生驱动程序路径。
   * @param _args 原生驱动固定参数。
   * @param options 子进程标准输入和私有目录。
   */
  function nativeDriver(_program, _args, options) {
    return spawn(
      process.execPath,
      [
        '-e',
        "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(process.env.CODER_TEST_RESULT))",
      ],
      {
        ...options,
        env: {
          ...options.env,
          CODER_TEST_RESULT: JSON.stringify(nativeResult),
        },
      },
    )
  }

  await assert.rejects(
    runDesktopAction(
      { action: 'screenshot' },
      { platform: 'darwin', spawn: nativeDriver },
    ),
    { errorCode: 'computer_use_cancelled' },
  )

  assert.ok(existsSync(join(directory, 'computer-use.cancelled')))

  writeFileSync(
    join(directory, 'computer-use.cancelled'),
    'original-stop-state\n',
  )

  await assert.rejects(
    runDesktopAction(
      { action: 'resume' },
      { platform: 'darwin', spawn: nativeDriver },
    ),
    { errorCode: 'computer_use_cancelled' },
  )

  assert.equal(
    readFileSync(join(directory, 'computer-use.cancelled'), 'utf8'),
    'original-stop-state\n',
    '失败响应不得覆盖原始停止状态，伪造新的停止时间',
  )

  for (const platform of ['win32', 'darwin']) {
    for (const action of [
      { action: 'screenshot' },
      { action: 'type', text: '不能继续' },
    ]) {
      await assert.rejects(
        runDesktopAction(action, {
          platform,
          spawn: () => assert.fail('停止后不能再次触达桌面'),
        }),
        { errorCode: 'computer_use_cancelled' },
      )
    }
  }

  nativeResult = { ok: true, width: 10, height: 10, image: '/9j/2Q==' }

  assert.equal(
    (
      await runDesktopAction(
        { action: 'resume' },
        { platform: 'darwin', spawn: nativeDriver },
      )
    ).ok,
    true,
  )

  assert.ok(
    existsSync(join(directory, 'computer-use.cancelled')),
    'Node 不能代替原生驱动清除停止状态',
  )
})

test('启动超时和提示层故障不持久化为取消，后续正常调用可直接执行', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-computer-startup-'))
  const previous = process.env.CODER_CONFIG_DIR

  process.env.CODER_CONFIG_DIR = directory

  context.after(() => {
    if (previous === undefined) {
      delete process.env.CODER_CONFIG_DIR
    } else {
      process.env.CODER_CONFIG_DIR = previous
    }

    assert.equal(dirname(resolve(directory)), resolve(tmpdir()))

    rmSync(directory, { recursive: true, force: true })
  })
  let nativeResult
  /** 返回原生启动结果，不显示窗口或向桌面发送输入。
   * @param _program 原生驱动路径。
   * @param _args 驱动启动参数。
   * @param options 子进程运行环境。
   */
  function nativeDriver(_program, _args, options) {
    return spawn(
      process.execPath,
      [
        '-e',
        "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(process.env.CODER_TEST_RESULT))",
      ],
      {
        ...options,
        env: {
          ...options.env,
          CODER_TEST_RESULT: JSON.stringify(nativeResult),
        },
      },
    )
  }

  for (const errorCode of ['computer_ui_timeout', 'computer_ui_unavailable']) {
    nativeResult = { ok: false, error: '提示层未就绪', errorCode }

    await assert.rejects(
      runDesktopAction(
        { action: 'screenshot' },
        { platform: 'win32', spawn: nativeDriver },
      ),
      { errorCode },
    )

    assert.equal(existsSync(join(directory, 'computer-use.cancelled')), false)
  }

  nativeResult = { ok: true, width: 10, height: 10, image: '/9j/2Q==' }

  assert.equal(
    (
      await runDesktopAction(
        { action: 'screenshot' },
        { platform: 'win32', spawn: nativeDriver },
      )
    ).ok,
    true,
  )
})

test('真实 stdio 握手、通知及工具发现无需网络或桌面输入', async () => {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL('../computer-use.mjs', import.meta.url))],
    { stdio: 'pipe', windowsHide: true },
  )
  const responses = []
  const errors = []

  createInterface({ input: child.stdout }).on('line', (line) =>
    responses.push(JSON.parse(line)),
  )

  child.stderr.on('data', (chunk) => errors.push(chunk.toString()))

  child.stdin.end(
    [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05' },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'computer', arguments: { action: 'invalid' } },
      },
    ]
      .map((value) => JSON.stringify(value))
      .join('\n') + '\n',
  )

  const [code] = await once(child, 'close')

  assert.equal(code, 0, errors.join(''))

  assert.deepEqual(
    responses.map((value) => value.id),
    [1, 2, 3],
  )

  assert.equal(responses[0].result.capabilities.tools.constructor, Object)

  assert.equal(responses[1].result.tools[0].name, 'computer')

  assert.equal(responses[2].result.isError, true)
})
