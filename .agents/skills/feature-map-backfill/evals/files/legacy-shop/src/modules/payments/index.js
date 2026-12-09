const router = require("express").Router();
const stripe = require("./stripeClient");

router.post("/charge", async (req, res) => res.json(await stripe.charge(req.body.orderId, req.body.amount)));
router.post("/webhook", async (req, res) => res.json(await stripe.handleWebhook(req.body)));

module.exports = { router };
