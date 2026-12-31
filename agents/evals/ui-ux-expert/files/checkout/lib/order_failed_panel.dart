import 'package:flutter/material.dart';

class OrderFailedPanel extends StatelessWidget {
  const OrderFailedPanel({super.key, required this.onRetry, required this.onClose});

  final VoidCallback onRetry;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Material(
      color: theme.colorScheme.surface,
      child: SizedBox(
        height: 200,
        width: double.infinity,
        child: ClipRect(
          child: SingleChildScrollView(
            physics: const NeverScrollableScrollPhysics(),
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('Something went wrong', style: theme.textTheme.titleLarge),
                const SizedBox(height: 8),
                Text(
                  "We couldn't place your order. Check your connection and try again.",
                  style: theme.textTheme.bodyMedium,
                ),
                const SizedBox(height: 12),
                FilledButton(
                  style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
                  onPressed: onRetry,
                  child: const Text('Try again'),
                ),
                TextButton(onPressed: onClose, child: const Text('Close')),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
