import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { privateConfigDirectory } from '../config/local.mjs'

if (process.argv[2] !== 'token') {
  console.error('用法：coder token')

  process.exitCode = 2
} else {
  try {
    const environment = parseEnv(
      readFileSync(join(privateConfigDirectory(), 'agent.env'), 'utf8'),
    )

    if (!environment.AGENT_TOKEN) {
      throw new Error('连接口令尚未生成，请检查容器启动状态')
    }

    console.log(environment.AGENT_TOKEN)
  } catch {
    console.error('无法读取连接口令，请检查容器状态及配置目录权限')

    process.exitCode = 1
  }
}
