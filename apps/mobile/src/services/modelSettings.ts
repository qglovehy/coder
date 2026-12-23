import type { RemoteModel } from '../types/protocol'
import { effortLabels } from '../dictionaries/efforts'
import {
  isApiProvider,
  isCodexProvider,
  type CliProvider,
} from '@coder/protocol/apiConnections'

export const DEFAULT_MODEL = 'gpt-6.1-sol'
export const DEFAULT_EFFORT = 'high'

/** 显式选择 GPT 模型时优先使用高档位，其他模型沿用原有选择策略。
 * @param model 用户选中的真实模型及其能力。
 */
export function modelSelectionEffort(model?: RemoteModel) {
  if (
    model &&
    (new RegExp('^gpt(?:[-\\s]|$)', 'i').test(model.id) ||
      new RegExp('^gpt(?:[-\\s]|$)', 'i').test(model.name)) &&
    model.efforts.includes('high')
  ) {
    return 'high'
  }

  return undefined
}

/** 从真实目录获取默认模型，内置 Codex 和支持高档位的 GPT API 接入统一使用高档位。
 * @param models 当前 CLI 提供的模型目录。
 * @param provider 当前 CLI，默认沿用 Codex。
 */
export function defaultModelSettings(
  models: RemoteModel[],
  provider: CliProvider = 'codex',
) {
  const selected = !isCodexProvider(provider)
    ? models.find((item) => item.isDefault) || models[0]
    : models.find(
        (item) =>
          item.id === DEFAULT_MODEL && item.efforts.includes(DEFAULT_EFFORT),
      )

  if (!selected) {
    return null
  }

  const preferredEffort = isCodexProvider(provider)
    ? DEFAULT_EFFORT
    : isApiProvider(provider)
      ? modelSelectionEffort(selected)
      : undefined

  return {
    modelId: selected.id,
    effort:
      preferredEffort ??
      (selected.defaultEffort || modelEfforts(selected)[0] || ''),
    fast: false,
    name: selected.name,
  }
}

/** 按从低到高排列模型真实支持的强度。
 * @param model CLI 返回的模型元数据。
 */
export function modelEfforts(model?: RemoteModel) {
  const order = Object.keys(effortLabels)

  return [...new Set(model?.efforts || [])].sort((left, right) => {
    const leftIndex = order.indexOf(left)
    const rightIndex = order.indexOf(right)

    return (
      (leftIndex < 0 ? order.length : leftIndex) -
      (rightIndex < 0 ? order.length : rightIndex)
    )
  })
}

/** 根据真实目录修正失效偏好，优先使用指定的默认模型。
 * @param models 当前账号提供的模型目录。
 * @param id 用户此前选择的模型。
 * @param effort 用户此前选择的强度。
 * @param fast 是否请求 Fast 模式。
 */
export function resolveModelSettings(
  models: RemoteModel[],
  id: string,
  effort: string,
  fast: boolean,
) {
  const selected =
    models.find((item) => item.id === id) ||
    models.find((item) => item.id === DEFAULT_MODEL) ||
    models.find((item) => item.isDefault) ||
    models[0]
  const efforts = modelEfforts(selected)

  return {
    model: selected?.id || '',
    effort: efforts.includes(effort)
      ? effort
      : efforts.includes(DEFAULT_EFFORT)
        ? DEFAULT_EFFORT
        : efforts.includes(selected?.defaultEffort || '')
          ? selected!.defaultEffort
          : efforts[0] || '',
    fast: fast && Boolean(selected?.fastServiceTier),
  }
}
