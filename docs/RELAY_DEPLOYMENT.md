# 宝塔公网 WebSocket 中转

手机连接中转，电脑主动连接中转。Codex、文件读取和任务执行始终在电脑；服务器只转发消息。每个手机映射为独立的本地代理连接，使用电脑原有的 `AGENT_TOKEN` 认证，会话订阅仍相互隔离。电脑网络变化时主动退避重连；旧手机连接会关闭，手机重新认证和读取会话，不自动重放写操作。

## 1. 公网地址配置

仓库的 `config/remote.json` 默认关闭中转，地址留空。启用时修改电脑私有配置目录下的 `remote.json`，并把示例域名换成自己的域名。运行 `npm run config:where` 可查看私有配置目录。

```json
{
  "relayEnabled": true,
  "relayUrl": "ws://relay.example.com:8788",
  "deviceId": "my-pc"
}
```

示例以 8788 端口演示，启用后电脑会主动连接中转。服务器与密钥都准备好之后再设为 `relayEnabled: true`。给不同电脑配置各自的 `deviceId`，同一标识只允许一个电脑进程注册。域名、端口或协议变更时，同时更新电脑私有配置和手机已保存的连接地址。

WS 和 HTTP 示例用于连通测试。公网 WS 会明文传输口令与业务内容，正式使用在宝塔申请 SSL 证书后，将 `relayUrl` 改为 `wss://你的域名`。HTTPS H5 页面也必须使用 WSS。

## 2. 在宝塔安装中转

仅上传仓库的 `apps/relay-server` 内容到服务器，例如 `/www/wwwroot/coder-relay`。该服务是独立 Node.js 项目，不需要上传 mobile、pc-agent、会话目录或 Codex 登录配置。

在宝塔安装 Node.js 22.12 或更新版本，终端执行：

```bash
cd /www/wwwroot/coder-relay
npm ci --omit=dev
cp .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

将生成的随机密钥填入服务器 `.env` 的 `RELAY_SECRET=`，使用 `RELAY_HOST=0.0.0.0`、`RELAY_PORT=8788`。真实 `.env` 不提交到 Git。此注册密钥仅供服务器和电脑使用；手机继续填写电脑终端显示的连接口令，两者不是同一个配置项。

若采用宝塔 PM2 自定义添加，启动文件为 `src/main.mjs`、运行目录为中转项目根目录，参数留空。在环境变量中逐行填写 `NODE_ENV=production`、`RELAY_HOST=0.0.0.0`、`RELAY_PORT=8788` 和 `RELAY_SECRET=实际密钥`，由面板直接注入变量；修改已有项目后重启使其生效。该方式无需 `.env` 加载参数。

先验证启动：

```bash
npm start
```

另一个终端执行 `curl http://127.0.0.1:8788/healthz`，应返回 `{"ok":true}`。中转只需要安装依赖，不需要构建。

在宝塔 Node.js 项目管理中设置项目路径为该目录、启动命令为 `npm start`，由面板保持一个运行实例。也可选用 PM2，二者选一种即可：

```bash
npm install -g pm2
mkdir -p logs
pm2 start deploy/ecosystem.config.cjs
pm2 startup
pm2 save
```

`pm2 startup` 会输出适合服务器的系统服务安装命令，需要按终端提示执行该命令，然后执行 `pm2 save`，服务器重启后才能恢复服务。已有 PM2 时无需重复安装。PM2 示例读取此目录的 `.env`，单实例运行；不要开启 cluster，否则不同进程的连接状态不能互通。直接 `npm start` 只启动进程，不提供崩溃自动重启；正式部署需要使用这里的 PM2 配置或宝塔已开启的进程守护。

## 3. 开放公网直连端口

在宝塔防火墙与阿里云 ECS 安全组入方向放行 TCP 8788。电脑的 8787 无需开放公网。服务器应监听 `0.0.0.0:8788`，可执行 `ss -lntp | grep ':8788'` 检查；若仍是 `127.0.0.1:8788`，修改 PM2 环境变量后重启。

访问 `http://relay.example.com:8788/healthz` 应返回 `{"ok":true}`，然后再接入电脑与手机。公网直连不需要配置 Nginx，服务健康仅确认入口连通，不代表电脑已经注册。

### 可选：通过 Nginx 的 80/443 端口接入

如果之后改用 Nginx 入口，将中转 `RELAY_HOST` 改为 `127.0.0.1`、重启服务，并把 `relayUrl` 改为 `ws://relay.example.com` 或配置证书后的 `wss://你的域名`。手机已保存的地址也需同步修改。

在宝塔为你自己的域名启用站点和证书。在网站已有的 `server { ... }` 中加入 `deploy/nginx-locations.conf` 的内容，检查 Nginx 配置通过后重载。保留该站点已有页面、SSL 等其他配置；不要把整个网站配置替换成片段。

WS 必须传递 `Upgrade` 与 `Connection` 请求头。75 秒读超时配合 30 秒 WebSocket 心跳，避免空闲时误断开；配置依据 [Nginx 官方 WebSocket 文档](https://nginx.org/en/docs/http/websocket.html)。宝塔面板也提供 [WebSocket 反向代理设置](https://docs.bt.cn/user-guide/site/php/site-config/reverse-proxy/)。

访问 `http://relay.example.com/healthz` 验证反代，应返回 `{"ok":true}`。公网只通过站点的 80/443 端口接入，中转 8788 保持本机监听，电脑的 8787 无需开放公网。

## 4. 电脑接入

在私有配置目录的 `remote.json` 中启用中转，并填写自己的地址和设备标识。在同一目录的 `agent.env` 中填写：

```dotenv
RELAY_SECRET=宝塔配置的同一份实际中转密钥
AGENT_TOKEN=手机使用的另一份固定连接口令
```

首次启动会生成连接口令。需要固定口令时，可以在 `agent.env` 里设置 `AGENT_TOKEN`。密钥只保存在私有环境配置中。文件配置完成后，在项目根目录执行 `npm run agent`。

终端环境变量优先于本地文件，仍可临时覆盖：

```powershell
$env:RELAY_SECRET = '服务器 .env 中同一份随机注册密钥'
$env:AGENT_TOKEN = '手机使用的另一份足够长的随机连接口令'
npm run agent
```

电脑注册成功后输出：

```text
公网中转已连接：ws://relay.example.com:8788/ws/my-pc
```

也可使用环境变量 `RELAY_URL`、`RELAY_DEVICE_ID` 覆盖文件配置，便于多电脑部署。启用中转需要 `RELAY_SECRET`；未启用时不影响原局域网模式。

## 5. 手机连接

在手机的连接弹窗填写自己的中转地址和电脑标识，例如 `wss://relay.example.com/ws/my-pc`。口令使用电脑代理显示的连接口令。保存后即可从不同网络连接。

电脑关闭或未注册时显示电脑不在线；手机口令错误不能读取项目、目录或会话。中转注册密钥错误和电脑标识被占用会在电脑终端提示，此时修正配置后重新启动电脑代理。

若电脑中转反复断开，依次核对服务器进程、公网 `:8788/healthz`、防火墙和安全组、密钥、网络，以及是否设置了覆盖文件配置的旧 `RELAY_URL`。通过 Nginx 接入时还需检查 Upgrade 配置。仅服务健康不代表电脑已连接，需以电脑终端“公网中转已连接”确认。当前实现支持单实例中转和最多 32 个手机通道/电脑，尚不支持服务器多实例负载均衡。

## 6. 崩溃日志与自动重启

中转不记录正常启动、正常关闭、连接成功、正常断开或消息正文。异常日志使用一行一条的 JSON，含 UTC 时间、等级和事件名；WebSocket 错误额外提供电脑标识、角色、关闭码或错误码。对应路径的 Nginx 普通访问日志也关闭，Nginx 错误日志沿用网站原配置。

启动失败、未捕获异常、未处理 Promise 拒绝和关闭失败会同步记录后以退出码 1 结束，由 PM2 重启。详细记录包括异常类型、错误码、异常消息、调用栈、`cause` 原始原因链及聚合异常、异常来源、PID、Node 版本、系统和架构、运行时长、内存使用量、CPU 使用量，以及中转连接数量、电脑数量和待发送缓冲区大小。异常栈最多 128KB、原因链最多八层，避免错误对象自身循环导致记录失败；已配置的密钥在异常消息和栈中脱敏，不输出环境变量或请求头。

按提供的 PM2 配置启动后，日志保存在项目目录的 `logs/relay-error.log`。普通输出不落盘，日志目录不提交到 Git。直接 `npm start` 的异常只写到终端标准错误，文件留存由 PM2 或面板日志收集负责。

在中转项目目录查看：

```bash
pm2 logs coder-relay --err --lines 100
tail -n 100 logs/relay-error.log
pm2 describe coder-relay
```

`deploy/ecosystem.config.cjs` 配置了崩溃后延迟 2 秒重启、内存超过 256MB 时重启、单实例运行、就绪通知及关闭超时。连续十次运行不足十秒就退出会停止重试，避免错误密钥、端口占用等配置问题反复刷日志；修正配置后执行 `pm2 restart deploy/ecosystem.config.cjs`。这些参数参考 [PM2 配置文档](https://pm2.keymetrics.io/docs/usage/application-declaration/)。

配置异常日志轮转，达到 10MB 后轮转，保留七份旧日志并压缩：

```bash
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 7
pm2 set pm2-logrotate:compress true
```

轮转模块定时检查大小，因此 10MB 是触发阈值，不能作为严格的磁盘占用上限。配置依据 [PM2 日志文档](https://pm2.keymetrics.io/docs/usage/log-management/) 和 [pm2-logrotate 参数说明](https://github.com/keymetrics/pm2-logrotate)。

如果进程因操作系统 OOM 或 SIGKILL 被强制终止，JavaScript 没有机会写出最后一条崩溃记录；需结合运行 PM2 用户的 `$HOME/.pm2/pm2.log` 中退出码、信号和重启记录，以及服务器 `journalctl -k` 的系统记录定位。Node 自身的内存耗尽诊断仍由标准错误收集。当前验证了独立测试进程的异常退出、详细日志和正常运行无日志；实际宝塔上的 PM2 重启、开机恢复及轮转需部署后验证。
