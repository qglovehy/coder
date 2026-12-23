import { existsSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadLocalAgentEnvironment } from '../../../../config/local.mjs'
import {
  AgentRestart,
  agentRestartEnvironment,
} from '../../src/services/AgentRestart'
import { prepareStorageBackupDeletion } from '../../src/services/storageMigration.mjs'

const directory = process.env.RESTART_TEST_DIRECTORY!
const configuration = join(directory, 'agent.env')
const environment = agentRestartEnvironment(process.env, configuration)

if (process.env.RESTART_TEST_PLATFORM === 'linux') {
  Object.defineProperty(process, 'platform', { value: 'linux' })
}

loadLocalAgentEnvironment(configuration)
const marker = join(directory, 'original.json')
const backup = process.env.RESTART_TEST_BACKUP

if (existsSync(marker)) {
  writeFileSync(
    join(directory, 'replacement.json'),
    JSON.stringify({
      pid: process.pid,
      previousPid: JSON.parse(readFileSync(marker, 'utf8')).pid,
      value: process.env.RESTART_TEST_VALUE,
      binary: process.env.CODEX_BIN,
      backupRetained: backup ? existsSync(backup) : undefined,
    }),
  )

  setInterval(() => {}, 1000)
} else {
  writeFileSync(
    marker,
    JSON.stringify({ pid: process.pid, binary: process.env.CODEX_BIN }),
  )

  writeFileSync(
    configuration,
    'RESTART_TEST_VALUE=after\nCODEX_BIN=' +
      JSON.stringify(
        join(directory, 'latest-codex.exe').replaceAll('\\', '/'),
      ) +
      '\n',
  )
  const deletion = backup
    ? await prepareStorageBackupDeletion(
        process.env.RESTART_TEST_BACKUP_ID,
        backup,
      )
    : undefined

  if (backup) {
    openSync(join(backup, 'logs', 'retained.log'), 'a')
  }

  const restart = new AgentRestart(
    async () => {
      if (backup && !existsSync(join(backup, 'logs', 'retained.log'))) {
        process.exit(2)
      }

      process.exit(0)
    },
    environment,
    directory,
    process.env.RESTART_TEST_PLATFORM === 'linux'
      ? async () => false
      : undefined,
  )
  const first = restart.restart(undefined, deletion)

  if (restart.restart(undefined, deletion) !== first) {
    throw new Error('重复重启请求未合并')
  }

  await first
}
