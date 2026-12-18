package net.moumou.platform;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.CookieManager;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import org.json.JSONObject;

public final class BadgeJob extends JobService {
    static final String CHANNEL = "chat_unread";
    static final int ID = 104;
    static final int TEST_ID = 107;
    static final String TEST_CHANNEL = "notification_test";
    private static final int TEST_DURATION = 60000;
    private static final Handler timer = new Handler(Looper.getMainLooper());
    private static Runnable endTest;
    static final String ENDPOINT = MainActivity.HOME + "api/chat/unread";
    private static int revision;
    private JobParameters running;
    static int lastCount = -1;
    static long lastSync;
    static String launcher = "尚未请求";

    static boolean blocked(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
        return !manager.areNotificationsEnabled() || (channel != null &&
            (channel.getImportance() == NotificationManager.IMPORTANCE_NONE || !channel.canShowBadge()));
    }

    private static void updateLauncher(Context context, int count) {
        launcher = "使用系统通知角标";
        if (!"HUAWEI".equalsIgnoreCase(Build.MANUFACTURER) && !"HUAWEI".equalsIgnoreCase(Build.BRAND)) return;
        Bundle extra = new Bundle();
        extra.putString("package", context.getPackageName());
        extra.putString("class", MainActivity.class.getName());
        extra.putInt("badgenumber", count);
        try {
            context.getContentResolver().call(Uri.parse("content://com.huawei.android.launcher.settings/badge/"),
                "change_badge", null, extra);
            launcher = "已请求华为桌面显示 " + count;
        } catch (RuntimeException unsupported) {
            launcher = "华为接口不可用，使用系统通知角标";
        }
    }

    static boolean active(NotificationManager manager, int id) {
        for (android.service.notification.StatusBarNotification item : manager.getActiveNotifications()) {
            if (item.getId() == id) return true;
        }
        return false;
    }

    static void applyCount(Context context, int count) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        boolean enabled = !blocked(context);
        int display = enabled ? Math.max(0, count) : 0;
        if (endTest != null && display == 0 && enabled && active(manager, TEST_ID)) {
            NotificationChannel test = manager.getNotificationChannel(TEST_CHANNEL);
            if (test != null && test.canShowBadge()) display = 1;
        }
        updateLauncher(context, display);
    }

    static void sendTest(Context context) {
        Context app = context.getApplicationContext();
        NotificationManager manager = app.getSystemService(NotificationManager.class);
        NotificationChannel channel = new NotificationChannel(TEST_CHANNEL, "消息诊断测试", NotificationManager.IMPORTANCE_HIGH);
        channel.setShowBadge(true);
        manager.createNotificationChannel(channel);
        if (!manager.areNotificationsEnabled() ||
                manager.getNotificationChannel(TEST_CHANNEL).getImportance() == NotificationManager.IMPORTANCE_NONE) {
            throw new SecurityException("Test notifications disabled");
        }
        manager.cancel(TEST_ID);
        manager.notify(TEST_ID, notification(app, TEST_CHANNEL)
            .setContentTitle("某某OA · 消息诊断")
            .setContentText("本机测试通知，60 秒后自动撤下。")
            .setNumber(1).setAutoCancel(true).setTimeoutAfter(TEST_DURATION).build());
        if (endTest != null) timer.removeCallbacks(endTest);
        endTest = () -> {
            endTest = null;
            manager.cancel(TEST_ID);
            applyCount(app, lastCount);
        };
        timer.postDelayed(endTest, TEST_DURATION);
    }

    // Main thread only. A fresh foreground count supersedes any in-flight background read.
    static void sync(Context context, int count) {
        revision++;
        lastCount = count;
        lastSync = count < 0 ? 0 : System.currentTimeMillis();
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (count < 0 || !manager.areNotificationsEnabled()) {
            manager.cancel(ID);
            manager.cancel(TEST_ID);
            if (endTest != null) timer.removeCallbacks(endTest);
            endTest = null;
            updateLauncher(context, 0);
            jobs.cancel(ID);
            return;
        }
        if (jobs.getPendingJob(ID) == null) {
            jobs.schedule(new JobInfo.Builder(ID, new ComponentName(context, BadgeJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(15 * 60 * 1000L).build());
        }
        if (count == 0) {
            manager.cancel(ID);
            applyCount(context, 0);
            return;
        }
        NotificationChannel channel = new NotificationChannel(CHANNEL, "未读消息", NotificationManager.IMPORTANCE_LOW);
        channel.setShowBadge(true);
        manager.createNotificationChannel(channel);
        Notification summary = notification(context, CHANNEL)
            .setContentTitle(context.getString(R.string.app_name))
            .setContentText("有 " + count + " 条待办或未读消息")
            .setNumber(count).setColor(0xffdc3545)
            .setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PRIVATE)
            .build();
        manager.notify(ID, summary);
        applyCount(context, count);
    }

    private static Notification.Builder notification(Context context, String channelId) {
        Intent open = new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(context, ID, open, PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(context, channelId)
            .setSmallIcon(android.R.drawable.ic_dialog_email).setContentIntent(tap);
    }

    // Refresh independently of WebMessagePort. Ignore stale account or foreground results.
    static void refresh(MainActivity activity) {
        String cookie = CookieManager.getInstance().getCookie(ENDPOINT);
        if (cookie == null || cookie.isEmpty()) return;
        int start = ++revision;
        new Thread(() -> {
            Integer count = fetchCount(cookie);
            activity.runOnUiThread(() -> {
                if (count != null && start == revision && !activity.isFinishing() && !activity.isDestroyed()
                        && cookie.equals(CookieManager.getInstance().getCookie(ENDPOINT))) {
                    activity.receiveCount(count);
                }
            });
        }, "oa-foreground-count").start();
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        String cookie = CookieManager.getInstance().getCookie(ENDPOINT);
        if (cookie == null || cookie.isEmpty()) {
            sync(this, -1);
            return false;
        }
        running = params;
        int start = revision;
        new Thread(() -> {
            Integer count = fetchCount(cookie);
            new Handler(Looper.getMainLooper()).post(() -> {
                if (running != params) return;
                running = null;
                if (count != null && start == revision &&
                        cookie.equals(CookieManager.getInstance().getCookie(ENDPOINT))) {
                    sync(this, count);
                }
                jobFinished(params, false);
            });
        }, "oa-unread").start();
        return true;
    }

    static Integer fetchCount(String cookie) {
        try {
            return fetch(ENDPOINT, cookie, 128).getInt("unread");
        } catch (SecurityException expired) {
            return -1;
        } catch (java.io.IOException | org.json.JSONException ignored) {
            return null;
        }
    }

    static JSONObject fetch(String endpoint, String cookie, int limit) throws java.io.IOException, org.json.JSONException {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(endpoint).openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(8000);
            connection.setUseCaches(false);
            connection.setRequestProperty("Cookie", cookie);
            int status = connection.getResponseCode();
            if (status == 401 || status == 403) throw new SecurityException();
            if (status != 200) throw new java.io.IOException();
            try (InputStream in = connection.getInputStream()) {
                java.io.ByteArrayOutputStream data = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[2048];
                int n;
                while ((n = in.read(buf)) != -1) {
                    if (data.size() + n > limit) throw new java.io.IOException();
                    data.write(buf, 0, n);
                }
                return new JSONObject(data.toString("UTF-8"));
            }
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        running = null;
        return false;
    }
}
