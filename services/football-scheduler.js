// services/football-scheduler.js
/**
 * In-process scheduler for the football prediction bot.
 *
 * Schedule (all UTC, configurable via env):
 *   MORNING_SCAN_HOUR=7   → 07:00 UTC  morning scan (default window = next 24h)
 *   AFTERNOON_SCAN_HOUR=14 → 14:00 UTC  pre-kickoff refresh (tighter window)
 *   GRADING_HOUR=22        → 22:00 UTC  grade finished matches and update stats
 *
 * On Railway, the cron jobs in railway.json fire the one-shot
 * `node index-football.js` command directly, so this module is used
 * only when running the persistent bot-football.js daemon locally or
 * on a container that keeps the process alive.
 *
 * Usage: import { startScheduler } from './services/football-scheduler.js'
 */

import { sendAutoSuppressionAlert } from './football-telegram-alerts.js';

// ─── helpers ────────────────────────────────────────────────────────────────

function nowUTC() {
  return new Date();
}

/**
 * Milliseconds until the next occurrence of a given UTC hour:minute.
 * Always returns a positive value (wraps to tomorrow if the slot already
 * passed today).
 */
function msUntilNext(targetHour, targetMin = 0) {
  const now = nowUTC();
  const next = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      targetHour,
      targetMin,
      0,
      0
    )
  );
  if (next <= now) {
    next.setUTCDate(next.getUTCDate() + 1); // move to tomorrow
  }
  return next - now;
}

/**
 * Schedule a callback to fire daily at `targetHour:targetMin` UTC,
 * starting from the next occurrence.  Returns a cleanup function.
 */
function scheduleDailyAt(targetHour, targetMin, label, cb) {
  let timer;

  function arm() {
    const delay = msUntilNext(targetHour, targetMin);
    const fireAt = new Date(Date.now() + delay).toUTCString();
    console.log(`[scheduler] "${label}" next run: ${fireAt} (in ${Math.round(delay / 60000)} min)`);

    timer = setTimeout(async () => {
      console.log(`[scheduler] ▶ Running "${label}" at ${new Date().toUTCString()}`);
      try {
        await cb();
      } catch (err) {
        console.error(`[scheduler] "${label}" error:`, err.message);
      }
      arm(); // reschedule for tomorrow
    }, delay);

    // Prevent the timeout from keeping the process alive if nothing else is
    if (timer.unref) timer.unref();
  }

  arm();

  return () => clearTimeout(timer);
}

// ─── public API ─────────────────────────────────────────────────────────────

/**
 * Start all scheduled jobs.
 *
 * @param {object} handlers
 * @param {Function} handlers.runMorningScan   - async () => void
 * @param {Function} handlers.runAfternoonScan - async () => void
 * @param {Function} handlers.runGrading       - async () => void
 * @returns {Function} stop – call to cancel all timers
 */
export function startScheduler({ runMorningScan, runAfternoonScan, runGrading }) {
  const morningHour    = parseInt(process.env.MORNING_SCAN_HOUR   ?? '7',  10);
  const afternoonHour  = parseInt(process.env.AFTERNOON_SCAN_HOUR ?? '14', 10);
  const gradingHour    = parseInt(process.env.GRADING_HOUR        ?? '22', 10);

  console.log('[scheduler] Starting football bot scheduler');
  console.log(`[scheduler]   Morning scan  → ${morningHour}:00 UTC`);
  console.log(`[scheduler]   Afternoon scan → ${afternoonHour}:00 UTC`);
  console.log(`[scheduler]   Grading run   → ${gradingHour}:00 UTC`);

  const stopMorning   = scheduleDailyAt(morningHour,   0, 'Morning scan',   runMorningScan);
  const stopAfternoon = scheduleDailyAt(afternoonHour, 0, 'Afternoon scan', runAfternoonScan);
  const stopGrading   = scheduleDailyAt(gradingHour,   0, 'Result grading', runGrading);

  return function stop() {
    stopMorning();
    stopAfternoon();
    stopGrading();
    console.log('[scheduler] All jobs cancelled.');
  };
}

/**
 * Run the scan immediately once and then continue on schedule.
 * Useful when starting the bot daemon – don't wait until 07:00 for the
 * first picks.
 *
 * @param {object} handlers  - same shape as startScheduler
 * @returns {Function} stop
 */
export async function startSchedulerWithImmediateScan(handlers) {
  console.log('[scheduler] Running initial scan immediately…');
  try {
    await handlers.runMorningScan();
  } catch (err) {
    console.error('[scheduler] Initial scan failed:', err.message);
  }
  return startScheduler(handlers);
}

/**
 * Simple interval-based heartbeat — logs a status line every N minutes
 * so you can see the daemon is alive in Railway / PM2 logs.
 *
 * @param {number} intervalMin
 * @returns {Function} stop
 */
export function startHeartbeat(intervalMin = 60) {
  const ms = intervalMin * 60 * 1000;
  const id = setInterval(() => {
    const mem = process.memoryUsage();
    const heapMB = Math.round(mem.heapUsed / 1024 / 1024);
    console.log(
      `[heartbeat] ${new Date().toUTCString()} | heap ${heapMB} MB | uptime ${Math.round(process.uptime() / 60)} min`
    );
  }, ms);
  if (id.unref) id.unref();
  return () => clearInterval(id);
}
