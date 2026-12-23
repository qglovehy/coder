import { version } from '../../../../nsis-diy-package/coder.json'

export const coderRepositoryUrl = 'https://github.com/qglovehy/coder'
const latestReleaseUrl =
  'https://api.github.com/repos/qglovehy/coder/releases/latest'

interface CoderRelease {
  tag: string
  url: string
}

/** 按发布版本格式读取三段或四段数字，尾段省略时按零比较。
 * @param value 安装器版本号或去掉 v 前缀的发布标签。
 */
function versionParts(value: string) {
  if (!new RegExp('^\\d{1,5}(?:\\.\\d{1,5}){2,3}$').test(value)) {
    return null
  }

  const parts = value.split('.').map(Number)

  return parts.every((part) => part <= 65535) ? parts : null
}

let latestCheck: Promise<CoderRelease | null> | undefined
let nextCheckAt = 0

/** 查询 GitHub 正式发布，仅返回比当前 CodeR 更新的版本。 */
async function fetchCoderRelease(): Promise<CoderRelease | null> {
  const response = await fetch(latestReleaseUrl, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(5000),
  })

  if (!response.ok) {
    throw new Error('GitHub HTTP ' + response.status)
  }

  const release: {
    tag_name?: unknown
    draft?: unknown
    prerelease?: unknown
  } | null = await response.json()

  if (
    release?.draft !== false ||
    release.prerelease !== false ||
    typeof release.tag_name !== 'string' ||
    !release.tag_name.startsWith('v')
  ) {
    return null
  }

  const available = versionParts(release.tag_name.slice(1))
  const installed = versionParts(version)

  if (!available || !installed) {
    return null
  }

  for (let i = 0; i < 4; i++) {
    const difference = (available[i] ?? 0) - (installed[i] ?? 0)

    if (difference !== 0) {
      return difference > 0
        ? {
            tag: release.tag_name,
            url: `${coderRepositoryUrl}/releases/tag/${release.tag_name}`,
          }
        : null
    }
  }

  return null
}

/** 共用本页面的查询结果，切换界面时避免重复请求，失败后允许再次查询。 */
export function checkCoderRelease() {
  if (!latestCheck || Date.now() >= nextCheckAt) {
    nextCheckAt = Date.now() + 15 * 60 * 1000

    latestCheck = fetchCoderRelease().catch(() => {
      nextCheckAt = Date.now() + 60 * 1000

      return null
    })
  }

  return latestCheck
}
