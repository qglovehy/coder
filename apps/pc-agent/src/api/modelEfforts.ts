import type { RemoteModel } from '@coder/protocol/remote'

/** 仅按真实模型名匹配 MiniMax M4，兼容网关的组织名前缀。
 * @param model 接入配置或目录中的模型 ID。
 */
export function miniMaxEfforts(model: string) {
  if (new RegExp('^(?:[^/]+\\/)*MiniMax-M4$', 'i').test(model)) {
    return {
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'medium',
    }
  }
}

/** 为指定模型补齐 CLI 未提供的目录信息，保留已知能力。
 * @param id 独立 API 接入指定的模型 ID。
 * @param models 接入返回的模型目录。
 */
export function configuredApiModel(
  id: string,
  models: RemoteModel[],
): RemoteModel {
  return {
    id,
    name: id,
    efforts: [],
    defaultEffort: '',
    ...models.find((model) => model.id === id),
    ...miniMaxEfforts(id),
    isDefault: true,
  }
}
