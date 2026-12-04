import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
// The gallery is replaced in memory for this widget test.
// ignore: depend_on_referenced_packages
import 'package:image_picker_platform_interface/image_picker_platform_interface.dart';
import 'package:penguin_search/screen/signed_in_reports.dart';

const _reportId = '708fe0be-7398-42ae-84b7-d3735aa74d78';
const _title = 'Blue campus notebook';
const _reason = 'Please remove the visible student number.';

const _image =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWPkAAAAASUVORK5CYII=';

class _Picker extends ImagePickerPlatform {
  @override
  Future<XFile?> getImageFromSource({
    required ImageSource source,
    ImagePickerOptions options = const ImagePickerOptions(),
  }) async {
    expect(source, ImageSource.gallery);
    return XFile.fromData(
      base64Decode(_image),
      name: 'notebook.png',
      mimeType: 'image/png',
    );
  }
}

class _Fixture {
  final String owner;
  final flags = <Map<String, dynamic>>[];
  final photos = <Map<String, dynamic>>[];
  int detailStatus = 200, flagStatus = 201, expired = 0;
  Map<String, dynamic>? moderation;
  _Fixture({this.owner = 'finder'});
  Map<String, dynamic> get item => {
    'id': _reportId,
    'kind': 'found',
    'title': _title,
    'ownerId': owner,
    'occurredAt': '2026-12-01',
    'createdAt': '2026-12-01T15:01:00Z',
    'description': 'Black binding',
    'category': 'Books',
    'location': 'Maag',
    if (moderation != null && owner == 'member') 'moderation': moderation,
  };

  Future<http.Response> handle(http.Request req) async {
    final path = req.url.path;
    expect(req.headers['Authorization'], 'Bearer local-test');
    http.Response json(Object body, [int status = 200]) =>
        http.Response(jsonEncode(body), status);
    if (path == '/api/reports' || path == '/api/me/reports') {
      return json({
        'reports': [item],
      });
    }
    if (path == '/api/reports/$_reportId') {
      return json({'report': item}, detailStatus);
    }
    if (path == '/api/me/attention') {
      return json({
        'pendingReviews': 0,
        'pendingReturns': 0,
        'unreadMessages': 0,
        'unreadByClaim': {},
      });
    }
    if (path == '/api/claims/handoffs') return json({'handoffs': []});
    if (path == '/api/claims/history') return json({'returns': []});
    if (path == '/api/reports/$_reportId/flags' && req.method == 'POST') {
      flags.add(jsonDecode(req.body) as Map<String, dynamic>);
      return json({'flagged': true}, flagStatus);
    }
    if (path == '/api/reports/$_reportId/photo' && req.method == 'PUT') {
      photos.add(jsonDecode(req.body) as Map<String, dynamic>);
      moderation = {...moderation!, 'version': 4};
      return http.Response('', 204);
    }
    throw StateError('Unexpected request $path');
  }

  Future<void> open(WidgetTester t, {bool fromMyReports = false}) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 844);
    addTearDown(t.view.reset);
    await t.pumpWidget(
      MaterialApp(
        home: SignedInReports(
          client: MockClient(handle),
          reportsUri: Uri.parse('http://127.0.0.1:3000/api/reports'),
          token: 'local-test',
          email: 'example@ysu.edu',
          userId: 'member',
          onSignOut: () {},
          onSessionExpired: () {
            expired++;
          },
        ),
      ),
    );
    await t.pumpAndSettle();
    await t.tap(find.text(fromMyReports ? 'My reports' : 'Search').last);
    await t.pumpAndSettle();
    await click(t, _title);
  }

  Future<void> click(WidgetTester t, String text) async {
    final found = find.text(text).last;
    await t.ensureVisible(found);
    await t.pumpAndSettle();
    await t.tap(found);
    await t.pumpAndSettle();
  }
}

void main() {
  testWidgets(
    'A member can flag another report for privacy, retries are idempotent',
    (t) async {
      final f = _Fixture()..flagStatus = 503;
      await f.open(t);
      await f.click(t, 'Flag report');
      await f.click(t, 'Personal information visible');
      expect(f.flags.single['reason'], 'privacy');
      expect(f.flags.single['requestId'], matches(RegExp(r'^[0-9a-f]{32}$')));
      expect(find.text('Could not send your flag. Try again.'), findsOneWidget);
      f.flagStatus = 200;
      await f.click(t, 'Flag report');
      await f.click(t, 'Personal information visible');
      expect(f.flags.length, 2);
      expect(f.flags[0], f.flags[1]);
      expect(find.text('Flag sent for administrator review.'), findsOneWidget);
      expect(find.text('Flag report'), findsNothing);
      await t.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'Owner sees the decision and correction options for a hidden listing',
    (t) async {
      final f = _Fixture(owner: 'member')
        ..moderation = {
          'hidden': true,
          'decision': 'hide',
          'reason': _reason,
          'version': 3,
        };
      await f.open(t, fromMyReports: true);
      expect(find.text('Hidden from campus reports'), findsOneWidget);
      expect(find.text(_reason), findsOneWidget);
      expect(find.text('Edit report'), findsOneWidget);
      expect(find.text('Replace photo'), findsOneWidget);
      expect(find.text('Flag report'), findsNothing);
      await t.pageBack();
      await t.pumpAndSettle();
      expect(find.text(_reason), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'Owner confirms a gallery photo before sending the current version',
    (t) async {
      final previous = ImagePickerPlatform.instance;
      ImagePickerPlatform.instance = _Picker();
      addTearDown(() => ImagePickerPlatform.instance = previous);
      final f = _Fixture(owner: 'member')
        ..moderation = {
          'hidden': true,
          'decision': 'hide',
          'reason': _reason,
          'version': 3,
        };
      await f.open(t, fromMyReports: true);
      await f.click(t, 'Replace photo');
      expect(find.text('Use this replacement photo?'), findsOneWidget);
      expect(f.photos, isEmpty);
      await f.click(t, 'Replace photo');
      expect(f.photos.single, {'photoBase64': _image, 'version': 3});
      expect(find.text('Hidden from campus reports'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'Stale campus card cannot expose content after visibility changes',
    (t) async {
      final f = _Fixture()..detailStatus = 404;
      await f.open(t);
      expect(find.text('This report is no longer available.'), findsOneWidget);
      expect(find.text(_title), findsNothing);
      expect(find.text('Flag report'), findsNothing);
      await t.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'Session expiry while submitting a flag uses the existing sign-out flow',
    (t) async {
      final f = _Fixture()..flagStatus = 401;
      await f.open(t);
      await f.click(t, 'Flag report');
      await f.click(t, 'Spam');
      expect(f.expired, 1);
      expect(find.text('Flag sent for administrator review.'), findsNothing);
      await t.pumpWidget(const SizedBox());
    },
  );
}
