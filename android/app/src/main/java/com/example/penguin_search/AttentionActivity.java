package com.example.penguin_search;

import android.Manifest;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import io.flutter.embedding.android.FlutterActivity;
import io.flutter.embedding.engine.FlutterEngine;
import io.flutter.plugin.common.MethodCall;
import io.flutter.plugin.common.MethodChannel;

public class AttentionActivity extends FlutterActivity {
    private MethodChannel channel;
    private MethodChannel.Result permissionReply;

    @Override public void configureFlutterEngine(FlutterEngine engine) {
        super.configureFlutterEngine(engine);
        channel = new MethodChannel(engine.getDartExecutor().getBinaryMessenger(), "penguin_search/attention");
        channel.setMethodCallHandler(this::handleAttention);
    }

    private void handleAttention(MethodCall call, MethodChannel.Result reply) {
        try {
            switch (call.method) {
                case "setSession":
                    AttentionNotifications.setSession(this, call.argument("token"), call.argument("origin"), call.argument("expiresAt"));
                    reply.success(null);
                    break;
                case "recoverSession":
                    reply.success(AttentionNotifications.recover(this));
                    break;
                case "clearSession":
                    AttentionNotifications.clearIfCurrent(this, call.argument("token"));
                    reply.success(null);
                    break;
                case "isEnabled":
                    reply.success(AttentionNotifications.enabled(this));
                    break;
                case "setCounts":
                    AttentionNotifications.onCounts(this, call.argument("token"), call.argument("unreadMessages"),
                        call.argument("pendingReviews"), call.argument("pendingReturns"));
                    reply.success(null);
                    break;
                case "takeTarget":
                    Intent intent = getIntent();
                    String target = AttentionNotifications.target(this, call.argument("token"), intent);
                    if (target != null) intent.setAction(Intent.ACTION_MAIN);
                    reply.success(target);
                    break;
                case "requestPermission":
                    if (permissionReply != null) { reply.success(false); break; }
                    AttentionNotifications.optIn(this);
                    if (Build.VERSION.SDK_INT >= 33 &&
                        checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                        permissionReply = reply;
                        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 37401);
                    } else {
                        reply.success(AttentionNotifications.enabled(this));
                    }
                    break;
                case "openSettings":
                    Intent settings = Build.VERSION.SDK_INT >= 26
                        ? new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())
                        : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()));
                    startActivity(settings);
                    reply.success(null);
                    break;
                default: reply.notImplemented();
            }
        } catch (Exception problem) {
            if (permissionReply == reply) permissionReply = null;
            reply.error("attention_unavailable", "Device notifications are unavailable.", null);
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(code, permissions, grantResults);
        if (code == 37401 && permissionReply != null) {
            MethodChannel.Result reply = permissionReply;
            permissionReply = null;
            reply.success(AttentionNotifications.enabled(this));
        }
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (channel != null && AttentionNotifications.OPEN.equals(intent.getAction())) {
            channel.invokeMethod("attentionTap", null);
        }
    }

    @Override public void cleanUpFlutterEngine(FlutterEngine engine) {
        if (permissionReply != null) { permissionReply.success(false); permissionReply = null; }
        if (channel != null) { channel.setMethodCallHandler(null); channel = null; }
        super.cleanUpFlutterEngine(engine);
    }
}
