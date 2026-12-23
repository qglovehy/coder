/** 启动 Android 原生录音，返回空串表示成功，否则返回错误说明。 */
export function startNativeRecording(): string

/** 原生读取并编码实际录音缓冲区，返回音频或错误的 JSON。 */
export function readNativeRecording(): string

/** 读取尾帧并释放 Android 麦克风，返回尾帧 JSON。 */
export function stopNativeRecording(): string

/** 读取已经复制至私有缓存的系统分享队列。 */
export function pendingNativeShares(): string

/** 确认分享已交给前端，移除队列项但保留附件文件。
 * @param id 分享批次标识。
 */
export function acknowledgeNativeShare(id: string): void

/** 发布或更新 Android 本地系统通知。
 * @param id 业务通知标识。
 * @param title 通知标题。
 * @param content 通知正文。
 */
export function postNativeNotification(
  id: string,
  title: string,
  content: string,
): string

/** 撤销一条 Android 本地系统通知。
 * @param id 业务通知标识。
 */
export function cancelNativeNotification(id: string): string

/** 检查 Android 系统锁屏密码备用解锁。 */
export function checkNativeDeviceCredential(): string

/** 启动 Android 系统验证页面并返回请求标识。 */
export function startNativeDeviceCredential(): string

/** 读取 Android 系统验证结果。
 * @param id 本次验证的请求标识。
 */
export function readNativeDeviceCredential(id: string): string

/** 取消 Android 系统验证。
 * @param id 本次验证的请求标识。
 */
export function cancelNativeDeviceCredential(id: string): void
