import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 为插件提供独立的加密域，密钥与业务 JSON 分开保存。
 * @param directory 宿主私有目录。
 * @param pluginId 已校验的插件标识。
 */
export function secretCodec(directory, pluginId) {
  const path = join(directory, 'secrets.key')

  /** 按需读取密钥，解密时不创建替代密钥。
   * @param create 首次加密时是否允许创建密钥。
   */
  function key(create = false) {
    if (!existsSync(path)) {
      if (!create) {
        throw new Error('插件凭据密钥丢失，请恢复 secrets.key')
      }

      writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx' })
    }
    const master = readFileSync(path)

    if (master.length !== 32) {
      throw new Error('插件凭据密钥损坏，请恢复 secrets.key')
    }

    return hkdfSync('sha256', master, 'coder-plugin-secrets', pluginId, 32)
  }

  return {
    /** 加密 JSON 数据，返回带认证标签的版本化密文。
     * @param value 需要留在电脑端的连接凭据。
     */
    seal(value) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key(true), iv)
      const body = Buffer.concat([
        cipher.update(JSON.stringify(value), 'utf8'),
        cipher.final(),
      ])

      return (
        'v1.' +
        Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
      )
    },
    /** 解密本插件的数据；认证失败时拒绝使用原数据。
     * @param value 已保存的版本化密文。
     */
    unseal(value) {
      if (typeof value !== 'string' || !value.startsWith('v1.')) {
        throw new Error('插件凭据格式无效')
      }
      const body = Buffer.from(value.slice(3), 'base64url')

      if (body.length < 29) {
        throw new Error('插件凭据损坏')
      }
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key(),
        body.subarray(0, 12),
      )

      decipher.setAuthTag(body.subarray(12, 28))

      return JSON.parse(
        Buffer.concat([
          decipher.update(body.subarray(28)),
          decipher.final(),
        ]).toString('utf8'),
      )
    },
  }
}
