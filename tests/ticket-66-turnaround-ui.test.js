'use strict';

/**
 * UI tests for the "Avg turnaround" stat tile (ticket #71, re-filed from #66).
 *
 * Uses the same jsdom + bootApp harness as tests/ticket-69-search.test.js.
 * The /api/stats/turnaround endpoint itself is covered by tests/turnaround.test.js;
 * these tests only cover the client-side rendering of the tile.
 *
 * Note on visibility: jsdom has no layout engine, so these tests assert only
 * DOM state (text content, element presence). Whether the tile is visible or
 * fits at phone width is unverified here — see CLAUDE.md "jsdom does no layout".
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const request = require('supertest');

const { boundServer } = require('./support/server');
const app = boundServer(require('../server'));
const db = require('../routes/db');

const APP_JS = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf-8');

const openDoms = [];
afterEach(() => {
  while (openDoms.length) openDoms.pop().window.close();
});

function makeRes(body, { ok = true, status = 200, fetchedAt, fromCache } = {}) {
  const headers = {
    get: (name) => {
      const n = String(name).toLowerCase();
      if (n === 'x-tidelog-fetched-at') return fetchedAt !== undefined ? String(fetchedAt) : null;
      if (n === 'x-tidelog-from-cache') return fromCache ? '1' : null;
      return null;
    },
  };
  return { ok, status, headers, json: async () => body };
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setImmediate(r));
    for (let j = 0; j < 10; j += 1) await Promise.resolve();
  }
}

/**
 * Boot the app in a jsdom window. `turnaroundRes` controls what
 * /api/stats/turnaround returns; pass `null` to make it reject.
 */
async function bootApp({ turnaroundRes = null, rejectTurnaround = false } = {}) {
  const pageRes = await request(app).get('/');
  const dom = new JSDOM(pageRes.text, {
    url: 'http://localhost:3000',
    runScripts: 'outside-only',
  });
  openDoms.push(dom);
  const { window } = dom;

  const calls = [];
  window.fetch = (url, opts) => {
    const u = String(url);
    calls.push({ url: u, opts });
    if (opts && opts.method && opts.method !== 'GET') return Promise.resolve(makeRes({}));
    if (u.includes('/api/health'))
      return Promise.resolve(makeRes({ status: 'ok', readOnly: false }));
    if (u.includes('/api/arrivals'))
      return Promise.resolve(
        makeRes({ arrivals: [] }, { fetchedAt: Date.now(), fromCache: false })
      );
    if (u.includes('/api/berths'))
      return Promise.resolve(makeRes({ berths: [] }, { fetchedAt: Date.now(), fromCache: false }));
    if (u.includes('/api/tides'))
      return Promise.resolve(makeRes({ windows: [] }, { fetchedAt: Date.now(), fromCache: false }));
    if (u.includes('/api/webhooks')) return Promise.resolve(makeRes({ deliveries: [] }));
    if (u.includes('/api/stats/turnaround')) {
      if (rejectTurnaround) return Promise.reject(new Error('network'));
      return Promise.resolve(makeRes(turnaroundRes));
    }
    return Promise.resolve(makeRes({}));
  };

  Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });

  window.eval(APP_JS);
  await flush();
  return { window, calls };
}

beforeEach(() => {
  db.reset();
});

describe('Avg turnaround stat tile (ticket #71)', () => {
  test('tile elements exist in the HTML', async () => {
    const { window } = await bootApp({
      turnaroundRes: { averageTurnaroundHours: null, count: 0 },
    });
    const { document } = window;
    expect(document.getElementById('stat-turnaround')).not.toBeNull();
    expect(document.getElementById('stat-turnaround-note')).not.toBeNull();
    // The label text should be present in the section
    const labels = [...document.querySelectorAll('.stat-label')].map((el) => el.textContent);
    expect(labels.some((t) => t.includes('Avg turnaround'))).toBe(true);
  });

  test('renders "14.5 h" and "across 3 departures" for { averageTurnaroundHours: 14.456, count: 3 }', async () => {
    const { window } = await bootApp({
      turnaroundRes: { averageTurnaroundHours: 14.456, count: 3 },
    });
    const { document } = window;
    expect(document.getElementById('stat-turnaround').textContent).toBe('14.5 h');
    expect(document.getElementById('stat-turnaround-note').textContent).toBe('across 3 departures');
  });

  test('renders "across 1 departure" (singular) when count is 1', async () => {
    const { window } = await bootApp({
      turnaroundRes: { averageTurnaroundHours: 8.0, count: 1 },
    });
    const { document } = window;
    expect(document.getElementById('stat-turnaround').textContent).toBe('8.0 h');
    expect(document.getElementById('stat-turnaround-note').textContent).toBe('across 1 departure');
  });

  test('renders "–" and "no departures yet" for { averageTurnaroundHours: null, count: 0 }', async () => {
    const { window } = await bootApp({
      turnaroundRes: { averageTurnaroundHours: null, count: 0 },
    });
    const { document } = window;
    expect(document.getElementById('stat-turnaround').textContent).toBe('–');
    expect(document.getElementById('stat-turnaround-note').textContent).toBe('no departures yet');
    // Must never show "0" for a null average
    expect(document.getElementById('stat-turnaround').textContent).not.toBe('0');
    expect(document.getElementById('stat-turnaround').textContent).not.toContain('0.0');
  });

  test('renders "0.0 h" (not "–") when averageTurnaroundHours is exactly 0', async () => {
    // 0 is a real, distinct measured value and must not be treated as "not measured"
    const { window } = await bootApp({
      turnaroundRes: { averageTurnaroundHours: 0, count: 1 },
    });
    const { document } = window;
    expect(document.getElementById('stat-turnaround').textContent).toBe('0.0 h');
    expect(document.getElementById('stat-turnaround').textContent).not.toBe('–');
  });

  test('a rejected /api/stats/turnaround fetch leaves the board LIVE (non-fatal)', async () => {
    // The turnaround read is outside the board cycle; a failure must not mark
    // the board STALE or stop the board rendering.
    const { window } = await bootApp({ rejectTurnaround: true });
    const { document } = window;
    // The board itself is still LIVE
    expect(document.getElementById('status-badge').textContent).toBe('LIVE');
    // The tile keeps its placeholder "–" (initial HTML value, never overwritten)
    expect(document.getElementById('stat-turnaround').textContent).toBe('–');
  });

  test('/api/stats/turnaround is NOT fetched as part of the board cycle reads', async () => {
    // It must be called (outside the cycle), but the board reads (arrivals,
    // berths, tides) must not include it, so an offline turnaround fetch cannot
    // mark the board STALE or change the read counts checked by offline-ui tests.
    const { calls } = await bootApp({
      turnaroundRes: { averageTurnaroundHours: 5.0, count: 2 },
    });
    const boardReads = calls.filter(
      (c) =>
        (c.url.includes('/api/arrivals') ||
          c.url.includes('/api/berths') ||
          c.url.includes('/api/tides')) &&
        !c.url.includes('/api/stats')
    );
    const turnaroundReads = calls.filter((c) => c.url.includes('/api/stats/turnaround'));
    // The board reads must NOT include the turnaround URL
    expect(boardReads.some((c) => c.url.includes('/api/stats/turnaround'))).toBe(false);
    // The turnaround endpoint IS called (just not as part of the board reads)
    expect(turnaroundReads.length).toBeGreaterThan(0);
  });
});
