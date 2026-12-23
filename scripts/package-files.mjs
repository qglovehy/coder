import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { join, resolve, relative, isAbsolute, sep } from 'node:path'

/** Identify local embedding weights and optional inference package files.
 * @param name Relative file path in a prepared release or npm archive.
 */
export function embeddingInstallAsset(name) {
  return (
    new RegExp('\\.onnx(?:_data)?$', 'i').test(name) ||
    new RegExp(
      '(?:^|\\/)(?:embedding-models|onnxruntime-(?:node|web|common)|@huggingface\\/transformers)(?:\\/|$)',
      'i',
    ).test(name) ||
    new RegExp('(?:^|\\/)runtime\\/embedding(?:-runtime)?(?:\\/|$)', 'i').test(
      name,
    ) ||
    new RegExp('(?:^|\\/)(?:CodeR-)?multilingual-e5-[^/]+\\.zip$', 'i').test(
      name,
    )
  )
}

/** Identify desktop pet archives and artwork supplied by complete installers.
 * @param name Relative delivery path.
 */
export function desktopPetInstallAsset(name) {
  return new RegExp('^scripts\\/desktop-pet\\/.+\\.(?:png|zip)$', 'i').test(
    name,
  )
}

/** 识别旧 Mac 离线包的运行文件，供清单读取和打包过滤使用。
 * @param name 正式包中的相对路径。
 */
export function legacyMacRuntimePath(name) {
  return (
    name === 'runtime/macos-bootstrap' ||
    name.startsWith('runtime/macos-bootstrap/')
  )
}

/** 校验跨平台相对文件名，拒绝 Windows 别名、路径穿越与保留文件。
 * @param name 清单或 ZIP 内的文件名。
 */
export function safeName(name) {
  if (
    typeof name !== 'string' ||
    name.length > 500 ||
    name.includes('\\') ||
    name
      .split('/')
      .some(
        (part) =>
          !part ||
          [...part].some((character) => character.charCodeAt(0) < 32) ||
          new RegExp('[<>:"|?*]').test(part) ||
          new RegExp('[. ]$').test(part) ||
          new RegExp(
            '^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\\.|$)',
            'i',
          ).test(part),
      )
  ) {
    throw new Error('归档文件路径无效：' + name)
  }

  return name
}

/** 核对安装路径的每一级，拒绝符号链接和目录逃逸。
 * @param root 受控根目录。
 * @param name 已验证的相对路径。
 */
export function managedFile(root, name) {
  safeName(name)
  const absolute = resolve(root, name)
  const part = relative(root, absolute)

  if (!part || part.startsWith('..' + sep) || isAbsolute(part)) {
    throw new Error('归档路径超出安装目录')
  }
  let current = root

  for (const segment of name.split('/')) {
    current = join(current, segment)

    if (existsSync(current) && lstatSync(current).isSymbolicLink()) {
      throw new Error('归档路径包含链接：' + name)
    }
  }

  return absolute
}

/** 计算文件字节的校验值。
 * @param value 文件内容。
 */
export function digest(value) {
  return createHash('sha256').update(value).digest('hex')
}

/** 收集受控目录的普通文件，不跟随任何链接。
 * @param directory 已导出的干净交付目录。
 * @param prefix 内部遍历使用的相对目录。
 */
export function inventoryFiles(directory, prefix = '') {
  return readdirSync(join(directory, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const name = prefix + entry.name

      safeName(name)

      if (entry.isSymbolicLink()) {
        throw new Error('归档不允许文件链接：' + name)
      }

      return entry.isDirectory()
        ? inventoryFiles(directory, name + '/')
        : [name]
    })
    .sort()
}
