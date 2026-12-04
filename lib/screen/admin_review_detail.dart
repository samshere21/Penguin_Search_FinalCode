part of 'admin_dashboard.dart';

class _AdminReviewDetail extends StatefulWidget {
  const _AdminReviewDetail({
    super.key,
    required this.dashboard,
    required this.id,
    required this.done,
  });
  final AdminDashboard dashboard;
  final String id;
  final void Function(String) done;

  @override
  State<_AdminReviewDetail> createState() => _AdminReviewDetailState();
}

class _AdminReviewDetailState extends State<_AdminReviewDetail> {
  Map<String, dynamic>? _report;
  Uint8List? _photo;
  String? _error, _photoError, _notice, _action, _reasonError;
  bool _saving = false;
  int _request = 0;
  final _reason = TextEditingController();

  AdminDashboard get _admin => widget.dashboard;
  Uri _uri([String suffix = '']) => _admin.reportsUri.resolve(
        'reports/${Uri.encodeComponent(widget.id)}$suffix',
      );
  Map<String, String> get _headers => {
        'Authorization': 'Bearer ${_admin.token}',
      };

  bool _denied(http.Response response) {
    if (response.statusCode == 401) {
      _admin.onSessionExpired();
      return true;
    }
    if (response.statusCode == 403) {
      _admin.onAccessChanged();
      return true;
    }
    return false;
  }

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  Future<void> _load({String? notice}) async {
    final ticket = ++_request;
    setState(() {
      _report = null;
      _photo = null;
      _error = null;
      _photoError = null;
      _saving = false;
      _action = null;
      _notice = notice;
      _reason.clear();
      _reasonError = null;
    });
    try {
      final response =
          await _admin.client.get(_uri(), headers: _headers).timeout(const Duration(seconds: 15));
      if (!mounted || ticket != _request || _denied(response)) return;
      if (response.statusCode == 404) {
        setState(() => _error = 'This report is no longer available.');
        return;
      }
      if (response.statusCode != 200) throw const FormatException();
      final data = jsonDecode(utf8.decode(response.bodyBytes));
      final report = data is Map<String, dynamic> ? data['report'] : null;
      if (report is! Map<String, dynamic> ||
          !_validSummary(report) ||
          !_validFlags(report) ||
          report['id'] != widget.id ||
          report['version'] is! String ||
          report['description'] is! String ||
          report['location'] is! String? ||
          report['category'] is! String? ||
          report['decisionReason'] is! String? ||
          report['hidden'] is! bool ||
          report['hasPhoto'] is! bool) {
        throw const FormatException();
      }
      setState(() => _report = report);
      if (report['hasPhoto'] == true) _loadPhoto(ticket);
    } on Exception {
      if (mounted && ticket == _request) {
        setState(() => _error = 'Could not load the report.');
      }
    }
  }

  Future<void> _loadPhoto(int ticket) async {
    setState(() {
      _photoError = null;
      _photo = null;
    });
    try {
      final response = await _admin.client
          .get(_uri('/photo'), headers: _headers)
          .timeout(const Duration(seconds: 20));
      if (!mounted || ticket != _request || _denied(response)) return;
      if (response.statusCode != 200 || response.bodyBytes.isEmpty) {
        throw const FormatException();
      }
      setState(() => _photo = response.bodyBytes);
    } on Exception {
      if (mounted && ticket == _request) {
        setState(() => _photoError = 'Could not load the saved photo.');
      }
    }
  }

  void _choose(String? action) {
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      _action = action;
      _reasonError = null;
      _reason.clear();
    });
  }

  Future<void> _decide() async {
    final report = _report, action = _action;
    if (_saving || report == null || action == null) return;
    final reason = _reason.text.trim();
    if (reason.isEmpty && action == 'hide' || reason.runes.length > 300) {
      setState(
        () => _reasonError = reason.isEmpty
            ? 'Enter a reason so the owner knows what to correct.'
            : 'Use 300 characters or fewer.',
      );
      return;
    }
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      _saving = true;
      _reasonError = null;
      _notice = null;
    });
    try {
      final response = await _admin.client
          .post(
            _uri('/decisions'),
            headers: {..._headers, 'Content-Type': 'application/json'},
            body: jsonEncode({
              'action': action,
              'version': report['version'],
              if (reason.isNotEmpty) 'reason': reason,
            }),
          )
          .timeout(const Duration(seconds: 15));
      if (!mounted || _denied(response)) return;
      if (response.statusCode == 200) {
        widget.done(switch (action) {
          'hide' => 'Report hidden.',
          'restore' => 'Report restored.',
          _ => 'Report kept visible.',
        });
        return;
      }
      if (response.statusCode == 409) {
        await _load(
          notice: 'This report changed. Review the latest details before deciding.',
        );
        return;
      }
      if (response.statusCode == 400) {
        setState(() {
          _saving = false;
          _reasonError = 'Check the reason and try again.';
        });
        return;
      }
      throw const FormatException();
    } on Exception {
      if (mounted) {
        await _load(
          notice: 'Could not confirm the decision. Check the current report before trying again.',
        );
      }
    }
  }

  Widget _photoPanel() {
    if (_photoError != null) {
      return Column(
        children: [
          Text(_photoError!),
          TextButton(
            onPressed: () => _loadPhoto(_request),
            child: const Text('Retry photo'),
          ),
        ],
      );
    }
    final bytes = _photo;
    if (bytes == null) {
      return const LinearProgressIndicator(
        semanticsLabel: 'Loading report photo',
      );
    }
    return ClipRRect(
      borderRadius: BorderRadius.circular(12),
      child: Container(
        color: PenguinColors.beige,
        height: 250,
        width: double.infinity,
        child: InteractiveViewer(
          maxScale: 5,
          child: Image.memory(
            bytes,
            fit: BoxFit.contain,
            semanticLabel: 'Report photo for ${_report?['title']}',
            errorBuilder: (context, error, stack) => Center(
              child: TextButton(
                onPressed: () => _loadPhoto(_request),
                child: const Text('Photo unavailable. Retry'),
              ),
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final report = _report;
    if (report == null) {
      return Center(
        child: _error == null
            ? const CircularProgressIndicator(semanticsLabel: 'Loading report')
            : Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(_error!),
                  TextButton(onPressed: _load, child: const Text('Retry')),
                ],
              ),
      );
    }
    final n = report['flagCount'] as int;
    final hidden = report['hidden'] == true;
    final reason = report['decisionReason'] as String?;
    final action = _action;
    final title = Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.bold);
    return ListView(
      padding: const EdgeInsets.fromLTRB(18, 16, 18, 24),
      children: [
        if (_notice != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Semantics(
              liveRegion: true,
              child: Text(
                _notice!,
                style: const TextStyle(color: PenguinColors.burgundy),
              ),
            ),
          ),
        Text(
          report['title'] as String,
          style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.bold),
        ),
        Text(
          "${_typeLabel(report['type'])} · ${_statusLabel(report['status'])} · ${hidden ? 'Hidden' : 'Visible'}",
        ),
        const SizedBox(height: 12),
        if (n > 0) ...[
          Text('Flagged by $n ${n == 1 ? 'person' : 'people'}', style: title),
          Text(_reasons(report).join(' · ')),
          const SizedBox(height: 12),
        ],
        Text(report['description'] as String),
        if ((report['location'] as String? ?? '').isNotEmpty)
          Text('Location: ${report['location']}'),
        if ((report['category'] as String? ?? '').isNotEmpty)
          Text('Category: ${report['category']}'),
        Text('Posted ${_formatDate(context, report['createdAt'] as String)}'),
        if (report['hasPhoto'] == true) ...[
          const SizedBox(height: 12),
          _photoPanel(),
        ],
        if (report['decision'] != null) ...[
          const Divider(height: 28),
          Text('Last decision', style: title),
          Text(_decisionLabels[report['decision']] ?? ''),
          if (reason != null && reason.isNotEmpty) Text(reason),
        ],
        if (hidden || n > 0) ...[
          const Divider(height: 28),
          if (action == null)
            Wrap(
              spacing: 10,
              runSpacing: 8,
              children: [
                if (hidden)
                  FilledButton(
                    onPressed: () => _choose('restore'),
                    child: const Text('Restore report'),
                  )
                else ...[
                  OutlinedButton(
                    onPressed: () => _choose('keep'),
                    child: const Text('Keep visible'),
                  ),
                  FilledButton(
                    onPressed: () => _choose('hide'),
                    child: const Text('Hide report'),
                  ),
                ],
              ],
            )
          else ...[
            Text(
                switch (action) {
                  'hide' => 'Hide report',
                  'keep' => 'Keep visible',
                  _ => 'Restore report',
                },
                style: title),
            const SizedBox(height: 8),
            TextField(
              controller: _reason,
              enabled: !_saving,
              minLines: 1,
              maxLines: 4,
              maxLength: 300,
              decoration: InputDecoration(
                labelText: action == 'hide' ? 'Reason for the owner' : 'Reason (optional)',
                helperText: 'The report owner can see this reason.',
                helperMaxLines: 2,
                errorText: _reasonError,
                errorMaxLines: 2,
              ),
            ),
            Wrap(
              spacing: 10,
              children: [
                FilledButton(
                  onPressed: _saving ? null : _decide,
                  child: Text(
                    _saving
                        ? 'Saving…'
                        : switch (action) {
                            'hide' => 'Confirm hide',
                            'keep' => 'Confirm keep',
                            _ => 'Confirm restore',
                          },
                  ),
                ),
                TextButton(
                  onPressed: _saving ? null : () => _choose(null),
                  child: const Text('Cancel'),
                ),
              ],
            ),
          ],
        ],
      ],
    );
  }
}
