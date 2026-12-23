import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

if (process.env.MANAGED_TEST_FAIL === '1') {
  process.exit(7)
}

const timer = setInterval(() => {}, 1000)
const readiness = setTimeout(
  () => process.send?.({ type: 'cli.ready' }),
  Number(process.env.MANAGED_TEST_READY_DELAY_MS || 0),
)

process.once('disconnect', () => {
  clearInterval(timer)

  clearTimeout(readiness)

  if (process.env.MANAGED_TEST_DIRECTORY) {
    writeFileSync(
      join(process.env.MANAGED_TEST_DIRECTORY, 'stopped.txt'),
      'stopped',
      'utf8',
    )
  }
})
