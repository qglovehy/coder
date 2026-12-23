import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  cpSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { startReleaseWeb } from '../release-web.mjs'
import { request as httpRequest, createServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  ensureReleaseWeb,
  suspendReleaseWebForStorage,
} from '../start-release-web.mjs'
import {
  migrateStoppedStorage,
  prepareStorageMigration,
  stageStorageMigration,
} from '../../apps/pc-agent/src/services/storageMigration.mjs'
import { readWebPort, saveWebPort } from '../web-port.mjs'

test('启用环境代理且未配置 NO_PROXY 时，本机健康检查仍直连，不把代理响应误判为端口占用', async (context) => {
  const { workspace, origin } = await fixture(context)
  const directory = join(workspace, 'private')
  const port = Number(new URL(origin).port)
  let proxyRequests = 0
  const proxy = createServer((_request, response) => {
    proxyRequests++

    response.writeHead(502).end('fixture proxy rejected loopback')
  })

  proxy.on('connect', (_request, socket) => {
    proxyRequests++

    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')

    socket.once('data', () => {
      socket.end(
        'HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
      )
    })
  })

  proxy.listen(0, '127.0.0.1')

  await once(proxy, 'listening')

  context.after(() => {
    proxy.closeAllConnections()

    proxy.close()
  })

  mkdirSync(join(directory, 'logs'), { recursive: true })

  writeFileSync(
    join(directory, 'logs/release-web-' + port + '.json'),
    JSON.stringify({ secret: 'fixture-only-secret' }),
  )
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !new RegExp('_proxy$|^NODE_USE_ENV_PROXY$|^NODE_OPTIONS$', 'i').test(
          name,
        ),
    ),
  )
  const proxyUrl = 'http://127.0.0.1:' + proxy.address().port
  const source = `import { ensureReleaseWeb } from ${JSON.stringify(new URL('../start-release-web.mjs', import.meta.url).href)}; await ensureReleaseWeb(${JSON.stringify({ workspace, directory, port, reuseOnly: true })})`

  await promisify(execFile)(
    process.execPath,
    ['--input-type=module', '-e', source],
    {
      env: {
        ...env,
        HTTP_PROXY: proxyUrl,
        HTTPS_PROXY: proxyUrl,
        NO_PROXY: '',
        NODE_USE_ENV_PROXY: '1',
      },
      windowsHide: true,
      timeout: 20000,
      maxBuffer: 65536,
    },
  )

  assert.equal(proxyRequests, 0)
})

/** 启动只包含测试资源的真实 HTTP 服务。
 * @param context 测试生命周期。
 */
async function fixture(context) {
  const workspace = mkdtempSync(join(tmpdir(), 'coder-release-web-test-'))

  mkdirSync(join(workspace, 'web'))

  writeFileSync(
    join(workspace, 'web/index.html'),
    '<main>fixture-release-app</main>',
  )

  writeFileSync(join(workspace, 'release.json'), '{"id":"fixture-release"}')
  const server = await startReleaseWeb({
    workspace,
    host: '127.0.0.1',
    port: 0,
    secret: 'fixture-only-secret',
  })

  context.after(() => {
    server.closeAllConnections()

    server.close()

    assert.ok(resolve(workspace).startsWith(resolve(tmpdir()) + sep))

    rmSync(workspace, { recursive: true, force: true })
  })

  return {
    workspace,
    origin: 'http://127.0.0.1:' + server.address().port,
  }
}

test('桌宠预览复用已安装的 PNG，样例 ZIP 和原路径不对网页公开', async (context) => {
  const { workspace, origin } = await fixture(context)
  const preview = '/static/desktop-pet/xiaoma.png'

  assert.equal((await fetch(origin + preview)).status, 404)

  const resources = join(workspace, 'scripts/desktop-pet')
  const bitmap = readFileSync(
    new URL('../desktop-pet/xiaoma.png', import.meta.url),
  )

  mkdirSync(resources, { recursive: true })

  writeFileSync(join(resources, 'xiaoma.png'), bitmap)

  writeFileSync(join(resources, 'xiaoma.zip'), 'private sample')

  const response = await fetch(origin + preview)

  assert.equal(response.headers.get('content-type'), 'image/png')

  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bitmap)

  assert.equal(
    (await fetch(origin + '/scripts/desktop-pet/xiaoma.png')).status,
    404,
  )

  assert.equal(
    (await fetch(origin + '/static/desktop-pet/xiaoma.zip')).status,
    404,
  )
})

test('正式服务不暴露源码、安装脚本、依赖与 Source Map', async (context) => {
  const { origin } = await fixture(context)

  assert.match(
    await fetch(origin).then((response) => response.text()),
    new RegExp('fixture-release-app'),
  )

  for (const path of [
    '/scripts/release-web.mjs',
    '/release.json',
    '/src/main.ts',
    '/static/main.js.map',
    '/node_modules/test.js',
    '/%2e%2e%2fsecret',
    '/.env',
  ]) {
    assert.equal((await fetch(origin + path)).status, 404)
  }

  assert.equal((await fetch(origin, { method: 'POST' })).status, 405)

  assert.equal((await fetch(origin + '/__coder/health')).status, 403)
  const health = await fetch(origin + '/__coder/health', {
    headers: { Authorization: 'Bearer fixture-only-secret' },
  }).then((response) => response.json())

  assert.equal(health.releaseId, 'fixture-release')
})

test('已移除的设备接口不再提供请求转发', async (context) => {
  const request = globalThis.fetch
  let calls = 0

  context.mock.method(globalThis, 'fetch', async () => {
    calls++

    return new Response('{}')
  })
  const { origin } = await fixture(context)

  for (const path of [
    '/sunlogin-cloud/authorization',
    '/sunlogin-cloud/authorize/refreshing',
    '/sunlogin-cloud/authorize/code',
    '/sunlogin-cloud/login-terminals',
    '/sunlogin-cloud/wakeup/devices',
    '/sunlogin-user/qrcode/apply',
    '/sunlogin-user/qrcode/status',
    '/sunlogin-user/qrcode/authorization',
    '/sunlogin-plug/plug?_api=get_plug_status',
    '/sunlogin-plug/plug?_api=set_plug_status',
  ]) {
    assert.equal((await request(origin + path)).status, 404, path)

    assert.equal(
      (await request(origin + path, { method: 'POST', body: '{}' })).status,
      405,
      path,
    )
  }

  assert.equal(calls, 0)
})

test('正式网页拒绝跨站请求和 DNS 重绑定', async (context) => {
  const { origin } = await fixture(context)

  assert.equal(
    (
      await fetch(origin, {
        headers: { Origin: 'https://unrelated.example' },
      })
    ).status,
    403,
  )

  const reboundStatus = await new Promise((ready, reject) => {
    const request = httpRequest(
      origin,
      { headers: { Host: 'unrelated.example' } },
      (response) => {
        response.resume()

        ready(response.statusCode)
      },
    )

    request.once('error', reject)

    request.end()
  })

  assert.equal(reboundStatus, 403)
})

test('迁移保留原资料和日志，正式网页在同一地址读取新目录', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-release-web-migration-'))
  const workspace = join(root, 'app')
  const directory = join(root, '.coder')
  const destination = join(root, 'target')

  for (const path of [
    join(workspace, 'web'),
    join(workspace, 'scripts'),
    join(workspace, 'config'),
    join(directory, 'logs'),
    destination,
  ]) {
    mkdirSync(path, { recursive: true })
  }

  cpSync(
    new URL('../release-web.mjs', import.meta.url),
    join(workspace, 'scripts/release-web.mjs'),
  )

  cpSync(
    new URL('../../config/local.mjs', import.meta.url),
    join(workspace, 'config/local.mjs'),
  )

  cpSync(
    new URL('../local-storage-status.mjs', import.meta.url),
    join(workspace, 'scripts/local-storage-status.mjs'),
  )

  writeFileSync(
    join(workspace, 'release.json'),
    '{"id":"fixture-web-migration"}',
  )

  writeFileSync(join(workspace, 'web/index.html'), '<main>网页迁移验证</main>')

  writeFileSync(join(directory, 'settings.json'), '{"fixture":true}')

  writeFileSync(join(directory, 'logs', 'previous.log'), '留在原目录')

  mkdirSync(join(directory, 'log'))

  writeFileSync(join(directory, 'log', 'activity.log.txt'), '旧活动日志')
  const reservation = createNetServer()

  reservation.listen(0, '127.0.0.1')

  await once(reservation, 'listening')
  const { port } = reservation.address()

  await new Promise((ready) => reservation.close(ready))

  const options = { workspace, directory, port, host: '127.0.0.1' }

  context.after(async () => {
    await ensureReleaseWeb({
      ...options,
      directory: activeDirectory,
      stop: true,
    })

    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  let activeDirectory = directory
  const { url } = await ensureReleaseWeb(options)

  if (process.platform === 'win32') {
    assert.throws(() => renameSync(directory, join(root, 'locked')), {
      code: 'EPERM',
    })
  }

  const plan = await stageStorageMigration(
    await prepareStorageMigration(destination, directory),
    () => {},
  )
  const resume = await suspendReleaseWebForStorage(directory, workspace)

  assert.equal(typeof resume, 'function')

  let result

  try {
    result = await migrateStoppedStorage(plan)

    if (result.status === 'completed') {
      activeDirectory = plan.target
    }
  } finally {
    await resume(activeDirectory)
  }

  assert.equal(result.status, 'completed', result.message)

  assert.equal(result.retained, realpathSync(directory))

  assert.equal(
    readFileSync(join(activeDirectory, 'settings.json'), 'utf8'),
    '{"fixture":true}',
  )

  assert.throws(
    () => readFileSync(join(activeDirectory, 'logs', 'previous.log')),
    {
      code: 'ENOENT',
    },
  )

  assert.throws(() => realpathSync(join(activeDirectory, 'log')), {
    code: 'ENOENT',
  })

  assert.equal(
    readFileSync(join(result.retained, 'log', 'activity.log.txt'), 'utf8'),
    '旧活动日志',
  )

  assert.equal(
    readFileSync(join(result.retained, 'logs', 'previous.log'), 'utf8'),
    '留在原目录',
  )

  assert.equal(readWebPort(workspace, activeDirectory), port)
  const record = JSON.parse(
    readFileSync(
      join(activeDirectory, 'logs', 'release-web-' + port + '.json'),
      'utf8',
    ),
  )
  const response = await fetch(new URL('/__coder/health', url), {
    headers: { Authorization: 'Bearer ' + record.secret },
  })

  assert.equal(response.status, 200)

  assert.equal((await response.json()).host, '127.0.0.1')
})

test('空闲端口的损坏旧记录可恢复，并发启动仅创建一个服务，重复进入复用且停止校验私有密钥', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-release-launch-test-'))
  const workspace = join(directory, 'App With Spaces')

  for (const name of ['web', 'scripts', 'config']) {
    mkdirSync(join(workspace, name), { recursive: true })
  }

  cpSync(
    new URL('../release-web.mjs', import.meta.url),
    join(workspace, 'scripts/release-web.mjs'),
  )

  cpSync(
    new URL('../../config/local.mjs', import.meta.url),
    join(workspace, 'config/local.mjs'),
  )

  cpSync(
    new URL('../local-storage-status.mjs', import.meta.url),
    join(workspace, 'scripts/local-storage-status.mjs'),
  )

  writeFileSync(
    join(workspace, 'release.json'),
    '{"id":"fixture-concurrent-release"}',
  )

  writeFileSync(
    join(workspace, 'web/index.html'),
    '<main>concurrent-release</main>',
  )
  const reservation = createNetServer()

  reservation.listen(0, '127.0.0.1')

  await once(reservation, 'listening')
  const port = reservation.address().port

  await new Promise((ready) => reservation.close(ready))
  const options = { workspace, directory: join(directory, 'private'), port }

  mkdirSync(join(options.directory, 'logs'), { recursive: true })

  writeFileSync(
    join(options.directory, 'logs/release-web-' + port + '.json'),
    '{',
  )

  context.after(async () => {
    await ensureReleaseWeb({ ...options, stop: true })

    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

    rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    })
  })

  await Promise.all([ensureReleaseWeb(options), ensureReleaseWeb(options)])
  const record = JSON.parse(
    readFileSync(
      join(options.directory, 'logs/release-web-' + port + '.json'),
      'utf8',
    ),
  )
  const origin = 'http://127.0.0.1:' + port
  const headers = { Authorization: 'Bearer ' + record.secret }
  const initial = await fetch(origin + '/__coder/health', { headers }).then(
    (response) => response.json(),
  )

  await ensureReleaseWeb(options)
  const reused = await fetch(origin + '/__coder/health', { headers }).then(
    (response) => response.json(),
  )

  assert.equal(initial.pid, reused.pid)

  assert.equal(
    (await fetch(origin + '/__coder/stop', { method: 'POST' })).status,
    403,
  )

  assert.match(
    await fetch(origin).then((response) => response.text()),
    new RegExp('concurrent-release'),
  )

  writeFileSync(join(workspace, 'release.json'), '{"id":"fixture-overwrite"}')

  if (process.platform === 'win32') {
    // A listener can accept an authenticated stop even when Windows denies the PID probe.
    const kill = process.kill.bind(process)

    context.mock.method(process, 'kill', (pid, signal) => {
      if (pid === initial.pid && signal === 0) {
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
      }

      return kill(pid, signal)
    })
  }

  assert.equal((await ensureReleaseWeb(options)).port, port)
  const newRecord = JSON.parse(
    readFileSync(
      join(options.directory, 'logs/release-web-' + port + '.json'),
      'utf8',
    ),
  )
  const updated = await fetch(origin + '/__coder/health', {
    headers: { Authorization: 'Bearer ' + newRecord.secret },
  }).then((response) => response.json())

  assert.equal(updated.releaseId, 'fixture-overwrite')

  assert.notEqual(updated.pid, initial.pid)
})

test('连续占用时端口递增，重启与停止使用实际端口，旧版本及其他应用保持运行', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-web-fallback-test-'))
  const workspace = join(directory, 'workspace')
  const privateDirectory = join(directory, 'private')

  for (const name of ['web', 'scripts', 'config']) {
    mkdirSync(join(workspace, name), { recursive: true })
  }

  for (const file of ['scripts/release-web.mjs', 'config/local.mjs']) {
    cpSync(new URL('../../' + file, import.meta.url), join(workspace, file))
  }

  cpSync(
    new URL('../local-storage-status.mjs', import.meta.url),
    join(workspace, 'scripts/local-storage-status.mjs'),
  )

  writeFileSync(join(workspace, 'release.json'), '{"id":"fixture-fallback"}')

  writeFileSync(join(workspace, 'web/index.html'), 'fallback-app')
  const foreign = createServer((_request, response) => {
    response.writeHead(403)

    response.end('foreign-app')
  })

  const old = createServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json')

    response.end(
      JSON.stringify({
        product: 'CodeR',
        workspace,
        releaseId: 'old-release',
        pid: process.pid,
      }),
    )
  })
  const target = createNetServer()
  let initialPort

  // 使用临时客户端端口范围以外的连续端口，避免健康检查的连接占用下一个候选端口。
  for (let candidate = 19006; candidate < 20000; candidate += 3) {
    try {
      foreign.listen(candidate, '127.0.0.1')

      await once(foreign, 'listening')

      old.listen(candidate + 1, '127.0.0.1')

      await once(old, 'listening')

      target.listen(candidate + 2, '0.0.0.0')

      await once(target, 'listening')

      await new Promise((ready) => target.close(ready))

      initialPort = candidate

      break
    } catch (error) {
      await Promise.all(
        [foreign, old, target]
          .filter((server) => server.listening)
          .map((server) => new Promise((ready) => server.close(ready))),
      )

      if (error.code !== 'EADDRINUSE') {
        throw error
      }
    }
  }

  assert.ok(initialPort)
  let started

  context.after(async () => {
    if (started) {
      await ensureReleaseWeb({
        workspace,
        directory: privateDirectory,
        stop: true,
      })
    }

    foreign.closeAllConnections()

    old.closeAllConnections()

    await Promise.all([
      new Promise((ready) => foreign.close(ready)),
      new Promise((ready) => old.close(ready)),
    ])

    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

    rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    })
  })

  saveWebPort(initialPort, workspace, privateDirectory)
  const options = { workspace, directory: privateDirectory }
  const results = await Promise.all([
    ensureReleaseWeb(options),
    ensureReleaseWeb(options),
  ])

  started = results[0]

  assert.equal(started.port, initialPort + 2)

  assert.deepEqual(results[1], started)

  assert.equal(readWebPort(workspace, privateDirectory), started.port)

  assert.equal(readWebPort(workspace + '-other', privateDirectory), 9006)

  assert.match(
    await fetch(started.url).then((response) => response.text()),
    new RegExp('fallback-app'),
  )

  assert.deepEqual(await ensureReleaseWeb(options), started)

  await assert.rejects(
    ensureReleaseWeb({ ...options, port: initialPort + 1, stop: true }),
    new RegExp('其他 CodeR'),
  )

  await ensureReleaseWeb({ ...options, stop: true })

  started = null

  await assert.rejects(fetch(results[0].url), new RegExp('fetch failed'))

  assert.equal(
    await fetch('http://127.0.0.1:' + initialPort).then((response) =>
      response.text(),
    ),
    'foreign-app',
  )

  assert.equal(
    (
      await fetch('http://127.0.0.1:' + (initialPort + 1)).then((response) =>
        response.json(),
      )
    ).releaseId,
    'old-release',
  )
})
