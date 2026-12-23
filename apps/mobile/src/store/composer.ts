import { defineStore } from 'pinia'
import {
  readComposerArchive,
  writeComposerArchive,
  type ComposerArchive,
} from '@/services/composerDrafts'
import { usePersistenceStore } from './persistence'

/** 文本草稿与队列元数据的唯一存档状态，附件正文继续使用文件存储。 */
export const useComposerStore = defineStore('composer', {
  state: () => ({
    archive: { version: 1, drafts: {}, queue: [] } as ComposerArchive,
  }),
  actions: {
    /** 读取并校验存档，失败时保留旧状态与磁盘原文。 */
    load() {
      try {
        const archive = readComposerArchive()

        this.archive = archive

        usePersistenceStore().report('composer', '')

        return archive
      } catch (cause) {
        usePersistenceStore().report(
          'composer',
          '本地草稿读取失败，原始存档已保留',
        )

        throw cause
      }
    },
    /** 写盘确认成功后才更新共享存档，避免失败后提前删除附件。
     * @param archive 完整的可序列化草稿及队列快照。
     */
    save(archive: ComposerArchive) {
      try {
        writeComposerArchive(archive)

        this.archive = archive

        usePersistenceStore().report('composer', '')
      } catch (cause) {
        usePersistenceStore().report(
          'composer',
          '草稿暂未保存，请检查设备存储空间后重试',
        )

        throw cause
      }
    },
  },
})
