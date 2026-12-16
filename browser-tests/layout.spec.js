'use strict';

// What jsdom cannot see (CLAUDE.md, "jsdom does no layout"): geometry measured in
// Chromium at desktop, laptop and phone widths (the projects in playwright.config.js).
// Selectors are deliberately markup-light (`#tide-chart svg rect`, not a class) so a
// rewrite of the markup cannot make an assertion pass by matching nothing.

const { test, expect } = require('@playwright/test');
const { reachability, visibleAtRest, pageOverflow, boxes } = require('./support/geometry');

const ASSIGN = '#arrivals-body .btn-assign';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  // The board renders from several API reads; wait for real rows, not "Loading…".
  await expect(page.locator(ASSIGN).first()).toBeAttached();
});

async function waitForChart(page) {
  await expect(page.locator('#tide-chart svg')).toBeAttached();
}

test('the page does not scroll sideways', async ({ page }) => {
  const { scrollWidth, clientWidth } = await page.evaluate(pageOverflow);
  expect(scrollWidth, 'document wider than the viewport').toBeLessThanOrEqual(clientWidth);
});

test('every panel fits inside the viewport horizontally', async ({ page }) => {
  const width = page.viewportSize().width;
  const panels = await page.evaluate(boxes, '.panel');
  expect(panels.length).toBeGreaterThan(0);
  for (const b of panels) {
    expect(b.width).toBeGreaterThan(0);
    expect(b.left).toBeGreaterThanOrEqual(0);
    expect(b.right).toBeLessThanOrEqual(width + 1);
  }
});

// At every width, a person can get to every Assign button by scrolling something
// they can actually scroll. Fails if an ancestor clips the button or its scroll
// container (CLAUDE.md: "never clip an ancestor of a scroll container").
test('every Assign button can be reached by scrolling the table', async ({ page }) => {
  expect(await page.evaluate(reachability, ASSIGN)).toEqual([]);
});

test('the reachability check fails when the table cannot scroll', async ({ page }) => {
  await page.addStyleTag({ content: '.table-wrap { overflow: hidden }' });
  const problems = await page.evaluate(reachability, ASSIGN);
  expect(problems.length).toBeGreaterThan(0);
  expect(problems[0]).toMatch(/clipped on x by div\.table-wrap/);
});

// #40 → #42 → #44. Issue #41's acceptance line was "The Assign button must be
// visible without horizontal scrolling at 1440px". #42 claimed it, with a jsdom
// test that could only see the button was in the DOM; #44 removed a clip that was
// not the cause. Measured at 1440 px on #40, #42, #44 and the main this test landed
// on: the button's box ends ~90 px past the right edge of `.table-wrap`, behind a
// horizontal scroll whose scrollbar macOS does not paint until you scroll.
//
// So the criterion is STILL unmet, and this test is marked as an expected failure
// rather than deleted or weakened. When a change makes the button visible at rest,
// Playwright reports this test as "expected to fail, but passed": remove the
// `test.fail` line in that change.
test('at desktop width the Assign button is visible with nothing scrolled (#41)', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the #41 criterion is about 1440 px');
  test.fail(true, 'known: the #41 criterion has never been met; see the comment above');
  expect(await page.evaluate(visibleAtRest, ASSIGN)).toEqual([]);
});

test('the Assign button opens the dialog with its actions on screen', async ({ page }) => {
  const button = page.locator(ASSIGN).first();
  // Scroll only the user-scrollable .table-wrap, the way a person would.
  await button.evaluate((b) => {
    const wrap = b.closest('.table-wrap');
    wrap.scrollLeft = wrap.scrollWidth;
  });
  // Scrolled to its end, the column is fully inside the table's visible box.
  expect(await page.evaluate(visibleAtRest, ASSIGN)).toEqual([]);
  await button.click();
  await expect(page.locator('#assign-modal')).toBeVisible();
  expect(await page.evaluate(visibleAtRest, '#modal-cancel')).toEqual([]);
  expect(await page.evaluate(visibleAtRest, '#modal-confirm')).toEqual([]);
});

// #68. The agent's tests asserted that the window shading sat at the chart bottom
// (zero height) — in a copy of the geometry the page never loaded — while the page
// itself shipped with no axis labels. Both are properties of the rendered chart,
// so measure the rendered chart.
test('the tide chart and its safe-window shading have real size (#68)', async ({ page }) => {
  await waitForChart(page);
  const [svg] = await page.evaluate(boxes, '#tide-chart svg');
  const [wrap] = await page.evaluate(boxes, '#tide-chart');
  expect(svg.width).toBeGreaterThan(200);
  expect(svg.height).toBeGreaterThan(100);
  expect(svg.right).toBeLessThanOrEqual(wrap.right + 1);

  const bands = await page.evaluate(boxes, '#tide-chart svg rect');
  expect(bands.length, 'no safe windows shaded').toBeGreaterThan(0);
  for (const band of bands) {
    expect(band.width).toBeGreaterThan(1);
    // Full-height bands: most of the chart, not a sliver on the axis.
    expect(band.height).toBeGreaterThan(svg.height * 0.5);
  }
  const curves = await page.evaluate(boxes, '#tide-chart svg path');
  expect(Math.max(...curves.map((c) => c.height))).toBeGreaterThan(svg.height * 0.3);
});

test('the tide chart has axis labels, all inside the chart (#68)', async ({ page }) => {
  await waitForChart(page);
  const [svg] = await page.evaluate(boxes, '#tide-chart svg');
  const labels = await page.evaluate(boxes, '#tide-chart svg text');
  // At least two height labels and two time labels.
  expect(labels.length, 'the chart has no readable axes').toBeGreaterThanOrEqual(4);
  for (const label of labels) {
    expect(label.width).toBeGreaterThan(0);
    expect(label.left).toBeGreaterThanOrEqual(svg.left - 1);
    expect(label.right).toBeLessThanOrEqual(svg.right + 1);
    expect(label.top).toBeGreaterThanOrEqual(svg.top - 1);
    expect(label.bottom).toBeLessThanOrEqual(svg.bottom + 1);
  }
});

test('every stat tile shows a value with real size', async ({ page }) => {
  const values = await page.evaluate(boxes, '.stat-value');
  expect(values.length).toBeGreaterThan(0);
  for (const b of values) {
    expect(b.width).toBeGreaterThan(0);
    expect(b.height).toBeGreaterThan(8);
  }
});
