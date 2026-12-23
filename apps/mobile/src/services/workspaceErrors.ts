import { isUsageLimitError } from './usageLimitError'
import type { RemoteCliAuthentication } from '../types/protocol'

const codexExitNotice = new RegExp(
  '^(?:Codex 进程已退出(?:，请重启电脑代理|：(?:-?\\d+|null))?|Codex 未运行，请重启电脑代理|电脑上的 Codex 已退出，请重启电脑代理)$',
)
const cliInitializingNotice = new RegExp(
  '^(?:Codex|Deep Code|Grok) CLI 正在初始化$',
)
const cliReadinessNotice = new RegExp(
  '^(?:请(?:先)?登录 (?:Codex|Grok)|(?:Codex|Deep Code|Grok) CLI (?:正在初始化|未就绪)(?:[，：].*)?)$',
)

export const codexRoutingNetworkHint =
  '无法连接 Codex 工作区。请检查电脑端网络和代理。'

/** 识别 Codex 工作区路由请求失败或超时。
 * @param error CLI 返回的原始错误。
 */
export function isCodexRoutingError(error: string) {
  return new RegExp(
    '\\bworkspace routing discovery (?:failed|timed out)\\b',
    'i',
  ).test(error)
}

/** 识别 Codex 子进程退出，供连接入口显示代理重启操作。
 * @param error 当前接入返回的错误。
 */
export function isCodexExitError(error: string) {
  return codexExitNotice.test(error.trim())
}

/** 识别后台快照与会话修改冲突的瞬时忙碌状态，真实业务错误不归入此类。
 * @param error 代理返回的原始错误。
 */
export function isWorkspaceBusyError(error: string) {
  return error.trim() === '会话正在处理，请稍后重试'
}

/** 识别应交给接入状态和登录引导处理的提示，保留具体业务失败。
 * @param error 当前接入返回的原始错误。
 */
export function isCliReadinessError(error: string) {
  return cliReadinessNotice.test(error.trim())
}

/** 过滤工作区不需要重复展示的通知，原始错误仍用于连接设置和任务状态。
 * @param error 会话或连接保存的原始错误。
 * @param authentication 当前接入的登录状态，登录页已展示的原因不再重复提示。
 */
export function workspaceErrorText(
  error: string,
  authentication?: RemoteCliAuthentication | null,
) {
  if (new RegExp('selected model is at capacity', 'i').test(error)) {
    return '当前模型繁忙，请切换模型或稍后重新发送。'
  }
  const routingError = isCodexRoutingError(error)
  const handledByLogin =
    authentication &&
    authentication.state !== 'authenticated' &&
    (isCliReadinessError(error) ||
      (authentication.message &&
        (error.trim() === authentication.message.trim() ||
          (routingError &&
            authentication.message.startsWith(codexRoutingNetworkHint)))))

  return handledByLogin ||
    cliInitializingNotice.test(error.trim()) ||
    isWorkspaceBusyError(error) ||
    isUsageLimitError(error) ||
    isCodexExitError(error)
    ? ''
    : routingError
      ? codexRoutingNetworkHint + '恢复后请重试。'
      : error === '任务不属于当前执行会话'
        ? '当前任务已变化，请回到原会话后重试。'
        : error
}
