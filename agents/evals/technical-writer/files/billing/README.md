# Billing service

Charges a customer's card when an order is confirmed.

## How a charge runs

1. The orders service publishes `order.confirmed` on the `billing` BullMQ queue.
2. The billing worker reads it, loads the customer's saved payment method and calls the payment provider's `POST /charges` with an idempotency key equal to the order id.
3. On success it stores the charge and publishes `payment.captured`; on a decline it publishes `payment.failed` with the provider's reason.
4. A message that fails three times goes to the dead-letter queue, where an alert fires.

## Running locally

`npm run dev` with Redis running (`docker compose up redis`).
