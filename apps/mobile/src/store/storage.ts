/** 所有跨端 Store 共用的文本存储接口，H5 由 uni-app 映射到 localStorage。 */
export interface StoreStorage {
  read: (key: string) => string
  write: (key: string, value: string) => void
}

export const STORE_STORAGE_KEYS = {
  preferences: 'coder:preferences:v1',
  composer: 'coder:composer-drafts:v1',
  appLock: 'coder:app-lock:v1',
  projectLists: 'coder:project-lists:v1',
} as const

export const storeStorage: StoreStorage = {
  /** 读取已有文本，保留历史存储键。
   * @param key 本机配置键。
   */
  read(key) {
    return String(uni.getStorageSync(key) || '')
  },
  /** 同步写入本机存储，失败交给业务层明确报告。
   * @param key 本机配置键。
   * @param value 序列化后的文本。
   */
  write(key, value) {
    uni.setStorageSync(key, value)
  },
}

/** 为结构化存档提供统一序列化入口；校验失败不覆盖原始数据。
 * @param key 稳定的历史存储键。
 * @param decode 业务结构校验与兼容迁移。
 * @param empty 空存储时的独立初始值。
 * @param storage 跨端存储实现，可注入隔离测试存储。
 */
export function createJsonStorage<T>(
  key: string,
  decode: (value: unknown) => T,
  empty: () => T,
  storage: StoreStorage = storeStorage,
) {
  return {
    /** 读取并校验完整存档。 */
    read() {
      const raw = storage.read(key)

      return raw ? decode(JSON.parse(raw)) : empty()
    },
    /** 校验成功后再同步提交，不能把未确认的写入报告为成功。
     * @param value 待保存的业务快照。
     */
    write(value: T) {
      storage.write(key, JSON.stringify(decode(value)))
    },
  }
}
