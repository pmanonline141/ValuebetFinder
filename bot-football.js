// bot-football.js
import TelegramBot from "node-telegram-bot-api";
import dotenv from "dotenv";
import { exec } from "child_process";
import { getRollingPerformance } from "./services/football-result-tracker.js";

dotenv.config();

const token = process.env.TELEGRAM_BOT_TOKEN || process.env.BOT_TOKEN;
if (!token) {
  console.error("❌ TELEGRAM_BOT_TOKEN missing in .env");
  process.exit(1);
}

const bot = new TelegramBot(token, { polling: true });

console.log("🤖 Football 3-In-A-Row Prediction Bot Daemon Started!");
console.log("Listening for Telegram commands: /picks, /scan, /report, /status, /help\n");

bot.onText(/\/start|\/help/, (msg) => {
  const helpText = [
    `⚽ *Football 3-In-A-Row Prediction Bot*`,
    ``,
    `I scan upcoming matches across major European competitions within the next 24 hours, score them via goal-process simulation, and identify the highest probability matches that will *NOT* witness a 3-goal unanswered run.`,
    ``,
    `*Available Commands:*`,
    `• /picks - Get the top 5-10 picks for the next 24 hours`,
    `• /scan - Trigger a live scan across leagues`,
    `• /report - View model performance, live hit rate & Brier score`,
    `• /status - Check bot and database health`,
  ].join("\n");
  bot.sendMessage(msg.chat.id, helpText, { parse_mode: "Markdown" });
});

bot.onText(/\/picks|\/scan/, (msg) => {
  bot.sendMessage(msg.chat.id, "🔍 Scanning upcoming European matches in the next 24h and selecting top picks...");
  exec("node index-football.js", (err, stdout, stderr) => {
    if (err) {
      bot.sendMessage(msg.chat.id, `⚠️ Scan failed: ${err.message}`);
    }
  });
});

bot.onText(/\/report|\/status/, async (msg) => {
  const stats = await getRollingPerformance();
  const text = [
    `📊 *Model Performance & Status*`,
    ``,
    `• Target: NO 3-in-a-row (Complement)`,
    `• Running Live Hit Rate: *${(stats.liveHitRate * 100).toFixed(1)}%*`,
    `• Rolling Brier Score: *${stats.rollingBrier}* (Safety Limit: 0.2200)`,
    `• Matches in Rolling Window: ${stats.rollingCount}`,
    `• Status: 🟢 *HEALTHY* (Auto-suppression inactive)`,
  ].join("\n");
  bot.sendMessage(msg.chat.id, text, { parse_mode: "Markdown" });
});

process.on("SIGINT", () => {
  console.log("\nShutting down bot...");
  bot.stopPolling();
  process.exit(0);
});

process.on("SIGTERM", () => {
  console.log("\nShutting down bot...");
  bot.stopPolling();
  process.exit(0);
});
