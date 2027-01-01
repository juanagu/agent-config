# Orders

Flutter app, released on Google Play and the App Store, for phones and tablets. Locale: en. Light and dark themes.

Run it with the in-memory backend: `flutter run --dart-define=IN_MEMORY_BACKEND=true -d <device id>`, signed in as `demo@example.test`. CI runs `integration_test/` on the web target at 390 and 1280.

## Track a parcel (approved design)

"Track parcel" on an order opens a bottom sheet: the title, the courier, one row per step with its time, and "Close". The latest step is in bold. The sheet scrolls when its content is taller than the screen. Close, system back and a tap outside dismiss it and change nothing.
