# Linux 安装

## Docker 部署

Linux 正式交付使用 Docker 离线包，支持 amd64 和 arm64。服务器先准备 Docker Engine 和 Compose v2，上传并解压对应架构的包后执行：

```sh
sh install.sh
```

默认端口 9006，自定义或修改端口使用 `sh install.sh --port 19006`。安装完成后显示网页入口和连接口令，后续通过以下命令获取口令：

```sh
docker compose exec -T coder coder token
```

镜像内置 Codex，其他 CLI 在设置内下载。`.coder`、项目和程序分别由独立命名卷持久化，不依赖宿主机已有安装。

完整的安装、代理配置、备份边界和维护命令见 [Docker 部署说明](../docker/README.md)，实现边界见 [容器架构](docker-architecture.md)。

## 原生安装

在开发电脑运行 `npm run pack:linux`，在桌面生成 AMD64 和 ARM64 两份混淆安装 ZIP。也可使用 `npm run pack:linux:amd64` 或 `npm run pack:linux:arm64` 只生成一份。用 `-- --output-directory 路径` 指定输出目录。打包需要 Node.js 24+ 和开发依赖。缺少对应架构的 Node.js 缓存时，先执行 `npm run setup:pack`。

在 Linux 服务器上执行 `uname -m` 确认架构。`x86_64` 对应 AMD64，`aarch64` 对应 ARM64。解压对应 ZIP，进入 `CodeR` 目录，用运行服务的账号执行：

```bash
bash Start-CodeR.sh --install
```

包内自带对应架构的 Node.js、npm、Codex 和项目运行依赖。首次安装从包内解压依赖。命令完成后会输出网页地址、代理地址和连接口令，运行账号的配置默认保存在 `~/.coder`。原生安装包通过完整 ZIP 交付。
