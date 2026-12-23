import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
const execute = promisify(execFile)
/** Resolve the current agent user's desktop, including Windows folder redirection. */
export async function desktopDirectory() {
  if (process.platform !== 'win32') {
    return join(homedir(), 'Desktop')
  }

  const { stdout } = await execute(
    join(
      process.env.SystemRoot || 'C:/Windows',
      'System32/WindowsPowerShell/v1.0/powershell.exe',
    ),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); [Environment]::GetFolderPath("DesktopDirectory")',
    ],
    { windowsHide: true, timeout: 5000 },
  )

  return stdout.trim()
}
