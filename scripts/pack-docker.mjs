import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  cpSync,
  mkdirSync,
  writeFileSync,
  statSync,
  existsSync,
} from 'node:fs'
import { join, basename, relative } from 'node:path'
import { projectRoot } from '../config/local.mjs'

/** 在构建前确认 Docker CLI 能连接 Linux 引擎。
 * @param execute 执行 Docker 查询的命令执行器。
 */
export async function checkDockerLinuxEngine(execute = promisify(execFile)) {
  let result

  try {
    result = await execute(
      'docker',
      ['version', '--format', '{{.Server.Os}}'],
      { timeout: 15_000, windowsHide: true },
    )
  } catch (error) {
    throw new Error(
      '无法连接 Docker 引擎。请启动 Docker，并等待 Linux 引擎就绪后重试。',
      {
        cause: error,
      },
    )
  }

  if (result.stdout.trim() !== 'linux') {
    throw new Error('Docker 打包需要 Linux 引擎。请切换到 Linux 容器后重试。')
  }
}

/** 打包离线镜像与一键安装脚本，服务器无需下载 Node、CLI 或代理内核。
 * @param payload 已编译并包含目标架构 Codex 的 Linux 程序目录。
 * @param output 用户交付目录。
 * @param options 时间、架构、模板目录及可替换命令执行器。
 */
export async function packDockerRelease(payload, output, options = {}) {
  const execute = options.execute || promisify(execFile)
  const stamp = (options.now || new Date())
    .toISOString()
    .replace(new RegExp('\\D', 'g'), '')
    .slice(0, 14)
  const root = options.root || projectRoot
  const results = []

  for (const arch of options.architectures || ['amd64']) {
    if (!['amd64', 'arm64'].includes(arch)) {
      throw new Error('Docker 交付仅支持 amd64 和 arm64')
    }
    const context = join(options.staging, 'docker-context-' + arch)
    const codexTarget =
      'runtime/codex-linux-' + (arch === 'amd64' ? 'x64' : 'arm64')

    mkdirSync(context, { recursive: true })

    cpSync(payload, join(context, 'payload'), {
      recursive: true,
      filter: (file) => {
        const name = relative(payload, file).replaceAll('\\', '/')

        return (
          !new RegExp('^runtime\\/mihomo(?:\\/|$)').test(name) &&
          (!name.startsWith('runtime/codex-linux-') ||
            name === codexTarget ||
            name.startsWith(codexTarget + '/'))
        )
      },
    })

    cpSync(join(root, 'docker/Dockerfile'), join(context, 'Dockerfile'))
    const platform = 'linux/' + arch

    const image = 'coder/server:' + stamp + '-' + arch
    const directory = join(options.staging, 'docker-' + arch)
    const file = join(
      output,
      'CodeR-Docker-' + stamp + '-linux-' + arch + '.tar.gz',
    )

    if (existsSync(file)) {
      throw new Error('Docker 部署包已存在，未覆盖：' + file)
    }

    mkdirSync(directory, { recursive: true })

    console.log('构建独立 Docker 镜像：' + platform)

    await execute(
      'docker',
      [
        'build',
        '--platform',
        platform,
        '--tag',
        image,
        ...(options.nodeImage
          ? ['--build-arg', 'NODE_IMAGE=' + options.nodeImage]
          : []),
        '--file',
        join(context, 'Dockerfile'),
        context,
      ],
      {
        timeout: 30 * 60 * 1000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      },
    )

    await execute(
      'docker',
      ['image', 'save', '--output', join(directory, 'images.tar'), image],
      { timeout: 600000, windowsHide: true },
    )
    const digest = createHash('sha256')

    for await (const chunk of createReadStream(join(directory, 'images.tar'))) {
      digest.update(chunk)
    }

    writeFileSync(
      join(directory, 'images.tar.sha256'),
      digest.digest('hex') + '  images.tar\n',
    )

    writeFileSync(join(directory, 'coder-image.txt'), image + '\n')

    writeFileSync(join(directory, 'coder-platform.txt'), platform + '\n')

    for (const name of [
      'compose.yaml',
      'install.sh',
      'uninstall.sh',
      'uninstall-host.sh',
      'host-proxy.sh',
      'README.md',
    ]) {
      cpSync(join(root, 'docker', name), join(directory, name))
    }

    await execute('tar', ['-czf', file, '-C', directory, '.'], {
      timeout: 600000,
      windowsHide: true,
    })

    results.push({ file, image, platform, size: statSync(file).size })

    console.log('已生成 Docker 一键部署包：' + basename(file))
  }

  return { file: results[0].file, images: results }
}
