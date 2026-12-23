import { openLinuxUninstaller } from '../../../../scripts/linux-web.mjs'
import { prepareUninstaller } from '../../../../scripts/uninstall.mjs'

/** 准备独立卸载网页；只返回入口，停止服务和删除仍由卸载页确认。 */
export class Uninstaller {
  private pending?: Promise<{ url: string }>

  /** 复用现有跨平台卸载器，测试可替换准备过程而不操作安装目录。
   * @param prepare 将卸载网页和运行时移到安装目录之外。
   * @param prepareLinux 激活服务器同源卸载页面。
   */
  constructor(
    private prepare = () =>
      prepareUninstaller(undefined, undefined, { openBrowser: false }),
    private prepareLinux = openLinuxUninstaller,
  ) {}

  /** 合并同时到达的打开请求，失败后允许重试。 */
  open() {
    if (process.env.CODER_DOCKER === '1') {
      throw new Error('请在部署目录运行 docker compose down 停止并移除容器')
    }

    if (!this.pending) {
      this.pending = (
        process.platform === 'linux'
          ? this.prepareLinux()
          : this.prepare().then(({ origin, token }) => ({
              url: origin + '/#' + token,
            }))
      ).finally(() => {
        this.pending = undefined
      })
    }

    return this.pending
  }
}
