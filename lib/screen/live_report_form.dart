import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import '../report.dart';
import '../penguin_theme.dart';

typedef PostFoundReport = Future<String?> Function({
  required ReportKind kind,
  required String title,
  required String description,
  required String location,
  required String category,
  required DateTime date,
  required Uint8List photo,
});

typedef EditReportReply = ({String? error, bool reload});
typedef SaveReportEdit = Future<EditReportReply> Function(Map<String, String> details);

class ReportForm extends StatefulWidget {
  const ReportForm({super.key, required this.kind, this.onPost})
      : original = null, onEdit = null;
  const ReportForm.edit({super.key, required this.kind,
    required Map<String, dynamic> report, required SaveReportEdit save})
      : original = report, onEdit = save, onPost = null;
  final Map<String, dynamic>? original;
  final SaveReportEdit? onEdit;
  final PostFoundReport? onPost;
  final ReportKind kind;
  @override
  State<ReportForm> createState() => _ReportFormState();
}

class _ReportFormState extends State<ReportForm> {
  final formKey = GlobalKey<FormState>();
  final title = TextEditingController(), description = TextEditingController(), location = TextEditingController();
  String? category = categories.first;
  DateTime? occurredAt = DateTime.now();
  bool showDateError = false;
  Uint8List? photo;
  bool picking = false;
  bool posting = false;
  String? submitError;
  bool get editing => widget.onEdit != null;
  bool get live => widget.onPost != null || editing;
  List<String> get choices => live ? [...categories, 'Bags', 'Documents'] : categories;
  String? photoError;
  @override
  void initState() {
    super.initState();
    final original = widget.original;
    if (original == null) return;
    title.text = original['title'] ?? '';
    description.text = original['description'] ?? '';
    location.text = original['location'] ?? '';
    category = choices.contains(original['category']) ? original['category'] as String : null;
    occurredAt = DateTime.tryParse(original['occurredAt'] ?? '');
  }
  @override
  void dispose() { title.dispose(); description.dispose(); location.dispose(); super.dispose(); }
  Future<void> pickPhoto() async {
    setState(() { picking = true; photoError = null; });
    try {
      final file = await ImagePicker().pickImage(source: ImageSource.gallery, maxWidth: 1600, imageQuality: 85);
      if (file == null) return;
      final maxBytes = live ? 5000000 : 8 * 1024 * 1024;
      if (await file.length() > maxBytes) throw const FormatException();
      final bytes = await file.readAsBytes();
      if (mounted) setState(() => photo = bytes);
    } catch (_) {
      if (mounted) {
        setState(() {
          photo = null;
          photoError = 'Choose a JPG or PNG up to ${live ? 5 : 8} MB.';
        });
      }
    } finally { if (mounted) setState(() => picking = false); }
  }
  Future<void> submit() async {
    if (picking || posting) return;
    final valid = formKey.currentState!.validate();
    final date = occurredAt;
    final selectedCategory = category;
    final edit = widget.onEdit;
    if (edit != null) {
      setState(() => showDateError = date == null);
      if (!valid || date == null || selectedCategory == null) return;
      setState(() { posting = true; submitError = null; });
      try {
        final result = await edit({
          'title': title.text.trim(), 'description': description.text.trim(),
          'location': location.text.trim(), 'category': selectedCategory,
          'occurredAt': date.toIso8601String().substring(0, 10),
        });
        if (!mounted) return;
        if (result.reload || result.error == null) {
          Navigator.of(context).pop(result);
        } else {
          setState(() => submitError = result.error);
        }
      } finally {
        if (mounted) setState(() => posting = false);
      }
      return;
    }
    setState(() => photoError = photo == null ? 'Item photo required.' : null);
    final selectedPhoto = photo;
    if (!valid || date == null || selectedCategory == null || selectedPhoto == null) return;
    final post = widget.onPost;
    if (post != null) {
      setState(() { posting = true; submitError = null; });
      try {
        final error = await post(
          kind: widget.kind,
          title: title.text.trim(), description: description.text.trim(),
          location: location.text.trim(), category: selectedCategory,
          date: date, photo: selectedPhoto,
        );
        if (!mounted) return;
        if (error == null) {
          Navigator.of(context).pop(true);
        } else {
          setState(() => submitError = error);
        }
      } finally {
        if (mounted) setState(() => posting = false);
      }
      return;
    }
    final now = DateTime.now();
    Navigator.pop(context, ItemReport(id: now.microsecondsSinceEpoch.toString(), ownerId: demoUserId,
      title: title.text.trim(), description: description.text.trim(), location: location.text.trim(),
      category: selectedCategory, kind: widget.kind, occurredAt: date, createdAt: now, photo: photo));
  }
  Widget _photoField() {
    final selected = photo;
    return Material(
      color: PenguinColors.beige,
      borderRadius: BorderRadius.circular(18),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: picking || posting ? null : pickPhoto,
        child: selected == null
          ? Padding(padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 27),
              child: Column(children: [
                const CircleAvatar(radius: 27, backgroundColor: PenguinColors.ivory,
                    foregroundColor: PenguinColors.burgundy, child: Icon(Icons.add_a_photo_outlined, size: 28)),
                const SizedBox(height: 8),
                Text(picking ? 'Opening photos…' : 'Add a photo of the item *',
                    style: const TextStyle(fontWeight: FontWeight.w600)),
                const SizedBox(height: 4),
                Text(live ? 'JPEG or PNG up to 5 MB · never an ID card' : 'Use a sample photo for the local demo',
                    textAlign: TextAlign.center, style: const TextStyle(color: PenguinColors.muted)),
              ]))
          : Stack(alignment: Alignment.bottomRight, children: [
              Image.memory(selected, width: double.infinity, height: 180, fit: BoxFit.cover,
                  errorBuilder: (_, __, ___) => const SizedBox(height: 180, child: Center(child: Text('Preview unavailable')))),
              Container(margin: const EdgeInsets.all(10), padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                  decoration: BoxDecoration(color: PenguinColors.charcoal, borderRadius: BorderRadius.circular(20)),
                  child: const Text('Change photo', style: TextStyle(color: Colors.white))),
            ]),
      ),
    );
  }

  Future<void> _chooseDate() async {
    final today = DateUtils.dateOnly(DateTime.now());
    final initial = DateUtils.dateOnly(occurredAt ?? today);
    final earliest = DateTime(2020);
    final selected = await showDatePicker(context: context, initialDate: initial,
        firstDate: initial.isBefore(earliest) ? initial : earliest,
        lastDate: initial.isAfter(today) ? initial : today);
    if (mounted && selected != null) setState(() { occurredAt = selected; showDateError = false; });
  }

  @override
  Widget build(BuildContext context) {
    final lost = widget.kind == ReportKind.lost;
    final disabled = picking || posting;
    final errorStyle = TextStyle(color: Theme.of(context).colorScheme.error);
    return PopScope(
      canPop: !posting,
      child: Scaffold(
        appBar: AppBar(title: Text(editing ? 'Edit report' : lost ? 'Report lost item' : 'Report found item')),
        body: SafeArea(top: false, child: Center(child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 620),
          child: Form(key: formKey, child: ListView(
            padding: const EdgeInsets.all(20),
            children: [
              if (!editing) _photoField(),
              if (photoError != null) Semantics(liveRegion: true, child: Text(photoError!, style: errorStyle)),
              if (!editing) const SizedBox(height: 14),
              TextFormField(controller: title, enabled: !posting, maxLength: live ? 120 : 80,
                decoration: const InputDecoration(labelText: 'Item name *'),
                validator: (v) => v == null || v.trim().isEmpty ? 'Item name required' : null),
              const SizedBox(height: 14),
              TextFormField(controller: description, enabled: !posting, maxLength: live ? 2000 : 1000, minLines: 3, maxLines: 5,
                decoration: InputDecoration(labelText: 'Description *', hintText: lost
                    ? 'Color, brand, anything distinctive'
                    : 'Color, brand or stickers. Leave out one detail only the owner would know.'),
                validator: (v) => v == null || v.trim().isEmpty ? 'Description required' : null),
              const SizedBox(height: 14),
              TextFormField(controller: location, enabled: !posting, maxLength: 120,
                decoration: InputDecoration(prefixIcon: const Icon(Icons.place_outlined),
                    labelText: lost ? 'Where was it last seen? *' : 'Where did you find it? *'),
                validator: (v) => v == null || v.trim().isEmpty ? 'Campus location required' : null),
              const SizedBox(height: 14),
              DropdownButtonFormField<String>(initialValue: category, isExpanded: true,
                decoration: const InputDecoration(labelText: 'Category'),
                items: choices.map((c) => DropdownMenuItem(value: c, child: Text(c))).toList(),
                validator: (v) => v == null ? 'Choose a category.' : null,
                onChanged: posting ? null : (v) { if (v != null) setState(() => category = v); }),
              const SizedBox(height: 14),
              Material(color: Colors.white, shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14),
                side: const BorderSide(color: PenguinColors.border)), clipBehavior: Clip.antiAlias,
                child: ListTile(onTap: posting ? null : _chooseDate, leading: const Icon(Icons.calendar_month_outlined, color: PenguinColors.burgundy),
                  title: Text(lost ? 'Date lost' : 'Date found', style: const TextStyle(fontSize: 12, color: PenguinColors.muted)),
                  subtitle: Text(occurredAt == null ? 'Choose a date' : MaterialLocalizations.of(context).formatMediumDate(occurredAt!),
                      style: const TextStyle(color: PenguinColors.charcoal, fontSize: 15)))),
              if (showDateError) Text('Choose the item date.', style: errorStyle),
              const SizedBox(height: 14),
              const _ReportNotice(icon: Icons.handshake_outlined, text: 'After approval, agree on a meeting place in chat.'),
              if (submitError != null) Padding(padding: const EdgeInsets.only(top: 12),
                  child: Semantics(liveRegion: true, child: Text(submitError!, style: errorStyle))),
              const SizedBox(height: 14),
              FilledButton.icon(onPressed: disabled ? null : submit, icon: Icon(editing ? Icons.save_outlined : Icons.send_rounded),
                  label: Text(editing ? (posting ? 'Saving…' : 'Save changes')
                                      : (posting ? 'Posting…' : live ? 'Post report' : 'Post demo report'))),
            ],
          )),
        ))),
      ),
    );
  }
}

class _ReportNotice extends StatelessWidget {
  const _ReportNotice({required this.icon, required this.text});
  final IconData icon;
  final String text;
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(14),
    decoration: BoxDecoration(color: PenguinColors.beige, borderRadius: BorderRadius.circular(14)),
    child: Row(children: [
      Icon(icon, size: 20, color: PenguinColors.burgundy),
      const SizedBox(width: 10),
      Expanded(child: Text(text)),
    ]),
  );
}

class ReportDetailPage extends StatelessWidget {
  const ReportDetailPage({super.key, required this.report, required this.mine,
    required this.photo, required this.actions, this.reviewNotice});
  final Map<String, dynamic> report;
  final bool mine;
  final Widget photo;
  final Widget actions;
  final Widget? reviewNotice;

  Widget _fact(IconData icon, String title, String value) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 5),
    child: Row(children: [
      Container(padding: const EdgeInsets.all(8),
        decoration: BoxDecoration(color: PenguinColors.ivory, borderRadius: BorderRadius.circular(10)),
        child: Icon(icon, size: 18, color: PenguinColors.burgundy)),
      const SizedBox(width: 12),
      Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(title, style: const TextStyle(fontSize: 12, color: PenguinColors.muted)),
        Text(value, style: const TextStyle(fontWeight: FontWeight.w500)),
      ])),
    ]),
  );

  @override
  Widget build(BuildContext context) {
    final lost = report['kind'] == 'lost';
    final returned = report['returnedAt'] != null;
    final fg = returned ? PenguinColors.green : lost ? PenguinColors.burgundy : PenguinColors.charcoal;
    final bg = returned ? PenguinColors.sage : lost ? PenguinColors.blush : Colors.white;
    final dates = MaterialLocalizations.of(context);
    final itemDate = DateTime.tryParse(report['occurredAt']?.toString() ?? '');
    final posted = DateTime.tryParse(report['createdAt']?.toString() ?? '')?.toLocal();
    return Scaffold(
      appBar: AppBar(title: const Text('Item details')),
      body: SafeArea(top: false, child: Center(child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 640),
        child: ListView(children: [
          SizedBox(height: 240, child: ColoredBox(color: PenguinColors.beige, child: photo)),
          Padding(padding: const EdgeInsets.all(20), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
              Container(padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
                decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(20),
                  border: Border.all(color: lost || returned ? bg : fg)),
                child: Text(returned ? 'RETURNED' : lost ? 'LOST' : 'FOUND',
                    style: TextStyle(fontSize: 11, color: fg, fontWeight: FontWeight.bold))),
              if (mine) const Text('Your report', style: TextStyle(fontSize: 12, color: PenguinColors.muted)),
            ]),
            const SizedBox(height: 14),
            Text(report['title'] as String, style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.bold)),
            const SizedBox(height: 10),
            if (reviewNotice != null) ...[reviewNotice!, const SizedBox(height: 10)],
            Text(report['description']?.toString() ?? ''),
            const SizedBox(height: 14),
            Container(padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(color: PenguinColors.beige, borderRadius: BorderRadius.circular(18)),
              child: Column(children: [
                if (report['category'] != null) _fact(Icons.category_outlined, 'Category', report['category'].toString()),
                if (report['location'] != null) _fact(Icons.place_outlined, lost ? 'Last seen' : 'Found at', report['location'].toString()),
                if (itemDate != null) _fact(Icons.calendar_month_outlined, 'Item date', dates.formatMediumDate(itemDate)),
                if (posted != null) _fact(Icons.schedule, 'Posted',
                    '${dates.formatMediumDate(posted)} · ${TimeOfDay.fromDateTime(posted).format(context)}'),
                _fact(Icons.handshake_outlined, 'Meeting place', meetingPoint),
              ])),
            const SizedBox(height: 14),
            actions,
          ])),
        ]),
      ))),
    );
  }
}
