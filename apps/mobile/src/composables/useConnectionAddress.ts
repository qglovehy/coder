import { computed, ref } from 'vue'
import { usePreferencesStore } from '../store/preferences'

/** 为两种连接分别保留用户地址，首次使用不推导或提供服务器地址。 */
export function useConnectionAddress() {
  const preferences = usePreferencesStore()
  const saved = preferences.agentUrl
  const configuredRelay = preferences.connectionAddresses.relay
  const isRelay = Boolean(
    saved &&
    (saved === configuredRelay || new RegExp('\\/ws\\/[a-zA-Z0-9_-]+\\/?$').test(saved)),
  )
  const mode = ref<'local' | 'relay'>(isRelay ? 'relay' : 'local')
  const initialLocal =
    preferences.connectionAddresses.local || (!isRelay ? saved : '')
  const url = ref(saved || initialLocal)
  const switchingLabel = computed(() =>
    mode.value === 'relay' ? '使用局域网地址' : '使用公网中转地址',
  )

  /** 保存当前连接方式的地址，仍由同一个 Pinia 持久化插件写入。 */
  function rememberAddress() {
    if (url.value.trim()) {
      mode.value = new RegExp('\\/ws\\/[a-zA-Z0-9_-]+\\/?$').test(url.value.trim())
        ? 'relay'
        : 'local'
    }

    preferences.connectionAddresses[mode.value] = url.value.trim()
  }

  /** 往返切换公网与局域网，优先恢复此前填写的地址。 */
  function switchAddress() {
    rememberAddress()

    mode.value = mode.value === 'local' ? 'relay' : 'local'

    url.value = preferences.connectionAddresses[mode.value] || ''
  }

  /** 选择已保存的地址，同时同步局域网或中转模式。
   * @param address 历史记录中的连接地址。
   */
  function selectAddress(address: string) {
    url.value = address

    mode.value = new RegExp('\\/ws\\/[a-zA-Z0-9_-]+\\/?$').test(address) ? 'relay' : 'local'
  }

  return { url, switchingLabel, rememberAddress, switchAddress, selectAddress }
}
