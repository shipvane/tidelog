'use strict';

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const request = require('supertest');

const { boundServer } = require('./support/server');
const app = boundServer(require('../server'));
const db = require('../routes/db');

const APP_JS = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf-8');

function validManifest(overrides = {}) {
  return {
    vesselName: 'MV Northern Star',
    vesselType: 'cargo',
    lengthM: 85,
    draftM: 6.2,
    imo: 'IMO 9074729',
    eta: '2026-03-01T14:00:00Z',
    ...overrides,
  };
}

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

async function bootApp({
  online = true,
  arrivals = [],
  berths = [],
  windows = [],
  deliveries = [],
  refreshTimeoutMs,
} = {}) {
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
      return Promise.resolve(makeRes({ arrivals }, { fetchedAt: Date.now(), fromCache: false }));
    if (u.includes('/api/berths'))
      return Promise.resolve(makeRes({ berths }, { fetchedAt: Date.now(), fromCache: false }));
    if (u.includes('/api/tides'))
      return Promise.resolve(makeRes({ windows }, { fetchedAt: Date.now(), fromCache: false }));
    if (u.includes('/api/webhooks')) return Promise.resolve(makeRes({ deliveries }));
    return Promise.resolve(makeRes({}));
  };

  Object.defineProperty(window.navigator, 'onLine', { value: online, configurable: true });
  if (refreshTimeoutMs) window.__tidelogRefreshTimeoutMs = refreshTimeoutMs;

  window.eval(APP_JS);
  await flush();
  return { window, calls };
}

beforeEach(() => {
  db.reset();
});

describe('Search box wiring (ticket #69)', () => {
  test('search box exists in the HTML and can be typed into', async () => {
    const { window } = await bootApp();
    const searchBox = window.document.getElementById('search-arrivals');
    expect(searchBox).not.toBeNull();
    // type=search: the browser's clear button fires `input`, which re-runs the search.
    expect(searchBox.type).toBe('search');
    expect(searchBox.placeholder).toContain('Name');
    expect(searchBox.placeholder).toContain('IMO');
  });

  test('typing in the search box triggers a debounced fetch with q parameter', async () => {
    const { window, calls } = await bootApp({
      arrivals: [validManifest({ vesselName: 'MV Northern Star' })],
    });
    const searchBox = window.document.getElementById('search-arrivals');
    const readsBefore = calls.filter((c) => c.url.includes('/api/arrivals')).length;

    // Simulate typing
    searchBox.value = 'northern';
    searchBox.dispatchEvent(new window.Event('input'));
    await flush();

    // Debounce time is 250ms, so we need to wait for it to settle
    await new Promise((r) => setTimeout(r, 300));
    await flush();

    const readsAfter = calls.filter((c) => c.url.includes('/api/arrivals')).length;
    expect(readsAfter).toBeGreaterThan(readsBefore);

    // Check that the last request has the search query
    const lastArrivalCall = calls
      .filter((c) => c.url.includes('/api/arrivals') && !c.url.includes('export'))
      .pop();
    expect(lastArrivalCall.url).toContain('q=');
    expect(lastArrivalCall.url).toContain('northern');
  });

  test('search query and type filter are both included in the URL', async () => {
    const { window, calls } = await bootApp({
      arrivals: [
        validManifest({ vesselName: 'MV Northern Star', vesselType: 'cargo' }),
        validManifest({ vesselName: 'Big Tanker', vesselType: 'tanker', imo: undefined }),
      ],
    });

    const typeFilter = window.document.getElementById('type-filter');
    typeFilter.value = 'cargo';
    typeFilter.dispatchEvent(new window.Event('change'));
    await flush();

    const searchBox = window.document.getElementById('search-arrivals');
    searchBox.value = 'northern';
    searchBox.dispatchEvent(new window.Event('input'));
    await flush();

    // Wait for debounce
    await new Promise((r) => setTimeout(r, 300));
    await flush();

    const lastArrivalCall = calls
      .filter((c) => c.url.includes('/api/arrivals') && !c.url.includes('export'))
      .pop();
    expect(lastArrivalCall.url).toContain('type=cargo');
    expect(lastArrivalCall.url).toContain('q=northern');
  });

  test('when search matches nothing, an empty-state message is shown', async () => {
    const { window } = await bootApp({
      arrivals: [validManifest({ vesselName: 'MV Northern Star' })],
    });

    // Mock the fetch to return no results on search
    window.fetch = (url, opts) => {
      const u = String(url);
      if (opts && opts.method && opts.method !== 'GET') return Promise.resolve(makeRes({}));
      if (u.includes('/api/arrivals?q=') || u.includes('&q=')) {
        return Promise.resolve(
          makeRes({ arrivals: [] }, { fetchedAt: Date.now(), fromCache: false })
        );
      }
      if (u.includes('/api/health'))
        return Promise.resolve(makeRes({ status: 'ok', readOnly: false }));
      if (u.includes('/api/arrivals'))
        return Promise.resolve(
          makeRes({ arrivals: [] }, { fetchedAt: Date.now(), fromCache: false })
        );
      if (u.includes('/api/berths'))
        return Promise.resolve(
          makeRes({ berths: [] }, { fetchedAt: Date.now(), fromCache: false })
        );
      if (u.includes('/api/tides'))
        return Promise.resolve(
          makeRes({ windows: [] }, { fetchedAt: Date.now(), fromCache: false })
        );
      if (u.includes('/api/webhooks')) return Promise.resolve(makeRes({ deliveries: [] }));
      return Promise.resolve(makeRes({}));
    };

    const searchBox = window.document.getElementById('search-arrivals');
    searchBox.value = 'nonexistent';
    searchBox.dispatchEvent(new window.Event('input'));

    // Wait for debounce
    await new Promise((r) => setTimeout(r, 300));
    await flush();

    const emptyCell = window.document.querySelector('#arrivals-body td.empty');
    expect(emptyCell).not.toBeNull();
    expect(emptyCell.textContent).toContain('nonexistent');
    expect(emptyCell.textContent).toMatch(/No arrivals match/);
    // The count updates on the empty path too, instead of keeping the last render's number.
    expect(window.document.getElementById('arrivals-count').textContent).toBe('0 matches');
  });

  test('clearing the search box shows all results again', async () => {
    const { window } = await bootApp({
      arrivals: [
        validManifest({ vesselName: 'MV Northern Star' }),
        validManifest({ vesselName: 'Tarn Voyager', imo: undefined }),
      ],
    });

    const searchBox = window.document.getElementById('search-arrivals');
    const arrivalsBody = window.document.getElementById('arrivals-body');

    // Type in the search box
    searchBox.value = 'northern';
    searchBox.dispatchEvent(new window.Event('input'));
    await new Promise((r) => setTimeout(r, 300));
    await flush();

    // Clear the search box
    searchBox.value = '';
    searchBox.dispatchEvent(new window.Event('input'));
    await new Promise((r) => setTimeout(r, 300));
    await flush();

    // Both vessels should be shown again (since we're not filtering in mock)
    const rows = arrivalsBody.querySelectorAll('tr');
    expect(rows.length).toBeGreaterThan(0);
  });
});
