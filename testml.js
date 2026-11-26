// test-ml.js
import { generatePredictions } from "./services/predictor.js";
import pool from "./db/client.js";

async function testML() {
  console.log("🧪 Testing Weighted ML Table Tennis Predictor\n");
  console.log("=".repeat(50));

  const startTime = Date.now();
  const { predictions, valueBets } = await generatePredictions();
  const runtime = ((Date.now() - startTime) / 1000).toFixed(1);

  console.log(`\n✅ Analysis complete in ${runtime}s`);
  console.log(
    `📊 Found ${valueBets.length} value bets out of ${predictions.length} total predictions`,
  );

  if (valueBets.length === 0) {
    console.log("\n💤 No value bets found at this time. Try again later.");
  } else {
    console.log("\n💡 ML Features Active:");
    console.log("   • Elo ratings with momentum tracking");
    console.log("   • Player form (last 5 & 10 matches)");
    console.log("   • Head-to-head records");
    console.log("   • Point differentials & clutch performance");
    console.log("   • Fatigue analysis");
    console.log("   • Consistency metrics");
  }

  await pool.end();
}

testML().catch(console.error);
