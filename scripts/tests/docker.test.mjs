import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createWriteStream,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { exportDockerBackup, restoreDockerBackup } from '../docker-backup.mjs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { createServer } from 'node:http'
import {
  initializeDockerData,
  readDockerProxy,
  dockerProxyConfiguration,
  writeDockerJson,
  withDockerProxySelector,
} from '../docker-config.mjs'
import { dockerUninstallBridge, startDockerServer } from '../docker-server.mjs'
import { controlDockerServices } from '../docker-control.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

/** 创建仅用于本测试的私有目录。
 * @param context 测试生命周期。
 */
function fixture(context) {
  const directory = mkdtempSync(join(tmpdir(), 'coder-docker-test-'))

  context.after(() => rmSync(directory, { recursive: true, force: true }))

  return directory
}

test('网页卸载须同源鉴权且只向宿主机写入卷选择，一次只接受一个请求', async (context) => {
  const directory = fixture(context)
  const requestFile = join(directory, 'request')
  const statusFile = join(directory, 'status')

  writeFileSync(requestFile, '')

  writeFileSync(statusFile, 'idle\n')
  const app = await startDockerServer({
    port: 0,
    host: '127.0.0.1',
    token: 'test-uninstall-secret',
    uninstall: dockerUninstallBridge(directory),
  })

  context.after(() => {
    app.closeAllConnections()

    app.close()
  })
  const url = 'http://127.0.0.1:' + app.address().port + '/container/uninstall'
  const headers = {
    Authorization: 'Bearer test-uninstall-secret',
    'Content-Type': 'text/plain',
  }

  assert.equal((await fetch(url)).status, 403)

  assert.equal(
    (
      await fetch(url, {
        method: 'POST',
        body: '111',
        headers: { ...headers, Origin: 'https://elsewhere.test' },
      })
    ).status,
    403,
  )

  for (const body of ['11', '1111', 'foo', '111\n']) {
    assert.equal(
      (await fetch(url, { method: 'POST', body, headers })).status,
      400,
    )
  }

  assert.equal(readFileSync(requestFile, 'utf8'), '')

  const accepted = await fetch(url, { method: 'POST', body: '101', headers })

  assert.equal(accepted.status, 202)

  assert.deepEqual(await accepted.json(), { status: 'accepted' })

  assert.equal(readFileSync(requestFile, 'utf8'), '101')

  const duplicate = await fetch(url, { method: 'POST', body: '000', headers })

  assert.deepEqual(await duplicate.json(), { status: 'pending' })

  assert.equal(readFileSync(requestFile, 'utf8'), '101')

  writeFileSync(requestFile, '')

  writeFileSync(statusFile, 'failed\n')

  assert.deepEqual(await (await fetch(url, { headers })).json(), {
    status: 'failed',
  })

  assert.equal(
    (await fetch(url, { method: 'POST', body: '000', headers })).status,
    202,
  )

  assert.equal(readFileSync(requestFile, 'utf8'), '000')
})

test('容器首次直连、订阅修改和重建后读取均使用同一独立数据目录', (context) => {
  const directory = fixture(context)

  initializeDockerData(directory)

  assert.deepEqual(readDockerProxy(directory), {
    enabled: false,
    subscription: '',
  })
  const input = {
    enabled: true,
    subscription: 'https://example.test/clash?key=private',
  }
  const configuration = dockerProxyConfiguration(input)

  assert.equal(configuration['mixed-port'], 7890)

  assert.equal(configuration['allow-lan'], false)

  assert.equal(configuration['external-controller'], '')

  assert.deepEqual(configuration.rules, ['MATCH,CodeR-Proxy'])

  assert.deepEqual(configuration['proxy-groups'][1], {
    name: 'CodeR-Proxy',
    type: 'select',
    proxies: ['Auto'],
    use: ['subscription'],
  })
  const legacy = {
    ...configuration,
    rules: ['MATCH,Auto'],
    'proxy-groups': configuration['proxy-groups'].slice(0, 1),
  }

  assert.deepEqual(withDockerProxySelector(legacy), configuration)

  writeDockerJson(join(directory, 'clash/config.json'), configuration)

  initializeDockerData(directory)

  assert.deepEqual(readDockerProxy(directory), input)

  for (const subscription of [
    '',
    'file:///etc/passwd',
    'https://user:pass@example.test',
    'invalid',
  ]) {
    assert.throws(
      () => dockerProxyConfiguration({ enabled: true, subscription }),
      new RegExp('订阅'),
    )
  }

  assert.deepEqual(readDockerProxy(directory), input)

  assert.equal(
    dockerProxyConfiguration({ enabled: false }).rules[0],
    'MATCH,DIRECT',
  )
})

test('Docker 连接入口校验口令及来源，旧代理配置接口已关闭', async (context) => {
  const directory = fixture(context)
  const page = join(directory, 'setup.html')
  const script = join(directory, 'setup.js')
  const style = join(directory, 'setup.css')
  const web = createServer((_, response) => response.end('CodeR 工作台'))

  await new Promise((ready) => web.listen(0, '127.0.0.1', ready))

  context.after(() => web.close())

  writeFileSync(page, '<h1>连接 CodeR</h1>')

  writeFileSync(script, 'void 0')

  writeFileSync(style, 'button { border-radius: var(--radius-8) }')
  const app = await startDockerServer({
    port: 0,
    host: '127.0.0.1',
    page,
    script,
    style,
    token: 'test-secret',
    webPort: web.address().port,
    configured: () => false,
    ready: async () => true,
  })

  context.after(() => {
    app.closeAllConnections()

    app.close()
  })
  const origin = 'http://127.0.0.1:' + app.address().port
  const headers = {
    Authorization: 'Bearer test-secret',
    'Content-Type': 'application/json',
  }

  assert.equal((await fetch(origin + '/healthz')).status, 200)

  assert.equal(await (await fetch(origin)).text(), '<h1>连接 CodeR</h1>')

  assert.match(
    (await fetch(origin + '/docker-setup.css')).headers.get('content-type'),
    new RegExp('^text\\/css'),
  )

  assert.equal(
    await (await fetch(origin + '/?workspace=1')).text(),
    'CodeR 工作台',
  )

  assert.equal(await (await fetch(origin)).text(), '<h1>连接 CodeR</h1>')

  assert.equal((await fetch(origin + '/container/config')).status, 403)

  assert.equal(
    (
      await fetch(origin + '/container/config', {
        headers: { ...headers, Origin: 'https://evil.test' },
      })
    ).status,
    403,
  )

  for (const authorization of [
    undefined,
    'Bearer bad-secret',
    headers.Authorization,
  ]) {
    const validation = await fetch(origin + '/container/config', {
      method: 'HEAD',
      headers: authorization ? { Authorization: authorization } : {},
    })

    assert.equal(
      validation.status,
      authorization === headers.Authorization ? 204 : 403,
    )

    assert.equal(await validation.text(), '')
  }

  assert.equal(
    (
      await fetch(origin + '/container/config', {
        method: 'HEAD',
        headers: { ...headers, Origin: 'https://evil.test' },
      })
    ).status,
    403,
  )

  for (const method of ['GET', 'POST']) {
    const legacy = await fetch(origin + '/container/config', {
      method,
      headers,
    })

    assert.equal(legacy.status, 405)
  }
})

test('上传 Clash 节点后只返回文件名，允许停用和继续使用已保存文件', (context) => {
  const directory = fixture(context)
  const file = {
    name: '代理.yml',
    content:
      'mixed-port: 9999\nproxies:\n  - {name: local, type: http, server: example.test, port: 80}\n',
  }
  const value = dockerProxyConfiguration({ enabled: true, file })

  assert.equal(value['mixed-port'], 7890)

  assert.deepEqual(value['proxy-groups'][0].proxies, ['local'])

  assert.deepEqual(value['proxy-groups'][1].proxies, ['Auto', 'local'])

  initializeDockerData(directory)

  writeDockerJson(join(directory, 'clash/config.json'), value)

  assert.deepEqual(readDockerProxy(directory), {
    enabled: true,
    subscription: '',
    fileName: file.name,
  })
  const disabled = dockerProxyConfiguration(
    { enabled: false, useSavedFile: true },
    value,
  )

  assert.deepEqual(disabled.rules, ['MATCH,DIRECT'])

  assert.deepEqual(
    dockerProxyConfiguration({ enabled: true, useSavedFile: true }, disabled),
    value,
  )

  assert.throws(
    () =>
      dockerProxyConfiguration({
        enabled: true,
        file: { ...file, content: 'rules: []' },
      }),
    new RegExp('proxies'),
  )

  assert.throws(
    () =>
      dockerProxyConfiguration({
        enabled: true,
        file: { ...file, name: '../proxy.yml' },
      }),
    new RegExp('96 KB'),
  )
})

test('容器内部控制客户端不走环境代理，只发送固定操作和已核实目录', async (context) => {
  const calls = []
  const server = createServer(async (request, response) => {
    const chunks = []

    for await (const chunk of request) {
      chunks.push(chunk)
    }

    calls.push({
      path: request.url,
      authorization: request.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks)),
    })

    response.end('{"ready":true}')
  })

  await new Promise((ready) => server.listen(0, '127.0.0.1', ready))

  context.after(() => {
    server.closeAllConnections()

    server.close()
  })
  const environment = {
    CODER_DOCKER_CONTROL_SECRET: 'private',
    CODER_DOCKER_CONTROL_PORT: String(server.address().port),
    HTTP_PROXY: 'http://127.0.0.1:1',
  }

  const workspace = resolve('/home/node/application')

  await controlDockerServices('stop', workspace + sep, environment)

  await controlDockerServices('start', workspace, environment)

  assert.deepEqual(
    calls.map((call) => call.path),
    ['/stop', '/start'],
  )

  assert.ok(
    calls.every(
      (call) =>
        call.authorization === 'Bearer private' &&
        call.body.workspace === workspace,
    ),
  )

  assert.throws(
    () => controlDockerServices('exec', '/tmp', environment),
    new RegExp('参数'),
  )

  assert.throws(
    () => controlDockerServices('start', '/tmp', {}),
    new RegExp('参数'),
  )
})

test('coder token 命令读取独立目录口令，错误参数和未初始化状态不伪造成功', async (context) => {
  const directory = fixture(context)
  const execute = promisify(execFile)
  const script = fileURLToPath(new URL('../docker-cli.mjs', import.meta.url))
  const environment = { ...process.env, CODER_CONFIG_DIR: directory }

  await assert.rejects(
    execute(process.execPath, [script, 'token'], { env: environment }),
    new RegExp('无法读取连接口令'),
  )

  writeFileSync(
    join(directory, 'agent.env'),
    'AGENT_TOKEN=test-container-token\n',
  )
  const result = await execute(process.execPath, [script, 'token'], {
    env: environment,
  })

  assert.equal(result.stdout.trim(), 'test-container-token')

  await assert.rejects(
    execute(process.execPath, [script, 'unknown'], { env: environment }),
    new RegExp('用法'),
  )
})

test('Docker 配置备份忽略旧代理，恢复连接口令及 CLI 凭据并支持回滚', async (context) => {
  const temporary = mkdtempSync(join(tmpdir(), 'coder-test-backup-'))
  const source = join(temporary, 'source')
  const destination = join(temporary, 'destination')
  const zip = join(temporary, 'backup.zip')

  context.after(() => rmSync(temporary, { recursive: true, force: true }))

  for (const directory of [source, destination]) {
    mkdirSync(join(directory, 'clash'), { recursive: true })

    writeFileSync(
      join(directory, 'clash/config.json'),
      directory === source ? '{"enabled":true}' : '{}',
    )

    writeFileSync(
      join(directory, 'agent.env'),
      directory === source
        ? 'AGENT_TOKEN=old-instance\n'
        : 'AGENT_TOKEN=new-instance\n',
    )
  }

  mkdirSync(join(source, 'cli/codex'), { recursive: true })

  writeFileSync(join(source, 'cli/codex/auth.json'), '{"account":"fixture"}')

  writeFileSync(join(source, 'cli/codex/history.jsonl'), 'history')

  await exportDockerBackup(source, createWriteStream(zip), {
    themeMode: 'light',
  })
  const resumed = []
  const services = {
    validate: async () => {},
    pause: async () => {},
    resume: async (token) => {
      resumed.push(token)
    },
  }

  await assert.rejects(
    restoreDockerBackup(destination, zip, {
      ...services,
      resume: async (token) => {
        resumed.push(token)

        if (token === 'old-instance') {
          throw new Error('fixture start failed')
        }
      },
    }),
    new RegExp('fixture start failed'),
  )

  assert.deepEqual(resumed, ['old-instance', 'new-instance'])

  assert.equal(
    readFileSync(join(destination, 'clash/config.json'), 'utf8'),
    '{}',
  )

  assert.equal(existsSync(join(destination, 'cli/codex/auth.json')), false)

  assert.deepEqual(await restoreDockerBackup(destination, zip, services), {
    token: 'old-instance',
    preferences: { themeMode: 'light' },
  })

  assert.equal(
    readFileSync(join(destination, 'agent.env'), 'utf8'),
    'AGENT_TOKEN=old-instance\n',
  )

  assert.equal(
    readFileSync(join(destination, 'clash/config.json'), 'utf8'),
    '{}',
  )

  assert.equal(existsSync(join(destination, 'cli/codex/auth.json')), true)

  assert.equal(existsSync(join(destination, 'cli/codex/history.jsonl')), false)
})
