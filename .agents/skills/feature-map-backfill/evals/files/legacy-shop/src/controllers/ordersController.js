const orderService = require("../services/orderService");

exports.list = async (req, res) => res.json(await orderService.listFor(req.query.userId));
exports.create = async (req, res) => res.status(201).json(await orderService.place(req.body));
exports.cancel = async (req, res) => res.json(await orderService.cancel(req.params.id));
