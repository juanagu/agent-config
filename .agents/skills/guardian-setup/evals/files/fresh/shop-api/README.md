# shop-api

Fastify API for orders and checkout. Discount codes are validated in `src/features/checkout/`; a code is case-insensitive and expires at midnight UTC on its end date.

Run: `npm ci && npm run dev` (needs MongoDB from `docker compose up -d`).
