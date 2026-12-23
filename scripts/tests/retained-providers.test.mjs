import assert from 'node:assert/strict'
import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify, parseEnv } from 'node:util'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { pathToFileURL } from 'node:url'
import { projectRoot } from '../../config/local.mjs'

const execute = promisify(execFile)

/** 创建隔离配置并清理测试拥有的文件。
 * @param context 当前测试生命周期。
 */
function fixture(context) {
  const directory = mkdtempSync(join(tmpdir(), 'coder-retained-providers-'))

  context.after(() => rmSync(directory, { recursive: true, force: true }))

  return directory
}

test('账号模式新安装默认使用 7890 代理，显式环境变量有值时仍优先使用', async (context) => {
  const directory = fixture(context)
  const env = { ...process.env, CODER_CONFIG_DIR: directory }

  for (const key of [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
    'NODE_USE_ENV_PROXY',
  ]) {
    delete env[key]
  }

  const result = await execute(
    process.execPath,
    ['scripts/first-start-config.mjs', 'initialize'],
    {
      cwd: projectRoot,
      env,
    },
  )
  const configuration = JSON.parse(result.stdout)
  const saved = parseEnv(readFileSync(join(directory, 'agent.env'), 'utf8'))

  assert.deepEqual(configuration.environment, {
    HTTP_PROXY: 'http://127.0.0.1:7890',
    HTTPS_PROXY: 'http://127.0.0.1:7890',
    NO_PROXY: 'localhost,127.0.0.1,::1',
    NODE_USE_ENV_PROXY: '1',
  })

  assert.equal(saved.HTTP_PROXY, configuration.environment.HTTP_PROXY)

  assert.equal(saved.HTTPS_PROXY, configuration.environment.HTTPS_PROXY)

  const proxy = 'http://127.0.0.1:17890'
  const configured = await execute(
    process.execPath,
    ['scripts/first-start-config.mjs', 'initialize'],
    { cwd: projectRoot, env: { ...env, HTTPS_PROXY: proxy } },
  )

  assert.equal(JSON.parse(configured.stdout).environment.HTTPS_PROXY, proxy)
})

test('账号代理不可用时 API Key 仍能直连读取模型及额度', async (context) => {
  const directory = fixture(context)
  const target = createServer((request, response) => {
    if (request.headers.authorization !== 'Bearer test-key') {
      response.writeHead(403).end()

      return
    }

    if (request.url === '/v1/models') {
      response.end(JSON.stringify({ data: [{ id: 'gpt-test' }] }))
    } else if (request.url === '/account-usage') {
      response.end(
        JSON.stringify({
          success: true,
          data: {
            object: 'token_usage',
            total_granted: 500000,
            total_used: 100000,
            total_available: 400000,
            unlimited_quota: false,
            expires_at: 0,
          },
        }),
      )
    } else {
      response.writeHead(404).end()
    }
  })

  context.after(() => target.close())

  await new Promise((ready) => target.listen(0, '127.0.0.1', ready))

  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !new RegExp('proxy', 'i').test(name),
    ),
  )
  const source = `
    import { loadAgentEnvironment } from './apps/pc-agent/src/config/loader.ts'
    import { discoverApiConnection } from './apps/pc-agent/src/api/discovery.ts'
    import { readApiUsage } from './apps/pc-agent/src/api/usage.ts'
    loadAgentEnvironment()
    const result = await discoverApiConnection({
      apiKey: 'test-key',
      baseUrl: 'http://127.0.0.1:${target.address().port}/v1',
      type: 'codex',
    })
    const usage = await readApiUsage({ ...result, usageUrl: '/account-usage' })
    console.log(JSON.stringify({ model: result.model, usage, proxy: process.env.HTTP_PROXY }))
  `
  const result = await execute(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', source],
    {
      cwd: projectRoot,
      env: {
        ...env,
        CODER_CONFIG_DIR: directory,
        HTTP_PROXY: 'http://127.0.0.1:9',
        HTTPS_PROXY: 'http://127.0.0.1:9',
        NO_PROXY: 'no-match.invalid',
      },
    },
  )
  const response = JSON.parse(result.stdout)

  assert.equal(response.model, 'gpt-test')

  assert.equal(response.usage.apiUsage.used, 100000)

  assert.equal(response.proxy, 'http://127.0.0.1:9')
})

test('代理加载后真实 HTTP 请求经过代理，本机回环请求保持直连', async (context) => {
  const directory = fixture(context)
  const target = createServer((_request, response) => response.end('reachable'))
  const proxy = createServer()
  const sockets = new Set()
  let proxied = 0

  for (const server of [target, proxy]) {
    server.on('connection', (socket) => {
      sockets.add(socket)

      socket.on('close', () => sockets.delete(socket))
    })
  }

  context.after(() => {
    for (const socket of sockets) {
      socket.destroy()
    }

    target.close()

    proxy.close()
  })

  await new Promise((ready) => target.listen(0, '127.0.0.1', ready))

  proxy.on('connect', (_request, socket, head) => {
    proxied++
    const upstream = connect(target.address().port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')

      upstream.write(head)

      socket.pipe(upstream)

      upstream.pipe(socket)
    })

    upstream.on('error', () => socket.destroy())

    socket.on('close', () => upstream.destroy())
  })

  await new Promise((ready) => proxy.listen(0, '127.0.0.1', ready))

  const loader = pathToFileURL(
    join(projectRoot, 'apps/pc-agent/src/config/loader.ts'),
  ).href
  const code = `import { loadAgentEnvironment } from ${JSON.stringify(loader)};
    loadAgentEnvironment();
    for (const url of ['http://coder-proxy.invalid/check', 'http://127.0.0.1:${target.address().port}/check']) {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (await response.text() !== 'reachable') { throw new Error('Unexpected response'); }
    }`

  await execute(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', code],
    {
      cwd: projectRoot,
      env: {
        ...process.env,
        CODER_CONFIG_DIR: directory,
        HTTP_PROXY: `http://127.0.0.1:${proxy.address().port}`,
        HTTPS_PROXY: `http://127.0.0.1:${proxy.address().port}`,
        NO_PROXY: 'localhost,127.0.0.1,::1',
      },
      timeout: 15000,
    },
  )

  assert.equal(proxied, 1)
})
