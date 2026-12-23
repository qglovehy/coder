import { createHmac, randomInt, randomUUID } from 'node:crypto'

/** 为已认证的手机生成短时腾讯云实时识别地址，SecretKey 只留在电脑。
 * @param environment 电脑端环境变量，便于隔离配置校验。
 */
export function createSpeechSession(environment = process.env) {
  const appId = environment.TENCENT_ASR_APP_ID?.trim() || ''
  const secretId = environment.TENCENT_ASR_SECRET_ID?.trim() || ''
  const secretKey = environment.TENCENT_ASR_SECRET_KEY?.trim() || ''

  if (!new RegExp('^\\d+$').test(appId) || !secretId || !secretKey) {
    throw new Error(
      '请在设置 → 功能 → 语音识别中配置腾讯云 AppID、SecretId 和 SecretKey',
    )
  }
  const timestamp = Math.floor(Date.now() / 1000)
  const params: Record<string, string | number> = {
    engine_model_type: '16k_zh_en_2.0',
    expired: timestamp + 120,
    needvad: 1,
    nonce: randomInt(1, 1000000000),
    secretid: secretId,
    timestamp,
    voice_format: 1,
    voice_id: randomUUID(),
  }
  const query = Object.keys(params)
    .sort()
    .map((key) => key + '=' + params[key])
    .join('&')
  const path = 'asr.cloud.tencent.com/asr/v2/' + appId + '?' + query
  const signature = createHmac('sha1', secretKey).update(path).digest('base64')

  return {
    url: 'wss://' + path + '&signature=' + encodeURIComponent(signature),
  }
}
