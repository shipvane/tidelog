/* TideLog tide chart geometry — pure functions, no DOM.
 *
 * Shared by the browser and the tests, which is why it lives in public/ and
 * not lib/: public/ is served as written with no build step, so this is the
 * only way the page and Jest can run the SAME code. In the browser it is a
 * plain <script> that sets `window.TideChart`; under Node, `module.exports`.
 * app.js only turns this geometry into SVG elements and formats the labels.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TideChart = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const HOUR_MS = 3600_000;

  /** Room around the plot for the axis labels, in viewBox units. */
  const DEFAULT_PADDING = { top: 8, right: 30, bottom: 22, left: 34 };

  /** Linear map of a value from [d0, d1] onto [r0, r1]; a zero-width domain maps to the middle. */
  function scale(value, d0, d1, r0, r1) {
    if (d0 === d1) return (r0 + r1) / 2;
    return r0 + ((value - d0) / (d1 - d0)) * (r1 - r0);
  }

  /** Lowest and highest of the tide heights AND the required height, so the line is always on the chart. */
  function heightDomain(entries, requiredHeightM) {
    let min = Infinity;
    let max = -Infinity;
    for (const e of entries) {
      min = Math.min(min, e.heightM);
      max = Math.max(max, e.heightM);
    }
    if (Number.isFinite(requiredHeightM)) {
      min = Math.min(min, requiredHeightM);
      max = Math.max(max, requiredHeightM);
    }
    // Whole metres outward, so the gridlines land on round numbers.
    return { minM: Math.floor(min), maxM: Math.max(Math.ceil(max), Math.floor(min) + 1) };
  }

  /**
   * Smooth SVG path through every point (Catmull-Rom converted to cubic
   * Bézier). The curve passes exactly through each sample, so the drawn tide
   * never claims a height the table does not hold at a sample time.
   */
  function smoothPath(points) {
    if (points.length === 0) return '';
    const r = (n) => Math.round(n * 100) / 100;
    let d = `M ${r(points[0].x)} ${r(points[0].y)}`;
    for (let i = 0; i < points.length - 1; i += 1) {
      const p0 = points[i - 1] || points[i];
      const p1 = points[i];
      const p2 = points[i + 1];
      const p3 = points[i + 2] || p2;
      const c1x = p1.x + (p2.x - p0.x) / 6;
      const c1y = p1.y + (p2.y - p0.y) / 6;
      const c2x = p2.x - (p3.x - p1.x) / 6;
      const c2y = p2.y - (p3.y - p1.y) / 6;
      d += ` C ${r(c1x)} ${r(c1y)}, ${r(c2x)} ${r(c2y)}, ${r(p2.x)} ${r(p2.y)}`;
    }
    return d;
  }

  /**
   * Everything the chart needs, in viewBox units.
   *
   * @param {Array<{time: string, heightM: number}>} entries tide table
   * @param {Array<{start: string, end: string}>} windows safe entry windows
   * @param {number} requiredHeightM tide height the reference draft needs
   * @param {{widthPx?: number, heightPx?: number, tickHours?: number}} [opts]
   */
  function buildTideChart(entries, windows, requiredHeightM, opts = {}) {
    const width = opts.widthPx || 640;
    const height = opts.heightPx || 180;
    const tickHours = opts.tickHours || 6;
    const pad = DEFAULT_PADDING;
    const plot = {
      left: pad.left,
      top: pad.top,
      right: width - pad.right,
      bottom: height - pad.bottom,
    };

    if (!entries || entries.length === 0) {
      return { empty: true, width, height, plot };
    }

    const times = entries.map((e) => new Date(e.time).getTime());
    const t0 = Math.min(...times);
    const t1 = Math.max(...times);
    const { minM, maxM } = heightDomain(entries, requiredHeightM);

    const x = (ms) => scale(ms, t0, t1, plot.left, plot.right);
    const y = (m) => scale(m, minM, maxM, plot.bottom, plot.top);
    const clampX = (v) => Math.min(Math.max(v, plot.left), plot.right);

    const curve = smoothPath(entries.map((e, i) => ({ x: x(times[i]), y: y(e.heightM) })));

    // Full-height bands, clipped to the plotted time range.
    const bands = (windows || [])
      .map((w) => {
        const x1 = clampX(x(new Date(w.start).getTime()));
        const x2 = clampX(x(new Date(w.end).getTime()));
        return { x: x1, y: plot.top, width: x2 - x1, height: plot.bottom - plot.top };
      })
      .filter((b) => b.width > 0);

    const required = Number.isFinite(requiredHeightM)
      ? { heightM: requiredHeightM, y: y(requiredHeightM), x1: plot.left, x2: plot.right }
      : null;

    // Time ticks every `tickHours`, counted from the first sample.
    const timeTicks = [];
    for (let ms = t0; ms <= t1; ms += tickHours * HOUR_MS) {
      timeTicks.push({ time: new Date(ms).toISOString(), x: x(ms) });
    }

    // One gridline per whole metre.
    const heightTicks = [];
    for (let m = minM; m <= maxM; m += 1) heightTicks.push({ heightM: m, y: y(m) });

    return { empty: false, width, height, plot, curve, bands, required, timeTicks, heightTicks };
  }

  return { scale, heightDomain, smoothPath, buildTideChart };
});
