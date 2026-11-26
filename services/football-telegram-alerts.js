// services/football-telegram-alerts.js
import TelegramBot from "node-telegram-bot-api";
import dotenv from "dotenv";

dotenv.config();

const token =
  process.env.TELEGRAM_BOT_TOKEN ||
  process.env.BOT_TOKEN ||
  process.env.TT_BOT_TOKEN;

const chatId =
  process.env.TELEGRAM_CHAT_ID ||
  process.env.CHAT_ID ||
  process.env.TT_CHAT_ID;

let bot = null;
function getBot() {
  if (!bot && token) {
    bot = new TelegramBot(token, { polling: false });
  }
  return bot;
}

function confEmoji(level) {
  return level === "ELITE"  ? "🟣" :
         level === "HIGH"   ? "🔵" :
         level === "MEDIUM" ? "🟡" : "⚪";
}

function stars(n) {
  return "⭐".repeat(n || 1);
}

function formBar(lastN) {
  if (!lastN || lastN.length === 0) return "—";
  return lastN.map((r) => (r === 1 ? "✅" : "❌")).join("");
}

function formatTime(isoStr) {
  if (!isoStr) return "Unknown";
  try {
    const d = new Date(isoStr);
    d.setHours(d.getHours() + 2); // UTC+2 European time
    const h = String(d.getHours()).padStart(2, "0");
    const m = String(d.getMinutes()).padStart(2, "0");
    return `${h}:${m}`;
  } catch (_) {
    return isoStr;
  }
}

/**
 * Sends a single pick alert to Telegram.
 */
export async function sendFootballPickAlert(pick, isDryRun = false) {
  const timeStr = formatTime(pick.kickoff_at);
  const probNoPct = (pick.calibrated_prob_no * 100).toFixed(1);
  const probYesPct = (pick.prob_yes * 100).toFixed(1);

  // Market odds and cross check lines
  let marketLine = "ℹ️ *Market Odds:* Not available (fair model odds shown)";
  if (pick.market && pick.market.has_odds) {
    const underFloor = pick.market.under25_floor ? `${(pick.market.under25_floor * 100).toFixed(1)}%` : "N/A";
    const disagreementTag = pick.market.under25_disagreement ? " ⚠️ (Model below floor)" : "";
    if (pick.market.is_value_bet) {
      marketLine = `💰 *Value Bet:* ${pick.market.market_odds_no} (Edge: +${pick.market.edge_pct}% · EV: +${pick.market.ev_pct}%)`;
    } else {
      marketLine = `📊 *Market Under 2.5 Floor:* ${underFloor}${disagreementTag}`;
    }
  }

  // Driver lines
  const driverLines = (pick.drivers || []).map((d) => `   • ${d.text}`);

  const message = [
    `⚽ *${pick.match_name}*`,
    `⏰ ${timeStr} (UTC+2) · 🏆 ${pick.league_name}`,
    ``,
    `🎯 *NO 3-In-A-Row Prob:* *${probNoPct}%* (Streak Risk: ${probYesPct}%)`,
    `📊 *Fair Decimal Odds:* *${pick.fair_odds}*`,
    marketLine,
    ``,
    `📝 *Key Drivers:*`,
    ...driverLines,
    ``,
    `🔥 *Form (L5):*`,
    `   ${pick.home_team}: ${formBar(pick.form_home)}`,
    `   ${pick.away_team}: ${formBar(pick.form_away)}`,
    `⚔️ ${pick.h2h_summary || "H2H: Balanced recent history"}`,
    ``,
    `${confEmoji(pick.confidence)} *Confidence:* ${pick.confidence} ${stars(pick.stars)}`,
    `📐 *Score:* ${pick.composite_score}/100`,
  ].join("\n");

  if (isDryRun || !token || !chatId) {
    console.log(`\n--- [TELEGRAM PREVIEW] ---\n${message}\n--------------------------\n`);
    return true;
  }

  try {
    const b = getBot();
    await b.sendMessage(chatId, message, { parse_mode: "Markdown" });
    console.log(`[Football-Alerts] ✅ Sent pick alert: ${pick.match_name} (${pick.composite_score}/100)`);
    return true;
  } catch (err) {
    console.error(`[Football-Alerts] ❌ Failed to send alert: ${err.message}`);
    return false;
  }
}

/**
 * Sends daily scan summary report.
 */
export async function sendFootballDailyReport(stats, isDryRun = false) {
  const message = [
    `📊 *Football Daily Report*`,
    ``,
    `📅 ${new Date().toLocaleDateString()} (24-Hour Window)`,
    `⏱️ Runtime: ${stats.runtime || "N/A"}s`,
    ``,
    `📈 *Summary:*`,
    `• Matches Evaluated: ${stats.totalMatches || 0}`,
    `• Qualified Picks Found: ${stats.qualifiedPicks || 0}`,
    `• Top Alerts Sent: ${stats.alertsSent || 0}`,
    `• Running Live Hit Rate: ${stats.runningHitRate ? (stats.runningHitRate * 100).toFixed(1) + "%" : "Collecting data"}`,
    `• Rolling Brier Score: ${stats.rollingBrier || "N/A"}`,
    ``,
    stats.topPick
      ? `🏆 Top Pick: *${stats.topPick.match_name}* (${(stats.topPick.calibrated_prob_no * 100).toFixed(1)}% · Score ${stats.topPick.composite_score}/100)`
      : `ℹ️ No matches cleared minimum quality threshold today.`,
  ].join("\n");

  if (isDryRun || !token || !chatId) {
    console.log(`\n--- [DAILY REPORT PREVIEW] ---\n${message}\n------------------------------\n`);
    return true;
  }

  try {
    const b = getBot();
    await b.sendMessage(chatId, message, { parse_mode: "Markdown" });
    console.log("[Football-Alerts] ✅ Daily report sent.");
    return true;
  } catch (err) {
    console.error(`[Football-Alerts] ❌ Failed to send daily report: ${err.message}`);
    return false;
  }
}

/**
 * High-priority auto-suppression alert if live performance degrades.
 */
export async function sendAutoSuppressionAlert(brierScore, reason, isDryRun = false) {
  const message = [
    `🚨 *MODEL AUTO-SUPPRESSION ACTIVATED*`,
    ``,
    `⚠️ The football prediction model has exceeded safety drift limits:`,
    `• Current Rolling Brier: *${brierScore.toFixed(4)}* (Threshold: 0.2200)`,
    `• Reason: ${reason}`,
    ``,
    `🛑 *Action:* Automated Telegram pick alerts are temporarily paused until audit or retraining completes.`,
  ].join("\n");

  if (isDryRun || !token || !chatId) {
    console.warn(`\n[AUTO-SUPPRESSION ALERT]\n${message}\n`);
    return true;
  }

  try {
    const b = getBot();
    await b.sendMessage(chatId, message, { parse_mode: "Markdown" });
    return true;
  } catch (err) {
    return false;
  }
}

export default { sendFootballPickAlert, sendFootballDailyReport, sendAutoSuppressionAlert };
