// services/football-alerts.js
// Telegram messages built ONLY from the pick's own computed fields.
// No hardcoded form, H2H, drivers or performance numbers anywhere in this file.

import axios from "axios";
import dotenv from "dotenv";

dotenv.config();

const TIMEZONE = process.env.BOT_TIMEZONE || "Africa/Lagos";

export const escapeHtml = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** e.g. "Sat, 14 Nov, 22:30 (WAT)". The zone label always matches the time shown. */
export function formatKickoff(iso, tz = TIMEZONE) {
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(d);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  const zone =
    new Intl.DateTimeFormat("en-GB", { timeZone: tz, timeZoneName: "short" })
      .formatToParts(d)
      .find((p) => p.type === "timeZoneName")?.value || tz;
  return `${day}, ${time} (${zone})`;
}

const pct = (x, digits = 1) => `${(x * 100).toFixed(digits)}%`;
const dirIcon = { for: "➕", against: "⚠️", neutral: "•" };
const tierIcon = { LOW: "⚪", MEDIUM: "🟡", HIGH: "🟠", ELITE: "🔴" };

export function buildPickMessage(pick) {
  const e = escapeHtml;
  const lines = [];
  lines.push(`⚽ <b>${e(pick.match_name)}</b>`);
  lines.push(`⏰ ${e(formatKickoff(pick.kickoff_at))} · 🏆 ${e(pick.league_name)}`);
  if (pick.hours_to_kickoff != null) lines.push(`🕒 Kickoff in ${pick.hours_to_kickoff}h`);
  lines.push("");
  lines.push(`🎯 <b>Model P(NO 3-in-a-row): ${pct(pick.calibrated_prob_no)}</b> (streak risk ${pct(1 - pick.calibrated_prob_no)})`);
  lines.push(`📊 Fair odds: ${pick.fair_odds}`);
  lines.push(`📈 League baseline: ${pct(pick.base_pno)} (this match ${pick.lift >= 0 ? "+" : ""}${(pick.lift * 100).toFixed(1)} pts)`);
  if (pick.anchored) {
    lines.push(`🏦 Market Under 2.5: ${pct(pick.market.under25_floor)} → implies ${pick.market_total.toFixed(2)} goals (model alone: ${pick.model_total.toFixed(2)})`);
    lines.push(`⚙️ Goals used (anchored to market): ${pick.xg.home.toFixed(2)} – ${pick.xg.away.toFixed(2)}`);
    lines.push(`📉 Model alone said ${pct(pick.pno_model_only)}`);
  } else {
    lines.push("🏦 Market odds: not available (model only, not eligible as a pick)");
    lines.push(`⚙️ Expected goals (model only): ${pick.xg.home.toFixed(2)} – ${pick.xg.away.toFixed(2)}`);
  }
  lines.push("");
  lines.push("📝 <b>Drivers</b>");
  for (const d of pick.drivers) lines.push(`${dirIcon[d.dir] || "•"} ${e(d.text)}`);
  lines.push("");
  lines.push("🔥 <b>Form (last 5)</b>");
  lines.push(`${e(pick.home_team)}: ${pick.form_home}`);
  lines.push(`${e(pick.away_team)}: ${pick.form_away}`);
  lines.push(`⚔️ ${e(pick.h2h_text)}`);
  const rd = pick.rest_days;
  if (rd && rd.home != null && rd.away != null) lines.push(`😴 Rest: ${rd.home}d / ${rd.away}d`);
  lines.push("");
  lines.push(`${tierIcon[pick.confidence] || "⚪"} <b>${pick.confidence}</b> ${"⭐".repeat(pick.stars)} · score ${pick.composite_score}/100`);
  lines.push(`🧮 Built from ${pick.data_games}+ finished matches per team · ID ${e(pick.fixture_id)}`);
  lines.push("ℹ️ Model estimate, not a guarantee. Goal order is modelled, not observed.");
  return lines.join("\n");
}

export function buildReportMessage(s) {
  const e = escapeHtml;
  const lines = [];
  lines.push("📊 <b>Football daily report</b>");
  lines.push(`📅 ${e(new Date().toISOString().slice(0, 10))} · window used: ${s.windowHoursUsed}h`);
  lines.push(`⏱️ Runtime: ${s.runtime}s`);
  lines.push("");
  lines.push(`• Fixtures found: ${s.fixturesFound}`);
  lines.push(`• Scored from real history: ${s.scored}`);
  lines.push(`• Skipped (not enough history): ${s.skipped}`);
  lines.push(`• Picks selected: ${s.picksSelected}`);
  lines.push(s.dryRun ? "• Sent to Telegram: 0 (dry run)" : `• Sent to Telegram: ${s.alertsSent}`);
  if (s.skipReasons?.length) {
    lines.push("");
    lines.push("Top skip reasons:");
    for (const [reason, n] of s.skipReasons.slice(0, 3)) lines.push(`  – ${e(reason)} (${n})`);
  }
  lines.push("");
  if (s.live && s.live.graded > 0) {
    lines.push(
      `📈 Live record: graded ${s.live.graded} of ${s.live.total} picks, hit rate ${pct(s.live.hit, 1)}` +
        (s.live.brier != null ? `, Brier ${s.live.brier.toFixed(3)}` : "")
    );
  } else {
    lines.push("📈 Live record: no graded picks yet");
  }
  if (s.topPick) {
    lines.push(`🏆 Top pick: ${e(s.topPick.match_name)} (${pct(s.topPick.calibrated_prob_no)} · ${s.topPick.confidence})`);
  } else {
    lines.push("🏆 No pick cleared the thresholds today.");
  }
  return lines.join("\n");
}

function telegramCredentials() {
  const token = process.env.TELEGRAM_BOT_TOKEN || process.env.TT_BOT_TOKEN || process.env.BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID || process.env.TT_CHAT_ID || process.env.CHAT_ID;
  return { token, chatId };
}

export async function sendTelegram(text, dryRun = false) {
  if (dryRun) {
    console.log("\n--- [TELEGRAM PREVIEW] ---");
    console.log(text.replace(/<\/?b>/g, ""));
    console.log("--------------------------");
    return { sent: false };
  }
  const { token, chatId } = telegramCredentials();
  if (!token || !chatId) {
    throw new Error("Telegram token or chat id missing (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID in .env).");
  }
  try {
    await axios.post(
      `https://api.telegram.org/bot${token}/sendMessage`,
      { chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true },
      { timeout: 15000 }
    );
    return { sent: true };
  } catch (err) {
    // Never include err.config (it contains the bot token in the URL).
    throw new Error(`Telegram send failed: ${err.response?.data?.description || err.message}`);
  }
}

export const sendPickAlert = (pick, dryRun) => sendTelegram(buildPickMessage(pick), dryRun);
export const sendDailyReport = (summary, dryRun) => sendTelegram(buildReportMessage(summary), dryRun);