// run-and-exit.js
// Fly.io cron machines need the process to exit cleanly after the job finishes.
// This wrapper runs the main predictor and ensures process.exit() is called,
// so Fly knows the machine run is complete and can stop billing.

import "./index-predict.js";

// index-predict.js calls pool.end() and exits naturally via main().catch()
// but we add a hard timeout safety net in case something hangs
setTimeout(
  () => {
    console.log("[Runner] ⏰ Hard timeout reached — forcing exit");
    process.exit(0);
  },
  10 * 60 * 1000,
); // 10 minute max runtime safety net
