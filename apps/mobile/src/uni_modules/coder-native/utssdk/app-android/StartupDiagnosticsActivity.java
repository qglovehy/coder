package com.coder.nativebridge;

import android.app.Activity;
import android.app.Application;
import android.content.ActivityNotFoundException;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.util.Log;
import android.util.TypedValue;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Android 原生诊断页，工作台脚本加载失败时也可以打开。 */
public final class StartupDiagnosticsActivity extends Activity {
    private static final long STARTUP_TIMEOUT_MS = 10_000;
    private static final int MAX_ERROR_LENGTH = 4_000;
    private static final int MAX_LOG_LENGTH = 12_000;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final Pattern LOG_LINE = Pattern.compile(
        "^\\S+\\s+\\S+\\s+" + Process.myPid() + "\\s+\\d+\\s+([A-Z])\\s+([^:]+):\\s*(.*)$"
    );
    private static final Pattern JS_ERROR = Pattern.compile(
        "Uncaught|SyntaxError|ReferenceError|TypeError|EvalError|RangeError|"
            + "app-service\\.js|app-renderjs\\.js|__uniappview\\.html|net::ERR_"
    );
    private static final Pattern CREDENTIAL = Pattern.compile(
        "(?i)(\\b(?:authorization|password|passwd|(?:api[-_ ]?)?token|api[-_ ]?key|"
            + "relay[-_ ]?secret|secret)\\b[\"']?\\s*[:=]\\s*[\"']?)"
            + "(?:(?:bearer|basic)\\s+)?[^\\s,;\"'}]+"
    );
    private static final Pattern URL_CREDENTIALS = Pattern.compile(
        "(?i)(\\b[a-z][a-z0-9+.-]*://)[^\\s/@]+@"
    );
    private static Monitor monitor;

    /** 工作台首次渲染完成。由首页调用。 */
    public static void ready() {
        MAIN.post(() -> {
            if (monitor != null) {
                monitor.stop();
            }
        });
    }

    /** 工作台脚本初始化中断。由 app-service 的入口捕获并转发。 */
    public static void reportFatal(String detail) {
        MAIN.post(() -> {
            if (monitor != null && !monitor.finished) {
                monitor.fatalError = redact(detail, MAX_ERROR_LENGTH);
                monitor.showIfNeeded();
            }
        });
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String error = getIntent().getStringExtra("error");
        String logStart = getIntent().getStringExtra("logStart");
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int padding = Math.round(TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP, 20, getResources().getDisplayMetrics()
        ));
        content.setPadding(padding, padding, padding, padding);
        content.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(
                padding + insets.getSystemWindowInsetLeft(),
                padding + insets.getSystemWindowInsetTop(),
                padding + insets.getSystemWindowInsetRight(),
                padding + insets.getSystemWindowInsetBottom()
            );
            return insets.consumeSystemWindowInsets();
        });

        TextView title = new TextView(this);
        title.setText("CodeR 启动诊断");
        title.setTextSize(24);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        content.addView(title);

        TextView status = new TextView(this);
        status.setText(error == null
            ? STARTUP_TIMEOUT_MS / 1_000 + " 秒内未显示工作台。"
            : "启动脚本执行失败。");
        status.setPadding(0, padding, 0, padding);
        content.addView(status);

        ScrollView scroller = new ScrollView(this);
        TextView output = new TextView(this);
        output.setTypeface(Typeface.MONOSPACE);
        output.setTextIsSelectable(true);
        String initial = error == null || error.isEmpty() ? "" : error + "\n\n";
        output.setText(initial + "正在读取本次启动日志…");
        scroller.addView(output);
        content.addView(scroller, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1
        ));

        Button back = new Button(this);
        back.setText("返回 CodeR");
        back.setOnClickListener(view -> finish());
        content.addView(back);
        setContentView(content);

        new Thread(() -> {
            String log = readStartupLog(logStart);
            runOnUiThread(() -> {
                if (!isFinishing() && !isDestroyed()) {
                    output.setText(initial + log);
                }
            });
        }, "coder-startup-log").start();
    }

    private static String readStartupLog(String start) {
        if (start == null) {
            return "无法确认启动时间。";
        }

        AtomicReference<java.lang.Process> reading = new AtomicReference<>();
        Runnable timeout = () -> {
            java.lang.Process process = reading.get();
            if (process != null) {
                process.destroy();
            }
        };
        try {
            java.lang.Process logcat = new ProcessBuilder(
                "/system/bin/logcat", "-d", "-T", start, "-v", "threadtime",
                "*:W", "chromium:I", "console:I"
            ).redirectErrorStream(true).start();
            reading.set(logcat);
            MAIN.postDelayed(timeout, 2_000);

            StringBuilder output = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(logcat.getInputStream(), StandardCharsets.UTF_8)
            )) {
                String line;
                while (output.length() < MAX_LOG_LENGTH && (line = reader.readLine()) != null) {
                    Matcher entry = LOG_LINE.matcher(line);
                    if (!entry.matches()) {
                        continue;
                    }
                    String tag = entry.group(2).trim();
                    String message = entry.group(3);
                    boolean consoleError = ("console".equalsIgnoreCase(tag) || "chromium".equals(tag))
                        && "E".equals(entry.group(1));
                    if (consoleError || "AndroidRuntime".equals(tag) || JS_ERROR.matcher(message).find()) {
                        output.append(tag).append(": ").append(redact(message, MAX_ERROR_LENGTH)).append('\n');
                    }
                }
            }
            return output.length() == 0
                ? "系统日志中没有找到本次启动的报错。"
                : output.substring(0, Math.min(output.length(), MAX_LOG_LENGTH));
        } catch (IOException | SecurityException exception) {
            return "此设备未能读取本次启动的系统日志。";
        } finally {
            MAIN.removeCallbacks(timeout);
            timeout.run();
        }
    }

    private static String redact(String detail, int limit) {
        String bounded = detail == null ? "" : detail.substring(0, Math.min(detail.length(), limit));
        String urls = URL_CREDENTIALS.matcher(bounded).replaceAll("$1[已隐藏]@");
        return CREDENTIAL.matcher(urls).replaceAll("$1[已隐藏]");
    }

    /** 在 DCloud 启动前注册，超时后仅从前台的 CodeR 启动窗口打开诊断页。 */
    public static final class Monitor extends ContentProvider implements Application.ActivityLifecycleCallbacks {
        private final Runnable deadline = () -> {
            timedOut = true;
            showIfNeeded();
        };
        private String logStart;
        private String fatalError;
        private Application application;
        private Activity foreground;
        private boolean started;
        private boolean timedOut;
        private boolean finished;

        @Override
        public boolean onCreate() {
            if (getContext() == null || !(getContext().getApplicationContext() instanceof Application)) {
                return false;
            }
            application = (Application) getContext().getApplicationContext();
            logStart = new SimpleDateFormat("MM-dd HH:mm:ss.SSS", Locale.US).format(new Date());
            monitor = this;
            application.registerActivityLifecycleCallbacks(this);
            return true;
        }

        @Override
        public void onActivityResumed(Activity activity) {
            String name = activity.getClass().getName();
            if (!"io.dcloud.PandoraEntry".equals(name) && !"io.dcloud.PandoraEntryActivity".equals(name)) {
                return;
            }
            foreground = activity;
            if (!started) {
                started = true;
                MAIN.postDelayed(deadline, STARTUP_TIMEOUT_MS);
            }
            showIfNeeded();
        }

        @Override
        public void onActivityPaused(Activity activity) {
            if (foreground == activity) {
                foreground = null;
            }
        }

        private void stop() {
            finished = true;
            foreground = null;
            fatalError = null;
            MAIN.removeCallbacks(deadline);
            application.unregisterActivityLifecycleCallbacks(this);
            monitor = null;
        }

        private void showIfNeeded() {
            Activity owner = foreground;
            if (finished || owner == null || owner.isFinishing() || (!timedOut && fatalError == null)) {
                return;
            }
            Intent page = new Intent(owner, StartupDiagnosticsActivity.class)
                .putExtra("error", fatalError)
                .putExtra("logStart", logStart);
            stop();
            try {
                owner.startActivity(page);
            } catch (ActivityNotFoundException | SecurityException exception) {
                Log.e("CodeRStartup", "Unable to open the startup diagnostics page", exception);
            }
        }

        @Override public void onActivityCreated(Activity activity, Bundle state) {}
        @Override public void onActivityStarted(Activity activity) {}
        @Override public void onActivityStopped(Activity activity) {}
        @Override public void onActivitySaveInstanceState(Activity activity, Bundle state) {}
        @Override public void onActivityDestroyed(Activity activity) {}
        @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) { return null; }
        @Override public String getType(Uri uri) { return null; }
        @Override public Uri insert(Uri uri, ContentValues values) { return null; }
        @Override public int delete(Uri uri, String selection, String[] args) { return 0; }
        @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { return 0; }
    }
}
