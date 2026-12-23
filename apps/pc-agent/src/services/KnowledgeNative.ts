import { execFile, type ChildProcess } from 'node:child_process'
import { claudeConfiguration } from '../claude/config'
import { geminiConfiguration } from '../gemini/config'
import { grokConfiguration } from '../grok/config'
import { deepcodeAccount, deepcodeConfiguration } from '../deepseek/config'
import { AcpProcess, acpObject, type RpcId } from '../acp/AcpProcess'
import { geminiDriver } from '../gemini/driver'
import { grokDriver } from '../grok/driver'
import { directApiFetch } from '../api/directFetch'
import {
  cleanupModelDirectory,
  createModelDirectory,
} from './KnowledgeModelDirectory'

/** 复用已登录 CLI 的账号，在独立临时目录完成纯文本任务。
 * @param provider 非 Codex 的内置账号。
 * @param model 真实目录中的模型名称。
 * @param instruction 应用定义的文本处理指令。
 * @param input 用户勾选的资料正文。
 * @param effort 模型目录实际支持的思考强度。
 * @param signal 任务取消信号。
 */
export async function completeWithKnowledgeNative(
  provider: string,
  model: string,
  instruction: string,
  input: string,
  effort?: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()

  const prompt =
    instruction +
    '\n只返回文本结果，不调用工具，不读取或修改电脑文件。\n\n以下为待处理资料：\n' +
    input

  if (provider === 'deepseek') {
    const account = deepcodeAccount(
      deepcodeConfiguration(process.env, '', false),
    )
    const timeout = AbortSignal.timeout(180_000)
    const response = await directApiFetch(
      account.baseUrl.replace(new RegExp('\\/$'), '') + '/chat/completions',
      {
        method: 'POST',
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + account.key,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 8192,
        }),
      },
    )

    if (!response.ok) {
      await response.body?.cancel()

      throw new Error('DeepSeek 文本请求失败，请检查账号或网络')
    }
    const result = await response.json()
    const text = result.choices?.[0]?.message?.content

    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('DeepSeek 未返回文本结果')
    }

    return text
  }
  const { directory, temp } = await createModelDirectory()
  let child: ChildProcess | undefined

  try {
    if (provider === 'claude') {
      const config = claudeConfiguration(process.env, '')

      return await new Promise<string>((resolve, reject) => {
        child = execFile(
          config.binary,
          [
            ...config.binaryArgs,
            '-p',
            '--model',
            model,
            '--output-format',
            'text',
            '--tools',
            '',
            '--strict-mcp-config',
            '--mcp-config',
            '{"mcpServers":{}}',
            '--no-session-persistence',
            ...(effort ? ['--effort', effort] : []),
          ],
          {
            cwd: directory,
            env: { ...config.environment, ...temp },
            windowsHide: true,
            timeout: 180_000,
            signal,
            maxBuffer: 2 * 1024 * 1024,
          },
          (error, stdout) => {
            if (error || !stdout.trim()) {
              reject(new Error('Claude 文本请求失败，请检查登录状态或网络'))
            } else {
              resolve(stdout.trim())
            }
          },
        )

        child.stdin?.on('error', () => {})

        child.stdin?.end(prompt)
      })
    }

    if (provider !== 'gemini' && provider !== 'grok') {
      throw new Error('当前账号不支持文本处理')
    }
    const config =
      provider === 'gemini'
        ? geminiConfiguration(process.env, '')
        : grokConfiguration(process.env, '')
    const driver =
      provider === 'gemini'
        ? {
            ...geminiDriver,
            args: ['--acp', '--approval-mode', 'default', '--sandbox=false'],
          }
        : grokDriver
    const acp = new AcpProcess(
      { ...config, environment: { ...config.environment, ...temp } },
      directory,
      driver,
    )
    let answer = ''
    let denied = false

    /** Stop the isolated model process when the calling task is cancelled. */
    const cancel = () => acp.close('文本任务已取消')

    signal?.addEventListener('abort', cancel, { once: true })

    acp.on('request', (id: RpcId, method: string) => {
      denied = true

      acp.respond(
        id,
        { outcome: { outcome: 'cancelled' } },
        method !== 'session/request_permission',
      )
    })

    acp.on('notification', (method: string, frame: Record<string, unknown>) => {
      const update = acpObject(frame.update)
      const content = acpObject(update.content)

      if (
        method === 'session/update' &&
        update.sessionUpdate === 'agent_message_chunk' &&
        content.type === 'text' &&
        typeof content.text === 'string'
      ) {
        answer += content.text

        if (answer.length > 2 * 1024 * 1024) {
          acp.close('文本结果超过大小限制')
        }
      }
    })

    try {
      signal?.throwIfAborted()

      const initialized = await acp.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: 'coder-text', version: '1' },
      })
      const methods = Array.isArray(initialized.authMethods)
        ? initialized.authMethods.map((item) => String(acpObject(item).id))
        : []
      const methodId = driver.authMethod?.(config, methods)

      if (methodId) {
        await acp.request('authenticate', {
          methodId,
          ...(driver.authMeta ? { _meta: driver.authMeta } : {}),
        })
      }
      const session = await acp.request('session/new', {
        cwd: directory,
        mcpServers: [],
        ...(driver.sessionMeta ? { _meta: driver.sessionMeta } : {}),
      })
      const sessionId = session.sessionId
      const options = Array.isArray(session.configOptions)
        ? session.configOptions.map(acpObject)
        : []
      const modelOption = options.find(
        (option) => option.category === 'model' || option.id === 'model',
      )

      await acp.request(
        modelOption ? 'session/set_config_option' : 'session/set_model',
        modelOption
          ? { sessionId, configId: modelOption.id, value: model }
          : { sessionId, modelId: model },
      )

      if (effort) {
        const thought = options.find(
          (option) => option.category === 'thought_level',
        )

        if (!thought) {
          throw new Error('当前 CLI 未提供思考强度设置')
        }

        await acp.request('session/set_config_option', {
          sessionId,
          configId: thought.id,
          value: effort,
        })
      }
      const result = await acp.request(
        'session/prompt',
        { sessionId, prompt: [{ type: 'text', text: prompt }] },
        180_000,
      )

      if (denied || result.stopReason !== 'end_turn' || !answer.trim()) {
        throw new Error('文本任务未完成，模型请求了工具或未返回有效结果')
      }

      return answer
    } finally {
      signal?.removeEventListener('abort', cancel)

      acp.close()

      await acp.exited
    }
  } finally {
    cleanupModelDirectory(directory, child)
  }
}
