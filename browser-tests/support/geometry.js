'use strict';

// Layout measurements that need a real engine. Each function here is handed to
// `page.evaluate`, so it runs IN the browser and must be self-contained (no
// closures over Node values).

/**
 * Can a person reach `selector` — see it and scroll to it — without any script
 * scrolling something they cannot? Returns a list of problems; empty means
 * reachable.
 *
 * Why not `toBeVisible()` or a trial click: Playwright's visibility is "non-empty
 * box, not visibility:hidden", and a click first calls scrollIntoView, which
 * happily scrolls an `overflow: hidden` ancestor that no human can scroll. That
 * is exactly how #40's Assign button was clipped and still "clickable".
 *
 * Walk the ancestors with nothing scrolled:
 *  - an `overflow: hidden|clip` ancestor must contain the box, on that axis;
 *  - an `overflow: auto|scroll` ancestor is a place the user CAN scroll, so from
 *    there outward what has to be reachable is that scroll container's own box
 *    (its scrollbar must render), not the element.
 * Finally the box must not sit left of the page origin (unreachable by page
 * scroll) and must have a non-zero size.
 */
function reachability(selector) {
  const problems = [];
  const els = Array.from(document.querySelectorAll(selector));
  if (els.length === 0) return [`no element matches ${selector}`];

  const describe = (n) =>
    n.tagName.toLowerCase() +
    (n.id ? `#${n.id}` : '') +
    (n.classList.length ? `.${Array.from(n.classList).join('.')}` : '');

  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) {
      problems.push(`${describe(el)} has a ${r.width}x${r.height} box`);
      continue;
    }
    let x = { lo: r.left, hi: r.right };
    let y = { lo: r.top, hi: r.bottom };
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const ar = a.getBoundingClientRect();
      for (const [axis, ov, lo, hi] of [
        ['x', cs.overflowX, ar.left, ar.right],
        ['y', cs.overflowY, ar.top, ar.bottom],
      ]) {
        const span = axis === 'x' ? x : y;
        if (ov === 'hidden' || ov === 'clip') {
          if (span.lo < lo - 1 || span.hi > hi + 1) {
            problems.push(
              `${describe(el)} is clipped on ${axis} by ${describe(a)} (overflow: ${ov}): ` +
                `[${Math.round(span.lo)}, ${Math.round(span.hi)}] outside [${Math.round(lo)}, ${Math.round(hi)}]`
            );
          }
        } else if (ov === 'auto' || ov === 'scroll') {
          if (axis === 'x') x = { lo, hi };
          else y = { lo, hi };
        }
      }
    }
    if (x.lo < -1) problems.push(`${describe(el)} starts left of the page (x=${Math.round(x.lo)})`);
  }
  return problems;
}

/**
 * Stricter than `reachability`: is `selector` fully on screen as things are
 * scrolled right now? Every ancestor that clips or scrolls (any overflow other
 * than `visible`) must contain the box inside its client area, and the box must
 * be inside the viewport horizontally. Vertical page scroll is allowed: a
 * long page is not a layout bug.
 */
function visibleAtRest(selector) {
  const problems = [];
  const els = Array.from(document.querySelectorAll(selector));
  if (els.length === 0) return [`no element matches ${selector}`];
  const describe = (n) =>
    n.tagName.toLowerCase() +
    (n.id ? `#${n.id}` : '') +
    (n.classList.length ? `.${Array.from(n.classList).join('.')}` : '');

  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) {
      problems.push(`${describe(el)} has a ${r.width}x${r.height} box`);
      continue;
    }
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const ar = a.getBoundingClientRect();
      const left = ar.left + a.clientLeft;
      const top = ar.top + a.clientTop;
      if (cs.overflowX !== 'visible' && (r.left < left - 1 || r.right > left + a.clientWidth + 1)) {
        problems.push(
          `${describe(el)} [${Math.round(r.left)}, ${Math.round(r.right)}] is outside ` +
            `${describe(a)} (overflow-x: ${cs.overflowX}) [${Math.round(left)}, ${Math.round(left + a.clientWidth)}]`
        );
      }
      if (cs.overflowY !== 'visible' && (r.top < top - 1 || r.bottom > top + a.clientHeight + 1)) {
        problems.push(
          `${describe(el)} is outside ${describe(a)} vertically (overflow-y: ${cs.overflowY})`
        );
      }
    }
    if (r.left < -1 || r.right > window.innerWidth + 1) {
      problems.push(`${describe(el)} is outside the viewport horizontally`);
    }
  }
  return problems;
}

/** The page itself must not scroll sideways: that is a layout wider than the screen. */
function pageOverflow() {
  const doc = document.documentElement;
  return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth };
}

/** Boxes of every element matching `selector`, as plain objects. */
function boxes(selector) {
  return Array.from(document.querySelectorAll(selector)).map((n) => {
    const r = n.getBoundingClientRect();
    return {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
    };
  });
}

module.exports = { reachability, visibleAtRest, pageOverflow, boxes };
