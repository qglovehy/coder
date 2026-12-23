import { computed, ref } from 'vue'
import { usePreferencesStore } from '../store/preferences'
import { recordActivity } from '../services/activityLog'
import {
  normalizeThemeMode,
  normalizeThemeColor,
  resolveTheme,
  themeValue,
  themeAccent,
  type ThemeColor,
  type ThemeMode,
  type ThemeName,
  type ThemeToken,
} from '../services/theme'

const systemTheme = ref<ThemeName>('dark')

/** 提供所有页面共用的主题入口，仅用户模式持久化，系统变化不写入磁盘。 */
export function useTheme() {
  const preferences = usePreferencesStore()
  const mode = computed(() => normalizeThemeMode(preferences.themeMode))
  const name = computed(() => resolveTheme(mode.value, systemTheme.value))
  const color = computed(() => normalizeThemeColor(preferences.themeColor))
  const className = computed(() => 'theme-' + name.value)
  const style = computed(() =>
    color.value === 'default'
      ? {}
      : {
          '--control-accent': themeAccent(name.value, color.value),
        },
  )

  /** 保存用户模式，系统跟随可随时切回手动主题。
   * @param value 用户选择的暗色、浅色或系统模式。
   */
  function setMode(value: ThemeMode) {
    preferences.themeMode = normalizeThemeMode(value)

    recordActivity('ui.settings_saved', {
      setting: 'theme',
      value: preferences.themeMode,
    })
  }

  /** 即时应用并保存主题颜色。
   * @param value 调色板中定义的主题颜色。
   */
  function setColor(value: ThemeColor) {
    preferences.themeColor = normalizeThemeColor(value)
  }

  /** 更新设备主题，忽略不支持的系统值。
   * @param value 系统事件或初始化读取的主题。
   */
  function updateSystemTheme(value: unknown) {
    if (value === 'dark' || value === 'light') {
      systemTheme.value = value
    }
  }

  /** 获取原生控件所需的实际颜色；模板调用仍可响应主题变化。
   * @param token 统一主题变量的名称。
   */
  function value(token: ThemeToken) {
    return token === '--control-accent'
      ? themeAccent(name.value, color.value)
      : themeValue(name.value, token)
  }

  return {
    mode,
    name,
    color,
    style,
    className,
    setMode,
    setColor,
    updateSystemTheme,
    value,
  }
}
