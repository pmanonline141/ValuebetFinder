// discover-setka-api.js
// Run this ONCE locally to find Setka Cup's real API endpoint.
// It opens the site in a real browser and logs every network request
// that returns match/player data, so we can build the real scraper.

import puppeteer from "puppeteer";

async function discover() {
  console.log(
    "🔍 Launching browser to inspect Setka Cup's real API calls...\n",
  );

  const browser = await puppeteer.launch({
    headless: false, // visible so you can see it load
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  const page = await browser.newPage();
  await page.setUserAgent(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  );

  const apiCalls = [];

  page.on("response", async (response) => {
    const url = response.url();
    const status = response.status();
    const contentType = response.headers()["content-type"] || "";

    // We only care about JSON/XHR responses, not images/css/fonts
    if (
      contentType.includes("application/json") ||
      contentType.includes("text/javascript")
    ) {
      try {
        const body = await response.text();
        if (
          body.length > 50 &&
          (body.includes("player") ||
            body.includes("match") ||
            body.includes("rating"))
        ) {
          apiCalls.push({ url, status, sample: body.substring(0, 300) });
          console.log(`✅ FOUND: ${status} ${url}`);
          console.log(`   Sample: ${body.substring(0, 150)}...\n`);
        }
      } catch (_) {}
    }
  });

  console.log("📡 Loading tabletennis.setkacup.com (main schedule page)...");
  await page.goto("https://tabletennis.setkacup.com/", {
    waitUntil: "networkidle2",
    timeout: 30000,
  });

  await new Promise((r) => setTimeout(r, 8000)); // let SPA finish loading

  console.log("\n📡 Now loading /participants page...");
  await page.goto("https://tabletennis.setkacup.com/participants", {
    waitUntil: "networkidle2",
    timeout: 30000,
  });

  await new Promise((r) => setTimeout(r, 8000));

  console.log("\n\n════════════════════════════════════════");
  console.log(`SUMMARY: Found ${apiCalls.length} relevant API calls`);
  console.log("════════════════════════════════════════\n");

  apiCalls.forEach((c, i) => {
    console.log(`${i + 1}. ${c.status} ${c.url}`);
  });

  console.log("\n\n👉 Copy the URLs above and paste them back to Claude.");
  console.log(
    "   Browser will stay open for 30s so you can inspect Network tab manually too.\n",
  );

  await new Promise((r) => setTimeout(r, 30000));
  await browser.close();
}

discover().catch(console.error);
