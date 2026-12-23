import { openCliDesktopLogin } from '../services/CliDesktopLogin'

/** 打开桌面的 Claude 登录终端。 */
export function openClaudeDesktopLogin() {
  return openCliDesktopLogin('claude')
}
