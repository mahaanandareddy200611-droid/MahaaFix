const mongoose = require("mongoose");

const connection = mongoose.connection;

connection.on("connected", () => {
    console.log("[MongoDB] Connected", {
        database: connection.name,
        host: connection.host,
        readyState: connection.readyState
    });
});

connection.on("disconnected", () => {
    console.error("[MongoDB] Disconnected", {
        readyState: connection.readyState
    });
});

connection.on("error", (error) => {
    console.error("[MongoDB] Connection error", {
        name: error.name,
        code: error.code,
        message: error.message,
        readyState: connection.readyState
    });
});

const connectDB = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URL);
    console.log("MongoDB Connected ✅");
  } catch (error) {
    console.log("MongoDB Connection Failed ❌");
    console.log(error.message);
    throw error
  }
};

module.exports = connectDB;