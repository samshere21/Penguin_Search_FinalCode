import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:penguin_search/screen/demo_entry_screen.dart';
import 'package:penguin_search/screen/signed_in_reports.dart';

const _origin = 'http://127.0.0.1:3000';
const _testToken = 'local-widget-test-session';
const _email = 'test@student.ysu.edu';
const _dashboard = 'Administrator dashboard';
const _channel = MethodChannel('penguin_search/attention');

class _Api {
  _Api(this.role);

  final String role;
  final paths = <String>[];
  final cursors = <String?>[];
  final expires = DateTime.now().toUtc().add(const Duration(hours: 2)).toIso8601String();
  int adminStatus = 200;
  bool hidden = false;
  bool reviewed = false;
  final decisions = <Map<String, dynamic>>[];
  final searchQueries = <Map<String, String>>[];
  bool stale = false;
  int version = 2;
  String get versionToken => '$version:2026-11-25T12:27:00.000000Z';
  static const listingId = '56c226b9-e3f6-410d-9477-40687dc53725';
  Completer<http.Response>? delayedPage;

  http.Response _json(Object body) => http.Response(
        jsonEncode(body),
        200,
        headers: {'Content-Type': 'application/json; charset=utf-8'},
      );

  http.Response _jsonStatus(int status) => http.Response('{}', status);

  void _requireSession(http.Request request) {
    if (request.headers['Authorization'] != 'Bearer $_testToken') {
      throw StateError('Missing test session for ${request.url.path}');
    }
  }

  Future<http.Response> respond(http.Request request) async {
    final path = request.url.path;
    paths.add(path);
    if (path == '/api/auth/login' || path == '/api/auth/me') {
      if (path.endsWith('/login')) {
        final credentials = jsonDecode(request.body);
        if (credentials['email'] != _email ||
            credentials['password'] != 'test password' ||
            credentials.length != 2) {
          throw StateError('Unexpected sign-in body');
        }
      } else {
        _requireSession(request);
      }
      return _json({
        if (path.endsWith('/login')) ...{
          'accessToken': _testToken,
          'tokenType': 'Bearer',
        },
        'user': {
          'id': 'user-001',
          'email': _email,
          'displayName': 'Test user',
          'appRole': role,
        },
        'expiresAt': expires,
      });
    }
    if (path == '/api/auth/logout') {
      if (request.method != 'POST') throw StateError('Expected logout by POST');
      _requireSession(request);
      return http.Response('', 204);
    }
    if (path == '/api/admin/reports/$listingId' ||
        path.endsWith('/decisions') ||
        path.endsWith('/photo')) {
      _requireSession(request);
      if (path.endsWith('/decisions')) {
        expect(request.method, 'POST');
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['version'], versionToken);
        if (stale) {
          stale = false;
          version++;
          return _jsonStatus(409);
        }
        decisions.add(body);
        version++;
        reviewed = true;
        hidden = body['action'] == 'hide';
        return _json({'action': body['action']});
      }
      if (path.endsWith('/photo')) {
        return http.Response.bytes(
          base64Decode(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+rRZkAAAAASUVORK5CYII=',
          ),
          200,
        );
      }
      return _json({
        'report': {
          'id': listingId,
          'type': 'lost',
          'status': 'active',
          'title': 'Green notebook',
          'createdAt': '2026-11-25T12:27:00Z',
          'description': 'Soft cover',
          'category': 'Books',
          'location': 'Campus entrance',
          'hasPhoto': true,
          'hidden': hidden,
          'flagCount': reviewed ? 0 : 3,
          'reasons': reviewed ? {} : {'privacy': 2, 'spam': 1},
          'version': versionToken,
          'decision': decisions.lastOrNull?['action'],
          'decisionReason': decisions.lastOrNull?['reason'],
        },
      });
    }
    if (path == '/api/admin/activity') {
      _requireSession(request);
      return _json({
        'activity': [
          for (final entry in decisions.reversed)
            {
              'id': 'activity-${entry['version']}',
              'reportId': listingId,
              'title': 'Green notebook',
              'type': 'lost',
              'action': entry['action'],
              'reason': entry['reason'],
              'actorName': 'Campus reviewer',
              'createdAt': '2026-11-25T12:27:00Z',
            },
        ],
        'nextCursor': null,
      });
    }
    if (path == '/api/admin/reports' || path == '/api/admin/review-queue') {
      _requireSession(request);
      final cursor = request.url.queryParameters['cursor'];
      final queue = path.endsWith('/review-queue');
      if (queue) {
        cursors.add(cursor);
      } else {
        searchQueries.add(request.url.queryParameters);
      }
      final waiting = delayedPage;
      if (waiting != null) return waiting.future;
      if (adminStatus != 200) return http.Response('{}', adminStatus);
      return _json({
        if (queue) 'total': reviewed ? 0 : 2,
        'reports': [
          if (!queue || !reviewed)
            {
              'id': cursor == null
                  ? '56c226b9-e3f6-410d-9477-40687dc53725'
                  : 'f7db2a9c-b8ee-4ed5-9230-de1028f82916',
              'title': cursor == null ? 'Green notebook' : 'Blue scarf',
              if (queue) ...{
                'flagCount': 3,
                'reasons': {'privacy': 2, 'spam': 1},
              } else
                'hidden': hidden,
              'type': cursor == null ? 'lost' : 'found',
              'status': cursor == null ? 'active' : 'resolved',
              'createdAt': '2026-11-25T08:27:00.000Z',
            },
        ],
        'nextCursor': cursor == null && !reviewed ? 'second-page' : null,
      });
    }
    if (path == '/api/reports' || path == '/api/me/reports') {
      return _json({'reports': []});
    }
    if (path == '/api/me/attention') {
      return _json({
        'unreadMessages': 0,
        'pendingReviews': 0,
        'pendingReturns': 0,
        'unreadByClaim': {},
      });
    }
    fail('Unexpected request ${request.method} $path');
  }
}

Future<void> _runApp(
  WidgetTester tester,
  _Api api,
  Future<void> Function() verify, {
  bool restore = false,
}) async {
  final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(_channel, (call) async {
    if (restore && call.method == 'recoverSession') {
      return {
        'token': _testToken,
        'origin': _origin,
        'expiresAt': api.expires,
        'appRole': 'moderator',
      };
    }
    if (call.method == 'isEnabled') return false;
    return null;
  });
  addTearDown(() => messenger.setMockMethodCallHandler(_channel, null));
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(390, 844);
  addTearDown(tester.view.reset);
  await http.runWithClient(() async {
    await tester.pumpWidget(
      MaterialApp(
        home: DemoEntryScreen(apiOrigin: _origin, onOpenDemo: () {}),
      ),
    );
    await tester.pumpAndSettle();
    try {
      await verify();
    } finally {
      await tester.pumpWidget(const SizedBox());
    }
  }, () => MockClient(api.respond));
}

Future<void> _signIn(WidgetTester tester) async {
  final signIn = find.text('Sign in with your YSU account');
  await tester.ensureVisible(signIn);
  await tester.tap(signIn);
  await tester.pumpAndSettle();
  await tester.enterText(find.byType(TextFormField).first, _email);
  await tester.enterText(find.byType(TextFormField).last, 'test password');
  final submit = find.widgetWithText(FilledButton, 'Sign in');
  await tester.ensureVisible(submit);
  await tester.tap(submit);
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('Moderator sign-in opens the review queue, pages and signs out', (
    tester,
  ) async {
    final api = _Api('moderator');
    await _runApp(tester, api, () async {
      await _signIn(tester);
      expect(find.text(_dashboard), findsOneWidget);
      expect(find.byType(SignedInReports), findsNothing);
      expect(find.text('Green notebook'), findsOneWidget);
      expect(find.text('Blue scarf'), findsNothing);
      final next = find.text('Load more');
      await tester.ensureVisible(next);
      await tester.tap(next);
      await tester.pumpAndSettle();
      expect(api.cursors, [null, 'second-page']);
      expect(find.text('Green notebook'), findsOneWidget);
      expect(find.text('Blue scarf'), findsOneWidget);
      expect(next, findsNothing);
      await tester.tap(find.byTooltip('Refresh reports'));
      await tester.pumpAndSettle();
      expect(find.text('Blue scarf'), findsNothing);
      await tester.tap(find.byTooltip('Sign out'));
      await tester.pumpAndSettle();
      expect(find.text(_dashboard), findsNothing);
      expect(find.text('Sign in with your YSU account'), findsOneWidget);
      expect(api.paths, [
        '/api/auth/login',
        '/api/admin/review-queue',
        '/api/admin/review-queue',
        '/api/admin/review-queue',
        '/api/auth/logout',
      ]);
    });
  });

  testWidgets(
    'Queue counts reports; hide with owner reason, search, restore and review activity',
    (tester) async {
      final api = _Api('moderator');
      await _runApp(tester, api, () async {
        expect(find.text('2'), findsOneWidget);
        expect(find.textContaining('Flagged by 3 people'), findsOneWidget);
        await tester.tap(find.text('Review').first);
        await tester.pumpAndSettle();
        expect(find.text('Soft cover'), findsOneWidget);
        expect(
          api.paths,
          contains('/api/admin/reports/${_Api.listingId}/photo'),
        );
        expect(
          find.textContaining('Personal information visible (2)'),
          findsOneWidget,
        );
        Future<void> tapText(String label) async {
          final tap = find.text(label).last;
          await tester.ensureVisible(tap);
          await tester.tap(tap);
          await tester.pumpAndSettle();
        }

        await tapText('Hide report');
        await tapText('Confirm hide');
        expect(
          find.text('Enter a reason so the owner knows what to correct.'),
          findsOneWidget,
        );
        expect(api.decisions, isEmpty);
        await tester.enterText(
          find.byType(TextField),
          'Please cover the ID number.',
        );
        await tapText('Confirm hide');
        expect(api.decisions.single, {
          'action': 'hide',
          'version': '2:2026-11-25T12:27:00.000000Z',
          'reason': 'Please cover the ID number.',
        });
        expect(find.text('You’re all caught up.'), findsOneWidget);
        expect(find.text('2'), findsNothing);
        await tapText('All reports');
        await tester.enterText(find.byType(TextField), 'notebook');
        await tester.tap(find.byTooltip('Search'));
        await tester.pumpAndSettle();
        expect(api.searchQueries.last['q'], 'notebook');
        await tester.tap(find.byTooltip('Filter visibility'));
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(CheckedPopupMenuItem<String>, 'Hidden'));
        await tester.pumpAndSettle();
        expect(api.searchQueries.last, {
          'q': 'notebook',
          'visibility': 'hidden',
        });
        await tapText('Green notebook');
        expect(find.text('Please cover the ID number.'), findsOneWidget);
        await tapText('Restore report');
        await tapText('Confirm restore');
        expect(
            api.decisions.last, {'action': 'restore', 'version': '3:2026-11-25T12:27:00.000000Z'});
        await tapText('Activity');
        expect(find.textContaining('Campus reviewer'), findsNWidgets(2));
        expect(
          find.textContaining('Please cover the ID number.'),
          findsOneWidget,
        );
      }, restore: true);
    },
  );

  testWidgets(
    'A stale decision refreshes detail before the reviewer keeps it visible',
    (tester) async {
      final api = _Api('moderator')..stale = true;
      await _runApp(tester, api, () async {
        Future<void> tapText(String name) async {
          final target = find.text(name).first;
          await tester.ensureVisible(target);
          await tester.tap(target);
          await tester.pumpAndSettle();
        }

        await tapText('Review');
        await tapText('Keep visible');
        await tapText('Confirm keep');
        expect(find.textContaining('This report changed'), findsOneWidget);
        expect(api.decisions, isEmpty);
        await tapText('Keep visible');
        await tapText('Confirm keep');
        expect(
            api.decisions.single, {'action': 'keep', 'version': '3:2026-11-25T12:27:00.000000Z'});
        expect(find.text('You’re all caught up.'), findsOneWidget);
      }, restore: true);
    },
  );

  testWidgets(
    'Public signup has no role picker and verified member opens the member home',
    (tester) async {
      final api = _Api('member');
      await _runApp(tester, api, () async {
        await tester.tap(find.text('Create account'));
        await tester.pumpAndSettle();
        expect(find.text('Send verification code'), findsOneWidget);
        expect(find.textContaining('admin', findRichText: true), findsNothing);
        await tester.pageBack();
        await tester.pumpAndSettle();
        await _signIn(tester);
        expect(find.byType(SignedInReports), findsOneWidget);
        expect(find.text(_dashboard), findsNothing);
        expect(api.cursors, isEmpty);
      });
    },
  );

  testWidgets(
    'Restored member session ignores a stale locally saved moderator role',
    (tester) async {
      final api = _Api('member');
      await _runApp(tester, api, () async {
        expect(api.paths.first, '/api/auth/me');
        expect(find.byType(SignedInReports), findsOneWidget);
        expect(api.cursors, isEmpty);
      }, restore: true);
    },
  );

  for (final status in [401, 403]) {
    testWidgets(
      'Moderator authorization failure $status removes loaded reports and reopens sign-in',
      (tester) async {
        final api = _Api('moderator');
        await _runApp(tester, api, () async {
          expect(find.text('Green notebook'), findsOneWidget);
          expect(api.paths, ['/api/auth/me', '/api/admin/review-queue']);
          api.adminStatus = status;
          await tester.tap(find.byTooltip('Refresh reports'));
          await tester.pumpAndSettle();
          expect(find.text(_dashboard), findsNothing);
          expect(find.text('Green notebook'), findsNothing);
          expect(find.byType(SignedInReports), findsNothing);
          expect(find.text('University email'), findsOneWidget);
          expect(
            find.text(
              status == 401
                  ? 'Your session expired. Please sign in again.'
                  : 'Administrator access changed. Please sign in again.',
            ),
            findsOneWidget,
          );
        }, restore: true);
      },
    );
  }

  testWidgets(
    'Resuming rechecks access and ignores the previous session snapshot',
    (tester) async {
      final api = _Api('moderator');
      await _runApp(tester, api, () async {
        final pending = Completer<http.Response>();
        api.delayedPage = pending;
        await tester.tap(find.text('Load more'));
        await tester.pump();
        for (final state in [
          AppLifecycleState.inactive,
          AppLifecycleState.hidden,
          AppLifecycleState.paused,
        ]) {
          tester.binding.handleAppLifecycleStateChanged(state);
        }
        await tester.pump();
        expect(find.text('Green notebook'), findsNothing);
        api.delayedPage = null;
        api.adminStatus = 401;
        for (final state in [
          AppLifecycleState.hidden,
          AppLifecycleState.inactive,
          AppLifecycleState.resumed,
        ]) {
          tester.binding.handleAppLifecycleStateChanged(state);
        }
        await tester.pumpAndSettle();
        pending.complete(api._json({'reports': [], 'nextCursor': null}));
        await tester.pumpAndSettle();
        expect(find.text(_dashboard), findsNothing);
        expect(find.text('University email'), findsOneWidget);
        expect(api.cursors, [null, 'second-page', null]);
      }, restore: true);
    },
  );

  testWidgets('A malformed queue can be retried without rendering a broken report', (tester) async {
    final api = _Api('moderator');
    final pending = Completer<http.Response>();
    api.delayedPage = pending;
    pending.complete(
        http.Response('{"reports":[{"id":"r","title":"Lost pen","createdAt":{}}],"total":1}', 200));
    await _runApp(tester, api, () async {
      expect(find.text('Could not load needs review.'), findsOneWidget);
      api.delayedPage = null;
      await tester.tap(find.text('Retry'));
      await tester.pumpAndSettle();
      expect(find.text('Green notebook'), findsOneWidget);
    }, restore: true);
  });

  testWidgets('Temporary failure can retry the administrator report list', (
    tester,
  ) async {
    final api = _Api('moderator')..adminStatus = 503;
    await _runApp(tester, api, () async {
      expect(find.text(_dashboard), findsOneWidget);
      expect(find.text('Green notebook'), findsNothing);
      api.adminStatus = 200;
      await tester.tap(find.text('Retry'));
      await tester.pumpAndSettle();
      expect(find.text('Green notebook'), findsOneWidget);
    }, restore: true);
  });
}
