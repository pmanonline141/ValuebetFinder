 // table-tennis/services/telegramAlerts.js  [UPGRADED v2]
// New in O/U alert: H2H record, recent form streaks, composite score

import TelegramBot from "node-telegram-bot-api";
import dotenv from "dotenv";

dotenv.config();

const token =
  process.env.TT_BOT_TOKEN ||
  process.env.BOT_TOKEN     ||
  process.env.TELEGRAM_BOT_TOKEN;

const chatId =
  process.env.TT_CHAT_ID   ||
  process.env.CHAT_ID       ||
  process.env.TELEGRAM_CHAT_ID;

let bot = null;
function getBot() {
  if (!bot) bot = new TelegramBot(token, { polling: false });
  return bot;
}

// ── Confidence colour ──────────────────────────────────────────────────────
function confEmoji(level) {
  return level === "ELITE"  ? "🟣" :
         level === "HIGH"   ? "🔵" :
         level === "MEDIUM" ? "🟡" : "⚪";
}

// ── Star string ───────────────────────────────────────────────────────────
function stars(n) {
  return "⭐".repeat(n || 1);
}

// ── Form mini bar (last 5: W/L) ────────────────────────────────────────────
function formBar(lastN) {
  if (!lastN || lastN.length === 0) return "—";
  return lastN.map((r) => (r === 1 ? "✅" : "❌")).join("");
}

// ── Send Over/Under prediction alert ─────────────────────────────────────────
export async function sendOverUnderAlert(prediction) {
  try {
    const b   = getBot();
    const p   = prediction;
    const timeStr = p.displayTime || p.scheduledAt || "Unknown";

    // Form lines
    const formLineA = p.formA
      ? `${p.playerA}: ${formBar(p.formA.lastN)} ${p.formA.label}`
      : null;
    const formLineB = p.formB
      ? `${p.playerB}: ${formBar(p.formB.lastN)} ${p.formB.label}`
      : null;

    // H2H line
    const h2hLine = p.h2h && p.h2h.total >= 3
      ? `H2H (last ${p.h2h.total}): ${p.h2h.winsA}-${p.h2h.winsB} favour ${p.h2h.winsA >= p.h2h.winsB ? p.playerA : p.playerB}`
      : null;

    // Winner line
    const winnerLine = p.winner?.line || null;

    // Winner component breakdown (only show if not TOSS-UP)
    const showComponents = p.winner && p.winner.confidence !== "TOSS-UP";
    const componentLine = showComponents
      ? `   _(Elo ${p.winner.components.elo}% · Form ${p.winner.components.form}% · H2H ${p.winner.components.h2h}%)_`
      : null;

    const message = [
      `🏓 *${p.playerA} vs ${p.playerB}*`,
      `⏰ ${timeStr} (UTC+2)`,
      `🏆 ${p.tournament || "Setka Cup"}`,
      ``,
      // ── WINNER PREDICTION (most prominent section) ──
      ...(winnerLine    ? [winnerLine]      : []),
      ...(componentLine ? [componentLine]   : []),
      ``,
      // ── STATS ──
      `📊 *Elo:* ${p.ratingA} vs ${p.ratingB} (gap: ${p.eloDiff})`,
      `📈 *Win Rates:* ${p.winRateA}% vs ${p.winRateB}%`,
      `📊 *Games:* ${p.gamesA || 0} vs ${p.gamesB || 0}`,
      ``,
      // ── FORM & H2H ──
      ...(formLineA ? [`🔥 *Form:*`]      : []),
      ...(formLineA ? [`   ${formLineA}`] : []),
      ...(formLineB ? [`   ${formLineB}`] : []),
      ...(h2hLine   ? [`⚔️ ${h2hLine}`]  : []),
      ``,
      // ── BETTING SIGNALS ──
      `🎯 *Sets (3.5):* ${p.sets.recommendation} (${p.sets.probOver}% OVER)`,
      `🎯 *Points (74.5):* ${p.points.recommendation}`,
      ``,
      `📝 ${p.narrative}`,
      `${confEmoji(p.confidence)} *Confidence:* ${p.confidence} ${stars(p.stars)}`,
      `📐 *Score:* ${p.compositeScore}/100`,
    ]
      .filter((l) => l !== undefined)
      .join("\n");

    await b.sendMessage(chatId, message, { parse_mode: "Markdown" });
    console.log(
      `[TT-Alerts] ✅ Sent O/U alert: ${p.playerA} vs ${p.playerB} (score: ${p.compositeScore})`,
    );
    return true;
  } catch (err) {
    console.error("[TT-Alerts] ❌ Failed to send O/U alert:", err.message);
    return false;
  }
}

// ── Legacy value bet alert ────────────────────────────────────────────────────
export async function sendValueBetAlert(bet) {
  try {
    const b = getBot();
    if (bet.sets && bet.points) return await sendOverUnderAlert(bet);

    const message = [
      `🎯 *Value Bet Found!*`,
      `🏓 ${bet.playerA} vs ${bet.playerB}`,
      `⏰ ${bet.scheduledAt || "Unknown"}`,
      `📊 Edge: ${bet.edgePercent || 0}%`,
      `📈 Market: ${bet.market || "Unknown"}`,
      `🎯 Selection: ${bet.selection || "Unknown"}`,
    ].join("\n");

    await b.sendMessage(chatId, message, { parse_mode: "Markdown" });
    return true;
  } catch (err) {
    console.error("[TT-Alerts] ❌ Failed to send value bet:", err.message);
    return false;
  }
}

// ── Daily report ──────────────────────────────────────────────────────────────
export async function sendDailyReport(stats) {
  try {
    const b = getBot();

    const message = [
      `📊 *Daily Report*`,
      ``,
      `📅 ${new Date().toLocaleDateString()}`,
      `⏱️ Runtime: ${stats.runtime || "N/A"}s`,
      ``,
      `📈 *Summary:*`,
      `• Matches Analyzed: ${stats.totalMatches  || 0}`,
      `• O/U Signals Found: ${stats.valueBets    || 0}`,
      `• Active Players: ${stats.activePlayers   || 0}`,
      `• Avg Elo: ${stats.avgElo                 || 1650}`,
      ``,
      stats.topMatch
        ? `🏆 Top Pick: ${stats.topMatch} (${stats.topEdge})`
        : `❌ No picks today`,
    ].join("\n");

    await b.sendMessage(chatId, message, { parse_mode: "Markdown" });
    console.log("[TT-Alerts] ✅ Daily report sent");
    return true;
  } catch (err) {
    console.error("[TT-Alerts] ❌ Failed to send daily report:", err.message);
    return false;
  }
}

export default { sendValueBetAlert, sendOverUnderAlert, sendDailyReport };