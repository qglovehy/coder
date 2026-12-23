import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const folder = join(process.env.GROK_TEST_HOME, '.grok')

if (process.argv.includes('logout')) {
  writeFileSync(join(folder, 'auth.json'), '{}')
} else {
  process.stderr.write(
    'To sign in, open this URL in your browser:\n\n  https://auth.x.ai/device\n\nConfirm this code in your browser:\n\n  ABCD-EFGH\n',
  )

  setTimeout(() => {
    mkdirSync(folder, { recursive: true })

    writeFileSync(
      join(folder, 'auth.json'),
      JSON.stringify({ account: { key: 'test-secret' } }),
    )
  }, 300)
}
