import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// Android notifications are optional. In-app counts work on every platform.
class AndroidAttention {
  static const _channel = MethodChannel('penguin_search/attention');
  static bool get available => !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

  static Future<T?> _call<T>(String name, [Map<String, Object>? args]) async {
    if (!available) return null;
    try {
      return await _channel.invokeMethod<T>(name, args);
    } on MissingPluginException {
      return null;
    } on PlatformException {
      return null;
    }
  }

  static void onTap(VoidCallback? callback) {
    if (!available) return;
    _channel.setMethodCallHandler(callback == null ? null : (call) async {
      if (call.method == 'attentionTap') callback();
    });
  }

  static Future<void> setSession(String token, String origin, DateTime deadline) =>
      _call<void>('setSession', {'token': token, 'origin': origin,
        'expiresAt': deadline.toUtc().toIso8601String()});

  static Future<void> clearSession(String token) =>
      _call<void>('clearSession', {'token': token});

  static Future<Map<dynamic, dynamic>?> recoverSession() =>
      _call<Map<dynamic, dynamic>>('recoverSession');

  static Future<String?> takeTarget(String token) =>
      _call<String>('takeTarget', {'token': token});

  static Future<bool> isEnabled() async => await _call<bool>('isEnabled') ?? false;
  static Future<bool> requestPermission() async => await _call<bool>('requestPermission') ?? false;
  static Future<void> openSettings() => _call<void>('openSettings');

  static Future<void> setCounts(String token, int messages, int reviews, int returns) =>
      _call<void>('setCounts', {'token': token, 'unreadMessages': messages,
        'pendingReviews': reviews, 'pendingReturns': returns});
}
