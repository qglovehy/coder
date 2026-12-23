package com.coder.nativebridge;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.util.Base64;
import org.json.JSONObject;

/** 原生持有、读取和编码同一个 byte[]，避免跨 JS 桥后录音写入数组副本。 */
public final class NativePcmRecorder {
    private static AudioRecord recorder;
    private static final byte[] buffer = new byte[6400];

    /** 尝试语音识别音源和普通麦克风，均使用单声道 16k PCM16。 */
    public static synchronized String start() {
        stop();
        int minimum = AudioRecord.getMinBufferSize(
            16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT
        );

        if (minimum <= 0) {
            return "设备不支持 16kHz 录音，请检查卓易通的麦克风支持";
        }

        for (int source : new int[] {MediaRecorder.AudioSource.VOICE_RECOGNITION, MediaRecorder.AudioSource.MIC}) {
            AudioRecord candidate = null;

            try {
                candidate = new AudioRecord(
                    source, 16000, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT, Math.max(minimum * 4, 25600)
                );

                if (candidate.getState() == AudioRecord.STATE_INITIALIZED) {
                    candidate.startRecording();

                    if (candidate.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                        recorder = candidate;

                        return "";
                    }
                }
            } catch (RuntimeException ignored) {
                // 一个音源不可用时尝试下一个；最后返回明确的设备错误。
            }

            if (candidate != null) {
                candidate.release();
            }
        }

        return "无法启动麦克风，请检查卓易通及系统录音权限或其他应用占用";
    }

    /** 读取实际写入的缓冲区，并在原生层编码后再跨桥返回。 */
    public static synchronized String read() {
        JSONObject result = new JSONObject();

        try {
            if (recorder == null) {
                return "{}";
            }
            int count = recorder.read(buffer, 0, buffer.length, AudioRecord.READ_NON_BLOCKING);

            if (count < 0) {
                result.put("error", "原生录音读取失败（" + count + "）");
            } else if (count > 0) {
                result.put("audio", Base64.encodeToString(buffer, 0, count, Base64.NO_WRAP));
            }
        } catch (Exception cause) {
            try {
                result.put("error", "麦克风录音中断，请重新开始");
            } catch (Exception ignored) {
                // 固定键值不会造成 JSON 编码失败。
            }
        }

        return result.toString();
    }

    /** 读取剩余音频并始终释放录音设备。 */
    public static synchronized String stop() {
        String tail = read();
        AudioRecord current = recorder;
        recorder = null;

        if (current != null) {
            try {
                current.stop();
            } catch (RuntimeException ignored) {
                // 已停止的设备仍须释放。
            } finally {
                current.release();
            }
        }

        return tail;
    }
}
