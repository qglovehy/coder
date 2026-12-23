import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'coder-rag-npm-'))
const resolve = createRequire(import.meta.url).resolve
const source = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

execFileSync(
  process.execPath,
  [
    resolve('typescript/bin/tsc'),
    '-p',
    join(root, 'tsconfig.build.json'),
    '--outDir',
    join(output, 'dist'),
  ],
  { stdio: 'inherit', windowsHide: true },
)

const manifest = {
  name: source.name,
  version: source.version,
  description:
    'Local hybrid retrieval and reranking for pluggable data sources',
  type: source.type,
  engines: source.engines,
  exports: {
    '.': {
      types: './dist/index.d.ts',
      default: './dist/index.js',
    },
  },
  files: ['dist'],
  dependencies: source.dependencies,
}

copyFileSync(join(root, 'README.md'), join(output, 'README.md'))

writeFileSync(
  join(output, 'package.json'),
  JSON.stringify(manifest, null, 2) + '\n',
)

console.log(output)
