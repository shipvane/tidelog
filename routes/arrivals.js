'use strict';

const express = require('express');

const { normalizeManifest, VESSEL_TYPES } = require('../lib/manifest');
const { findBerth } = require('../lib/berths');
const { arrivalsToCsv } = require('../lib/csv');
const { fireEvent } = require('../lib/webhooks');
const { OVERDUE_THRESHOLD_HOURS } = require('../lib/constants');
const { calculateDues, DEFAULT_RATE_PER_METER_HOUR } = require('../lib/dues');
const db = require('./db');

const router = express.Router();

const DEFAULT_STAY_HOURS = 8;

function assignmentFor(arrivalId) {
  return db.state.assignments.find((a) => a.arrivalId === arrivalId) || null;
}

/**
 * Calculate whether an arrival is overdue: still expected and past ETA + threshold.
 */
function isOverdue(arrival) {
  if (arrival.status !== 'expected') {
    return false;
  }
  const etaMillis = new Date(arrival.eta).getTime();
  const thresholdMillis = OVERDUE_THRESHOLD_HOURS * 3600_000;
  const overdueAtMillis = etaMillis + thresholdMillis;
  const nowMillis = Date.now();
  return nowMillis > overdueAtMillis;
}

/**
 * Calculate turnaround hours for an arrival: time from arrival to departure.
 * Returns null if the vessel has not both arrived and departed.
 */
function calculateTurnaroundHours(arrival) {
  if (!arrival.arrivedAt || !arrival.departedAt) {
    return null;
  }
  const arrivedMillis = new Date(arrival.arrivedAt).getTime();
  const departedMillis = new Date(arrival.departedAt).getTime();
  if (!Number.isFinite(arrivedMillis) || !Number.isFinite(departedMillis)) {
    return null;
  }
  const turnaroundMillis = departedMillis - arrivedMillis;
  return turnaroundMillis / (3600 * 1000);
}

function withBerth(arrival) {
  const assignment = assignmentFor(arrival.id);
  return {
    ...arrival,
    overdue: isOverdue(arrival),
    turnaroundHours: calculateTurnaroundHours(arrival),
    berth: assignment
      ? { berthId: assignment.berthId, from: assignment.from, to: assignment.to }
      : null,
  };
}

/**
 * Check if a string matches a search query (case-insensitive substring).
 */
function matches(text, query) {
  return text.toLowerCase().includes(query.toLowerCase());
}

/**
 * List arrivals, optionally filtered by ?status=expected|arrived|departed|overdue,
 * ?type=<vesselType>, and/or ?q=<searchQuery>.
 *
 * The search query matches vessel names and IMO numbers (case-insensitive).
 * An empty or whitespace-only q means no search filter is applied.
 * If q is repeated, use the first value and ignore others.
 */
router.get('/', (req, res) => {
  let arrivals = [...db.state.arrivals.values()];

  if (req.query.status) {
    const status = req.query.status;
    if (status === 'overdue') {
      // Special case: filter for expected arrivals that are past the threshold
      arrivals = arrivals.filter((a) => isOverdue(a));
    } else {
      arrivals = arrivals.filter((a) => a.status === status);
    }
  }

  if (req.query.type) {
    const type = req.query.type.toLowerCase().trim();
    if (!VESSEL_TYPES.includes(type)) {
      return res.status(400).json({ error: `type must be one of: ${VESSEL_TYPES.join(', ')}` });
    }
    arrivals = arrivals.filter((a) => a.vesselType === type);
  }

  // Handle search query parameter
  if (req.query.q) {
    // If q is an array (repeated parameter), use the first value
    const query = Array.isArray(req.query.q) ? req.query.q[0] : req.query.q;
    // `?q[a]=b` parses to an object; anything but a string is a bad request,
    // not a 500 from calling .trim() on it.
    if (typeof query !== 'string') {
      return res.status(400).json({ error: 'q must be a plain text search string' });
    }
    const trimmedQuery = query.trim();

    // Only apply filter if the query is not empty or whitespace-only
    if (trimmedQuery) {
      arrivals = arrivals.filter((a) => {
        // Match against vessel name
        if (matches(a.vesselName, trimmedQuery)) {
          return true;
        }
        // Match against IMO (which is stored as "IMO 9074729")
        if (a.imo && matches(a.imo, trimmedQuery)) {
          return true;
        }
        return false;
      });
    }
  }

  res.json({ arrivals: arrivals.map(withBerth) });
});

/**
 * Export the current arrival log as a CSV file for archiving.
 *
 * Returns one row per arrival with columns: id, vesselName, vesselType,
 * lengthM, draftM, imo, eta, status, berthId, berthFrom, berthTo,
 * loggedAt, arrivedAt.
 *
 * Responds with Content-Type: text/csv and a Content-Disposition header
 * that suggests a dated filename so the harbor office can save the day sheet.
 */
router.get('/export.csv', (req, res) => {
  const arrivals = [...db.state.arrivals.values()].map(withBerth);
  const csv = arrivalsToCsv(arrivals);

  const dateStamp = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const filename = `arrivals-${dateStamp}.csv`;

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(csv);
});

/** Log a new expected arrival from a manifest. */
router.post('/', (req, res) => {
  const result = normalizeManifest(req.body);
  if (!result.ok) {
    return res.status(400).json({ errors: result.errors });
  }
  const arrival = db.createArrival({
    ...result.value,
    status: 'expected',
    loggedAt: new Date().toISOString(),
  });
  return res.status(201).json({ arrival: withBerth(arrival) });
});

router.get('/:id', (req, res) => {
  const arrival = db.state.arrivals.get(req.params.id);
  if (!arrival) {
    return res.status(404).json({ error: 'arrival not found' });
  }
  return res.json({ arrival: withBerth(arrival) });
});

/** Mark an expected vessel as arrived (optionally back-dated via body.time). */
router.post('/:id/arrive', (req, res) => {
  const arrival = db.state.arrivals.get(req.params.id);
  if (!arrival) {
    return res.status(404).json({ error: 'arrival not found' });
  }
  let arrivedAt = new Date();
  if (req.body && req.body.time !== undefined) {
    arrivedAt = new Date(req.body.time);
    if (!Number.isFinite(arrivedAt.getTime())) {
      return res.status(400).json({ error: 'time must be a valid date/time' });
    }
  }
  arrival.status = 'arrived';
  arrival.arrivedAt = arrivedAt.toISOString();

  fireEvent(db.state.subscriptions, db.state.deliveryLog, arrival.vesselName, 'arrival_confirmed', {
    arrivalId: arrival.id,
    arrivedAt: arrival.arrivedAt,
    eta: arrival.eta,
  });

  return res.json({ arrival: withBerth(arrival) });
});

/**
 * Flag an expected vessel as overdue (still expected, past ETA).
 * Fires a vessel_overdue webhook event.
 */
router.post('/:id/overdue', (req, res) => {
  const arrival = db.state.arrivals.get(req.params.id);
  if (!arrival) {
    return res.status(404).json({ error: 'arrival not found' });
  }
  if (arrival.status !== 'expected') {
    return res.status(409).json({ error: 'only expected vessels can be marked overdue' });
  }
  arrival.status = 'overdue';

  fireEvent(db.state.subscriptions, db.state.deliveryLog, arrival.vesselName, 'vessel_overdue', {
    arrivalId: arrival.id,
    eta: arrival.eta,
    overdueAt: new Date().toISOString(),
  });

  return res.json({ arrival: withBerth(arrival) });
});

/**
 * Log the departure of an arrived (or overdue) vessel.
 * Fires a departure_logged webhook event.
 */
router.post('/:id/depart', (req, res) => {
  const arrival = db.state.arrivals.get(req.params.id);
  if (!arrival) {
    return res.status(404).json({ error: 'arrival not found' });
  }
  if (!['arrived', 'overdue'].includes(arrival.status)) {
    return res.status(409).json({ error: 'only arrived or overdue vessels can be departed' });
  }

  let departedAt = new Date();
  if (req.body && req.body.time !== undefined) {
    departedAt = new Date(req.body.time);
    if (!Number.isFinite(departedAt.getTime())) {
      return res.status(400).json({ error: 'time must be a valid date/time' });
    }
  }
  arrival.status = 'departed';
  arrival.departedAt = departedAt.toISOString();

  // Release the berth assignment when the vessel departs.
  db.state.assignments = db.state.assignments.filter((a) => a.arrivalId !== arrival.id);

  fireEvent(db.state.subscriptions, db.state.deliveryLog, arrival.vesselName, 'departure_logged', {
    arrivalId: arrival.id,
    departedAt: arrival.departedAt,
  });

  return res.json({ arrival: withBerth(arrival) });
});

/**
 * Assign a berth for a stay window (defaults: from = ETA, to = from + 8h).
 * 409 when no berth fits the vessel and window.
 */
router.post('/:id/assign-berth', (req, res) => {
  const arrival = db.state.arrivals.get(req.params.id);
  if (!arrival) {
    return res.status(404).json({ error: 'arrival not found' });
  }

  const body = req.body || {};
  const fromMillis = new Date(body.from ?? arrival.eta).getTime();
  if (!Number.isFinite(fromMillis)) {
    return res.status(400).json({ error: 'from must be a valid date/time' });
  }
  const toMillis = body.to
    ? new Date(body.to).getTime()
    : fromMillis + DEFAULT_STAY_HOURS * 3600_000;
  if (!Number.isFinite(toMillis)) {
    return res.status(400).json({ error: 'to must be a valid date/time' });
  }
  if (fromMillis >= toMillis) {
    return res.status(400).json({ error: 'from must be before to' });
  }
  const from = new Date(fromMillis).toISOString();
  const to = new Date(toMillis).toISOString();

  // Ignore the vessel's own current assignment when re-assigning.
  const others = db.state.assignments.filter((a) => a.arrivalId !== arrival.id);
  const berth = findBerth(db.state.berths, others, arrival, { from, to });
  if (!berth) {
    return res.status(409).json({ error: 'no berth available for this vessel and window' });
  }

  const assignment = {
    berthId: berth.id,
    arrivalId: arrival.id,
    vesselName: arrival.vesselName,
    from,
    to,
  };
  db.state.assignments = [...others, assignment];

  fireEvent(db.state.subscriptions, db.state.deliveryLog, arrival.vesselName, 'berth_assigned', {
    arrivalId: arrival.id,
    berthId: berth.id,
    berthName: berth.name,
    from,
    to,
  });

  return res.json({ assignment, berth });
});

/**
 * Calculate harbor dues for a vessel's berth assignment.
 * Returns a charge breakdown from the berth window and vessel length.
 * Optionally accepts a custom rate via query parameter.
 * Returns 404 if arrival not found, 409 if no berth is assigned.
 */
router.get('/:id/dues', (req, res) => {
  const arrival = db.state.arrivals.get(req.params.id);
  if (!arrival) {
    return res.status(404).json({ error: 'arrival not found' });
  }

  const assignment = assignmentFor(arrival.id);
  if (!assignment) {
    return res.status(409).json({ error: 'vessel has no berth assignment' });
  }

  let rate = DEFAULT_RATE_PER_METER_HOUR;
  if (req.query.rate !== undefined) {
    const parsedRate = Number(req.query.rate);
    if (!Number.isFinite(parsedRate) || parsedRate < 0) {
      return res.status(400).json({ error: 'rate must be a non-negative number' });
    }
    rate = parsedRate;
  }

  try {
    const charge = calculateDues({
      lengthM: arrival.lengthM,
      from: assignment.from,
      to: assignment.to,
      rate,
    });

    return res.json({
      arrivalId: arrival.id,
      vesselName: arrival.vesselName,
      berthId: assignment.berthId,
      charge,
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

module.exports = router;
