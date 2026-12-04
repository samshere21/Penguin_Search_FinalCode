import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;

import '../penguin_theme.dart';
import 'admin_dashboard.dart';
import 'android_attention.dart';
import 'signed_in_reports.dart';
import 'signup_screen.dart';

class DemoEntryScreen extends StatefulWidget {
  const DemoEntryScreen({
    super.key,
    required this.onOpenDemo,
    this.apiOrigin = const String.fromEnvironment('PENGUIN_API_ORIGIN'),
  });

  final VoidCallback onOpenDemo;
  final String apiOrigin;

  @override
  State<DemoEntryScreen> createState() => _DemoEntryScreenState();
}

class _DemoEntryScreenState extends State<DemoEntryScreen> {
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _form = GlobalKey<FormState>();
  final _client = http.Client();
  int _loginAttempt = 0;
  Timer? _expiry;
  String? _token;
  String? _signedInEmail;
  String? _displayName;
  String? _userId;
  bool _isAdministrator = false;
  String? _message;
  bool _showForm = false;
  bool _busy = false;
  bool _reveal = false;

  bool _restoring = false;

  @override
  void initState() {
    super.initState();
    if (AndroidAttention.available) unawaited(_restoreSession());
  }

  Future<void> _restoreSession() async {
    try {
      final saved = await AndroidAttention.recoverSession();
      if (!mounted || saved == null || _showForm || _busy ||
          ModalRoute.of(context)?.isCurrent != true) {
        return;
      }
      final token = saved['token'];
      if (token is! String || token.isEmpty) return;
      final me = _endpoint('/api/auth/me');
      final expires = saved['expiresAt'];
      final deadline = expires is String ? DateTime.tryParse(expires) : null;
      if (saved['origin'] != me.origin || deadline == null || !deadline.isAfter(DateTime.now())) {
        await AndroidAttention.clearSession(token);
        return;
      }
      setState(() => _restoring = true);
      final response = await _client.get(me, headers: {'Authorization': 'Bearer $token'})
          .timeout(const Duration(seconds: 8));
      if (!mounted) return;
      if (response.statusCode == 401 || response.statusCode == 403) {
        await AndroidAttention.clearSession(token);
        return;
      }
      if (response.statusCode != 200) return;
      final body = jsonDecode(utf8.decode(response.bodyBytes));
      if (body is Map) _acceptSession(token, body);
    } on Exception {
      // Allow sign-in if the saved session cannot be verified right now.
    } finally {
      if (mounted && _restoring) setState(() => _restoring = false);
    }
  }

  Uri _endpoint(String path) {
    if (kIsWeb) return Uri.base.resolve(path);
    final origin = widget.apiOrigin;
    if (origin.isEmpty) {
      throw const FormatException('Set the API origin for this device.');
    }
    return Uri.parse(origin).resolve(path);
  }

  void _endSession(String token, {required bool expired, String? message}) {
    if (!mounted || _token != token) return;
    unawaited(AndroidAttention.clearSession(token));
    _expiry?.cancel();
    _expiry = null;
    setState(() {
      _token = null;
      _signedInEmail = null;
      _displayName = null;
      _reveal = false;
      _userId = null;
      _isAdministrator = false;
      _email.clear();
      _password.clear();
      _showForm = expired || message != null;
      _message = message ?? (expired ? 'Your session expired. Please sign in again.' : null);
    });
    Navigator.of(context).popUntil((route) => route.isFirst);
  }

  @override
  void dispose() {
    _expiry?.cancel();
    _client.close();
    _email.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _signIn() async {
    if (_busy || !_form.currentState!.validate()) return;
    _loginAttempt++;
    setState(() {
      _busy = true;
      _message = null;
    });
    try {
      final response = await _client.post(
        _endpoint('/api/auth/login'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({
          'email': _email.text.trim(),
          'password': _password.text,
        }),
      ).timeout(const Duration(seconds: 20));
      if (!mounted) return;
      if (response.statusCode != 200) {
        _message = switch (response.statusCode) {
          401 => 'Unable to sign in. Check your verified YSU email and Penguin Search password.',
          429 => 'Too many attempts. Please try again later.',
          _ => 'Sign-in is unavailable. Please try again.',
        };
        return;
      }

      final body = jsonDecode(utf8.decode(response.bodyBytes));
      if (body is! Map || body['user'] is! Map) {
        throw const FormatException();
      }
      final token = body['accessToken'];
      if (body['tokenType'] != 'Bearer' || token is! String) throw const FormatException();
      _acceptSession(token, body);
    } on FormatException {
      if (mounted) _message = 'Check the API address. A valid sign-in response was expected.';
    } on http.ClientException {
      if (mounted) _message = 'Could not reach Penguin Search. Check the backend connection.';
    } on TimeoutException {
      if (mounted) _message = 'Sign-in timed out. Please try again.';
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _acceptSession(String token, Map body) {
    if (body['user'] is! Map) throw const FormatException();
    final email = body['user']['email'];
    final userId = body['user']['id'];
    final expires = body['expiresAt'];
    final deadline = expires is String ? DateTime.tryParse(expires) : null;
    if (token.isEmpty ||
        userId is! String || userId.isEmpty ||
        email is! String || email.isEmpty || deadline == null ||
        !deadline.isAfter(DateTime.now())) {
      throw const FormatException();
    }

    _token = token;
    _signedInEmail = email;
    _isAdministrator = body['user']['appRole'] == 'moderator';
    final name = body['user']['displayName'];
    _displayName = name is String ? name : null;
    _reveal = false;
    _userId = userId;
    _password.clear();
    _expiry?.cancel();
    _expiry = Timer(
      deadline.difference(DateTime.now()),
      () => _endSession(token, expired: true),
    );
    if (_isAdministrator) {
      unawaited(_clearMemberNotifications(token));
    } else if (AndroidAttention.available) {
      unawaited(AndroidAttention.setSession(token, _endpoint('/api/auth/me').origin, deadline));
    }
  }

  Future<void> _clearMemberNotifications(String administratorToken) async {
    if (!AndroidAttention.available) return;
    // Also dismiss a previous member's notifications if a cold restore failed offline.
    final saved = await AndroidAttention.recoverSession();
    if (!mounted || _token != administratorToken) return;
    final savedToken = saved?['token'];
    await AndroidAttention.clearSession(savedToken is String ? savedToken : administratorToken);
  }

  Future<void> _signOut({String? message}) async {
    final token = _token;
    if (token == null) return;
    final attempt = _loginAttempt;
    _endSession(token, expired: false, message: message);

    try {
      final response = await _client.post(
        _endpoint('/api/auth/logout'),
        headers: {'Authorization': 'Bearer $token'},
      ).timeout(const Duration(seconds: 20));
      if (response.statusCode == 204 || response.statusCode == 401) return;
    } on http.ClientException {
      // The device is already signed out.
    } on TimeoutException {
      // The server may still process the request.
    }

    if (mounted && _loginAttempt == attempt && _token == null) {
      setState(() => _message = message ??
          'Signed out on this device. Server sign-out could not be confirmed.');
    }
  }

  void _showLogin(bool show) {
    if (_busy) return;
    _password.clear();
    setState(() {
      _showForm = show;
      _message = null;
      _reveal = false;
    });
  }

  Future<void> _openSignup() async {
    if (_busy) return;
    _password.clear();
    setState(() { _reveal = false; _message = null; });
    final result = await Navigator.of(context).push<SignupResult>(
      MaterialPageRoute(builder: (_) => SignupScreen(
        client: _client, endpoint: _endpoint, initialEmail: _email.text.trim(),
      )),
    );
    if (!mounted || result == null) return;
    _email.text = result.email;
    _showLogin(true);
    if (result.verified) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Email verified. Sign in with your Penguin Search password.')),
      );
    }
  }

  Widget _logo(double width) => Center(child: Image.asset(
    'assets/penguin_logo.png', width: width, fit: BoxFit.contain,
    semanticLabel: 'Penguin Search'));

  Widget _feedback() => Semantics(liveRegion: true, child: Padding(
    padding: const EdgeInsets.symmetric(vertical: 8),
    child: Text(_message!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
  ));

  Widget _loginForm() => AutofillGroup(child: Form(
    key: _form,
    child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      _logo(120),
      const SizedBox(height: 20),
      const Text('Welcome back', style: TextStyle(fontSize: 24, fontWeight: FontWeight.w700)),
      const SizedBox(height: 6),
      const Text('Use your verified YSU email and Penguin Search password.',
        style: TextStyle(color: PenguinColors.muted)),
      const SizedBox(height: 20),
      TextFormField(
        controller: _email, enabled: !_busy, keyboardType: TextInputType.emailAddress,
        textInputAction: TextInputAction.next, autofillHints: const [AutofillHints.username],
        autocorrect: false,
        decoration: const InputDecoration(labelText: 'University email', prefixIcon: Icon(Icons.alternate_email)),
        validator: (value) => (value ?? '').trim().isEmpty ? 'Enter your YSU email.' : null,
      ),
      const SizedBox(height: 16),
      TextFormField(
        controller: _password, enabled: !_busy, obscureText: !_reveal,
        autocorrect: false, enableSuggestions: false, autofillHints: const [AutofillHints.password],
        decoration: InputDecoration(labelText: 'Penguin Search password', prefixIcon: const Icon(Icons.lock_outline),
          suffixIcon: IconButton(tooltip: _reveal ? 'Hide password' : 'Show password',
            onPressed: () => setState(() => _reveal = !_reveal),
            icon: Icon(_reveal ? Icons.visibility_off_outlined : Icons.visibility_outlined))),
        validator: (value) => (value ?? '').isEmpty ? 'Enter your Penguin Search password.' : null,
        onFieldSubmitted: (_) => _signIn(),
      ),
      if (_message != null) _feedback(),
      const SizedBox(height: 16),
      FilledButton.icon(onPressed: _busy ? null : _signIn,
        icon: const Icon(Icons.login), label: Text(_busy ? 'Signing in…' : 'Sign in')),
      TextButton(onPressed: _busy ? null : _openSignup, child: const Text('Create account')),
    ]),
  ));

  Widget _welcome() => LayoutBuilder(builder: (context, box) {
    return SingleChildScrollView(
      padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 16),
      child: ConstrainedBox(
        constraints: BoxConstraints(minHeight: (box.maxHeight - 32).clamp(0.0, double.infinity).toDouble()),
        child: Column(mainAxisAlignment: MainAxisAlignment.spaceBetween,
          crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const SizedBox.shrink(),
          Column(children: [
            _logo(box.maxHeight < 650 ? 168 : 250),
            const SizedBox(height: 12),
            const Text("Lost something on campus?\nLet's bring it home.", textAlign: TextAlign.center,
              style: TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
            const SizedBox(height: 10),
            const Text('Report, search and return lost items across the YSU community.',
              textAlign: TextAlign.center, style: TextStyle(color: PenguinColors.muted)),
          ]),
          Padding(padding: const EdgeInsets.only(top: 24),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              if (_message != null) _feedback(),
              FilledButton.icon(onPressed: () => _showLogin(true), icon: const Icon(Icons.school_outlined),
                label: const Text('Sign in with your YSU account')),
              const SizedBox(height: 8),
              OutlinedButton.icon(onPressed: _openSignup, icon: const Icon(Icons.person_add_outlined),
                label: const Text('Create account')),
              const SizedBox(height: 6),
              const Text('Never post IDs, cards or private information.', textAlign: TextAlign.center,
                style: TextStyle(fontSize: 12, color: PenguinColors.muted)),
              TextButton(onPressed: widget.onOpenDemo, child: const Text('Open local demo')),
              const Text('DEVELOPMENT DEMO · Sample data resets on restart.', textAlign: TextAlign.center,
                style: TextStyle(fontSize: 11, color: PenguinColors.muted)),
            ])),
        ]),
      ),
    );
  });

  @override
  Widget build(BuildContext context) {
    if (_restoring) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    final email = _signedInEmail;
    final sessionToken = _token;
    if (email != null && sessionToken != null) {
      if (_isAdministrator) {
        return AdminDashboard(
          key: ValueKey(sessionToken),
          client: _client,
          reportsUri: _endpoint('/api/admin/reports'),
          token: sessionToken,
          email: email,
          onSignOut: _signOut,
          onSessionExpired: () => _endSession(sessionToken, expired: true),
          onAccessChanged: () => _signOut(message: 'Administrator access changed. Please sign in again.'),
        );
      }
      return SignedInReports(
        key: ValueKey(sessionToken), reportsUri: _endpoint('/api/reports'),
        token: sessionToken, userId: _userId!, client: _client, email: email,
        displayName: _displayName, onSignOut: _signOut,
        onSessionExpired: () => _endSession(sessionToken, expired: true),
      );
    }
    return PopScope(
      canPop: !_showForm,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop && _showForm) _showLogin(false);
      },
      child: Scaffold(
        appBar: _showForm ? AppBar(title: const Text('Sign in'),
          leading: IconButton(icon: const Icon(Icons.arrow_back), tooltip: 'Back',
            onPressed: _busy ? null : () => _showLogin(false))) : null,
        body: SafeArea(child: Align(alignment: Alignment.topCenter, child: SizedBox(
          width: 480,
          child: _showForm ? SingleChildScrollView(padding: const EdgeInsets.all(24),
            child: _loginForm()) : _welcome(),
        ))),
      ),
    );
  }
}
