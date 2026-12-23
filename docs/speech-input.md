# 输入框语音转文字

话筒使用腾讯云实时语音识别 V2（WebSocket），引擎固定为 `16k_zh_en_2.0`，对应中国大陆“实时语音识别 / 大模型 2.0”资源包。不是 ASR+ 说话人识别套餐，也没有开启说话人分离等增值功能。

## 使用方式

先连接电脑，点击输入框旁的话筒并允许麦克风权限。录音时显示时长、实际音量和实时文字预览；说完再次点击话筒，关闭麦克风并等待最终文字追加到原有草稿，不自动发送。每次最多录音 60 秒，结束后最多等待 15 秒。连接或权限等待过久会取消本次操作。

切换项目、切换会话、发送任务、电脑断线、进入后台、浏览器标签页隐藏和离开页面都会取消录音，取消或失败时不写入不完整结果。

## 电脑端配置

推荐在「设置 → 功能 → 语音识别」点击「配置语音识别」或「已配置 · 修改」，在弹窗中填写 AppID、SecretId、SecretKey。保存后会写入电脑代理实际使用的 `agent.env`，下一次识别立即生效，所有 CLI 共用，无需重启代理。已有凭据不回显，密钥输入框留空保留原值；取消、关闭或断线会清空手机内存中的草稿，不写入浏览器存储。

也可在电脑私有配置目录的 `agent.env` 中手动填写以下字段；旧部署继续读取原有 `apps/pc-agent/.env`：

```dotenv
TENCENT_ASR_APP_ID=填写腾讯云账号的数字AppID
TENCENT_ASR_SECRET_ID=填写SecretId
TENCENT_ASR_SECRET_KEY=填写SecretKey
```

AppID 来自腾讯云账号信息，API 密钥来自腾讯云 API 密钥管理页面。密钥仅持久保存在电脑端，不写入 manifest、APK、浏览器存储或公开仓库。手动修改文件后需要重启电脑代理；弹窗保存则会同步更新当前运行配置。「已配置」表示字段完整，实际识别仍需腾讯云校验凭据与服务权限。

手机通过已有口令认证的连接请求 `speech.session`。电脑签名使用 HMAC-SHA1、随机 voice_id、120 秒有效期，只返回可直接连接腾讯云的短时 WSS 地址，不返回 SecretKey。每个电脑连接每秒最多请求一次签名。音频从手机直接以 WSS 上传腾讯云，不经过公网中转，也不在本地落盘。

## 平台支持

- Android APK：通过本地 UTS 混编插件 `src/uni_modules/coder-native` 的 Java `NativePcmRecorder` 调用 AudioRecord。初始化优先尝试 VOICE_RECOGNITION 音源，不可用时尝试 MIC。单声道 16kHz PCM16 的 `byte[]` 始终由 Java 持有、读取和 Base64 编码，JS 只接收编码字符串并转换为 WebSocket 二进制帧，避免 Native.js 桥接把可写数组变成副本后发送全零音频。每 200ms 非阻塞读取，停止时发送尾帧。首次申请 RECORD_AUDIO 权限。

输入框音量来自实际上传 PCM 的幅度；空结果分别提示“未收到麦克风音频”“录音未采到声音”或“已收到录音但云端没有文字”。字幕解析兼容 V2 的 `sentence`、`text`、`sentence_list` 和传统 `result.voice_text_str`。设备实际麦克风转交能力仍需卓易通真机验证，静态检查不能证明设备录音成功。

- H5：HTTPS 或 localhost 页面使用 getUserMedia 与 Web Audio，同样连接腾讯云，不依赖浏览器自带的语音识别服务。按设备真实采样率重采样到 16kHz，结束时提交不足一个分片的尾部音频。
- iOS App、小程序、原生鸿蒙：当前提示暂不支持。当前需求目标是卓易通运行的 Android APK。

已移除之前的百度 Speech 模块和百度 SDK 配置，保留 Android 麦克风权限。本次新增 Java 原生代码，必须通过 HBuilderX 完整云打包 0.1.2（102）并重新安装 APK；旧安装包的热更新和普通基座无法包含 Java 插件。按项目要求没有构建安装包，Java 已使用 Android API 23 SDK 做语法和 API 类型校验，UTS 封装和云打包集成仍需实际打包确认。

### 已授权却仍提示无法启动麦克风

2026-10-02 检查本机 09:57 生成的 0.1.1 APK：RECORD_AUDIO 权限存在，但与 09:21 的 0.1.0 APK、`dist/cache/apk/__UNI__BD8F11F_cm.apk` 的全部四个 DEX 文件 SHA-256 一致，新增分享 Activity 也没有进入最终 AndroidManifest。说明此次仅替换了页面资源，仍复用了旧原生包，新增录音插件没有进入 APK。此时不能通过重新授权麦克风解决。

旧的 `dist/cache/apk` 已改名备份，使下次无法直接复用这个原生包。重新打开 HBuilderX 云打包窗口，取消“快速打包”，完整云打包并安装 0.1.2（102）。不需要反复关闭、打开麦克风权限。原生桥抛出的普通错误对象和字符串现在会被转换为明确提示，不再统一误报“请检查权限”；真正的 AudioRecord 初始化或权限错误仍保留设备原因。重新打包后的真机录音效果尚未验证。

录音封装在 `services/pcmRecorder.ts`，腾讯云协议在 `services/speechRecognition.ts`，状态与清理在 `composables/useSpeechInput.ts`，电脑签名在 `apps/pc-agent/src/services/TencentSpeech.ts`。

参考：[腾讯云实时语音识别 V2](https://cloud.tencent.com/document/product/1093/131127)、[腾讯云 SDK 句子列表示例](https://github.com/TencentCloud/tencentcloud-speech-sdk-python/blob/master/examples/asr/speakerexample.py)、[Android AudioRecord](https://developer.android.com/reference/android/media/AudioRecord)、[DCloud UTS 原生混编](https://uniapp.dcloud.net.cn/plugin/uts-plugin-hybrid.html)。
