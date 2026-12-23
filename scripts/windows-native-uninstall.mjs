import { writeFileSync } from 'node:fs'
import { prepareUninstaller } from './uninstall.mjs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Prepare the existing local uninstall service and pass its origin/token to the native UI.
 * @param sessionFile Private handoff file owned by this installer attempt.
 * @param directory User configuration directory.
 * @param prepare Existing uninstaller, replaceable for contract tests.
 */
export async function prepareNativeUninstall(
  sessionFile,
  directory,
  prepare = prepareUninstaller,
) {
  if (!sessionFile || !directory) {
    throw new Error(
      'Missing native uninstall session or configuration directory',
    )
  }
  const session = await prepare(undefined, directory, {
    openBrowser: false,
    elevateWindows: false,
  })

  if (!session.origin || !session.token) {
    throw new Error(
      'Uninstall service did not return its authenticated local origin',
    )
  }

  writeFileSync(
    sessionFile,
    JSON.stringify({ url: session.origin + '/#' + session.token }),
    { mode: 0o600, flag: 'wx' },
  )
}

// Start deletion only after this installed Node process has exited.
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await prepareNativeUninstall(...process.argv.slice(2))
}
