const db = require("../db");

// Coupons from the 2021 campaign.
exports.apply = async (code, total) => {
  const [[coupon]] = await db.query("SELECT * FROM coupons WHERE code = ?", [code]);
  return coupon ? total * (1 - coupon.discount) : total;
};
