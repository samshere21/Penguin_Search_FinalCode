import 'dart:async';
import 'dart:math';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show mapEquals;
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:image_picker/image_picker.dart';

import '../report.dart';
import '../penguin_theme.dart';
import 'android_attention.dart';
import 'live_report_form.dart';

part 'claim_chat.dart';
part 'member_report_detail.dart';

enum _Tab { home, search, reports, claims, messages }

typedef _ReportRows = List<Map<String, dynamic>>;

Widget _countBadge(int count, String description, {Widget? child, Key? key}) {
  if (count <= 0) return child ?? const SizedBox.shrink();
  return Semantics(
    label: '$count $description',
    child: Badge(
      key: key,
      backgroundColor: const Color(0xFFB82032),
      textColor: Colors.white,
      label: ExcludeSemantics(child: Text(count > 99 ? '99+' : '$count')),
      child: child,
    ),
  );
}

class SignedInReports extends StatefulWidget {
  const SignedInReports({
    super.key,
    required this.reportsUri,
    required this.token,
    required this.email,
    this.displayName,
    required this.onSignOut,
    required this.userId,
    required this.client,
    required this.onSessionExpired,
  });

  final Uri reportsUri;
  final String token;
  final String email;
  final String? displayName;
  final VoidCallback onSignOut;
  final String userId;
  final http.Client client;
  final VoidCallback onSessionExpired;

  @override
  State<SignedInReports> createState() => _SignedInReportsState();
}

class _SignedInReportsState extends State<SignedInReports> with WidgetsBindingObserver {
  late final Timer _attentionTimer;
  bool _foreground = true, _fetchingAttention = false, _refreshAgain = false;
  bool _deviceEnabled = false, _takingTarget = false;
  String? _pendingTarget;
  int _unread = 0, _reviews = 0, _returns = 0;
  Map<String, int> _byClaim = {};

  bool get _isResumed {
    final state = WidgetsBinding.instance.lifecycleState;
    return state == null || state == AppLifecycleState.resumed;
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (AndroidAttention.available && ModalRoute.isCurrentOf(context) == true) {
      WidgetsBinding.instance.addPostFrameCallback((_) { if (mounted) _takeTarget(); });
    }
  }

  Future<void> _takeTarget() async {
    if (!_foreground || _takingTarget || ModalRoute.of(context)?.isCurrent != true) return;
    _takingTarget = true;
    try {
      final target = _pendingTarget ?? await AndroidAttention.takeTarget(widget.token);
      if (!mounted || target == null) return;
      if (!_foreground || ModalRoute.of(context)?.isCurrent != true) {
        _pendingTarget = target;
        return;
      }
      _pendingTarget = null;
      if (target == 'claims') _select(_Tab.claims);
      if (target == 'messages') {
        _chatKey.currentState?._backToList();
        _select(_Tab.messages);
      }
    } finally {
      _takingTarget = false;
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final resumed = state == AppLifecycleState.resumed;
    if (resumed == _foreground) return;
    setState(() => _foreground = resumed);
    if (resumed) {
      _refreshAttention();
      _checkPermission();
      _takeTarget();
    }
  }

  Future<void> _checkPermission() async {
    if (!AndroidAttention.available) return;
    final enabled = await AndroidAttention.isEnabled();
    if (mounted && _deviceEnabled != enabled) setState(() => _deviceEnabled = enabled);
  }

  Future<void> _notificationSettings() async {
    if (_deviceEnabled) {
      await AndroidAttention.openSettings();
      return;
    }
    final enabled = await AndroidAttention.requestPermission();
    if (!mounted) return;
    setState(() => _deviceEnabled = enabled);
    if (enabled) {
      _refreshAttention();
    } else {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: const Text('Phone notifications are off.'),
        action: SnackBarAction(label: 'Settings', onPressed: AndroidAttention.openSettings),
      ));
    }
  }

  Future<void> _refreshAttention() async {
    if (!mounted || !_foreground) return;
    if (_fetchingAttention) {
      _refreshAgain = true;
      return;
    }
    _fetchingAttention = true;
    final token = widget.token;
    try {
      final response = await widget.client.get(widget.reportsUri.resolve('/api/me/attention'),
          headers: _headers).timeout(const Duration(seconds: 12));
      if (!mounted || token != widget.token || !_foreground) return;
      if (response.statusCode == 401) { widget.onSessionExpired(); return; }
      if (response.statusCode != 200 || _refreshAgain) return;
      final data = jsonDecode(utf8.decode(response.bodyBytes));
      if (data is! Map) return;
      final unread = data['unreadMessages'], reviews = data['pendingReviews'], returns = data['pendingReturns'];
      final threads = data['unreadByClaim'];
      if (unread is! int || reviews is! int || returns is! int || threads is! Map ||
          unread < 0 || reviews < 0 || returns < 0) {
        return;
      }
      final byClaim = <String, int>{};
      for (final entry in threads.entries) {
        final key = entry.key, value = entry.value;
        if (key is! String || value is! int || value < 0) return;
        if (value > 0) byClaim[key] = value;
      }
      if (_unread != unread || _reviews != reviews || _returns != returns || !mapEquals(_byClaim, byClaim)) {
        setState(() { _unread = unread; _reviews = reviews; _returns = returns; _byClaim = byClaim; });
      }
      unawaited(AndroidAttention.setCounts(token, unread, reviews, returns));
    } on Exception {
      // Keep the last known counts when the network is temporarily unavailable.
    } finally {
      _fetchingAttention = false;
      if (_refreshAgain) {
        _refreshAgain = false;
        if (mounted) unawaited(_refreshAttention());
      }
    }
  }

  late Future<_ReportRows> _reports;
  late Future<List<_ReportRows>> _myLists;
  final _keyword = TextEditingController();
  final _location = TextEditingController();
  Timer? _searchTimer;
  _Tab _tab = _Tab.home;
  bool _visitedMessages = false;
  bool _returned = false;
  String _homeKind = 'All', _searchKind = 'All', _category = 'All';
  DateTime? _date;

  @override
  void initState() {
    super.initState();
    _reports = _loadReports();
    WidgetsBinding.instance.addObserver(this);
    _foreground = _isResumed;
    AndroidAttention.onTap(_takeTarget);
    _checkPermission();
    _refreshAttention();
    _attentionTimer = Timer.periodic(const Duration(seconds: 8), (_) {
      if (!_fetchingAttention) _refreshAttention();
    });
  }

  @override
  void dispose() {
    _attentionTimer.cancel();
    WidgetsBinding.instance.removeObserver(this);
    AndroidAttention.onTap(null);
    _searchTimer?.cancel();
    _keyword.dispose();
    _location.dispose();
    super.dispose();
  }

  Map<String, String> get _headers => {'Authorization': 'Bearer ${widget.token}'};

  void _startLoad() {
    if (_tab == _Tab.home || _tab == _Tab.search) {
      _reports = _loadReports();
    } else if (_tab == _Tab.reports) {
      _myLists = Future.wait([
        _loadRows('/api/me/reports?view=active', 'reports'),
        _loadRows('/api/claims/history', 'returns'),
      ]);
    }
  }

  void _reload() {
    _searchTimer?.cancel();
    if (_tab == _Tab.home || _tab == _Tab.search || _tab == _Tab.reports) {
      setState(_startLoad);
    }
  }

  void _select(_Tab next) {
    if (next == _tab) return;
    if (next == _Tab.claims || next == _Tab.messages) _refreshAttention();
    _searchTimer?.cancel();
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      _tab = next;
      if (next == _Tab.messages) _visitedMessages = true;
      _startLoad();
    });
  }

  Future<_ReportRows> _loadRows(String path, String key) async {
    final response = await _get(path);
    final body = jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
    return (body[key] as List).cast<Map<String, dynamic>>();
  }

  Future<_ReportRows> _loadReports() {
    final search = _tab == _Tab.search;
    final kind = search ? _searchKind : _homeKind;
    final params = {
      if (kind != 'All') 'kind': kind.toLowerCase(),
      if (search && _keyword.text.trim().isNotEmpty) 'q': _keyword.text.trim(),
      if (search && _location.text.trim().isNotEmpty) 'location': _location.text.trim(),
      if (search && _category != 'All') 'category': _category,
      if (search && _date != null) 'date': _date!.toIso8601String().substring(0, 10),
    };
    final uri = Uri(path: '/api/reports', queryParameters: params.isEmpty ? null : params);
    return _loadRows(uri.toString(), 'reports');
  }

  Future<http.Response> _get(String path) async {
    final response = await widget.client
        .get(widget.reportsUri.resolve(path), headers: _headers)
        .timeout(const Duration(seconds: 20));
    if (response.statusCode == 401 && mounted) widget.onSessionExpired();
    if (response.statusCode != 200) throw StateError('Request failed.');
    return response;
  }

  Future<String?> _post({
    required ReportKind kind,
    required String title,
    required String description,
    required String location,
    required String category,
    required DateTime date,
    required Uint8List photo,
  }) async {
    if (!mounted) return 'Your session ended. Go back and sign in again.';
    try {
      final response = await widget.client.post(
        widget.reportsUri,
        headers: {..._headers, 'Content-Type': 'application/json'},
        body: jsonEncode({
          'kind': kind.name,
          'title': title,
          'description': description,
          'location': location,
          'category': category,
          'occurredAt': date.toIso8601String().substring(0, 10),
          'photoBase64': base64Encode(photo),
        }),
      ).timeout(const Duration(seconds: 45));

      if (response.statusCode == 201) return null;
      if (response.statusCode == 401) {
        if (mounted) widget.onSessionExpired();
        return 'Your session ended. Go back and sign in again.';
      }
      if (response.statusCode == 400) {
        final error = jsonDecode(utf8.decode(response.bodyBytes))['error'];
        if (error is Map && error['code'] == 'INVALID_PHOTO') {
          return 'Choose a JPG or PNG up to 5 MB and 25 megapixels.';
        }
        if (error is Map && error['fields'] is Map) {
          return (error['fields'] as Map).values.join(' ');
        }
      }
      if (response.statusCode == 413) return 'Choose a photo up to 5 MB.';
      if (response.statusCode == 503) return 'Uploads are busy. Try again in a moment.';
      if (response.statusCode == 403) return 'This account cannot post a report.';
      return 'Could not confirm the post. Check My reports before trying again.';
    } on TimeoutException {
      return 'The upload timed out. Check My reports before trying again.';
    } on http.ClientException {
      return 'Connection lost. Check My reports before trying again.';
    } on FormatException {
      return 'Unexpected response. Check My reports before trying again.';
    }
  }

  Future<void> _openForm(ReportKind kind) async {
    final posted = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => ReportForm(kind: kind, onPost: _post),
      ),
    );
    if (!mounted) return;
    _reload();
    if (posted == true) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(kind == ReportKind.lost ? 'Lost item posted.' : 'Found item posted.')),
      );
    }
  }

  Future<http.Response> _sendClaim(String reportId, String evidence) {
    if (!mounted) throw StateError('Session ended.');
    return widget.client.post(
      widget.reportsUri.resolve('/api/claims'),
      headers: {..._headers, 'Content-Type': 'application/json'},
      body: jsonEncode({'reportId': reportId, 'evidence': evidence}),
    ).timeout(const Duration(seconds: 20));
  }

  Future<EditReportReply> _saveEdit(Map<String, dynamic> report, Map<String, String> details) async {
    const expired = (error: 'Your session ended. Sign in again.', reload: false);
    if (!mounted) return expired;
    try {
      final id = Uri.encodeComponent(report['id'] as String);
      final response = await widget.client.put(
        widget.reportsUri.resolve('/api/reports/$id/details'),
        headers: {..._headers, 'Content-Type': 'application/json'},
        body: jsonEncode({
          'original': {for (final key in details.keys) key: report[key]},
          'details': details,
        }),
      ).timeout(const Duration(seconds: 20));
      if (response.statusCode == 204) return (error: null, reload: false);
      if (response.statusCode == 401) {
        if (mounted) widget.onSessionExpired();
        return expired;
      }
      if (response.statusCode == 404) {
        return (error: 'This report is no longer available.', reload: true);
      }
      if (response.statusCode == 409) {
        return (error: 'This report changed. Reopen it from the refreshed list if it is still active.', reload: true);
      }
      if (response.statusCode == 400) {
        final error = jsonDecode(utf8.decode(response.bodyBytes));
        final fields = error is Map && error['error'] is Map ? error['error']['fields'] : null;
        return (error: fields is Map && fields.isNotEmpty ? fields.values.join(' ') : 'Check the report details and try again.', reload: false);
      }
    } on Exception {
      return (error: 'Could not confirm the save. Check your connection and try again.', reload: false);
    }
    return (error: 'Could not save your changes. Please try again.', reload: false);
  }

  Future<void> _openReport(String id) async {
    final viewClaims = await Navigator.of(context).push<bool>(MaterialPageRoute(
      builder: (_) => _MemberReportDetail(
        id: id, session: widget, saveEdit: _saveEdit,
        sendClaim: (evidence) => _sendClaim(id, evidence),
        loadHandoffs: () => _loadClaims(handoffs: true),
      ),
    ));
    if (!mounted) return;
    if (viewClaims == true) {
      _select(_Tab.claims);
    } else {
      _reload();
    }
  }

  Future<List<Map<String, dynamic>>> _loadClaims({required bool handoffs}) async {
    if (!mounted) throw StateError('Session ended.');
    final response = await _get(handoffs ? '/api/claims/handoffs' : '/api/claims/received');
    final body = jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
    return (body[handoffs ? 'handoffs' : 'claims'] as List).cast<Map<String, dynamic>>();
  }

  Future<http.Response> _reviewClaim(String id, String decision) async {
    if (!mounted) throw StateError('Session ended.');
    final response = await widget.client.post(
      widget.reportsUri.resolve('/api/claims/${Uri.encodeComponent(id)}/review'),
      headers: {..._headers, 'Content-Type': 'application/json'},
      body: jsonEncode({'decision': decision}),
    ).timeout(const Duration(seconds: 20));
    if (response.statusCode == 401 && mounted) widget.onSessionExpired();
    if (mounted && response.statusCode != 401) _refreshAttention();
    return response;
  }

  final _chatKey = GlobalKey<_ChatPanelState>();
  bool _savingReturn = false;

  void _openChat(String claimId) {
    _select(_Tab.messages);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _chatKey.currentState?.focusClaim(claimId);
    });
  }

  Future<void> _confirmReturn(String claimId) async {
    if (_savingReturn) return;
    _savingReturn = true;
    final messenger = ScaffoldMessenger.of(context);
    messenger.showSnackBar(
      const SnackBar(content: Text('Saving your confirmation…')),
    );

    var message = 'Refresh Claims to check whether your confirmation was saved.';
    try {
      final response = await widget.client.post(
        widget.reportsUri.resolve(
          '/api/claims/${Uri.encodeComponent(claimId)}/confirm-return',
        ),
        headers: _headers,
      ).timeout(const Duration(seconds: 20));

      if (!mounted) return;
      if (response.statusCode == 401) {
        widget.onSessionExpired();
        return;
      }
      if (response.statusCode == 200) {
        final body = jsonDecode(utf8.decode(response.bodyBytes));
        final handoff = body is Map ? body['handoff'] : null;
        final status = handoff is Map ? handoff['listingStatus'] : null;
        if (status == 'resolved') {
          message = 'Both people confirmed. Item marked as returned.';
        } else if (status == 'active') {
          message = 'You confirmed. Waiting for the other person.';
        }
      } else if (response.statusCode == 404 || response.statusCode == 409) {
        message = 'This handoff is unavailable. Refresh Claims to see the latest list.';
      } else if (response.statusCode == 403) {
        message = 'An active account is required to confirm a return.';
      }
    } on Exception {
      message = 'Could not verify the return. Refresh Claims to check its status.';
    } finally {
      _savingReturn = false;
    }

    if (!mounted) return;
    _refreshAttention();
    _reload();
    messenger.hideCurrentSnackBar();
    messenger.showSnackBar(SnackBar(content: Text(message)));
  }

  Widget _heading(String title, String subtitle) => Column(
    crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(title, style: const TextStyle(fontSize: 25, fontWeight: FontWeight.w700, height: 1.15)),
      const SizedBox(height: 6),
      Text(subtitle, style: const TextStyle(color: PenguinColors.muted)),
    ],
  );

  Widget _chips(List<String> labels, String current, ValueChanged<String> choose) {
    return Wrap(spacing: 8, runSpacing: 4, children: [
      for (final label in labels)
        ChoiceChip(
          label: Text(label), selected: current == label, showCheckmark: false,
          selectedColor: PenguinColors.charcoal, backgroundColor: Colors.white,
          labelStyle: TextStyle(color: current == label ? Colors.white : PenguinColors.charcoal),
          shape: const StadiumBorder(), onSelected: (_) => choose(label),
        ),
    ]);
  }

  Widget _reportTile(ReportKind kind) {
    final lost = kind == ReportKind.lost;
    return Material(
      color: lost ? PenguinColors.burgundy : PenguinColors.charcoal,
      borderRadius: BorderRadius.circular(18), clipBehavior: Clip.antiAlias,
      child: InkWell(onTap: () => _openForm(kind), child: Padding(
        padding: const EdgeInsets.all(16), child: Column(
          crossAxisAlignment: CrossAxisAlignment.start, children: [
            Container(padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(color: Colors.white.withAlpha(38), borderRadius: BorderRadius.circular(12)),
              child: Icon(lost ? Icons.help_outline : Icons.volunteer_activism_outlined, color: Colors.white)),
            const SizedBox(height: 8),
            Text(lost ? 'I lost\nsomething' : 'I found\nsomething',
              style: const TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.bold)),
            Text(lost ? 'Post a lost report' : 'Help it get home',
              style: const TextStyle(color: Color(0xFFEADDDD), fontSize: 12)),
          ],
        ),
      )),
    );
  }

  void _clearSearch() {
    _keyword.clear();
    _location.clear();
    _searchKind = 'All';
    _category = 'All';
    _date = null;
  }

  Widget _homeHeader() {
    final name = (widget.displayName ?? '').trim().split(RegExp(r'\s+')).first;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      _heading('Hi ${name.isEmpty ? 'there' : name}.\nLost something?', 'Lost & found for the YSU community.'),
      const SizedBox(height: 18),
      OutlinedButton.icon(
        onPressed: () => _select(_Tab.search), icon: const Icon(Icons.search, size: 21),
        label: const Text('Search items, places, categories…'),
        style: OutlinedButton.styleFrom(backgroundColor: Colors.white, alignment: Alignment.centerLeft,
          side: const BorderSide(color: PenguinColors.border), foregroundColor: PenguinColors.muted),
      ),
      const SizedBox(height: 14),
      LayoutBuilder(builder: (context, constraints) {
        final stacked = constraints.maxWidth < 300 || MediaQuery.textScalerOf(context).scale(16) > 23;
        final width = stacked ? constraints.maxWidth : (constraints.maxWidth - 12) / 2;
        return Wrap(spacing: 12, runSpacing: 12, children: [
          for (final kind in [ReportKind.lost, ReportKind.found])
            SizedBox(width: width, child: _reportTile(kind)),
        ]);
      }),
      const SizedBox(height: 14),
      Container(
        decoration: BoxDecoration(color: PenguinColors.beige, borderRadius: BorderRadius.circular(14)),
        padding: const EdgeInsets.all(14),
        child: const Row(children: [
          Icon(Icons.handshake_outlined, color: PenguinColors.burgundy, size: 22),
          SizedBox(width: 10),
          Expanded(child: Text('After approval, agree on a meeting place in chat. Both people confirm after the handoff.')),
        ]),
      ),
      const SizedBox(height: 12),
      Row(children: [
        const Expanded(child: Text('Recent reports', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold))),
        TextButton(onPressed: () { _clearSearch(); _select(_Tab.search); }, child: const Text('See all')),
      ]),
      _chips(const ['All', 'Lost', 'Found'], _homeKind, (kind) {
        _homeKind = kind;
        _reload();
      }),
    ]);
  }

  void _queueSearch(String _) {
    _searchTimer?.cancel();
    _searchTimer = Timer(const Duration(milliseconds: 250), _reload);
  }

  Future<void> _pickDate() async {
    final today = DateTime.now();
    final picked = await showDatePicker(context: context, firstDate: DateTime(2000),
      lastDate: today, initialDate: _date ?? today);
    if (!mounted || picked == null || _tab != _Tab.search) return;
    _date = picked;
    _reload();
  }

  Widget _searchHeader() => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
    _heading('Search items', 'Find a report by keyword, category, location or date.'),
    const SizedBox(height: 16),
    TextField(controller: _keyword, textInputAction: TextInputAction.search,
      onChanged: _queueSearch, onSubmitted: (_) => _reload(),
      decoration: const InputDecoration(labelText: 'Search item name or description', prefixIcon: Icon(Icons.search))),
    const SizedBox(height: 12),
    InputDecorator(decoration: const InputDecoration(labelText: 'Category'),
      child: DropdownButtonHideUnderline(child: DropdownButton<String>(
        isExpanded: true, isDense: true, value: _category,
        items: [for (final c in const ['All', 'Electronics', 'Bags', 'Keys', 'Clothing', 'Books', 'Documents', 'Other'])
          DropdownMenuItem(value: c, child: Text(c))],
        onChanged: (c) { if (c != null) { _category = c; _reload(); } },
      ))),
    const SizedBox(height: 12),
    TextField(controller: _location, textInputAction: TextInputAction.search,
      onChanged: _queueSearch, onSubmitted: (_) => _reload(),
      decoration: const InputDecoration(labelText: 'Campus location', prefixIcon: Icon(Icons.place_outlined))),
    const SizedBox(height: 8),
    Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
      _chips(const ['All', 'Lost', 'Found'], _searchKind, (kind) { _searchKind = kind; _reload(); }),
      ActionChip(avatar: const Icon(Icons.calendar_today_outlined, size: 16), onPressed: _pickDate,
        label: Text(_date == null ? 'Any date' : MaterialLocalizations.of(context).formatCompactDate(_date!))),
      TextButton(onPressed: () { _clearSearch(); _reload(); }, child: const Text('Clear')),
    ]),
  ]);

  Widget _empty(IconData icon, String title, String detail) => Container(
    padding: const EdgeInsets.all(22),
    decoration: BoxDecoration(color: PenguinColors.beige, borderRadius: BorderRadius.circular(18)),
    child: Column(children: [
      CircleAvatar(radius: 25, backgroundColor: PenguinColors.ivory,
        child: Icon(icon, color: PenguinColors.burgundy)),
      const SizedBox(height: 10), Text(title, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
      const SizedBox(height: 4), Text(detail, textAlign: TextAlign.center),
    ]),
  );

  String _dateLabel(Object? raw, {bool local = false}) {
    final value = raw is String ? DateTime.tryParse(raw) : null;
    return value == null ? '' : MaterialLocalizations.of(context).formatMediumDate(local ? value.toLocal() : value);
  }

  Widget _meta(IconData icon, String value) => Row(children: [
    Icon(icon, color: PenguinColors.muted, size: 15), const SizedBox(width: 4),
    Expanded(child: Text(value, maxLines: 2, overflow: TextOverflow.ellipsis,
      style: const TextStyle(color: PenguinColors.muted, fontSize: 12))),
  ]);

  Widget _reportCard(Map<String, dynamic> r) {
    final lost = r['kind'] == 'lost';
    final color = lost ? PenguinColors.burgundy : PenguinColors.charcoal;
    final category = r['category'] as String? ?? 'Other';
    final icon = const {
      'Electronics': Icons.headphones, 'Bags': Icons.backpack, 'Keys': Icons.key,
      'Clothing': Icons.checkroom, 'Books': Icons.menu_book, 'Documents': Icons.description_outlined,
    }[category] ?? Icons.inventory_2_outlined;
    final fallback = Icon(icon, size: 32, color: color);
    return Padding(padding: const EdgeInsets.only(bottom: 12), child: Material(
      color: PenguinColors.beige, borderRadius: BorderRadius.circular(18), clipBehavior: Clip.antiAlias,
      child: InkWell(onTap: () => _openReport(r['id'] as String), child: Padding(padding: const EdgeInsets.all(12),
        child: Row(children: [
          Container(width: 78, height: 78, clipBehavior: Clip.antiAlias,
            decoration: BoxDecoration(color: PenguinColors.ivory, borderRadius: BorderRadius.circular(14)),
            child: r['photoUrl'] == null ? fallback : Image.network(
              _memberPhotoUri(widget.reportsUri, r).toString(), headers: _headers, fit: BoxFit.cover,
              errorBuilder: (_, __, ___) => fallback)),
          const SizedBox(width: 12),
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Wrap(spacing: 6, runSpacing: 3, crossAxisAlignment: WrapCrossAlignment.center, children: [
              Container(padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                decoration: BoxDecoration(color: lost ? PenguinColors.blush : Colors.white,
                  borderRadius: BorderRadius.circular(20), border: Border.all(color: lost ? PenguinColors.blush : color)),
                child: Text(lost ? 'LOST' : 'FOUND', style: TextStyle(color: color, fontSize: 10, fontWeight: FontWeight.bold))),
              Text(category, style: const TextStyle(color: PenguinColors.muted, fontSize: 11)),
              if (r['ownerId'] == widget.userId) const Text('· Yours', style: TextStyle(color: PenguinColors.burgundy, fontSize: 11)),
            ]),
            const SizedBox(height: 4),
            Text(r['title'] as String, maxLines: 2, overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
            if (r['ownerId'] == widget.userId && r['moderation'] is Map)
              _OwnerReviewNotice(review: r['moderation'] as Map, compact: true),
            _meta(Icons.place_outlined, r['location'] as String? ?? ''),
            _meta(Icons.calendar_today_outlined, _dateLabel(r['occurredAt'])),
          ])),
          const Icon(Icons.chevron_right, size: 20, color: PenguinColors.muted),
        ]),
      )),
    ));
  }

  Widget _retry(String label) => Center(child: TextButton.icon(
    onPressed: _reload, icon: const Icon(Icons.refresh), label: Text(label),
  ));

  Widget _feed() => FutureBuilder<_ReportRows>(future: _reports, builder: (context, snap) {
    if (snap.connectionState != ConnectionState.done) return const SliverToBoxAdapter(child: LinearProgressIndicator());
    if (snap.hasError) return SliverToBoxAdapter(child: _retry('Could not load reports. Try again'));
    final search = _tab == _Tab.search;
    final rows = snap.requireData;
    final count = search ? rows.length : min(8, rows.length);
    return SliverList.builder(itemCount: (count == 0 ? 1 : count) + (search ? 1 : 0),
      itemBuilder: (context, i) {
        if (search && i == 0) {
          return Padding(padding: const EdgeInsets.only(bottom: 10),
            child: Text('$count matching ${count == 1 ? 'report' : 'reports'}'));
        }
        if (count == 0) {
          return search
            ? _empty(Icons.search_off, 'Nothing matches yet', 'Try fewer filters or a different keyword.')
            : _empty(Icons.inventory_2_outlined, 'No reports yet', 'New lost and found reports will show up here.');
        }
        return _reportCard(rows[i - (search ? 1 : 0)]);
      },
    );
  });

  Widget _stat(int count, String label, bool active) => Expanded(child: Container(
    padding: const EdgeInsets.all(16),
    decoration: BoxDecoration(color: active ? PenguinColors.burgundy : PenguinColors.beige,
      borderRadius: BorderRadius.circular(18)),
    child: DefaultTextStyle.merge(style: TextStyle(color: active ? Colors.white : PenguinColors.charcoal),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('$count', style: const TextStyle(fontSize: 26, fontWeight: FontWeight.w800)), Text(label),
      ])),
  ));

  Widget _myReports() => FutureBuilder<List<_ReportRows>>(future: _myLists, builder: (context, snap) {
    if (snap.connectionState != ConnectionState.done) return const SliverToBoxAdapter(child: LinearProgressIndicator());
    if (snap.hasError) return SliverToBoxAdapter(child: _retry('Could not load your reports. Try again'));
    final active = snap.requireData[0], returned = snap.requireData[1];
    final rows = _returned ? returned : active;
    return SliverList.builder(itemCount: 1 + max(1, rows.length), itemBuilder: (context, index) {
      if (index == 0) {
        return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [_stat(active.length, 'Active', true), const SizedBox(width: 12), _stat(returned.length, 'Returned', false)]),
          const SizedBox(height: 12),
          _chips(const ['Active', 'Returned'], _returned ? 'Returned' : 'Active',
            (label) => setState(() => _returned = label == 'Returned')),
          const SizedBox(height: 12),
        ]);
      }
      if (rows.isEmpty) {
        return _returned
          ? _empty(Icons.history, 'Nothing returned yet', 'Items you receive or return will appear here.')
          : _empty(Icons.inventory_2_outlined, 'No active reports', 'Reports you post will appear here.');
      }
      final item = rows[index - 1];
      if (!_returned) return _reportCard(item);
      return Card(color: PenguinColors.beige, elevation: 0, margin: const EdgeInsets.only(bottom: 10),
        child: ListTile(onTap: item['reportId'] is String ? () => _openReport(item['reportId'] as String) : null,
          leading: const Icon(Icons.check_circle_outline, color: PenguinColors.green),
          title: Text(item['title'] as String), subtitle: Text([
            item['role'] == 'finder' ? 'You returned this item.' : 'You received this item.',
            _dateLabel(item['returnedAt'], local: true),
            if (item['moderation'] is Map) _OwnerReviewNotice.label(item['moderation'] as Map),
            if (item['moderation'] is Map && item['moderation']['reason'] is String)
              item['moderation']['reason'] as String,
          ].join('\n'))));
    });
  });

  Widget _listPage() => CustomScrollView(key: PageStorageKey(_tab), slivers: [
    SliverToBoxAdapter(child: Padding(padding: const EdgeInsets.only(bottom: 14),
      child: _tab == _Tab.home ? _homeHeader() : _tab == _Tab.search ? _searchHeader()
        : _heading('My reports', 'Track your active reports and completed returns.'))),
    if (_tab == _Tab.reports) _myReports() else _feed(),
    SliverToBoxAdapter(child: Center(child: TextButton.icon(onPressed: _reload,
      icon: const Icon(Icons.refresh), label: const Text('Refresh reports')))),
  ]);

  Future<void> _chooseReport() async {
    final kind = await showModalBottomSheet<ReportKind>(context: context, showDragHandle: true,
      builder: (context) => SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
        ListTile(leading: const Icon(Icons.help_outline), title: const Text('Report lost item'),
          onTap: () => Navigator.pop(context, ReportKind.lost)),
        ListTile(leading: const Icon(Icons.volunteer_activism_outlined), title: const Text('Report found item'),
          onTap: () => Navigator.pop(context, ReportKind.found)),
      ])));
    if (mounted && kind != null) await _openForm(kind);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Penguin Search'), titleSpacing: 0, toolbarHeight: 60,
        leading: Padding(padding: const EdgeInsets.fromLTRB(12, 10, 6, 10),
          child: Container(padding: const EdgeInsets.all(3),
            decoration: BoxDecoration(color: PenguinColors.ivory, borderRadius: BorderRadius.circular(10)),
            child: Image.asset('assets/penguin_logo.png', fit: BoxFit.contain))),
        actions: [
          IconButton(tooltip: 'New report', icon: const Icon(Icons.add_circle_outline), onPressed: _chooseReport),
          PopupMenuButton<String>(tooltip: 'Account', icon: const Icon(Icons.account_circle_outlined),
            onSelected: (choice) {
              if (choice == 'logout') widget.onSignOut();
              if (choice == 'notifications') _notificationSettings();
            }, itemBuilder: (_) => [
              PopupMenuItem<String>(enabled: false, child: Text(widget.email)),
              if (AndroidAttention.available)
                PopupMenuItem<String>(value: 'notifications',
                  child: Text(_deviceEnabled ? 'Notification settings' : 'Enable phone notifications')),
              const PopupMenuItem<String>(value: 'logout', child: Text('Sign out')),
            ]),
        ]),
      body: SafeArea(top: false, bottom: false, child: Center(child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 720),
        child: Padding(padding: const EdgeInsets.fromLTRB(20, 18, 20, 0),
          child: IndexedStack(sizing: StackFit.expand, index: _tab == _Tab.messages ? 1 : 0, children: [
            if (_tab == _Tab.claims)
              SingleChildScrollView(child: _ClaimsPage(load: _loadClaims, review: _reviewClaim,
                openChat: _openChat, confirmReturn: _confirmReturn, reviews: _reviews, returns: _returns))
            else if (_tab == _Tab.messages) const SizedBox.shrink()
            else _listPage(),
            if (_visitedMessages) ExcludeFocus(excluding: _tab != _Tab.messages,
              child: NotificationListener<ScrollNotification>(onNotification: (_) {
                _chatKey.currentState?.scheduleReadCheck();
                return false;
              }, child: SingleChildScrollView(
                child: _ChatPanel(key: _chatKey, session: widget, unreadByClaim: _byClaim,
                  onRead: _refreshAttention, visible: _foreground && _tab == _Tab.messages))))
            else const SizedBox.shrink(),
          ])),
      ))),
      bottomNavigationBar: NavigationBar(selectedIndex: _tab.index, height: 74,
        onDestinationSelected: (index) => _select(_Tab.values[index]), destinations: [
          const NavigationDestination(icon: Icon(Icons.home_outlined), selectedIcon: Icon(Icons.home), label: 'Home'),
          const NavigationDestination(icon: Icon(Icons.search), label: 'Search'),
          const NavigationDestination(icon: Icon(Icons.history), label: 'My reports'),
          NavigationDestination(label: 'Claims', icon: _countBadge(_reviews + _returns, 'claims tasks',
            key: const ValueKey('claims-badge'), child: Icon(_tab == _Tab.claims ? Icons.verified_user : Icons.verified_user_outlined))),
          NavigationDestination(label: 'Messages', icon: _countBadge(_unread, 'unread messages',
            key: const ValueKey('messages-badge'), child: Icon(_tab == _Tab.messages ? Icons.chat_bubble : Icons.chat_bubble_outline))),
        ]),
    );
  }
}

class _ClaimForm extends StatefulWidget {
  const _ClaimForm({required this.lost, required this.send, required this.onExpired});
  final bool lost;

  final Future<http.Response> Function(String) send;
  final VoidCallback onExpired;

  @override
  State<_ClaimForm> createState() => _ClaimFormState();
}

class _ClaimFormState extends State<_ClaimForm> {
  final _detail = TextEditingController();
  bool _sending = false;
  bool _finished = false;
  String? _message;

  @override
  void dispose() {
    _detail.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_sending || _finished) return;
    final evidence = _detail.text.trim();
    if (evidence.isEmpty || evidence.runes.length > 2000) {
      setState(() => _message = 'Enter an identifying detail of up to 2,000 characters.');
      return;
    }

    setState(() {
      _sending = true;
      _message = null;
    });

    try {
      final response = await widget.send(evidence);
      if (!mounted) return;
      if (response.statusCode == 401) {
        widget.onExpired();
        return;
      }

      final body = jsonDecode(utf8.decode(response.bodyBytes));
      if (response.statusCode == 201) {
        _finished = true;
        _message = widget.lost ? 'Response sent. The owner can approve it to open chat.' : 'Claim sent. Waiting for the poster to review it.';
      } else {
        final error = body is Map ? body['error'] : null;
        final code = error is Map ? error['code'] : null;
        _finished = code == 'ALREADY_CLAIMED' ||
            code == 'REPORT_NOT_CLAIMABLE' ||
            code == 'REPORT_NOT_FOUND' ||
            code == 'ACCOUNT_INACTIVE';
        _message = error is Map && error['message'] is String
            ? error['message'] as String
            : 'Could not confirm your claim. Try again.';
      }
    } on TimeoutException {
      _message = 'The request timed out. You can retry the same claim.';
    } on http.ClientException {
      _message = 'Could not confirm the claim. Check your connection and try again.';
    } on FormatException {
      _message = 'The server response could not be read. Try again.';
    } on StateError {
      _finished = true;
      _message = 'Your session ended. Close this report and sign in again.';
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: !_sending,
    child: AlertDialog(
      backgroundColor: PenguinColors.ivory,
      scrollable: true,
      title: Text(widget.lost ? 'Did you find this?' : 'Is this yours?'),
      content: SizedBox(width: 340, child: Column(mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (!_finished) ...[
            Text(widget.lost ? 'Send a private detail so the owner can review your response.'
                : 'The finder will check your detail before approving the return.'),
            const SizedBox(height: 12),
            TextField(controller: _detail, autofocus: true, enabled: !_sending,
              minLines: 3, maxLines: 5, maxLength: 2000,
              decoration: InputDecoration(labelText: widget.lost ? 'Private message to the owner' : 'Identifying detail',
                hintText: widget.lost ? 'Where did you find it, or what detail matches?'
                    : 'A sticker, scratch, or something inside')),
          ],
          if (_message != null) Padding(padding: const EdgeInsets.only(top: 8),
              child: Semantics(liveRegion: true, child: Text(_message!))),
        ])),
      actions: [
        TextButton(onPressed: _sending ? null : () => Navigator.of(context).pop(),
            child: Text(_finished ? 'Close' : 'Cancel')),
        if (!_finished) FilledButton(onPressed: _sending ? null : _submit,
            child: Text(_sending ? 'Sending…' : widget.lost ? 'Send response' : 'Send claim')),
      ],
    ),
  );
}
