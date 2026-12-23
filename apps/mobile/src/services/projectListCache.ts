import type { ProjectGroup } from '../store/project'
import { STORE_STORAGE_KEYS, storeStorage } from '../store/storage'

export interface ProjectListSnapshot {
  groups: ProjectGroup[]
  currentProjectId: string
}

interface CacheEntry extends ProjectListSnapshot {
  identity: string
}

/** 仅原生 APP 缓存项目目录，网页继续使用现有加载方式。 */
export function projectListCacheEnabled() {
  return (
    typeof uni !== 'undefined' &&
    ['app', 'app-plus'].includes(uni.getSystemInfoSync?.().uniPlatform || '')
  )
}

/** 为电脑、连接口令及接入生成本地分区标识，不在列表存档中复制明文口令。
 * @param values 当前电脑地址、口令和接入标识。
 */
export function projectListIdentity(...values: string[]) {
  const text = JSON.stringify(values)
  let left = 2166136261
  let right = 5381

  for (let index = 0; index < text.length; index++) {
    left = Math.imul(left ^ text.charCodeAt(index), 16777619)

    right = Math.imul(right, 33) ^ text.charCodeAt(index)
  }

  return (left >>> 0).toString(16) + ':' + (right >>> 0).toString(16)
}

/** 校验列表缓存并只保留展示字段，聊天正文、运行状态及权限以代理响应为准。
 * @param value 本地缓存或当前项目列表快照。
 */
export function normalizeProjectList(value: unknown): ProjectListSnapshot {
  const snapshot = value as ProjectListSnapshot | null

  if (!snapshot || !Array.isArray(snapshot.groups)) {
    throw new Error('项目列表缓存格式无效')
  }
  const groups = snapshot.groups.map((group): ProjectGroup => {
    if (
      !group ||
      typeof group.id !== 'string' ||
      typeof group.name !== 'string' ||
      !Array.isArray(group.threads)
    ) {
      throw new Error('项目缓存格式无效')
    }
    const threads = group.threads
      .filter((thread) => !thread.archived)
      .map((thread) => {
        if (
          !thread ||
          typeof thread.id !== 'string' ||
          thread.projectId !== group.id ||
          typeof thread.name !== 'string' ||
          !Number.isFinite(thread.updatedAt)
        ) {
          throw new Error('会话列表缓存格式无效')
        }

        return {
          id: thread.id,
          projectId: group.id,
          name: thread.name,
          updatedAt: thread.updatedAt,
          desktopAvailable: thread.desktopAvailable === true,
          turns: [],
          running: false,
        }
      })

    return {
      id: group.id,
      name: group.name,
      path: typeof group.path === 'string' ? group.path : undefined,
      threads,
      nextCursor:
        typeof group.nextCursor === 'string' ? group.nextCursor : null,
      loaded: group.loaded === true,
      collapsed: group.id === 'general-chat' || group.collapsed !== false,
      loading: false,
      error: '',
    }
  })

  return {
    groups,
    currentProjectId: groups.some(
      (group) => group.id === snapshot.currentProjectId,
    )
      ? snapshot.currentProjectId
      : groups[0]?.id || '',
  }
}

/** 读取有界的列表缓存，损坏缓存交由调用方显示存储状态。 */
function readEntries(): CacheEntry[] {
  const raw = storeStorage.read(STORE_STORAGE_KEYS.projectLists)

  if (!raw) {
    return []
  }

  if (raw.length > 2_000_000) {
    throw new Error('项目列表缓存过大')
  }
  const archive = JSON.parse(raw)

  if (archive.version !== 1 || !Array.isArray(archive.entries)) {
    throw new Error('项目列表缓存版本无效')
  }

  return archive.entries.slice(-4).map((entry: CacheEntry) => {
    if (typeof entry?.identity !== 'string') {
      throw new Error('项目列表缓存分区无效')
    }

    return { identity: entry.identity, ...normalizeProjectList(entry) }
  })
}

/** 恢复当前电脑及接入的列表，没有缓存时返回 null。
 * @param identity 当前连接的本地分区标识。
 */
export function readProjectListCache(identity: string) {
  return readEntries().find((entry) => entry.identity === identity) || null
}

/** 写入当前列表快照，最多保留四个分区并限制总大小。
 * @param identity 当前连接的本地分区标识。
 * @param snapshot 代理确认后的项目列表及当前选择。
 */
export function writeProjectListCache(
  identity: string,
  snapshot: ProjectListSnapshot,
) {
  let entries: CacheEntry[]

  try {
    entries = readEntries().filter((entry) => entry.identity !== identity)
  } catch {
    // 列表缓存可由代理重建，成功刷新后允许替换损坏缓存。
    entries = []
  }

  entries.push({ identity, ...normalizeProjectList(snapshot) })

  entries = entries.slice(-4)
  let text = JSON.stringify({ version: 1, entries })

  while (text.length > 2_000_000 && entries.length > 1) {
    entries.shift()

    text = JSON.stringify({ version: 1, entries })
  }

  if (text.length > 2_000_000) {
    throw new Error('项目列表缓存超过存储上限')
  }

  storeStorage.write(STORE_STORAGE_KEYS.projectLists, text)
}
