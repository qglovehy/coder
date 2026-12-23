import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const nativeSessionId = new RegExp(
  '^[a-f\\d]{8}-[a-f\\d]{4}-[a-f\\d]{4}-[a-f\\d]{4}-[a-f\\d]{12}$',
  'i',
)
export interface NativeSession {
  id: string
  directory: string
  entry: Record<string, unknown>
}

/** Read the native index from one isolated conversation home, never following directory links.
 * @param home Dedicated HOME owned by a single remote conversation.
 */
export function nativeSessions(home: string): NativeSession[] {
  const root = join(home, '.deepcode/projects')

  if (!existsSync(root)) {
    return []
  }

  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .flatMap((project) => {
      const directory = join(root, project.name)
      const file = join(directory, 'sessions-index.json')

      if (!existsSync(file)) {
        return []
      }

      if (statSync(file).size > 16 * 1024 * 1024) {
        throw new Error('Deep Code 会话索引过大，请在电脑检查历史文件')
      }

      const index = JSON.parse(readFileSync(file, 'utf8'))

      if (
        !Array.isArray(index.entries) ||
        index.entries.some(
          (entry: Record<string, unknown>) =>
            !entry ||
            typeof entry.id !== 'string' ||
            !nativeSessionId.test(entry.id),
        )
      ) {
        throw new Error('Deep Code 原生会话索引格式无效')
      }

      return index.entries.map((entry: Record<string, unknown>) => ({
        id: String(entry.id),
        directory,
        entry,
      }))
    })
}

/** Read only complete JSONL messages from the native CLI's own conversation file.
 * @param session Validated native session identity and directory.
 */
export function nativeMessages(
  session: NativeSession,
): Record<string, unknown>[] {
  const file = join(session.directory, session.id + '.jsonl')

  if (!existsSync(file)) {
    return []
  }

  if (statSync(file).size > 64 * 1024 * 1024) {
    throw new Error('Deep Code 会话记录过大，请在电脑检查历史文件')
  }

  const text = readFileSync(file, 'utf8')

  return text
    .slice(0, text.lastIndexOf('\n') + 1)
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}
