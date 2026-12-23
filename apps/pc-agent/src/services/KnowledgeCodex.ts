import {
  codexReadOnlyArguments,
  runCodex,
  type CodexAccount,
} from './CodexExec'

export type KnowledgeCodexAccount = CodexAccount

const exitError = 'Codex 模型请求失败，请检查账号登录、模型额度或网络后重试'

/** 使用选定的 Codex 账号处理知识库等只读文本任务。
 * @param provider 已选 Codex 账号。
 * @param model 该账号的模型名称。
 * @param instruction CodeR 定义的分析规则。
 * @param input 用户选定的资料。
 * @param environment 电脑代理的环境。
 * @param effort 用户所选思考强度。
 * @param signal 取消信号。
 * @param images 已校验的图片。
 */
export async function completeWithKnowledgeCodex(
  provider: KnowledgeCodexAccount,
  model: string,
  instruction: string,
  input: string,
  environment = process.env,
  effort?: string,
  signal?: AbortSignal,
  images: { mime: string; data: string }[] = [],
) {
  return runCodex(
    { provider, model, environment, effort, signal, images },
    {
      timeout: 180_000,
      timeoutError: 'Codex 模型响应超时，请降低思考强度或稍后重试',
      exitError,
      prepare: () => ({
        prompt: instruction + '\n\n以下是待分析资料和用户输入：\n' + input,
        args: codexReadOnlyArguments,
        finish: (output) => {
          if (!output) {
            throw new Error(exitError)
          }

          return output
        },
      }),
    },
  )
}
