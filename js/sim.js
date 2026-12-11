// =========================================================
// sim.js : trains, routes (stop at station N seconds), movement
// A train = list of segs it occupies (oldest first) + headS (distance of the
// head into the last seg). Cars are placed by walking back from the head.
// =========================================================
import {
  layout, DEFS, segLen, segPoint, nextSegDefault, prevSegDefault, flip, sameSeg, segValid, findPath,
} from './track.js';

export let CAR_LEN = 1.9;   // car length; replaced by models/meta.json when a real model is loaded
export function setCarLen(v) { if (v > 0.5 && v < 20) CAR_LEN = v; }
export const CAR_GAP = 0.25;

// Passenger doors. The real Red Line car (models/meta.json) has 3 double doors a side at these
// positions along the car (model units, + = towards the car's front); the toy car has 2.
// Door centres measured from the door outlines in the models (z along the car, + = front).
// The cab car's doors sit a little further back than the middle car's; the tail is the cab car turned round.
const DOOR_Z = { car: [1.679, -0.015, -1.709], lead: [1.731, 0.043, -1.645] };
export const doorZ = (kind) => kind === 'tail' ? DOOR_Z.lead.map(z => -z) : DOOR_Z[kind] || DOOR_Z.car;
export const DOOR_W = 0.373, DOOR_Y0 = 0.32, DOOR_Y1 = 0.8;
export const hasRealDoors = () => CAR_LEN > 3;
/** Door centres of car c (of n) as distances from that car's front end. */
export function doorOffsets(c = 1, n = 3) {
  if (!hasRealDoors()) return [0.45, CAR_LEN - 0.45];
  const kind = c === 0 ? 'lead' : c === n - 1 ? 'tail' : 'car';
  return doorZ(kind).map(z => CAR_LEN / 2 - z);
}
// door timing during a dwell (seconds)
export const DOOR_OPEN_DELAY = 0.5, DOOR_MOVE = 1.1, DOOR_CLOSE_AT = 2.4;
const ACCEL = 1.6;        // units/s^2
const DECEL = 2.2;
const SAFE_GAP = 1.6;     // distance kept to the train ahead
export const TRAIN_COLORS = ['#c8202b', '#f2f0ec', '#3e6fb0', '#2c6a5c', '#e3a13a', '#4c5560'];

export const sim = {
  trains: [],
  nextId: 1,
  time: 0,
};

/** Number painted on car c: the user's number, else train 1 = 1011, 1012, ... train 2 = 1021, ... */
export function carNo(t, c) {
  const v = t.carNos?.[c];
  return v != null && String(v).trim() ? String(v).trim().slice(0, 8) : String(1000 + (t.id % 100) * 10 + c + 1);
}

export const trainLength = (t) => t.cars * CAR_LEN + (t.cars - 1) * CAR_GAP;

export function createTrain(seg, opts = {}) {
  const t = {
    id: opts.id || sim.nextId++,
    name: opts.name || 'ขบวน ' + (sim.trains.length + 1),
    color: opts.color || TRAIN_COLORS[(sim.trains.length) % TRAIN_COLORS.length],
    cars: opts.cars || 3,
    vmax: opts.vmax || 5,
    v: 0,
    segs: [seg],
    headS: opts.headS ?? segLen(seg),
    running: opts.running ?? false,
    route: opts.route || { stops: [], loop: true },
    ri: opts.ri || 0,
    state: 'stop',        // stop | run | dwell | wait | end | idle
    dwellT: 0,
    plan: null, planIdx: 0,
    msg: '',
    carPts: [],
    load: opts.load || 0,
    carNos: Array.isArray(opts.carNos) ? opts.carNos.slice() : [],   // custom car numbers; empty = default
  };
  if (t.id >= sim.nextId) sim.nextId = t.id + 1;
  if (opts.segs) { t.segs = opts.segs; } else { fillBehind(t); }
  sim.trains.push(t);
  return t;
}

/** Extend the seg history backwards so the whole train has track under it. */
function fillBehind(t) {
  const need = trainLength(t) + 1;
  let cover = t.headS;
  for (let i = 0; i < t.segs.length - 1; i++) cover += segLen(t.segs[i]);
  let guard = 0;
  while (cover < need && guard++ < 200) {
    const p = prevSegDefault(t.segs[0]);
    if (!p) break;
    t.segs.unshift(p);
    cover += segLen(p);
  }
}

export function removeTrain(id) {
  sim.trains = sim.trains.filter(t => t.id !== id);
}

/** Point `d` units behind the head. */
export function pointBehind(t, d) {
  let i = t.segs.length - 1, s = t.headS - d;
  while (s < 0 && i > 0) { i--; s += segLen(t.segs[i]); }
  return segPoint(t.segs[i], Math.max(0, s));
}

/** Next seg for this train: planned route first, then switch settings. */
function nextFor(t, seg, pIdx) {
  if (t.plan && pIdx + 1 < t.plan.length && sameSeg(t.plan[pIdx], seg)) return { seg: t.plan[pIdx + 1], planned: true };
  if (t.plan && pIdx + 1 >= t.plan.length && sameSeg(t.plan[pIdx], seg)) return { seg: nextSegDefault(seg), planned: false, beyond: true };
  return { seg: nextSegDefault(seg), planned: false };
}

/** Move the head forward by ds along the track. Returns distance actually moved. */
function advance(t, ds) {
  let moved = 0;
  while (ds > 1e-9) {
    const cur = t.segs[t.segs.length - 1];
    const L = segLen(cur);
    const room = L - t.headS;
    if (ds <= room) { t.headS += ds; moved += ds; break; }
    const nx = nextFor(t, cur, t.planIdx);
    if (!nx.seg) { moved += room; t.headS = L; break; }
    moved += room; ds -= room;
    t.segs.push(nx.seg);
    t.headS = 0;
    if (nx.planned) t.planIdx++;
    // throw the switch so the scene shows where the train goes
    const p = layout.pieces.get(nx.seg.pid);
    if (DEFS[p.type].isSwitch && p.state !== nx.seg.pi) { p.state = nx.seg.pi; layout.switchVersion = (layout.switchVersion || 0) + 1; }
  }
  // trim history no longer under the train
  const need = trainLength(t) + 2;
  let cover = t.headS;
  for (let i = 0; i < t.segs.length - 1; i++) cover += segLen(t.segs[i]);
  while (t.segs.length > 1 && cover - segLen(t.segs[0]) >= need) { cover -= segLen(t.segs[0]); t.segs.shift(); }
  return moved;
}

/** Walk ahead without moving: distance to track end + list of {seg, offset}. */
function scanAhead(t, maxD) {
  let seg = t.segs[t.segs.length - 1], pIdx = t.planIdx, start = -t.headS;
  const list = [];
  let endDist = Infinity, guard = 0;
  while (guard++ < 400) {
    const L = segLen(seg);
    list.push({ seg, offset: start, L });
    if (start + L >= maxD) break;
    const nx = nextFor(t, seg, pIdx);
    if (!nx.seg) { endDist = start + L; break; }
    if (nx.planned) pIdx++;
    seg = nx.seg; start += L;
  }
  return { list, endDist };
}

/** Distance from head to the first point that touches another train. */
function obstacleDistance(t, scan, maxD) {
  const others = sim.trains.filter(o => o !== t && o.carPts.length);
  if (!others.length) return Infinity;
  for (let d = 0.3; d <= maxD; d += 0.45) {
    const e = scan.list.find(x => d >= x.offset && d <= x.offset + x.L);
    if (!e) break;
    const p = segPoint(e.seg, d - e.offset);
    for (const o of others) {
      for (const q of o.carPts) {
        const dx = p.x - q.x, dz = p.z - q.z, dy = p.y - q.y;
        if (dx * dx + dz * dz + dy * dy * 4 < 0.81) return d;
      }
    }
  }
  return Infinity;
}

/** Remaining distance to the planned stop point (train centred on the platform). */
function distanceToStop(t) {
  if (!t.plan || t.planOpen) return Infinity;
  const goal = t.plan[t.plan.length - 1];
  const L = segLen(goal);
  const stopS = Math.min(L - 0.3, (L + trainLength(t)) / 2);
  if (t.planIdx >= t.plan.length - 1) return stopS - t.headS;
  let d = segLen(t.plan[t.planIdx]) - t.headS;
  for (let i = t.planIdx + 1; i < t.plan.length - 1; i++) d += segLen(t.plan[i]);
  return d + stopS;
}

/** Turn the train around (the tail becomes the head). */
export function reverseTrain(t) {
  const L = trainLength(t);
  let i = t.segs.length - 1, rem = L - t.headS, tailS;
  if (rem <= 0) tailS = t.headS - L;
  else {
    i--;
    while (i >= 0) { const l = segLen(t.segs[i]); if (rem <= l) { tailS = l - rem; break; } rem -= l; i--; }
    if (i < 0) { i = 0; tailS = 0; }
  }
  const part = t.segs.slice(i).reverse().map(flip);
  t.segs = part;
  t.headS = segLen(part[part.length - 1]) - tailS;
  t.plan = null; t.planIdx = 0; t.v = 0;
  fillBehind(t);
}

const stationName = (pid) => { const p = layout.pieces.get(pid); return p ? (p.name || DEFS[p.type].label) : 'สถานี'; };

/** Plan a route to the current stop. Tries forward, then turns around. */
/**
 * Route model: t.route.stops = [{pid, dwell, pass?, track?}]
 *  - pass: true  -> a waypoint the train runs through without stopping (any piece)
 *  - track: n    -> force track n of a multi-track station (null = automatic)
 */

/** One leg from seg `start` to stop `s`. Returns segs (starting with start) or null. */
function findLeg(t, start, s, startIn) {
  const piece = layout.pieces.get(s.pid);
  if (!piece) return null;
  const def = DEFS[piece.type];
  const multi = def.paths.length > 1;
  const tracks = s.track != null && def.paths[s.track] ? [s.track] : def.paths.map((_, i) => i);
  const occupied = (pi) => sim.trains.some(o => o !== t && o.segs.some(x => x.pid === s.pid && x.pi === pi));
  const score = (pi) => (!def.isStation || s.pass) ? 0
    : (occupied(pi) ? 1000 : 0) - (sim.trackScore ? sim.trackScore(s.pid, pi) : 0);
  let best = null;
  for (const pi of tracks) {
    const p = findPath(start, s.pid, startIn && start.pid === s.pid && start.pi === pi, multi ? pi : null);
    if (p) {
      const cost = score(pi) + p.reduce((a, x) => a + segLen(x), 0) * 0.5;
      if (!best || cost < best.cost) best = { p, cost };
    }
    if (!multi) break;
  }
  return best ? best.p : null;
}

/** Plan from `start` through pass-through waypoints up to the next real stop. */
function buildPlan(t, start, idx, useHead) {
  const stops = t.route.stops, n = stops.length;
  let plan = [start];
  const L = segLen(start);
  const stopS = Math.min(L - 0.3, (L + trainLength(t)) / 2);
  for (let k = 0; k < n; k++) {
    const s = stops[idx];
    const startIn = useHead && plan.length === 1 && start.pid === s.pid && t.headS < stopS - 0.4;
    const leg = findLeg(t, plan[plan.length - 1], s, startIn);
    if (!leg) return { fail: s };
    plan = plan.concat(leg.slice(1));
    if (!s.pass) return { plan, ri: idx, open: false };
    if (idx + 1 >= n && !t.route.loop) return { plan, ri: idx, open: false };
    idx = (idx + 1) % n;
  }
  return { plan, ri: (idx - 1 + n) % n, open: true }; // only waypoints: keep circulating
}

const stopLabel = (s) => (s.pass ? 'จุดผ่าน ' : '') + stationName(s.pid);

export function planToCurrentStop(t) {
  if (!t.route.stops[t.ri]) { t.plan = null; return false; }
  let fail = null;
  const tryPlan = () => {
    const r = buildPlan(t, t.segs[t.segs.length - 1], t.ri, true);
    if (!r.plan) { fail = r.fail; return false; }
    t.plan = r.plan; t.planIdx = 0; t.ri = r.ri; t.planOpen = r.open;
    return true;
  };
  if (tryPlan()) return true;
  reverseTrain(t);
  if (tryPlan()) return true;
  reverseTrain(t);
  t.plan = null;
  t.state = 'idle';
  t.msg = 'หาทางไป ' + stopLabel(fail || t.route.stops[t.ri]) + ' ไม่ได้';
  return false;
}

/** Keep an all-waypoint route going by appending the next cycle. */
function extendOpenPlan(t) {
  const n = t.route.stops.length;
  const r = buildPlan(t, t.plan[t.plan.length - 1], (t.ri + 1) % n, false);
  if (!r.plan) { t.planOpen = false; return; }
  t.plan = t.plan.slice(t.planIdx).concat(r.plan.slice(1));
  t.planIdx = 0; t.ri = r.ri; t.planOpen = r.open;
}

/** Whole route as segs from the train's head, for drawing the preview line. */
export function routePreview(t) {
  const n = t.route.stops.length;
  if (!n || !t.segs.length) return null;
  let start = t.segs[t.segs.length - 1], idx = t.ri;
  let out = [start];
  for (let k = 0; k < n; k++) {
    const s = t.route.stops[idx];
    const leg = findLeg(t, out[out.length - 1], s, k === 0 && start.pid === s.pid);
    if (!leg) break;
    out = out.concat(leg.slice(1));
    idx = (idx + 1) % n;
    if (idx === 0 && !t.route.loop) break;
  }
  return out;
}

export function startTrain(t) {
  t.running = true;
  t.msg = '';
  t.route.stops = t.route.stops.filter(s => layout.pieces.has(s.pid));
  if (t.route.stops.length) {
    if (t.ri >= t.route.stops.length) t.ri = 0;
    planToCurrentStop(t);
    if (t.plan) t.state = 'run';
  } else {
    t.plan = null;
    t.state = 'run';
  }
}
export function stopTrain(t) { t.running = false; t.state = 'stop'; }

function arrive(t) {
  const stop = t.route.stops[t.ri];
  t.v = 0;
  t.state = 'dwell';
  t.dwellT = stop.pass ? 0 : Math.max(0, +stop.dwell || 0);
  t.plan = null;
}

function departNext(t) {
  const n = t.route.stops.length;
  if (t.ri + 1 >= n && !t.route.loop) { t.state = 'end'; t.running = false; t.msg = 'ครบเส้นทางแล้ว'; return; }
  if (n === 1) { t.state = 'end'; t.running = false; t.msg = 'มีจุดจอดเดียว'; return; }
  t.ri = (t.ri + 1) % n;
  if (planToCurrentStop(t)) t.state = 'run';
}

/** Validate trains after the layout changed (pieces deleted etc.). */
export function sanitizeTrains() {
  sim.trains = sim.trains.filter(t => t.segs.length && t.segs.every(segValid));
  for (const t of sim.trains) {
    t.route.stops = t.route.stops.filter(s => layout.pieces.has(s.pid));
    if (t.plan && !t.plan.every(segValid)) { t.plan = null; if (t.running) startTrain(t); }
  }
}

export function stepSim(dt) {
  sim.time += dt;
  for (const t of sim.trains) {
    if (t.state === 'dwell') {
      t.dwellT -= dt;
      // depart once the dwell is over and the doors are shut
      if (t.dwellT <= 0 && !(t.doorOpen > 0.02)) departNext(t);
      continue;
    }
    if (!t.running || t.state === 'idle' || t.state === 'end') {
      if (t.v > 0) { t.v = Math.max(0, t.v - DECEL * dt); advance(t, t.v * dt); }
      continue;
    }
    if (t.planOpen && t.plan && t.planIdx >= t.plan.length - 3) extendOpenPlan(t);
    const look = Math.min(40, t.v * t.v / (2 * DECEL) + SAFE_GAP + 3);
    const scan = scanAhead(t, look);
    const stopD = distanceToStop(t);
    const obst = obstacleDistance(t, scan, look) - SAFE_GAP;
    const endD = scan.endDist - 0.2;
    const d = Math.min(stopD, obst, endD);
    const vAllowed = Math.sqrt(2 * DECEL * Math.max(0, d));
    const target = Math.min(t.vmax, vAllowed);
    if (t.v < target) t.v = Math.min(target, t.v + ACCEL * dt);
    else t.v = Math.max(target, t.v - DECEL * 1.5 * dt);
    const step = Math.min(t.v * dt, Math.max(0, d));
    advance(t, step);

    if (t.plan && distanceToStop(t) < 0.03) { arrive(t); continue; }
    if (t.v < 0.05 && d < 0.05) {
      if (obst <= Math.min(stopD, endD) + 0.01) t.state = 'wait';
      else if (!t.plan && endD <= 0.05) t.state = 'end';
    } else if (t.state === 'wait') t.state = 'run';
  }
  // cache car points for collision checks (front/back of each car)
  for (const t of sim.trains) {
    const pts = [];
    for (let c = 0; c < t.cars; c++) {
      const off = c * (CAR_LEN + CAR_GAP);
      pts.push(pointBehind(t, off + 0.1), pointBehind(t, off + CAR_LEN / 2), pointBehind(t, off + CAR_LEN - 0.1));
    }
    t.carPts = pts;
  }
}

/** Human readable status for the UI. */
export function trainStatus(t) {
  const stop = t.route.stops[t.ri];
  switch (t.state) {
    case 'dwell': return { cls: 'dwell', text: 'จอด ' + stationName(stop?.pid) + ' อีก ' + Math.ceil(t.dwellT) + ' วินาที' };
    case 'run': return { cls: 'run', text: stop && t.plan ? 'กำลังไป ' + stationName(stop.pid) : 'กำลังวิ่ง' };
    case 'wait': return { cls: 'warn', text: 'รอทางว่าง' };
    case 'end': return { cls: '', text: t.msg || 'สุดราง' };
    case 'idle': return { cls: 'warn', text: t.msg || 'หยุด' };
    default: return { cls: '', text: 'จอดอยู่' };
  }
}

export function serializeTrains() {
  return sim.trains.map(t => ({
    id: t.id, name: t.name, color: t.color, cars: t.cars, vmax: t.vmax,
    segs: t.segs, headS: t.headS, running: t.running, route: t.route, ri: t.ri, load: t.load || 0, carNos: t.carNos || [],
  }));
}
export function loadTrains(list) {
  sim.trains = []; sim.nextId = 1;
  for (const d of list || []) {
    if (!d.segs?.length || !d.segs.every(segValid)) continue;
    const t = createTrain(d.segs[d.segs.length - 1], { ...d, segs: d.segs, running: false });
    if (d.running) startTrain(t);
  }
}
