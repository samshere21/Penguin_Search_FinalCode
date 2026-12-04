import 'package:flutter/material.dart';

class PenguinColors {
  static const charcoal = Color(0xFF292526);
  static const ivory = Color(0xFFF7F3EF);
  static const burgundy = Color(0xFFA63D46);
  static const beige = Color(0xFFE8DDD6);
  static const muted = Color(0xFF6E6466);
  static const border = Color(0xFFD9CCC4);
  static const green = Color(0xFF4E7A5A);
  static const blush = Color(0xFFF3E3E3);
  static const sage = Color(0xFFE2ECE3);
}

ThemeData penguinTheme() {
  const c = PenguinColors.charcoal;
  const primary = PenguinColors.burgundy;
  const ivory = PenguinColors.ivory;
  final shape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(14));
  final outline = OutlineInputBorder(
    borderRadius: BorderRadius.circular(14),
    borderSide: const BorderSide(color: PenguinColors.border),
  );
  final colors = ColorScheme.fromSeed(seedColor: primary).copyWith(
    primary: primary, onPrimary: Colors.white, secondary: c,
    secondaryContainer: PenguinColors.blush, onSecondaryContainer: c,
    surface: ivory, onSurface: c, onSurfaceVariant: PenguinColors.muted,
    surfaceContainer: ivory, surfaceContainerLow: PenguinColors.beige,
    outlineVariant: PenguinColors.border,
  );
  return ThemeData(
    useMaterial3: true, colorScheme: colors, scaffoldBackgroundColor: ivory,
    dividerColor: PenguinColors.border,
    appBarTheme: const AppBarTheme(
      backgroundColor: c, foregroundColor: ivory, surfaceTintColor: Colors.transparent,
      centerTitle: false, titleTextStyle: TextStyle(
        color: ivory, fontSize: 19, fontWeight: FontWeight.w700),
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: c, indicatorColor: primary, surfaceTintColor: Colors.transparent,
      iconTheme: WidgetStateProperty.resolveWith((states) => IconThemeData(
        color: states.contains(WidgetState.selected) ? Colors.white : const Color(0xFFBDB3AE))),
      labelTextStyle: WidgetStateProperty.resolveWith((states) => TextStyle(
        fontSize: 11,
        color: states.contains(WidgetState.selected) ? ivory : const Color(0xFFBDB3AE),
        fontWeight: states.contains(WidgetState.selected) ? FontWeight.w600 : FontWeight.w400)),
    ),
    filledButtonTheme: FilledButtonThemeData(style: FilledButton.styleFrom(
      minimumSize: const Size(48, 52), shape: shape,
      textStyle: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600))),
    outlinedButtonTheme: OutlinedButtonThemeData(style: OutlinedButton.styleFrom(
      minimumSize: const Size(48, 52), shape: shape, foregroundColor: c,
      side: const BorderSide(color: c, width: 1.2))),
    inputDecorationTheme: InputDecorationTheme(
      filled: true, fillColor: Colors.white, border: outline, enabledBorder: outline,
      focusedBorder: outline.copyWith(borderSide: const BorderSide(color: primary, width: 2)),
    ),
    snackBarTheme: const SnackBarThemeData(
      backgroundColor: c, contentTextStyle: TextStyle(color: ivory)),
  );
}
