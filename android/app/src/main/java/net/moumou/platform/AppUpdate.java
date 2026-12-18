package net.moumou.platform;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Locale;
import org.json.JSONObject;

final class AppUpdate {
    private static void fetch(String path, OutputStream out, int limit) throws IOException {
        HttpURLConnection request = (HttpURLConnection) new URL(MainActivity.HOME + path).openConnection();
        try {
            request.setInstanceFollowRedirects(false);
            request.setUseCaches(false);
            request.setConnectTimeout(10000);
            request.setReadTimeout(30000);
            if (request.getResponseCode() != 200) throw new IOException();
            try (InputStream input = request.getInputStream()) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = input.read(buf)) != -1) {
                    limit -= n;
                    if (limit < 0) throw new IOException();
                    out.write(buf, 0, n);
                }
            }
        } finally {
            request.disconnect();
        }
    }

    static Uri download(Context context, long installed) throws Exception {
        ByteArrayOutputStream metadata = new ByteArrayOutputStream();
        fetch("api/android-release", metadata, 16384);
        JSONObject release = new JSONObject(metadata.toString("UTF-8")).getJSONObject("release");
        long version = release.getLong("versionCode");
        int size = release.getInt("size");
        if (version <= installed || size <= 0 || size > 20 * 1024 * 1024) throw new IOException();
        File file = File.createTempFile("upgrade-", ".apk", context.getCacheDir());
        try {
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            try (OutputStream out = new java.security.DigestOutputStream(new FileOutputStream(file), sha)) {
                fetch("android/download", out, size);
            }
            StringBuilder hex = new StringBuilder();
            for (byte b : sha.digest()) hex.append(String.format(Locale.ROOT, "%02x", b & 255));
            if (file.length() != size || !hex.toString().equalsIgnoreCase(release.getString("sha256"))) throw new IOException();
            PackageManager pm = context.getPackageManager();
            PackageInfo apk = pm.getPackageArchiveInfo(file.getPath(), PackageManager.GET_SIGNING_CERTIFICATES);
            PackageInfo current = pm.getPackageInfo(context.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
            if (apk == null || !current.packageName.equals(apk.packageName) || apk.getLongVersionCode() != version ||
                    apk.signingInfo == null || !Arrays.equals(current.signingInfo.getApkContentsSigners(),
                    apk.signingInfo.getApkContentsSigners())) throw new IOException();

            ContentResolver resolver = context.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, "moumou-oa-" + version + ".apk");
            values.put(MediaStore.Downloads.MIME_TYPE, "application/vnd.android.package-archive");
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new IOException();
            try {
                try (OutputStream out = resolver.openOutputStream(uri)) {
                    if (out == null) throw new IOException();
                    Files.copy(file.toPath(), out);
                }
                values.clear();
                values.put(MediaStore.Downloads.IS_PENDING, 0);
                if (resolver.update(uri, values, null, null) != 1) throw new IOException();
                return uri;
            } catch (Exception e) {
                resolver.delete(uri, null, null);
                throw e;
            }
        } finally {
            file.delete();
        }
    }
}
