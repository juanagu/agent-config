# Orders API (current contract)

`POST /orders` `{ basketId, addressId, cardToken }`
- `201 { orderId }`: the order exists and the card is charged.
- `402 { code: "card_declined" }`: no order, no charge.
- `422 { code: "basket_changed" }`: no order, no charge.

Each accepted request creates a new order and charges the card once. The server finishes a request it has received even when the client disconnects.

There is no other orders endpoint. A confirmation email goes out within about ten minutes of a `201`.
