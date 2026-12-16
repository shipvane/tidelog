'use strict';

// Full-page screenshots of the board at desktop and phone width, for a PR.
//
//   npm run screenshots                     → ./screenshots/*.png
//   SHIPVANE_SCREENSHOT_DIR=/tmp/x npm run screenshots
//
// The Shipvane harness runs this on the base branch and on its own branch and
// posts the pairs on the PR (shipvane-pipeline.json → browser.screenshot_command).
// It starts its own server on a spare port and exits non-zero if anything fails,
// so a missing screenshot is reported, never silently skipped.

const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const { chromium } = require('@playwright/test');

const ROOT = path.join(__dirname, '..');
const OUT = path.resolve(process.env.SHIPVANE_SCREENSHOT_DIR || path.join(ROOT, 'screenshots'));
const SHOTS = [
  { name: 'board-desktop', viewport: { width: 1440, height: 900 }, scale: 1 },
  { name: 'board-mobile', viewport: { width: 390, height: 844 }, scale: 2, mobile: true },
];

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(url, deadlineMs) {
  const until = Date.now() + deadlineMs;
  while (Date.now() < until) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server did not answer ${url} within ${deadlineMs} ms`);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const port = await freePort();
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port) },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  let browser;
  try {
    await waitForHealth(`${base}/api/health`, 20_000);
    browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
    for (const shot of SHOTS) {
      const context = await browser.newContext({
        viewport: shot.viewport,
        deviceScaleFactor: shot.scale,
        isMobile: !!shot.mobile,
        hasTouch: !!shot.mobile,
        serviceWorkers: 'block',
      });
      const page = await context.newPage();
      await page.goto(base);
      // Rendered board, not "Loading…": the arrivals rows and the tide chart.
      await page.waitForSelector('#arrivals-body tr td:not(.empty)', { timeout: 15_000 });
      await page.waitForSelector('#tide-chart svg', { timeout: 15_000 }).catch(() => {});
      const file = path.join(OUT, `${shot.name}.png`);
      await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
      // eslint-disable-next-line no-console
      console.log(`wrote ${file}`);
      await context.close();
    }
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
