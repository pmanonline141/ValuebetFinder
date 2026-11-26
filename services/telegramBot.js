// services/telegramAlerts.js
import TelegramBot from "node-telegram-bot-api";
import dotenv from "dotenv";

dotenv.config();

const token =
  process.env.TT_BOT_TOKEN ||
  process.env.BOT_TOKEN ||
  process.env.TELEGRAM_BOT_TOKEN;
const chatId =
  process.env.TT_CHAT_ID || process.env.CHAT_ID || process.env.TELEGRAM_CHAT_ID;

let bot = null;

function getBot() {
  if (!bot) {
    bot = new TelegramBot(token, { polling: false });
  }
  return bot;
}

// ── Send O/U Prediction Alert ────────────────────────────────────────────────
export async function sendOverUnderAlert(prediction) {
  try {
    const bot = getBot();

    const timeStr =
      prediction.displayTime || prediction.scheduledAt || "Unknown";
    const starEmoji = "⭐".repeat(prediction.stars || 1);
    const confidenceStars =
      prediction.confidence === "HIGH"
        ? "🔵🔵🔵"
        : prediction.confidence === "MEDIUM"
          ? "🔵🔵"
          : "🔵";

    const message = `
🏓 *${prediction.playerA} vs ${prediction.playerB}*
⏰ ${timeStr} (UTC+2)
🏆 ${prediction.tournament || "Setka Cup"}

📊 *Elo:* ${prediction.ratingA} vs ${prediction.ratingB} (gap: ${prediction.eloDiff})
📈 *Win Rates:* ${prediction.winRateA}% vs ${prediction.winRateB}%
📊 *Games:* ${prediction.gamesA || 0} vs ${prediction.gamesB || 0}

🎯 *Sets (3.5):* ${prediction.sets.recommendation} (${prediction.sets.probOver}% OVER)
🎯 *Points (74.5):* ${prediction.points.recommendation}

📝 ${prediction.narrative}
🔵 *Confidence:* ${prediction.confidence} ${confidenceStars}
⭐ *Rating:* ${starEmoji} (${prediction.compositeScore}/100)

✅ *Recommended:* ${prediction.sets.recommendation} at ~${prediction.sets.estOddsOver || 1.75}
`;

    await bot.sendMessage(chatId, message, { parse_mode: "Markdown" });
    console.log(
      `[TT-Alerts] ✅ Sent: ${prediction.playerA} vs ${prediction.playerB} (${prediction.compositeScore}/100)`,
    );
    return true;
  } catch (err) {
    console.error("[TT-Alerts] ❌ Failed:", err.message);
    return false;
  }
}

// ── Legacy value bet alert (kept for compatibility) ──────────────────────────
export async function sendValueBetAlert(bet) {
  try {
    const bot = getBot();

    // If it has O/U fields, use the O/U formatter
    if (bet.sets && bet.points) {
      return await sendOverUnderAlert(bet);
    }

    const message = `
🎯 *Value Bet Found!*
🏓 ${bet.playerA} vs ${bet.playerB}
⏰ ${bet.scheduledAt || "Unknown"}
📊 Edge: ${bet.edgePercent || 0}%
📈 Market: ${bet.market || "Unknown"}
🎯 Selection: ${bet.selection || "Unknown"}
`;

    await bot.sendMessage(chatId, message, { parse_mode: "Markdown" });
    console.log(`[TT-Alerts] ✅ Sent value bet alert`);
    return true;
  } catch (err) {
    console.error("[TT-Alerts] ❌ Failed:", err.message);
    return false;
  }
}

// ── Send Daily Report ─────────────────────────────────────────────────────────
export async function sendDailyReport(stats) {
  try {
    const bot = getBot();

    const message = `
📊 *Daily Report*

📅 ${new Date().toLocaleDateString()}
⏱️ Runtime: ${stats.runtime || "N/A"}s

📈 *Summary:*
• Matches Analyzed: ${stats.totalMatches || 0}
• O/U Signals Found: ${stats.valueBets || 0}
• Active Players: ${stats.activePlayers || 0}
• Avg Elo: ${stats.avgElo || 1650}

${stats.topMatch ? `🏆 Top Pick: ${stats.topMatch}\n⭐ Rating: ${stats.topEdge}` : "❌ No picks today"}
`;

    await bot.sendMessage(chatId, message, { parse_mode: "Markdown" });
    console.log("[TT-Alerts] ✅ Daily report sent");
    return true;
  } catch (err) {
    console.error("[TT-Alerts] ❌ Failed to send daily report:", err.message);
    return false;
  }
}

export default { sendValueBetAlert, sendOverUnderAlert, sendDailyReport };
