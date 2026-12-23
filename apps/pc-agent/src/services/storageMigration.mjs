import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  opendir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  statfs,
  symlink,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  privateConfigAnchor,
  privateConfigDirectory,
  privateConfigLocation,
  privateConfigLocationFile,
  privateConfigMigrationMarker,
  privateConfigStoragePath,
  projectRoot,
} from '../../../../config/local.mjs'
import {
  codexStateFilename,
  rebaseCodexHistoryPaths,
} from './codexHistoryPaths.mjs'

const execute = promisify(execFile)
const windowsPowerShell = join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
)
const reserve = 64 * 1024 ** 2
const lowSpace = 512 * 1024 ** 2
const statusFilename = '.coder-migration-result.json'
const databaseFile = new RegExp(
  '\\.(?:db|sqlite3?)(?:-(?:shm|wal|journal))?$',
  'i',
)

/** Determine whether a real path is the root or one of its descendants.
 * @param root 范围的根目录。
 * @param child 待检查的绝对地址。
 */
function within(root, child) {
  const location = relative(root, child)

  return (
    !location ||
    (!isAbsolute(location) &&
      location !== '..' &&
      !location.startsWith('..' + sep))
  )
}

/** Read an optional path without hiding access or device errors.
 * @param path 待读取的路径。
 */
async function optionalStat(path) {
  try {
    return await lstat(path)
  } catch (cause) {
    if (cause.code !== 'ENOENT') {
      throw cause
    }

    return null
  }
}

/** Measure the selected local volume rather than the agent's installation disk.
 * @param path 实际磁盘上的现有目录。
 */
async function capacity(path) {
  const info = await statfs(path)

  return { free: info.bavail * info.bsize, total: info.blocks * info.bsize }
}

/** Reject storage volumes that cannot preserve Windows file access controls.
 * @param path Existing folder on the selected destination disk.
 */
async function validateVolume(path) {
  if (process.platform !== 'win32') {
    return
  }

  const script =
    "$ErrorActionPreference = 'Stop'\n(Get-Volume -FilePath $env:CODER_MOVE_VOLUME).FileSystem"
  const { stdout } = await execute(
    windowsPowerShell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    {
      windowsHide: true,
      timeout: 15_000,
      env: { ...process.env, CODER_MOVE_VOLUME: path },
    },
  )

  if (!new RegExp('^(NTFS|ReFS)$', 'i').test(stdout.trim())) {
    throw new Error(
      '目标磁盘须支持文件访问权限，请选择 NTFS 格式的本机磁盘或移动固态',
    )
  }
}

/** Enumerate data without crossing links or reading unrelated locations.
 * @param root 迁移数据的根目录。
 * @param prefix 递归扫描的相对目录。
 * @param files 共享清单，避免展开大型子目录的文件列表。
 * @param signal 扫描阶段可选的取消信号。
 */
async function inventory(root, prefix = '', files = [], signal) {
  signal?.throwIfAborted()
  const entries = await readdir(join(root, prefix), { withFileTypes: true })

  for (const entry of entries.sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    signal?.throwIfAborted()
    const name = join(prefix, entry.name)

    // Activity logs have their own directory. The shared logs directory also holds runtime settings.
    if (
      (!prefix &&
        [privateConfigMigrationMarker, statusFilename].includes(entry.name)) ||
      (!prefix && entry.name === 'log' && entry.isDirectory()) ||
      (entry.isFile() &&
        (prefix === 'logs' || prefix.startsWith('logs' + sep)) &&
        new RegExp('\\.log(?:\\.txt)?$', 'i').test(entry.name))
    ) {
      continue
    }

    if (entry.isDirectory()) {
      files.push({ name, directory: true, size: 0 })

      await inventory(root, name, files, signal)
    } else if (entry.isFile()) {
      const info = await lstat(join(root, name))

      files.push({
        name,
        directory: false,
        size: info.size,
        mtime: info.mtimeMs,
        ctime: info.ctimeMs,
        ino: info.ino,
        mode: info.mode & 0o777,
      })
    } else if (entry.isSymbolicLink()) {
      const path = join(root, name)
      const link = await readlink(path)
      const target = resolve(dirname(path), link)
      const directory = await stat(target).then(
        (info) => info.isDirectory(),
        () => false,
      )

      files.push({
        name,
        directory: false,
        size: 0,
        link,
        linkDirectory: directory,
      })
    } else {
      throw new Error('数据目录含特殊文件，请关闭外部工具后重试')
    }
  }

  return files
}

/** Return the identity of an empty destination without enumerating its contents.
 * @param target 待检查的 .coder 路径。
 */
async function emptyTarget(target) {
  const info = await optionalStat(target)

  if (!info) {
    return
  }

  if (info.isDirectory()) {
    const directory = await opendir(target)

    try {
      if (!(await directory.read())) {
        return { dev: info.dev, ino: info.ino }
      }
    } finally {
      await directory.close()
    }
  }

  throw new Error('目标 .coder 已有内容或是目录链接，请选择空的目标目录')
}

/** Refuse to take over a destination that changed after preflight.
 * @param path 最终目标或暂时移开的空目录。
 * @param expected 预检时记录的空目录身份，缺省代表目标必须不存在。
 */
async function verifyTarget(path, expected) {
  const found = await emptyTarget(path)

  if (found?.dev !== expected?.dev || found?.ino !== expected?.ino) {
    throw new Error('目标 .coder 已变化，请重新选择目标')
  }
}

/** Calculate a streaming checksum of a file on either disk.
 * @param file 待校验的文件。
 * @param signal 可选的取消信号。
 */
async function digest(file, signal) {
  const hash = createHash('sha256')

  for await (const chunk of createReadStream(file, { signal })) {
    hash.update(chunk)
  }

  return hash.digest('hex')
}

/** Show current capacity and the last recorded migration outcome.
 * @param source 电脑当前配置的逻辑目录。
 */
export async function storageStatus(source = privateConfigAnchor()) {
  const current = privateConfigStoragePath(
    privateConfigDirectory({ CODER_CONFIG_DIR: source }),
  )

  if (!(await optionalStat(current))?.isDirectory()) {
    throw new Error('找不到 CodeR 数据目录 .coder，请检查数据盘和目录位置')
  }

  const space = await capacity(current)
  let last

  try {
    last = JSON.parse(await readFile(join(current, statusFilename), 'utf8'))
  } catch {
    // First run or interrupted status writes do not prevent checking the volume.
  }

  return { current, ...space, low: space.free < lowSpace, last }
}

/** Validate a selected destination without scanning the source on the interactive path.
 * @param selected 用户选择的父目录或 .coder 目录。
 * @param source 电脑当前配置的数据路径。
 * @param includeRequired 为旧版界面计算完整占用空间。
 */
export async function prepareStorageMigration(
  selected,
  source = privateConfigAnchor(),
  includeRequired = false,
) {
  if (
    typeof selected !== 'string' ||
    !isAbsolute(selected) ||
    (process.platform === 'win32' &&
      !new RegExp('^[a-z]:[\\\\/]', 'i').test(selected))
  ) {
    throw new Error('请选择本机磁盘上的目标文件夹')
  }

  const selectedPath = resolve(selected)
  const name = basename(selectedPath)
  const direct =
    (process.platform === 'win32' ? name.toLowerCase() : name) === '.coder'
  const active = privateConfigDirectory({ CODER_CONFIG_DIR: source })
  const [current, parentPath] = await Promise.all([
    realpath(active).catch(() => ''),
    realpath(direct ? dirname(selectedPath) : selectedPath).catch(() => ''),
  ])

  if (!current || !parentPath) {
    throw new Error(
      current
        ? '找不到目标文件夹，请重新选择目录'
        : '找不到 CodeR 数据目录 .coder，请检查数据盘后重试',
    )
  }
  const target = join(parentPath, direct ? name : '.coder')
  const workspace = await realpath(projectRoot)

  if (
    !(await lstat(parentPath)).isDirectory() ||
    within(current, target) ||
    within(target, current) ||
    within(workspace, target) ||
    within(target, workspace) ||
    within(source, target) ||
    within(target, source) ||
    (privateConfigLocation(source)?.previous ?? []).some(
      (previous) =>
        relative(previous, target) &&
        (within(previous, target) || within(target, previous)),
    )
  ) {
    throw new Error('目标必须是 CodeR 程序和当前数据目录之外的独立位置')
  }

  const targetIdentity = await emptyTarget(target)

  await validateVolume(parentPath)

  const { free } = await capacity(parentPath)
  const required = includeRequired
    ? (await inventory(current)).reduce((sum, file) => sum + file.size, reserve)
    : undefined

  if (free < (required ?? reserve)) {
    throw new Error('目标磁盘空间不足，请选择容量更大的磁盘')
  }

  return {
    source,
    current,
    parent: parentPath,
    target,
    targetIdentity,
    required,
    free,
    id: randomUUID(),
  }
}

/** Keep credentials private before placing any data on the new volume.
 * @param current 原目录，用于读取访问控制。
 * @param stage 开始写入前保护的新暂存目录。
 */
async function privateWindowsDirectory(current, stage) {
  if (process.platform !== 'win32') {
    return
  }

  const script =
    "$ErrorActionPreference = 'Stop'\n" +
    '$acl = Get-Acl -LiteralPath $env:CODER_MOVE_READ\n' +
    '$acl.SetAccessRuleProtection($true, $true)\n' +
    'Set-Acl -LiteralPath $env:CODER_MOVE_WRITE -AclObject $acl\n'

  await execute(
    windowsPowerShell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    {
      windowsHide: true,
      timeout: 15_000,
      env: {
        ...process.env,
        CODER_MOVE_READ: current,
        CODER_MOVE_WRITE: stage,
      },
    },
  )
}

/** Remove only one exact transaction directory after verifying its real location and identity.
 * @param path 待清理的精确事务目录。
 * @param parent 该事务允许操作的父目录。
 * @param expected 创建前记录的目录设备和文件身份。
 */
async function removeTree(path, parent, expected) {
  const info = await optionalStat(path)

  if (!info) {
    return
  }

  if (
    !info.isDirectory() ||
    info.dev !== expected.dev ||
    info.ino !== expected.ino ||
    (await realpath(path)) !== resolve(parent, basename(path)) ||
    dirname(resolve(path)) !== parent
  ) {
    throw new Error('迁移备份位置或目录身份已变化，保留供人工检查')
  }

  await rm(path, { recursive: true, force: true, maxRetries: 2 })
}

/** Report a known outcome while keeping the active location usable when a disk is full.
 * @param path 当前数据目录。
 * @param data 迁移结果和消息。
 */
async function record(path, data) {
  await writeFile(join(path, statusFilename), JSON.stringify(data), {
    mode: 0o600,
  }).catch(() => {})
}

/** Report the failed operation and filesystem error without logging file contents.
 * @param plan Current migration plan.
 * @param phase Operation in progress when the error occurred.
 * @param cause Failure reported by the operating system or migration checks.
 */
export async function recordStorageMigrationFailure(plan, phase, cause) {
  const code = cause?.code
  const detail = [code, cause?.syscall, cause?.path].filter(Boolean).join(' · ')
  const result = {
    id: plan.id,
    status: 'failed',
    target: plan.target,
    message: `${phase}失败：${detail || cause?.message || String(cause)}`,
  }

  if (typeof code === 'number') {
    result.message = `${phase}失败（PowerShell 退出代码 ${code}），请检查目录权限`
  } else if (code === 'ENOSPC') {
    result.message = '目标磁盘空间不足，已停止迁移'
  } else if (['EBUSY', 'EPERM', 'EACCES'].includes(code)) {
    result.message += '。请关闭占用该路径的程序，并检查访问权限'
  }

  await record(plan.current, result)

  return result
}

/** Save the result after cancellation has finished cleaning the staging copy.
 * @param plan The cancelled migration.
 */
export async function recordStorageMigrationCancelled(plan) {
  await record(plan.current, {
    id: plan.id,
    status: 'cancelled',
    target: plan.target,
    message: '本次迁移已取消，原资料保留在当前目录',
  })
}

/** Copy one entry and verify the copied content.
 * @param plan Migration source and compatibility paths.
 * @param stage Private staging directory.
 * @param file Entry from the source inventory.
 * @param signal Optional cancellation during the online copy.
 */
async function copyEntry(plan, stage, file, signal) {
  const destination = join(stage, file.name)

  if (file.directory) {
    await mkdir(destination, { mode: 0o700 })

    return
  }

  const origin = join(plan.current, file.name)

  if (file.link !== undefined) {
    const oldTarget = resolve(dirname(origin), file.link)
    const previous = [plan.current, plan.source].find((path) =>
      within(path, oldTarget),
    )
    const newTarget = previous
      ? join(plan.target, relative(previous, oldTarget))
      : oldTarget
    const type = file.linkDirectory
      ? process.platform === 'win32'
        ? 'junction'
        : 'dir'
      : 'file'

    await symlink(newTarget, destination, type)

    if (
      resolve(dirname(destination), await readlink(destination)) !== newTarget
    ) {
      throw new Error('目录链接校验失败')
    }

    return
  }

  await copyFile(origin, destination)

  signal?.throwIfAborted()
  const [originalHash, copiedHash] = await Promise.allSettled([
    digest(origin, signal),
    digest(destination, signal),
  ])

  signal?.throwIfAborted()

  if (originalHash.status === 'rejected') {
    throw originalHash.reason
  }

  if (copiedHash.status === 'rejected') {
    throw copiedHash.reason
  }

  if (originalHash.value !== copiedHash.value) {
    throw new Error('复制校验失败，原文件可能仍在写入')
  }

  if (process.platform !== 'win32') {
    await utimes(destination, new Date(file.mtime), new Date(file.mtime))

    await chmod(destination, file.mode)
  }
  // Windows CopyFile already carries over file timestamps and readonly attributes.
}

/** Copy the bulk of the data while the computer agent remains connected.
 * @param plan Migration plan accepted by the agent.
 * @param progress Reports verified entries and bytes to connected clients.
 * @param signal Optional cancellation before directory handover.
 */
export async function stageStorageMigration(plan, progress, signal) {
  const stage = join(plan.parent, '.coder-copy-' + plan.id)
  let phase = '扫描原目录'
  let identity

  try {
    const entries = await inventory(plan.current, '', [], signal)
    const bytes = entries.reduce((sum, file) => sum + file.size, 0)

    if ((await capacity(plan.parent)).free < bytes + reserve) {
      throw new Error('目标磁盘空间不足')
    }

    phase = '设置目标目录权限'

    signal?.throwIfAborted()

    await mkdir(stage, { mode: 0o700 })
    const info = await lstat(stage)

    identity = { dev: info.dev, ino: info.ino }

    await privateWindowsDirectory(plan.current, stage)

    const files = []
    let copiedBytes = 0

    progress({ copied: 0, total: entries.length, copiedBytes, bytes })

    for (const file of entries) {
      signal?.throwIfAborted()

      phase = '复制并校验 ' + file.name

      try {
        await copyEntry(plan, stage, file, signal)

        files.push(file)

        copiedBytes += file.size
      } catch (cause) {
        signal?.throwIfAborted()
        const current = await optionalStat(join(plan.current, file.name))

        if (
          file.directory ||
          file.link !== undefined ||
          (!['EBUSY', 'EPERM', 'EACCES', 'ENOENT'].includes(cause.code) &&
            current &&
            current.ctimeMs === file.ctime)
        ) {
          throw cause
        }

        // A live writer can hold or replace a file. Retry it after shutdown.
        await rm(join(stage, file.name), { force: true })
      }

      progress({
        copied: files.length,
        total: entries.length,
        copiedBytes,
        bytes,
      })
    }

    signal?.throwIfAborted()

    return { ...plan, staged: { identity, files } }
  } catch (cause) {
    if (identity) {
      try {
        await removeTree(stage, plan.parent, identity)
      } catch (cleanup) {
        const result = await recordStorageMigrationFailure(
          plan,
          '清理迁移临时目录',
          cleanup,
        )
        throw new Error(result.message)
      }
    }

    signal?.throwIfAborted()

    throw new Error(
      (await recordStorageMigrationFailure(plan, phase, cause)).message,
    )
  }
}

/** Remove this attempt's private staging data after a failed handoff.
 * @param plan A plan returned by stageStorageMigration.
 */
export async function discardStorageStage(plan) {
  if (plan.staged) {
    await removeTree(
      join(plan.parent, '.coder-copy-' + plan.id),
      plan.parent,
      plan.staged.identity,
    )
  }
}

/** Serialize location updates and recover the lock left by an exited helper.
 * @param file Exclusive lock next to the configured location file.
 */
async function claimLocation(file) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(file, String(process.pid), { flag: 'wx', mode: 0o600 })

      return
    } catch (cause) {
      if (cause.code !== 'EEXIST' || attempt > 0) {
        throw cause
      }

      const info = await optionalStat(file)

      if (!info) {
        continue
      }

      const owner = info.isFile() ? await readFile(file, 'utf8') : ''
      const pid = Number(owner)

      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 0)
        } catch (failure) {
          if (
            failure.code === 'ESRCH' &&
            (await readFile(file, 'utf8')) === owner
          ) {
            await unlink(file)

            continue
          }
        }
      } else if (info.isFile() && Date.now() - info.mtimeMs > 60_000) {
        if ((await readFile(file, 'utf8')) === owner) {
          await unlink(file)

          continue
        }
      }

      throw new Error('其他 CodeR 进程正在切换数据目录')
    }
  }
}

/** Copy and verify data after the old agent stops, then publish the new configured path.
 * @param plan 经针对当前目录和目标磁盘预检的计划。
 */
export async function migrateStoppedStorage(plan) {
  const { source, current, parent, target, targetIdentity, id, staged } = plan
  const stage = join(parent, '.coder-copy-' + id)
  const reservation = join(parent, '.coder-empty-' + id)
  const locationFile = privateConfigLocationFile(source)
  const nextLocation = locationFile + '.' + id + '.next'
  const lockFile = locationFile + '.lock'
  let locationLocked = false
  let copyInfo
  let copiedPath = stage
  let switched = false
  let reserved = false
  let phase = '检查迁移位置'

  try {
    await claimLocation(lockFile)

    locationLocked = true
    const pointer = privateConfigLocation(source)
    const currentInfo = await lstat(current)

    if (
      privateConfigStoragePath(
        privateConfigDirectory({ CODER_CONFIG_DIR: source }),
      ) !== current ||
      (await realpath(parent)) !== parent
    ) {
      throw new Error('数据目录已变化，请重新选择目标')
    }

    await verifyTarget(target, targetIdentity)

    phase = '扫描原目录'
    const files = await inventory(current)
    const before = new Map(staged?.files.map((file) => [file.name, file]))
    const after = new Set(files.map((file) => file.name))
    const pending = files.filter(
      (file) =>
        // A live database can change via memory mapping without a new timestamp.
        (!file.directory &&
          file.link === undefined &&
          databaseFile.test(file.name)) ||
        JSON.stringify(file) !== JSON.stringify(before.get(file.name)),
    )

    phase = '检查暂存目录'

    if (staged) {
      const info = await lstat(stage)

      if (
        !info.isDirectory() ||
        info.dev !== staged.identity.dev ||
        info.ino !== staged.identity.ino ||
        (await realpath(stage)) !== stage
      ) {
        throw new Error('暂存目录已变化')
      }

      copyInfo = info

      const pendingNames = new Set(pending.map((file) => file.name))

      for (const file of [...staged.files].reverse()) {
        if (after.has(file.name) && !pendingNames.has(file.name)) {
          continue
        }

        phase = '更新暂存数据 ' + file.name
        const path = join(stage, file.name)

        if (file.directory) {
          await rmdir(path)
        } else {
          await rm(path, { force: true, maxRetries: 2 })
        }
      }
    } else {
      await mkdir(stage, { mode: 0o700 })

      copyInfo = await lstat(stage)

      await privateWindowsDirectory(current, stage)
    }

    phase = '检查目标磁盘空间'
    const required = pending.reduce((sum, file) => sum + file.size, reserve)

    if ((await capacity(parent)).free < required) {
      throw new Error('目标磁盘空间不足，已保留原目录')
    }

    for (const file of pending) {
      phase = '复制并校验 ' + file.name

      await copyEntry(plan, stage, file)
    }

    phase = '更新 Codex 历史路径'
    const previousRoots = [
      ...new Set([current, source, ...(pointer?.previous ?? [])]),
    ]
    const historyHomes = new Set(
      files
        .filter(
          (file) =>
            file.directory &&
            new RegExp('^(sessions|archived_sessions)$').test(
              basename(file.name),
            ),
        )
        .map((file) => dirname(file.name)),
    )

    for (const file of files) {
      if (
        !file.directory &&
        file.link === undefined &&
        historyHomes.has(dirname(file.name)) &&
        codexStateFilename.test(basename(file.name))
      ) {
        await rebaseCodexHistoryPaths(
          join(stage, file.name),
          stage,
          target,
          previousRoots,
        )
      }
    }

    // Publish the verified copy even if another process later writes to the retained directory.
    phase = '切换数据目录'

    const result = {
      id,
      status: 'completed',
      target,
      retained: current,
      retainedIdentity: { dev: currentInfo.dev, ino: currentInfo.ino },
      message: '迁移已完成，原资料已保留在原路径',
    }

    await writeFile(
      join(stage, privateConfigMigrationMarker),
      JSON.stringify({ id, source, target }),
      { mode: 0o600 },
    )

    await writeFile(join(stage, statusFilename), JSON.stringify(result), {
      mode: 0o600,
    })

    await writeFile(
      nextLocation,
      JSON.stringify({
        id,
        target,
        previous: [...new Set([current, ...(pointer?.previous ?? [])])].filter(
          (path) => relative(path, target),
        ),
      }),
      { mode: 0o600, flag: 'wx' },
    )

    await verifyTarget(target, targetIdentity)

    if (targetIdentity) {
      await rename(target, reservation)

      reserved = true

      await verifyTarget(reservation, targetIdentity)

      await verifyTarget(target, undefined)
    }

    await rename(stage, target)

    copiedPath = target

    phase = '保存新数据目录指向'

    await rename(nextLocation, locationFile)

    switched = true

    if (reserved) {
      await rmdir(reservation).catch(() => {})
    }

    return result
  } catch (cause) {
    if (!switched && (copyInfo || staged)) {
      await removeTree(copiedPath, parent, copyInfo ?? staged.identity).catch(
        () => {},
      )
    }

    if (reserved && !switched && !(await optionalStat(target))) {
      await rename(reservation, target).catch(() => {})
    }

    return recordStorageMigrationFailure(plan, phase, cause)
  } finally {
    if (locationLocked) {
      await rm(nextLocation, { force: true }).catch(() => {})

      await unlink(lockFile).catch(() => {})
    }
  }
}

/** Check the retained copy before shutting down the agent or deleting files.
 * @param id Migration identifier displayed with the retained path.
 * @param source Stable CodeR configuration path.
 */
export async function prepareStorageBackupDeletion(
  id,
  source = privateConfigAnchor(),
) {
  const { current, last } = await storageStatus(source)
  const pointer = privateConfigLocation(source)

  if (
    typeof id !== 'string' ||
    !new RegExp('^[a-f0-9-]{36}$', 'i').test(id) ||
    last?.id !== id ||
    last.status !== 'completed' ||
    last.target !== current ||
    !last.retainedIdentity ||
    !last.retained ||
    !isAbsolute(last.retained) ||
    within(current, last.retained) ||
    within(last.retained, current) ||
    (relative(last.retained, source) && within(last.retained, source))
  ) {
    throw new Error('旧目录记录已变化，请重新核对路径')
  }

  const sourceParent = await realpath(dirname(source))

  if (
    (pointer?.id !== id || pointer.previous[0] !== last.retained) &&
    last.retained !== join(sourceParent, '.coder-backup-' + id)
  ) {
    const marker = await readFile(
      join(last.retained, privateConfigMigrationMarker),
      'utf8',
    )
      .then(JSON.parse)
      .catch(() => null)

    if (marker?.source !== source || marker.target !== last.retained) {
      throw new Error('旧目录需手动删除，请核对显示的路径')
    }
  }

  const retainedInfo = await optionalStat(last.retained)

  if (!retainedInfo && !(await optionalStat(dirname(last.retained)))) {
    throw new Error('找不到原资料所在的磁盘或父目录，请确认磁盘已连接')
  }

  if (
    retainedInfo &&
    (!retainedInfo.isDirectory() ||
      retainedInfo.dev !== last.retainedIdentity.dev ||
      retainedInfo.ino !== last.retainedIdentity.ino ||
      (await realpath(last.retained)) !== last.retained)
  ) {
    throw new Error('原资料路径或目录身份已变化，请重新核对')
  }

  return {
    id,
    source,
    current,
    retained: last.retained,
    identity: last.retainedIdentity,
    operationId: randomUUID(),
  }
}

/** Delete the confirmed inactive copy after the old agent has exited.
 * @param plan Previously checked backup path, identity and operation identifier.
 * @param releaseFiles Optional preparation for services still using the old copy.
 */
export async function deleteMigrationBackup(plan, releaseFiles) {
  const { id, source, retained, current, identity, operationId } = plan
  const latest = await prepareStorageBackupDeletion(id, source)

  if (
    latest.retained !== retained ||
    latest.current !== current ||
    latest.identity.dev !== identity.dev ||
    latest.identity.ino !== identity.ino
  ) {
    throw new Error('旧目录记录已变化，请重新核对路径')
  }

  await releaseFiles?.(retained)

  await removeTree(retained, dirname(retained), identity)

  const pointer = privateConfigLocation(source)

  if (pointer?.id === id && (await optionalStat(source))?.isSymbolicLink()) {
    const linkedTarget = resolve(dirname(source), await readlink(source))

    if (!relative(linkedTarget, retained)) {
      await unlink(source)
    }
  }

  await record(current, {
    id,
    status: 'completed',
    target: current,
    message: '迁移已完成，原资料已删除',
    deletion: { id: operationId, status: 'completed' },
  })
}

/** Retain the backup record and report an error after reconnection.
 * @param plan Confirmed backup deletion plan.
 * @param cause Shutdown or deletion failure.
 */
export async function recordBackupDeletionFailure(plan, cause) {
  const { current, last } = await storageStatus(plan.source)

  if (
    current === plan.current &&
    last?.id === plan.id &&
    last.retained === plan.retained
  ) {
    await record(current, {
      ...last,
      deletion: {
        id: plan.operationId,
        status: 'failed',
        message: '删除原资料失败：' + (cause?.message || String(cause)),
      },
    })
  }
}
