'use strict';

// The SAME file the page loads with a <script> tag (public/tide-chart.js), so
// these tests cover the geometry the browser actually draws, not a copy of it.
const { scale, heightDomain, smoothPath, buildTideChart } = require('../public/tide-chart');
const db = require('../routes/db');
const { safeWindows, requiredTideHeight } = require('../lib/tides');

const START = new Date('2026-03-01T00:00:00Z');
const table = db.buildTideTable(START); // hourly, 49 samples, 48 h
const REQUIRED = requiredTideHeight({ draftM: 7.0, channelDepthM: db.CHANNEL_DEPTH_M });
const windows = safeWindows(table, { draftM: 7.0, channelDepthM: db.CHANNEL_DEPTH_M });

/** Every absolute x,y pair named in an SVG path string. */
function pathPoints(d) {
  const nums = d.match(/-?[\d.]+/g).map(Number);
  const pts = [];
  for (let i = 0; i < nums.length; i += 2) pts.push({ x: nums[i], y: nums[i + 1] });
  return pts;
}

describe('scale', () => {
  test('maps domain ends onto range ends, including an inverted range', () => {
    expect(scale(0, 0, 10, 100, 200)).toBe(100);
    expect(scale(10, 0, 10, 100, 200)).toBe(200);
    expect(scale(10, 0, 10, 200, 100)).toBe(100); // y axis: higher value, smaller y
  });

  test('a zero-width domain lands in the middle instead of dividing by zero', () => {
    expect(scale(5, 5, 5, 0, 100)).toBe(50);
  });
});

describe('heightDomain', () => {
  test('rounds outward to whole metres', () => {
    expect(heightDomain([{ heightM: 0.6 }, { heightM: 4.4 }])).toEqual({ minM: 0, maxM: 5 });
  });

  test('stretches to include the required height, so the line is never off the chart', () => {
    expect(heightDomain([{ heightM: 2.1 }, { heightM: 2.9 }], 5.2)).toEqual({ minM: 2, maxM: 6 });
    expect(heightDomain([{ heightM: 2.1 }, { heightM: 2.9 }], -1.5)).toEqual({
      minM: -2,
      maxM: 3,
    });
  });

  test('a flat tide still gets a non-zero range', () => {
    const d = heightDomain([{ heightM: 3 }, { heightM: 3 }]);
    expect(d.maxM).toBeGreaterThan(d.minM);
  });
});

describe('smoothPath', () => {
  test('passes exactly through every sample point', () => {
    const pts = [
      { x: 0, y: 10 },
      { x: 10, y: 0 },
      { x: 20, y: 10 },
      { x: 30, y: 5 },
    ];
    const d = smoothPath(pts);
    expect(d.startsWith('M 0 10')).toBe(true);
    // Each "C c1, c2, end" segment ends on the next sample.
    const ends = d
      .split('C')
      .slice(1)
      .map((seg) => pathPoints(seg)[2]);
    expect(ends).toEqual(pts.slice(1));
  });

  test('empty input draws nothing; one point is just a moveto', () => {
    expect(smoothPath([])).toBe('');
    expect(smoothPath([{ x: 1, y: 2 }])).toBe('M 1 2');
  });
});

describe('buildTideChart against the real seeded tide table', () => {
  const c = buildTideChart(table, windows, REQUIRED);

  test('the curve spans the plot left to right and stays inside it', () => {
    const pts = pathPoints(c.curve);
    const xs = pts.map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(c.plot.left);
    expect(Math.max(...xs)).toBeCloseTo(c.plot.right);
    // Control points may overshoot slightly; the samples (every 3rd point after M) may not.
    const samples = [pts[0], ...pts.slice(1).filter((_, i) => i % 3 === 2)];
    expect(samples).toHaveLength(table.length);
    for (const p of samples) {
      expect(p.y).toBeGreaterThanOrEqual(c.plot.top);
      expect(p.y).toBeLessThanOrEqual(c.plot.bottom);
    }
  });

  test('higher tide is drawn higher up (smaller y)', () => {
    const samples = [pathPoints(c.curve)[0]];
    const hi = table.reduce((a, b) => (b.heightM > a.heightM ? b : a));
    const lo = table.reduce((a, b) => (b.heightM < a.heightM ? b : a));
    const yOf = (e) =>
      scale(
        e.heightM,
        c.heightTicks[0].heightM,
        c.heightTicks.at(-1).heightM,
        c.plot.bottom,
        c.plot.top
      );
    expect(yOf(hi)).toBeLessThan(yOf(lo));
    expect(samples[0].y).toBeCloseTo(yOf(table[0]), 1);
  });

  test('one full-height band per safe window, with real width (the old shading had zero height)', () => {
    expect(windows.length).toBeGreaterThan(0);
    expect(c.bands).toHaveLength(windows.length);
    for (const b of c.bands) {
      expect(b.width).toBeGreaterThan(0);
      expect(b.height).toBeCloseTo(c.plot.bottom - c.plot.top);
      expect(b.x).toBeGreaterThanOrEqual(c.plot.left);
      expect(b.x + b.width).toBeLessThanOrEqual(c.plot.right + 1e-9);
    }
  });

  test('inside every band the tide is at or above the required line', () => {
    const t0 = new Date(table[0].time).getTime();
    const t1 = new Date(table.at(-1).time).getTime();
    for (const w of windows) {
      const mid = (new Date(w.start).getTime() + new Date(w.end).getTime()) / 2;
      const x = scale(mid, t0, t1, c.plot.left, c.plot.right);
      const band = c.bands.find((b) => x >= b.x && x <= b.x + b.width);
      expect(band).toBeDefined();
      const nearest = table.reduce((a, e) =>
        Math.abs(new Date(e.time).getTime() - mid) < Math.abs(new Date(a.time).getTime() - mid)
          ? e
          : a
      );
      expect(nearest.heightM).toBeGreaterThanOrEqual(REQUIRED);
    }
  });

  test('the required line sits at the required height, across the full plot', () => {
    const lo = c.heightTicks[0];
    const hi = c.heightTicks.at(-1);
    expect(c.required.heightM).toBe(REQUIRED);
    expect(c.required.y).toBeCloseTo(scale(REQUIRED, lo.heightM, hi.heightM, lo.y, hi.y));
    expect(c.required.x1).toBe(c.plot.left);
    expect(c.required.x2).toBe(c.plot.right);
  });

  test('time ticks every 6 h from the first sample, 0 h through 48 h', () => {
    expect(c.timeTicks).toHaveLength(9);
    expect(c.timeTicks[0]).toEqual({ time: START.toISOString(), x: c.plot.left });
    expect(c.timeTicks.at(-1).x).toBeCloseTo(c.plot.right);
    expect(new Date(c.timeTicks[1].time) - START).toBe(6 * 3600_000);
  });

  test('a gridline per whole metre, bottom to top', () => {
    const ms = c.heightTicks.map((t) => t.heightM);
    expect(ms[0]).toBe(Math.floor(Math.min(...table.map((e) => e.heightM), REQUIRED)));
    for (let i = 1; i < ms.length; i += 1) expect(ms[i] - ms[i - 1]).toBe(1);
    expect(c.heightTicks[0].y).toBeCloseTo(c.plot.bottom);
    expect(c.heightTicks.at(-1).y).toBeCloseTo(c.plot.top);
  });
});

describe('buildTideChart edge cases', () => {
  test('no tide data is an empty chart, not a crash', () => {
    expect(buildTideChart([], [], 1.5).empty).toBe(true);
    expect(buildTideChart(undefined, undefined, 1.5).empty).toBe(true);
  });

  test('a window running past the table is clipped to the plot', () => {
    const c = buildTideChart(
      table,
      [{ start: table.at(-3).time, end: '2026-03-09T00:00:00Z' }],
      1.5
    );
    expect(c.bands).toHaveLength(1);
    expect(c.bands[0].x + c.bands[0].width).toBeCloseTo(c.plot.right);
  });

  test('a window entirely outside the table draws no band', () => {
    const c = buildTideChart(
      table,
      [{ start: '2026-04-01T00:00:00Z', end: '2026-04-01T03:00:00Z' }],
      1.5
    );
    expect(c.bands).toHaveLength(0);
  });

  test('no required height means no line, and the chart still draws', () => {
    const c = buildTideChart(table, windows, undefined);
    expect(c.required).toBeNull();
    expect(c.curve).not.toBe('');
  });
});
