import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  realpathSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseEnv } from 'node:util'
import {
  privateConfigDirectory,
  projectRoot,
  realLocation,
} from '../config/local.mjs'

/** 排除私有配置、账号、证书、依赖与可能含口令的运行产物。
 * @param path 相对项目根目录的文件路径。
 */
export function distributablePath(path) {
  const normalized = path.replaceAll('\\', '/')
  const parts = normalized.split('/')
  const name = parts.at(-1).toLowerCase()

  return (
    normalized !== 'config/update.json' &&
    normalized !==
      'apps/mobile/src/static/fonts/AlibabaPuHuiTi-3-55-RegularL3.woff2' &&
    ![
      'apps/mobile/src/static/icons/claude.svg',
      'apps/mobile/src/static/icons/claude.png',
    ].includes(normalized) &&
    !normalized.startsWith('runtime/mihomo/') &&
    parts[0] !== 'nsis-diy-package' &&
    parts[0] !== 'frpc' &&
    !parts[0].startsWith('.coder-') &&
    parts[0] !== 'update-manifest.json' &&
    !(
      parts.length === 1 &&
      new RegExp('^coder-.*\\.(?:manifest|zip)\\.json$', 'i').test(name)
    ) &&
    !(
      parts[0] === 'runtime' &&
      (new RegExp('^node(?:-(?:darwin|linux)-(?:arm64|x64))?$').test(
        parts[1] || '',
      ) ||
        ['grok', 'claude', 'gemini', 'macos-bootstrap'].includes(parts[1]))
    ) &&
    !parts.some((part) =>
      [
        '.git',
        '.cache',
        'node_modules',
        'dist',
        'unpackage',
        'certificates',
        '.hbuilderx',
        'coverage',
        '.coder',
        '.codex',
        '.claude',
        '.gemini',
        '.kimi',
        '.deepcode',
        '.deepcode-plus',
      ].includes(part.toLowerCase()),
    ) &&
    !parts.some((part) => part === '..' || part === '') &&
    !(
      new RegExp('^(?:\\.env(?:\\..*)?|.*\\.env)$').test(name) &&
      !name.endsWith('.example')
    ) &&
    !new RegExp('\\.local(?:\\.|$)').test(name) &&
    !new RegExp('^(?:auth|credentials|tokens?)\\.json$', 'i').test(name) &&
    ![
      '.npmrc',
      '.pypirc',
      '.netrc',
      'license.json',
      'license-clock.json',
    ].includes(name) &&
    ([
      'scripts/desktop-pet/xiaoma.zip',
      'scripts/windows-desktop/Microsoft.Web.WebView2.Core.dll',
      'scripts/windows-desktop/Microsoft.Web.WebView2.WinForms.dll',
      'scripts/windows-desktop/WebView2Loader.dll',
    ].includes(normalized) ||
      !new RegExp(
        '\\.(?:license|log|db|sqlite\\d*|pem|key|p12|pfx|jks|keystore|exe|dll|apk|aab|zip|7z|rar|tmp|next|previous|rollback|bak)$',
        'i',
      ).test(name))
  )
}

/** 导出当前实际源码，先扫描真实配置值，发现泄漏则不写出交付目录。
 * @param destination 不存在的交付目录，必须在项目之外。
 * @param root 源项目目录，测试可使用隔离 Git 仓库。
 * @param privateDirectory 只用于检查意外硬编码的私有密钥，不复制目录内容。
 */
export function exportSource(
  destination,
  root = projectRoot,
  privateDirectory = privateConfigDirectory(),
) {
  root = realpathSync(resolve(root))

  destination = realLocation(resolve(destination))
  const part = relative(root, destination)

  if (
    existsSync(destination) ||
    !part ||
    (!part.startsWith('..' + sep) && part !== '..' && !isAbsolute(part))
  ) {
    throw new Error('交付目录必须位于项目之外，且不能覆盖已有目录')
  }

  /** 遍历不带 Git 的已交付源码目录，目录链接不能带出项目外文件。
   * @param directory 当前源码目录。
   */
  function collectFiles(directory) {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const name = relative(root, join(directory, entry.name))
        .split(sep)
        .join('/')

      if (!distributablePath(name)) {
        return []
      }

      if (entry.isSymbolicLink()) {
        throw new Error('交付目录不包含文件链接：' + name)
      }

      return entry.isDirectory()
        ? collectFiles(join(directory, entry.name))
        : [name]
    })
  }

  const files = existsSync(join(root, '.git'))
    ? execFileSync(
        'git',
        ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
        { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      )
        .split('\0')
        .filter(Boolean)
    : collectFiles(root)
  const secrets = new Set()

  for (const path of ['agent.env', 'agent.deepseek.env', 'relay.env']
    .map((name) => join(privateDirectory, name))
    .concat(
      join(root, 'apps/pc-agent/.env'),
      join(root, 'apps/pc-agent/.env.deepseek.local'),
      join(root, 'apps/relay-server/.env'),
    )) {
    if (!existsSync(path)) {
      continue
    }

    for (const [key, value] of Object.entries(
      parseEnv(readFileSync(path, 'utf8')),
    )) {
      if (
        new RegExp('(?:TOKEN|SECRET|PASS|API_KEY)').test(key) &&
        value.length >= 4
      ) {
        secrets.add(value)
      }
    }
  }

  const selected = []

  for (const name of [...new Set(files)].sort()) {
    if (!distributablePath(name)) {
      continue
    }

    const source = join(root, name)

    if (!existsSync(source)) {
      continue
    }

    if (lstatSync(source).isSymbolicLink() || !lstatSync(source).isFile()) {
      throw new Error('交付目录不包含文件链接：' + name)
    }

    const inside = relative(root, realpathSync(source))

    if (inside.startsWith('..' + sep) || isAbsolute(inside)) {
      throw new Error('源码路径超出项目边界：' + name)
    }

    const content = readFileSync(source)

    if ([...secrets].some((secret) => content.includes(Buffer.from(secret)))) {
      throw new Error('检测到源码包含真实配置密钥，已停止导出；请检查：' + name)
    }

    selected.push({ name, content })
  }

  mkdirSync(dirname(destination), { recursive: true })

  mkdirSync(destination)

  for (const { name, content } of selected) {
    const target = join(destination, name)

    mkdirSync(dirname(target), { recursive: true })

    if (name.replaceAll('\\', '/') === 'config/remote.json') {
      writeFileSync(
        target,
        JSON.stringify(
          { relayEnabled: false, relayUrl: '', deviceId: 'my-pc' },
          null,
          2,
        ) + '\n',
      )
    } else if (
      name.replaceAll('\\', '/') === 'apps/pc-agent/config/projects.json'
    ) {
      writeFileSync(target, '[]\n')
    } else if (name.endsWith('.command')) {
      // Windows Git 可能检出 CRLF；macOS 的 shebang 和 Bash 参数必须保留 LF。
      writeFileSync(
        target,
        content
          .toString('utf8')
          .replace(new RegExp('^\\uFEFF'), '')
          .replaceAll('\r\n', '\n'),
      )
    } else {
      writeFileSync(target, content)
    }
  }

  return { directory: destination, files: selected.length }
}
