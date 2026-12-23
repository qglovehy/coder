/** 识别因模型额度或限流而明确拒绝的请求。
 * @param error 任务或队列记录的错误提示。
 */
export function isModelLimit(error: string) {
  return new RegExp(
    'quota|rate.?limit|usage.?limit|额度|限额|余额|insufficient|429|resource.?exhausted',
    'i',
  ).test(error)
}
