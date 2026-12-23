package com.coder.nativebridge;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import org.json.JSONObject;
import java.lang.ref.WeakReference;
import java.util.UUID;

/** 通过私有 Activity 接收系统锁屏密码结果，不覆盖 DCloud 的 Activity 回调。 */
public final class DeviceCredentialActivity extends Activity {
    private static final int CONFIRM_REQUEST = 7204;
    private static String requestId = "";
    private static String status = "cancelled";
    private static String error = "";
    private static WeakReference<DeviceCredentialActivity> current = new WeakReference<>(null);
    private String ownId = "";

    /** 检查当前系统是否提供锁屏密码验证。
     * @param context 应用上下文。
     */
    public static String check(Context context) {
        try {
            KeyguardManager manager = (KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
            boolean available = manager != null && manager.isDeviceSecure()
                && manager.createConfirmDeviceCredentialIntent("解锁 CodeR", "请验证手机锁屏密码") != null;

            JSONObject value = new JSONObject();
            value.put("available", available);
            value.put("error", available ? "" : "当前设备或卓易通未开放系统锁屏密码验证");

            return value.toString();
        } catch (Exception exception) {
            return "{\"available\":false,\"error\":\"无法检查系统锁屏密码验证\"}";
        }
    }

    /** 为本次验证创建独立请求标识并在主线程打开私有页面。
     * @param activity 当前 DCloud 主页面。
     */
    public static synchronized String start(Activity activity) {
        if ("pending".equals(status)) {
            return "{\"error\":\"已有系统验证正在进行\"}";
        }

        final String id = UUID.randomUUID().toString();
        requestId = id;
        status = "pending";
        error = "";

        activity.runOnUiThread(() -> {
            try {
                Intent launch = new Intent(activity, DeviceCredentialActivity.class);
                launch.putExtra("requestId", id);
                activity.startActivity(launch);
            } catch (Exception exception) {
                complete(id, "error", "无法打开系统锁屏密码验证");
            }
        });

        return read(id);
    }

    /** 只返回属于调用方标识的状态，旧验证结果不能被复用。
     * @param id 调用方持有的请求标识。
     */
    public static synchronized String read(String id) {
        try {
            JSONObject value = new JSONObject();
            boolean matches = requestId.equals(id);
            value.put("id", matches ? requestId : "");
            value.put("status", matches ? status : "error");
            value.put("error", matches ? error : "验证请求已失效");

            return value.toString();
        } catch (Exception exception) {
            return "{\"status\":\"error\",\"error\":\"无法读取验证结果\"}";
        }
    }

    /** 取消当前请求；已结束的请求也清除结果，防止重复读取成功。
     * @param id 要结束的请求标识。
     */
    public static synchronized void cancel(String id) {
        if (!requestId.equals(id)) {
            return;
        }

        status = "cancelled";
        error = "";

        DeviceCredentialActivity active = current.get();

        if (active != null && id.equals(active.ownId)) {
            active.runOnUiThread(active::finish);
        }
    }

    /** 系统回调只能完成仍在等待的同一请求。
     * @param id 本页面持有的请求标识。
     * @param result 终态名称。
     * @param message 失败说明。
     */
    private static synchronized void complete(String id, String result, String message) {
        if (requestId.equals(id) && "pending".equals(status)) {
            status = result;
            error = message;
        }
    }

    /** 检查页面仍属于活动请求，避免取消后排队的启动或系统恢复复用结果。
     * @param id 页面持有的请求标识。
     */
    private static synchronized boolean pending(String id) {
        return !id.isEmpty() && requestId.equals(id) && "pending".equals(status);
    }

    /** 打开系统凭据页，旋转恢复时不重复启动验证。
     * @param saved 系统恢复页面时的状态。
     */
    @Override
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        ownId = getIntent().getStringExtra("requestId");

        if (ownId == null || !pending(ownId)) {
            finish();

            return;
        }

        synchronized (DeviceCredentialActivity.class) {
            current = new WeakReference<>(this);
        }

        if (saved != null) {
            return;
        }

        try {
            KeyguardManager manager = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            Intent confirm = manager == null || !manager.isDeviceSecure()
                ? null : manager.createConfirmDeviceCredentialIntent("解锁 CodeR", "请验证手机锁屏密码");

            if (confirm == null) {
                complete(ownId, "error", "当前设备或卓易通未开放系统锁屏密码验证");
                finish();
            } else {
                startActivityForResult(confirm, CONFIRM_REQUEST);
            }
        } catch (Exception exception) {
            complete(ownId, "error", "无法打开系统锁屏密码验证");
            finish();
        }
    }

    /** 仅接受系统凭据页面的成功结果。
     * @param code 本次启动的请求码。
     * @param result 系统认证结果。
     * @param data 系统返回的附加数据。
     */
    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);

        if (code == CONFIRM_REQUEST) {
            complete(ownId, result == RESULT_OK ? "verified" : "cancelled", "");
            finish();
        }
    }

    /** 页面离开且非旋转重建时，未完成的认证视为取消。 */
    @Override
    protected void onDestroy() {
        if (!isChangingConfigurations()) {
            complete(ownId, "cancelled", "");
        }

        synchronized (DeviceCredentialActivity.class) {
            if (current.get() == this) {
                current.clear();
            }
        }

        super.onDestroy();
    }
}
