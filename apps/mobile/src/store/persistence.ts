import { defineStore, type PiniaPlugin } from 'pinia'
import { storeStorage, type StoreStorage } from './storage'

interface PersistedStoreDefinition {
  key: string
  normalize: (value: unknown) => object
  fallback?: () => object
}

/** 集中展示各 Store 的持久化错误，运行状态和聊天正文不写入本机配置。 */
export const usePersistenceStore = defineStore('persistence', {
  state: () => ({ errors: {} as Record<string, string> }),
  actions: {
    /** 更新指定存档的读写结果。
     * @param id Store 或存档名称。
     * @param message 错误信息，空串表示已保存。
     */
    report(id: string, message: string) {
      if (message) {
        this.errors[id] = message
      } else {
        delete this.errors[id]
      }
    },
  },
})

/** 只为显式登记的 Store 持久化校验后的字段，防止凭据和流式状态意外落盘。
 * @param definitions 按 Store 标识登记的存储键与结构校验。
 * @param storage 跨端存储实现，可替换为内存存储进行测试。
 */
export function createPersistedStatePlugin(
  definitions: Record<string, PersistedStoreDefinition>,
  storage: StoreStorage = storeStorage,
): PiniaPlugin {
  return ({ store, pinia }) => {
    const definition = definitions[store.$id]

    if (!definition) {
      return
    }
    const status = usePersistenceStore(pinia)
    let blocked = false

    try {
      const raw = storage.read(definition.key)
      const restored = raw
        ? definition.normalize(JSON.parse(raw))
        : definition.fallback?.()

      if (restored) {
        store.$patch((state) => Object.assign(state, restored))
      }

      status.report(store.$id, '')
    } catch {
      blocked = true

      status.report(store.$id, '本地设置读取失败，原始存档已保留')
    }

    store.$subscribe(
      (_mutation, state) => {
        if (blocked) {
          return
        }

        try {
          storage.write(
            definition.key,
            JSON.stringify(definition.normalize(state)),
          )

          status.report(store.$id, '')
        } catch {
          status.report(store.$id, '设置暂未保存，请检查设备存储空间后重试')
        }
      },
      { detached: true, flush: 'sync' },
    )
  }
}
