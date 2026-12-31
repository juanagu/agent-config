# Plan (docs/plan.md on main)

- [x] 1–4 …
- [ ] 5. **Receipts by email.** After a payment, the student gets a receipt. Sent through Postlane (ADR 0006), from a BullMQ job so a slow provider never holds up the payment.
  - A `ReceiptSender` port in `apps/api/src/features/payment/domain/`, its Postlane implementation in `data/`.
  - The receipt's text and layout: approved in artboard 12.
  - Retries: 5, with backoff. A receipt is sent once per payment, whatever the retries.
- [ ] 6. **Refunds.** Needs item 5: a refund sends a receipt too.

# ADR 0006 (accepted, 2026-11-02): receipts go through Postlane

We expected 20,000 emails a month by spring. Postlane costs $35 a month up to 50,000. Free tiers were left out because none covered that volume.
