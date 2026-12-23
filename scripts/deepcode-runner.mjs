import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

/** 仅沿当前 CLI 入口的导入图定位原生导出，避免加载升级后遗留的旧分块。
 * @param entry 已配置的 CLI JavaScript 入口。
 */
async function nativeCore(entry) {
  const root = dirname(realpathSync(entry))
  const pending = [realpathSync(entry)]
  const visited = new Set()
  const found = new Map()
  const names = [
    'SessionManager',
    'createOpenAIClientFactory',
    'resolveCurrentSettings',
    'setShellIfWindows',
  ]

  while (pending.length && found.size < names.length) {
    const file = pending.shift()

    if (visited.has(file)) {
      continue
    }

    visited.add(file)

    if (visited.size > 128 || !file.startsWith(root + sep)) {
      throw new Error('Deep Code 模块布局不兼容，请更新 CLI')
    }
    const source = readFileSync(file, 'utf8')

    for (const match of source.matchAll(
      new RegExp('\\bexport\\s*\\{([^}]+)\\}', 'g'),
    )) {
      const exports = match[1]
        .split(',')
        .map((name) => name.trim().split(new RegExp('\\s+as\\s+')).at(-1))

      for (const name of names) {
        if (exports.includes(name) && !found.has(name)) {
          found.set(name, file)
        }
      }
    }

    for (const match of source.matchAll(
      new RegExp(
        '(?:\\bfrom\\s*|\\bimport\\s*\\(\\s*|\\bimport\\s*)["\'](\\.\\.?\\/[^"\']+\\.m?js)["\']',
        'g',
      ),
    )) {
      const dependency = resolve(dirname(file), match[1])

      if (dependency.startsWith(root + sep) && existsSync(dependency)) {
        pending.push(realpathSync(dependency))
      }
    }
  }

  if (found.size !== names.length) {
    throw new Error('当前 Deep Code 未提供原生压缩接口，请更新 CLI')
  }
  const modules = new Map()

  for (const file of new Set(found.values())) {
    modules.set(file, await import(pathToFileURL(file).href))
  }
  const core = Object.fromEntries(
    names.map((name) => [name, modules.get(found.get(name))[name]]),
  )

  if (typeof core.SessionManager?.prototype?.compactSession !== 'function') {
    throw new Error('当前 Deep Code 未提供原生压缩接口，请更新 CLI')
  }

  return core
}

/** 输出受控进度；正文和工具结果仍从 CLI 原生历史读取。
 * @param type 原生压缩进度类型。
 */
function progress(type) {
  process.stdout.write('CODER_DEEPCODE ' + JSON.stringify({ type }) + '\n')
}

/** 复用与原生 exec 相同的会话引擎，包括发送前压缩和超限恢复，不重放用户任务。
 * @param mode 能力探测、普通任务或手动压缩。
 * @param entry 当前 CLI 入口。
 * @param sessionId 已有原生会话标识，新任务为空。
 */
async function run(mode, entry, sessionId) {
  const {
    SessionManager,
    createOpenAIClientFactory,
    resolveCurrentSettings,
    setShellIfWindows,
  } = await nativeCore(entry)

  if (mode === 'probe') {
    process.stdout.write(JSON.stringify({ compact: true }) + '\n')

    return
  }

  if (!['run', 'compact'].includes(mode)) {
    throw new Error('Deep Code 操作无效')
  }

  setShellIfWindows()
  const projectRoot = process.cwd()
  const settings = resolveCurrentSettings(projectRoot)
  const controller = new AbortController()
  const manager = new SessionManager({
    projectRoot,
    createOpenAIClient: createOpenAIClientFactory(projectRoot),
    getResolvedSettings: () => resolveCurrentSettings(projectRoot),
    renderMarkdown: (text) => text,
    nonInteractive: true,
    onAssistantMessage: (message, persisted) => {
      if (
        !persisted &&
        new RegExp(
          '^(?:Compacting conversation|The conversation is getting long, compacting)',
        ).test(message.content || '')
      ) {
        progress('compacting')
      }
    },
  })
  const stop = () => {
    controller.abort(new Error('Deep Code 任务已停止'))

    manager.interruptActiveSession()
  }

  process.once('SIGINT', stop)

  process.once('SIGTERM', stop)

  try {
    if (sessionId) {
      if (!manager.getSession(sessionId)) {
        throw new Error('Deep Code 原生会话不存在，未创建替代会话')
      }

      manager.setActiveSessionId(sessionId)
    }

    if (mode === 'compact') {
      if (
        !sessionId ||
        !(await manager.compactSession(sessionId, controller.signal))
      ) {
        throw new Error('当前会话未产生可用的压缩摘要，请重试')
      }

      return
    }

    await manager.initMcpServers(settings.mcpServers)
    let prompt = ''

    for await (const chunk of process.stdin) {
      prompt += chunk
    }

    controller.signal.throwIfAborted()

    await manager.handleUserPrompt({ text: prompt })
    const session = manager.getSession(manager.getActiveSessionId())

    if (controller.signal.aborted || session?.status !== 'completed') {
      throw new Error(
        session?.failReason ||
          'Deep Code 任务未完成：' + (session?.status || 'unknown'),
      )
    }
  } finally {
    process.off('SIGINT', stop)

    process.off('SIGTERM', stop)

    manager.dispose()
  }
}

run(...process.argv.slice(2)).catch((error) => {
  process.stderr.write(
    (error instanceof Error ? error.message : String(error)) + '\n',
  )

  process.exitCode = 1
})
