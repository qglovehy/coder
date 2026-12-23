import assert from 'node:assert/strict'
import test from 'node:test'
import { installAndroidNativeBridge } from '../src/services/nativeBridge'
import {
  receiveNativeShares,
  type IncomingShareBatch,
} from '../src/services/nativeShares'
import { startPcmRecorder } from '../src/services/pcmRecorder'
import { nativeRecordingError } from '../src/services/nativeRecordingError'
import { PcmSignal } from '../src/services/pcmSignal'
import { readSpeechSentences } from '../src/services/speechTranscript'
import {
  captureAndroidShare,
  sharedText,
  takeSharedFiles,
} from '../src/services/incomingShares'

test('UTS 普通错误对象与字符串不会被误报为麦克风权限失败', async (context) => {
  installAndroidNativeBridge({
    startRecording: () => {
      throw {
        errMsg: 'ClassNotFoundException: uts.sdk.modules.coderNative.IndexKt',
      }
    },
    readRecording: () => '{}',
    stopRecording: () => '{}',
    pendingShares: () => '[]',
    acknowledgeShare: () => {},
  })

  context.after(() => installAndroidNativeBridge(undefined))

  await assert.rejects(
    startPcmRecorder({ data: () => {}, error: () => {} }),
    new RegExp('录音原生插件未包含或加载失败'),
  )

  assert.match(
    nativeRecordingError('AudioRecord occupied').message,
    new RegExp('occupied'),
  )

  assert.match(
    nativeRecordingError({ message: 'SecurityException: RECORD_AUDIO' })
      .message,
    new RegExp('SecurityException: RECORD_AUDIO'),
  )
})

test('原生录音入口返回无效值时明确要求完整打包', async (context) => {
  installAndroidNativeBridge({
    startRecording: () => undefined as unknown as string,
    readRecording: () => '{}',
    stopRecording: () => '{}',
    pendingShares: () => '[]',
    acknowledgeShare: () => {},
  })

  context.after(() => installAndroidNativeBridge(undefined))

  await assert.rejects(
    startPcmRecorder({ data: () => {}, error: () => {} }),
    new RegExp('取消快速打包'),
  )
})

test('原生编码的非零录音和尾帧完整进入 WebSocket 音频回调', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval'] })
  const samples = new ArrayBuffer(4)
  const view = new DataView(samples)

  view.setInt16(0, 4096, true)

  view.setInt16(2, -8192, true)
  const encoded = JSON.stringify({
    audio: Buffer.from(samples).toString('base64'),
  })
  const frames: ArrayBuffer[] = []
  let stops = 0
  const previousUni = Object.getOwnPropertyDescriptor(globalThis, 'uni')

  Object.defineProperty(globalThis, 'uni', {
    configurable: true,
    value: {
      base64ToArrayBuffer: (value: string) => {
        const bytes = Buffer.from(value, 'base64')

        return bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.length,
        )
      },
    },
  })

  installAndroidNativeBridge({
    startRecording: () => '',
    readRecording: () => encoded,
    stopRecording: () => {
      stops++

      return encoded
    },
    pendingShares: () => '[]',
    acknowledgeShare: () => {},
  })

  context.after(() => {
    installAndroidNativeBridge(undefined)

    if (previousUni) {
      Object.defineProperty(globalThis, 'uni', previousUni)
    } else {
      Reflect.deleteProperty(globalThis, 'uni')
    }
  })
  const recorder = await startPcmRecorder({
    data: (pcm) => frames.push(pcm),
    error: (message) => assert.fail(message),
  })

  context.mock.timers.tick(200)

  recorder.stop()

  recorder.stop()

  assert.equal(stops, 1)

  assert.equal(frames.length, 2)

  assert.equal(new DataView(frames[0]).getInt16(0, true), 4096)

  assert.equal(new DataView(frames[1]).getInt16(2, true), -8192)
})

test('原生分享批次在交给输入框后才确认，确认重试不重复回填', (context) => {
  const received: IncomingShareBatch[] = []
  const confirmed: string[] = []
  const raw = JSON.stringify([
    {
      id: 'native-share-test-1',
      text: '图片说明',
      files: [
        {
          path: 'file:///data/user/0/com.coder.app/files/codex-share-cache/test.cache',
          name: '截图.png',
          mime: 'image/png',
          size: 12,
        },
      ],
    },
  ])

  installAndroidNativeBridge({
    startRecording: () => '',
    readRecording: () => '{}',
    stopRecording: () => '{}',
    pendingShares: () => raw,
    acknowledgeShare: (id) => {
      assert.equal(received.length, 1)

      confirmed.push(id)
    },
  })

  context.after(() => installAndroidNativeBridge(undefined))

  assert.equal(
    receiveNativeShares((batch) => received.push(batch)),
    true,
  )

  assert.equal(received[0].files[0].name, '截图.png')

  assert.ok(received[0].files[0].preview.startsWith('file:///'))

  assert.equal(received[0].text, '图片说明')

  receiveNativeShares((batch) => received.push(batch))

  assert.equal(received.length, 1)

  assert.deepEqual(confirmed, ['native-share-test-1', 'native-share-test-1'])
})

test('App 分享捕获直接消费原生缓存，不再读取 DCloud 主 Activity 的旧 Intent', (context) => {
  const previousPlus = Object.getOwnPropertyDescriptor(globalThis, 'plus')

  Object.defineProperty(globalThis, 'plus', {
    configurable: true,
    value: {
      os: { name: 'Android' },
      android: { invoke: () => assert.fail('不应读取主 Activity Intent') },
    },
  })

  installAndroidNativeBridge({
    startRecording: () => '',
    readRecording: () => '{}',
    stopRecording: () => '{}',
    pendingShares: () =>
      JSON.stringify([
        {
          id: 'native-share-test-2',
          text: '分享回自己',
          files: [
            {
              path: 'file:///data/user/0/app/files/codex-share-cache/self.cache',
              name: '自己截图.jpg',
              mime: 'image/jpeg',
              size: 32,
            },
          ],
        },
      ]),
    acknowledgeShare: () => {},
  })

  context.after(() => {
    installAndroidNativeBridge(undefined)

    takeSharedFiles()

    sharedText.value = ''

    if (previousPlus) {
      Object.defineProperty(globalThis, 'plus', previousPlus)
    } else {
      Reflect.deleteProperty(globalThis, 'plus')
    }
  })

  captureAndroidShare()

  assert.equal(takeSharedFiles()[0].name, '自己截图.jpg')

  assert.equal(sharedText.value, '分享回自己')
})

test('区分没有录音数据、静音 PCM 和有声音但云端返回空结果', () => {
  const signal = new PcmSignal()

  assert.match(signal.emptyResultMessage(), new RegExp('未收到麦克风音频'))

  assert.equal(signal.emptyResultMessage(true), '')

  signal.observe(new ArrayBuffer(6400))

  assert.equal(signal.emptyResultMessage(), '')
  const pcm = new ArrayBuffer(6400)

  new DataView(pcm).setInt16(0, 16384, true)

  assert.deepEqual(signal.observe(pcm), { volume: 50, seconds: 0.4 })

  assert.equal(signal.emptyResultMessage(), '')
})

test('腾讯云 V2 的 sentence、text、sentence_list 和传统 result 都能回填', () => {
  for (const sentences of [
    { sentence_id: 0, sentence: '你好' },
    { sentence_id: 0, text: '你好' },
    [{ sentence_id: 0, sentence: '你好' }],
    { sentence_list: [{ sentence_id: '0', text: '你好' }] },
  ]) {
    assert.deepEqual(readSpeechSentences({ sentences }), [
      { id: 0, text: '你好' },
    ])
  }

  assert.deepEqual(
    readSpeechSentences({ result: { index: 0, voice_text_str: '你好' } }),
    [{ id: 0, text: '你好' }],
  )

  assert.deepEqual(readSpeechSentences({ sentences: {} }), [])
})
