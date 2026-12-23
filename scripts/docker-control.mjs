import { request } from 'node:http'
import { resolve } from 'node:path'

/** 通过容器内部认证通道控制固定业务服务，不访问宿主机 Docker。
 * @param action 固定的 status、stop 或 start 操作。
 * @param workspace 当前容器的程序目录。
 * @param environment 父进程注入的内部端口和随机密钥。
 */
export function controlDockerServices(
  action,
  workspace,
  environment = process.env,
) {
  if (
    !['status', 'stop', 'start'].includes(action) ||
    !environment.CODER_DOCKER_CONTROL_SECRET
  ) {
    throw new Error('容器服务控制参数无效')
  }

  return new Promise((ready, reject) => {
    const call = request(
      {
        host: '127.0.0.1',
        port: Number(environment.CODER_DOCKER_CONTROL_PORT || 19007),
        path: '/' + action,
        method: 'POST',
        signal: AbortSignal.timeout(120000),
        headers: {
          Authorization: 'Bearer ' + environment.CODER_DOCKER_CONTROL_SECRET,
          'Content-Type': 'application/json',
        },
      },
      (response) => {
        const chunks = []

        response.on('data', (chunk) => chunks.push(chunk))

        response.once('error', reject)

        response.once('end', () => {
          if (response.statusCode !== 200) {
            reject(new Error('容器服务' + action + '失败，请检查容器日志'))

            return
          }

          try {
            ready(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch (error) {
            reject(error)
          }
        })
      },
    )

    call.once('error', reject)

    call.end(JSON.stringify({ workspace: resolve(workspace) }))
  })
}
