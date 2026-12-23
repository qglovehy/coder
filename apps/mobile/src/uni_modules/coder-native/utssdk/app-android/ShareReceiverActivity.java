package com.coder.nativebridge;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

/** 独立接收系统分享，原始 Intent 与 URI 授权不再依赖 DCloud 页面转交。 */
public final class ShareReceiverActivity extends Activity {
    /** 持有本次分享授权，在工作线程复制完成后唤起已有 App。
     * @param state Activity 的系统恢复状态。
     */
    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        final Intent incoming = getIntent();

        new Thread(() -> {
            ShareInbox.receive(this, incoming);

            runOnUiThread(() -> {
                Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());

                try {
                    if (launch != null) {
                        launch.addFlags(
                            Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP
                        );

                        startActivity(launch);
                    }
                } finally {
                    finish();
                }
            });
        }, "coder-share").start();
    }
}
