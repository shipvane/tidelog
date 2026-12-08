'use strict';

/**
 * Tide chart geometry — convert tide data and safe windows to SVG coordinates.
 *
 * A chart displays tide height over 48 hours with:
 * - A continuous tide curve
 * - A horizontal reference line for the minimum safe tide height
 * - Shaded regions for safe entry windows
 *
 * All calculations are pure functions of the input data, with no side effects,
 * so the mathematics can be tested without a browser.
 */

/**
 * Map a time value to an x-coordinate within the chart viewport.
 * Times are assumed to span the full 48-hour window, with the first entry
 * at x=0 and the last at x=chartWidthPx.
 *
 * @param {number} timeMs - Time as milliseconds since epoch
 * @param {number} minTimeMs - Minimum time in the tide table
 * @param {number} maxTimeMs - Maximum time in the tide table
 * @param {number} chartWidthPx - Chart viewport width in pixels
 * @returns {number} X coordinate in pixels
 */
function timeToX(timeMs, minTimeMs, maxTimeMs, chartWidthPx) {
  if (minTimeMs === maxTimeMs) return 0;
  return ((timeMs - minTimeMs) / (maxTimeMs - minTimeMs)) * chartWidthPx;
}

/**
 * Map a tide height to a y-coordinate within the chart viewport.
 * Heights are flipped (higher tide = lower y) and clipped to the range.
 *
 * @param {number} heightM - Tide height in meters
 * @param {number} minHeightM - Minimum height in the data (chart bottom)
 * @param {number} maxHeightM - Maximum height in the data (chart top)
 * @param {number} chartHeightPx - Chart viewport height in pixels
 * @returns {number} Y coordinate in pixels (0 = top)
 */
function heightToY(heightM, minHeightM, maxHeightM, chartHeightPx) {
  if (minHeightM === maxHeightM) return chartHeightPx / 2;
  const ratio = (heightM - minHeightM) / (maxHeightM - minHeightM);
  return chartHeightPx * (1 - ratio);
}

/**
 * Generate an SVG `d` attribute for a continuous tide curve.
 * Builds a cubic Bézier path that smoothly interpolates the tide table entries.
 *
 * @param {Array<{time: string, heightM: number}>} entries - Tide table entries
 * @param {number} minHeightM - Minimum height for scaling
 * @param {number} maxHeightM - Maximum height for scaling
 * @param {number} minTimeMs - Minimum time in milliseconds
 * @param {number} maxTimeMs - Maximum time in milliseconds
 * @param {number} chartWidthPx - Chart width in pixels
 * @param {number} chartHeightPx - Chart height in pixels
 * @returns {string} SVG path `d` attribute
 */
function generateTideCurve(
  entries,
  minHeightM,
  maxHeightM,
  minTimeMs,
  maxTimeMs,
  chartWidthPx,
  chartHeightPx
) {
  if (!entries || entries.length === 0) return '';

  // Convert entries to coordinate points
  const points = entries.map((entry) => {
    const t = new Date(entry.time).getTime();
    return {
      x: timeToX(t, minTimeMs, maxTimeMs, chartWidthPx),
      y: heightToY(entry.heightM, minHeightM, maxHeightM, chartHeightPx),
    };
  });

  if (points.length === 1) {
    return `M ${points[0].x} ${points[0].y}`;
  }

  // Build cubic Bézier path: start, then for each pair, add a cubic segment
  let path = `M ${points[0].x} ${points[0].y}`;

  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i];
    const p1 = points[i + 1];

    // Control points for the cubic Bézier segment.
    // Use a simple approach: place controls 1/3 and 2/3 along the line.
    const c1x = p0.x + (p1.x - p0.x) / 3;
    const c1y = p0.y + (p1.y - p0.y) / 3;
    const c2x = p0.x + (2 * (p1.x - p0.x)) / 3;
    const c2y = p0.y + (2 * (p1.y - p0.y)) / 3;

    path += ` C ${c1x} ${c1y}, ${c2x} ${c2y}, ${p1.x} ${p1.y}`;
  }

  return path;
}

/**
 * Generate an SVG polygon path for a safe window shading.
 * The shaded region sits between the tide curve and the bottom of the chart.
 *
 * @param {Object} window - Safe window with start and end ISO-8601 timestamps
 * @param {number} minTimeMs - Minimum time in milliseconds
 * @param {number} maxTimeMs - Maximum time in milliseconds
 * @param {number} chartWidthPx - Chart width in pixels
 * @param {number} chartHeightPx - Chart height in pixels
 * @returns {string} SVG polygon points attribute (a quad from bottom-left, top-right, bottom-right, back)
 */
function generateWindowShading(window, minTimeMs, maxTimeMs, chartWidthPx, chartHeightPx) {
  const startMs = new Date(window.start).getTime();
  const endMs = new Date(window.end).getTime();

  const x1 = timeToX(startMs, minTimeMs, maxTimeMs, chartWidthPx);
  const x2 = timeToX(endMs, minTimeMs, maxTimeMs, chartWidthPx);

  // Polygon: bottom-left, top-left, top-right, bottom-right
  // The top corners are at y=chartHeightPx (the bottom of the visible chart),
  // which will be filled under the curve.
  const points = [
    [x1, chartHeightPx],
    [x1, chartHeightPx],
    [x2, chartHeightPx],
    [x2, chartHeightPx],
  ];

  return points.map(([x, y]) => `${x},${y}`).join(' ');
}

/**
 * Generate an SVG line for the minimum safe tide height reference.
 *
 * @param {number} requiredHeightM - Required tide height in meters
 * @param {number} minHeightM - Minimum height in the data
 * @param {number} maxHeightM - Maximum height in the data
 * @param {number} chartWidthPx - Chart width in pixels
 * @param {number} chartHeightPx - Chart height in pixels
 * @returns {Object} {x1, y1, x2, y2} for SVG line element
 */
function generateReferenceLine(
  requiredHeightM,
  minHeightM,
  maxHeightM,
  chartWidthPx,
  chartHeightPx
) {
  const y = heightToY(requiredHeightM, minHeightM, maxHeightM, chartHeightPx);
  return {
    x1: 0,
    y1: y,
    x2: chartWidthPx,
    y2: y,
  };
}

/**
 * Calculate the data range (min and max heights) for scaling the chart.
 *
 * @param {Array<{time: string, heightM: number}>} entries - Tide table entries
 * @returns {Object} {minHeightM, maxHeightM}
 */
function calculateHeightRange(entries) {
  let min = Infinity;
  let max = -Infinity;

  for (const entry of entries) {
    min = Math.min(min, entry.heightM);
    max = Math.max(max, entry.heightM);
  }

  // Add a small margin (10% of range) for readability
  const margin = (max - min) * 0.1;

  return {
    minHeightM: min - margin,
    maxHeightM: max + margin,
  };
}

/**
 * Calculate the time range from tide entries.
 *
 * @param {Array<{time: string, heightM: number}>} entries - Tide table entries
 * @returns {Object} {minTimeMs, maxTimeMs}
 */
function calculateTimeRange(entries) {
  if (!entries || entries.length === 0) {
    return { minTimeMs: 0, maxTimeMs: 0 };
  }

  const times = entries.map((e) => new Date(e.time).getTime());
  return {
    minTimeMs: Math.min(...times),
    maxTimeMs: Math.max(...times),
  };
}

/**
 * Build a complete tide chart specification for rendering.
 *
 * @param {Array<{time: string, heightM: number}>} tideTable - Tide predictions
 * @param {Array<{start: string, end: string}>} windows - Safe entry windows
 * @param {number} requiredHeightM - Minimum safe tide height
 * @param {Object} chartDimensions - {widthPx, heightPx}
 * @returns {Object} Chart specification with curve, shading, and reference line
 */
function buildTideChart(tideTable, windows, requiredHeightM, chartDimensions) {
  if (!tideTable || tideTable.length === 0) {
    return {
      empty: true,
      curve: '',
      shading: [],
      referenceLine: { x1: 0, y1: 0, x2: 0, y2: 0 },
      heightRange: { minHeightM: 0, maxHeightM: 1 },
      timeRange: { minTimeMs: 0, maxTimeMs: 0 },
    };
  }

  const { widthPx = 400, heightPx = 150 } = chartDimensions;
  const heightRange = calculateHeightRange(tideTable);
  const timeRange = calculateTimeRange(tideTable);

  const curve = generateTideCurve(
    tideTable,
    heightRange.minHeightM,
    heightRange.maxHeightM,
    timeRange.minTimeMs,
    timeRange.maxTimeMs,
    widthPx,
    heightPx
  );

  const shading = (windows || []).map((w) =>
    generateWindowShading(w, timeRange.minTimeMs, timeRange.maxTimeMs, widthPx, heightPx)
  );

  const referenceLine = generateReferenceLine(
    requiredHeightM,
    heightRange.minHeightM,
    heightRange.maxHeightM,
    widthPx,
    heightPx
  );

  return {
    empty: false,
    curve,
    shading,
    referenceLine,
    heightRange,
    timeRange,
  };
}

module.exports = {
  timeToX,
  heightToY,
  generateTideCurve,
  generateWindowShading,
  generateReferenceLine,
  calculateHeightRange,
  calculateTimeRange,
  buildTideChart,
};
