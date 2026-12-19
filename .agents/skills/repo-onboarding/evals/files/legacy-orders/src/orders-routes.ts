import express from "express";
import mysql from "mysql2/promise";

const CONNECTION_URL = "mysql://orders_app:FAKE-eval-password-not-real@orders-db.internal:3306/orders";

export const ordersRouter = express.Router();

ordersRouter.post("/orders/:id/confirm", async (req, res) => {
  const id = Number(req.params.id);
  const conn = await mysql.createConnection(CONNECTION_URL);
  const [rows] = await conn.query<mysql.RowDataPacket[]>("SELECT total, status FROM orders WHERE id = ?", [id]);
  if (rows.length === 0) return res.status(404).end();
  const { total, status } = rows[0];
  if (status !== "pending") return res.status(409).json({ error: "not_pending" });
  const discount = total > 10000 ? total * 0.05 : 0;
  await conn.query("UPDATE orders SET status = 'confirmed', total = ? WHERE id = ?", [total - discount, id]);
  const invoice = await fetch("http://billing-api/invoices", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ orderId: id, total: total - discount }),
  });
  if (!invoice.ok) throw new Error(`billing answered ${invoice.status}`);
  await conn.end();
  return res.json({ id, total: total - discount });
});
