package net.moumou.platform;

import android.app.AlertDialog;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.job.JobScheduler;
import android.webkit.CookieManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.text.DateFormat;
import java.util.Date;

final class MessageDiagnostics {
    private final MainActivity activity;
    private final NotificationManager manager;
    private final TextView counts, system, result;
    private final Button refresh, test;
    private AlertDialog dialog;

    static void open(MainActivity activity) {
        String session = cookie();
        if (session == null || session.isEmpty()) return;
        new Thread(() -> {
            boolean allowed;
            try {
                JSONArray permissions = BadgeJob.fetch(MainActivity.HOME + "api/me", session, 262144)
                    .getJSONArray("permissions");
                allowed = false;
                for (int i = 0; i < permissions.length(); i++) {
                    if ("system.admin".equals(permissions.optString(i))) {
                        allowed = true;
                        break;
                    }
                }
            } catch (java.io.IOException | org.json.JSONException | SecurityException e) {
                activity.runOnUiThread(() -> {
                    if (!activity.isDestroyed() && !activity.isFinishing() && session.equals(cookie()))
                        android.widget.Toast.makeText(activity, "无法验证管理员权限，请稍后重试", android.widget.Toast.LENGTH_SHORT).show();
                });
                return;
            }
            if (allowed) activity.runOnUiThread(() -> {
                if (!activity.isDestroyed() && !activity.isFinishing() && session.equals(cookie()))
                    new MessageDiagnostics(activity).show();
            });
        }, "oa-diagnostics-access").start();
    }

    private MessageDiagnostics(MainActivity activity) {
        this.activity = activity;
        manager = activity.getSystemService(NotificationManager.class);
        counts = new TextView(activity);
        system = new TextView(activity);
        result = new TextView(activity);
        result.setAccessibilityLiveRegion(TextView.ACCESSIBILITY_LIVE_REGION_POLITE);
        refresh = new Button(activity);
        test = new Button(activity);
    }

    private void show() {
        int pad = (int) (20 * activity.getResources().getDisplayMetrics().density);
        LinearLayout body = new LinearLayout(activity);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(pad, pad / 2, pad, pad / 2);
        for (TextView view : new TextView[]{counts, system, result, refresh, test}) {
            view.setTextSize(15);
            view.setLineSpacing(0, 1.2f);
            body.addView(view);
        }
        system.setPadding(0, pad / 2, 0, pad / 2);
        refresh.setText("重新检测");
        refresh.setOnClickListener(v -> check());
        test.setText("发送测试通知");
        test.setOnClickListener(v -> sendTest());
        ScrollView scroll = new ScrollView(activity);
        scroll.addView(body);
        dialog = new AlertDialog.Builder(activity).setTitle("消息诊断").setView(scroll)
            .setNeutralButton("通知设置", (d, which) -> activity.openNotificationSettings())
            .setPositiveButton("关闭", null).show();
        check();
    }

    private static String cookie() {
        return CookieManager.getInstance().getCookie(BadgeJob.ENDPOINT);
    }

    private void check() {
        result.setText("");
        showSystem();
        String session = cookie();
        if (session == null || session.isEmpty()) {
            counts.setText("未读取到登录会话，请重新登录。");
            return;
        }
        refresh.setEnabled(false);
        counts.setText("正在核对当前账号的待办和未读数…");
        new Thread(() -> {
            String text = serverCounts(session);
            activity.runOnUiThread(() -> {
                if (!dialog.isShowing() || activity.isDestroyed() || activity.isFinishing()) return;
                refresh.setEnabled(true);
                if (!session.equals(cookie())) {
                    counts.setText("登录会话已变化，请重新检测。");
                    system.setText("");
                    return;
                }
                counts.setText(text);
                showSystem();
            });
        }, "oa-message-check").start();
    }

    private static String serverCounts(String session) {
        try {
            JSONObject notices = BadgeJob.fetch(MainActivity.HOME + "api/notifications", session, 262144);
            JSONArray rows = notices.getJSONArray("reviews");
            int approvals = 0, reviews = 0, messages = 0;
            for (int i = 0; i < rows.length(); i++) {
                JSONObject row = rows.getJSONObject(i);
                String key = row.getString("category");
                int n = row.getInt("count");
                if ("workflow-messages".equals(key)) messages += n;
                else if (key.startsWith("workflow-")) approvals += n;
                else reviews += n;
            }
            Integer total = BadgeJob.fetchCount(session);
            return "流程待审批 " + approvals + "　待复核 " + reviews + "\n流程未读消息 " + messages +
                "\n服务器角标合计（含聊天） " + (total == null ? "请求失败" : total < 0 ? "未授权" : total.toString());
        } catch (SecurityException denied) {
            return "登录已失效或无权读取，请重新登录。";
        } catch (java.io.IOException | org.json.JSONException error) {
            return "读取待办失败，请检查网络后重试。";
        }
    }

    private void showSystem() {
        NotificationChannel channel = manager.getNotificationChannel(BadgeJob.CHANNEL);
        NotificationChannel diagnostic = manager.getNotificationChannel(BadgeJob.TEST_CHANNEL);
        boolean enabled = manager.areNotificationsEnabled();
        boolean testBlocked = diagnostic != null && diagnostic.getImportance() == NotificationManager.IMPORTANCE_NONE;
        boolean muted = channel != null && channel.getImportance() == NotificationManager.IMPORTANCE_NONE;
        boolean scheduled = activity.getSystemService(JobScheduler.class).getPendingJob(BadgeJob.ID) != null;
        String when = BadgeJob.lastSync == 0 ? "暂无记录" :
            DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.MEDIUM).format(new Date(BadgeJob.lastSync));
        system.setText("App 最近收到 " + (BadgeJob.lastCount < 0 ? "暂无记录" : String.valueOf(BadgeJob.lastCount)) +
            "\n本次运行最近同步 " + when +
            "\n系统通知 " + (enabled ? "允许" : "已关闭") +
            "\n未读消息通道 " + (channel == null ? "尚未创建" : muted ? "已关闭" : "已开启") +
            "\n通道角标 " + (channel == null ? "尚未检测" : channel.canShowBadge() ? "允许" : "已关闭") +
            "\n测试通知通道 " + (diagnostic == null ? "首次测试时创建" : testBlocked ? "已关闭" :
                diagnostic.getImportance() >= NotificationManager.IMPORTANCE_HIGH ? "高优先级" : "普通或静默") +
            "\n系统中的工作通知 " + (BadgeJob.active(manager, BadgeJob.ID) ? "存在" : "无") +
            "\n后台检查 " + (scheduled ? "已安排" : "未安排") +
            "\n" + BadgeJob.launcher + "\n桌面红点是否可见，请返回桌面确认。");
        test.setEnabled(enabled && !muted && !testBlocked);
        if (!enabled || muted || testBlocked) result.setText("请在通知设置中检查系统通知、未读消息和消息诊断测试通道。");
    }

    private void sendTest() {
        test.setEnabled(false);
        try {
            BadgeJob.sendTest(activity);
            result.setText("已请求发送，正在核对系统通知…");
            test.postDelayed(() -> {
                BadgeJob.applyCount(activity.getApplicationContext(), BadgeJob.lastCount);
                if (!dialog.isShowing()) return;
                result.setText(BadgeJob.active(manager, BadgeJob.TEST_ID) ? "安卓已登记测试通知。请在 60 秒内查看通知栏和桌面。若未显示，请检查手机或兼容环境的通知设置。"
                    : "系统中未检测到测试通知，请核对通知设置。");
                showSystem();
            }, 900);
        } catch (SecurityException denied) {
            result.setText("系统未允许发送测试通知，请检查通知设置。");
            showSystem();
        }
    }
}
