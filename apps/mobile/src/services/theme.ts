import palette from '../styles/theme-palette.json'

export type ThemeName = 'dark' | 'light'
export type ThemeMode = ThemeName | 'system'
export type ThemeToken = keyof typeof palette.dark
export const DEFAULT_THEME: ThemeMode = 'dark'
export const THEME_COLOR_OPTIONS = [
  { value: 'default', label: '默认蓝' },
  { value: 'teal', label: '青绿' },
  { value: 'violet', label: '紫色' },
  { value: 'amber', label: '琥珀' },
  { value: 'coral', label: '珊瑚橙' },
  { value: 'rose', label: '玫瑰粉' },
  { value: 'olive', label: '橄榄绿' },
  { value: 'slate', label: '雾蓝灰' },
] as const
export type ThemeColor = (typeof THEME_COLOR_OPTIONS)[number]['value']

/** 只接受调色板定义的颜色主题。
 * @param value 设置或历史配置中的主题颜色。
 */
export function normalizeThemeColor(value: unknown): ThemeColor {
  return (
    THEME_COLOR_OPTIONS.find((color) => color.value === value)?.value ??
    'default'
  )
}

/** 根据颜色主题返回与当前明暗模式配套的强调色。
 * @param name 实际明暗模式。
 * @param color 用户选择的主题颜色。
 */
export function themeAccent(name: ThemeName, color: ThemeColor) {
  return color === 'default'
    ? themeValue(name, '--control-accent')
    : palette.accents[color][name]
}

/** 校验持久化主题选项，旧配置及损坏值保持当前暗色默认。
 * @param value 存储或设置入口提供的主题模式。
 */
export function normalizeThemeMode(value: unknown): ThemeMode {
  return value === 'light' || value === 'system' ? value : DEFAULT_THEME
}

/** 将主题模式解析为实际配色，系统主题未知时使用暗色。
 * @param mode 用户选择的主题模式。
 * @param systemTheme 系统当前报告的主题。
 */
export function resolveTheme(mode: ThemeMode, systemTheme: unknown): ThemeName {
  return mode === 'system' ? (systemTheme === 'light' ? 'light' : 'dark') : mode
}

/** 为不能接收 CSS 变量的原生控件解析颜色，别名校验由 check:theme 保证。
 * @param name 当前生效的主题。
 * @param token 统一调色板中的变量名称。
 */
export function themeValue(name: ThemeName, token: ThemeToken): string {
  const value = palette[name][token]
  const alias = new RegExp('^var\\((--[\\w-]+)\\)$').exec(value)?.[1] as
    ThemeToken | undefined

  return alias ? themeValue(name, alias) : value
}
