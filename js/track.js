// =========================================================
// track.js : piece catalogue, geometry math, layout graph
// Pure logic, no three.js. Units: 1 unit ~ 1 m of model scale.
// Coordinates: x right, z "down" on the map, y up.
// Heading h: direction vector (cos h, sin h) in the x/z plane.
// =========================================================

export const R_STD = 8;                     // standard curve radius
export const R_WIDE = 12;                   // wide curve / switch radius
export const A45 = Math.PI / 4;
export const A22 = Math.PI / 8;
export const S = R_WIDE * Math.sin(A22);    // 4.592: unit straight = switch length, so parallel lines line up
export const LEVEL_H = 1.4;                 // height of one level (elevated track)
export const GAUGE = 0.5;                   // distance between rails
export const LEFT = -1, RIGHT = 1;          // turning side (z grows "down" on the map)

const line = (L, dy = 0, oz = 0) => ({ kind: 'line', L, dy, oz });
export const TRACK_SPACING = 2 * R_WIDE * (1 - Math.cos(A22)); // 1.827, spacing made by switch + wide curve
const arc = (R, ang, side) => ({ kind: 'arc', R, ang, side, L: R * ang, dy: 0 });

// Each path goes from connector `from` to connector `to`. Connector 0 is always the start.
export const DEFS = {
  straight:  { label: 'ทางตรง',        paths: [{ g: line(S), from: 0, to: 1 }] },
  short:     { label: 'ตรงสั้น',        paths: [{ g: line(S / 2), from: 0, to: 1 }] },
  long:      { label: 'ตรงยาว',        paths: [{ g: line(2 * S), from: 0, to: 1 }] },
  curve_l:   { label: 'โค้งซ้าย',       paths: [{ g: arc(R_STD, A45, LEFT), from: 0, to: 1 }] },
  curve_r:   { label: 'โค้งขวา',       paths: [{ g: arc(R_STD, A45, RIGHT), from: 0, to: 1 }] },
  gentle_l:  { label: 'โค้งกว้างซ้าย',  paths: [{ g: arc(R_WIDE, A22, LEFT), from: 0, to: 1 }] },
  gentle_r:  { label: 'โค้งกว้างขวา',  paths: [{ g: arc(R_WIDE, A22, RIGHT), from: 0, to: 1 }] },
  switch_l:  { label: 'ประแจซ้าย',     isSwitch: true, paths: [{ g: line(S), from: 0, to: 1 }, { g: arc(R_WIDE, A22, LEFT), from: 0, to: 2 }] },
  switch_r:  { label: 'ประแจขวา',     isSwitch: true, paths: [{ g: line(S), from: 0, to: 1 }, { g: arc(R_WIDE, A22, RIGHT), from: 0, to: 2 }] },
  ramp_up:   { label: 'ทางลาดขึ้น',    paths: [{ g: line(2 * S, LEVEL_H), from: 0, to: 1 }] },
  ramp_down: { label: 'ทางลาดลง',     paths: [{ g: line(2 * S, -LEVEL_H), from: 0, to: 1 }] },
  station:   { label: 'สถานี',         isStation: true, paths: [{ g: line(2 * S), from: 0, to: 1 }] },
  // two tracks, side platforms on the outside, crossing by underpass or footbridge
  station2:  { label: 'สถานีสองชานชาลา', isStation: true, double: true,
               paths: [{ g: line(2 * S), from: 0, to: 1 }, { g: line(2 * S, 0, TRACK_SPACING), from: 2, to: 3 }] },
  // long versions (4S, about 18 units) fit a 3-car train of the real Red Line model
  station_l: { label: 'สถานียาว',      isStation: true, paths: [{ g: line(4 * S), from: 0, to: 1 }] },
  station2_l: { label: 'สถานีสองชานชาลายาว', isStation: true, double: true,
               paths: [{ g: line(4 * S), from: 0, to: 1 }, { g: line(4 * S, 0, TRACK_SPACING), from: 2, to: 3 }] },
  buffer:    { label: 'กันชนปลายราง',  dead: [1], paths: [{ g: line(1.2), from: 0, to: 1 }] },
};
export const PALETTE_ORDER = ['straight', 'short', 'long', 'curve_l', 'curve_r', 'gentle_l', 'gentle_r',
  'switch_l', 'switch_r', 'ramp_up', 'ramp_down', 'station', 'station2', 'station_l', 'station2_l', 'buffer'];

const smooth = (u) => u * u * (3 - 2 * u);
const smoothD = (u) => 6 * u * (1 - u);

/** Point on a path in the piece's local frame at distance s. Returns {x,z,y,h,slope}. */
export function sampleLocal(g, s) {
  const u = g.L ? Math.min(1, Math.max(0, s / g.L)) : 0;
  const y = g.dy * smooth(u);
  const slope = g.L ? g.dy * smoothD(u) / g.L : 0;
  if (g.kind === 'line') return { x: s, z: g.oz || 0, y, h: 0, slope };
  const t = s / g.R;
  return { x: g.R * Math.sin(t), z: g.side * g.R * (1 - Math.cos(t)), y, h: g.side * t, slope };
}

// Local connectors of each definition: position + OUTWARD heading.
for (const def of Object.values(DEFS)) {
  def.conns = [];
  for (const p of def.paths) {
    const s0 = sampleLocal(p.g, 0), e = sampleLocal(p.g, p.g.L);
    if (!def.conns[p.from]) def.conns[p.from] = { x: s0.x, z: s0.z, y: s0.y, h: s0.h + Math.PI };
    def.conns[p.to] = { x: e.x, z: e.z, y: e.y, h: e.h };
  }
  def.dead = def.dead || [];
}

// =========================================================
// Station layout (local frame: x along track 0..L, z lateral, + = right).
// Shared by the renderer (meshes) and people.js (walking paths) so they agree.
// =========================================================
export const PLAT_OFF = 1.32, PLAT_W = 1.5, PLAT_H = 0.48;
export function stationInfo(p) {
  const def = DEFS[p.type];
  const L = def.paths[0].g.L;
  const double = !!def.double;
  const D = double ? def.paths[1].g.oz : 0;
  const elevated = p.y > 0.5;
  const mk = (track, side, zc) => ({ track, side, zc, zEdge: zc - side * PLAT_W / 2, zStair: zc + side * 0.23, zBack: zc + side * PLAT_W / 2 });
  const plats = [mk(0, -1, -PLAT_OFF)];
  if (double) plats.push(mk(1, 1, D + PLAT_OFF));
  const cross = double ? (p.cross === 'bridge' ? 'bridge' : 'under') : 'none';
  const xu = L * 0.24;                       // where the crossing is
  const yX = cross === 'bridge' ? PLAT_H + 2.3 : -1.1; // crossing floor, relative to track base
  const stairRun = elevated ? (p.y + PLAT_H) * 1.25 : 0; // end stairs from ground (elevated only)
  return { L, D, double, elevated, plats, cross, xu, yX, stairRun, doorX: L / 2 };
}

export function toWorld(piece, lp) {
  const c = Math.cos(piece.rot), s = Math.sin(piece.rot);
  return {
    x: piece.x + lp.x * c - lp.z * s,
    z: piece.z + lp.x * s + lp.z * c,
    y: piece.y + lp.y,
    h: piece.rot + lp.h,
    slope: lp.slope || 0,
  };
}

export const angNorm = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// =========================================================
// Layout state
// =========================================================
export const layout = {
  pieces: new Map(),   // id -> piece
  nextId: 1,
  version: 0,          // bumps on any change (renderer/ui use it)
};

/** piece: {id,type,x,z,y,rot,name?,state?, conns:[world], links:[{pid,c}|null]} */
export function makePiece(type, x, z, y, rot, extra = {}) {
  const p = { id: extra.id || layout.nextId++, type, x, z, y, rot, state: 0, name: '' , ...extra };
  if (p.id >= layout.nextId) layout.nextId = p.id + 1;
  if (DEFS[type].isStation && !p.name) p.name = 'สถานี ' + nextStationLetter();
  computeConns(p);
  return p;
}

function nextStationLetter() {
  const used = new Set([...layout.pieces.values()].filter(p => DEFS[p.type].isStation).map(p => p.name));
  const letters = 'กขคงจฉชซฌญฎฏฐฑฒณดตถทธนบปผฝพฟภมยรลวศษสหฬอฮ';
  for (const ch of letters) if (!used.has('สถานี ' + ch)) return ch;
  return String(used.size + 1);
}

export function computeConns(p) {
  const def = DEFS[p.type];
  p.conns = def.conns.map(lc => toWorld(p, lc));
  p.links = p.conns.map(() => null);
}

/** Placement transform so that connector k of `type` meets open end `end` (world, outward heading). */
export function placementForAttach(type, k, end) {
  const lc = DEFS[type].conns[k];
  const rot = angNorm(end.h + Math.PI - lc.h);
  const c = Math.cos(rot), s = Math.sin(rot);
  return { x: end.x - (lc.x * c - lc.z * s), z: end.z - (lc.x * s + lc.z * c), y: end.y - lc.y, rot };
}

export function addPiece(p) { layout.pieces.set(p.id, p); relink(); return p; }
export function removePiece(id) { layout.pieces.delete(id); relink(); }

/** Rebuild connector links by matching coincident, opposite-facing connectors. */
export function relink() {
  const all = [];
  for (const p of layout.pieces.values()) {
    p.links = p.conns.map(() => null);
    const dead = DEFS[p.type].dead;
    p.conns.forEach((c, i) => { if (!dead.includes(i)) all.push({ p, i, c }); });
  }
  for (let a = 0; a < all.length; a++) {
    for (let b = a + 1; b < all.length; b++) {
      const A = all[a], B = all[b];
      if (A.p === B.p) continue;
      const dx = A.c.x - B.c.x, dz = A.c.z - B.c.z, dy = A.c.y - B.c.y;
      if (dx * dx + dz * dz + dy * dy > 0.0064) continue;
      if (Math.abs(angNorm(A.c.h - B.c.h - Math.PI)) > 0.06) continue;
      A.p.links[A.i] = { pid: B.p.id, c: B.i };
      B.p.links[B.i] = { pid: A.p.id, c: A.i };
    }
  }
  layout.version++;
}

/** All unconnected connectors: [{pid, c, x,y,z,h}] */
export function openEnds() {
  const out = [];
  for (const p of layout.pieces.values()) {
    const dead = DEFS[p.type].dead;
    p.conns.forEach((c, i) => { if (!p.links[i] && !dead.includes(i)) out.push({ pid: p.id, c: i, ...c }); });
  }
  return out;
}

export function stations() {
  return [...layout.pieces.values()].filter(p => DEFS[p.type].isStation);
}

// =========================================================
// Travel graph. A "seg" is one path of one piece travelled in one direction:
// {pid, pi, dir}  dir=+1 from path.from to path.to, -1 the other way.
// =========================================================
export const pathOf = (seg) => DEFS[layout.pieces.get(seg.pid).type].paths[seg.pi];
export const segLen = (seg) => pathOf(seg).g.L;
export const flip = (s) => ({ pid: s.pid, pi: s.pi, dir: -s.dir });
export const sameSeg = (a, b) => a && b && a.pid === b.pid && a.pi === b.pi && a.dir === b.dir;
export const segValid = (s) => layout.pieces.has(s.pid) && !!DEFS[layout.pieces.get(s.pid).type].paths[s.pi];

/** World point at distance s along a seg (in travel direction). */
export function segPoint(seg, s) {
  const p = layout.pieces.get(seg.pid);
  const path = DEFS[p.type].paths[seg.pi];
  const L = path.g.L;
  const u = seg.dir > 0 ? s : L - s;
  const w = toWorld(p, sampleLocal(path.g, Math.min(L, Math.max(0, u))));
  if (seg.dir < 0) { w.h += Math.PI; w.slope = -w.slope; }
  return w;
}

const exitConn = (seg) => { const pa = pathOf(seg); return seg.dir > 0 ? pa.to : pa.from; };

function candidatesFrom(pid, c) {
  const def = DEFS[layout.pieces.get(pid).type];
  const out = [];
  def.paths.forEach((pa, i) => {
    if (pa.from === c) out.push({ pid, pi: i, dir: 1 });
    else if (pa.to === c) out.push({ pid, pi: i, dir: -1 });
  });
  return out;
}

/** Every seg a train could enter after `seg` (2 at a facing switch). */
export function nextSegs(seg) {
  const p = layout.pieces.get(seg.pid);
  const l = p.links[exitConn(seg)];
  return l ? candidatesFrom(l.pid, l.c) : [];
}

/** Next seg following the current switch settings. */
export function nextSegDefault(seg) {
  const c = nextSegs(seg);
  if (c.length <= 1) return c[0] || null;
  const q = layout.pieces.get(c[0].pid);
  return c.find(x => x.pi === q.state) || c[0];
}
export function prevSegDefault(seg) {
  const n = nextSegDefault(flip(seg));
  return n ? flip(n) : null;
}

/**
 * Shortest route (Dijkstra) from the train's current seg to a station piece.
 * Returns an array of segs starting with `start`, or null.
 */
export function findPath(start, goalPid, startRemaining, goalPi = null) {
  const key = (s) => s.pid + ':' + s.pi + ':' + s.dir;
  const isGoal = (s) => s.pid === goalPid && (goalPi == null || s.pi === goalPi);
  if (isGoal(start) && startRemaining) return [start];
  const dist = new Map([[key(start), 0]]);
  const prev = new Map();
  const nodes = new Map([[key(start), start]]);
  const open = [start];
  while (open.length) {
    open.sort((a, b) => dist.get(key(a)) - dist.get(key(b)));
    const cur = open.shift();
    const kc = key(cur);
    if (cur !== start && isGoal(cur)) {
      const out = [cur];
      let k = kc;
      while (prev.has(k)) { k = prev.get(k); out.unshift(nodes.get(k)); }
      return out;
    }
    if (nodes.size > 20000) break;
    for (const n of nextSegs(cur)) {
      const kn = key(n);
      // a full loop back onto the start seg (train standing past its stop point)
      if (kn === key(start) && isGoal(n)) {
        const out = [cur];
        let k = kc;
        while (prev.has(k)) { k = prev.get(k); out.unshift(nodes.get(k)); }
        if (out[0] !== start) out.unshift(start);
        out.push(n);
        return out;
      }
      const d = dist.get(kc) + segLen(cur);
      if (!dist.has(kn) || d < dist.get(kn)) {
        dist.set(kn, d); prev.set(kn, kc); nodes.set(kn, n);
        if (!open.includes(n)) open.push(n);
      }
    }
  }
  return null;
}

// =========================================================
// Serialisation
// =========================================================
export function serializePieces() {
  return [...layout.pieces.values()].map(p => ({
    id: p.id, type: p.type, x: +p.x.toFixed(5), z: +p.z.toFixed(5), y: +p.y.toFixed(5), rot: +p.rot.toFixed(6),
    state: p.state || 0, name: p.name || '', cross: p.cross, paxRate: p.paxRate,
  }));
}
export function loadPieces(list) {
  layout.pieces.clear();
  layout.nextId = 1;
  for (const d of list) {
    if (!DEFS[d.type]) continue;
    const p = makePiece(d.type, d.x, d.z, d.y, d.rot, { id: d.id, state: d.state || 0, name: d.name || '', cross: d.cross, paxRate: d.paxRate });
    layout.pieces.set(p.id, p);
  }
  relink();
}
