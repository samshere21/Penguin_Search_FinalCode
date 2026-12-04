import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;

import '../penguin_theme.dart';

part 'admin_review_detail.dart';

enum _AdminTab { queue, reports, activity }

const _tabLabels = ['Needs review', 'All reports', 'Activity'];
const _flagLabels = {
  'privacy': 'Personal information visible',
  'spam': 'Spam',
  'inappropriate': 'Inappropriate content',
  'other': 'Other',
};
const _decisionLabels = {
  'keep': 'Kept visible',
  'hide': 'Hidden',
  'restore': 'Restored',
};

bool _validSummary(dynamic row) =>
    row is Map<String, dynamic> &&
    row['id'] is String &&
    row['title'] is String &&
    row['createdAt'] is String &&
    DateTime.tryParse(row['createdAt'] as String) != null;

bool _validFlags(Map<String, dynamic> row) =>
    row['flagCount'] is int &&
    (row['flagCount'] as int) >= 0 &&
    row['reasons'] is Map<String, dynamic> &&
    (row['reasons'] as Map<String, dynamic>).values.every((n) => n is int && n > 0);

typedef _AdminPage = ({List<Map<String, dynamic>> rows, String? next, int? total});

_AdminPage _decodePage(http.Response response, _AdminTab tab) {
  final body = jsonDecode(utf8.decode(response.bodyBytes));
  if (body is! Map<String, dynamic> ||
      body['nextCursor'] is! String? ||
      (tab == _AdminTab.queue && (body['total'] is! int || (body['total'] as int) < 0))) {
    throw const FormatException();
  }
  final entries = body[tab == _AdminTab.activity ? 'activity' : 'reports'];
  if (entries is! List) throw const FormatException();
  final rows = <Map<String, dynamic>>[];
  for (final row in entries) {
    if (!_validSummary(row) ||
        (tab == _AdminTab.queue && !_validFlags(row)) ||
        (tab == _AdminTab.activity &&
            (row['reportId'] is! String ||
                row['actorName'] is! String ||
                !_decisionLabels.containsKey(row['action']) ||
                row['reason'] is! String?))) {
      throw const FormatException();
    }
    rows.add(row as Map<String, dynamic>);
  }
  return (
    rows: rows,
    next: body['nextCursor'] as String?,
    total: tab == _AdminTab.queue ? body['total'] as int : null
  );
}

String _typeLabel(Object? type) => type == 'found' ? 'Found' : 'Lost';
String _statusLabel(Object? status) => status == 'active' ? 'Active' : 'Resolved';

String _formatDate(
  BuildContext context,
  String createdAt, {
  bool time = false,
}) {
  final date = DateTime.parse(createdAt).toLocal();
  final local = MaterialLocalizations.of(context);
  final day = local.formatMediumDate(date);
  return time ? '$day · ${TimeOfDay.fromDateTime(date).format(context)}' : day;
}

List<String> _reasons(Map<String, dynamic> item) {
  final counts = Map<String, dynamic>.from(item['reasons'] as Map? ?? {});
  return _flagLabels.entries
      .where((entry) => (counts[entry.key] as int? ?? 0) > 0)
      .map((entry) => '${entry.value} (${counts[entry.key]})')
      .toList();
}

class AdminDashboard extends StatefulWidget {
  const AdminDashboard({
    super.key,
    required this.client,
    required this.reportsUri,
    required this.token,
    required this.email,
    required this.onSignOut,
    required this.onSessionExpired,
    required this.onAccessChanged,
  });

  final http.Client client;
  final Uri reportsUri;
  final String token;
  final String email;
  final VoidCallback onSignOut;
  final VoidCallback onSessionExpired;
  final VoidCallback onAccessChanged;

  @override
  State<AdminDashboard> createState() => _AdminDashboardState();
}

class _AdminDashboardState extends State<AdminDashboard> with WidgetsBindingObserver {
  final _search = TextEditingController();
  final _scroll = ScrollController();
  _AdminTab _tab = _AdminTab.queue;
  List<Map<String, dynamic>> _items = [];
  String _query = '', _visibility = 'all';
  String? _next, _error, _selected;
  int? _total;
  int _request = 0, _generation = 0;
  bool _showingFirstPage = true;
  bool _loading = true, _paused = false, _checkingCount = false;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final state = WidgetsBinding.instance.lifecycleState;
    _paused = state != null && state != AppLifecycleState.resumed;
    if (!_paused) _load();
    _timer = Timer.periodic(const Duration(seconds: 20), (_) => _checkQueue());
  }

  @override
  void dispose() {
    _timer?.cancel();
    _search.dispose();
    _scroll.dispose();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      if (_paused) {
        setState(() => _paused = false);
        _load();
        if (_tab != _AdminTab.queue) _checkQueue();
      }
    } else if (!_paused) {
      _request++;
      _generation++;
      setState(() {
        _paused = true;
        _items = [];
        _next = null;
        _error = null;
        _total = null;
        _loading = true;
      });
    }
  }

  bool _denied(http.Response response) {
    if (response.statusCode == 401) {
      widget.onSessionExpired();
      return true;
    }
    if (response.statusCode == 403) {
      widget.onAccessChanged();
      return true;
    }
    return false;
  }

  Future<http.Response> _get(Uri uri) => widget.client.get(uri,
      headers: {'Authorization': 'Bearer ${widget.token}'}).timeout(const Duration(seconds: 15));

  // Keep the badge fresh without discarding other tabs, search text, or pagination.
  Future<void> _checkQueue() async {
    if (_paused || _checkingCount || _loading || _selected != null) return;
    final generation = _generation;
    _checkingCount = true;
    try {
      final response = await _get(widget.reportsUri.resolve('review-queue'));
      if (!mounted || generation != _generation || _paused || _denied(response)) {
        return;
      }
      if (response.statusCode != 200) return;
      final page = _decodePage(response, _AdminTab.queue);
      final total = page.total!;
      if (_tab == _AdminTab.queue && _showingFirstPage && !_loading) {
        setState(() {
          _items = page.rows;
          _next = page.next;
          _total = total;
          _error = null;
        });
        return;
      }
      if (_total != total) setState(() => _total = total);
    } on Exception {
      // An offline refresh keeps the last known count.
    } finally {
      _checkingCount = false;
    }
  }

  Future<void> _load({String? cursor}) async {
    if (_paused) return;
    final ticket = ++_request;
    final tab = _tab;
    _generation++;
    setState(() {
      _loading = true;
      _error = null;
      if (cursor == null) {
        _items = [];
        _next = null;
      }
    });
    final query = <String, String>{
      if (cursor != null) 'cursor': cursor,
      if (tab == _AdminTab.reports) 'visibility': _visibility,
      if (tab == _AdminTab.reports && _query.isNotEmpty) 'q': _query,
    };
    final endpoint = switch (tab) {
      _AdminTab.queue => 'review-queue',
      _AdminTab.reports => 'reports',
      _AdminTab.activity => 'activity',
    };
    try {
      final response = await _get(
        widget.reportsUri.resolve(endpoint).replace(queryParameters: query.isEmpty ? null : query),
      );
      if (!mounted || ticket != _request || _paused || _denied(response)) {
        return;
      }
      if (response.statusCode != 200) throw const FormatException();
      final page = _decodePage(response, tab);
      if (page.next != null && (page.next!.isEmpty || page.next == cursor)) {
        throw const FormatException();
      }
      setState(() {
        _next = page.next;
        _items = [..._items, ...page.rows];
        _loading = false;
        _showingFirstPage = cursor == null;
        if (page.total != null) _total = page.total;
      });
      if (tab != _AdminTab.queue && cursor == null) _checkQueue();
    } on Exception {
      if (!mounted || ticket != _request || _paused) return;
      setState(() {
        _error = 'Could not load ${_tabLabels[tab.index].toLowerCase()}.';
        _loading = false;
      });
    }
  }

  void _firstPage() {
    if (_scroll.hasClients) _scroll.jumpTo(0);
    _load();
  }

  void _selectTab(int index) {
    if (index == _tab.index) return;
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() => _tab = _AdminTab.values[index]);
    _firstPage();
  }

  void _open(String id) {
    _generation++;
    setState(() => _selected = id);
  }

  void _closeDetail([String? message]) {
    setState(() => _selected = null);
    if (message != null) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
    }
    _load();
  }

  Widget _row(Map<String, dynamic> row) {
    final title = row['title'] as String;
    final isActivity = _tab == _AdminTab.activity;
    final date = _formatDate(
      context,
      row['createdAt'] as String,
      time: isActivity,
    );
    late final String summary;
    if (isActivity) {
      final reason = row['reason'] as String?;
      summary = '${_decisionLabels[row['action']]} · ${row['actorName']}\n$date'
          '${(reason ?? '').isNotEmpty ? '\n$reason' : ''}';
    } else if (_tab == _AdminTab.queue) {
      final n = row['flagCount'] as int;
      summary = 'Flagged by $n ${n == 1 ? 'person' : 'people'}\n${_reasons(row).join(' · ')}';
    } else {
      summary = "${_typeLabel(row['type'])} · ${_statusLabel(row['status'])}"
          "${row['hidden'] == true ? ' · Hidden' : ''} · $date";
    }
    final id = row[isActivity ? 'reportId' : 'id'] as String;
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      color: PenguinColors.beige,
      child: ListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
        title: Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
        subtitle: Text(summary),
        trailing: _tab == _AdminTab.queue
            ? TextButton(
                onPressed: () => _open(id),
                child: const Text('Review'),
              )
            : const Icon(Icons.chevron_right),
        onTap: () => _open(id),
      ),
    );
  }

  Widget _queueIcon() {
    final icon = const Icon(Icons.flag_outlined);
    final count = _total ?? 0;
    if (count == 0) return icon;
    return Semantics(
      label: '$count reports needing review',
      child: Badge(
        backgroundColor: PenguinColors.burgundy,
        label: Text(count > 99 ? '99+' : '$count'),
        child: icon,
      ),
    );
  }

  Widget _lastRow() {
    if (_loading) {
      return const LinearProgressIndicator(semanticsLabel: 'Loading reports');
    }
    if (_error != null) {
      return Column(
        children: [
          Semantics(liveRegion: true, child: Text(_error!)),
          TextButton(
            onPressed: () => _load(cursor: _next),
            child: const Text('Retry'),
          ),
        ],
      );
    }
    if (_next != null) {
      return OutlinedButton(
        onPressed: () => _load(cursor: _next),
        child: const Text('Load more'),
      );
    }
    if (_items.isNotEmpty) return const SizedBox(height: 8);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 24),
      child: Text(
          switch (_tab) {
            _AdminTab.queue => 'You’re all caught up.',
            _AdminTab.reports => 'No matching reports.',
            _AdminTab.activity => 'No moderation decisions yet.',
          },
          textAlign: TextAlign.center),
    );
  }

  Widget _searchBar() => Row(
        children: [
          Expanded(
            child: TextField(
              controller: _search,
              maxLength: 120,
              decoration: InputDecoration(
                labelText: 'Search report titles',
                counterText: '',
                suffixIcon: IconButton(
                  tooltip: 'Search',
                  icon: const Icon(Icons.search),
                  onPressed: _submitSearch,
                ),
              ),
              textInputAction: TextInputAction.search,
              onSubmitted: (_) => _submitSearch(),
            ),
          ),
          PopupMenuButton<String>(
            tooltip: 'Filter visibility',
            icon: const Icon(Icons.filter_list),
            initialValue: _visibility,
            onSelected: (value) {
              setState(() => _visibility = value);
              _submitSearch();
            },
            itemBuilder: (_) => [
              for (final entry in const {
                'all': 'All visibility',
                'hidden': 'Hidden',
                'visible': 'Visible',
              }.entries)
                CheckedPopupMenuItem(
                  value: entry.key,
                  checked: _visibility == entry.key,
                  child: Text(entry.value),
                ),
            ],
          ),
        ],
      );

  void _submitSearch() {
    FocusManager.instance.primaryFocus?.unfocus();
    _query = _search.text.trim();
    _firstPage();
  }

  @override
  Widget build(BuildContext context) {
    final selected = _selected;
    return PopScope(
      canPop: selected == null,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop && selected != null) _closeDetail();
      },
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Penguin Search'),
          titleSpacing: 0,
          leading: selected != null
              ? BackButton(onPressed: _closeDetail)
              : Padding(
                  padding: const EdgeInsets.fromLTRB(12, 8, 6, 8),
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      color: PenguinColors.ivory,
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Padding(
                      padding: const EdgeInsets.all(3),
                      child: Image.asset(
                        'assets/penguin_logo.png',
                        fit: BoxFit.contain,
                      ),
                    ),
                  ),
                ),
          actions: [
            IconButton(
              tooltip: 'Sign out',
              icon: const Icon(Icons.logout),
              onPressed: widget.onSignOut,
            ),
          ],
        ),
        bottomNavigationBar: selected != null
            ? null
            : NavigationBar(
                selectedIndex: _tab.index,
                onDestinationSelected: _selectTab,
                destinations: [
                  NavigationDestination(
                    icon: _queueIcon(),
                    label: 'Needs review',
                  ),
                  const NavigationDestination(
                    icon: Icon(Icons.inventory_2_outlined),
                    label: 'All reports',
                  ),
                  const NavigationDestination(
                    icon: Icon(Icons.history),
                    label: 'Activity',
                  ),
                ],
              ),
        body: _paused
            ? const SizedBox.shrink()
            : SafeArea(
                child: Align(
                  alignment: Alignment.topCenter,
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 720),
                    child: selected != null
                        ? _AdminReviewDetail(
                            key: ValueKey(selected),
                            dashboard: widget,
                            id: selected,
                            done: _closeDetail,
                          )
                        : Padding(
                            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                            child: CustomScrollView(
                              controller: _scroll,
                              slivers: [
                                SliverToBoxAdapter(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.stretch,
                                    children: [
                                      Text(
                                        'Administrator dashboard',
                                        style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                                              fontWeight: FontWeight.w700,
                                            ),
                                      ),
                                      Text(
                                        widget.email,
                                        style: const TextStyle(
                                          color: PenguinColors.muted,
                                        ),
                                      ),
                                      Row(
                                        children: [
                                          Expanded(
                                            child: Text(
                                              _tab == _AdminTab.reports && _visibility != 'all'
                                                  ? '${_visibility == 'hidden' ? 'Hidden' : 'Visible'} reports'
                                                  : _tabLabels[_tab.index],
                                              style:
                                                  Theme.of(context).textTheme.titleMedium?.copyWith(
                                                        fontWeight: FontWeight.w700,
                                                      ),
                                            ),
                                          ),
                                          IconButton(
                                            tooltip: 'Refresh reports',
                                            icon: const Icon(Icons.refresh),
                                            onPressed: _loading ? null : _firstPage,
                                          ),
                                        ],
                                      ),
                                      if (_tab == _AdminTab.reports)
                                        Padding(
                                          padding: const EdgeInsets.only(
                                            bottom: 8,
                                          ),
                                          child: _searchBar(),
                                        ),
                                    ],
                                  ),
                                ),
                                SliverList.builder(
                                  itemCount: _items.length + 1,
                                  itemBuilder: (_, index) =>
                                      index < _items.length ? _row(_items[index]) : _lastRow(),
                                ),
                              ],
                            ),
                          ),
                  ),
                ),
              ),
      ),
    );
  }
}
