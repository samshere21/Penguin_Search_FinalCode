part of 'signed_in_reports.dart';

Uri _memberPhotoUri(Uri origin, Map<String, dynamic> report) {
  final id = Uri.encodeComponent(report['id'] as String);
  final path = origin.resolve('/api/reports/$id/photo');
  final version = Uri.tryParse(report['photoUrl']?.toString() ?? '')
      ?.queryParameters['v'];
  return version == null ? path : path.replace(queryParameters: {'v': version});
}

class _OwnerReviewNotice extends StatelessWidget {
  const _OwnerReviewNotice({required this.review, this.compact = false});
  final Map review;
  final bool compact;

  static String label(Map review) {
    if (review['hidden'] == true) return 'Hidden from campus reports';
    if (review['decision'] == 'restore') return 'Report restored';
    return 'Reviewed and kept visible';
  }

  @override
  Widget build(BuildContext context) {
    final reason = review['reason'];
    final hidden = review['hidden'] == true;
    return Padding(
      padding: EdgeInsets.symmetric(vertical: compact ? 4 : 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label(review),
            style: TextStyle(
              fontWeight: FontWeight.w600,
              color: hidden ? PenguinColors.burgundy : PenguinColors.charcoal,
            ),
          ),
          if (reason is String && reason.isNotEmpty)
            Text(
              reason,
              maxLines: compact ? 2 : null,
              overflow: compact ? TextOverflow.ellipsis : null,
            ),
        ],
      ),
    );
  }
}

class _MemberReportDetail extends StatefulWidget {
  const _MemberReportDetail({
    required this.id,
    required this.session,
    required this.loadHandoffs,
    required this.saveEdit,
    required this.sendClaim,
  });
  final String id;
  final SignedInReports session;
  final Future<List<Map<String, dynamic>>> Function() loadHandoffs;
  final Future<EditReportReply> Function(
    Map<String, dynamic>,
    Map<String, String>,
  )
  saveEdit;
  final Future<http.Response> Function(String) sendClaim;
  @override
  State<_MemberReportDetail> createState() => _MemberReportDetailState();
}

class _MemberReportDetailState extends State<_MemberReportDetail>
    with WidgetsBindingObserver {
  static const _reasons = {
    'privacy': 'Personal information visible',
    'spam': 'Spam',
    'inappropriate': 'Inappropriate content',
    'other': 'Other issue',
  };
  Map<String, dynamic>? report;
  Future<http.Response>? photo;
  Future<List<Map<String, dynamic>>>? handoffs;
  bool busy = false, missing = false, offline = false, flagged = false;
  int request = 0;
  String? flagKey, lastFlagReason, flagError;

  Uri get uri => widget.session.reportsUri.resolve(
    '/api/reports/${Uri.encodeComponent(widget.id)}',
  );
  Map<String, String> get headers => {
    'Authorization': 'Bearer ${widget.session.token}',
  };
  Map<String, String> get jsonHeaders => {
    ...headers,
    'Content-Type': 'application/json',
  };
  bool get mine => report?['ownerId'] == widget.session.userId;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _read();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed &&
        !busy &&
        ModalRoute.of(context)?.isCurrent == true) {
      _read();
    }
  }

  Future<void> _read() async {
    final ticket = ++request;
    setState(() {
      report = null;
      photo = null;
      handoffs = null;
      offline = false;
      missing = false;
    });
    try {
      final response = await widget.session.client
          .get(uri, headers: headers)
          .timeout(const Duration(seconds: 15));
      if (!mounted || ticket != request) return;
      if (response.statusCode == 401) {
        widget.session.onSessionExpired();
        return;
      }
      if (response.statusCode == 404 || response.statusCode == 403) {
        setState(() => missing = true);
        return;
      }
      if (response.statusCode != 200) throw const FormatException();
      final body = jsonDecode(utf8.decode(response.bodyBytes));
      final item = body is Map ? body['report'] : null;
      if (item is! Map<String, dynamic> ||
          item['id'] != widget.id ||
          item['title'] is! String ||
          item['ownerId'] is! String) {
        throw const FormatException();
      }
      setState(() => report = item);
    } on Exception {
      if (mounted && ticket == request) setState(() => offline = true);
    }
  }

  Future<http.Response> _readPhoto(Map<String, dynamic> item) async {
    final response = await widget.session.client
        .get(_memberPhotoUri(widget.session.reportsUri, item), headers: headers)
        .timeout(const Duration(seconds: 15));
    if (mounted && identical(item, report)) {
      if (response.statusCode == 401) widget.session.onSessionExpired();
      if (!mine && response.statusCode == 404) {
        // A missing photo can also belong to a still-visible report.
        final detail = await widget.session.client
            .get(uri, headers: headers)
            .timeout(const Duration(seconds: 15));
        if (mounted && identical(item, report)) {
          if (detail.statusCode == 401) widget.session.onSessionExpired();
          if (detail.statusCode == 404) {
            setState(() {
              missing = true;
              report = null;
            });
          }
        }
      }
    }
    return response;
  }

  void _notice(String text) {
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
    }
  }

  Future<void> _edit() async {
    final item = report!;
    final result = await Navigator.of(context).push<EditReportReply>(
      MaterialPageRoute(
        builder: (_) => ReportForm.edit(
          kind: item['kind'] == 'lost' ? ReportKind.lost : ReportKind.found,
          report: item,
          save: (fields) => widget.saveEdit(item, fields),
        ),
      ),
    );
    if (!mounted || result == null) return;
    _notice(result.error ?? 'Report updated.');
    await _read();
  }

  Future<void> _flag() async {
    if (busy || flagged) return;
    setState(() {
      busy = true;
      flagError = null;
    });
    try {
      final reason = await showDialog<String>(
        context: context,
        builder: (dialog) => SimpleDialog(
          title: const Text('Why are you flagging this report?'),
          children: [
            for (final entry in _reasons.entries)
              SimpleDialogOption(
                onPressed: () => Navigator.pop(dialog, entry.key),
                child: Text(entry.value),
              ),
            SimpleDialogOption(
              onPressed: () => Navigator.pop(dialog),
              child: const Text('Cancel'),
            ),
          ],
        ),
      );
      if (!mounted || reason == null) return;
      if (lastFlagReason != reason) {
        flagKey = List.generate(
          16,
          (_) => _random.nextInt(256).toRadixString(16).padLeft(2, '0'),
        ).join();
        lastFlagReason = reason;
      }
      final res = await widget.session.client
          .post(
            uri.replace(path: '${uri.path}/flags'),
            headers: jsonHeaders,
            body: jsonEncode({'reason': reason, 'requestId': flagKey}),
          )
          .timeout(const Duration(seconds: 15));
      if (!mounted) return;
      if (res.statusCode == 401) {
        widget.session.onSessionExpired();
        return;
      }
      if (res.statusCode == 404) {
        setState(() {
          missing = true;
          report = null;
        });
        return;
      }
      if (res.statusCode == 201 || res.statusCode == 200) {
        setState(() => flagged = true);
        return;
      }
      setState(
        () => flagError = res.statusCode == 403
            ? 'You cannot flag this report.'
            : 'Could not send your flag. Try again.',
      );
    } on Exception {
      if (mounted) {
        setState(
          () => flagError = 'Could not confirm your flag. Check your connection and try again.',
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  final _random = Random.secure();

  Future<void> _replacePhoto() async {
    final version = report?['moderation']?['version'];
    if (busy || version is! int) return;
    setState(() => busy = true);
    try {
      final file = await ImagePicker().pickImage(
        source: ImageSource.gallery,
        maxWidth: 1600,
        imageQuality: 85,
      );
      if (!mounted || file == null) return;
      if (await file.length() > 5000000) {
        _notice('Choose a JPEG or PNG up to 5 MB.');
        return;
      }
      final bytes = await file.readAsBytes();
      if (!mounted) return;
      final confirm = await showDialog<bool>(
        context: context,
        builder: (dialog) => AlertDialog(
          title: const Text('Use this replacement photo?'),
          content: SizedBox(
            width: 260,
            height: 180,
            child: Image.memory(
              bytes,
              fit: BoxFit.contain,
              errorBuilder: (_, __, ___) =>
                  const Center(child: Text('Preview unavailable')),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialog, false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialog, true),
              child: const Text('Replace photo'),
            ),
          ],
        ),
      );
      if (!mounted || confirm != true) return;
      final res = await widget.session.client
          .put(
            uri.replace(path: '${uri.path}/photo'),
            headers: jsonHeaders,
            body: jsonEncode({
              'photoBase64': base64Encode(bytes),
              'version': version,
            }),
          )
          .timeout(const Duration(seconds: 45));
      if (!mounted) return;
      if (res.statusCode == 401) {
        widget.session.onSessionExpired();
        return;
      }
      if (res.statusCode == 204 ||
          res.statusCode == 409 ||
          res.statusCode == 404) {
        _notice(
          res.statusCode == 204
              ? 'Photo replaced. An administrator can now review it.'
              : 'The report changed. Review its current status.',
        );
        await _read();
      } else if (res.statusCode == 400 || res.statusCode == 413) {
        _notice('Choose a JPEG or PNG up to 5 MB.');
      } else {
        _notice('Could not replace the photo. Try again.');
      }
    } on Exception {
      _notice(
        'Could not confirm the photo change. Reopen this report to check it.',
      );
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Widget _publicActions(bool lost) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      FutureBuilder<List<Map<String, dynamic>>>(
        future: handoffs ??= widget.loadHandoffs(),
        builder: (context, snapshot) {
          if (snapshot.hasError) {
            return TextButton(
              onPressed: () => setState(() => handoffs = widget.loadHandoffs()),
              child: const Text('Could not load handoff status. Try again'),
            );
          }
          if (!snapshot.hasData) return const LinearProgressIndicator();
          if (snapshot.requireData.any((row) => row['reportId'] == widget.id)) {
            return FilledButton.icon(
              onPressed: () => Navigator.pop(context, true),
              icon: const Icon(Icons.handshake_outlined),
              label: const Text('View approved handoffs'),
            );
          }
          return FilledButton.icon(
            icon: Icon(
              lost
                  ? Icons.volunteer_activism_outlined
                  : Icons.front_hand_outlined,
            ),
            label: Text(lost ? 'I found this' : 'This is mine'),
            onPressed: () => showDialog<void>(
              context: context,
              barrierDismissible: false,
              builder: (_) => _ClaimForm(
                lost: lost,
                send: widget.sendClaim,
                onExpired: widget.session.onSessionExpired,
              ),
            ),
          );
        },
      ),
      if (flagError != null)
        Semantics(
          liveRegion: true,
          child: Text(
            flagError!,
            textAlign: TextAlign.center,
            style: TextStyle(color: Theme.of(context).colorScheme.error),
          ),
        ),
      if (flagged)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 12),
          child: Semantics(
            liveRegion: true,
            child: Text(
              'Flag sent for administrator review.',
              textAlign: TextAlign.center,
            ),
          ),
        )
      else
        TextButton.icon(
          onPressed: busy ? null : _flag,
          icon: const Icon(Icons.flag_outlined),
          label: const Text('Flag report'),
        ),
    ],
  );

  @override
  Widget build(BuildContext context) {
    final item = report;
    if (item == null) {
      return Scaffold(
        appBar: AppBar(title: const Text('Item details')),
        body: Center(
          child: missing
              ? const Text('This report is no longer available.')
              : offline
              ? TextButton.icon(
                  onPressed: _read,
                  icon: const Icon(Icons.refresh),
                  label: const Text('Could not load the report. Try again'),
                )
              : const CircularProgressIndicator(),
        ),
      );
    }
    final lost = item['kind'] == 'lost', returned = item['returnedAt'] != null;
    final review = item['moderation'];
    final fallback = Center(
      child: Icon(
        lost ? Icons.search : Icons.inventory_2_outlined,
        size: 60,
        color: PenguinColors.muted,
      ),
    );
    return ReportDetailPage(
      report: item,
      mine: mine,
      reviewNotice: mine && review is Map
          ? _OwnerReviewNotice(review: review)
          : null,
      photo: item['photoUrl'] == null
          ? fallback
          : FutureBuilder<http.Response>(
              future: photo ??= _readPhoto(item),
              builder: (context, snapshot) {
                if (snapshot.hasError ||
                    (snapshot.hasData &&
                        snapshot.requireData.statusCode != 200)) {
                  return const Center(
                    child: Text('Could not load the saved photo.'),
                  );
                }
                if (!snapshot.hasData) {
                  return const Center(child: CircularProgressIndicator());
                }
                return Image.memory(
                  snapshot.requireData.bodyBytes,
                  fit: BoxFit.cover,
                  semanticLabel: 'Photo of ${item['title']}',
                  errorBuilder: (_, __, ___) => fallback,
                );
              },
            ),
      actions: returned
          ? const Text('Returned to its owner.')
          : mine
          ? Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                FilledButton.icon(
                  onPressed: busy ? null : _edit,
                  icon: const Icon(Icons.edit_outlined),
                  label: const Text('Edit report'),
                ),
                if (review is Map &&
                    review['hidden'] == true &&
                    review['version'] is int)
                  OutlinedButton.icon(
                    onPressed: busy ? null : _replacePhoto,
                    icon: const Icon(Icons.add_photo_alternate_outlined),
                    label: const Text('Replace photo'),
                  ),
                const SizedBox(height: 8),
                OutlinedButton.icon(
                  onPressed: busy ? null : () => Navigator.pop(context, true),
                  icon: const Icon(Icons.inbox_outlined),
                  label: Text(
                    lost
                        ? 'Review finder responses and handoffs'
                        : 'Review claims and handoffs',
                  ),
                ),
              ],
            )
          : _publicActions(lost),
    );
  }
}
