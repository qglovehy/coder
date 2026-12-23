import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import {
  cacheRuntimeArtifacts,
  pruneRuntimePlatforms,
  runtimeLockText,
  runtimeManifest,
  runtimeNpm,
  runtimePackages,
  runtimeRevision,
  runtimeTarget,
  type RuntimeArtifact,
} from './embeddingRuntimePackages.mjs'

const execute = promisify(execFile)

/** Install the optional inference packages in private storage. */
export class KnowledgeRuntime {
  private installing?: Promise<void>
  private marker: string

  /** Set the installation root and the native package validation boundary.
   * @param root Private runtime directory.
   * @param command Subprocess runner for npm and native import validation.
   */
  constructor(
    private root: string,
    private command = execute,
  ) {
    this.marker = join(root, runtimeTarget + '-' + runtimeRevision + '.json')
  }

  /** Locate the entry point published by a successful install. */
  private installedEntry() {
    try {
      const folder = JSON.parse(readFileSync(this.marker, 'utf8'))

      if (
        typeof folder === 'string' &&
        new RegExp('^\\.install-[a-zA-Z0-9]{6}$').test(folder)
      ) {
        const entry = this.entry(join(this.root, folder))

        if (existsSync(entry)) {
          return entry
        }
      }
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'ENOENT' &&
        !(error instanceof SyntaxError)
      ) {
        throw error
      }
    }
  }

  /** Report readiness without loading native code. */
  get ready() {
    return Boolean(this.installedEntry())
  }

  /** Resolve the pinned CPU inference entry.
   * @param directory Isolated installation directory.
   */
  private entry(directory: string) {
    return join(
      directory,
      'node_modules/@huggingface/transformers/dist/transformers.node.mjs',
    )
  }

  /** Load the runtime published for this operating system and lock. */
  async load(): Promise<typeof import('@huggingface/transformers')> {
    const entry = this.installedEntry()

    if (!entry) {
      throw new Error('请先下载向量检索模型和推理运行库')
    }

    return import(pathToFileURL(entry).href)
  }

  /** Install from the registry or an already verified offline bundle.
   * @param artifacts Complete offline package set, if supplied.
   */
  ensure(artifacts?: RuntimeArtifact[]) {
    if (this.ready) {
      return Promise.resolve()
    }

    this.installing ??= this.install(artifacts).finally(() => {
      this.installing = undefined
    })

    return this.installing
  }

  /** Verify native dependencies before publishing the runtime for readers.
   * @param artifacts Optional offline package set.
   */
  private async install(artifacts?: RuntimeArtifact[]) {
    const packages = runtimePackages(runtimeTarget)
    const npm = runtimeNpm()
    const [platform, cpu] = runtimeTarget.split('-')

    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const stage = await mkdtemp(join(this.root, '.install-'))
    const marker = this.marker + '.' + randomUUID()
    const cache = artifacts
      ? join(stage, 'offline-cache')
      : join(this.root, 'cache')
    let published = false

    try {
      if (artifacts) {
        const supplied = new Set(artifacts.map(({ integrity }) => integrity))

        if (packages.some(({ integrity }) => !supplied.has(integrity))) {
          throw new Error('离线包缺少推理运行库文件')
        }

        await cacheRuntimeArtifacts(artifacts, cache, npm)
      }

      writeFileSync(
        join(stage, 'package.json'),
        JSON.stringify(runtimeManifest),
      )

      writeFileSync(join(stage, 'package-lock.json'), runtimeLockText)

      await this.command(
        process.execPath,
        [
          npm,
          'ci',
          '--omit=dev',
          '--include=optional',
          '--ignore-scripts',
          '--no-bin-links',
          '--no-audit',
          '--no-fund',
          '--cache=' + cache,
          '--os=' + platform,
          '--cpu=' + cpu,
          '--libc=glibc',
          '--registry=https://registry.npmjs.org',
          '--@huggingface:registry=https://registry.npmjs.org',
          '--@img:registry=https://registry.npmjs.org',
          ...(artifacts ? ['--offline'] : []),
        ],
        {
          cwd: stage,
          timeout: 20 * 60_000,
          maxBuffer: 4 * 1024 ** 2,
          windowsHide: true,
        },
      ).catch(() => {
        throw new Error(
          artifacts
            ? '离线推理运行库安装失败，请检查 ZIP 是否完整'
            : '推理运行库下载失败，请重试或导入离线 ZIP',
        )
      })

      pruneRuntimePlatforms(stage, platform, cpu)

      await this.command(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          'await import(process.argv[1])',
          pathToFileURL(this.entry(stage)).href,
        ],
        { cwd: stage, timeout: 60_000, windowsHide: true },
      ).catch(() => {
        throw new Error('推理运行库无法在此电脑上加载')
      })

      if (artifacts) {
        await rm(cache, { recursive: true, force: true })
      }

      writeFileSync(marker, JSON.stringify(basename(stage)), { mode: 0o600 })

      if (!this.ready) {
        try {
          await rename(marker, this.marker)

          published = true
        } catch (error) {
          if (!this.ready) {
            throw error
          }
        }
      }
    } finally {
      await rm(marker, { force: true })

      if (!published) {
        await rm(stage, { recursive: true, force: true })
      }
    }
  }
}
