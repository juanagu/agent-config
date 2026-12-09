const router = require("express").Router();
const orders = require("../controllers/ordersController");

router.get("/", orders.list);
router.post("/", orders.create);
router.post("/:id/cancel", orders.cancel);

module.exports = router;
