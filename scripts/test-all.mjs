import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const directory = join(root, 'scripts/tests')
const files = readdirSync(directory).sort()
const failures = []

/** 执行完整测试组并收集失败，单组失败后仍运行后续测试。
 * @param name 测试组名称。
 * @param program 已知测试运行程序。
 * @param args 独立传递的测试入口参数。
 */
function run(name, program, args) {
  console.log('\n运行：' + name)
  const result = spawnSync(program, args, {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
    // Node 测试也会启动 Windows PowerShell 5.1，所有 Windows 子进程统一隔离 PowerShell 7 模块目录。
    env:
      process.platform === 'win32'
        ? Object.fromEntries(
            Object.entries(process.env).filter(
              ([name]) => name.toUpperCase() !== 'PSMODULEPATH',
            ),
          )
        : process.env,
  })

  if (result.error || result.status !== 0) {
    failures.push(name)

    console.error(result.error?.message || name + ' 未通过')
  }
}

if (!process.env.npm_execpath) {
  throw new Error('请使用 npm test 运行项目全量测试。')
}

run('全部工作区', process.execPath, [
  process.env.npm_execpath,
  'run',
  'test',
  '--workspaces',
  '--if-present',
])

run('安装、交付与配置', process.execPath, [
  '--test',
  // Windows 安装用例还会启动 PowerShell、浏览器和子代理，限制同时运行的测试文件数。
  ...(process.platform === 'win32' ? ['--test-concurrency=2'] : []),
  ...files
    .filter((name) => name.endsWith('.test.mjs'))
    .map((name) => join(directory, name)),
])

if (process.platform === 'win32') {
  for (const name of files.filter((name) => name.endsWith('.test.ps1'))) {
    run(name, 'powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(directory, name),
    ])
  }
} else {
  console.log(
    '当前平台不执行 Windows PowerShell 专属测试；需在 Windows 上补充验证。',
  )
}

if (failures.length) {
  console.error('\n测试失败：' + failures.join('、'))

  process.exitCode = 1
} else {
  console.log('\n当前平台全部测试组通过。')
}
