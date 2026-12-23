import { transport } from './transport'
import { PcmSignal } from './pcmSignal'
import { readSpeechSentences } from './speechTranscript'
import {
  requestMicrophone,
  startPcmRecorder,
  type PcmRecorder,
} from './pcmRecorder'

export interface SpeechCallbacks {
  result: (text: string) => void
  partial: (text: string) => void
  activity: (volume: number, seconds: number) => void
  error: (message: string) => void
  end: () => void
}

export interface SpeechSession {
  stop: () => void
  cancel: () => void
}

interface SpeechMessage {
  code: number
  final?: number
  sentences?: unknown
  result?: unknown
}

/** 建立腾讯云 WebSocket 会话；录音正常结束回填文字，取消时丢弃。
 * @param callbacks 最终文字、实时预览、错误和结束回调。
 */
export function startSpeechRecognition(
  callbacks: SpeechCallbacks,
): SpeechSession {
  if (transport.status.value !== 'connected') {
    throw new Error('请先连接电脑再使用语音输入')
  }
  let ended = false
  let stopping = false
  let manuallyStopped = false
  let ready = false
  let recorder: PcmRecorder | undefined
  let microphone: MediaStream | undefined
  let socket: UniApp.SocketTask | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let readyTimer: ReturnType<typeof setTimeout> | undefined
  let recordingTimer: ReturnType<typeof setTimeout> | undefined
  const sentences = new Map<number, string>()
  const signal = new PcmSignal()

  /** 按句子顺序拼接当前识别结果。 */
  function transcript() {
    return [...sentences.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, text]) => text)
      .join('')
      .trim()
  }

  /** 关闭麦克风，防止原生释放错误打断连接清理。 */
  function releaseRecorder() {
    const current = recorder

    recorder = undefined

    try {
      current?.stop()
    } catch {
      // 失效的原生录音对象仍继续清理 WebSocket。
    }

    // #ifdef H5
    microphone?.getTracks().forEach((track) => track.stop())
    // #endif
  }

  /** 结束一次识别并清理所有资源。
   * @param accept 是否允许最终文字进入草稿。
   * @param message 要展示的错误提示。
   */
  function finish(accept = false, message = '') {
    if (ended) {
      return
    }

    ended = true

    clearTimeout(timeout)

    clearTimeout(readyTimer)

    clearTimeout(recordingTimer)

    releaseRecorder()

    socket?.close({})

    if (accept && transcript()) {
      callbacks.result(transcript())
    }

    if (message) {
      callbacks.error(message)
    }

    callbacks.end()
  }

  /** 通知云端结束音频，并等待最后的识别结果。
   * @param manual 是否由用户主动停止录音。
   */
  function stop(manual = false) {
    if (ended || stopping) {
      return
    }

    manuallyStopped = manual

    releaseRecorder()

    if (ended) {
      return
    }

    stopping = true

    clearTimeout(recordingTimer)

    if (!ready) {
      finish()

      return
    }

    timeout = setTimeout(
      () => finish(false, '语音识别结果等待超时，请重试'),
      15000,
    )

    socket?.send({
      data: JSON.stringify({ type: 'end' }),
      fail: () => finish(false, '语音连接已断开，请重试'),
    })
  }

  /** 腾讯云确认握手后才采集音频，避免录音排队后突发上传。 */
  async function beginRecording() {
    try {
      const recording = await startPcmRecorder(
        {
          data: (pcm) => {
            if (!ended && !stopping) {
              const activity = signal.observe(pcm)

              callbacks.activity(activity.volume, activity.seconds)

              socket?.send({
                data: pcm,
                fail: () => finish(false, '音频上传失败，请检查网络后重试'),
              })
            }
          },
          error: (message) => finish(false, message),
        },
        microphone,
      )

      if (ended || stopping) {
        recording.stop()
      } else {
        recorder = recording

        recordingTimer = setTimeout(stop, 60000)
      }
    } catch (error) {
      finish(
        false,
        error instanceof Error ? error.message : '无法启动麦克风，请检查权限',
      )
    }
  }

  /** 获取电脑签名并打开独立的语音连接。 */
  async function connect() {
    try {
      microphone = await requestMicrophone()

      if (ended || stopping) {
        releaseRecorder()

        return
      }
      const session = await transport.request<{ url: string }>(
        'speech.session',
        {},
      )

      if (ended || stopping) {
        return
      }

      if (
        !new RegExp(
          '^wss:\\/\\/asr\\.cloud\\.tencent\\.com\\/asr\\/v2\\/\\d+\\?',
        ).test(session.url)
      ) {
        throw new Error('电脑代理返回的语音连接地址无效')
      }

      socket = uni.connectSocket({ url: session.url, complete: () => {} })

      readyTimer = setTimeout(
        () => finish(false, '腾讯云语音连接超时，请检查网络'),
        10000,
      )

      socket.onMessage((event) => {
        if (ended || typeof event.data !== 'string') {
          return
        }

        try {
          const message = JSON.parse(event.data) as SpeechMessage

          if (message.code !== 0) {
            const errors: Record<number, string> = {
              4002: '腾讯云鉴权失败，请检查电脑端 AppID 和 API 密钥',
              4003: '腾讯云语音服务未开通，请在控制台开通',
              4004: '腾讯云语音资源包已用完，请查看控制台余量',
              4005: '腾讯云账户欠费，请查看控制台',
              4006: '腾讯云语音并发超限，请稍后重试',
              4007: '音频格式不符合要求，请检查录音设备',
            }

            finish(
              false,
              errors[message.code] ||
                '腾讯云语音识别失败（' + message.code + '），请重试',
            )

            return
          }

          if (!ready) {
            ready = true

            clearTimeout(readyTimer)

            void beginRecording()
          }
          const updates = readSpeechSentences(message)

          for (const sentence of updates) {
            if (sentence.text || !sentences.has(sentence.id)) {
              sentences.set(sentence.id, sentence.text)
            }
          }

          if (updates.length) {
            callbacks.partial(transcript())
          }

          if (message.final === 1) {
            finish(
              true,
              transcript() ? '' : signal.emptyResultMessage(manuallyStopped),
            )
          }
        } catch {
          finish(false, '语音服务返回的数据无效，请重试')
        }
      })

      socket.onError(() => finish(false, '腾讯云语音连接失败，请检查网络'))

      socket.onClose(() => {
        if (!ended) {
          finish(false, '语音连接意外断开，请重试')
        }
      })
    } catch (error) {
      finish(false, error instanceof Error ? error.message : '无法连接语音服务')
    }
  }

  void connect()

  return { stop: () => stop(true), cancel: () => finish() }
}
