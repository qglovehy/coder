import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { join, resolve } from 'node:path'
import {
  ownedWindowsProcesses,
  stopInstallationServices,
  ownedDesktopPetProcesses,
  stopDesktopPets,
} from '../process-control.mjs'

/** 准备含历史父 PID 的隔离进程快照，不操作本机后台服务。 */
function snapshot() {
  const workspace = resolve('C:/CodeR Fixture')
  const directory = resolve('C:/CodeR Private')
  const items = [
    {
      ProcessId: 101,
      ParentProcessId: 1,
      Name: 'node.exe',
      CommandLine:
        'node "' + join(workspace, 'apps/pc-agent/app/main.mjs') + '"',
    },
    { ProcessId: 102, ParentProcessId: 101 },
    { ProcessId: 103, ParentProcessId: 102 },
    {
      ProcessId: 104,
      ParentProcessId: 1,
      Name: 'powershell.exe',
      CommandLine:
        'powershell -File "' +
        join(workspace, 'scripts/desktop-pet/windows.ps1') +
        '"',
    },
    {
      ProcessId: 105,
      ParentProcessId: 1,
      Name: 'powershell.exe',
      CommandLine:
        'powershell -File "' + join(directory, 'desktop-pet/windows.ps1') + '"',
    },
    {
      ProcessId: 106,
      ParentProcessId: 1,
      Name: 'powershell.exe',
      CommandLine:
        'powershell -File "' +
        join(workspace + '-other', 'scripts/desktop-pet/windows.ps1') +
        '"',
    },
    {
      ProcessId: 201,
      ParentProcessId: 101,
      Name: 'LNVDispatcherService.exe',
      CreationDate: '639296109999999999',
    },
    { ProcessId: 202, ParentProcessId: 201 },
    { ProcessId: 203, ParentProcessId: 101, IsService: true },
    { ProcessId: 204, ParentProcessId: 203 },
    { ProcessId: 205, ParentProcessId: 101, CreationDate: null },
    { ProcessId: 206, ParentProcessId: 101, ExecutablePath: null },
    { ProcessId: 207, ParentProcessId: 101, CreationDate: 'unknown' },
    { ProcessId: 208, ParentProcessId: process.pid },
    { ProcessId: process.pid, ParentProcessId: 101 },
  ].map((item) => ({
    Name: 'cli.exe',
    CommandLine: 'cli',
    ExecutablePath: 'C:\\fixture\\cli.exe',
    CreationDate: '639296110000000000',
    ...item,
  }))

  return { workspace, directory, items }
}

test('Windows 更新只采用创建时间可核实的子进程，保留历史父 PID、系统服务及更新器后代', () => {
  const { workspace, directory, items } = snapshot()

  assert.deepEqual(
    ownedWindowsProcesses(items.toReversed(), workspace, directory)
      .map((item) => item.ProcessId)
      .sort((left, right) => left - right),
    [101, 102, 103, 104, 105],
  )
})

test('存储迁移仅关闭旧配置目录桌宠，保留当前窗口、代理及其他安装', async () => {
  const { workspace, directory, items } = snapshot()
  const old = items
    .filter((item) => [104, 105].includes(item.ProcessId))
    .map((item) => ({
      ...item,
      CommandLine: item.CommandLine + ' -ConfigDirectory "' + directory + '"',
    }))
  const active = {
    ...old[0],
    ProcessId: 301,
    CommandLine: old[0].CommandLine.replace(
      '-ConfigDirectory "' + directory + '"',
      '-ConfigDirectory "' + directory + '-new"',
    ),
  }
  const other = {
    ...old[0],
    ProcessId: 302,
    CommandLine: old[0].CommandLine.replace(workspace, workspace + '-other'),
  }
  const invalid = { ...old[0], ProcessId: 303, CreationDate: null }
  const snapshotItems = [
    ...items.filter((item) => ![104, 105].includes(item.ProcessId)),
    ...old,
    active,
    other,
    invalid,
  ]

  assert.deepEqual(
    ownedDesktopPetProcesses(snapshotItems, workspace, directory, 'win32').map(
      (item) => item.ProcessId,
    ),
    [104, 105],
  )
  const stopped = []
  let reads = 0

  await stopDesktopPets(workspace, [directory], {
    platform: 'win32',
    execute: async (_file, args, options) => {
      if (args.includes('-Command')) {
        return {
          stdout: JSON.stringify(
            reads++ ? [active, other, items[0]] : snapshotItems,
          ),
        }
      }
      const targets = JSON.parse(
        readFileSync(options.env.CODER_PROCESS_STOP_TARGETS, 'utf8'),
      )

      stopped.push(...targets.map((item) => item.ProcessId))

      return { stdout: '' }
    },
  })

  assert.deepEqual(stopped, [105, 104])
})

test('macOS 迁移桌宠按安装和配置目录同时限定，不选择 Node 或其他用户窗口', () => {
  const workspace = '/Applications/CodeR'
  const directory = '/Users/test/.coder'
  const base = { ppid: 1, started: 'Sun Oct 18 19:02:23 2026' }
  const items = [
    {
      ...base,
      pid: 101,
      command:
        '/usr/bin/osascript -l JavaScript - ' +
        directory +
        ' ' +
        workspace +
        '/scripts/desktop-pet',
    },
    {
      ...base,
      pid: 2,
      command:
        '/usr/bin/osascript -l JavaScript - ' +
        directory +
        '-new ' +
        workspace +
        '/scripts/desktop-pet',
    },
    {
      ...base,
      pid: 3,
      command:
        '/usr/bin/osascript -l JavaScript - ' +
        directory +
        ' ' +
        workspace +
        '-other/scripts/desktop-pet',
    },
    {
      ...base,
      pid: 4,
      command: 'node ' + workspace + '/apps/pc-agent/app/main.mjs',
    },
  ]

  assert.deepEqual(
    ownedDesktopPetProcesses(items, workspace, directory, 'darwin').map(
      (item) => item.pid,
    ),
    [101],
  )
})

test('Windows 更新会处理停服期间重新拉起的桌宠，并保留其他服务', async () => {
  const { workspace, directory, items } = snapshot()
  const originalPet = items.find((item) => item.ProcessId === 104)
  const restartedPet = {
    ...originalPet,
    CreationDate: '639296120000000000',
  }
  const unrelated = items.find((item) => item.ProcessId === 106)
  const stillExiting = items.find((item) => item.ProcessId === 105)
  const snapshots = [
    items,
    [restartedPet, unrelated, stillExiting],
    [unrelated],
  ]
  const stopped = []
  const batchFiles = []
  let reads = 0

  await stopInstallationServices(workspace, {
    platform: 'win32',
    directory,
    execute: async (_file, args, options) => {
      if (args.includes('-Command')) {
        assert.match(args.at(-1), new RegExp('Win32_Service'))

        assert.match(args.at(-1), new RegExp('ExecutablePath'))

        return { stdout: JSON.stringify(snapshots[reads++]) }
      }
      const command = Buffer.from(args.at(-1), 'base64').toString('utf16le')
      const targetsFile = options.env.CODER_PROCESS_STOP_TARGETS
      const targets = JSON.parse(readFileSync(targetsFile, 'utf8'))

      batchFiles.push(targetsFile)

      stopped.push(...targets)

      assert.match(command, new RegExp('Stop-Process -InputObject'))

      assert.match(command, new RegExp('CreationDate'))

      assert.match(command, new RegExp('CommandLine -ceq'))

      return { stdout: '' }
    },
  })

  assert.equal(batchFiles.length, 2)

  assert.ok(batchFiles.every((file) => !existsSync(file)))

  assert.deepEqual(
    stopped.slice(0, 5).map((item) => item.ProcessId),
    [105, 104, 103, 102, 101],
  )

  assert.deepEqual(
    stopped.map((item) => item.ProcessId).sort((left, right) => left - right),
    [101, 102, 103, 104, 104, 105],
  )

  assert.deepEqual(
    stopped.filter((item) => item.ProcessId === 104),
    [originalPet, restartedPet],
  )
})
