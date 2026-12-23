import { createRequire } from 'node:module'
import {
  createReadStream,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createHash } from 'node:crypto'
import { linuxNpmPath } from '../../../../scripts/platform-runtime.mjs'

export const runtimeManifest = JSON.parse(
  readFileSync(
    new URL(
      '../../../../scripts/embedding-runtime/package.json',
      import.meta.url,
    ),
    'utf8',
  ),
)
export const runtimeLockText = readFileSync(
  new URL(
    '../../../../scripts/embedding-runtime/package-lock.json',
    import.meta.url,
  ),
  'utf8',
)
export const runtimeLock = JSON.parse(runtimeLockText)
export const runtimeRevision = createHash('sha256')
  .update(runtimeLockText)
  .digest('hex')
export const runtimeTargets = [
  'win32-x64',
  'darwin-x64',
  'darwin-arm64',
  'linux-x64',
  'linux-arm64',
]
export const runtimeTarget = process.platform + '-' + process.arch

/** List locked tarballs required by the CPU installation on one supported platform.
 * @param target Operating system and CPU architecture.
 */
export function runtimePackages(target) {
  if (!runtimeTargets.includes(target)) {
    throw new Error('当前系统或 CPU 架构暂不支持本地向量推理：' + target)
  }
  const [platform, cpu] = target.split('-')

  return Object.entries(runtimeLock.packages)
    .filter(
      ([name, item]) =>
        name.startsWith('node_modules/') &&
        (!item.os || item.os.includes(platform)) &&
        (!item.cpu || item.cpu.includes(cpu)) &&
        (!item.libc || item.libc.includes('glibc')) &&
        (!item.optional ||
          (item.os?.includes(platform) && item.cpu?.includes(cpu))),
    )
    .map(([name, item]) => ({
      name,
      url: item.resolved,
      integrity: item.integrity,
      filename: runtimeArtifact(item.integrity),
    }))
}

/** Identify a trusted npm tarball by the SHA-512 digest pinned in the shipped lock.
 * @param integrity npm lock integrity string.
 */
export function runtimeArtifact(integrity) {
  if (!new RegExp('^sha512-[A-Za-z0-9+/]+={0,2}$').test(integrity)) {
    throw new Error('推理依赖缺少 SHA-512 校验信息')
  }

  return Buffer.from(integrity.slice(7), 'base64').toString('hex') + '.tgz'
}

/** Resolve the npm implementation shipped with the currently executing Node.
 * @param node Executing Node path.
 */
export function runtimeNpm(node = process.execPath) {
  if (process.platform === 'linux') {
    return linuxNpmPath(node)
  }
  const npm = [
    join(dirname(node), 'node_modules/npm/bin/npm-cli.js'),
    join(dirname(node), '../lib/node_modules/npm/bin/npm-cli.js'),
  ].find(existsSync)

  if (!npm) {
    throw new Error('缺少配套 npm，请使用 CodeR 包内 Node 启动')
  }

  return npm
}

/** Verify uploaded tarballs against trusted lock digests and populate npm's offline content cache.
 * @param files Extracted tarballs with digest-based names.
 * @param cache Private npm cache root.
 * @param npm Trusted npm entry path.
 */
export async function cacheRuntimeArtifacts(files, cache, npm) {
  const cacache = createRequire(npm)('cacache')

  for (const { path, integrity } of files) {
    await pipeline(
      createReadStream(path),
      cacache.put.stream(join(cache, '_cacache'), integrity, { integrity }),
    )
  }
}

/** Fetch a locked npm tarball using the same verified cache as npm ci.
 * @param dependency URL and integrity from the shipped lock.
 * @param destination Output path owned by the bundle builder.
 * @param cache Private npm cache root.
 * @param npm Trusted npm entry path.
 */
export async function downloadRuntimeArtifact(
  dependency,
  destination,
  cache,
  npm,
) {
  await createRequire(npm)('pacote').tarball.file(dependency.url, destination, {
    integrity: dependency.integrity,
    cache: join(cache, '_cacache'),
    preferOffline: true,
    fetchRetries: 2,
    fetchTimeout: 120_000,
  })
}

/** Retain only the CPU runtime for the selected platform; no model weights are involved.
 * @param directory Isolated npm installation stage.
 * @param platform Selected operating system.
 * @param arch Selected CPU architecture.
 */
export function pruneRuntimePlatforms(directory, platform, arch) {
  const bin = join(directory, 'node_modules/onnxruntime-node/bin/napi-v3')

  for (const system of readdirSync(bin, { withFileTypes: true })) {
    if (system.name !== platform) {
      rmSync(join(bin, system.name), { recursive: true, force: true })
    } else {
      for (const cpu of readdirSync(join(bin, system.name), {
        withFileTypes: true,
      })) {
        if (cpu.name !== arch) {
          rmSync(join(bin, system.name, cpu.name), {
            recursive: true,
            force: true,
          })
        }
      }
    }
  }

  rmSync(join(directory, 'node_modules/onnxruntime-web'), {
    recursive: true,
    force: true,
  })
  const dist = join(directory, 'node_modules/@huggingface/transformers/dist')

  for (const file of readdirSync(dist)) {
    if (!['transformers.node.mjs', 'transformers.node.cjs'].includes(file)) {
      rmSync(join(dist, file), { recursive: true, force: true })
    }
  }
}
