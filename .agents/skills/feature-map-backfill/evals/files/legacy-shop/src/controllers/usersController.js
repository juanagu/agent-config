const userService = require("../services/userService");

exports.register = async (req, res) => res.status(201).json(await userService.register(req.body));
exports.show = async (req, res) => res.json(await userService.find(req.params.id));
