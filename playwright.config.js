'use strict';

// Real-browser tests (SVE-150). Jest + jsdom stays the main suite; this one exists
// for the questions jsdom cannot answer, because jsdom does no layout: is it on
// screen, is it clipped, does the chart have a height. See CLAUDE.md.

const { defineConfig } = require('@playwright/test');

const PORT = Number(process.env.TIDELOG_BROWSER_PORT) || 4173;

module.exports = defineConfig({
  testDir: 'browser-tests',
  testMatch: '**/*.spec.js',
  timeout: 30_000,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    // The service worker caches the shell; a test must see the files on disk.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      // Containers (Docker, Fargate) give /dev/shm 64 MB, which Chromium can
      // exhaust and crash on. Harmless where /dev/shm is large.
      args: ['--disable-dev-shm-usage'],
    },
  },
  projects: [
    { name: 'desktop', use: { browserName: 'chromium', viewport: { width: 1440, height: 900 } } },
    {
      name: 'laptop',
      use: { browserName: 'chromium', viewport: { width: 1100, height: 800 } },
    },
    {
      name: 'mobile',
      use: {
        browserName: 'chromium',
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: {
    command: 'node server.js',
    url: `http://127.0.0.1:${PORT}/api/health`,
    env: { PORT: String(PORT) },
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
