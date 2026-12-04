import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:penguin_search/main.dart';

void main() {
  testWidgets('Welcome opens the YSU sign-in form and returns home', (tester) async {
    await tester.pumpWidget(const PenguinApp());
    final signIn = find.text('Sign in with your YSU account');
    await tester.ensureVisible(signIn);
    await tester.tap(signIn);
    await tester.pumpAndSettle();
    expect(find.text('University email'), findsOneWidget);
    expect(find.text('Penguin Search password'), findsOneWidget);
    await tester.tap(find.byType(FilledButton));
    await tester.pumpAndSettle();
    expect(find.text('Enter your YSU email.'), findsOneWidget);
    await tester.tap(find.byTooltip('Back'));
    await tester.pumpAndSettle();
    expect(signIn, findsOneWidget);
  });
}
