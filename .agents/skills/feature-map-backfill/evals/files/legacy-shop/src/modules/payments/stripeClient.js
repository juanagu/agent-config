const Stripe = require("stripe");
const { stripeKey } = require("../../config");
const Order = require("../../models/Order");

const stripe = new Stripe(stripeKey);

exports.charge = (orderId, amount) => stripe.paymentIntents.create({ amount, currency: "usd", metadata: { orderId } });

exports.handleWebhook = async (event) => {
  if (event.type === "payment_intent.succeeded") await Order.setStatus(event.data.object.metadata.orderId, "paid");
  return { received: true };
};
