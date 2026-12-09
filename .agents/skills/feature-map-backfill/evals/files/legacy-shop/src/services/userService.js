const User = require("../models/User");
const email = require("./emailService");

exports.register = async (input) => {
  const user = await User.insert(input);
  await email.send(user.email, "Welcome", "Your account is ready.");
  return user;
};

exports.find = (id) => User.findById(id);
