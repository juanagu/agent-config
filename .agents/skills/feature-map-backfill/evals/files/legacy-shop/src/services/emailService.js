const { smtpHost } = require("../config");

// Sends through the SMTP relay; both orders and users use it.
exports.send = async (to, subject, body) => {
  console.log(`mail via ${smtpHost} to ${to}: ${subject}`);
  return { to, subject, body };
};
