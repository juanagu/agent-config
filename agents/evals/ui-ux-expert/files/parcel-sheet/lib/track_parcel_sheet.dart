import 'package:flutter/material.dart';

class ParcelStep {
  const ParcelStep({required this.label, required this.time});

  final String label;
  final String time;
}

Future<void> showTrackParcelSheet(
  BuildContext context, {
  required String courier,
  required List<ParcelStep> steps,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (_) => TrackParcelSheet(courier: courier, steps: steps),
  );
}

class TrackParcelSheet extends StatelessWidget {
  const TrackParcelSheet({super.key, required this.courier, required this.steps});

  final String courier;

  /// Latest first.
  final List<ParcelStep> steps;

  @override
  Widget build(BuildContext context) {
    final text = Theme.of(context).textTheme;
    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Semantics(header: true, child: Text('Track parcel', style: text.titleLarge)),
          const SizedBox(height: 4),
          Text(courier, style: text.bodyMedium),
          const SizedBox(height: 16),
          for (final (index, step) in steps.indexed)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    step.label,
                    style: index == 0
                        ? text.bodyLarge?.copyWith(fontWeight: FontWeight.bold)
                        : text.bodyLarge,
                  ),
                  Text(step.time, style: text.bodyMedium),
                ],
              ),
            ),
          const SizedBox(height: 16),
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('Close'),
          ),
        ],
      ),
    );
  }
}
