import { androidNativeBridge } from './nativeBridge'
import { nativeRecordingError } from './nativeRecordingError'

export interface PcmRecorder {
  stop: () => void
}

export interface PcmCallbacks {
  data: (pcm: ArrayBuffer) => void
  error: (message: string) => void
}

/** 请求 Android 麦克风权限或确认浏览器具备录音接口。 */
export async function requestMicrophone(): Promise<MediaStream | undefined> {
  // #ifdef APP-PLUS
  if (plus.os.name !== 'Android') {
    throw new Error('当前 App 语音输入支持 Android，iOS 暂未接入')
  }

  await new Promise<void>((resolve, reject) => {
    plus.android.requestPermissions(
      ['android.permission.RECORD_AUDIO'],
      (result) => {
        if (result.granted.includes('android.permission.RECORD_AUDIO')) {
          resolve()
        } else {
          reject(new Error('需要麦克风权限，请在应用设置中允许录音'))
        }
      },
      () => reject(new Error('无法申请麦克风权限')),
    )
  })

  // #endif
  // #ifdef H5
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('浏览器语音输入需要 HTTPS 或 localhost，并允许使用麦克风')
  }

  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: 16000,
        echoCancellation: true,
        noiseSuppression: true,
      },
    })
  } catch (error) {
    const name = error instanceof Error ? error.name : ''

    throw new Error(
      name === 'NotAllowedError'
        ? '需要麦克风权限，请允许浏览器使用麦克风'
        : '无法打开麦克风，请检查设备或是否被其他应用占用',
    )
  }
  // #endif
  // #ifndef APP-PLUS || H5
  throw new Error('当前平台暂不支持语音输入')
  // #endif
}

/** 采集单声道 16kHz、16 位小端 PCM，不在磁盘保存录音。
 * @param callbacks 音频分片及录音错误回调。
 * @param preparedStream 浏览器在连接前已经授权的麦克风流。
 */
export async function startPcmRecorder(
  callbacks: PcmCallbacks,
  preparedStream?: MediaStream,
): Promise<PcmRecorder> {
  // #ifdef APP-PLUS
  const bridge = androidNativeBridge()

  if (!bridge) {
    throw new Error('原生录音插件未加载，请安装重新云打包的完整 APK')
  }
  let startError: string

  try {
    startError = bridge.startRecording()
  } catch (cause) {
    throw nativeRecordingError(cause)
  }

  if (typeof startError !== 'string') {
    throw nativeRecordingError(undefined)
  }

  if (startError) {
    throw new Error(startError)
  }
  let stopped = false

  /** 解析原生已经编码的 PCM，避免让 Java byte[] 跨越 JS 桥。
   * @param raw 原生帧或读取错误的 JSON。
   */
  function deliver(raw: string) {
    const frame = JSON.parse(raw) as { audio?: string; error?: string }

    if (frame.error) {
      throw new Error(frame.error)
    }

    if (frame.audio) {
      const pcm = uni.base64ToArrayBuffer(frame.audio)

      if (!pcm.byteLength || pcm.byteLength > 6400 || pcm.byteLength % 2) {
        throw new Error('原生录音数据格式无效')
      }

      callbacks.data(pcm)
    }
  }

  /** 原生读取尾帧并释放设备，重复停止不再操作原生资源。 */
  function stopAndroid() {
    if (stopped) {
      return
    }

    stopped = true

    clearInterval(timer)

    deliver(bridge!.stopRecording())
  }

  const timer = setInterval(() => {
    try {
      deliver(bridge.readRecording())
    } catch (cause) {
      try {
        stopAndroid()
      } catch {
        // 即使尾帧无效，原生接口已经释放麦克风。
      }

      callbacks.error(cause instanceof Error ? cause.message : '麦克风录音中断')
    }
  }, 200)

  return { stop: stopAndroid }
  // #endif
  // #ifdef H5
  const stream =
    preparedStream ||
    (await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: 16000,
        echoCancellation: true,
        noiseSuppression: true,
      },
    }))
  let context: AudioContext | undefined
  let source: MediaStreamAudioSourceNode | undefined
  let processor: ScriptProcessorNode | undefined
  let stoppedWeb = false
  let samples: number[] = []

  /** 将积累的样本编码为小端 PCM 分片。 */
  function flushSamples() {
    if (!samples.length) {
      return
    }
    const pcm = new ArrayBuffer(samples.length * 2)
    const view = new DataView(pcm)

    samples.forEach((sample, index) =>
      view.setInt16(
        index * 2,
        Math.round(sample * (sample < 0 ? 32768 : 32767)),
        true,
      ),
    )

    samples = []

    callbacks.data(pcm)
  }

  /** 关闭浏览器采集节点和麦克风，重复调用不再操作资源。 */
  function stopBrowser() {
    if (stoppedWeb) {
      return
    }

    stoppedWeb = true

    flushSamples()

    if (processor) {
      processor.onaudioprocess = null

      processor.disconnect()
    }

    source?.disconnect()

    stream.getTracks().forEach((track) => track.stop())

    void context?.close().catch(() => {})
  }

  try {
    const webContext = new AudioContext()

    context = webContext

    let resumeTimer: ReturnType<typeof setTimeout> | undefined

    try {
      await Promise.race([
        webContext.resume(),
        new Promise<never>((_, reject) => {
          resumeTimer = setTimeout(
            () => reject(new Error('浏览器录音启动超时，请再次点击话筒重试')),
            5000,
          )
        }),
      ])
    } finally {
      clearTimeout(resumeTimer)
    }

    if (webContext.sampleRate < 16000 || webContext.state !== 'running') {
      throw new Error('浏览器无法启动录音，请检查麦克风权限')
    }
    const webSource = webContext.createMediaStreamSource(stream)

    source = webSource
    // ScriptProcessor 保持旧版 WebView/浏览器兼容，输出按真实采样率重采样。
    const webProcessor = webContext.createScriptProcessor(2048, 1, 1)

    processor = webProcessor
    const ratio = webContext.sampleRate / 16000
    let weight = 0
    let sum = 0

    webProcessor.onaudioprocess = (event) => {
      for (const value of event.inputBuffer.getChannelData(0)) {
        let remaining = 1

        while (remaining > 0.000001) {
          const used = Math.min(remaining, ratio - weight)

          sum += value * used

          weight += used

          remaining -= used

          if (weight >= ratio - 0.000001) {
            samples.push(Math.max(-1, Math.min(1, sum / ratio)))

            weight = 0

            sum = 0
          }

          if (samples.length === 3200) {
            flushSamples()
          }
        }
      }
    }

    stream.getAudioTracks().forEach((track) => {
      track.onended = () => {
        if (!stoppedWeb) {
          stopBrowser()

          callbacks.error('麦克风录音中断')
        }
      }
    })

    webSource.connect(webProcessor)

    webProcessor.connect(webContext.destination)

    return { stop: stopBrowser }
  } catch (error) {
    stopBrowser()

    throw error
  }
  // #endif
  // #ifndef APP-PLUS || H5
  throw new Error('当前平台暂不支持语音输入')
  // #endif
}
