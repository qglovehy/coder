import { readFileSync, writeFileSync } from 'node:fs'
import {
  uninstallInstallation,
  writeUninstallState,
} from './uninstall-core.mjs'
import { stopAndClean } from './uninstall-platform.mjs'

const [planFile, keep, resultFile] = process.argv.slice(2)
const plan = JSON.parse(readFileSync(planFile, 'utf8'))

/** 向原用户的网页报告提升权限后的真实阶段，不写入安装目录或 .coder。
 * @param status 当前阶段。
 * @param detail 操作反馈。
 */
function progress(status, detail) {
  return writeUninstallState(resultFile + '.state', { status, detail })
}

try {
  if (!['0', '1'].includes(keep)) {
    throw new Error('配置保留选项无效。')
  }

  await uninstallInstallation(plan, keep === '1', { stopAndClean }, progress)

  writeFileSync(resultFile, '{"ok":true}', { mode: 0o600 })
} catch (error) {
  try {
    await progress('failed', error.message)
  } finally {
    writeFileSync(
      resultFile,
      JSON.stringify({ ok: false, error: error.message }),
      { mode: 0o600 },
    )
  }
}
