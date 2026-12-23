import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  realpathSync,
  lstatSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { privateConfigDirectory, projectRoot } from '../config/local.mjs'

/** 判断目标是否位于给定目录内。
 * @param path 已解析的目标路径。
 * @param directory 已解析的边界目录。
 */
function within(path, directory) {
  const part = relative(directory, path)

  return (
    part === '' ||
    (!part.startsWith('..' + sep) && part !== '..' && !isAbsolute(part))
  )
}

/** 将项目内的 CLI 路径转换为可随项目移动的相对路径，去除历史默认账号目录覆盖。
 * @param content 原环境配置全文，不输出其内容。
 * @param root 当前项目根目录。
 */
export function portableEnvironment(content, root) {
  const values = parseEnv(content)
  const oldHomes = {
    CODER_CODEX_HOME: join(homedir(), '.coder-agent'),
  }
  const overrides = new Map()

  for (const key of ['CODEX_BIN', 'DEEPCODE_BIN']) {
    if (
      values[key] &&
      isAbsolute(values[key]) &&
      within(resolve(values[key]), root)
    ) {
      overrides.set(
        key,
        './' + relative(root, values[key]).split(sep).join('/'),
      )
    }
  }

  for (const [key, legacy] of Object.entries(oldHomes)) {
    if (
      values[key] &&
      resolve(values[key]).toLowerCase() === resolve(legacy).toLowerCase()
    ) {
      overrides.set(key, '')
    }
  }

  return content.replace(
    new RegExp('^(\\s*(?:export\\s+)?)([A-Z_]+)\\s*=.*$', 'gm'),
    (line, prefix, key) =>
      overrides.has(key)
        ? prefix + key + '=' + JSON.stringify(overrides.get(key))
        : line,
  )
}

/** 将配置集中到用户目录，先校验全部冲突，再校验副本并移除原私有文件。
 * @param root 要迁移的项目根目录，测试可传入隔离目录。
 * @param destination 用户私有配置目录，必须位于项目之外。
 */
export function migrateConfiguration(
  root = projectRoot,
  destination = privateConfigDirectory(),
) {
  root = realpathSync(resolve(root))

  destination = resolve(destination)

  mkdirSync(destination, { recursive: true, mode: 0o700 })

  destination = realpathSync(destination)

  if (within(destination, root) || within(root, destination)) {
    throw new Error('私有配置目录必须与项目目录相互独立，不能嵌套')
  }

  const entries = [
    ['apps/pc-agent/.env', 'agent.env'],
    ['apps/pc-agent/.env.deepseek.local', 'agent.deepseek.env'],
    ['apps/relay-server/.env', 'relay.env'],
    ['apps/mobile/pack.android.local.json', 'pack.android.local.json'],
    ['apps/pc-agent/config/projects.local.json', 'projects.local.json'],
    [
      'apps/pc-agent/config/projects.local.json.order.json',
      'projects.local.json.order.json',
    ],
    [
      'apps/pc-agent/config/projects.local.json.hidden.json',
      'projects.local.json.hidden.json',
    ],
    ['apps/pc-agent/config/projects.json', 'projects.json', '[]\n'],
    [
      'config/remote.json',
      'remote.json',
      '{\n  "relayEnabled": false,\n  "relayUrl": "",\n  "deviceId": "my-pc"\n}\n',
    ],
  ]
  const plan = []

  for (const [sourceName, targetName, replacement] of entries) {
    const source = join(root, sourceName)
    const target = join(destination, targetName)

    if (!existsSync(source)) {
      continue
    }

    if (
      lstatSync(source).isSymbolicLink() ||
      (existsSync(target) && lstatSync(target).isSymbolicLink())
    ) {
      throw new Error('配置迁移不处理文件链接：' + sourceName)
    }

    if (!within(realpathSync(source), root)) {
      throw new Error('配置路径超出项目目录：' + sourceName)
    }

    const original = readFileSync(source, 'utf8')
    const content = targetName.endsWith('.env')
      ? portableEnvironment(original, root)
      : original

    if (
      replacement !== undefined &&
      JSON.stringify(JSON.parse(original)) ===
        JSON.stringify(JSON.parse(replacement))
    ) {
      continue
    }

    if (existsSync(target) && readFileSync(target, 'utf8') !== content) {
      throw new Error(
        '目标已有不同配置，未覆盖任何源文件，请先合并：' + targetName,
      )
    }

    plan.push({ source, target, content, original, replacement })
  }

  for (const item of plan) {
    if (readFileSync(item.source, 'utf8') !== item.original) {
      throw new Error('源配置已变化，保留原文件，请重新迁移')
    }

    if (!existsSync(item.target)) {
      writeFileSync(item.target, item.content, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      })
    }

    if (
      readFileSync(item.target, 'utf8') !== item.content ||
      readFileSync(item.source, 'utf8') !== item.original
    ) {
      throw new Error(
        '迁移校验失败或源文件已变化，保留原配置，请检查：' + item.source,
      )
    }
  }

  for (const item of plan) {
    if (
      readFileSync(item.source, 'utf8') !== item.original ||
      readFileSync(item.target, 'utf8') !== item.content
    ) {
      throw new Error('配置迁移期间文件被更改，保留尚未迁移的源文件')
    }

    if (item.replacement === undefined) {
      if (readFileSync(item.source, 'utf8') !== item.original) {
        throw new Error('源配置已变化，保留原文件，请重新迁移')
      }

      unlinkSync(item.source)
    } else {
      writeFileSync(item.source, item.replacement, 'utf8')
    }
  }

  return { directory: destination, migratedFiles: plan.length }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  console.log(JSON.stringify(migrateConfiguration()))
}
