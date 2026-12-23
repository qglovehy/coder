import { effortLabels } from '../dictionaries/efforts'

/** 展示模型思考强度的中文简称。
 * @param value 服务提供的思考强度标识。
 */
export function effortLabel(value: string) {
  return effortLabels[value] || value
}

/** 格式化上下文 token 数，不把未知值伪造为零。
 * @param value 服务提供的实际 token 数。
 */
export function formatTokens(value: number) {
  return value >= 1000
    ? (value / 1000).toFixed(1).replace(new RegExp('\\.0$'), '') + 'k'
    : String(value)
}
