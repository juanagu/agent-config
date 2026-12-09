const Order = require("../models/Order");
const email = require("./emailService");

exports.listFor = (userId) => Order.findByUser(userId);

exports.place = async (input) => {
  const order = await Order.insert({ ...input, status: "placed" });
  await email.send(input.email, "Order placed", `Order ${order.id} is on its way.`);
  return order;
};

exports.cancel = (id) => Order.setStatus(id, "cancelled");
