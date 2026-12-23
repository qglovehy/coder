import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import ts from 'typescript'

/** 用相同的平台和计时器替身加载监控组件及其共享生命周期。
 * @param name 实际业务模块名。
 * @param globals 组件测试提供的运行环境。
 */
export function runMonitor(
  name: string,
  globals: { require: (name: string) => unknown; [key: string]: unknown },
) {
  const load = (file: string, env: object) => {
    const source = readFileSync(
      new URL('../../src/composables/' + file + '.ts', import.meta.url),
      'utf8',
    )
    const code = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText

    new Script(code).runInNewContext(env)
  }
  const shared = { exports: {} }

  load('useDeviceMonitor', {
    ...globals,
    module: shared,
    exports: shared.exports,
  })

  load(name, {
    ...globals,
    require: (id: string) =>
      id === './useDeviceMonitor' ? shared.exports : globals.require(id),
  })
}
