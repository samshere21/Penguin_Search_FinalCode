part of 'signed_in_reports.dart';

class _ChatPanel extends StatefulWidget {
  const _ChatPanel({super.key, required this.session, required this.visible,
    required this.unreadByClaim, required this.onRead});
  final Map<String, int> unreadByClaim;
  final VoidCallback onRead;
  final bool visible;
  final SignedInReports session;

  @override
  State<_ChatPanel> createState() => _ChatPanelState();
}

class _ChatDraft {
  final text = TextEditingController();
  String? sentBody;
  String? key;
}

class _ChatPanelState extends State<_ChatPanel> {
  final drafts = <String, _ChatDraft>{};
  final random = Random.secure();
  List<Map<String, dynamic>> threads = [], messages = [];
  final pages = <String?>[null];
  String? selected, preferred, readError, sendError;
  bool polling = false, sending = false, more = false, loaded = false;
  int version = 0;
  bool checked = false;
  bool refreshRequested = false;
  late final Timer timer;
  final _viewportKey = GlobalKey();
  final _bubbleKeys = <String, GlobalKey>{};
  final _acknowledged = <String>{};
  bool _checkQueued = false, _postingRead = false;

  void scheduleReadCheck() {
    if (_checkQueued || !widget.visible || selected == null) return;
    _checkQueued = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _checkQueued = false;
      if (mounted) unawaited(_ackVisible());
    });
  }

  Rect? _bounds(BuildContext? target) {
    final box = target?.findRenderObject();
    if (box is! RenderBox || !box.attached || !box.hasSize) return null;
    return box.localToGlobal(Offset.zero) & box.size;
  }

  Future<void> _ackVisible() async {
    final id = selected;
    final state = WidgetsBinding.instance.lifecycleState;
    if (_postingRead || id == null || !widget.visible ||
        (state != null && state != AppLifecycleState.resumed) ||
        ModalRoute.of(context)?.isCurrent != true) {
      return;
    }
    final inner = _bounds(_viewportKey.currentContext);
    final outer = _bounds(Scrollable.maybeOf(context)?.context);
    if (inner == null || outer == null) return;
    final viewport = inner.intersect(outer);
    if (viewport.isEmpty) return;
    final ids = <String>[];
    for (final entry in _bubbleKeys.entries) {
      if (_acknowledged.contains(entry.key)) continue;
      final bounds = _bounds(entry.value.currentContext);
      if (bounds != null && viewport.overlaps(bounds)) ids.add(entry.key);
      if (ids.length == 40) break;
    }
    if (ids.isEmpty) return;
    _postingRead = true;
    final page = pages.last;
    try {
      final response = await widget.session.client.post(uri('/api/claims/${Uri.encodeComponent(id)}/messages/read'),
        headers: {...headers, 'Content-Type': 'application/json'}, body: jsonEncode({'ids': ids}),
      ).timeout(const Duration(seconds: 12));
      if (!mounted) return;
      if (response.statusCode == 401) { widget.session.onSessionExpired(); return; }
      if (response.statusCode == 204) {
        if (id == selected && page == pages.last) _acknowledged.addAll(ids);
        widget.onRead();
        // Scrolling or switching threads while the POST was pending can expose more messages.
        scheduleReadCheck();
        WidgetsBinding.instance.ensureVisualUpdate();
      }
    } on Exception {
      // Retry after a later paint or chat poll.
    } finally {
      _postingRead = false;
    }
  }

  @override
  void initState() {
    super.initState();
    if (widget.visible) _poll();
    timer = Timer.periodic(const Duration(seconds: 4), (_) { if (widget.visible) _poll(); });
  }

  @override
  void didUpdateWidget(covariant _ChatPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.visible && !oldWidget.visible) _poll();
  }

  @override
  void dispose() {
    timer.cancel();
    for (final draft in drafts.values) {
      draft.text.dispose();
    }
    super.dispose();
  }

  Uri uri(String path) => widget.session.reportsUri.resolve(path);
  Map<String, String> get headers => {'Authorization': 'Bearer ${widget.session.token}'};

  void focusClaim(String id) {
    preferred = id;
    if (polling) {
      refreshRequested = true;
    } else {
      _poll();
    }
  }

  void _clearPage() {
    version++;
    messages = [];
    _acknowledged.clear();
    _bubbleKeys.clear();
    more = false;
    loaded = false;
    readError = null;
  }

  void _select(String? id) {
    selected = id;
    pages.clear();
    pages.add(null);
    sendError = null;
    if (id != null) drafts.putIfAbsent(id, _ChatDraft.new);
    _clearPage();
  }

  Future<void> _poll() async {
    if (polling || !widget.visible) return;
    polling = true;
    try {
      final res = await widget.session.client.get(uri('/api/claims/handoffs'), headers: headers)
          .timeout(const Duration(seconds: 12));
      if (!mounted) return;
      if (res.statusCode == 401) { widget.session.onSessionExpired(); return; }
      if (res.statusCode != 200) throw const FormatException();
      final data = jsonDecode(utf8.decode(res.bodyBytes));
      final rows = (data['handoffs'] as List).cast<Map<String, dynamic>>();
      final ids = rows.map((r) => r['claimId'] as String).toList();
      String? next = selected;
      if (preferred != null && ids.contains(preferred)) {
        next = preferred;
        preferred = null;
      } else if (!ids.contains(selected)) {
        next = null;
      }
      setState(() {
        checked = true;
        threads = rows;
        if (next != selected) _select(next);
        if (next == null) readError = null;
      });
      if (selected != null) await _load();
    } on Exception {
      if (mounted) setState(() => readError = 'Could not refresh chat. Reconnecting…');
    } finally {
      polling = false;
      if (refreshRequested && mounted) {
        refreshRequested = false;
        _poll();
      }
    }
  }

  Future<void> _load() async {
    final id = selected;
    if (id == null) return;
    final ticket = ++version;
    var address = uri('/api/claims/$id/messages');
    if (pages.last != null) address = address.replace(queryParameters: {'before': pages.last!});
    try {
      final res = await widget.session.client.get(address, headers: headers)
          .timeout(const Duration(seconds: 12));
      if (!mounted || ticket != version) return;
      if (res.statusCode == 401) { widget.session.onSessionExpired(); return; }
      if (res.statusCode == 404) {
        setState(() {
          threads = threads.where((row) => row['claimId'] != id).toList();
          _select(null);
        });
        return;
      }
      if (res.statusCode != 200) throw const FormatException();
      final data = jsonDecode(utf8.decode(res.bodyBytes));
      setState(() {
        messages = (data['messages'] as List).cast<Map<String, dynamic>>();
        final currentIds = messages.map((row) => row['id']).toSet();
        _bubbleKeys.removeWhere((key, _) => !currentIds.contains(key));
        _acknowledged.retainWhere(currentIds.contains);
        more = data['more'] == true;
        loaded = true;
        readError = null;
      });
    } on Exception {
      if (mounted && ticket == version) setState(() => readError = 'Could not load messages. Retrying…');
    }
  }

  Future<void> _send() async {
    final id = selected;
    if (id == null || sending) return;
    FocusManager.instance.primaryFocus?.unfocus();
    final draft = drafts[id]!;
    final body = draft.text.text.trim();
    if (body.isEmpty || body.runes.length > 1000) {
      setState(() => sendError = 'Enter 1 to 1,000 characters.');
      return;
    }
    if (draft.sentBody != body) {
      draft.sentBody = body;
      draft.key = List.generate(16, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
    }
    setState(() { sending = true; sendError = null; });
    try {
      final res = await widget.session.client.post(uri('/api/claims/$id/messages'),
        headers: {...headers, 'Content-Type': 'application/json'},
        body: jsonEncode({'key': draft.key, 'body': body}),
      ).timeout(const Duration(seconds: 12));
      if (!mounted) return;
      if (res.statusCode == 401) { widget.session.onSessionExpired(); return; }
      if (res.statusCode == 404) {
        if (id == selected) setState(() => _select(null));
        if (polling) {
          refreshRequested = true;
        } else {
          await _poll();
        }
        return;
      }
      if (res.statusCode != 201 && res.statusCode != 200) throw const FormatException();
      draft.text.clear();
      draft.sentBody = null;
      if (id == selected) {
        pages.clear();
        pages.add(null);
        await _load();
      }
    } on Exception {
      if (mounted && id == selected) setState(() => sendError = 'Send unconfirmed. Tap Send to retry.');
    } finally {
      if (mounted) setState(() => sending = false);
    }
  }

  void _openThread(String id) {
    setState(() => _select(id));
    _load();
  }

  void _backToList() {
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      preferred = null;
      _select(null);
    });
  }

  Widget _inbox(BuildContext context) {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text('Messages', style: Theme.of(context).textTheme.headlineSmall),
      const SizedBox(height: 4),
      const Text('Private chats open when a claim or finder response is approved.',
          style: TextStyle(color: PenguinColors.muted)),
      const SizedBox(height: 16),
      if (readError != null)
        TextButton.icon(onPressed: _poll, icon: const Icon(Icons.refresh), label: Text(readError!))
      else if (!checked)
        const LinearProgressIndicator()
      else if (threads.isEmpty)
        Container(
          padding: const EdgeInsets.all(24),
          decoration: BoxDecoration(color: PenguinColors.beige, borderRadius: BorderRadius.circular(18)),
          child: const Column(children: [
            Icon(Icons.chat_bubble_outline, size: 34, color: PenguinColors.burgundy),
            SizedBox(height: 8),
            Text('No conversations yet', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 17)),
            SizedBox(height: 4),
            Text('After approval, open your item here to plan the handoff.',
                textAlign: TextAlign.center, style: TextStyle(color: PenguinColors.muted)),
          ]),
        ),
      for (final row in threads)
        Padding(padding: const EdgeInsets.only(bottom: 10), child: Material(
          color: PenguinColors.beige, borderRadius: BorderRadius.circular(18),
          clipBehavior: Clip.antiAlias,
          child: ListTile(
            contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
            leading: CircleAvatar(
              backgroundColor: row['role'] == 'finder' ? PenguinColors.charcoal : PenguinColors.burgundy,
              child: const Icon(Icons.chat_bubble_outline_rounded, color: Colors.white),
            ),
            title: Text(row['title'] as String, style: const TextStyle(fontWeight: FontWeight.bold)),
            subtitle: Text(row['role'] == 'finder' ? 'Chat with the owner' : 'Chat with the finder'),
            trailing: Row(mainAxisSize: MainAxisSize.min, children: [
              _countBadge(widget.unreadByClaim[row['claimId']] ?? 0, 'unread messages',
                key: ValueKey("unread-${row['claimId']}")),
              const Icon(Icons.chevron_right),
            ]),
            onTap: () => _openThread(row['claimId'] as String),
          ),
        )),
    ]);
  }

  Widget _bubble(Map<String, dynamic> message, String peer) {
    final mine = message['mine'] == true;
    final body = message['body'] as String;
    const rounded = Radius.circular(18);
    const corner = Radius.circular(4);
    final id = message['id'];
    return Semantics(
      key: !mine && id is String ? _bubbleKeys.putIfAbsent(id, () => GlobalKey()) : null,
      label: mine ? 'You' : peer,
      child: Padding(
        padding: EdgeInsets.fromLTRB(mine ? 40 : 0, 3, mine ? 0 : 40, 3),
        child: Align(
          alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: mine ? PenguinColors.burgundy : PenguinColors.beige,
              borderRadius: BorderRadius.only(topLeft: rounded, topRight: rounded,
                bottomLeft: mine ? rounded : corner, bottomRight: mine ? corner : rounded),
            ),
            child: Padding(padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 9),
              child: SelectableText(body, style: TextStyle(color: mine ? Colors.white : PenguinColors.charcoal))),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final id = selected;
    if (id == null) return _inbox(context);
    if (ModalRoute.isCurrentOf(context) == true) scheduleReadCheck();
    final row = threads.firstWhere((r) => r['claimId'] == id);
    final peer = row['role'] == 'finder' ? 'Owner' : 'Finder';
    return PopScope<Object?>(
      canPop: !widget.visible,
      onPopInvokedWithResult: (popped, _) {
        if (!popped && widget.visible) _backToList();
      },
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Container(
          decoration: BoxDecoration(color: PenguinColors.charcoal, borderRadius: BorderRadius.circular(18)),
          padding: const EdgeInsets.fromLTRB(3, 9, 14, 9),
          child: Row(children: [
            IconButton(icon: const Icon(Icons.arrow_back_rounded), color: Colors.white,
              tooltip: 'Back to conversations', onPressed: _backToList),
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(row['title'] as String, style: const TextStyle(color: Colors.white,
                fontWeight: FontWeight.w700, fontSize: 17)),
              Text('Chat with the ${peer.toLowerCase()}', style: const TextStyle(color: PenguinColors.beige)),
            ])),
          ]),
        ),
        const SizedBox(height: 10),
        const Row(children: [
          Icon(Icons.verified_user_outlined, color: PenguinColors.burgundy, size: 19),
          SizedBox(width: 8),
          Expanded(child: Text('Approved handoff · Choose a meeting place together',
              style: TextStyle(color: PenguinColors.muted))),
        ]),
        const SizedBox(height: 10),
        if (readError != null)
          Semantics(liveRegion: true, child: Text(readError!, style: const TextStyle(color: PenguinColors.burgundy))),
        if (!loaded && readError == null) const LinearProgressIndicator(),
        if (loaded && messages.isEmpty)
          const Padding(padding: EdgeInsets.symmetric(vertical: 24),
            child: Text('Agree on a time and place to meet.', textAlign: TextAlign.center)),
        if (messages.isNotEmpty)
          SizedBox(key: _viewportKey, height: (MediaQuery.sizeOf(context).height * .42).clamp(168, 520).toDouble(),
            child: ListView.builder(
              key: ValueKey((id, pages.last)), reverse: true,
              itemCount: messages.length, itemBuilder: (_, i) => _bubble(messages[i], peer))),
        if (more || pages.length > 1)
          Wrap(children: [
            if (more) TextButton(child: const Text('Older messages'), onPressed: () {
              setState(() { pages.add(messages.last['id'] as String); _clearPage(); });
              _load();
            }),
            if (pages.length > 1) TextButton(child: const Text('Newer messages'), onPressed: () {
              setState(() { pages.removeLast(); _clearPage(); });
              _load();
            }),
          ]),
        const SizedBox(height: 10),
        Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
          Expanded(child: TextField(
            controller: drafts[id]!.text, enabled: !sending, minLines: 1, maxLines: 4, maxLength: 1000,
            decoration: InputDecoration(
              labelText: 'Message the ${peer.toLowerCase()}', counterText: '',
              filled: true, fillColor: Colors.white,
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(24)),
            ),
          )),
          const SizedBox(width: 6),
          IconButton.filled(tooltip: 'Send message', onPressed: sending ? null : _send,
              icon: const Icon(Icons.send_rounded)),
        ]),
        if (sendError != null)
          Semantics(liveRegion: true, child: Text(sendError!, style: const TextStyle(color: PenguinColors.burgundy))),
      ]),
    );
  }
}

class _ClaimsPage extends StatefulWidget {
  const _ClaimsPage({required this.load, required this.review, required this.openChat,
    required this.confirmReturn, required this.reviews, required this.returns});
  final int reviews, returns;

  final Future<List<Map<String, dynamic>>> Function({required bool handoffs}) load;
  final Future<http.Response> Function(String id, String decision) review;
  final ValueChanged<String> openChat;
  final Future<void> Function(String id) confirmReturn;

  @override
  State<_ClaimsPage> createState() => _ClaimsPageState();
}

class _ClaimsPageState extends State<_ClaimsPage> {
  late Future<List<Map<String, dynamic>>> _pending;
  late Future<List<Map<String, dynamic>>> _handoffs;
  bool _busy = false;
  String? _notice;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(covariant _ClaimsPage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.reviews != widget.reviews || oldWidget.returns != widget.returns) _load();
  }

  void _load() {
    _pending = widget.load(handoffs: false);
    _handoffs = widget.load(handoffs: true);
  }

  Future<void> _decide(String id, String decision) async {
    if (_busy) return;
    setState(() { _busy = true; _notice = 'Saving your decision…'; });
    var openChat = false;
    var message = 'Could not confirm the decision. Check the refreshed list.';
    try {
      final response = await widget.review(id, decision);
      if (!mounted) return;
      if (response.statusCode == 401) {
        setState(() { _busy = false; _notice = null; });
        return;
      }
      if (response.statusCode == 200) {
        openChat = decision == 'approved';
        message = openChat ? 'Response approved.' : 'Response rejected.';
      } else if (response.statusCode == 404 || response.statusCode == 409) {
        message = 'This request has changed. Check the refreshed list.';
      }
    } on Exception {
      message = 'Connection interrupted. Check the refreshed list before trying again.';
    } on StateError {
      message = 'Your session ended. Please sign in again.';
    }
    if (!mounted) return;
    setState(() {
      _busy = false;
      _notice = message;
      if (!openChat) _load();
    });
    if (openChat) widget.openChat(id);
  }

  Future<void> _confirm(String id, bool finder) async {
    if (_busy) return;
    final answer = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: const Text('Confirm the return?'),
        content: Text(finder ? 'Have you handed this item back to its owner?'
            : 'Have you received this item from the finder?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialog, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(dialog, true), child: const Text('Confirm')),
        ],
      ),
    );
    if (!mounted || answer != true || _busy) return;
    setState(() { _busy = true; _notice = null; });
    try {
      await widget.confirmReturn(id);
    } on Exception {
      if (mounted) _notice = 'Could not confirm the return. Check the refreshed list.';
    } finally {
      if (mounted) setState(() { _busy = false; _load(); });
    }
  }

  Widget _card(List<Widget> children) => Container(
    margin: const EdgeInsets.only(bottom: 10),
    padding: const EdgeInsets.all(16),
    decoration: BoxDecoration(color: PenguinColors.beige, borderRadius: BorderRadius.circular(18)),
    child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children),
  );

  Widget _needsAction(String label) => Padding(
    padding: const EdgeInsets.only(top: 4, bottom: 4),
    child: Text(label, style: const TextStyle(color: Color(0xFF9A2030), fontWeight: FontWeight.w600)),
  );

  Widget _pendingCard(Map<String, dynamic> item) {
    final id = item['id'] as String;
    final lost = item['kind'] == 'lost';
    return _card([
      Text(item['reportTitle'] as String, style: Theme.of(context).textTheme.titleMedium),
      _needsAction('Needs your review'),
      const SizedBox(height: 6),
      Text(lost ? 'Finder’s identifying detail' : 'Claimant’s identifying detail',
        style: Theme.of(context).textTheme.bodySmall),
      const SizedBox(height: 6),
      Container(padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: PenguinColors.ivory, borderRadius: BorderRadius.circular(12)),
        child: Text(item['evidence'] as String, style: const TextStyle(fontStyle: FontStyle.italic))),
      const SizedBox(height: 10),
      Wrap(spacing: 8, runSpacing: 6, children: [
        OutlinedButton.icon(onPressed: _busy ? null : () => _decide(id, 'rejected'),
          icon: const Icon(Icons.close), label: const Text('Reject')),
        FilledButton.icon(onPressed: _busy ? null : () => _decide(id, 'approved'),
          icon: const Icon(Icons.check), label: const Text('Approve')),
      ]),
    ]);
  }

  Widget _step(bool done, String label) => Padding(
    padding: const EdgeInsets.only(top: 6),
    child: Row(children: [
      Icon(done ? Icons.check_circle : Icons.radio_button_unchecked,
        color: done ? PenguinColors.green : PenguinColors.muted, size: 19),
      const SizedBox(width: 8), Expanded(child: Text(label)),
    ]),
  );

  Widget _handoffCard(Map<String, dynamic> item) {
    final id = item['claimId'] as String;
    final finder = item['role'] == 'finder';
    final returned = item['finderConfirmedAt'] != null;
    final received = item['claimantConfirmedAt'] != null;
    return _card([
      Text(item['title'] as String, style: Theme.of(context).textTheme.titleMedium),
      if (finder ? !returned : !received) _needsAction('Needs your confirmation'),
      const SizedBox(height: 4),
      Text(finder ? 'You found this item' : 'You are receiving this item',
        style: Theme.of(context).textTheme.bodySmall),
      _step(returned, returned ? 'Finder confirmed the handoff' : 'Waiting for finder confirmation'),
      _step(received, received ? 'Owner confirmed receipt' : 'Waiting for owner confirmation'),
      const SizedBox(height: 12),
      if (finder ? returned : received)
        const Text('You confirmed. Waiting for the other person.')
      else
        FilledButton.icon(onPressed: _busy ? null : () => _confirm(id, finder),
          icon: const Icon(Icons.handshake_outlined),
          label: Text(finder ? 'I returned this item' : 'I received this item')),
      const SizedBox(height: 6),
      OutlinedButton.icon(onPressed: _busy ? null : () => widget.openChat(id),
        icon: const Icon(Icons.chat_bubble_outline), label: const Text('Open chat')),
    ]);
  }

  Widget _section(bool handoffs) => FutureBuilder<List<Map<String, dynamic>>>(
    future: handoffs ? _handoffs : _pending,
    builder: (context, snapshot) {
      final done = snapshot.connectionState == ConnectionState.done;
      final items = done ? snapshot.data : null;
      final title = handoffs ? 'Returns to confirm' : 'Claims to review';
      return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Flexible(child: Text(title, style: Theme.of(context).textTheme.titleMedium)),
          const SizedBox(width: 8),
          _countBadge(handoffs ? widget.returns : widget.reviews,
            handoffs ? 'returns to confirm' : 'claims to review'),
        ]),
        const SizedBox(height: 10),
        if (!done) const LinearProgressIndicator()
        else if (snapshot.hasError)
          TextButton.icon(onPressed: _busy ? null : () => setState(_load),
            icon: const Icon(Icons.refresh), label: Text('Could not load ${handoffs ? 'returns' : 'claims'}. Try again'))
        else if (items == null || items.isEmpty)
          _card([Text(handoffs ? 'Approved handoffs appear here until both people confirm.'
              : 'Claims and finder responses to your reports appear here.')])
        else for (final item in items) handoffs ? _handoffCard(item) : _pendingCard(item),
      ]);
    },
  );

  @override
  Widget build(BuildContext context) => Column(crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Row(children: [
        Expanded(child: Text('Claims & returns', style: Theme.of(context).textTheme.headlineSmall)),
        IconButton(tooltip: 'Refresh claims and returns', onPressed: _busy ? null : () => setState(_load),
          icon: const Icon(Icons.refresh)),
      ]),
      const Text('Review private responses to your reports and confirm item handoffs.'),
      if (_notice != null) Padding(padding: const EdgeInsets.only(top: 8),
        child: Semantics(liveRegion: true, child: Text(_notice!))),
      const SizedBox(height: 20), _section(false),
      const SizedBox(height: 16), _section(true),
    ],
  );
}
