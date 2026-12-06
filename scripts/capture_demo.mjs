/**
 * Automated Cloud Playwright QA, 4x 1440x900 HD Screenshot Capture & Walkthrough Video Recorder for DeltaPulse.
 */
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const URL = process.env.PREVIEW_URL || "http://127.0.0.1:4173/deltapulse-solana/";
const SHOT_DIR = path.resolve("docs/screenshots");
const VID_DIR = path.resolve("tmp/demo_video");
fs.mkdirSync(SHOT_DIR, { recursive: true });
fs.mkdirSync(VID_DIR, { recursive: true });

async function main() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: VID_DIR, size: { width: 1440, height: 900 } },
  });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error" && !msg.text().includes("429")) {
      consoleErrors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => consoleErrors.push(String(err)));

  console.log(`[QA] Opening ${URL} ...`);
  await page.goto(URL, { waitUntil: "networkidle", timeout: 45_000 });
  await page.waitForTimeout(7000);

  await page.screenshot({ path: path.join(SHOT_DIR, "01-perp-binary-desk.png"), fullPage: false });
  console.log("[SHOT] 01-perp-binary-desk.png captured");

  await page.getByRole("button", { name: /2\. LP & dC_t Harvester/i }).click();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: path.join(SHOT_DIR, "02-lp-harvester.png"), fullPage: false });
  console.log("[SHOT] 02-lp-harvester.png captured");

  await page.getByRole("button", { name: /3\. Multi-Outcome Coherence/i }).click();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: path.join(SHOT_DIR, "03-group-coherence.png"), fullPage: false });
  console.log("[SHOT] 03-group-coherence.png captured");

  await page.getByRole("button", { name: /4\. Uniform LVR Proof/i }).click();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: path.join(SHOT_DIR, "04-uniform-lvr-proof.png"), fullPage: false });
  console.log("[SHOT] 04-uniform-lvr-proof.png captured");

  const videoPath = await page.video()?.path();
  await context.close();
  await browser.close();

  console.log(`[QA] Non-429 console errors: ${consoleErrors.length}`);
  if (consoleErrors.length > 0) console.log("CONSOLE_ERRORS:", consoleErrors);
  if (videoPath && fs.existsSync(videoPath)) {
    const dest = path.join(VID_DIR, "deltapulse_demo.webm");
    fs.copyFileSync(videoPath, dest);
    console.log(`[VIDEO] Saved ${dest} (${fs.statSync(dest).size} bytes)`);
  }
}

main().catch((e) => {
  console.error("QA FAILED:", e);
  process.exit(1);
});
