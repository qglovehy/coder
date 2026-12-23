import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { parseEnv } from 'node:util'
import { createHash } from 'node:crypto'
import archiver from 'archiver'
import { pipeline } from 'node:stream/promises'
import { extractArchive } from './archive.mjs'
import { managedFile, safeName } from './package-files.mjs'

export const backupLimit = 32 * 1024 ** 2
const maxFiles = 3000
const manifestName = 'backup.json'
const browserSettingsName = 'browser-settings.json'

/** 备份配置、授权和凭据，排除运行生成的历史、缓存及可执行文件。
 * @param name 配置目录内的相对路径。
 */
function isConfiguration(name) {
  if (
    new RegExp(
      '^(?:agent(?:\\.(?:deepseek|claude|gemini|grok))?|relay|smtp)\\.env$',
      'i',
    ).test(name)
  ) {
    return true
  }

  if (
    new RegExp(
      '^(?:api-connections|remote|projects(?:\\.local)?|server-project-directory|resource-monitor|cli-startup|prompt-library|container-ready|pack\\.android\\.local|installation)\\.json$',
    ).test(name)
  ) {
    return true
  }

  if (name === 'plugins/ticket.key' || name === 'plugins/mcp.json') {
    return true
  }

  if (
    new RegExp(
      '^skills(?:\\/(?!\\.)[^/]+){1,10}\\.(?:md|json|ya?ml|toml|txt)$',
      'i',
    ).test(name)
  ) {
    return true
  }

  return new RegExp(
    '^(?:cli\\/(?:codex[23]?|deepseek|claude|grok|gemini)|agent\\/(?:deepseek|claude|grok|gemini))\\/(?:\\.(?:grok|gemini|claude)\\/)?(?:auth|config|settings(?:\\.local)?|credentials|oauth_creds|google_accounts|application_default_credentials|\\.credentials|mcp|policies)\\.(?:json|toml|ya?ml)$',
  ).test(name)
}

/** 为导出和恢复发现受支持的普通配置文件，完全忽略符号链接。
 * @param directory 私有配置或隔离解压目录。
 * @param legacy 是否读取旧代理文件以核对备份清单。
 */
function configurationFiles(directory, legacy = false) {
  const files = []

  /** 有界遍历配置白名单所需的目录层级。
   * @param prefix 已确认的相对目录。
   */
  function visit(prefix = '') {
    for (const entry of readdirSync(join(directory, prefix), {
      withFileTypes: true,
    })) {
      const name = prefix + entry.name

      if (
        entry.isFile() &&
        (isConfiguration(name) || (legacy && name === 'clash/config.json'))
      ) {
        files.push(safeName(name))
      } else if (
        entry.isDirectory() &&
        ((legacy && name === 'clash') ||
          new RegExp(
            '^(?:plugins|skills(?:\\/(?!\\.)[^/]+){0,10}|(?:cli|agent)(?:\\/(?:codex[23]?|deepseek|claude|grok|gemini)(?:\\/\\.(?:grok|gemini|claude))?)?)$',
          ).test(name))
      ) {
        visit(name + '/')
      }
    }
  }

  visit()

  return files.sort()
}

/** 计算文件摘要，用于检测备份中的损坏或遗漏。
 * @param content 原始配置文件字节。
 */
function checksum(content) {
  return createHash('sha256').update(content).digest('hex')
}

/** 下载同一版本的配置快照并写入 ZIP 清单。
 * @param directory 当前容器配置目录。
 * @param output 网页下载响应。
 * @param preferences 当前浏览器可迁移的界面设置。
 */
export async function exportDockerBackup(directory, output, preferences) {
  const files = configurationFiles(directory)
  const archive = archiver('zip')
  const inventory = {}
  let size = 0

  for (const name of files) {
    const file = managedFile(directory, name)
    const stat = lstatSync(file)

    size += stat.size

    if (
      !stat.isFile() ||
      size > backupLimit - 1024 ** 2 ||
      files.length > maxFiles
    ) {
      throw new Error('配置备份超过大小限制')
    }
    const content = readFileSync(file)

    inventory[name] = checksum(content)

    archive.append(content, { name: 'CodeR/' + name, mode: 0o600 })
  }

  if (preferences) {
    const content = JSON.stringify(preferences)

    inventory[browserSettingsName] = checksum(content)

    archive.append(content, {
      name: 'CodeR/' + browserSettingsName,
      mode: 0o600,
    })
  }

  archive.append(
    JSON.stringify({
      schema: 1,
      type: 'coder-docker-configuration',
      files: inventory,
    }),
    {
      name: 'CodeR/' + manifestName,
    },
  )

  await Promise.all([pipeline(archive, output), archive.finalize()])
}

/** 解压并验证所有配置，再由容器维护事务停止与恢复服务。
 * @param directory 当前容器配置目录。
 * @param file 收到的完整 ZIP。
 * @param services 代理校验、服务暂停、应用和重新加载接口。
 */
export async function restoreDockerBackup(directory, file, services) {
  const temporary = mkdtempSync(join(directory, '.restore-'))
  const staged = join(temporary, 'incoming')
  const previous = join(temporary, 'previous')
  let preserve = false

  try {
    const extracted = await extractArchive(file, staged, {
      maxFiles: maxFiles + 2,
      maxBytes: backupLimit,
    })
    const manifest = JSON.parse(
      readFileSync(join(staged, manifestName), 'utf8'),
    )
    const files = configurationFiles(staged, true)
    const settingsFile = join(staged, browserSettingsName)
    const settings = existsSync(settingsFile)
      ? readFileSync(settingsFile)
      : null

    if (
      manifest?.schema !== 1 ||
      manifest.type !== 'coder-docker-configuration' ||
      !manifest.files ||
      typeof manifest.files !== 'object' ||
      Array.isArray(manifest.files) ||
      extracted.files !== files.length + 1 + Number(Boolean(settings)) ||
      Object.keys(manifest.files).length !==
        files.length + Number(Boolean(settings)) ||
      !files.includes('agent.env')
    ) {
      throw new Error('请选择 CodeR 导出的 Docker 配置备份 ZIP')
    }

    for (const name of files) {
      if (checksum(readFileSync(join(staged, name))) !== manifest.files[name]) {
        throw new Error('备份文件校验失败，请重新导出')
      }
    }

    if (
      settings &&
      (settings.length > 256 * 1024 ||
        checksum(settings) !== manifest.files[browserSettingsName])
    ) {
      throw new Error('备份中的网页设置校验失败')
    }
    const preferences = settings
      ? JSON.parse(settings.toString('utf8'))
      : undefined

    const agent = join(staged, 'agent.env')
    const current = parseEnv(readFileSync(join(directory, 'agent.env'), 'utf8'))
    const next = parseEnv(readFileSync(agent, 'utf8'))

    const token = next.AGENT_TOKEN

    if (
      typeof token !== 'string' ||
      !token ||
      token.length > 2048 ||
      new RegExp('\\p{Cc}', 'u').test(token)
    ) {
      throw new Error('备份中的连接口令无效')
    }

    await services.validate?.(staged)

    if (
      next.CODEX_BIN &&
      !existsSync(next.CODEX_BIN) &&
      current.CODEX_BIN &&
      existsSync(current.CODEX_BIN)
    ) {
      const original = readFileSync(agent, 'utf8')

      writeFileSync(
        agent,
        original.replace(
          new RegExp(
            '^[ \\t]*(?:export[ \\t]+)?CODEX_BIN[ \\t]*=[^\\r\\n]*',
            'gm',
          ),
          () => 'CODEX_BIN=' + JSON.stringify(current.CODEX_BIN),
        ),
        { mode: 0o600 },
      )
    }
    const applied = []

    try {
      await services.pause()

      for (const name of files.filter((name) => name !== 'clash/config.json')) {
        const target = managedFile(directory, name)
        const saved = join(previous, name)
        const existed = existsSync(target)

        if (existed) {
          mkdirSync(dirname(saved), { recursive: true, mode: 0o700 })

          copyFileSync(target, saved)
        }

        mkdirSync(dirname(target), { recursive: true, mode: 0o700 })

        renameSync(join(staged, name), target)

        applied.push({ target, saved, existed })
      }

      await services.resume(token)

      return { token, preferences }
    } catch (error) {
      try {
        await services.pause()

        for (const { target, saved, existed } of applied.reverse()) {
          if (existed) {
            copyFileSync(saved, target)
          } else {
            rmSync(target, { force: true })
          }
        }

        await services.resume(current.AGENT_TOKEN)
      } catch (rollbackError) {
        preserve = true

        console.error('配置恢复回滚失败，原文件保存在', previous, rollbackError)

        throw new Error('恢复及回滚失败，请查看容器日志并从备份恢复', {
          cause: error,
        })
      }

      throw error
    }
  } finally {
    if (!preserve) {
      rmSync(temporary, { recursive: true, force: true })
    }
  }
}
