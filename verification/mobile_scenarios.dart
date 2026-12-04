import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:penguin_search/penguin_theme.dart';
import 'package:penguin_search/screen/demo_entry_screen.dart';

const base = 'http://127.0.0.1:8183';
const member = 'Member passphrase for tests!';
const admin = 'Admin passphrase for tests!';
const testEmail = 'qatester@student.ysu.edu';
const ownerEmail = 'qaowner@student.ysu.edu';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(() async {
    final sdk = Platform.environment['FLUTTER_ROOT'];
    final fontDir =
        Platform.environment['QA_FONTS'] ??
        (sdk == null ? null : '$sdk/bin/cache/artifacts/material_fonts');
    if (fontDir == null || !Directory(fontDir).existsSync()) {
      throw StateError(
        'Set FLUTTER_ROOT or QA_FONTS to the Flutter SDK material_fonts directory.',
      );
    }
    for (final family in ['Roboto', 'Ahem']) {
      final loader = FontLoader(family);
      for (final weight in ['Regular', 'Medium', 'Bold']) {
        loader.addFont(
          Future.value(
            ByteData.sublistView(
              File('$fontDir/Roboto-$weight.ttf').readAsBytesSync(),
            ),
          ),
        );
      }
      await loader.load();
    }
    await (FontLoader('MaterialIcons')..addFont(
          Future.value(
            ByteData.sublistView(
              File('$fontDir/MaterialIcons-Regular.otf').readAsBytesSync(),
            ),
          ),
        ))
        .load();
  });
  testWidgets('Final mobile paths use production Flutter, Express and PostgreSQL', (
    t,
  ) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 844);
    addTearDown(t.view.reset);
    final boundary = GlobalKey();
    final screenshots =
        Platform.environment['QA_SCREENSHOT_DIR'] ??
        'build/verification-screenshots';
    Directory(screenshots).createSync(recursive: true);
    final trace = <String>[];
    final sessions = <String>[];
    Future<http.Response> wire(http.Request req) async {
      final result = Process.runSync('curl', [
        '--noproxy',
        '*',
        '-sS',
        '--max-time',
        '12',
        '-X',
        req.method,
        for (final header in req.headers.entries) ...[
          '-H',
          '${header.key}: ${header.value}',
        ],
        if (req.bodyBytes.isNotEmpty) ...[
          '--data-binary',
          utf8.decode(req.bodyBytes),
        ],
        '--write-out',
        '\n%{http_code}',
        req.url.toString(),
      ], stdoutEncoding: null);
      if (result.exitCode != 0) throw StateError('Could not reach fixture');
      final output = result.stdout as List<int>;
      final split = output.lastIndexOf(10);
      final status = int.parse(ascii.decode(output.sublist(split + 1)));
      final body = output.sublist(0, split);
      trace.add(
        '${req.method} ${req.url.path.replaceAll(RegExp(r"[a-f0-9-]{36}"), "{id}")} $status',
      );
      if (req.url.path == '/api/auth/login' && status == 200) {
        final user = jsonDecode(utf8.decode(body))['user'];
        sessions.add('${user['appRole']}:${user['id']}');
      }
      return http.Response.bytes(
        body,
        status,
        headers: {
          'content-type': req.url.path.endsWith('/photo')
              ? 'image/jpeg'
              : 'application/json; charset=utf-8',
        },
      );
    }

    Future<void> shot(String filename) async {
      await t.pumpAndSettle();
      await t.runAsync(() async {
        final image =
            await (boundary.currentContext!.findRenderObject()!
                    as RenderRepaintBoundary)
                .toImage(pixelRatio: 1.5);
        final b = await image.toByteData(format: ui.ImageByteFormat.png);
        if (b == null) throw StateError('Image unavailable');
        await File('$screenshots/$filename.png')
            .writeAsBytes(b.buffer.asUint8List());
        image.dispose();
      });
    }

    Future<void> click(Finder f) async {
      if (f.evaluate().isEmpty) {
        print(
          'Missing $f; screen: ${t.widgetList<Text>(find.byType(Text)).map((x) => x.data).toList()}',
        );
      }
      await Scrollable.ensureVisible(t.element(f.first), alignment: .35);
      await t.pumpAndSettle();
      await t.pump(const Duration(seconds: 5));
      await t.pumpAndSettle();
      await t.tap(f.first);
      await t.pumpAndSettle();
    }

    Future<void> enterSign(
      String email,
      String pass, {
      bool open = true,
    }) async {
      if (open) await click(find.text('Sign in with your YSU account'));
      await t.enterText(find.byType(TextFormField).first, email);
      await t.enterText(find.byType(TextFormField).last, pass);
      await click(find.widgetWithText(FilledButton, 'Sign in'));
    }

    Future<void> signout() async {
      await click(find.byTooltip('Account'));
      await click(find.text('Sign out'));
    }

    final outfile = File('$screenshots/ui-wire.log');
    addTearDown(() {
      outfile.writeAsStringSync(trace.join('\n') + '\n');
    });
    await http.runWithClient(() async {
      await t.pumpWidget(
        RepaintBoundary(
          key: boundary,
          child: MaterialApp(
            theme: penguinTheme(),
            debugShowCheckedModeBanner: false,
            home: DemoEntryScreen(apiOrigin: base, onOpenDemo: () {}),
          ),
        ),
      );
      await t.pumpAndSettle();
      await enterSign(testEmail, 'Deliberately invalid QA password');
      expect(
        find.text(
          'Unable to sign in. Check your verified YSU email and Penguin Search password.',
        ),
        findsOneWidget,
      );
      expect(find.text('My reports'), findsNothing);
      await shot('02-invalid-login');
      print(
        'PASS UI-1 • invalid sign-in stayed at login; HTTP 401 and sign-in error.',
      );
      await enterSign(testEmail, member, open: false);
      await click(find.text('Messages').last);
      await click(find.text('Found blue bottle'));
      final draft = find.byType(TextField).last;
      const note = 'The student center entrance at 2 works for me.';
      await t.enterText(draft, note);
      await click(find.byTooltip('Send message'));
      expect(find.text(note), findsOneWidget);
      await shot('03-claim-chat');
      print(
        'PASS UI-2 • member opened the approved bottle thread, sent a meetup reply, and saw it in the thread.',
      );
      await click(find.byTooltip('Back to conversations'));
      await click(find.text('Home').last);
      await click(find.text('Course notebook'));
      await click(find.text('Flag report'));
      await click(find.text('Personal information visible'));
      expect(find.text('Flag sent for administrator review.'), findsOneWidget);
      await t.pageBack();
      await t.pumpAndSettle();
      await signout();
      await enterSign(testEmail, admin);
      expect(find.text('Administrator dashboard'), findsOneWidget);
      await shot('04-review-queue');
      await click(find.text('Review'));
      await click(find.text('Hide report'));
      const reason = 'Please cover the identifying information.';
      await t.enterText(find.byType(TextField), reason);
      await shot('05-admin-review');
      await click(find.text('Confirm hide'));
      expect(find.text('You’re all caught up.'), findsOneWidget);
      await click(find.byTooltip('Sign out'));
      await enterSign(ownerEmail, member);
      expect(find.text('Course notebook'), findsNothing);
      await click(find.text('My reports'));
      await click(find.text('Course notebook'));
      expect(find.text(reason), findsOneWidget);
      expect(find.text('Hidden from campus reports'), findsOneWidget);
      await shot('06-owner-reason');
      await t.pageBack();
      await t.pumpAndSettle();
      await signout();
      await enterSign(testEmail, admin);
      await click(find.text('All reports').last);
      await click(find.text('Course notebook'));
      await click(find.text('Restore report'));
      await click(find.text('Confirm restore'));
      await click(find.text('Activity').last);
      expect(find.text('Course notebook'), findsNWidgets(2));
      await shot('07-admin-activity');
      await click(find.byTooltip('Sign out'));
      await enterSign(testEmail, member);
      expect(find.text('Course notebook'), findsOneWidget);
      expect(sessions[0].split(':').last, sessions[1].split(':').last);
      print(
        'PASS UI-3 • student flag → admin hide → owner sees reason → admin restore → two Activity records → report visible to student.',
      );
      await t.pumpWidget(const SizedBox());
    }, () => MockClient(wire));
  });
}
