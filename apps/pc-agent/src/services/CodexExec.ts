import { execFile, type ChildProcess } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { quotaExhausted } from '../../../../packages/feature-catalog/src/automation'
import { resolveAgentCodexHome, resolveCodexBinary } from '../config/codex'
import {
  cleanupModelDirectory,
  createModelDirectory,
} from './KnowledgeModelDirectory'

export type CodexAccount = 'codex' | 'codex2' | 'codex3'
export interface CodexRequest {
  provider: CodexAccount
  model: string
  effort?: string
  signal?: AbortSignal
  environment?: NodeJS.ProcessEnv
  images?: { mime: string; data: string }[]
}

const disabledFeatures = [
  'apps',
  'browser_use',
  'browser_use_external',
  'code_mode',
  'computer_use',
  'goals',
  'hooks',
  'image_generation',
  'memories',
  'multi_agent',
  'multi_agent_v2',
  'plugins',
  'remote_plugin',
  'view_image',
  'worktrees',
]

interface CodexSession<T> {
  prompt: string
  args: string[]
  finish: (output: string) => T | Promise<T>
}
interface Execution<T> {
  scope?: 'assistant'
  continuation?: CodexContinuation
  timeout: number
  timeoutError: string
  exitError: string
  prepare: (
    directory: string,
    environment: NodeJS.ProcessEnv,
  ) => CodexSession<T> | Promise<CodexSession<T>>
}

/** 保存本次任务目录和已确认的 CLI 会话编号，以便续作。 */
export class CodexContinuation {
  location?: Awaited<ReturnType<typeof createModelDirectory>>
  threadId?: string
  provider?: CodexAccount
  child?: ChildProcess

  /** 完成、取消或验收失败时释放临时文件。 */
  close() {
    if (this.location) {
      cleanupModelDirectory(this.location.directory, this.child)

      this.location = undefined
    }
  }
}

/** 从 CLI JSONL 读取会话回执和错误，忽略普通回复中的标记。
 * @param stdout 原生 CLI 的标准输出。
 * @param continuation 本次执行需要跟踪的会话。
 */
function codexReceipt(stdout: string, continuation: CodexContinuation) {
  let quota = false

  for (const line of stdout.split('\n')) {
    try {
      const event = JSON.parse(line)

      if (
        event.type === 'thread.started' &&
        typeof event.thread_id === 'string' &&
        new RegExp('^[a-f0-9-]{36}$', 'i').test(event.thread_id)
      ) {
        continuation.threadId = event.thread_id
      } else if (event.type === 'error' || event.type === 'turn.failed') {
        quota ||= quotaExhausted(
          String(event.message ?? event.error?.message ?? ''),
        )
      }
    } catch {
      // 非事件行不能作为会话或额度回执。
    }
  }

  return quota
}

/** 启动独立 CLI 会话，负责账号、取消、退出和临时目录。
 * @param request 已选账号、模型、图片以及取消信号。
 * @param execution 本次操作允许的能力和交付方式。
 */
export async function runCodex<T>(
  request: CodexRequest,
  execution: Execution<T>,
) {
  request.signal?.throwIfAborted()
  const env = {
    ...(request.environment ?? process.env),
    CODER_CODEX_PROFILE: request.provider,
  } as NodeJS.ProcessEnv

  delete env.CODEX_API_KEY

  delete env.OPENAI_API_KEY

  const continuation = execution.continuation
  const location =
    continuation?.location ?? (await createModelDirectory(env, execution.scope))
  const { directory, temp } = location
  let child: ChildProcess | undefined
  let resume: string | undefined

  if (continuation) {
    continuation.location = location

    if (continuation.provider === request.provider) {
      resume = continuation.threadId
    } else {
      continuation.provider = request.provider

      continuation.threadId = undefined
    }
  }

  try {
    const session = await execution.prepare(directory, env)
    const paths = await Promise.all(
      (request.images ?? []).map(async ({ mime, data }, index) => {
        const path = join(
          directory,
          'attachment-' + index + '.' + mime.split('/')[1],
        )

        await writeFile(path, Buffer.from(data, 'base64'), { mode: 0o600 })

        return path
      }),
    )

    request.signal?.throwIfAborted()
    const timeout = AbortSignal.timeout(execution.timeout)
    const signal = request.signal
      ? AbortSignal.any([request.signal, timeout])
      : timeout
    const answer = await new Promise<string>((resolve, reject) => {
      child = execFile(
        resolveCodexBinary(env),
        [
          'exec',
          '--ignore-user-config',
          '--ignore-rules',
          continuation ? '--json' : '--ephemeral',
          '--skip-git-repo-check',
          '--color',
          'never',
          '--model=' + request.model,
          ...(request.effort
            ? [
                '--config',
                'model_reasoning_effort=' + JSON.stringify(request.effort),
              ]
            : []),
          '--config',
          'approval_policy="never"',
          '--config',
          'cli_auth_credentials_store="file"',
          '--config',
          'project_doc_max_bytes=0',
          '--config',
          'web_search="disabled"',
          ...disabledFeatures.flatMap((feature) => ['--disable', feature]),
          ...session.args,
          ...paths.flatMap((path) => ['--image', path]),
          ...(resume ? ['resume', resume] : []),
          '-',
        ],
        {
          cwd: directory,
          env: { ...env, ...temp, CODEX_HOME: resolveAgentCodexHome(env) },
          signal,
          killSignal: 'SIGKILL',
          maxBuffer: 1024 * 1024,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          const quota = continuation && codexReceipt(stdout, continuation)

          if (signal.reason?.name === 'TimeoutError') {
            reject(new Error(execution.timeoutError))
          } else if (signal.aborted) {
            reject(signal.reason)
          } else if (quota || (error && quotaExhausted(stderr || ''))) {
            reject(new Error('Codex 模型额度已用完或被限流'))
          } else if (error) {
            reject(new Error(execution.exitError))
          } else if (continuation && !continuation.threadId) {
            reject(new Error('Codex 未返回可继续的会话回执'))
          } else if (resume && continuation?.threadId !== resume) {
            reject(new Error('Codex 未返回原会话的回执，请核对任务结果'))
          } else {
            resolve(stdout.trim())
          }
        },
      )

      child.stdin?.on('error', () => {
        // CLI 提前退出时由 execFile 回调报告结果。
      })

      child.stdin?.end(session.prompt, 'utf8')
    })

    signal.throwIfAborted()

    return await session.finish(answer)
  } finally {
    if (continuation) {
      continuation.child = child
    } else {
      cleanupModelDirectory(directory, child)
    }
  }
}

export const codexReadOnlyArguments = [
  '--sandbox',
  'read-only',
  '--disable',
  'shell_tool',
  '--disable',
  'unified_exec',
  '--config',
  'mcp_servers={}',
]
