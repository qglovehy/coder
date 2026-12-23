import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'

export const codexStateFilename = new RegExp('^state_\\d+\\.sqlite$')

/** 找出同一 Codex 数据目录内、已经复制的历史文件。
 * @param path SQLite 中保存的原始绝对路径。
 * @param homes Codex 数据目录及其迁移前的绝对路径。
 * @param copiedHome 存放已复制文件的目录，迁移中指向暂存目录。
 */
function copiedRollout(path, homes, copiedHome) {
  if (typeof path !== 'string' || !isAbsolute(path)) {
    return undefined
  }

  if (process.platform === 'win32') {
    path = path
      .replace(new RegExp('^\\\\\\\\\\?\\\\UNC\\\\', 'i'), '\\\\')
      .replace(new RegExp('^\\\\\\\\\\?\\\\(?=[a-z]:)', 'i'), '')
  }

  for (const home of homes) {
    const part = relative(home, path)

    if (
      !new RegExp('^(sessions|archived_sessions)[\\\\/]', 'i').test(part) ||
      !new RegExp('^rollout-.*\\.jsonl(?:\\.zst)?$', 'i').test(basename(part))
    ) {
      continue
    }

    const copy = join(copiedHome, part)

    try {
      if (lstatSync(copy).isFile() && !relative(copy, realpathSync(copy))) {
        return part
      }
    } catch (cause) {
      if (cause.code !== 'ENOENT') {
        throw cause
      }
    }
  }

  return undefined
}

/** 在单个事务中更新 Codex 索引的文件路径，保留会话 ID、历史内容及分页位置。
 * @param databasePath 暂存或已迁移目录里的 Codex 状态库。
 * @param copiedRoot 暂存或已迁移的数据根目录。
 * @param targetRoot Codex 启动后使用的数据根目录。
 * @param previousRoots 已知的旧数据根目录。
 */
export async function rebaseCodexHistoryPaths(
  databasePath,
  copiedRoot,
  targetRoot,
  previousRoots,
) {
  const copiedHome = dirname(databasePath)
  const part = relative(copiedRoot, copiedHome)
  const homes = previousRoots.map((root) => join(root, part))
  const targetHome = join(targetRoot, part)
  const { DatabaseSync } = await import('node:sqlite').catch((cause) => {
    if (cause.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') {
      throw cause
    }

    throw new Error('修正 Codex 历史路径需要 Node.js 22.13 或更新版本', {
      cause,
    })
  })
  const database = new DatabaseSync(databasePath)

  try {
    database.exec('PRAGMA busy_timeout = 3000; PRAGMA trusted_schema = OFF')
    const columns = database.prepare('PRAGMA table_info(threads)').all()
    const columnNames = new Set(columns.map((column) => column.name))

    if (!columnNames.has('id') || !columnNames.has('rollout_path')) {
      return
    }

    database.exec('BEGIN IMMEDIATE')
    const rows = database.prepare('SELECT id, rollout_path FROM threads').all()
    const update = database.prepare(
      'UPDATE threads SET rollout_path = ? WHERE id = ? AND rollout_path = ?',
    )

    for (const { id, rollout_path: oldPath } of rows) {
      const rollout = copiedRollout(oldPath, homes, copiedHome)

      if (rollout) {
        const newPath = join(targetHome, rollout)

        if (newPath !== oldPath) {
          update.run(newPath, id, oldPath)
        }
      }
    }

    database.exec('COMMIT')
  } finally {
    // Closing also rolls back an unfinished transaction if any update failed.
    database.close()
  }
}
