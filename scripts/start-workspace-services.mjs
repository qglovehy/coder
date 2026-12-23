import { execFile, spawn } from 'node:child_process'
import {
  mkdirSync,
  appendFileSync,
  writeFileSync,
  renameSync,
  openSync,
  closeSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  privateConfigAnchor,
  privateConfigDirectory,
  projectRoot,
} from '../config/local.mjs'
import { probeRunningAgent } from './first-start-config.mjs'
import { installingApplication } from './installation-guard.mjs'

const execute = promisify(execFile)

/** Wait for a startup helper without pipes that its background services can keep open.
 * @param program Executable for the fixed startup helper.
 * @param args Helper arguments, passed without a shell.
 * @param options Output file, working directory, environment and bounded startup timeout.
 */
export async function runStartupProcess(program, args, options) {
  const output = openSync(options.logFile, 'a', 0o600)
  let child

  try {
    child = spawn(program, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdio: ['ignore', output, output],
    })
  } finally {
    closeSync(output)
  }

  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true

    child.kill()
  }, options.timeout ?? 180000)

  timer.unref()

  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject)

      child.once('close', (code, signal) => {
        if (code === 0 && !signal && !timedOut) {
          resolve()

          return
        }

        reject(
          new Error(
            timedOut
              ? 'Startup helper timed out'
              : 'Startup helper failed: ' +
                  (signal ? 'signal ' + signal : 'exit code ' + code),
          ),
        )
      })
    })
  } finally {
    clearTimeout(timer)
  }
}

/** Start or reuse the agent and web server concurrently, without opening a browser.
 * @param options Runtime paths, optional progress file and injectable service operations.
 */
export async function startWorkspaceServices(options = {}) {
  const workspace = options.workspace || projectRoot

  if (installingApplication(workspace)) {
    return { paused: true }
  }
  const anchor = options.directory || privateConfigAnchor()
  const directory = privateConfigDirectory({ CODER_CONFIG_DIR: anchor })
  const nodePath = options.nodePath || process.execPath
  const logDirectory = join(directory, 'logs')
  const environment = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !['PSMODULEPATH', 'PATH'].includes(name.toUpperCase()),
      ),
    ),
    CODER_CONFIG_DIR: anchor,
    PATH:
      dirname(nodePath) + ';' + (process.env.PATH || process.env.Path || ''),
  }

  const started = Date.now()

  mkdirSync(logDirectory, { recursive: true, mode: 0o700 })

  /** Record durations and service names without credentials.
   * @param detail Current service phase or measured duration.
   */
  function log(detail) {
    appendFileSync(
      join(logDirectory, 'workspace-startup.log'),
      new Date().toISOString() + ' ' + detail + '\n',
      { mode: 0o600 },
    )
  }

  /** Publish the remaining service, retaining the installer's fifth step until both are ready.
   * @param detail Short progress text.
   * @param status Running or failed startup state.
   */
  function progress(detail, status = 'running') {
    if (options.progressFile) {
      const temporary = options.progressFile + '.services-next'

      writeFileSync(temporary, JSON.stringify({ step: 4, status, detail }))

      renameSync(temporary, options.progressFile)
    }
  }

  /** Run only the fixed workspace helper, keeping diagnostics in the private directory.
   * @param service Agent or web service label.
   * @param args Fixed PowerShell script and its validated runtime arguments.
   */
  async function runService(service, args) {
    const file = join(logDirectory, service + '-service-startup.log')

    try {
      await runStartupProcess(
        join(
          process.env.SystemRoot || 'C:\\Windows',
          'System32/WindowsPowerShell/v1.0/powershell.exe',
        ),
        args,
        {
          cwd: workspace,
          env: environment,
          timeout: 180000,
          logFile: file,
        },
      )
    } catch (cause) {
      appendFileSync(file, String(cause.message) + '\n', { mode: 0o600 })

      throw new Error(
        (service === 'agent' ? '电脑代理' : '网页服务') +
          '启动失败，请查看：' +
          file,
      )
    }
  }

  const run = options.runService || runService
  const base = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-WindowStyle',
    'Hidden',
    '-File',
  ]
  const agentArguments = [
    ...base,
    join(workspace, 'scripts/start-agent.ps1'),
    '-NodePath',
    nodePath,
    '-ConfigDirectory',
    anchor,
    '-AgentOnly',
  ]

  if (options.codexHome) {
    agentArguments.push('-CodexHome', options.codexHome)
  }

  if (options.restartAgent) {
    agentArguments.push('-Restart')
  }

  const webArguments = [
    ...base,
    join(workspace, 'scripts/start-mobile-chrome.ps1'),
    '-NodePath',
    nodePath,
    '-AllowLan',
    '-ReuseExisting',
    '-NoBrowser',
    '-NoPause',
  ]
  const ready = new Set()

  /** Probe authenticated ownership before reusing an agent, including a session-zero boot instance. */
  async function startAgent() {
    if (!options.restartAgent) {
      const connection = options.readConnection
        ? await options.readConnection()
        : JSON.parse(
            (
              await execute(
                nodePath,
                [
                  join(workspace, 'scripts/first-start-config.mjs'),
                  'connection',
                ],
                {
                  cwd: workspace,
                  env: environment,
                  windowsHide: true,
                  timeout: 15000,
                },
              )
            ).stdout,
          )
      const probe = await (options.probeAgent || probeRunningAgent)({
        ...connection,
        directory,
      })

      if (probe.running) {
        return
      }
    }

    await run('agent', agentArguments)
  }

  /** Keep the independent startup tasks observable and allow the other service to finish on failure.
   * @param service Name of the service being prepared.
   * @param start Start or reuse that service.
   */
  async function prepare(service, start) {
    const serviceStarted = Date.now()

    log(service + ' starting')

    await start()

    ready.add(service)

    log(service + ' ready in ' + (Date.now() - serviceStarted) + 'ms')

    progress(
      ready.size === 2
        ? '电脑代理与网页服务已就绪'
        : service === 'agent'
          ? '电脑代理已就绪，正在准备网页服务…'
          : '网页服务已就绪，正在准备电脑代理…',
    )
  }

  progress('并行启动电脑代理与网页服务…')
  const results = await Promise.allSettled([
    prepare('agent', startAgent),
    prepare('web', () => run('web', webArguments)),
  ])
  const failures = results.filter((result) => result.status === 'rejected')

  if (failures.length) {
    const detail = failures
      .map((result) =>
        result.reason instanceof Error ? result.reason.message : '服务启动失败',
      )
      .join('；')

    progress(detail, 'failed')

    log('startup failed')

    throw new Error(detail)
  }

  log('all services ready in ' + (Date.now() - started) + 'ms')

  return { ready: true }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const arguments_ = process.argv.slice(2)

  /** Read a fixed path option, rejecting missing values.
   * @param name Supported command-line option.
   */
  function option(name) {
    const index = arguments_.indexOf(name)

    if (index < 0) {
      return undefined
    }

    if (!arguments_[index + 1] || arguments_[index + 1].startsWith('--')) {
      throw new Error('缺少启动参数：' + name)
    }

    return resolve(arguments_[index + 1])
  }

  try {
    await startWorkspaceServices({
      directory: option('--directory'),
      codexHome: option('--codex-home'),
      progressFile: option('--progress-file'),
      restartAgent: arguments_.includes('--restart-agent'),
    })
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : '服务启动失败')

    process.exitCode = 1
  }
}
