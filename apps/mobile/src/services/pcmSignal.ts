/** 统计实际发送的 PCM 时长和音量，用于区分静音录音与云端空结果。 */
export class PcmSignal {
  bytes = 0
  peak = 0

  /** 检查一帧 PCM16 小端音频并返回本帧音量。
   * @param pcm 真正交给 WebSocket 的音频分片。
   */
  observe(pcm: ArrayBuffer) {
    const samples = new DataView(pcm)
    let peak = 0

    for (let offset = 0; offset + 1 < pcm.byteLength; offset += 2) {
      peak = Math.max(peak, Math.abs(samples.getInt16(offset, true)))
    }

    this.bytes += pcm.byteLength

    this.peak = Math.max(this.peak, peak)

    return {
      volume: Math.min(100, Math.round((peak / 32768) * 100)),
      seconds: this.bytes / 32000,
    }
  }

  /** 正常采集后的空结果无需报错，仅无音频帧时报告链路故障。
   * @param manuallyStopped 用户是否主动停止录音。
   */
  emptyResultMessage(manuallyStopped = false) {
    if (!this.bytes && !manuallyStopped) {
      return '未收到麦克风音频，请检查卓易通的录音支持'
    }

    return ''
  }
}
