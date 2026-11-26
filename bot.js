// bot.js
import { startBot } from "./services/telegramBot.js";
import dotenv from "dotenv";

dotenv.config();

console.log("🤖 Starting Telegram Bot...");
console.log("💡 Bot will run until you press Ctrl+C\n");
console.log("Commands available:");
console.log("  /scan   - Run a fresh prediction scan");
console.log("  /status - Show database statistics");
console.log("  /help   - Show help message\n");

const { bot, runScan } = startBot();

// Handle graceful shutdown
process.on("SIGINT", () => {
  console.log("\n\n👋 Shutting down bot...");
  if (bot && bot.stopPolling) {
    bot.stopPolling();
  }
  process.exit(0);
});

process.on("SIGTERM", () => {
  console.log("\n\n👋 Shutting down bot...");
  if (bot && bot.stopPolling) {
    bot.stopPolling();
  }
  process.exit(0);
});
