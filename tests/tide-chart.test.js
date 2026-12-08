'use strict';

const {
  timeToX,
  heightToY,
  generateTideCurve,
  generateWindowShading,
  generateReferenceLine,
  calculateHeightRange,
  calculateTimeRange,
  buildTideChart,
} = require('../lib/tide-chart');

describe('timeToX', () => {
  test('maps min time to x=0', () => {
    expect(timeToX(1000, 1000, 2000, 400)).toBe(0);
  });

  test('maps max time to x=chartWidth', () => {
    expect(timeToX(2000, 1000, 2000, 400)).toBe(400);
  });

  test('maps midpoint time to half width', () => {
    expect(timeToX(1500, 1000, 2000, 400)).toBe(200);
  });

  test('handles zero-width chart', () => {
    expect(timeToX(1500, 1000, 2000, 0)).toBe(0);
  });

  test('handles zero-width time range', () => {
    expect(timeToX(1000, 1000, 1000, 400)).toBe(0);
  });
});

describe('heightToY', () => {
  test('maps max height to y=0 (top)', () => {
    expect(heightToY(5, 0, 5, 100)).toBe(0);
  });

  test('maps min height to y=chartHeight (bottom)', () => {
    expect(heightToY(0, 0, 5, 100)).toBe(100);
  });

  test('maps mid height to mid y', () => {
    expect(heightToY(2.5, 0, 5, 100)).toBe(50);
  });

  test('handles zero-height chart', () => {
    expect(heightToY(2.5, 0, 5, 0)).toBe(0);
  });

  test('handles zero-height range', () => {
    expect(heightToY(5, 5, 5, 100)).toBe(50);
  });

  test('clips heights outside the range', () => {
    // Should still apply the mapping function even outside range
    expect(heightToY(6, 0, 5, 100)).toBeCloseTo(-20); // above max
  });
});

describe('calculateHeightRange', () => {
  test('finds min and max from entries', () => {
    const entries = [
      { time: '2026-03-01T00:00:00Z', heightM: 2 },
      { time: '2026-03-01T06:00:00Z', heightM: 5 },
      { time: '2026-03-01T12:00:00Z', heightM: 1 },
    ];
    const range = calculateHeightRange(entries);
    expect(range.minHeightM).toBeLessThan(1);
    expect(range.maxHeightM).toBeGreaterThan(5);
  });

  test('adds margin of 10% of range', () => {
    const entries = [
      { time: '2026-03-01T00:00:00Z', heightM: 0 },
      { time: '2026-03-01T06:00:00Z', heightM: 10 },
    ];
    const range = calculateHeightRange(entries);
    expect(range.minHeightM).toBe(-1); // 0 - (10 * 0.1)
    expect(range.maxHeightM).toBe(11); // 10 + (10 * 0.1)
  });

  test('handles single entry', () => {
    const entries = [{ time: '2026-03-01T00:00:00Z', heightM: 5 }];
    const range = calculateHeightRange(entries);
    // margin is 0 * 0.1 = 0
    expect(range.minHeightM).toBe(5);
    expect(range.maxHeightM).toBe(5);
  });

  test('handles negative heights', () => {
    const entries = [
      { time: '2026-03-01T00:00:00Z', heightM: -2 },
      { time: '2026-03-01T06:00:00Z', heightM: 2 },
    ];
    const range = calculateHeightRange(entries);
    expect(range.minHeightM).toBeLessThan(-2);
    expect(range.maxHeightM).toBeGreaterThan(2);
  });
});

describe('calculateTimeRange', () => {
  test('finds min and max times from entries', () => {
    const entries = [
      { time: '2026-03-01T00:00:00Z', heightM: 1 },
      { time: '2026-03-01T12:00:00Z', heightM: 2 },
      { time: '2026-03-01T06:00:00Z', heightM: 1.5 },
    ];
    const range = calculateTimeRange(entries);
    expect(range.minTimeMs).toBe(new Date('2026-03-01T00:00:00Z').getTime());
    expect(range.maxTimeMs).toBe(new Date('2026-03-01T12:00:00Z').getTime());
  });

  test('handles empty entries', () => {
    const range = calculateTimeRange([]);
    expect(range.minTimeMs).toBe(0);
    expect(range.maxTimeMs).toBe(0);
  });

  test('handles single entry', () => {
    const entries = [{ time: '2026-03-01T06:00:00Z', heightM: 1 }];
    const range = calculateTimeRange(entries);
    const timeMs = new Date('2026-03-01T06:00:00Z').getTime();
    expect(range.minTimeMs).toBe(timeMs);
    expect(range.maxTimeMs).toBe(timeMs);
  });
});

describe('generateTideCurve', () => {
  const minTime = new Date('2026-03-01T00:00:00Z').getTime();
  const maxTime = new Date('2026-03-01T06:00:00Z').getTime();

  test('generates a path starting with M (moveto)', () => {
    const entries = [
      { time: '2026-03-01T00:00:00Z', heightM: 1 },
      { time: '2026-03-01T06:00:00Z', heightM: 3 },
    ];
    const path = generateTideCurve(entries, 0, 4, minTime, maxTime, 200, 100);
    expect(path).toMatch(/^M /);
  });

  test('includes cubic Bézier segments for each pair', () => {
    const entries = [
      { time: '2026-03-01T00:00:00Z', heightM: 1 },
      { time: '2026-03-01T03:00:00Z', heightM: 2 },
      { time: '2026-03-01T06:00:00Z', heightM: 3 },
    ];
    const path = generateTideCurve(entries, 0, 4, minTime, maxTime, 200, 100);
    const curveCount = (path.match(/ C /g) || []).length;
    expect(curveCount).toBe(2); // 2 segments for 3 points
  });

  test('returns empty string for no entries', () => {
    const path = generateTideCurve([], 0, 4, minTime, maxTime, 200, 100);
    expect(path).toBe('');
  });

  test('handles single entry with just moveto', () => {
    const entries = [{ time: '2026-03-01T00:00:00Z', heightM: 1 }];
    const path = generateTideCurve(entries, 0, 4, minTime, maxTime, 200, 100);
    expect(path).toMatch(/^M /);
  });
});

describe('generateWindowShading', () => {
  const minTime = new Date('2026-03-01T00:00:00Z').getTime();
  const maxTime = new Date('2026-03-01T06:00:00Z').getTime();

  test('generates a polygon points string', () => {
    const window = {
      start: '2026-03-01T01:00:00Z',
      end: '2026-03-01T05:00:00Z',
    };
    const points = generateWindowShading(window, minTime, maxTime, 200, 100);
    expect(typeof points).toBe('string');
    // Should be in the format: "x,y x,y x,y x,y"
    expect(points).toMatch(/[\d.]+,[\d.]+ [\d.]+,[\d.]+ [\d.]+,[\d.]+ [\d.]+,[\d.]+/);
  });

  test('creates a quad with correct x positions', () => {
    const window = {
      start: '2026-03-01T01:30:00Z',
      end: '2026-03-01T04:30:00Z',
    };
    const points = generateWindowShading(window, minTime, maxTime, 200, 100);
    const coords = points.split(' ').map((p) => p.split(',').map(Number));
    // Should have 4 points (quad)
    expect(coords).toHaveLength(4);
    // First and second points should have same x (left edge)
    expect(coords[0][0]).toBeCloseTo(coords[1][0]);
    // Third and fourth points should have same x (right edge)
    expect(coords[2][0]).toBeCloseTo(coords[3][0]);
    // Left x should be less than right x
    expect(coords[0][0]).toBeLessThan(coords[2][0]);
  });

  test('places all points at chart bottom', () => {
    const window = {
      start: '2026-03-01T01:00:00Z',
      end: '2026-03-01T05:00:00Z',
    };
    const points = generateWindowShading(window, minTime, maxTime, 200, 100);
    const coords = points.split(' ').map((p) => p.split(',').map(Number));
    // All y coordinates should be chartHeight (100)
    coords.forEach((p) => {
      expect(p[1]).toBe(100);
    });
  });
});

describe('generateReferenceLine', () => {
  test('generates a line at the correct height', () => {
    const line = generateReferenceLine(1.5, 0, 5, 200, 100);
    // height 1.5 is 30% from bottom, so y = 100 * (1 - 0.3) = 70
    expect(line.y1).toBeCloseTo(70);
    expect(line.y2).toBeCloseTo(70);
  });

  test('spans the full width', () => {
    const line = generateReferenceLine(1.5, 0, 5, 200, 100);
    expect(line.x1).toBe(0);
    expect(line.x2).toBe(200);
  });

  test('handles height outside the range', () => {
    const line = generateReferenceLine(6, 0, 5, 200, 100);
    // height 6 is above max (5), so it should be negative y
    expect(line.y1).toBeLessThan(0);
  });
});

describe('buildTideChart', () => {
  const tideTable = [
    { time: '2026-03-01T00:00:00Z', heightM: 1 },
    { time: '2026-03-01T03:00:00Z', heightM: 3 },
    { time: '2026-03-01T06:00:00Z', heightM: 2 },
  ];

  const windows = [
    {
      start: '2026-03-01T01:00:00Z',
      end: '2026-03-01T05:00:00Z',
    },
  ];

  test('returns empty chart for no tide data', () => {
    const chart = buildTideChart([], windows, 1.5, { widthPx: 200, heightPx: 100 });
    expect(chart.empty).toBe(true);
    expect(chart.curve).toBe('');
  });

  test('includes tide curve, shading, and reference line', () => {
    const chart = buildTideChart(tideTable, windows, 1.5, { widthPx: 200, heightPx: 100 });
    expect(chart.empty).toBe(false);
    expect(chart.curve).toMatch(/^M /);
    expect(chart.shading).toHaveLength(1);
    expect(chart.referenceLine).toHaveProperty('x1');
  });

  test('includes height and time ranges', () => {
    const chart = buildTideChart(tideTable, windows, 1.5, { widthPx: 200, heightPx: 100 });
    expect(chart.heightRange).toHaveProperty('minHeightM');
    expect(chart.heightRange).toHaveProperty('maxHeightM');
    expect(chart.timeRange).toHaveProperty('minTimeMs');
    expect(chart.timeRange).toHaveProperty('maxTimeMs');
  });

  test('uses default dimensions if not provided', () => {
    const chart = buildTideChart(tideTable, windows, 1.5, {});
    expect(chart.empty).toBe(false);
    // Should generate a valid curve even without explicit dimensions
    expect(chart.curve).toMatch(/^M /);
  });

  test('handles multiple windows', () => {
    const multiWindows = [
      { start: '2026-03-01T00:30:00Z', end: '2026-03-01T02:00:00Z' },
      { start: '2026-03-01T03:30:00Z', end: '2026-03-01T05:00:00Z' },
    ];
    const chart = buildTideChart(tideTable, multiWindows, 1.5, { widthPx: 200, heightPx: 100 });
    expect(chart.shading).toHaveLength(2);
  });

  test('handles no windows', () => {
    const chart = buildTideChart(tideTable, [], 1.5, { widthPx: 200, heightPx: 100 });
    expect(chart.empty).toBe(false);
    expect(chart.shading).toHaveLength(0);
  });
});
