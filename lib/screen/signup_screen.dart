import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;

import '../penguin_theme.dart';

typedef SignupResult = ({String email, bool verified});

enum _SignupAction { send, resend, verify }

class SignupScreen extends StatefulWidget {
  const SignupScreen({
    super.key,
    required this.client,
    required this.endpoint,
    this.initialEmail = '',
  });

  final http.Client client;
  final Uri Function(String) endpoint;
  final String initialEmail;

  @override
  State<SignupScreen> createState() => _SignupScreenState();
}

class _SignupScreenState extends State<SignupScreen> {
  final _form = GlobalKey<FormState>();
  late final _email = TextEditingController(text: widget.initialEmail);
  final _name = TextEditingController();
  final _code = TextEditingController();
  final _password = TextEditingController();
  final _resendWait = <String, Timer>{};
  bool _checkingCode = false;
  bool _reveal = false;
  _SignupAction? _action;
  String? _error;
  String? _notice;

  bool get _busy => _action != null;
  String get _address => _email.text.trim().toLowerCase();
  bool get _waitingToResend => _resendWait.containsKey(_address);
  String get _token => _code.text.replaceAll(RegExp(r'[\s-]'), '').toLowerCase();

  @override
  void dispose() {
    for (final timer in _resendWait.values) {
      timer.cancel();
    }
    _email.dispose();
    _code.dispose();
    _name.dispose();
    _password.dispose();
    super.dispose();
  }

  void _startResendWait() {
    final email = _address;
    _resendWait[email]?.cancel();
    _resendWait[email] = Timer(const Duration(minutes: 1), () {
      if (mounted) setState(() => _resendWait.remove(email));
    });
  }

  String? _checkEmail(String? value) {
    final email = (value ?? '').trim().toLowerCase();
    final parts = email.split('@');
    if (parts.length == 2 && email.length <= 254 &&
        (parts.last == 'student.ysu.edu' || parts.last == 'ysu.edu')) {
      final local = parts.first;
      if (local.isNotEmpty && local.length <= 64 && !local.startsWith('.') &&
          !local.endsWith('.') && !local.contains('..') &&
          RegExp(r"^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$").hasMatch(local)) {
        return null;
      }
    }
    return 'Enter an @student.ysu.edu or @ysu.edu email address.';
  }

  void _showCodeForm() {
    if (_busy || !_form.currentState!.validate()) return;
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() { _checkingCode = true; _error = null; _notice = null; });
  }

  void _changeEmail() {
    _code.clear();
    _password.clear();
    _name.clear();
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      _checkingCode = false;
      _reveal = false;
      _error = null;
      _notice = null;
    });
  }

  void _finish(bool verified) {
    _password.clear();
    _code.clear();
    Navigator.of(context).pop<SignupResult>((email: _address, verified: verified));
  }

  String _failure(http.Response response, Map? body, bool verify) {
    final problem = body?['error'];
    final code = problem is Map ? problem['code'] : null;
    if (code == 'INVALID_VERIFICATION') {
      return 'This code is invalid or expired. Check the email address and the latest code, or request another.';
    }
    if (response.statusCode == 429) {
      final seconds = int.tryParse(response.headers['retry-after'] ?? '');
      if (seconds != null && seconds > 0) {
        return 'Too many attempts. Try again in ${seconds == 1 ? "1 second" : "$seconds seconds"}.';
      }
      return 'Too many attempts. Try again later.';
    }
    if (response.statusCode == 400) {
      return verify
          ? 'Check the code, display name, and password and try again.'
          : 'Check your YSU email address and try again.';
    }
    if (!verify && code == 'SIGNUP_UNAVAILABLE') {
      return 'Verification email is unavailable. Please try again later.';
    }
    return verify
        ? 'Could not verify your email. Please try again.'
        : 'Could not request a verification code. Please try again.';
  }

  Future<void> _submit(_SignupAction action) async {
    if (_busy || (action != _SignupAction.resend && !_form.currentState!.validate())) return;
    if (action != _SignupAction.verify && _waitingToResend) {
      if (action == _SignupAction.send) _showCodeForm();
      return;
    }
    FocusManager.instance.primaryFocus?.unfocus();
    final verify = action == _SignupAction.verify;
    setState(() { _action = action; _error = null; _notice = null; });
    try {
      final response = await widget.client.post(
        widget.endpoint(verify ? '/api/auth/verify-email' : '/api/auth/register'),
        headers: const {'Content-Type': 'application/json'},
        body: jsonEncode({
          'email': _address,
          if (verify) ...{
            'token': _token,
            'displayName': _name.text.trim(),
            'password': _password.text,
          },
        }),
      ).timeout(const Duration(seconds: 25));
      if (!mounted) return;
      Map? body;
      try {
        final decoded = jsonDecode(utf8.decode(response.bodyBytes));
        if (decoded is Map) body = decoded;
      } on FormatException {
        // An HTML proxy response cannot confirm an account request.
      }
      if (response.statusCode != (verify ? 200 : 202) || body?['message'] is! String) {
        setState(() => _error = _failure(response, body, verify));
        return;
      }
      if (verify) {
        _finish(true);
      } else {
        _startResendWait();
        setState(() {
          _checkingCode = true;
          if (action == _SignupAction.resend) {
            _notice = 'Request received. Check your YSU inbox for the latest code.';
          }
        });
      }
    } on TimeoutException {
      if (mounted) {
        setState(() => _error = verify
            ? 'Verification timed out. Try signing in, or try the code again.'
            : 'The request timed out. Check your YSU inbox before requesting another code.');
      }
    } on Exception {
      if (mounted) setState(() => _error = 'Could not reach Penguin Search. Check your connection and try again.');
    } finally {
      if (mounted) setState(() => _action = null);
    }
  }

  Widget _emailForm() => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
    const Text('Create your Penguin Search account', style: TextStyle(fontSize: 24, fontWeight: FontWeight.bold)),
    const SizedBox(height: 8),
    const Text('Use your YSU email to get a verification code.', style: TextStyle(color: PenguinColors.muted)),
    const SizedBox(height: 20),
    TextFormField(
      key: const Key('signup-email'), controller: _email, enabled: !_busy,
      keyboardType: TextInputType.emailAddress, autocorrect: false,
      autofillHints: const [AutofillHints.email], validator: _checkEmail,
      decoration: const InputDecoration(labelText: 'YSU email', prefixIcon: Icon(Icons.alternate_email)),
      onFieldSubmitted: (_) => _submit(_SignupAction.send),
    ),
    ..._feedback(),
    const SizedBox(height: 16),
    FilledButton.icon(onPressed: _busy ? null : () => _submit(_SignupAction.send),
      icon: const Icon(Icons.mail_outline), label: Text(_busy ? 'Requesting code…' : 'Send verification code')),
    TextButton(onPressed: _busy ? null : _showCodeForm, child: const Text('I already have a code')),
  ]);

  List<Widget> _feedback() => [
    if (_error != null || _notice != null) Padding(
      padding: const EdgeInsets.only(top: 12), child: Semantics(liveRegion: true,
        child: Text(_error ?? _notice!, style: TextStyle(
          color: _error == null ? PenguinColors.charcoal : Theme.of(context).colorScheme.error))),
    ),
  ];

  Widget _verifyForm() => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
    const Text('Verify your YSU email', style: TextStyle(fontSize: 24, fontWeight: FontWeight.bold)),
    const SizedBox(height: 8),
    Text('If this address needs verification, check the inbox or Junk Email folder for $_address. '
        'Your code is valid for 30 minutes.', style: const TextStyle(color: PenguinColors.muted)),
    Align(alignment: Alignment.centerLeft, child: TextButton(
      onPressed: _busy ? null : _changeEmail, child: const Text('Change email'))),
    TextFormField(
      key: const Key('signup-code'), controller: _code, enabled: !_busy,
      autocorrect: false, enableSuggestions: false, textInputAction: TextInputAction.next,
      autofillHints: const [AutofillHints.oneTimeCode],
      decoration: const InputDecoration(labelText: 'Verification code', helperText: 'Paste the 16-character code from your email.'),
      validator: (_) => RegExp(r'^[0-9a-f]{16}$').hasMatch(_token) ? null : 'Enter the 16-character code from your email.',
    ),
    const SizedBox(height: 16),
    TextFormField(
      key: const Key('signup-name'), controller: _name, enabled: !_busy,
      textCapitalization: TextCapitalization.words, textInputAction: TextInputAction.next,
      autofillHints: const [AutofillHints.nickname],
      decoration: const InputDecoration(labelText: 'Display name'),
      validator: (v) {
        final name = (v ?? '').trim();
        return name.isEmpty || name.runes.length > 80 || RegExp(r'[\x00-\x1F\x7F]').hasMatch(name)
            ? 'Enter a display name of 1 to 80 characters.' : null;
      },
    ),
    const SizedBox(height: 16),
    TextFormField(
      key: const Key('signup-password'), controller: _password, enabled: !_busy,
      obscureText: !_reveal, autocorrect: false, enableSuggestions: false,
      autofillHints: const [AutofillHints.newPassword],
      decoration: InputDecoration(labelText: 'Penguin Search password',
        helperText: 'Create a separate app password with 15 to 128 characters.', helperMaxLines: 2,
        suffixIcon: IconButton(tooltip: _reveal ? 'Hide password' : 'Show password',
          onPressed: _busy ? null : () => setState(() => _reveal = !_reveal),
          icon: Icon(_reveal ? Icons.visibility_off_outlined : Icons.visibility_outlined))),
      validator: (v) {
        final password = v ?? '';
        final length = password.runes.length;
        return password.trim().isEmpty || length < 15 || length > 128
            ? 'Use 15 to 128 characters, including something other than spaces.' : null;
      },
      onFieldSubmitted: (_) => _submit(_SignupAction.verify),
    ),
    ..._feedback(),
    const SizedBox(height: 16),
    FilledButton.icon(onPressed: _busy ? null : () => _submit(_SignupAction.verify),
      icon: const Icon(Icons.verified_user_outlined),
      label: Text(_action == _SignupAction.verify ? 'Verifying…' : 'Verify and continue')),
    TextButton(key: const Key('signup-resend'), onPressed: _busy || _waitingToResend ? null : () => _submit(_SignupAction.resend),
      child: Text(_action == _SignupAction.resend ? 'Requesting code…' : 'Resend code')),
    if (_waitingToResend) const Text('You can request another code one minute after your last request.',
      textAlign: TextAlign.center, style: TextStyle(fontSize: 12, color: PenguinColors.muted)),
    TextButton(onPressed: _busy ? null : () => _finish(false), child: const Text('Back to sign in')),
  ]);

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: !_busy,
      child: Scaffold(
        appBar: AppBar(title: const Text('Create account')),
        body: SafeArea(child: Center(child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 480),
          child: SingleChildScrollView(padding: const EdgeInsets.all(24),
            child: AutofillGroup(onDisposeAction: AutofillContextAction.cancel,
              child: Form(key: _form, child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Center(child: Image.asset('assets/penguin_logo.png', width: 96, semanticLabel: 'Penguin Search')),
                const SizedBox(height: 16),
                if (_checkingCode) _verifyForm() else _emailForm(),
              ]))),
          ),
        ))),
      ),
    );
  }
}
