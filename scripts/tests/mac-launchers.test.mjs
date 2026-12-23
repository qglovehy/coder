import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
  chmodSync,
} from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

const bash =
  process.platform === 'win32'
    ? [
        join(
          process.env.ProgramFiles || 'C:/Program Files',
          'Git/bin/bash.exe',
        ),
        join(process.env.LOCALAPPDATA || '', 'Programs/Git/bin/bash.exe'),
      ].find(existsSync)
    : '/bin/bash'

for (const architecture of ['arm64', 'x86_64']) {
  for (const [flavor, label] of [['release', 'Release']]) {
    for (const failed of [false, true]) {
      test(
        `Mac ${architecture} ${flavor} 普通包入口不带更新参数并保留退出状态：${failed}`,
        { skip: !bash },
        (context) => {
          const app = fixture(context, architecture, failed ? '23' : '')
          const entry = join(
            app.workspace,
            'Pack-CodeR-' + label + '-Standalone.command',
          )
          const result = spawnSync(
            bash,
            [
              shellPath(entry),
              '--output-directory',
              'path with spaces',
              '--windows-only',
            ],
            {
              env: app.environment,
              input: '\n',
              encoding: 'utf8',
              windowsHide: true,
              timeout: 10000,
            },
          )

          assert.ifError(result.error)

          assert.equal(result.status, failed ? 1 : 0, result.stderr)
          const args = readFileSync(app.record, 'utf8').trim().split('\n')

          assert.equal(args[0], architecture === 'arm64' ? 'arm64' : 'x64')

          assert.ok(args[1].endsWith('/scripts/pack-standalone.mjs'))

          assert.deepEqual(args.slice(2), [
            '--flavor',
            flavor,
            '--output-directory',
            'path with spaces',
            '--windows-only',
          ])
        },
      )
    }
  }
}

/** 将隔离测试路径转换成当前 Bash 能识别的绝对路径。
 * @param path 测试目录下的绝对路径。
 */
function shellPath(path) {
  return process.platform === 'win32'
    ? '/' + path[0].toLowerCase() + path.slice(2).replaceAll('\\', '/')
    : path
}

/** 准备真实入口脚本和无副作用的架构/Node 替身，不执行安装或卸载。
 * @param context 测试生命周期。
 * @param architecture uname 返回的 Mac 架构。
 * @param exitCode 包内运行时是否模拟启动失败。
 */
function fixture(context, architecture, exitCode = '') {
  const root = mkdtempSync(join(tmpdir(), 'coder-mac-launcher-test-'))
  const workspace = join(root, "中文 CodeR's & App")
  const bin = join(root, 'bin')
  const directory = join(root, 'private')
  const record = join(root, 'arguments.txt')

  mkdirSync(workspace)

  mkdirSync(bin)

  writeFileSync(
    join(bin, 'uname'),
    '#!/bin/bash\nprintf "%s\\n" "' + architecture + '"\n',
    { mode: 0o755 },
  )

  writeFileSync(
    join(root, 'environment.sh'),
    'export PATH="$CODER_LAUNCHER_BIN:/usr/bin:/bin"\n',
  )

  for (const name of [
    'Start-CodeR.command',
    'Uninstall-CodeR.command',
    'Pack-CodeR-Release-Standalone.command',
  ]) {
    writeFileSync(
      join(workspace, name),
      readFileSync(
        new URL('../../' + name, import.meta.url),
        'utf8',
      ).replaceAll('\r\n', '\n'),
    )
  }

  for (const arch of ['arm64', 'x64']) {
    const runtime = join(workspace, 'runtime/node-darwin-' + arch)

    mkdirSync(runtime, { recursive: true })

    writeFileSync(
      join(runtime, 'node'),
      `#!/bin/bash
printf '%s\\n' '${arch}' "$@" > "$CODER_LAUNCHER_RECORD"
if [ -n "$CODER_FIXTURE_EXIT" ]; then
  echo 'fixture startup failure' >&2
  exit "$CODER_FIXTURE_EXIT"
fi
sleep 0.6
`,
      { mode: 0o755 },
    )

    chmodSync(join(runtime, 'node'), 0o755)
  }

  context.after(async () => {
    await delay(400)

    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    })
  })

  const environment = {
    ...process.env,
    PATH: shellPath(bin) + ':/usr/bin:/bin',
    BASH_ENV: shellPath(join(root, 'environment.sh')),
    CODER_LAUNCHER_BIN: shellPath(bin),
    CODER_CONFIG_DIR: shellPath(directory),
    CODER_LAUNCHER_RECORD: shellPath(record),
    CODER_FIXTURE_EXIT: exitCode,
  }

  return { workspace, directory, record, environment }
}

for (const architecture of ['arm64', 'x86_64']) {
  for (const name of ['Start-CodeR.command', 'Uninstall-CodeR.command']) {
    test(
      `Mac ${architecture} ${name} 真实 Bash 入口保留特殊路径并选择正确运行时`,
      { skip: !bash },
      async (context) => {
        const app = fixture(context, architecture)
        const output = execFileSync(
          bash,
          [shellPath(join(app.workspace, name)), '--open'],
          {
            env: app.environment,
            encoding: 'utf8',
            timeout: 10000,
          },
        )

        for (
          let attempt = 0;
          attempt < 250 && !existsSync(app.record);
          attempt++
        ) {
          await delay(20)
        }
        const args = readFileSync(app.record, 'utf8').trim().split('\n')

        assert.equal(args[0], architecture === 'arm64' ? 'arm64' : 'x64')

        assert.ok(args[1].includes("中文 CodeR's & App/scripts/"), args[1])

        assert.ok(
          args[1].endsWith(
            name.startsWith('Start') ? 'installer-server.mjs' : 'uninstall.mjs',
          ),
        )

        assert.match(output, new RegExp('已打开 CodeR'))

        if (name.startsWith('Start')) {
          assert.equal(args[2], '--open')

          assert.equal(
            existsSync(join(app.directory, 'logs/installer-bootstrap.log')),
            true,
          )
        }
      },
    )
  }
}

test(
  'Mac 启动入口对运行时失败保留日志并返回失败，不误报已打开界面',
  { skip: !bash },
  (context) => {
    const app = fixture(context, 'arm64', '42')

    assert.throws(
      () =>
        execFileSync(
          bash,
          [shellPath(join(app.workspace, 'Start-CodeR.command'))],
          {
            env: app.environment,
            encoding: 'utf8',
            timeout: 10000,
          },
        ),
      (error) => {
        assert.equal(error.status, 1)

        assert.match(
          error.stdout,
          new RegExp('无法打开 CodeR 安装界面.*installer-bootstrap\\.log'),
        )

        assert.doesNotMatch(error.stdout, new RegExp('已打开'))

        return true
      },
    )

    assert.match(
      readFileSync(join(app.directory, 'logs/installer-bootstrap.log'), 'utf8'),
      new RegExp('fixture startup failure'),
    )
  },
)
