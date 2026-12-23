import { mkdirSync } from 'node:fs'
import {
  loadLocalAgentEnvironment,
  agentEnvironmentFile,
  privateConfigAnchor,
  privateConfigDirectory,
} from '../config/local.mjs'
import {
  resolveAgentCodexHome,
  resolveCodexBinary,
} from '../apps/pc-agent/src/config/codex.ts'

loadLocalAgentEnvironment()
const codexHome = resolveAgentCodexHome()
const port = Number(process.env.AGENT_PORT || 8787)

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('AGENT_PORT 必须是有效端口')
}

mkdirSync(codexHome, { recursive: true })

// 只返回登录所需路径；代理 .env 中的密钥不进入终端输出。
console.log(
  JSON.stringify({
    codex: resolveCodexBinary(),
    codexHome,
    environmentPath: agentEnvironmentFile(),
    privateDirectory: privateConfigDirectory(),
    privateAnchor: privateConfigAnchor(),
    port,
  }),
)
