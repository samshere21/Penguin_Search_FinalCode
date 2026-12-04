package com.example.penguin_search;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.text.SimpleDateFormat;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.UUID;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class AttentionNotifications {
    static final String OPEN = "com.example.penguin_search.OPEN_ATTENTION";
    private static final String CHANNEL = "penguin_attention";
    private static final int ID = 37402;
    private static final String KEY = "penguin_attention_session_v1";
    private static final String CIPHER = "AES/GCM/NoPadding";
    private static boolean loaded;
    private static boolean requested;
    private static Session current;
    // All access to current and revision occurs on Android's main thread.
    static long revision;

    static final class Session {
        final String token, origin, expiresAt, tag;
        final long expiry;
        Session(String token, String origin, String expiresAt, String tag) throws Exception {
            if (token == null || !token.matches("[0-9a-f]{64}") || tag == null || expiresAt == null ||
                !expiresAt.matches("\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,9})?Z")) {
                throw new IllegalArgumentException();
            }
            SimpleDateFormat utc = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
            utc.setLenient(false);
            utc.setTimeZone(TimeZone.getTimeZone("UTC"));
            this.expiry = utc.parse(expiresAt.replaceFirst("\\.\\d+Z$", "Z")).getTime();
            this.token = token;
            this.origin = origin;
            this.expiresAt = expiresAt;
            this.tag = tag;
        }
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(CHANNEL, Context.MODE_PRIVATE);
    }

    private static AtomicFile file(Context c) {
        return new AtomicFile(new File(c.getNoBackupFilesDir(), "attention_session"));
    }

    private static SecretKey key(boolean create) throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY)) return (SecretKey) ks.getKey(KEY, null);
        if (!create) throw new IllegalStateException();
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    private static void store(Context c, Session s) throws Exception {
        JSONObject json = new JSONObject().put("token", s.token).put("origin", s.origin)
            .put("expiresAt", s.expiresAt).put("tag", s.tag);
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        byte[] iv = cipher.getIV();
        if (iv.length != 12) throw new IllegalStateException();
        byte[] encrypted = cipher.doFinal(json.toString().getBytes(StandardCharsets.UTF_8));
        AtomicFile storage = file(c);
        FileOutputStream out = storage.startWrite();
        try {
            out.write(iv);
            out.write(encrypted);
            storage.finishWrite(out);
        } catch (Exception e) { storage.failWrite(out); throw e; }
    }

    static Session session(Context c) {
        if (!loaded) {
            loaded = true;
            AtomicFile stored = file(c);
            if (stored.getBaseFile().exists()) {
                try {
                    byte[] bytes = stored.readFully();
                    if (bytes.length < 28) throw new IllegalArgumentException();
                    Cipher cipher = Cipher.getInstance(CIPHER);
                    cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, Arrays.copyOf(bytes, 12)));
                    JSONObject obj = new JSONObject(new String(cipher.doFinal(bytes, 12, bytes.length - 12), StandardCharsets.UTF_8));
                    current = new Session(obj.getString("token"), obj.getString("origin"), obj.getString("expiresAt"), obj.getString("tag"));
                } catch (Exception e) {
                    forget(c);
                }
            } else if (prefs(c).getBoolean("opted", false)) {
                // Preferences may be restored from backup, while credentials are device-only.
                forget(c);
            }
        }
        if (current != null && current.expiry <= System.currentTimeMillis()) forget(c);
        return current;
    }

    static Map<String, String> recover(Context c) {
        Session s = session(c);
        if (s == null || !prefs(c).getBoolean("opted", false)) return null;
        Map<String,String> result = new HashMap<>();
        result.put("token", s.token);
        result.put("origin", s.origin);
        result.put("expiresAt", s.expiresAt);
        return result;
    }

    private static void forget(Context c) {
        current = null;
        requested = false;
        revision++;
        file(c).delete();
        c.getSystemService(JobScheduler.class).cancel(ID);
        c.getSystemService(NotificationManager.class).cancel(ID);
        prefs(c).edit().remove("counts").remove("opted").apply();
    }

    static void clearIfCurrent(Context c, String token) {
        Session s = session(c);
        if (s != null && s.token.equals(token)) forget(c);
    }

    static void setSession(Context c, String token, String origin, String expiresAt) throws Exception {
        Session old = session(c);
        boolean same = old != null && old.token.equals(token) && old.origin.equals(origin);
        if (old != null && !same) forget(c);
        URI uri = new URI(origin);
        String host = uri.getHost();
        boolean debug = (c.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        boolean devHost = "127.0.0.1".equals(host) || "localhost".equals(host) || "10.0.2.2".equals(host) || "[::1]".equals(host);
        if (host == null || uri.getRawUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null ||
            !uri.getRawPath().isEmpty() ||
            !("https".equals(uri.getScheme()) || (debug && devHost && "http".equals(uri.getScheme())))) {
            throw new IllegalArgumentException();
        }
        if (!same || !old.expiresAt.equals(expiresAt)) {
            Session next = new Session(token, origin, expiresAt, same ? old.tag : UUID.randomUUID().toString());
            if (next.expiry <= System.currentTimeMillis()) { forget(c); return; }
            if (prefs(c).getBoolean("opted", false)) store(c, next);
            current = next;
        }
        enabled(c);
    }

    static void optIn(Context c) {
        if (session(c) == null) throw new IllegalStateException();
        requested = true;
        enabled(c);
    }

    static boolean enabled(Context c) {
        Session s = session(c);
        boolean opted = prefs(c).getBoolean("opted", false);
        if (s == null || (!opted && !requested)) return false;
        NotificationManager manager = c.getSystemService(NotificationManager.class);
        boolean allowed = manager.areNotificationsEnabled();
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
            if (channel == null) {
                channel = new NotificationChannel(CHANNEL, "Messages and claims", NotificationManager.IMPORTANCE_DEFAULT);
                channel.setShowBadge(true);
                channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
                manager.createNotificationChannel(channel);
            }
            allowed &= manager.getNotificationChannel(CHANNEL).getImportance() != NotificationManager.IMPORTANCE_NONE;
        }
        JobScheduler scheduler = c.getSystemService(JobScheduler.class);
        if (allowed && !opted) {
            try {
                store(c, s);
                prefs(c).edit().putBoolean("opted", true).apply();
            } catch (Exception failure) {
                return false;
            }
        }
        if (allowed && scheduler.getPendingJob(ID) == null) {
            scheduler.schedule(new JobInfo.Builder(ID, new ComponentName(c, AttentionJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(15 * 60_000L).setPersisted(true).build());
        } else if (!allowed) {
            if (opted) {
                requested = true;
                file(c).delete();
                prefs(c).edit().remove("opted").apply();
            }
            if (scheduler.getPendingJob(ID) != null) scheduler.cancel(ID);
            manager.cancel(ID);
            prefs(c).edit().remove("counts").apply();
        }
        return allowed;
    }

    static void onCounts(Context c, String token, Number messages, Number reviews, Number returns) {
        Session s = session(c);
        if (s == null || !s.token.equals(token)) return;
        revision++;
        if (!enabled(c)) return;

        int m = count(messages), q = count(reviews), r = count(returns);
        String signature = m + "/" + q + "/" + r;
        SharedPreferences prefs = prefs(c);
        if (signature.equals(prefs.getString("counts", ""))) return;
        NotificationManager manager = c.getSystemService(NotificationManager.class);
        long total = (long)m + q + r;
        if (total == 0) {
            manager.cancel(ID);
        } else {
            Intent intent = new Intent(c, MainActivity.class).setAction(OPEN)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra("attentionTag", s.tag).putExtra("attentionTarget", m > 0 ? "messages" : "claims");
            PendingIntent open = PendingIntent.getActivity(c, ID, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, CHANNEL) : new Notification.Builder(c);
            if (Build.VERSION.SDK_INT >= 26) {
                builder.setBadgeIconType(Notification.BADGE_ICON_SMALL).setTimeoutAfter(Math.max(1L, s.expiry - System.currentTimeMillis()));
            }
            java.util.ArrayList<String> parts = new java.util.ArrayList<>();
            if (m > 0) parts.add(m + (m == 1 ? " unread message" : " unread messages"));
            if (q > 0) parts.add(q + (q == 1 ? " claim to review" : " claims to review"));
            if (r > 0) parts.add(r + (r == 1 ? " return to confirm" : " returns to confirm"));
            String text = android.text.TextUtils.join(" · ", parts);
            manager.notify(ID, builder.setContentTitle("Penguin Search").setSmallIcon(R.drawable.ic_penguin_attention)
                .setContentText(text).setStyle(new Notification.BigTextStyle().bigText(text))
                .setNumber((int)Math.min(total, Integer.MAX_VALUE)).setColor(0xffad2438)
                .setOnlyAlertOnce(true).setAutoCancel(false).setContentIntent(open).setVisibility(Notification.VISIBILITY_PRIVATE).build());
        }
        prefs.edit().putString("counts", signature).apply();
    }

    private static int count(Number value) {
        if (value == null || value.longValue() < 0) throw new IllegalArgumentException();
        return (int)Math.min(value.longValue(), Integer.MAX_VALUE);
    }

    static String target(Context c, String token, Intent intent) {
        Session s = session(c);
        if (s == null || !s.token.equals(token) || intent == null || !OPEN.equals(intent.getAction()) ||
            !s.tag.equals(intent.getStringExtra("attentionTag"))) return null;
        String target = intent.getStringExtra("attentionTarget");
        return "messages".equals(target) || "claims".equals(target) ? target : null;
    }
}
