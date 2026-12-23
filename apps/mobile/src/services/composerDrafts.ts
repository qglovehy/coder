import type { DraftFileMetadata } from './draftFiles'
import type { RemoteAttachment } from '../types/protocol'
import { isCliProvider, type CliProvider } from './cliProfiles'
import { readSetting, writeSetting } from './platform'
import {
  createJsonStorage,
  STORE_STORAGE_KEYS,
  storeStorage,
} from '../store/storage'

export interface StoredPrompt {
  id: string
  context: string
  text: string
  attachments: DraftFileMetadata[]
  model: string
  effort: string
  fast?: boolean
  provider?: CliProvider
  status: 'pending' | 'sending' | 'error'
  error: string
  afterCompaction?: 'queue' | 'steer'
  movingToNewThread?: boolean
}
export interface StoredComposer {
  text: string
  attachments: DraftFileMetadata[]
}
export interface ComposerArchive {
  version: 1
  drafts: Record<string, StoredComposer>
  queue: StoredPrompt[]
  remoteQueue?: (StoredPrompt & { remoteAttachments: RemoteAttachment[] })[]
}
const storageKey = STORE_STORAGE_KEYS.composer

/** 生成电脑、项目、会话隔离的本地草稿标识。
 * @param agent 电脑连接地址。
 * @param project 项目标识，新聊天也归属于该项目。
 * @param thread 会话标识，为空表示尚未创建会话。
 */
export function composerContext(agent: string, project: string, thread = '') {
  return JSON.stringify([agent.trim(), project, thread])
}

/** 检查存储中的附件只有元数据和文件引用。
 * @param value 本地存储解析后的附件。
 */
function validFile(value: DraftFileMetadata): boolean {
  return Boolean(
    value &&
    typeof value.key === 'string' &&
    typeof value.name === 'string' &&
    typeof value.mime === 'string' &&
    Number.isSafeInteger(value.size) &&
    value.size >= 0 &&
    (!value.reference ||
      (['app', 'h5', 'mp'].includes(value.reference.kind) &&
        typeof value.reference.id === 'string')),
  )
}

/** 检查输入框存档结构，不静默丢弃损坏的条目。
 * @param value 本地输入框存档。
 */
function validComposer(value: StoredComposer): boolean {
  return Boolean(
    value &&
    typeof value.text === 'string' &&
    Array.isArray(value.attachments) &&
    value.attachments.every(validFile),
  )
}

/** 校验待执行引导的文本、文件引用和会话隔离信息。
 * @param entry 本地存档中的引导条目。
 */
function validPrompt(entry: StoredPrompt): boolean {
  return Boolean(
    validComposer(entry) &&
    typeof entry.id === 'string' &&
    typeof entry.context === 'string' &&
    typeof entry.model === 'string' &&
    typeof entry.effort === 'string' &&
    (entry.provider === undefined || isCliProvider(entry.provider)) &&
    typeof entry.error === 'string' &&
    (entry.afterCompaction === undefined ||
      ['queue', 'steer'].includes(entry.afterCompaction)) &&
    ['pending', 'sending', 'error'].includes(entry.status),
  )
}

/** 校验全部会话草稿，损坏时由调用方报告且保留原始存档。
 * @param input 从统一存储解析的未知数据。
 */
export function decodeComposerArchive(input: unknown): ComposerArchive {
  const value = input as ComposerArchive

  if (
    !value ||
    value.version !== 1 ||
    !value.drafts ||
    typeof value.drafts !== 'object' ||
    Array.isArray(value.drafts) ||
    !Object.values(value.drafts).every(validComposer) ||
    !Array.isArray(value.queue) ||
    !value.queue.every(validPrompt) ||
    (value.remoteQueue !== undefined &&
      (!Array.isArray(value.remoteQueue) ||
        !value.remoteQueue.every(
          (entry) =>
            validPrompt(entry) &&
            Array.isArray(entry.remoteAttachments) &&
            entry.remoteAttachments.length === entry.attachments.length &&
            entry.remoteAttachments.every(
              (file) =>
                file &&
                typeof file.id === 'string' &&
                typeof file.name === 'string' &&
                typeof file.mime === 'string' &&
                Number.isSafeInteger(file.size) &&
                file.size > 0 &&
                ['image', 'file'].includes(file.kind),
            ),
        )))
  ) {
    throw new Error('本地草稿存档损坏，已保留原始数据，请检查存储')
  }

  return value
}

/** 从统一存储读取完整草稿，保留旧键名及跨端文件引用。
 * @param read 可注入的文本存储读取函数。
 */
export function readComposerArchive(read = readSetting): ComposerArchive {
  return createJsonStorage(
    storageKey,
    decodeComposerArchive,
    (): ComposerArchive => ({ version: 1, drafts: {}, queue: [] }),
    { read, write: storeStorage.write },
  ).read()
}

/** 同步提交文本和文件引用，附件二进制不进入配置存储。
 * @param value 全部会话草稿快照。
 * @param write 可注入的同步存储函数。
 */
export function writeComposerArchive(
  value: ComposerArchive,
  write = writeSetting,
) {
  createJsonStorage(
    storageKey,
    decodeComposerArchive,
    (): ComposerArchive => ({ version: 1, drafts: {}, queue: [] }),
    { read: storeStorage.read, write },
  ).write(value)
}
