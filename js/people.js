// =========================================================
// people.js : passengers. They come out of the station building (or up the
// stairs of an elevated station), walk to a waiting spot, cross to the other
// platform through the underpass / footbridge if needed, board trains that
// dwell at their platform, and alighting passengers walk out.
// All walking happens in the station's local frame (see stationInfo in track.js).
// =========================================================
import * as THREE from 'three';
import { layout, DEFS, stationInfo, toWorld, PLAT_H } from './track.js';
import { sim, pointBehind, CAR_LEN, CAR_GAP, doorOffsets, DOOR_OPEN_DELAY, DOOR_MOVE, DOOR_CLOSE_AT } from './sim.js';
import { R } from './render.js';

const MAX = 1500;
const SPEED = 0.45;            // walking speed (units / s)
const PALETTE = [0x2c6a5c, 0xd0644f, 0x3e6fb0, 0xe3a13a, 0x7a5aa6, 0x4c5560, 0xf2efe8, 0x8fb8a8, 0xc98a6b, 0x5c87c9];

export const people = {
  list: [], nextId: 1,
  volume: 1,                   // 0..2 multiplier of arrival rate
  stats: { boarded: 0, alighted: 0 },
  dwellKey: new Map(),         // train id -> "pid:track" while dwelling
};

const rand = (a, b) => a + Math.random() * (b - a);

// ---------- local paths ----------
const entryOf = (info) => Math.max(0, info.entry);
const noEntryPlat = (info) => !info.elevated && info.entry < 0;   // only island platforms: enter via the crossing
function entryPath(info) {
  const pA = info.plats[entryOf(info)];
  if (info.elevated) {
    const x0 = info.L - 0.4, xb = x0 + info.stairRun;
    return { spawn: { x: xb + 0.8, z: pA.zStair, y: -layoutY(info) }, pts: [{ x: xb, z: pA.zStair, y: -layoutY(info) }, { x: x0, z: pA.zStair, y: PLAT_H }] };
  }
  if (noEntryPlat(info)) {
    // out of the station building beside track 1, along the stairs to the crossing level
    const x = info.xu, z = info.bz + rand(-0.15, 0.15), y = info.yX;
    const spawn = info.cross === 'bridge' ? { x: x + 2.3, z, y: 0 } : { x: x + 2.6, z, y: 0 };
    return { spawn, pts: [{ x: x + 2.1, z, y: 0 }, { x: x + 0.15, z, y }, { x: x - 0.2, z, y }] };
  }
  // ground: door of the station building on the back edge of platform A
  return { spawn: { x: info.doorX + rand(-0.3, 0.3), z: pA.zBack - pA.side * 0.12, y: PLAT_H }, pts: [] };
}
const layoutY = (info) => info._y;   // base height of the station (set in getInfo)

function crossPath(info, a, b) {
  const A = info.plats[a], B = info.plats[b];
  // two halves of the same island platform: just walk across
  if (A.island && B.island && Math.abs(A.zBack - B.zBack) < 0.01) return [];
  const x = info.xu, y = info.yX;
  // keep to one side of the stairs (each person a little different), queue in front of the top step
  const o = rand(-0.17, 0.17);
  const za = A.zStair + o, zb = B.zStair - o;
  if (info.cross !== 'under') {
    return [
      { x: x + 2.1, z: za, y: PLAT_H }, { x: x + 0.15, z: za, y }, { x: x - 0.2, z: za, y },
      { x: x - 0.2, z: zb, y }, { x: x + 0.15, z: zb, y }, { x: x + 2.1, z: zb, y: PLAT_H },
    ];
  }
  return [
    { x: x + 2.55, z: za, y: PLAT_H, stair: 1 }, { x: x + 2.1, z: za, y: PLAT_H, stair: 1 },
    { x: x + 0.15, z: za, y }, { x: x - 0.2, z: za, y },
    { x: x - 0.2, z: zb, y }, { x: x + 0.15, z: zb, y },
    { x: x + 2.1, z: zb, y: PLAT_H, stair: 1 }, { x: x + 2.55, z: zb, y: PLAT_H, stair: 1 },
  ];
}

/** From the crossing level (at the building end) up the stairs of platform k. */
function fromCrossing(info, k) {
  const B = info.plats[k], x = info.xu, y = info.yX, zb = B.zStair + rand(-0.17, 0.17);
  if (info.cross !== 'under') return [{ x: x - 0.2, z: zb, y }, { x: x + 0.15, z: zb, y }, { x: x + 2.1, z: zb, y: PLAT_H }];
  return [{ x: x - 0.2, z: zb, y }, { x: x + 0.15, z: zb, y }, { x: x + 2.1, z: zb, y: PLAT_H, stair: 1 }, { x: x + 2.55, z: zb, y: PLAT_H, stair: 1 }];
}

// The stair wells are open holes in the platform: walking paths go around them along the track
// side of the hole, never across it.
function wells(info) {
  if (info.cross !== 'under') return [];
  return info.plats.map(P => ({
    x0: info.xu, x1: info.xu + 2.25,
    z0: Math.min(P.zStair - 0.45, P.zStair + 0.45), z1: Math.max(P.zStair - 0.45, P.zStair + 0.45),
    lane: P.zc - P.side * 0.42, xa: info.xu - 0.2, xb: info.xu + 2.45,
  }));
}
function hitsWell(a, b, w) {
  for (let i = 1; i <= 24; i++) {
    const t = i / 24, x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
    if (x > w.x0 && x < w.x1 && z > w.z0 && z < w.z1) return true;
  }
  return false;
}
function routeAround(info, start, pts) {
  const ws = wells(info);
  if (!ws.length) return pts;
  const out = [];
  let prev = start;
  for (const q of pts) {
    const flat = Math.abs(prev.y - PLAT_H) < 1e-3 && Math.abs(q.y - PLAT_H) < 1e-3;
    if (flat && !(prev.stair && q.stair)) {
      for (const w of ws) {
        if (!hitsWell(prev, q, w)) continue;
        const mid = (w.x0 + w.x1) / 2;
        const ea = prev.x < mid ? w.xa : w.xb, eb = q.x < mid ? w.xa : w.xb;
        const lz = w.lane + rand(-0.08, 0.08);
        out.push({ x: ea, z: lz, y: PLAT_H });
        if (eb !== ea) out.push({ x: eb, z: lz, y: PLAT_H });
        break;
      }
    }
    out.push(q);
    prev = q;
  }
  return out;
}

function waitSpot(info, k) {
  const P = info.plats[k];
  let x;
  for (let i = 0; i < 20; i++) {
    x = rand(0.7, info.L - 0.7);
    const inCross = info.cross !== 'none' && x > info.xu - 0.6 && x < info.xu + 2.5;
    const inEndStair = info.elevated && k === entryOf(info) && x > info.L - 1.3;
    const atDoor = !info.elevated && k === info.entry && Math.abs(x - info.doorX) < 0.5;
    if (!inCross && !inEndStair && !atDoor) break;
  }
  return { x, z: P.zEdge + P.side * rand(0.28, 0.7), y: PLAT_H };
}

function exitPath(info, k) {
  const pts = [];
  const e = entryPath(info);
  if (noEntryPlat(info)) { pts.push(...fromCrossing(info, k).reverse(), ...e.pts.slice().reverse(), e.spawn); return pts; }
  const E = entryOf(info);
  if (k !== E) pts.push(...crossPath(info, k, E));
  if (info.elevated) { pts.push(...e.pts.slice().reverse(), e.spawn); }
  else pts.push({ x: info.doorX + rand(-0.3, 0.3), z: info.plats[E].zBack - info.plats[E].side * 0.1, y: PLAT_H });
  return pts;
}

const infoCache = new Map();
function getInfo(p) {
  const key = p.id + ':' + p.version + ':' + p.cross + ':' + p.y + ':' + p.x + ':' + p.z + ':' + p.rot;
  let c = infoCache.get(p.id);
  if (!c || c.key !== key) { c = { key, info: stationInfo(p) }; c.info._y = p.y; infoCache.set(p.id, c); }
  return c.info;
}

// ---------- spawning ----------
function spawn(p, info) {
  if (people.list.length >= MAX) return;
  const k = Math.floor(Math.random() * info.plats.length);
  const e = entryPath(info);
  const pts = [...e.pts];
  if (noEntryPlat(info)) pts.push(...fromCrossing(info, k));
  else if (k !== entryOf(info)) pts.push(...crossPath(info, entryOf(info), k));
  pts.push(waitSpot(info, k));
  people.list.push({
    id: people.nextId++, pid: p.id, plat: k, pos: { ...e.spawn }, pts: routeAround(info, e.spawn, pts), state: 'toWait',
    speed: SPEED * rand(0.8, 1.2), color: PALETTE[Math.floor(Math.random() * PALETTE.length)],
    h: rand(0.92, 1.08), phase: Math.random() * 6, heading: 0, delay: 0,
  });
}

/** World → station local (x along, z lateral). */
function toLocal(p, w) {
  const c = Math.cos(p.rot), s = Math.sin(p.rot);
  const dx = w.x - p.x, dz = w.z - p.z;
  return { x: dx * c + dz * s, z: -dx * s + dz * c };
}

function doorsOf(t, p, P) {
  const out = [];
  // the same door positions the renderer animates (3 double doors a side on the real car)
  const L = stationInfo(p).L;
  for (let c = 0; c < t.cars; c++) {
    const off = c * (CAR_LEN + CAR_GAP);
    for (const d of doorOffsets(c, t.cars)) {
      const l = toLocal(p, pointBehind(t, off + d));
      out.push({ x: l.x, zTrack: l.z, zPlat: P.zEdge + P.side * 0.14 });
    }
  }
  // only doors that open onto the platform
  const on = out.filter(d => d.x > 0.25 && d.x < L - 0.25);
  return on.length ? on : out;
}

// ---------- per frame ----------
export function stepPeople(dt) {
  // arrivals
  for (const p of layout.pieces.values()) {
    if (!DEFS[p.type].isStation) continue;
    const info = getInfo(p);
    const rate = (p.paxRate ?? 14) * people.volume / 60; // people per second
    const waiting = people.list.filter(q => q.pid === p.id && (q.state === 'wait' || q.state === 'toWait')).length;
    if (waiting < 18 * info.plats.length && Math.random() < rate * dt) spawn(p, info);
  }

  // train events: start / end of dwell at a station track
  const live = new Set();
  for (const t of sim.trains) {
    live.add(t.id);
    const head = t.segs[t.segs.length - 1];
    const p = layout.pieces.get(head.pid);
    const isSt = t.state === 'dwell' && p && DEFS[p.type].isStation;
    const key = isSt ? p.id + ':' + head.pi : null;
    const prev = people.dwellKey.get(t.id) || null;
    if (key !== prev) {
      if (prev) endDwell(t, prev);
      if (key) startDwell(t, p, head.pi);
      people.dwellKey.set(t.id, key);
    }
    if (key) boardTick(t, p, head.pi, dt);
    stepDoors(t, !!key, dt);
  }
  for (const id of people.dwellKey.keys()) if (!live.has(id)) people.dwellKey.delete(id);

  // movement
  const keep = [];
  for (const q of people.list) {
    if (!layout.pieces.has(q.pid)) continue;
    if (q.delay > 0) { q.delay -= dt; keep.push(q); continue; }
    q.hidden = false;
    let step = q.speed * dt;
    q.walking = q.pts.length > 0;
    while (step > 0 && q.pts.length) {
      const g = q.pts[0];
      const dx = g.x - q.pos.x, dz = g.z - q.pos.z, dy = g.y - q.pos.y;
      const d = Math.hypot(dx, dz, dy);
      if (d > 1e-4 && Math.hypot(dx, dz) > 1e-4) q.heading = Math.atan2(dz, dx);
      if (d <= step) { q.pos = { ...g }; q.pts.shift(); step -= d; }
      else { q.pos.x += dx / d * step; q.pos.z += dz / d * step; q.pos.y += dy / d * step; step = 0; }
    }
    if (!q.pts.length) {
      if (q.state === 'toWait') q.state = 'wait';
      else if (q.state === 'board') {
        const t = sim.trains.find(x => x.id === q.tid);
        if (t) { t.load = (t.load || 0) + 1; people.stats.boarded++; }
        continue; // gone into the train
      } else if (q.state === 'exit') { people.stats.alighted++; continue; }
    }
    keep.push(q);
  }
  people.list = keep;
}

function startDwell(t, p, track) {
  const info = getInfo(p);
  const k = info.plats.findIndex(P => P.track === track);
  if (k < 0) return;
  const P = info.plats[k];
  const doors = doorsOf(t, p, P);
  // doors open on the platform side. Station local +z is right of the station's +x, so for a train
  // running against the station direction the platform is on the other hand.
  t.doorSide = P.side * (t.segs[t.segs.length - 1].dir === 1 ? 1 : -1);
  t._dwellAge = 0;
  const openAt = DOOR_OPEN_DELAY + DOOR_MOVE * 0.8;   // people step out once the doors are (almost) open
  // alighting
  const n = Math.min(t.load || 0, Math.round((t.load || 0) * rand(0.3, 0.6)));
  t.load = (t.load || 0) - n;
  for (let i = 0; i < n && people.list.length < MAX; i++) {
    const d = doors[i % doors.length];
    people.list.push({
      id: people.nextId++, pid: p.id, plat: k, pos: { x: d.x, z: d.zTrack + (P.zEdge - d.zTrack) * 0.35, y: PLAT_H },
      pts: routeAround(info, { x: d.x, z: d.zPlat, y: PLAT_H }, [{ x: d.x + rand(-0.15, 0.15), z: d.zPlat + P.side * 0.3, y: PLAT_H }, ...exitPath(info, k)]),
      state: 'exit', speed: SPEED * rand(0.9, 1.25), color: PALETTE[Math.floor(Math.random() * PALETTE.length)],
      h: rand(0.92, 1.08), phase: Math.random() * 6, heading: 0, delay: openAt + Math.floor(i / doors.length) * 0.55 + rand(0, 0.3),
      hidden: true,   // inside the car until the doors are open
    });
  }
  // boarders wait beside the doors until the people getting off are out
  t._boardWait = openAt + 0.6 + Math.ceil(n / Math.max(1, doors.length)) * 0.55;
}

function boardTick(t, p, track, dt) {
  t._boardWait = (t._boardWait || 0) - dt;
  if (t._boardWait > 0) return;
  if (t.dwellT <= DOOR_CLOSE_AT) { doorsClosing(t); return; }
  const info = getInfo(p);
  const k = info.plats.findIndex(P => P.track === track);
  if (k < 0) return;
  const P = info.plats[k];
  const cap = t.cars * 40;
  let doors = null;
  for (const q of people.list) {
    if (q.pid !== p.id || q.plat !== k || q.state !== 'wait') continue;
    if ((t.load || 0) + people.list.filter(x => x.tid === t.id && x.state === 'board').length >= cap) break;
    doors = doors || doorsOf(t, p, P);
    let best = doors[0];
    for (const d of doors) if (Math.abs(d.x - q.pos.x) < Math.abs(best.x - q.pos.x)) best = d;
    q.state = 'board'; q.tid = t.id;
    // walk to the platform edge in front of the doorway, then through it into the car
    const edge = P.zEdge + P.side * 0.02;
    q.pts = routeAround(info, q.pos, [{ x: best.x + rand(-0.1, 0.1), z: best.zPlat, y: PLAT_H }, { x: best.x + rand(-0.05, 0.05), z: edge, y: PLAT_H }, { x: best.x, z: best.zTrack + (edge - best.zTrack) * 0.45, y: PLAT_H }]);
    q.delay = rand(0, 0.8);
  }
}

/** Door animation: open a moment after stopping, close before the dwell ends. */
function stepDoors(t, dwelling, dt) {
  let target = 0;
  if (dwelling) {
    t._dwellAge = (t._dwellAge || 0) + dt;
    if (t._dwellAge > DOOR_OPEN_DELAY && t.dwellT > DOOR_CLOSE_AT - DOOR_MOVE) target = 1;
  }
  const v = t.doorOpen || 0;
  t.doorOpen = target > v ? Math.min(1, v + dt / DOOR_MOVE) : Math.max(0, v - dt / DOOR_MOVE);
  if (!dwelling && t.doorOpen === 0) t.doorSide = 0;
}
/** Doors are about to close: whoever is not yet at the doorway waits for the next train. */
function doorsClosing(t) {
  for (const q of people.list) {
    if (q.tid !== t.id || q.state !== 'board' || q.pts.length < 3) continue;
    const pp = layout.pieces.get(q.pid); if (!pp) continue;
    q.state = 'toWait'; q.tid = null; q.pts = routeAround(getInfo(pp), q.pos, [waitSpot(getInfo(pp), q.plat)]);
  }
}

function endDwell(t, key) {
  // anyone still walking to the doors missed the train: go back and wait
  const pid = +key.split(':')[0];
  const p = layout.pieces.get(pid);
  if (!p) return;
  const info = getInfo(p);
  for (const q of people.list) {
    if (q.tid === t.id && q.state === 'board') { q.state = 'toWait'; q.tid = null; q.pts = routeAround(info, q.pos, [waitSpot(info, q.plat)]); }
  }
}

export function waitingAt(pid) {
  const out = [];
  for (const q of people.list) if (q.pid === pid && (q.state === 'wait' || q.state === 'toWait')) out[q.plat] = (out[q.plat] || 0) + 1;
  return out;
}
export function totals() {
  let waiting = 0;
  for (const q of people.list) if (q.state === 'wait' || q.state === 'toWait' || q.state === 'board') waiting++;
  const onboard = sim.trains.reduce((a, t) => a + (t.load || 0), 0);
  return { waiting, onboard, alighted: people.stats.alighted };
}
export function clearPeople() { people.list = []; people.dwellKey.clear(); }

// ---------- rendering (instanced) ----------
let bodies = null, heads = null, legs = null;
const lq = new THREE.Quaternion(), off = new THREE.Vector3(), side3 = new THREE.Vector3();
const m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), v3 = new THREE.Vector3(), sc = new THREE.Vector3(), e3 = new THREE.Euler(), col = new THREE.Color();
const skin = [0xf1c8a4, 0xd9a47e, 0xb7835f, 0x8d5e40];

export function initPeopleMeshes() {
  bodies = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.072, 0.1, 4, 10), new THREE.MeshStandardMaterial({ roughness: 0.7 }), MAX);
  legs = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.028, 0.13, 3, 6), new THREE.MeshStandardMaterial({ color: 0x2f3438, roughness: 0.8 }), MAX * 2);
  heads = new THREE.InstancedMesh(new THREE.SphereGeometry(0.062, 12, 10), new THREE.MeshStandardMaterial({ roughness: 0.6 }), MAX);
  for (const m of [bodies, heads, legs]) { m.castShadow = true; m.count = 0; m.frustumCulled = false; R.scene.add(m); }
}

export function renderPeople(time) {
  if (!bodies) return;
  let i = 0;
  for (const q of people.list) {
    const p = layout.pieces.get(q.pid);
    if (!p || q.hidden) continue;
    const w = toWorld(p, { x: q.pos.x, z: q.pos.z, y: q.pos.y, h: 0 });
    const bob = q.walking && q.delay <= 0 ? Math.abs(Math.sin(time * 9 + q.phase)) * 0.025 : 0;
    const yaw = -(p.rot + q.heading);
    e3.set(0, yaw, 0); q4.setFromEuler(e3);
    sc.set(1, q.h, 1);
    v3.set(w.x, w.y + 0.255 * q.h + bob, w.z);
    bodies.setMatrixAt(i, m4.compose(v3, q4, sc));
    // legs: pivot at the hip, swing around the sideways axis while walking
    const sw = q.walking && q.delay <= 0 ? Math.sin(time * 9 + q.phase) * 0.55 : 0;
    for (let k = 0; k < 2; k++) {
      const side = k ? 1 : -1;
      e3.set(0, yaw, sw * side, 'YXZ'); lq.setFromEuler(e3);
      off.set(0, -0.085 * q.h, 0).applyQuaternion(lq);
      side3.set(0, 0, side * 0.034).applyQuaternion(q4);
      v3.set(w.x + side3.x + off.x, w.y + 0.17 * q.h + bob + off.y, w.z + side3.z + off.z);
      legs.setMatrixAt(i * 2 + k, m4.compose(v3, lq, sc.set(1, q.h, 1)));
    }
    e3.set(0, yaw, 0, 'YXZ');
    sc.set(1, 1, 1);
    bodies.setColorAt(i, col.setHex(q.color));
    v3.set(w.x, w.y + 0.41 * q.h + bob, w.z);
    sc.set(1, 1, 1);
    heads.setMatrixAt(i, m4.compose(v3, q4, sc));
    heads.setColorAt(i, col.setHex(skin[q.id % skin.length]));
    i++;
  }
  bodies.count = heads.count = i; legs.count = i * 2;
  bodies.instanceMatrix.needsUpdate = heads.instanceMatrix.needsUpdate = legs.instanceMatrix.needsUpdate = true;
  if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true;
  if (heads.instanceColor) heads.instanceColor.needsUpdate = true;
}
