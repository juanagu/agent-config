const db = require("../db");

exports.insert = async (user) => {
  const [result] = await db.query("INSERT INTO users SET ?", user);
  return { id: result.insertId, ...user };
};
exports.findById = async (id) => (await db.query("SELECT * FROM users WHERE id = ?", [id]))[0][0];
