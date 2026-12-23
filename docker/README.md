# CodeR Docker 独立部署

部署包内置 CodeR 网页、代理、Node、Git 与 Codex。Deep Code、Claude、Gemini、Grok 从「设置 → CLI 工具」下载。首次账号授权由使用者提供。

上传对应架构的 `CodeR-Docker-*-linux-amd64.tar.gz` 或 `*-arm64.tar.gz`，解压后执行：

```sh
sh install.sh
```

服务器需要正在运行的 Docker Engine、Compose v2 和 SHA256 校验工具；安装过程从包内导入镜像，不在服务器下载依赖。默认访问 `http://服务器IP:9006`，连接口令在安装输出中。首次打开网页，输入口令即可进入 CodeR。

### 使用宿主机的 7890 代理

Docker 默认使用 `http://host.docker.internal:7890` 作为宿主机代理。Compose 将该域名映射到 Docker 宿主机网关。如果容器连不上该端口，且宿主机已有监听在 `127.0.0.1:7890` 的代理，用 root 在 systemd 服务器运行安装脚本会自动配置仅绑定 Docker 网桥地址的转发并设为开机启动。最后一个 CodeR 容器卸载后，卸载脚本会清理安装器创建的转发。

可在部署目录的 `.env` 中设置 `CODER_HOST_PROXY` 来覆盖地址，或设为 `CODER_HOST_PROXY=` 来禁用此代理。修改后运行 `docker compose up -d`。通过「API 接入管理」配置的 API Key 和独立 Deep Code 的 API 请求均直连服务商。

可以从已启动的容器验证 HTTP CONNECT 是否工作。

```sh
docker compose exec -T coder curl --proxy http://host.docker.internal:7890 --noproxy '' --connect-timeout 4 --max-time 10 -fsS -o /dev/null -w 'HTTP %{http_code}\n' https://example.com
```

三个命名卷由安装命令自动创建。配置与账号保存在 `/home/node/.coder`，程序保存在 `/home/node/application`，项目保存在 `/home/node/projects`。程序卷由安装器创建并作为外部卷挂载，旧程序卷保留用于回滚。不需要手动创建或映射宿主机 `.coder`。在网页创建项目时选择 `/home/node/projects`。`docker compose down` 会保留三个卷。

首次安装或更新时，如果 `.env` 缺少 `CODER_HOST_PROJECTS`，安装脚本会写入部署目录下 `projects` 的绝对路径，并为新建目录配置容器写入权限。APP 和网页通过目录选择器的「默认项目目录」进入服务器目录，通过「项目目录」返回列表，在「服务器项目」和「容器项目」之间切换。CLI 的修改直接写回服务器，原项目卷沿用原路径。

在「设置 → 配置 → 默认项目目录」可选用挂载范围内的根目录或任意现有子目录，保存后，下次打开默认项目目录时立即生效。

如果服务器项目已经放在其他目录，从解压后的部署目录执行 `sh install.sh --projects-dir /srv/projects`。安装脚本会写入配置并重建容器。这个目录需允许容器的 node 用户（UID/GID 1000）读写。也可直接修改 `CODER_HOST_PROJECTS` 后运行 `docker compose up -d`，将值设为空可解除挂载。

资源面板同时提供「服务器 / 容器」视角。服务器内存、进程和网络来自宿主系统的只读采集挂载；容器额度来自 cgroup，容器进程和网卡独立采集，不需要 privileged、宿主 PID 模式或 Docker socket。服务器进程只读取名称和 RSS，不读取命令参数及环境变量。

```sh
docker compose ps
docker compose exec -T coder coder token
docker compose logs --tail 100 coder
docker compose restart
docker compose stop
```

默认端口为 9006，可以用 `sh install.sh --port 19006` 指定或修改。端口保存在部署目录 `.env` 中，不带参数再次安装时继续沿用。使用现有 HTTPS 反向代理时转发配置的宿主端口，并启用 WebSocket；网页和代理共用入口，WebSocket 路径为 `/agent`。

开发电脑运行 `npm run pack:docker:amd64`（或 `npm run pack:docker`）构建 x86_64 服务器用的离线包，运行 `npm run pack:docker:arm64` 构建 ARM64 服务器用的离线包。`Pack-CodeR-Release` 正式发布入口默认生成 macOS M 系列 ZIP、Linux Docker amd64 离线包，并在 Windows 上生成 x64 EXE。Docker Linux 引擎及项目依赖需就绪。

新增镜像只提供独立运行环境；已有程序卷保留原有程序版本，不会因为重建容器而降级。需要替换程序基线时应先备份卷，再按维护流程切换，不能通过删除账号卷来升级。

用完整部署包重新安装时，先结束当前任务，在原部署目录解压同架构的部署包，再执行 `sh install.sh --reset-program`。安装器使用新镜像初始化程序卷，沿用原配置卷和项目卷。启动失败时会尝试恢复原镜像和程序卷。确认安装成功后可自行清理旧程序卷。

仅停止并移除 CodeR 容器时，在部署目录运行 `docker compose down`。Docker 会保留镜像和数据卷，之后可用 `docker compose up -d` 恢复。

用 root 在使用 systemd 的服务器上运行新版 `install.sh`，安装器会启用网页卸载。打开「设置 → 配置 → 卸载 CodeR」，分别勾选程序卷、配置卷和项目卷，确认后由宿主机执行。网页会断开连接，可在服务器用 `journalctl -u 'coder-docker-uninstall-*'` 查看执行日志。

没有网页卸载服务时，可在部署目录运行 `sh uninstall.sh [--program] [--configuration] [--projects]`，输入 `UNINSTALL` 确认。两种入口都会移除容器、网络和未被占用的部署镜像。程序卷选项包括旧程序卷，未勾选的卷和直接挂载的服务器项目文件会保留。三个卷全选时一并清理本部署的配置和安装文件。

「设置 → 备份与恢复」可下载和导入配置 ZIP。新部署可在首次连接页输入本次安装生成的口令，再点击「导入配置备份」。恢复后使用备份里的连接口令，CLI 文件中的账号凭据和导出浏览器的主题、提示词及布局偏好一并恢复。ZIP 含密钥，容量上限为 32 MB。项目文件、会话历史、附件和 CLI 程序需分别保留。
