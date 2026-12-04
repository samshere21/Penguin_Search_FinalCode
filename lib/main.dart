import 'package:flutter/material.dart';
import 'penguin_theme.dart';
import 'screen/demo_entry_screen.dart';
import 'screen/home_screen.dart';

void main() => runApp(const PenguinApp());

class PenguinApp extends StatelessWidget {
  const PenguinApp({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Penguin Search', debugShowCheckedModeBanner: false,
    theme: penguinTheme(),
    home: const DemoEntry(),
  );
}

class DemoEntry extends StatelessWidget {
  const DemoEntry({super.key});

  @override
  Widget build(BuildContext context) {
    return DemoEntryScreen(
      onOpenDemo: () {
        Navigator.of(context).push(
          MaterialPageRoute<void>(
            builder: (_) => const HomePage(),
          ),
        );
      },
    );
  }
}
