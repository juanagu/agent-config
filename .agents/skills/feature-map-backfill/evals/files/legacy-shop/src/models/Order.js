const db = require("../db");

exports.insert = async (order) => {
  const [result] = await db.query("INSERT INTO orders SET ?", order);
  return { id: result.insertId, ...order };
};
exports.findByUser = async (userId) => (await db.query("SELECT * FROM orders WHERE user_id = ?", [userId]))[0];
exports.setStatus = (id, status) => db.query("UPDATE orders SET status = ? WHERE id = ?", [status, id]);
