import type { Plugin } from 'vite'

/** 捕获工作台模块初始化期间抛出的异常，包括 createApp 之前的异常。 */
export function startupDiagnosticsPlugin(): Plugin {
  return {
    name: 'coder-android-startup-diagnostics',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const service = bundle['app-service.js']

        if (service?.type !== 'chunk') {
          return
        }

        service.code = `try {
${service.code}
} catch (coderStartupError) {
  try {
    if (typeof plus !== 'undefined' && plus.os.name === 'Android') {
      var detail = coderStartupError && coderStartupError.stack || coderStartupError;
      plus.android.invoke('com.coder.nativebridge.StartupDiagnosticsActivity', 'reportFatal', String(detail));
    }
  } catch (diagnosticsError) {
    // 保留原始异常，无诊断插件的基座也能继续输出原有日志。
  }
  throw coderStartupError;
}
`
      },
    },
  }
}
