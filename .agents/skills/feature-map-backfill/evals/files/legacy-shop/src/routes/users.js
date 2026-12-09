const router = require("express").Router();
const users = require("../controllers/usersController");

router.post("/", users.register);
router.get("/:id", users.show);

module.exports = router;
