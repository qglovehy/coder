package com.coder.nativebridge;

import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Parcelable;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** 独立分享接收队列：先缓存文件，再用 SharedPreferences 交给冷启动或前台 JS。 */
public final class ShareInbox {
    private static final String PREFERENCES = "coder-shares";
    private static final String KEY = "pending";
    private static final long FILE_LIMIT = 20L * 1024 * 1024;
    private static final long TOTAL_LIMIT = 50L * 1024 * 1024;

    /** 读取队列，不提前清空，确保前端成功接收后才确认。
     * @param context 应用上下文。
     */
    public static synchronized String pending(Context context) {
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).getString(KEY, "[]");
    }

    /** 确认已经交给前端的批次，缓存文件由输入框附件生命周期释放。
     * @param context 应用上下文。
     * @param id 已接收的批次标识。
     */
    public static synchronized void acknowledge(Context context, String id) {
        try {
            JSONArray queue = new JSONArray(pending(context));
            JSONArray remaining = new JSONArray();

            for (int index = 0; index < queue.length(); index++) {
                JSONObject item = queue.getJSONObject(index);

                if (!id.equals(item.optString("id"))) {
                    remaining.put(item);
                }
            }

            context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
                .edit().putString(KEY, remaining.toString()).commit();
        } catch (Exception ignored) {
            // 保留原队列，下一次前台检查可重试确认。
        }
    }

    /** 在仍持有系统 URI 授权的接收 Activity 中处理单文件、多文件及 ClipData。
     * @param context 分享接收 Activity。
     * @param intent 本次原始系统分享 Intent。
     */
    @SuppressWarnings("deprecation")
    public static void receive(Context context, Intent intent) {
        JSONObject batch = new JSONObject();
        JSONArray files = new JSONArray();
        LinkedHashSet<Uri> uris = new LinkedHashSet<>();
        long total = 0;

        try {
            batch.put("id", UUID.randomUUID().toString());
            batch.put("files", files);
            CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);

            if (text != null) {
                String value = text.toString();

                batch.put("text", value.substring(0, Math.min(value.length(), 50000)));
            }

            if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
                ArrayList<Uri> streams = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);

                if (streams != null) {
                    uris.addAll(streams);
                }
            } else {
                Parcelable stream = intent.getParcelableExtra(Intent.EXTRA_STREAM);

                if (stream instanceof Uri) {
                    uris.add((Uri) stream);
                }
            }

            if (intent.getData() != null) {
                uris.add(intent.getData());
            }

            if (intent.getClipData() != null) {
                for (int index = 0; index < intent.getClipData().getItemCount(); index++) {
                    Uri uri = intent.getClipData().getItemAt(index).getUri();

                    if (uri != null) {
                        uris.add(uri);
                    }
                }
            }

            for (Uri uri : uris) {
                if (files.length() >= 8) {
                    batch.put("error", "最多接收 8 个分享附件");

                    break;
                }

                try {
                    JSONObject file = copy(context, uri, intent.getType(), TOTAL_LIMIT - total);
                    total += file.getLong("size");

                    files.put(file);
                } catch (Exception cause) {
                    batch.put("error", cause.getMessage() == null ? "无法读取分享文件，请重新分享" : cause.getMessage());
                }
            }

            if (files.length() == 0 && batch.optString("text").isEmpty() && !batch.has("error")) {
                batch.put("error", "系统分享没有提供文件 URI，请从文件或图片的分享菜单重试");
            }
        } catch (Exception cause) {
            try {
                batch.put("error", "无法接收系统分享，请重新选择文件分享");
            } catch (Exception ignored) {
                // 固定键值不会造成 JSON 编码失败。
            }
        }

        enqueue(context, batch);
    }

    /** 复制到应用私有目录，不查询或猜测共享存储的真实路径。
     * @param context 仍拥有 URI 授权的 Activity。
     * @param uri 系统提供的内容地址。
     * @param fallbackMime Intent 的 MIME 类型。
     * @param remaining 本批次剩余可用字节数。
     */
    private static JSONObject copy(Context context, Uri uri, String fallbackMime, long remaining) throws Exception {
        if (!"content".equals(uri.getScheme()) && !"file".equals(uri.getScheme())) {
            throw new IllegalArgumentException("分享文件地址不受支持");
        }
        String mime = fallbackMime == null ? "" : fallbackMime;
        String name = "分享附件";
        long expected = -1;

        try {
            String providerMime = context.getContentResolver().getType(uri);

            if (providerMime != null) {
                mime = providerMime;
            }

            try (Cursor cursor = context.getContentResolver().query(uri, null, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    int sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE);

                    if (nameIndex >= 0 && !cursor.isNull(nameIndex)) {
                        name = cursor.getString(nameIndex);
                    }

                    if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) {
                        expected = cursor.getLong(sizeIndex);
                    }
                }
            }
        } catch (RuntimeException ignored) {
            // 兼容只提供数据流、不支持元数据查询的内容提供者。
        }

        if ("分享附件".equals(name)) {
            name += "image/png".equals(mime) ? ".png" : "image/jpeg".equals(mime) ? ".jpg" : ".dat";
        }

        if (expected > FILE_LIMIT || remaining <= 0) {
            throw new IllegalArgumentException("分享附件超过大小限制（单个 20 MB，总计 50 MB）");
        }
        File directory = new File(context.getFilesDir(), "codex-share-cache");

        if (!directory.isDirectory() && !directory.mkdirs()) {
            throw new IllegalStateException("无法创建分享文件缓存");
        }
        File file = new File(directory, UUID.randomUUID().toString() + ".cache");
        boolean complete = false;
        long size = 0;

        try {
            try (InputStream input = context.getContentResolver().openInputStream(uri);
                 FileOutputStream output = new FileOutputStream(file)) {
                if (input == null) {
                    throw new IllegalStateException("分享文件没有读取权限，请重新分享");
                }
                byte[] buffer = new byte[8192];
                int count;

                while ((count = input.read(buffer)) != -1) {
                    size += count;

                    if (size > FILE_LIMIT || size > remaining) {
                        throw new IllegalArgumentException("分享附件超过大小限制（单个 20 MB，总计 50 MB）");
                    }

                    output.write(buffer, 0, count);
                }
            }

            if (size == 0 || (expected > 0 && size != expected)) {
                throw new IllegalStateException("分享文件为空或复制不完整");
            }
            JSONObject result = new JSONObject();

            result.put("path", Uri.fromFile(file).toString());
            result.put("name", name);
            result.put("mime", mime);
            result.put("size", size);
            complete = true;

            return result;
        } finally {
            if (!complete) {
                file.delete();
            }
        }
    }

    /** 将复制完成的批次持久化，限制待接收队列的文件数量和体积。
     * @param context 应用上下文。
     * @param batch 文件、文字及读取错误组成的批次。
     */
    private static synchronized void enqueue(Context context, JSONObject batch) {
        try {
            JSONArray queue = new JSONArray(pending(context));
            int count = 0;
            long size = 0;

            for (int index = 0; index < queue.length(); index++) {
                JSONArray files = queue.getJSONObject(index).optJSONArray("files");

                if (files != null) {
                    count += files.length();

                    for (int fileIndex = 0; fileIndex < files.length(); fileIndex++) {
                        size += files.getJSONObject(fileIndex).optLong("size");
                    }
                }
            }
            JSONArray files = batch.optJSONArray("files");
            JSONArray accepted = new JSONArray();

            if (files != null) {
                for (int index = 0; index < files.length(); index++) {
                    JSONObject file = files.getJSONObject(index);

                    if (count >= 8 || size + file.optLong("size") > TOTAL_LIMIT) {
                        new File(Uri.parse(file.getString("path")).getPath()).delete();

                        batch.put("error", "待接收分享附件已满（最多 8 个，总计 50 MB）");
                    } else {
                        count++;
                        size += file.optLong("size");

                        accepted.put(file);
                    }
                }
            }

            batch.put("files", accepted);

            queue.put(batch);

            context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
                .edit().putString(KEY, queue.toString()).commit();
        } catch (Exception ignored) {
            // 不包含共享 URI 或远程 URL，已复制文件仍保留在私有目录。
        }
    }
}
