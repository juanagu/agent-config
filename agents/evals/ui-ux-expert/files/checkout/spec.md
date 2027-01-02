# Checkout: when placing the order fails (draft, not approved)

Flutter app, Android and iOS, phone and tablet. Locale: en.

**Goal.** Someone who tapped **Place order** and lost their connection finishes the purchase.

## Flow

1. The customer taps **Place order**. The button shows a spinner while `POST /orders` runs.
2. No answer after 20 seconds, or no network: the panel in `lib/order_failed_panel.dart` slides up over the bottom of the checkout.
3. **Try again** sends the order again. On a 201 the app opens the confirmation screen.
4. Closing the panel returns to the checkout with the basket, address and card as they were.

## Panel

- Title "Something went wrong", body "We couldn't place your order. Check your connection and try again."
- Primary button "Try again", full width, 48 high. Text button "Close" under it.
- Fixed at 200 high, so the order total stays visible above it on a small phone.
- Colours and type from the theme. Light and dark drawn. Contrast checked: body 7.1:1, button label 5.2:1.
- The panel takes focus when it opens and is announced; system back does what Close does.
