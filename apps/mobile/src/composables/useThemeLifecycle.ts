import { onMounted, onBeforeUnmount, watch } from 'vue'
import { onShow } from '@dcloudio/uni-app'
import { useTheme } from './useTheme'
import {
  applyPlatformTheme,
  observeSystemTheme,
  readSystemTheme,
} from '../services/themePlatform'

/** 在页面挂载期间同步主题，回到前台重新读取系统值，卸载时释放监听。 */
export function useThemeLifecycle() {
  const theme = useTheme()
  let mounted = false
  let stopObserving = () => undefined as void

  /** 同步当前设备主题及原生宿主，挂载前仅更新响应式页面配色。 */
  function synchronize() {
    theme.updateSystemTheme(readSystemTheme())

    if (mounted) {
      applyPlatformTheme(theme.name.value, theme.mode.value)
    }
  }

  synchronize()

  watch([theme.name, theme.mode], () => {
    if (mounted) {
      applyPlatformTheme(theme.name.value, theme.mode.value)
    }
  })

  onMounted(() => {
    mounted = true

    stopObserving = observeSystemTheme(theme.updateSystemTheme)

    synchronize()
  })

  onShow(synchronize)

  onBeforeUnmount(() => {
    mounted = false

    stopObserving()
  })

  return theme
}
