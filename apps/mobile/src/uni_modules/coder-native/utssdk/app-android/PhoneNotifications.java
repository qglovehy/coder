package com.coder.nativebridge;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import org.json.JSONObject;

/** 发布本地系统通知，所有 Android 对象留在原生层。 */
public final class PhoneNotifications {
    private static final String CHANNEL_ID = "coder_events";

    /** 创建或更新指定通知；context 为应用上下文，id 为业务标识，title/content 为消息文本。 */
    public static String post(Context context, String id, String title, String content) {
        try {
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);

            if (manager == null) {
                return result(false, "系统通知服务不可用");
            }

            if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
                return result(false, "未获得通知权限，请在系统设置中允许 CodeR 发送通知");
            }

            if (Build.VERSION.SDK_INT >= 24 && !manager.areNotificationsEnabled()) {
                return result(false, "系统已关闭 CodeR 通知，请在应用通知设置中开启");
            }

            Notification.Builder builder;

            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "手机消息", NotificationManager.IMPORTANCE_DEFAULT);
                channel.setDescription("由指定功能发送的完成提醒和消息");
                manager.createNotificationChannel(channel);
                NotificationChannel current = manager.getNotificationChannel(CHANNEL_ID);

                if (current != null && current.getImportance() == NotificationManager.IMPORTANCE_NONE) {
                    return result(false, "手机消息通知渠道已关闭，请在系统通知设置中开启");
                }

                builder = new Notification.Builder(context, CHANNEL_ID);
            } else {
                builder = new Notification.Builder(context);
                builder.setDefaults(Notification.DEFAULT_ALL);
            }

            Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());

            if (launch == null) {
                return result(false, "无法创建通知的应用打开入口");
            }

            launch.setAction(context.getPackageName() + ".notification." + id);
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent intent = PendingIntent.getActivity(context, id.hashCode(), launch, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            builder.setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(content)
                .setStyle(new Notification.BigTextStyle().bigText(content))
                .setContentIntent(intent)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .setVisibility(Notification.VISIBILITY_PRIVATE);
            manager.notify(id, 0, builder.build());

            return result(true, null);
        } catch (Exception error) {
            return result(false, "发布手机通知失败：" + error.getMessage());
        }
    }

    /** 撤销一条通知；context 为应用上下文，id 为创建时的业务标识。 */
    public static String cancel(Context context, String id) {
        try {
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);

            if (manager == null) {
                return result(false, "系统通知服务不可用");
            }

            manager.cancel(id, 0);

            return result(true, null);
        } catch (Exception error) {
            return result(false, "撤销手机通知失败：" + error.getMessage());
        }
    }

    /** 编码原生操作结果；ok 表示 API 调用成功，error 为失败原因。 */
    private static String result(boolean ok, String error) {
        try {
            JSONObject value = new JSONObject();
            value.put("ok", ok);
            value.put("error", error);

            return value.toString();
        } catch (Exception ignored) {
            return "{\"ok\":false,\"error\":\"无法读取通知结果\"}";
        }
    }
}
