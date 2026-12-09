const express = require("express");
const ordersRouter = require("./routes/orders");
const usersRouter = require("./routes/users");
const payments = require("./modules/payments");

const app = express();
app.use(express.json());
app.use("/orders", ordersRouter);
app.use("/users", usersRouter);
app.use("/payments", payments.router);

app.listen(process.env.PORT || 3000);
