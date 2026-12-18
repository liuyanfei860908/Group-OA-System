package net.moumou.platform;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final String PLATFORM_HOST = "oa.example.com";
    static final String HOME = "https://" + PLATFORM_HOST + "/";
    private static final int CHOOSE_FILE = 101;
    private static final int CAPTURE_MEDIA = 102;

    private boolean updating;
    private static final int ALLOW_INSTALL = 104;
    private static final int ALLOW_BADGE = 103;
    private static final int WEATHER_LOCATION = 105;
    private GeolocationPermissions.Callback weatherCallback;
    private String weatherOrigin;
    private WebMessagePort badgePort;
    private int unread = -1;
    private boolean resumed;
    private boolean requestingNotifications;
    private boolean showedNotificationHelp;
    private WebView webView;
    private ProgressBar progress;
    private View connectionError;
    private ValueCallback<Uri[]> fileResult;
    private PermissionRequest pendingMedia;
    private String retryUrl = HOME;
    private final ExecutorService downloads = Executors.newSingleThreadExecutor();

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xfff3f6fa);
        webView = new WebView(this);
        root.addView(webView, new FrameLayout.LayoutParams(-1, -1));
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        root.addView(progress, new FrameLayout.LayoutParams(-1, dp(4), Gravity.TOP));
        connectionError = errorView();
        connectionError.setVisibility(View.GONE);
        root.addView(connectionError, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        applyInsets(root);
        configureWebView();
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::navigateBack);
        }
        if (state == null || webView.restoreState(state) == null) webView.loadUrl(HOME);
    }

    private void applyInsets(FrameLayout root) {
        if (Build.VERSION.SDK_INT < 30) return;
        getWindow().setDecorFitsSystemWindows(false);
        getWindow().getInsetsController().setSystemBarsAppearance(
            WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
            WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets padding = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(padding.left, padding.top, padding.right, padding.bottom);
            return insets;
        });
        root.requestApplyInsets();
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setGeolocationEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSafeBrowsingEnabled(true);
        settings.setUserAgentString(settings.getUserAgentString() + " MoumouAndroid/" + installedVersion());
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, false);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!isPlatform(uri)) return true;
                if ((HOME + "android/location-settings").equals(uri.toString())) {
                    if (request.isForMainFrame() && request.hasGesture()) {
                        try {
                            startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.parse("package:" + getPackageName())));
                        } catch (ActivityNotFoundException | SecurityException e) {
                            Toast.makeText(MainActivity.this, "请在系统设置中允许某某OA使用位置", Toast.LENGTH_LONG).show();
                        }
                    }
                    return true;
                }
                if ((HOME + "android/message-diagnostics").equals(uri.toString())) {
                    if (request.isForMainFrame() && request.hasGesture() && "GET".equals(request.getMethod())) {
                        MessageDiagnostics.open(MainActivity.this);
                    }
                    return true;
                }
                if (request.isForMainFrame() && "GET".equals(request.getMethod()) && isDownload(uri)) {
                    download(uri);
                    return true;
                }
                return false;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                finishWeather(false);
                closeBadgePort();
                if (isPlatform(Uri.parse(url))) {
                    retryUrl = url;
                    connectionError.setVisibility(View.GONE);
                    view.setVisibility(View.VISIBLE);
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                String current = view.getUrl();
                if (current == null || !isPlatform(Uri.parse(url)) || !isPlatform(Uri.parse(current))) return;
                closeBadgePort();
                WebMessagePort[] ports = view.createWebMessageChannel();
                badgePort = ports[0];
                badgePort.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
                    @Override
                    public void onMessage(WebMessagePort port, WebMessage message) {
                        if (ports[0] != badgePort || message.getData() == null) return;
                        String value = message.getData();
                        if ("off".equals(value)) receiveCount(-1);
                        else if (value.matches("[0-9]{1,9}")) receiveCount(Integer.parseInt(value));
                    }
                });
                view.postWebMessage(new WebMessage("oa-unread", new WebMessagePort[]{ports[1]}), Uri.parse(HOME));
                BadgeJob.refresh(MainActivity.this);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showConnectionError();
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && response.getStatusCode() >= 500) showConnectionError();
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int value) {
                progress.setProgress(value);
                progress.setVisibility(value < 100 && connectionError.getVisibility() != View.VISIBLE ? View.VISIBLE : View.GONE);
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                if (!trustedWeatherPage(origin) || weatherCallback != null || pendingMedia != null ||
                        requestingNotifications || !resumed) {
                    callback.invoke(origin, false, false);
                    return;
                }
                weatherCallback = callback;
                weatherOrigin = origin;
                if (checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
                    finishWeather(true);
                } else {
                    requestPermissions(new String[]{Manifest.permission.ACCESS_COARSE_LOCATION}, WEATHER_LOCATION);
                }
            }

            @Override
            public void onGeolocationPermissionsHidePrompt() {
                weatherCallback = null;
                weatherOrigin = null;
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                if (!isPlatform(request.getOrigin()) || pendingMedia != null || weatherCallback != null || requestingNotifications) {
                    request.deny();
                    return;
                }
                ArrayList<String> permissions = new ArrayList<>();
                for (String resource : request.getResources()) {
                    String permission = capturePermission(resource);
                    if (permission == null) {
                        request.deny();
                        return;
                    }
                    if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) permissions.add(permission);
                }
                if (permissions.isEmpty()) {
                    request.grant(request.getResources());
                } else {
                    pendingMedia = request;
                    requestPermissions(permissions.toArray(new String[0]), CAPTURE_MEDIA);
                }
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingMedia == request) pendingMedia = null;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileResult != null) fileResult.onReceiveValue(null);
                fileResult = callback;
                try {
                    String url = view.getUrl();
                    if (url == null || !isPlatform(Uri.parse(url))) throw new IllegalStateException();
                    Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    picker.addCategory(Intent.CATEGORY_OPENABLE);
                    picker.setType("*/*");
                    picker.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                    startActivityForResult(picker, CHOOSE_FILE);
                } catch (ActivityNotFoundException | IllegalStateException error) {
                    fileResult.onReceiveValue(null);
                    fileResult = null;
                    toast(R.string.file_picker_unavailable);
                }
                return true;
            }
        });
        webView.setDownloadListener((url, agent, disposition, mime, size) -> download(Uri.parse(url)));
    }

    private boolean trustedWeatherPage(String origin) {
        String url = webView.getUrl();
        return origin != null && url != null && isPlatform(Uri.parse(origin)) && isPlatform(Uri.parse(url));
    }

    private void finishWeather(boolean allow) {
        GeolocationPermissions.Callback callback = weatherCallback;
        String origin = weatherOrigin;
        weatherCallback = null;
        weatherOrigin = null;
        if (callback != null) callback.invoke(origin, allow && trustedWeatherPage(origin), false);
    }

    private void closeBadgePort() {
        if (badgePort != null) badgePort.close();
        badgePort = null;
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (webView.getUrl() != null) BadgeJob.refresh(this);
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        // SPA login may complete after onPageFinished without another page load.
        if (webView.getUrl() != null) BadgeJob.refresh(this);
    }

    @Override
    protected void onPause() {
        resumed = false;
        super.onPause();
    }

    void receiveCount(int count) {
        unread = count;
        syncBadge();
    }

    void openNotificationSettings() {
        try {
            startActivity(new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName()));
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            Toast.makeText(this, "请在系统设置中打开某某OA 通知权限", Toast.LENGTH_LONG).show();
        }
    }

    private void syncBadge() {
        if (requestingNotifications || isFinishing() || isDestroyed()) return;
        if (resumed && weatherCallback == null && pendingMedia == null && unread >= 0 && Build.VERSION.SDK_INT >= 33 &&
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
                !getPreferences(MODE_PRIVATE).getBoolean("askedNotifications", false)) {
            getPreferences(MODE_PRIVATE).edit().putBoolean("askedNotifications", true).apply();
            requestingNotifications = true;
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, ALLOW_BADGE);
            return;
        }
        BadgeJob.sync(this, unread);
        if (resumed && unread > 0 && !showedNotificationHelp && BadgeJob.blocked(this)) {
            showedNotificationHelp = true;
            new android.app.AlertDialog.Builder(this)
                .setTitle("待办提醒未开启")
                .setMessage("当前有 " + unread + " 条待办或未读消息。请检查某某OA 的允许通知、未读消息和桌面角标开关。")
                .setNegativeButton("暂不开启", null)
                .setPositiveButton("通知设置", (dialog, which) -> openNotificationSettings()).show();
        }
    }

    private static boolean isPlatform(Uri uri) {
        return "https".equals(uri.getScheme()) && PLATFORM_HOST.equals(uri.getHost())
            && uri.getUserInfo() == null && (uri.getPort() == -1 || uri.getPort() == 443);
    }

    private static String capturePermission(String resource) {
        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) return Manifest.permission.RECORD_AUDIO;
        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) return Manifest.permission.CAMERA;
        return null;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == WEATHER_LOCATION) {
            finishWeather(grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED);
            return;
        }
        if (requestCode == ALLOW_BADGE) {
            requestingNotifications = false;
            syncBadge();
            return;
        }
        if (requestCode != CAPTURE_MEDIA || pendingMedia == null) return;
        PermissionRequest request = pendingMedia;
        pendingMedia = null;
        String url = webView.getUrl();
        if (url == null || !isPlatform(Uri.parse(url))) {
            request.deny();
            return;
        }
        for (String resource : request.getResources()) {
            if (checkSelfPermission(capturePermission(resource)) != PackageManager.PERMISSION_GRANTED) {
                request.deny();
                return;
            }
        }
        request.grant(request.getResources());
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == ALLOW_INSTALL) {
            if (getPackageManager().canRequestPackageInstalls()) startUpgrade();
            else toast(R.string.install_permission);
            return;
        }
        if (requestCode != CHOOSE_FILE || fileResult == null) return;
        ValueCallback<Uri[]> callback = fileResult;
        fileResult = null;
        ClipData selected = resultCode == RESULT_OK && data != null ? data.getClipData() : null;
        Uri[] files;
        if (selected != null) {
            files = new Uri[selected.getItemCount()];
            for (int i = 0; i < files.length; i++) files[i] = selected.getItemAt(i).getUri();
        } else {
            files = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
        }
        if (files != null) {
            for (Uri file : files) {
                if (file == null || !"content".equals(file.getScheme())) {
                    files = null;
                    break;
                }
            }
        }
        callback.onReceiveValue(files);
    }

    private static boolean isDownload(Uri uri) {
        String path = uri.getEncodedPath();
        return path != null && (path.equals("/android/download") ||
            path.equals("/help/moumou-user-guide.docx") ||
            path.matches("/api/attachments/[0-9]+|/api/excel/[a-z-]+/(?:export|template)|" +
                "/api/chat/(?:group|branch|project|direct)/[0-9]+/attachments/[0-9]+|" +
                "/api/tenders/(?:drafts|archives)/[0-9]+/export|/api/tenders/drafts/[0-9]+/materials/files/[0-9]+"));
    }

    private long installedVersion() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).getLongVersionCode();
        } catch (PackageManager.NameNotFoundException e) {
            throw new IllegalStateException(e);
        }
    }

    private void startUpgrade() {
        if (updating) return;
        if (!getPackageManager().canRequestPackageInstalls()) {
            try {
                startActivityForResult(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getPackageName())), ALLOW_INSTALL);
            } catch (ActivityNotFoundException e) {
                toast(R.string.install_permission);
            }
            return;
        }
        updating = true;
        toast(R.string.download_started);
        downloads.execute(() -> {
            try {
                Uri apk = AppUpdate.download(this, installedVersion());
                runOnUiThread(() -> {
                    updating = false;
                    if (isFinishing() || isDestroyed()) return;
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW)
                            .setDataAndType(apk, "application/vnd.android.package-archive")
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
                    } catch (ActivityNotFoundException | SecurityException e) {
                        toast(R.string.install_manual);
                    }
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    updating = false;
                    toast(R.string.update_failed);
                });
            }
        });
    }

    private void download(Uri uri) {
        String path = uri.getEncodedPath();
        if (!isPlatform(uri) || path == null || !(isDownload(uri) || path.matches("/api/attachments/[0-9]+/preview"))) return;
        if ("/android/download".equals(path)) {
            startUpgrade();
            return;
        }
        String url = uri.toString();
        boolean requiresSession = path.startsWith("/api/");
        String cookie = requiresSession ? CookieManager.getInstance().getCookie(url) : null;
        if (requiresSession && (cookie == null || cookie.isEmpty())) {
            toast(R.string.download_sign_in);
            return;
        }
        toast(R.string.download_started);
        downloads.execute(() -> saveDownload(url, cookie));
    }

    private void saveDownload(String url, String cookie) {
        ContentResolver resolver = getContentResolver();
        HttpURLConnection connection = null;
        Uri file = null;
        try {
            connection = (HttpURLConnection) new URL(url).openConnection();
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(30000);
            connection.setInstanceFollowRedirects(false);
            if (cookie != null) connection.setRequestProperty("Cookie", cookie);
            if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) throw new IOException();
            String mime = connection.getContentType();
            mime = mime == null ? "application/octet-stream" : mime.split(";", 2)[0].trim();
            boolean genericMime = "application/octet-stream".equalsIgnoreCase(mime);
            String name = URLUtil.guessFileName(url, connection.getHeaderField("Content-Disposition"), genericMime ? null : mime)
                .replaceAll("[\\p{Cc}/\\\\]", "_");
            int extension = name.lastIndexOf('.');
            if (genericMime && extension >= 0) {
                String inferredMime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(extension + 1).toLowerCase(Locale.ROOT));
                if (inferredMime != null) mime = inferredMime;
            }
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
            values.put(MediaStore.Downloads.MIME_TYPE, mime);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            file = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (file == null) throw new IOException();
            try (InputStream in = connection.getInputStream(); OutputStream out = resolver.openOutputStream(file)) {
                if (out == null) throw new IOException();
                byte[] buffer = new byte[16384];
                int length;
                while ((length = in.read(buffer)) != -1) out.write(buffer, 0, length);
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            if (resolver.update(file, values, null, null) != 1) throw new IOException();
            runOnUiThread(() -> toast(R.string.download_complete));
        } catch (IOException | RuntimeException error) {
            if (file != null) resolver.delete(file, null, null);
            runOnUiThread(() -> toast(R.string.download_failed));
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private View errorView() {
        LinearLayout layout = new LinearLayout(this);
        layout.setBackgroundColor(0xfff3f6fa);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setGravity(Gravity.CENTER);
        TextView text = new TextView(this);
        text.setText(R.string.connection_error);
        text.setTextSize(17);
        text.setGravity(Gravity.CENTER);
        text.setPadding(dp(20), 0, dp(20), dp(16));
        layout.addView(text);
        Button retry = new Button(this);
        retry.setText(R.string.retry);
        retry.setOnClickListener(view -> webView.loadUrl(retryUrl));
        layout.addView(retry);
        return layout;
    }

    private void showConnectionError() {
        connectionError.setVisibility(View.VISIBLE);
        webView.setVisibility(View.INVISIBLE);
        progress.setVisibility(View.GONE);
    }

    private int dp(int units) {
        return Math.round(getResources().getDisplayMetrics().density * units);
    }

    private void toast(int message) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        webView.saveState(state);
        super.onSaveInstanceState(state);
    }

    @Override
    public void onBackPressed() {
        navigateBack();
    }

    private void navigateBack() {
        if (webView.canGoBack()) webView.goBack();
        else finish();
    }

    @Override
    protected void onDestroy() {
        if (fileResult != null) fileResult.onReceiveValue(null);
        if (pendingMedia != null) pendingMedia.deny();
        pendingMedia = null;
        finishWeather(false);
        closeBadgePort();
        downloads.shutdown();
        ((FrameLayout) webView.getParent()).removeView(webView);
        webView.destroy();
        super.onDestroy();
    }
}
