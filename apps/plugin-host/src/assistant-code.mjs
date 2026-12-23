import variant from '@jitl/quickjs-wasmfile-release-sync'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from 'node:worker_threads'

/** 在独立的 JavaScript 引擎中执行工具源码，只传入数据。
 * @param code 模型生成的同步函数表达式。
 * @param text 工具本次输入。
 * @param source 已获准读取的数据或测试样本。
 * @param verify 安装前单独检查函数表达式的语法。
 */
async function evaluate(code, text, source, verify) {
  const engine = await newQuickJSWASMModuleFromVariant(variant)
  const runtime = engine.newRuntime()

  runtime.setMemoryLimit(16 * 1024 * 1024)

  runtime.setMaxStackSize(256 * 1024)
  const deadline = performance.now() + 400

  runtime.setInterruptHandler(() => performance.now() > deadline)
  const context = runtime.newContext()

  try {
    if (verify) {
      const compiled = context.evalCode(`(${code}\n)(input)`, 'tool.js', {
        type: 'global',
        strict: true,
        compileOnly: true,
      })

      if (compiled.error) {
        compiled.error.dispose()
        throw new Error(
          '工具代码语法错误，请检查函数表达式、括号、引号和正则转义',
        )
      }

      compiled.value.dispose()
    }
    const input = JSON.stringify({ text, source })
    const result = context.evalCode(
      `"use strict";
      const input = JSON.parse(${JSON.stringify(input)});
      ((stringify, output) => {
        const text = typeof output === 'string' ? output : output?.text;
        if (typeof text !== 'string') return '';
        try {
          if (Array.isArray(output?.coderBlocks)) {
            const json = stringify(output.coderBlocks);
            if (json && json.length <= 48000) return stringify(text) + '\\n' + json;
          }
        } catch {}
        return stringify(text);
      })(JSON.stringify, (${code}\n)(input));`,
      'tool.js',
      { type: 'global' },
    )

    if (result.error) {
      result.error.dispose()
      throw new Error('工具代码出错或超出运行时间，请检查代码和样本')
    }

    try {
      const [raw, blocks] = context.getString(result.value).split('\n')

      if (!raw) {
        throw new Error('工具必须返回文本')
      }
      const text = JSON.parse(raw)

      if (text.length > 24000) {
        throw new Error('工具结果超过 24000 字')
      }

      return blocks ? { text, coderBlocks: JSON.parse(blocks) } : { text }
    } finally {
      result.value.dispose()
    }
  } finally {
    context.dispose()

    runtime.dispose()
  }
}

if (!isMainThread && parentPort && workerData?.assistantCode) {
  const { code, text, source, verify } = workerData.assistantCode

  evaluate(code, text, source, verify).then(
    (output) => parentPort.postMessage({ output }),
    (error) => parentPort.postMessage({ error: error.message }),
  )
}

/** 限制工具执行时间，取消时结束独立运行线程。
 * @param code 经大小检查的工具源码。
 * @param text 用户输入或样本输入。
 * @param source 工具获准读取的数据。
 * @param signal 调用被取消时使用的信号。
 * @param verify 是否在试跑前检查源码语法。
 */
export async function executeAssistantCode(
  code,
  text,
  source,
  signal,
  verify = false,
) {
  signal?.throwIfAborted()
  const worker = new Worker(new URL(import.meta.url), {
    execArgv: [],
    workerData: { assistantCode: { code, text, source, verify } },
    resourceLimits: { maxOldGenerationSizeMb: 32, stackSizeMb: 2 },
  })
  const deadline = AbortSignal.timeout(2500)
  const scope = signal ? AbortSignal.any([signal, deadline]) : deadline
  const { promise, resolve, reject } = Promise.withResolvers()
  const abort = () =>
    reject(new Error(signal?.aborted ? '工具运行已取消' : '工具运行超时'))

  scope.addEventListener('abort', abort, { once: true })

  worker.once('message', ({ error, output }) =>
    error ? reject(new Error(error)) : resolve(output),
  )

  worker.once('error', () => reject(new Error('工具运行环境异常')))

  worker.once('exit', () => reject(new Error('工具运行线程已退出')))

  try {
    return await promise
  } finally {
    scope.removeEventListener('abort', abort)

    await worker.terminate()
  }
}
