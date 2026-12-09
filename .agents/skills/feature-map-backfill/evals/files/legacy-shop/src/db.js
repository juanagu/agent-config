const mysql = require("mysql2/promise");
const { dbUrl } = require("./config");

module.exports = mysql.createPool(dbUrl);
