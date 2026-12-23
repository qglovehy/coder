import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = new URL('../', import.meta.url)

/** Read the tag from the installer version, retaining a nonzero revision. */
function releaseTag() {
  const { version } = JSON.parse(
    readFileSync(new URL('nsis-diy-package/coder.json', root), 'utf8'),
  )

  if (
    typeof version !== 'string' ||
    !new RegExp('^\\d{1,5}(?:\\.\\d{1,5}){3}$').test(version)
  ) {
    throw new Error('请在 nsis-diy-package/coder.json 中填写四段数字版本号。')
  }

  const parts = version.split('.').map(Number)

  if (parts.some((part) => part > 65535)) {
    throw new Error('版本号的每一段必须在 0 到 65535 之间。')
  }

  return 'v' + (parts[3] ? parts : parts.slice(0, 3)).join('.')
}

/** Publish the selected version only after both installers and the checksum file are uploaded.
 * @param tag Version read from this checkout.
 */
function publishDraft(tag) {
  const options = { cwd: fileURLToPath(root), encoding: 'utf8' }
  const release = JSON.parse(
    execFileSync(
      'gh',
      ['release', 'view', tag, '--json', 'isDraft,assets,url'],
      options,
    ),
  )

  if (!release.isDraft) {
    console.log('该版本已发布 ' + release.url)

    return
  }

  const expectedAssets = [
    `CodeR-${tag}-windows-x64.exe`,
    `CodeR-${tag}-macos-arm64.zip`,
    'SHA256SUMS.txt',
  ]
  const uploaded = new Set(
    release.assets
      .filter((asset) => asset.state === 'uploaded' && asset.size > 0)
      .map((asset) => asset.name),
  )
  const missing = expectedAssets.filter((asset) => !uploaded.has(asset))

  if (missing.length) {
    throw new Error(
      '草稿还缺少 ' + missing.join('、') + '。请等打包上传完成后重试。',
    )
  }

  execFileSync('gh', ['release', 'edit', tag, '--draft=false'], {
    ...options,
    stdio: 'inherit',
  })
}

try {
  const tag = releaseTag()
  switch (process.argv[2]) {
    case 'tag':
      console.log(tag)
      break
    case 'publish':
      publishDraft(tag)
      break
    default:
      throw new Error('用法：node scripts/github-release.mjs tag|publish')
  }
} catch (error) {
  if (error.code === 'ENOENT' && error.path === 'gh') {
    console.error('请先安装 GitHub CLI 并运行 gh auth login。')
  } else if (!error.stderr || process.argv[2] !== 'publish') {
    console.error(error.message)
  }

  process.exitCode = 1
}
