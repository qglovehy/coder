import { readFileSync } from 'node:fs'
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici'
import { loadLocalAgentEnvironment } from '../../../../config/local.mjs'

/** 加载本地配置；Codex 使用保存的安装路径，其他终端环境变量优先。
 * @param path 本地环境配置的绝对路径或文件 URL，与启动工作目录无关。
 */
export function loadAgentEnvironment(path?: string | URL) {
  if (
    !process.env.CODER_API_CONNECTION_ID &&
    !['codex2', 'codex3'].includes(process.env.CODER_CODEX_PROFILE || '')
  ) {
    loadLocalAgentEnvironment(path)
  }

  if (process.env.HTTP_PROXY || process.env.HTTPS_PROXY) {
    setGlobalDispatcher(new EnvHttpProxyAgent())
  }
}

/**
 * 从 UTF-8 文件读取 JSON 配置。
 * @param path 配置文件的路径或文件 URL。
 */
export function loadConfig<T>(path: string | URL): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}
