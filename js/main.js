// =========================================================
// main.js : app wiring. Tools, input, inspector UI, minimap,
// save/load, demo layout, main loop.
// =========================================================
import * as THREE from 'three';
import {
  layout, DEFS, PALETTE_ORDER, LEVEL_H, S, makePiece, addPiece, removePiece, relink, openEnds, stations,
  placementForAttach, sampleLocal, toWorld, segLen, serializePieces, loadPieces, angNorm, stationInfo, computeConns,
  stationKey, stationTracks, stationIsLong, MAX_TRACKS, flexBetween, flexProblem, straightKey, isPlainStraight, TRACK_SPACING,
} from './track.js';
import {
  sim, createTrain, removeTrain, startTrain, stopTrain, reverseTrain, stepSim, trainStatus, sanitizeTrains,
  serializeTrains, loadTrains, TRAIN_COLORS, trainLength, pointBehind, carNo,
} from './sim.js';
import {
  R, initRenderer, rebuildTrack, setGhost, updateTrains, renderFrame, setPointer, pickPiece, pickTrain,
  rayPlane, nearestEnd, setSelection, setNight, setEndsVisible, setXray, showRoute,
} from './render.js';
import { people, stepPeople, renderPeople, initPeopleMeshes, waitingAt, totals, clearPeople } from './people.js';
import {
  cam, addShot, gotoShot, playPath, stopPath, updateCamera, startRecording, stopRecording, recSeconds,
  canRecord, serializeCamera, loadCamera, flyCam,
} from './camera.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const app = $('#app');
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ui = {
  tool: 'select', pieceType: 'straight', level: 0, rotFree: 0, attachK: 0,
  sticky: null,             // open end to keep chaining from {pid, c}
  ghost: null, ghostBad: false, ghostEnd: null,
  sel: null,                // {pid} | {tid}
  playing: false, timeScale: 1,   // the simulation starts paused: press Play (Space) to run
  undo: [],
};

// ---------------------------------------------------------
// icons
// ---------------------------------------------------------
const ICON = {
  move: '<svg class="i" viewBox="0 0 24 24"><path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/></svg>',
  trash: '<svg class="i" viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>',
  x: '<svg class="i" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  plus: '<svg class="i" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  minus: '<svg class="i" viewBox="0 0 24 24"><path d="M5 12h14"/></svg>',
  play: '<svg class="i" viewBox="0 0 24 24" style="fill:currentColor;stroke:none"><path d="M8 5.5v13l10.5-6.5Z"/></svg>',
  stop: '<svg class="i" viewBox="0 0 24 24" style="fill:currentColor;stroke:none"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>',
  swap: '<svg class="i" viewBox="0 0 24 24"><path d="M4 8h14l-3-3M20 16H6l3 3"/></svg>',
  eye: '<svg class="i" viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
  link: '<svg class="i" viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/></svg>',
  info: '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
  chev: '<svg class="i" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
};

/** Top-view SVG of a piece, drawn from its real geometry. */
function pieceIcon(type) {
  const def = DEFS[type];
  // fit wide stations (many tracks) into the icon, keep the usual scale for everything else
  const zs = def.paths.map(p => p.g.oz || 0), spanZ = Math.max(...zs) - Math.min(...zs);
  const sc = spanZ > 4 ? Math.min(3.4, 26 / spanZ) : 3.4;
  const polys = def.paths.map(p => {
    const n = 16, pts = [];
    for (let i = 0; i <= n; i++) { const l = sampleLocal(p.g, p.g.L * i / n); pts.push([l.x * sc, l.z * sc]); }
    return pts;
  });
  const all = polys.flat();
  const minX = Math.min(...all.map(p => p[0])), maxX = Math.max(...all.map(p => p[0]));
  const minY = Math.min(...all.map(p => p[1])), maxY = Math.max(...all.map(p => p[1]));
  const ox = 20 - (minX + maxX) / 2, oy = 20 - (minY + maxY) / 2 + (def.isStation ? 3 : 0);
  const d = (pts) => 'M' + pts.map(([x, y]) => (x + ox).toFixed(1) + ' ' + (y + oy).toFixed(1)).join('L');
  let extra = '';
  if (def.isStation) extra += `<rect x="${(minX + ox + 2).toFixed(1)}" y="${(oy - 10).toFixed(1)}" width="${(maxX - minX - 4).toFixed(1)}" height="6" rx="2" fill="currentColor" opacity=".35"/>`;
  if (type === 'ramp_up') extra += `<path d="M20 31v-8M16.5 26.5 20 23l3.5 3.5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
  if (type === 'ramp_down') extra += `<path d="M20 23v8M16.5 27.5 20 31l3.5-3.5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
  if (type === 'buffer') extra += `<rect x="${(maxX + ox - 1).toFixed(1)}" y="${(oy - 5).toFixed(1)}" width="4" height="10" rx="1.5" fill="currentColor"/>`;
  const paths = polys.map((p, i) => `<path d="${d(p)}" stroke="currentColor" stroke-width="${i ? 3 : 4}" opacity="${i ? .5 : 1}" fill="none" stroke-linecap="round"/>`).join('');
  return `<svg viewBox="0 0 40 40" aria-hidden="true">${paths}${extra}</svg>`;
}

// ---------------------------------------------------------
// collapsible side panels (palette, camera, inspector, minimap)
// ---------------------------------------------------------
const FOLD_KEY = 'tracklab-folded';
const folded = (() => { try { return JSON.parse(localStorage.getItem(FOLD_KEY)) || {}; } catch { return {}; } })();
const CHEVRON = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>';
function addCollapseButton(panel) {
  panel.classList.add('collapsible');
  if (!panel.querySelector(':scope > .fold-btn')) {
    const b = document.createElement('button');
    b.className = 'btn btn-icon btn-sm fold-btn';
    b.innerHTML = CHEVRON;
    b.addEventListener('click', (e) => { e.stopPropagation(); setCollapsed(panel, !panel.classList.contains('collapsed')); });
    panel.prepend(b);
  }
  setCollapsed(panel, !!folded[panel.id], true);
}
function setCollapsed(panel, on, quiet) {
  panel.classList.toggle('collapsed', on);
  const b = panel.querySelector(':scope > .fold-btn');
  if (b) { b.setAttribute('aria-expanded', String(!on)); b.setAttribute('aria-label', on ? 'ขยายแผง' : 'ยุบแผง'); b.title = on ? 'ขยาย' : 'ยุบเก็บ'; }
  if (panel.id === 'palette') updatePaletteTitle();
  if (!quiet && folded[panel.id] !== on) { folded[panel.id] = on; localStorage.setItem(FOLD_KEY, JSON.stringify(folded)); }
}
function updatePaletteTitle() {
  const h = document.querySelector('#palette .panel-head h2');
  if (!h) return;
  const c = document.getElementById('palette').classList.contains('collapsed');
  h.textContent = c ? 'ชิ้นราง: ' + DEFS[ui.pieceType].label : 'ชิ้นราง';
}
// a click anywhere on a folded panel's title bar opens it again
document.addEventListener('click', (e) => {
  const p = e.target.closest('.collapsible.collapsed');
  if (p && !e.target.closest('.fold-btn')) setCollapsed(p, false);
});

// ---------------------------------------------------------
// palette
// ---------------------------------------------------------
function buildPalette() {
  $('#pieceGrid').innerHTML = PALETTE_ORDER.map(t => `
    <button class="piece" role="radio" aria-checked="${t === ui.pieceType}" data-type="${t}" title="${DEFS[t].label}">
      ${pieceIcon(t)}<span>${DEFS[t].label}</span>
    </button>`).join('');
}
$('#pieceGrid').addEventListener('click', (e) => {
  const b = e.target.closest('.piece'); if (!b) return;
  ui.pieceType = b.dataset.type; ui.attachK = 0;
  setJoin(false); setXover(false);
  $$('.piece').forEach(x => x.setAttribute('aria-checked', x === b));
  if (ui.tool !== 'build') setTool('build');
  refreshGhost();
});
$('#lvlUp').onclick = () => setLevel(ui.level + 1);
$('#lvlDown').onclick = () => setLevel(ui.level - 1);
function setLevel(l) { ui.level = Math.max(0, Math.min(4, l)); $('#lvlOut').textContent = ui.level; refreshGhost(); }

// ---------------------------------------------------------
// tools
// ---------------------------------------------------------
function setTool(t) {
  cancelMove();
  if (t !== 'build') { setJoin(false, true); setXover(false, true); }
  ui.tool = t;
  app.dataset.tool = t;
  $$('.tool').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === t));
  if (t !== 'build') { setGhost(null); ui.ghost = null; }
  setEndsVisible(t === 'build' || t === 'select');
  if (t === 'camera') renderCameraPanel();
  renderInspector();
  renderHint();
}
$$('.tool').forEach(b => b.addEventListener('click', () => setTool(b.dataset.tool)));

function renderHint() {
  const h = {
    select: '<b>คลิก</b> เลือก <b>ลากชิ้นที่เลือก</b> ย้าย <b>Shift+ลาก</b> ย้ายทั้งชุด <b>คลิกขวา</b> เมนูแก้ไข <b>ลากซ้าย</b> เลื่อนจอ <b>ลากขวา</b> หมุน <b>หมุนล้อ</b> ซูม <b>U</b> ดูทางลอด',
    build: ui.sticky
      ? '<b>คลิก</b> หรือ <b>Enter</b> ต่อชิ้นถัดไป <b>F</b> สลับปลาย <b>Esc</b> หยุดต่อ'
      : '<b>ชี้</b> ที่ปลายรางสีเหลืองเพื่อต่อ หรือ <b>คลิกพื้น</b> เพื่อวางใหม่ <b>R</b> หมุน <b>F</b> สลับปลาย',
    train: '<b>คลิกบนราง</b> เพื่อวางขบวนรถไฟ แล้วกำหนดเส้นทางในแผงด้านขวา',
    erase: '<b>คลิก</b> ชิ้นรางหรือรถไฟที่ต้องการลบ <b>Ctrl+Z</b> ย้อนกลับ',
    camera: 'จัดมุมกล้อง แล้ว <b>เพิ่มช็อต</b> หลายช็อต กด <b>เล่นกล้อง</b> หรือ <b>อัดตามช็อต</b> เพื่อทำวิดีโอ',
  }[ui.tool];
  $('#hint').innerHTML = ui.xo && ui.tool === 'build'
    ? (ui.xo.problem ? '<b>วางไม่ได้:</b> ' + esc(ui.xo.problem) : '<b>ชี้บนรางคู่</b> ตรงไหนก็ได้แล้วคลิก') + ' <b>R</b> กลับทิศ <b>F</b> สลับฝั่ง <b>Esc</b> ออก'
    : ui.join && ui.tool === 'build'
    ? (ui.join.a ? (ui.join.problem ? '<b>เชื่อมไม่ได้:</b> ' + esc(ui.join.problem) : '<b>ชี้ปลายรางจุดที่สอง</b> ดูทางเชื่อมตัวอย่าง แล้วคลิก') + ' <b>Esc</b> เลือกจุดแรกใหม่'
                 : '<b>เชื่อมปลายราง:</b> คลิกปลายรางสีเหลือง <b>จุดแรก</b> <b>Esc</b> ออก')
    : ui.move
    ? '<b>กำลังย้าย</b> ชี้ที่ปลายรางเพื่อต่อ หรือ <b>คลิกพื้น</b> เพื่อวาง <b>R</b> หมุน <b>F</b> สลับปลาย <b>[ ]</b> ระดับ <b>Esc</b> ยกเลิก'
    : ui.moveTrain != null ? '<b>คลิกบนราง</b> ที่ต้องการย้ายขบวนไป <b>Esc</b> ยกเลิก'
    : h;
}

// ---------------------------------------------------------
// undo + persistence
// ---------------------------------------------------------
function snapshot() { return JSON.stringify({ pieces: serializePieces(), trains: serializeTrains() }); }
function pushUndo() { ui.undo.push(snapshot()); if (ui.undo.length > 60) ui.undo.shift(); }
function undo() {
  const s = ui.undo.pop();
  if (!s) { toast('ไม่มีอะไรให้ย้อนกลับ'); return; }
  const d = JSON.parse(s);
  loadPieces(d.pieces); loadTrains(d.trains);
  ui.sel = null; ui.sticky = null; setSelection(null, null);
  changed();
  toast('ย้อนกลับแล้ว');
}
const STORE = 'tracklab-v1';
let saveTimer = 0;
function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 400); }
function saveNow() {
  try { localStorage.setItem(STORE, JSON.stringify(exportData())); } catch { /* storage full or blocked */ }
}
function exportData() {
  const c = R.camera.position, t = R.controls.target;
  return {
    app: 'TrackLab', version: 1, savedAt: new Date().toISOString(),
    pieces: serializePieces(), trains: serializeTrains(), camera: serializeCamera(),
    view: { pos: [c.x, c.y, c.z], target: [t.x, t.y, t.z] }, night: R.night,
  };
}
function importData(d) {
  if (!d || !Array.isArray(d.pieces)) throw new Error('bad file');
  loadPieces(d.pieces);
  loadTrains(d.trains);
  loadCamera(d.camera);
  clearPeople();
  if (d.view) { R.camera.position.set(...d.view.pos); R.controls.target.set(...d.view.target); }
  if (!!d.night !== R.night) toggleNight();
  ui.sel = null; ui.sticky = null; setSelection(null, null);
  changed();
}
/** Call after any change to layout or trains. */
function changed() {
  sanitizeTrains();
  rebuildTrack();
  renderInspector();
  if (ui.tool === 'camera') renderCameraPanel();
  refreshGhost();
  saveSoon();
}

// ---------------------------------------------------------
// ghost (build preview)
// ---------------------------------------------------------
let lastPointer = null;
function usableConns(type) { const d = DEFS[type]; return d.conns.map((_, i) => i).filter(i => !d.dead.includes(i)); }

function refreshGhost() {
  if ((ui.tool !== 'build' && !ui.move) || !lastPointer) { setGhost(null); ui.ghost = null; return; }
  if (ui.join && !ui.move) { joinPreview(); return; }
  if (ui.xo && !ui.move) { xoPreview(); return; }
  setPointer(lastPointer.x, lastPointer.y);
  const ends = openEnds();
  const dragging = !!ui.move?.off;
  // dragging a piece: snap by its own connectors, not by where the pointer is
  let end = dragging ? null : nearestEnd(ends, lastPointer.x, lastPointer.y);
  if (!end && ui.sticky) end = ends.find(e => e.pid === ui.sticky.pid && e.c === ui.sticky.c) || null;
  const type = ui.move ? ui.move.p.type : ui.pieceType;
  const gname = ui.move ? ui.move.p.name : DEFS[type].isStation ? 'สถานีใหม่' : '';
  let g;
  if (end) {
    const ks = usableConns(type);
    const k = ks[ui.attachK % ks.length];
    g = { type, ...placementForAttach(type, k, end), id: -1, name: gname };
  } else {
    const y = ui.level * LEVEL_H;
    const pt = rayPlane(y);
    if (!pt) { setGhost(null); ui.ghost = null; return; }
    const off = ui.move?.off || { x: 0, z: 0 };
    g = { type, x: Math.round((pt.x - off.x) * 2) / 2, z: Math.round((pt.z - off.z) * 2) / 2, y, rot: ui.rotFree, id: -1, name: gname };
    if (dragging) {
      // a connector of the dragged piece close to an open end clicks onto it
      let best = null, bd = 1.1;
      for (const k of usableConns(type)) {
        const c = toWorld(g, DEFS[type].conns[k]);
        for (const e of ends) {
          const d = Math.hypot(c.x - e.x, c.z - e.z);
          if (d < bd && Math.abs(c.y - e.y) < 0.3) { bd = d; best = { k, e }; }
        }
      }
      if (best) { g = { type, ...placementForAttach(type, best.k, best.e), id: -1, name: gname }; end = best.e; }
    }
  }
  // validity: stay between ground and 4 levels
  const def = DEFS[type];
  const ys = def.conns.map(c => g.y + c.y);
  ui.ghostBad = Math.min(...ys) < -0.01 || Math.max(...ys) > 4 * LEVEL_H + 0.01;
  ui.ghost = g; ui.ghostEnd = end;
  setGhost(g, ui.ghostBad);
}

// ---------------------------------------------------------
// join tool: click two open ends, a smooth flexible track is made between them
// ---------------------------------------------------------
function setJoin(on, quiet = false) {
  if (on) setXover(false, true);
  ui.join = on ? { a: null } : null;
  $('#btnJoin').setAttribute('aria-pressed', !!on);
  if (on) {
    ui.sticky = null;
    if (ui.tool !== 'build') setTool('build');
    if (!quiet) toast('คลิกปลายรางสีเหลืองจุดแรก แล้วคลิกจุดที่สอง');
  }
  setGhost(null); ui.ghost = null;
  renderHint();
}
$('#btnJoin').onclick = () => setJoin(!ui.join);

function joinTarget() {
  const a = ui.join.a;
  const ends = openEnds().filter(e => !a || !(e.pid === a.pid && e.c === a.c));
  return nearestEnd(ends, lastPointer.x, lastPointer.y);
}
function joinPreview() {
  setPointer(lastPointer.x, lastPointer.y);
  const e = joinTarget();
  const was = ui.join.problem;
  ui.join.problem = null;
  if (!ui.join.a || !e) { setGhost(null); ui.ghost = null; if (was) renderHint(); return; }
  const type = flexBetween(ui.join.a, e);
  const g = { type, ...placementForAttach(type, 0, ui.join.a), id: -1, name: '' };
  ui.join.problem = flexProblem(type);
  if (was !== ui.join.problem) renderHint();
  ui.ghost = g; ui.ghostBad = !!ui.join.problem;
  setGhost(g, ui.ghostBad);
}
function joinClick() {
  setPointer(lastPointer.x, lastPointer.y);
  const e = joinTarget();
  if (!ui.join.a) {
    if (!e) { toast('คลิกที่ปลายรางสีเหลือง'); return; }
    ui.join.a = { ...e };
    renderHint();
    toast('เลือกจุดแรกแล้ว คลิกปลายรางจุดที่สอง');
    return;
  }
  if (!e) { toast('คลิกที่ปลายรางสีเหลืองจุดที่สอง'); return; }
  joinPreview();
  if (ui.join.problem) { toast(ui.join.problem, true); return; }
  const g = ui.ghost;
  pushUndo();
  addPiece(makePiece(g.type, g.x, g.z, g.y, g.rot));
  ui.join.a = null;
  setGhost(null); ui.ghost = null;
  changed(); renderHint();
  toast('เชื่อมรางแล้ว');
}

// ---------------------------------------------------------
// crossover tool: a pair of switches between two parallel tracks, anywhere along them.
// Track A gets a switch over [x0, x0 + S], the parallel track B one over the next S; the two
// diverging arcs meet in the middle (2 x 0.913 = TRACK_SPACING). Straight pieces under the
// switches are cut, the leftovers become straights of the exact remaining length.
// ---------------------------------------------------------
function setXover(on, quiet = false) {
  if (on) setJoin(false, true);
  ui.xo = on ? { dir: 1, side: 0, lastSide: 1 } : null;
  $('#btnXover').setAttribute('aria-pressed', !!on);
  if (on) {
    ui.sticky = null;
    if (ui.tool !== 'build') setTool('build');
    if (!quiet) toast('ชี้บนรางคู่ตรงที่ต้องการแล้วคลิก');
  }
  setGhost(null); ui.ghost = null;
  renderHint();
}
$('#btnXover').onclick = () => setXover(!ui.xo);

/** Straight pieces on a line (lateral offset `lat` from the frame) with their [u0,u1] interval. */
function piecesOnLine(F, lat) {
  const out = [];
  for (const q of layout.pieces.values()) {
    if (!isPlainStraight(q.type) || Math.abs(q.y - F.y) > 0.01) continue;
    const cd = Math.cos(q.rot - F.rot);
    if (Math.abs(Math.sin(q.rot - F.rot)) > 0.01) continue;
    const dx = q.x - F.x, dz = q.z - F.z;
    if (Math.abs(-dx * F.s + dz * F.c - lat) > 0.03) continue;
    const u = dx * F.c + dz * F.s, L = DEFS[q.type].paths[0].g.L;
    out.push({ q, a: Math.min(u, u + cd * L), b: Math.max(u, u + cd * L), fwd: cd > 0 });
  }
  return out;
}
function covered(list, i0, i1) {
  const ov = list.filter(r => r.a < i1 - 1e-3 && r.b > i0 + 1e-3).sort((x, y) => x.a - y.a);
  let cur = i0;
  for (const r of ov) { if (r.a > cur + 0.02) return null; cur = Math.max(cur, r.b); }
  return cur >= i1 - 0.02 ? ov : null;
}
function xoPlan() {
  setPointer(lastPointer.x, lastPointer.y);
  const pid = pickPiece();
  const A0 = pid != null ? layout.pieces.get(pid) : null;
  if (!A0) return { err: null };
  if (!isPlainStraight(A0.type)) return { err: 'วางได้บนทางตรงเท่านั้น (ไม่ใช่สถานี โค้ง หรือประแจ)' };
  const F = { x: A0.x, z: A0.z, y: A0.y, rot: A0.rot, c: Math.cos(A0.rot), s: Math.sin(A0.rot) };
  const pt = rayPlane(A0.y);
  if (!pt) return { err: null };
  const up = Math.round(((pt.x - F.x) * F.c + (pt.z - F.z) * F.s) * 4) / 4;
  const pl = -(pt.x - F.x) * F.s + (pt.z - F.z) * F.c;        // which side of track A the pointer is
  const dir = ui.xo.dir;
  const x0 = up - dir * S;
  const IA = [Math.min(x0, x0 + dir * S), Math.max(x0, x0 + dir * S)];
  const IB = [Math.min(x0 + dir * S, x0 + 2 * dir * S), Math.max(x0 + dir * S, x0 + 2 * dir * S)];
  const linesA = covered(piecesOnLine(F, 0), IA[0], IA[1]);
  if (!linesA) return { err: 'ทางตรงตรงนี้สั้นเกินไป ต้องยาวต่อเนื่องอย่างน้อย ' + S.toFixed(1) + ' ม.' };
  const sides = ui.xo.side ? [ui.xo.side] : (pl >= 0 ? [1, -1] : [-1, 1]);
  let side = 0, linesB = null;
  for (const sd of sides) { linesB = covered(piecesOnLine(F, sd * TRACK_SPACING), IB[0], IB[1]); if (linesB) { side = sd; break; } }
  if (!linesB) return { err: 'ไม่พบรางขนานข้าง ๆ ที่ระยะรางคู่ (' + TRACK_SPACING.toFixed(2) + ' ม.) หรือรางนั้นสั้นเกินไป' };
  ui.xo.lastSide = side;
  const type = side * dir > 0 ? 'switch_r' : 'switch_l';
  const rotA = angNorm(dir > 0 ? A0.rot : A0.rot + Math.PI);
  const gA = { type, x: F.x + x0 * F.c, z: F.z + x0 * F.s, y: A0.y, rot: rotA, id: -1, state: 0 };
  const endA = toWorld(gA, DEFS[type].conns[2]);
  const gB = { type, ...placementForAttach(type, 2, endA), id: -1, state: 0 };
  const cut = [...linesA.map(r => ({ ...r, lat: 0, I: IA })), ...linesB.map(r => ({ ...r, lat: side * TRACK_SPACING, I: IB }))];
  if (sim.trains.some(t => t.segs.some(sg => cut.some(r => r.q.id === sg.pid)))) return { err: 'มีรถไฟอยู่บนรางช่วงนี้ ย้ายรถไฟออกก่อน', gA, gB };
  return { gA, gB, cut, F };
}
function xoPreview() {
  const was = ui.xo.problem;
  const plan = xoPlan();
  ui.xo.problem = plan.err || null;
  if (was !== ui.xo.problem) renderHint();
  if (plan.gA) { setGhost([plan.gA, plan.gB], !!plan.err); ui.ghost = plan.gA; }
  else { setGhost(null); ui.ghost = null; }
  return plan;
}
function xoClick() {
  const plan = xoPreview();
  if (plan.err) { toast(plan.err, true); return; }
  if (!plan.gA) { toast('ชี้บนรางคู่ตรงที่ต้องการ แล้วคลิก'); return; }
  pushUndo();
  const { F } = plan;
  for (const r of plan.cut) {
    layout.pieces.delete(r.q.id);
    // what is left of the cut straight on each side of the switch
    for (const [lo, hi] of [[r.a, r.I[0]], [r.I[1], r.b]]) {
      const len = hi - lo;
      if (len < 0.05) continue;
      const u = r.fwd ? lo : hi;
      const x = F.x + u * F.c - r.lat * F.s, z = F.z + u * F.s + r.lat * F.c;
      const q = makePiece(straightKey(len), x, z, r.q.y, r.q.rot);
      layout.pieces.set(q.id, q);
    }
  }
  for (const g of [plan.gA, plan.gB]) { const q = makePiece(g.type, g.x, g.z, g.y, g.rot); layout.pieces.set(q.id, q); }
  relink();
  setGhost(null); ui.ghost = null;
  changed();
  toast('วางประแจเชื่อมทางคู่แล้ว');
}

// ---------------------------------------------------------
// moving things: a piece floats with the pointer (snapping to open ends like a new piece), a train
// jumps to the next track clicked. Esc or switching tool cancels.
// ---------------------------------------------------------
function startMove(pid, drag = false) {
  const p = layout.pieces.get(pid);
  if (!p) return false;
  if (sim.trains.some(t => t.segs.some(s => s.pid === pid))) { toast('มีรถไฟอยู่บนชิ้นนี้ ย้ายรถไฟออกหรือลบรถไฟก่อน (หรือกด Shift ค้างแล้วลาก เพื่อย้ายทั้งชุดพร้อมรถไฟ)', true); return false; }
  cancelMove();
  pushUndo();
  ui.move = { p, rot: ui.rotFree, level: ui.level };
  if (drag) {
    // keep the grab point under the pointer while dragging
    const pt = rayPlane(p.y);
    ui.move.off = pt ? { x: pt.x - p.x, z: pt.z - p.z } : { x: 0, z: 0 };
  }
  ui.rotFree = p.rot;
  ui.level = Math.max(0, Math.min(4, Math.round(p.y / LEVEL_H))); $('#lvlOut').textContent = ui.level;
  ui.sticky = null; ui.attachK = 0;
  removePiece(pid);
  select(null);
  changed();
  view.style.cursor = 'crosshair';
  renderHint();
  if (!drag) toast('กำลังย้าย ' + (DEFS[p.type].isStation ? p.name : DEFS[p.type].label) + ' คลิกเพื่อวาง');
  return true;
}

// Shift + drag: move a whole connected group of pieces (and the trains standing on it) together.
function connectedGroup(pid) {
  const seen = new Set([pid]), stack = [pid];
  while (stack.length) {
    const p = layout.pieces.get(stack.pop());
    for (const l of p.links) if (l && !seen.has(l.pid)) { seen.add(l.pid); stack.push(l.pid); }
  }
  return [...seen].map(id => layout.pieces.get(id));
}
let groupDrag = null;
function startGroupDrag(pid) {
  const p = layout.pieces.get(pid);
  const pt = rayPlane(p.y);
  if (!pt) return false;
  pushUndo();
  const pieces = connectedGroup(pid);
  groupDrag = { y: p.y, start: pt, pieces: pieces.map(q => ({ q, x: q.x, z: q.z })), last: 0, dx: 0, dz: 0 };
  view.style.cursor = 'grabbing';
  toast('ย้ายทั้งชุด ' + pieces.length + ' ชิ้น');
  return true;
}
function updateGroupDrag(force = false) {
  const pt = rayPlane(groupDrag.y);
  if (!pt) return;
  groupDrag.dx = Math.round((pt.x - groupDrag.start.x) * 4) / 4;
  groupDrag.dz = Math.round((pt.z - groupDrag.start.z) * 4) / 4;
  const now = performance.now();
  if (!force && now - groupDrag.last < 60) return;     // rebuilding meshes every frame is heavy
  groupDrag.last = now;
  for (const { q, x, z } of groupDrag.pieces) { q.x = x + groupDrag.dx; q.z = z + groupDrag.dz; computeConns(q); }
  relink();
}
function finishGroupDrag() {
  updateGroupDrag(true);
  const moved = groupDrag.dx || groupDrag.dz;
  groupDrag = null;
  view.style.cursor = '';
  if (!moved) { ui.undo.pop(); return; }
  changed();
  toast('ย้ายทั้งชุดแล้ว');
}
function finishMove(g) {
  const m = ui.move; ui.move = null;
  const p = m.p;
  Object.assign(p, { x: g.x, z: g.z, y: g.y, rot: g.rot });
  computeConns(p);
  addPiece(p);
  ui.rotFree = m.rot; ui.level = m.level; $('#lvlOut').textContent = ui.level;
  setGhost(null); ui.ghost = null;
  select({ pid: p.id });
  changed();
  renderHint();
  toast('ย้ายแล้ว');
}
function cancelMove() {
  if (ui.move) {
    const m = ui.move; ui.move = null;
    addPiece(m.p);                       // put it back where it was
    ui.undo.pop();
    ui.rotFree = m.rot; ui.level = m.level; $('#lvlOut').textContent = ui.level;
    setGhost(null); ui.ghost = null;
    changed(); renderHint();
    return true;
  }
  if (ui.moveTrain != null) { ui.moveTrain = null; renderHint(); return true; }
  return false;
}
/** Top view of a station's tracks and platforms for the inspector (direction of travel = arrow). */
function stationDiagram(p) {
  const info = stationInfo(p);
  const z0 = Math.min(info.zT[0], ...info.plats.map(P => Math.min(P.zEdge, P.zBack))) - 0.3;
  const z1 = Math.max(info.zT[info.zT.length - 1], ...info.plats.map(P => Math.max(P.zEdge, P.zBack))) + 0.3;
  const H = 18 + (z1 - z0) * 11, k = 11, Y = (z) => 9 + (z - z0) * k;
  const plats = info.plats.map(P => { const a = Math.min(P.zEdge, P.zBack), b = Math.max(P.zEdge, P.zBack);
    return `<rect x="34" y="${Y(a).toFixed(1)}" width="196" height="${((b - a) * k).toFixed(1)}" rx="3" fill="var(--c-primary)" opacity=".28"/>`; }).join('');
  const tracks = info.zT.map((z, i) => `<line x1="14" x2="250" y1="${Y(z).toFixed(1)}" y2="${Y(z).toFixed(1)}" stroke="currentColor" stroke-width="${i === DEFS[p.type].anchor ? 3 : 2}" stroke-linecap="round"/>
    <text x="4" y="${(Y(z) + 4).toFixed(1)}" font-size="10" fill="currentColor">${i + 1}</text>`).join('');
  return `<svg class="st-diagram" viewBox="0 0 264 ${H.toFixed(0)}" role="img" aria-label="ผังรางและชานชาลา">
    ${plats}${tracks}<path d="M238 ${(H / 2 - 5).toFixed(1)} l8 5 -8 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity=".5"/></svg>`;
}

/**
 * Add or remove a track on one side of a station (side -1 = left, +1 = right of the travel direction).
 * Tracks that stay keep their exact place, so links to switches and lines are kept.
 */
function editTracks(p, side, delta) {
  const def = DEFS[p.type];
  let gaps = def.gaps || '', a = def.anchor || 0;
  const n = gaps.length + 1, long = !!def.long;
  const oldZ = def.paths.map(pa => pa.g.oz || 0);
  let map, removed = -1, keep = a;     // old index -> new index; which old track the piece origin sits on afterwards
  if (delta > 0) {
    if (n >= MAX_TRACKS) { toast('สถานีมีได้สูงสุด ' + MAX_TRACKS + ' ราง', true); return; }
    // the new track shares an island with its neighbour unless the neighbour already has its platform elsewhere
    if (side > 0) { const has = n > 1 && gaps[n - 2] === '2'; gaps += (n === 1 || has) ? '1' : '2'; map = (i) => i; }
    else { const has = n > 1 && gaps[0] === '2'; gaps = ((n === 1 || has) ? '1' : '2') + gaps; map = (i) => i + 1; }
  } else {
    if (n <= 1) { toast('สถานีต้องมีอย่างน้อย 1 ราง', true); return; }
    removed = side > 0 ? n - 1 : 0;
    if (sim.trains.some(t => t.segs.some(s => s.pid === p.id && s.pi === removed))) { toast('มีรถไฟอยู่บนรางที่จะลบ ย้ายรถไฟออกก่อน', true); return; }
    if (side > 0) { gaps = gaps.slice(0, -1); map = (i) => (i === removed ? -1 : i); }
    else { gaps = gaps.slice(1); map = (i) => (i === removed ? -1 : i - 1); }
    if (removed === a) keep = side > 0 ? a - 1 : a + 1;
  }
  pushUndo();
  const dz = oldZ[keep];                            // lateral shift of the origin when its track goes away
  const c = Math.cos(p.rot), sn = Math.sin(p.rot);
  p.x += -dz * sn; p.z += dz * c;
  p.type = stationKey(gaps, map(keep), long);
  computeConns(p);
  relink();
  const remap = (s) => { if (s.pid === p.id) s.pi = map(s.pi); };
  for (const t of sim.trains) {
    t.segs.forEach(remap);
    if (t.plan) t.plan.forEach(remap);
    for (const st of t.route.stops) if (st.pid === p.id && st.track != null) st.track = map(st.track) < 0 ? null : map(st.track);
    if (t.running && (t.segs.some(s => s.pid === p.id) || t.route.stops.some(s => s.pid === p.id))) startTrain(t);
  }
  for (const q of people.list) if (q.pid === p.id) q.pid = -1;   // platforms changed: clear people there
  layout.version++;
  changed();
  renderInspector();
  toast((delta > 0 ? 'เพิ่มราง' : 'ลดราง') + (side > 0 ? 'ขวา' : 'ซ้าย') + ' เหลือ ' + (gaps.length + 1) + ' ราง');
}

/** Change a station to another station type (track count / length). Connector 0 stays put. */
function setStationType(p, type) {
  if (!DEFS[type] || p.type === type) return;
  const n = DEFS[type].paths.length, L = DEFS[type].paths[0].g.L, oldL = DEFS[p.type].paths[0].g.L;
  const blocked = sim.trains.some(t => t.segs.some(s => s.pid === p.id && (s.pi >= n || (L < oldL))));
  if (blocked) { toast('มีรถไฟอยู่บนรางที่จะเปลี่ยน ย้ายรถไฟออกก่อน', true); renderInspector(); return; }
  pushUndo();
  p.type = type;
  computeConns(p);
  relink();
  for (const t of sim.trains) for (const st of t.route.stops) if (st.pid === p.id && st.track != null && st.track >= n) st.track = null;
  for (const q of people.list) if (q.pid === p.id) q.pid = -1;   // platforms changed: clear people there
  layout.version++;
  changed();
  renderInspector();
  toast(DEFS[type].label);
}

function startMoveTrain(tid) {
  cancelMove();
  ui.moveTrain = tid;
  renderHint();
  toast('คลิกรางที่ต้องการย้ายขบวนไปวาง');
}
function finishMoveTrain(pid) {
  const tid = ui.moveTrain; ui.moveTrain = null;
  const t = sim.trains.find(x => x.id === tid);
  if (!t) return;
  const p = layout.pieces.get(pid);
  const d = serializeTrains().find(x => x.id === tid);
  pushUndo();
  removeTrain(tid);
  const { segs, headS, ...keep } = d;
  const nt = createTrain({ pid, pi: DEFS[p.type].isSwitch ? p.state : 0, dir: 1 }, { ...keep, running: false });
  if (d.running) startTrain(nt);
  select({ tid: nt.id });
  changed(); renderHint();
  toast('ย้าย ' + nt.name + ' แล้ว');
}

function placeGhost() {
  const g = ui.ghost;
  if (!g) return;
  if (ui.ghostBad) { toast('วางไม่ได้ ราง ต่ำกว่าพื้นหรือสูงเกินไป', true); return; }
  if (ui.move) { finishMove(g); return; }
  pushUndo();
  const p = addPiece(makePiece(g.type, g.x, g.z, g.y, g.rot));
  // keep chaining from the new piece's first free end (not the one we just attached)
  const free = p.conns.map((_, i) => i).filter(i => !p.links[i] && !DEFS[p.type].dead.includes(i));
  const prefer = DEFS[p.type].paths[0].to;
  ui.sticky = free.length ? { pid: p.id, c: free.includes(prefer) ? prefer : free[0] } : null;
  ui.attachK = 0;
  renderHint();
  changed();
}

// ---------------------------------------------------------
// pointer input on the 3D view
// ---------------------------------------------------------
const view = $('#viewport');
let down = null;
// Mouse: left click = act with the current tool, left drag = pan, right drag = rotate,
// wheel = zoom (OrbitControls), short right click (no drag) = edit menu (context menu below).
view.addEventListener('pointerdown', (e) => {
  closeCtxMenu();
  down = { x: e.clientX, y: e.clientY, b: e.button, drag: false };
  if (e.button === 1 || e.button === 2) view.style.cursor = 'grabbing';
  // press on the selected piece (or Shift + any piece) in the select tool: drag it instead of panning
  if (e.button === 0 && ui.tool === 'select' && !ui.move && ui.moveTrain == null && ui.routePick == null && !cam.playing) {
    setPointer(e.clientX, e.clientY);
    const pid = (e.shiftKey || ui.sel?.pid != null) ? pickPiece() : null;
    if (pid != null && (e.shiftKey || (ui.sel?.pid === pid && pickTrain() == null))) {
      down.piece = pid; down.group = e.shiftKey;
      R.controls.enabled = false;
    }
  }
});
view.addEventListener('pointermove', (e) => {
  lastPointer = { x: e.clientX, y: e.clientY };
  if (down && down.piece != null) {
    if (!down.drag && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) {
      setPointer(down.x, down.y);          // grab offset from where the press happened
      down.drag = down.group ? startGroupDrag(down.piece) : startMove(down.piece, true);
      if (!down.drag) { down.piece = null; down.dead = true; R.controls.enabled = true; }
    }
    setPointer(e.clientX, e.clientY);
    if (down.drag) { if (down.group) updateGroupDrag(); else refreshGhost(); }
    return;
  }
  if (down && down.b === 0 && !down.drag && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) {
    // a left drag is a pan: stop following a train so the pan is not undone, hide the ghost while moving
    down.drag = true;
    view.style.cursor = 'grabbing';
    if (cam.followId != null) { cam.followId = null; if (ui.sel?.tid != null) renderInspector(); }
    if (ui.tool === 'build') { setGhost(null); ui.ghost = null; }
  }
  if (down) return;
  if ((ui.tool === 'build' || ui.move) && !down) { refreshGhost(); if (ui.move) return; }
  if (ui.tool === 'select' || ui.tool === 'erase' || ui.tool === 'train') {
    setPointer(e.clientX, e.clientY);
    const hit = (ui.tool !== 'train' && pickTrain() != null) || pickPiece() != null;
    view.style.cursor = hit ? 'pointer' : '';
  } else view.style.cursor = ui.tool === 'build' ? 'crosshair' : '';
});
view.addEventListener('pointerleave', () => { lastPointer = null; if (ui.tool === 'build') { setGhost(null); ui.ghost = null; } });
view.addEventListener('pointerup', (e) => {
  const d = down; down = null;
  if (d && d.piece != null) {
    R.controls.enabled = !cam.playing;
    if (d.drag) {
      setPointer(e.clientX, e.clientY);
      lastPointer = { x: e.clientX, y: e.clientY };
      if (d.group) finishGroupDrag();
      else if (ui.move) { refreshGhost(); placeGhost(); if (ui.move) toast('วางตรงนี้ไม่ได้ ลากไปที่อื่น หรือคลิกเพื่อวาง Esc ยกเลิก', true); }
      return;
    }
  }
  if (d?.dead) return;
  if (d && (d.b !== 0 || d.drag)) view.style.cursor = ui.tool === 'build' ? 'crosshair' : '';
  const moved = d ? Math.hypot(e.clientX - d.x, e.clientY - d.y) : 0;
  // a right click that did not drag (rotate) opens the edit menu
  if (d && d.b === 2 && moved <= 6) { openCtxMenu(e.clientX, e.clientY); return; }
  if (!d || d.b !== 0 || moved > 6) { if (ui.tool === 'build') refreshGhost(); return; }
  if (cam.playing) return;
  setPointer(e.clientX, e.clientY);
  lastPointer = { x: e.clientX, y: e.clientY };
  if (ui.routePick != null) { pickRoutePoint(); return; }
  if (ui.move) { refreshGhost(); placeGhost(); return; }
  if (ui.moveTrain != null) {
    const pid = pickPiece();
    if (pid == null) { toast('คลิกบนรางเพื่อวางขบวน หรือกด Esc เพื่อยกเลิก'); return; }
    finishMoveTrain(pid); return;
  }
  if (ui.tool === 'build' && ui.join) { joinClick(); return; }
  if (ui.tool === 'build' && ui.xo) { xoClick(); return; }
  if (ui.tool === 'build') { refreshGhost(); placeGhost(); return; }
  if (ui.tool === 'select' || ui.tool === 'camera') {
    const tid = pickTrain();
    if (tid != null) return select({ tid });
    const pid = pickPiece();
    return select(pid != null ? { pid } : null);
  }
  if (ui.tool === 'train') {
    const pid = pickPiece();
    if (pid == null) { toast('คลิกบนรางเพื่อวางรถไฟ'); return; }
    placeTrain(pid);
    return;
  }
  if (ui.tool === 'erase') {
    const tid = pickTrain();
    if (tid != null) { pushUndo(); removeTrain(tid); if (ui.sel?.tid === tid) select(null); toast('ลบรถไฟแล้ว'); changed(); return; }
    const pid = pickPiece();
    if (pid != null) {
      pushUndo();
      removePiece(pid);
      if (ui.sel?.pid === pid) select(null);
      if (ui.sticky?.pid === pid) ui.sticky = null;
      const before = sim.trains.length;
      changed();
      toast(sim.trains.length < before ? 'ลบรางแล้ว รถไฟที่อยู่บนรางนี้ถูกลบด้วย' : 'ลบรางแล้ว');
    }
  }
});
view.addEventListener('contextmenu', (e) => e.preventDefault()); // the menu opens on pointerup, so right-drag can rotate

function placeTrain(pid) {
  const p = layout.pieces.get(pid);
  const pi = DEFS[p.type].isSwitch ? p.state : 0;
  pushUndo();
  const t = createTrain({ pid, pi, dir: 1 });
  let cover = t.headS; for (let i = 0; i < t.segs.length - 1; i++) cover += segLen(t.segs[i]);
  if (cover < trainLength(t)) toast('รางสั้นกว่าขบวน ลองวางบนรางที่ยาวขึ้น', true);
  else toast('วาง ' + t.name + ' แล้ว กำหนดเส้นทางได้ทางขวา');
  select({ tid: t.id });
  changed();
}

// ---------------------------------------------------------
// right-click edit menu: what is under the pointer decides the items
// ---------------------------------------------------------
const ctx = document.createElement('div');
ctx.className = 'ctx-menu glass'; ctx.id = 'ctxMenu'; ctx.hidden = true;
ctx.setAttribute('role', 'menu');
app.appendChild(ctx);
let ctxItems = [];

/** Run an inspector button for the current selection (keeps one code path for every edit). */
function inspAct(act, v) {
  const b = insp.querySelector(`[data-act="${act}"]` + (v != null ? `[data-v="${v}"]` : ''));
  if (b) b.click();
}
function openInspector() { if (insp.classList.contains('collapsed')) setCollapsed(insp, false); }

function openCtxMenu(cx, cy) {
  if (cam.playing || cam.rec) return;
  if (ui.routePick != null) { setRoutePick(null); return; }
  if (cancelMove()) { toast('ยกเลิกการย้าย'); return; }
  setPointer(cx, cy);
  const tid = pickTrain();
  const pid = tid == null ? pickPiece() : null;
  const items = [];
  const sep = () => items.push(null);
  if (tid != null) {
    const t = sim.trains.find(x => x.id === tid);
    select({ tid });
    const running = !!insp.querySelector('[data-act="stopTrain"]');
    items.push({ head: t.name });
    items.push({ icon: running ? ICON.stop : ICON.play, label: running ? 'หยุดรถ' : 'เริ่มวิ่ง', run: () => inspAct(running ? 'stopTrain' : 'startTrain') });
    items.push({ icon: ICON.swap, label: 'กลับทิศ', run: () => inspAct('reverse') });
    items.push({ icon: ICON.eye, label: cam.followId === tid ? 'เลิกตามกล้อง' : 'ให้กล้องตามขบวนนี้', run: () => inspAct('follow') });
    items.push({ icon: ICON.link, label: 'กำหนดเส้นทางบนแผนที่', run: () => inspAct('pickRoute') });
    items.push({ icon: ICON.move, label: 'ย้ายขบวนไปรางอื่น (M)', run: () => startMoveTrain(tid) });
    items.push({ icon: ICON.info, label: 'แก้ไขรายละเอียดขบวน', run: openInspector });
    sep();
    items.push({ icon: ICON.trash, label: 'ลบขบวนนี้', danger: true, run: () => inspAct('delete') });
  } else if (pid != null) {
    const p = layout.pieces.get(pid), def = DEFS[p.type];
    select({ pid });
    items.push({ head: def.isStation ? p.name : def.label });
    if (def.isSwitch) items.push({ icon: ICON.swap, label: p.state ? 'สลับประแจไปทางตรง' : 'สลับประแจไปทางแยก', run: () => inspAct('sw', p.state ? 0 : 1) });
    if (def.isStation) items.push({ icon: ICON.info, label: 'เปลี่ยนชื่อสถานี', run: () => { openInspector(); const i = $('#stName'); if (i) { i.focus(); i.select(); } } });
    if (def.double) {
      const bridge = p.cross === 'bridge';
      items.push({ icon: ICON.swap, label: bridge ? 'เปลี่ยนเป็นทางลอดใต้ราง' : 'เปลี่ยนเป็นสะพานลอย', run: () => inspAct('cross', bridge ? 'under' : 'bridge') });
      items.push({ icon: ICON.eye, label: bridge ? 'ไปดูสะพานลอย' : 'มุดลงไปดูทางลอด', run: () => viewCrossing(p) });
      const on = p.crossSigns !== false;
      items.push({ icon: ICON.info, label: (on ? 'ซ่อน' : 'แสดง') + 'ป้ายข้อความ' + (bridge ? 'สะพานลอย' : 'ทางลอด'), run: () => inspAct('signs', on ? '0' : '1') });
    }
    if (insp.querySelector('[data-act="extend"]')) items.push({ icon: ICON.link, label: 'ต่อรางจากชิ้นนี้', run: () => inspAct('extend') });
    items.push({ icon: ICON.move, label: 'ย้ายตำแหน่ง (M)', run: () => startMove(pid) });
    items.push({ icon: ICON.plus, label: 'วางรถไฟบนรางนี้', run: () => placeTrain(pid) });
    items.push({ icon: ICON.info, label: 'แก้ไขรายละเอียด', run: openInspector });
    sep();
    items.push({ icon: ICON.trash, label: 'ลบชิ้นนี้', danger: true, run: () => inspAct('delete') });
  } else {
    items.push({ head: 'พื้นที่ว่าง' });
    items.push({ icon: ICON.plus, label: 'วาง' + DEFS[ui.pieceType].label + 'ที่นี่', run: () => {
      setTool('build'); lastPointer = { x: cx, y: cy }; refreshGhost(); placeGhost();
    } });
    items.push({ icon: ICON.eye, label: R.xray ? 'ปิดมองทะลุพื้น' : 'มองทะลุพื้น (ดูใต้ดิน)', run: toggleXray });
    items.push({ icon: ICON.eye, label: 'มุมมองด้านบน', run: topView });
    if (stations().some(s => DEFS[s.type].double)) items.push({ icon: ICON.eye, label: 'ไปดูทางลอดที่ใกล้ที่สุด', run: () => viewCrossing(null) });
    items.push({ icon: ICON.plus, label: 'เพิ่มช็อตกล้องจากมุมนี้', run: () => { addShot(); toast('เพิ่มช็อตกล้องแล้ว (' + cam.shots.length + ')'); if (ui.tool === 'camera') renderCameraPanel(); } });
    if (ui.undo?.length) items.push({ icon: ICON.swap, label: 'ย้อนกลับ', run: undo });
    if (ui.sel) { sep(); items.push({ icon: ICON.x, label: 'ยกเลิกการเลือก', run: () => select(null) }); }
  }
  ctxItems = items;
  ctx.innerHTML = items.map((it, i) => it == null ? '<div class="ctx-sep" role="separator"></div>'
    : it.head ? `<div class="ctx-head">${esc(it.head)}</div>`
    : `<button role="menuitem" class="ctx-item${it.danger ? ' danger' : ''}" data-i="${i}">${it.icon || ''}<span>${esc(it.label)}</span></button>`).join('');
  ctx.hidden = false;
  // keep the menu on screen
  const r = ctx.getBoundingClientRect();
  const x = Math.min(cx, window.innerWidth - r.width - 8), y = Math.min(cy, window.innerHeight - r.height - 8);
  ctx.style.left = Math.max(8, x) + 'px'; ctx.style.top = Math.max(8, y) + 'px';
  ctx.querySelector('.ctx-item')?.focus({ preventScroll: true });
}
function closeCtxMenu() { if (!ctx.hidden) { ctx.hidden = true; ctx.innerHTML = ''; } }
ctx.addEventListener('click', (e) => {
  const b = e.target.closest('.ctx-item'); if (!b) return;
  const it = ctxItems[+b.dataset.i];
  closeCtxMenu();
  it?.run?.();
});
ctx.addEventListener('contextmenu', (e) => e.preventDefault());
ctx.addEventListener('keydown', (e) => {
  const list = [...ctx.querySelectorAll('.ctx-item')];
  const i = list.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length]?.focus(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length]?.focus(); }
  else if (e.key === 'Escape') { e.stopPropagation(); closeCtxMenu(); }
});
document.addEventListener('pointerdown', (e) => { if (!ctx.contains(e.target)) closeCtxMenu(); }, true);
window.addEventListener('blur', closeCtxMenu);
view.addEventListener('wheel', closeCtxMenu, { passive: true });

// ---------------------------------------------------------
// free route editing: click pieces on the map
// ---------------------------------------------------------
function routeChanged(t) {
  if (t.ri >= t.route.stops.length) t.ri = 0;
  if (t.running) startTrain(t);
  renderInspector(); saveSoon();
}
function setRoutePick(tid) {
  ui.routePick = tid;
  const t = sim.trains.find(x => x.id === tid);
  $('#routeBanner').hidden = !t;
  app.classList.toggle('route-pick', !!t);
  if (t) {
    if (ui.sel?.tid !== tid) select({ tid });
    $('#routeChip').style.background = t.color;
    $('#routeTitle').textContent = 'กำหนดเส้นทาง ' + t.name;
    setGhost(null); ui.ghost = null; setEndsVisible(false);
  } else setEndsVisible(ui.tool === 'build' || ui.tool === 'select');
  renderInspector();
}
/** Which path of a piece is nearest the pointer (for switches / double stations). */
function nearestPathIndex(p) {
  const def = DEFS[p.type];
  if (def.paths.length < 2) return null;
  let best = 0, bd = Infinity;
  const hit = rayPlane(p.y + 0.15);
  if (!hit) return null;
  def.paths.forEach((path, i) => {
    for (let k = 0; k <= 12; k++) {
      const w = toWorld(p, sampleLocal(path.g, path.g.L * (0.35 + 0.65 * k / 12)));
      const d = Math.hypot(w.x - hit.x, w.z - hit.z);
      if (d < bd) { bd = d; best = i; }
    }
  });
  return best;
}
function pickRoutePoint() {
  const t = sim.trains.find(x => x.id === ui.routePick);
  if (!t) return setRoutePick(null);
  const pid = pickPiece();
  if (pid == null) { toast('คลิกบนรางหรือสถานี'); return; }
  const p = layout.pieces.get(pid);
  const def = DEFS[p.type];
  const pi = nearestPathIndex(p);
  const last = t.route.stops[t.route.stops.length - 1];
  if (last && last.pid === pid) { toast('จุดนี้อยู่ในเส้นทางแล้ว'); return; }
  if (def.isStation) t.route.stops.push({ pid, dwell: 10, track: def.paths.length > 1 ? pi : null });
  else t.route.stops.push({ pid, dwell: 0, pass: true, track: def.isSwitch ? pi : null });
  toast((def.isStation ? 'เพิ่มจุดจอด ' + p.name : 'เพิ่มจุดผ่าน ' + def.label + (def.isSwitch ? (pi ? ' ทางแยก' : ' ทางตรง') : '')) + ' (ลำดับ ' + t.route.stops.length + ')');
  routeChanged(t);
}
$('#routeDone').onclick = () => setRoutePick(null);
$('#routeUndo').onclick = () => {
  const t = sim.trains.find(x => x.id === ui.routePick);
  if (t && t.route.stops.length) { t.route.stops.pop(); routeChanged(t); }
};

function select(s) {
  ui.sel = s;
  app.classList.toggle('has-selection', !!s);
  setSelection(s?.pid ?? null, s?.tid ?? null);
  renderInspector();
}

// ---------------------------------------------------------
// keyboard
// ---------------------------------------------------------
document.addEventListener('keydown', (e) => {
  const typing = /INPUT|TEXTAREA/.test(document.activeElement?.tagName);
  if (e.key === 'Escape') {
    if (cam.rec) { stopRecording(); return; }
    if (ui.routePick != null) { setRoutePick(null); return; }
    if (cam.playing) { stopPath(); return; }
    if (cancelMove()) { toast('ยกเลิกการย้าย'); return; }
    closeMenus();
    if (ui.xo) { setXover(false); return; }
    if (ui.join) { if (ui.join.a) { ui.join.a = null; setGhost(null); ui.ghost = null; renderHint(); } else setJoin(false); return; }
    if (ui.sticky) { ui.sticky = null; renderHint(); refreshGhost(); return; }
    if (ui.sel) { select(null); return; }
  }
  if (typing) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); cancelMove(); undo(); return; }
  const k = e.key.toLowerCase();
  if (k === ' ') { e.preventDefault(); togglePlay(); }
  else if (k === '1') setTool('select');
  else if (k === '2') setTool('build');
  else if (k === '3') setTool('train');
  else if (k === '4') setTool('erase');
  else if (k === '5') setTool('camera');
  else if (k === 'm' && ui.sel && !ui.move) { if (ui.sel.pid != null) startMove(ui.sel.pid); else startMoveTrain(ui.sel.tid); }
  else if (k === 'r' && !ui.xo && (ui.tool === 'build' || ui.move)) { ui.rotFree = angNorm(ui.rotFree + (e.shiftKey ? -1 : 1) * Math.PI / 8); refreshGhost(); }
  else if (k === 'f' && !ui.xo && (ui.tool === 'build' || ui.move)) { ui.attachK++; refreshGhost(); }
  else if (k === 'enter' && (ui.tool === 'build' || ui.move)) { refreshGhost(); placeGhost(); }
  else if ((k === 'delete' || k === 'backspace') && ui.sel) { deleteSelection(); }
  else if (k === 'j') setJoin(!ui.join);
  else if (k === 'c' && !e.ctrlKey && !e.metaKey) setXover(!ui.xo);
  else if (ui.xo && k === 'r') { ui.xo.dir = -ui.xo.dir; refreshGhost(); }
  else if (ui.xo && k === 'f') { ui.xo.side = -(ui.xo.lastSide || 1); refreshGhost(); }
  else if (k === 'x') toggleXray();
  else if (k === 't') topView();
  else if (k === 'u') viewCrossing(null);
  else if (PAN_KEYS[k]) { e.preventDefault(); panKeys.add(k); }
  else if (k === '[' ) setLevel(ui.level - 1);
  else if (k === ']') setLevel(ui.level + 1);
});

document.addEventListener('keyup', (e) => { panKeys.delete(e.key.toLowerCase()); keyPan.warned = false; });
window.addEventListener('blur', () => panKeys.clear());

/** Arrow keys / WASD move the view across the ground, relative to where the camera looks. */
const PAN_KEYS = { arrowleft: [-1, 0, 0], a: [-1, 0, 0], arrowright: [1, 0, 0], d: [1, 0, 0], arrowup: [0, 1, 0], w: [0, 1, 0], arrowdown: [0, -1, 0], s: [0, -1, 0], q: [0, 0, -1], e: [0, 0, 1] };
const panKeys = new Set();
const _fw = new THREE.Vector3(), _rt = new THREE.Vector3();
function keyPan(dt) {
  if (!panKeys.size || cam.playing) return;
  let x = 0, y = 0, up = 0;
  for (const k of panKeys) { x += PAN_KEYS[k][0]; y += PAN_KEYS[k][1]; up += PAN_KEYS[k][2]; }
  if (!x && !y && !up) return;
  R.camera.getWorldDirection(_fw); _fw.y = 0;
  if (_fw.lengthSq() < 1e-6) _fw.set(0, 0, -1);
  _fw.normalize(); _rt.set(-_fw.z, 0, _fw.x);
  const dist = R.camera.position.distanceTo(R.controls.target);
  const v = Math.max(4, dist * 0.9) * dt;
  const move = _rt.multiplyScalar(x * v).addScaledVector(_fw, y * v);
  // Q / E: down and up; below ground only in x-ray (underground) view
  const floor = R.xray ? -8 : 0;
  move.y = Math.max(floor - R.controls.target.y, Math.min(30 - R.controls.target.y, up * v * 0.5));
  if (up < 0 && !R.xray && R.controls.target.y <= 0.01 && !keyPan.warned) { keyPan.warned = true; toast('กด X มองทะลุพื้นก่อน เพื่อเลื่อนลงไปใต้ดิน'); }
  R.camera.position.add(move); R.controls.target.add(move);
  cam.followId = null;
}

function deleteSelection() {
  pushUndo();
  if (ui.sel.pid != null) removePiece(ui.sel.pid);
  if (ui.sel.tid != null) removeTrain(ui.sel.tid);
  select(null);
  changed();
}

// ---------------------------------------------------------
// top bar
// ---------------------------------------------------------
function togglePlay() {
  ui.playing = !ui.playing;
  $('#btnPlay').setAttribute('aria-pressed', ui.playing);
}
$('#btnPlay').onclick = togglePlay;
$('#speedSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  ui.timeScale = +b.dataset.speed;
  $$('#speedSeg button').forEach(x => x.setAttribute('aria-checked', x === b));
});
$('#btnUndo').onclick = undo;
function toggleNight() {
  const on = !R.night;
  setNight(on);
  document.documentElement.dataset.night = on;
  $('#btnNight').setAttribute('aria-pressed', on);
  saveSoon();
}
$('#btnNight').onclick = toggleNight;
function toggleXray() { setXray(!R.xray); $('#btnXray').setAttribute('aria-pressed', R.xray); toast(R.xray ? 'มองทะลุพื้น เลื่อนกล้องลงใต้ดินได้ด้วย Q E หรือกด U ไปดูทางลอด' : 'ปิดมองทะลุพื้น'); }
$('#btnXray').onclick = toggleXray;
function topView() {
  const t = R.controls.target;
  cam.followId = null;
  flyCam([t.x, 70, t.z + 0.01], [t.x, 0, t.z]);
}
$('#btnTop').onclick = topView;

/** Fly the camera to a station's crossing; for an underpass, go below ground in x-ray view. */
function viewCrossing(p) {
  if (!p) {
    const tg = R.controls.target;
    const list = stations().filter(s => DEFS[s.type].double);
    if (!list.length) { toast('ยังไม่มีสถานีสองชานชาลาที่มีทางลอด', true); return; }
    p = list.sort((a, b) => Math.hypot(a.x - tg.x, a.z - tg.z) - Math.hypot(b.x - tg.x, b.z - tg.z))[0];
  }
  const info = stationInfo(p);
  const c = toWorld(p, { x: info.xu, z: info.zMid, y: info.yX, h: 0 });
  const dx = Math.cos(p.rot), dz = Math.sin(p.rot), lx = -dz, lz = dx;
  cam.followId = null;
  if (info.cross === 'bridge') {
    flyCam([c.x - dx * 6 + lx * 3, c.y + 2.2, c.z - dz * 6 + lz * 3], [c.x, c.y + 0.4, c.z]);
    toast('สะพานลอย ' + p.name);
    return;
  }
  if (!R.xray) toggleXray();
  // pressing again alternates: cut-away from above ground <-> walk-through inside the tunnel
  const inside = viewCrossing.last === p.id && !viewCrossing.inside;
  viewCrossing.last = p.id; viewCrossing.inside = inside;
  const W = (x, z, y) => toWorld(p, { x, z, y, h: 0 });
  if (inside) {
    const a = W(info.xu, info.plats[0].zc - 0.3, info.yX + 0.42), b = W(info.xu, info.plats[info.plats.length - 1].zc, info.yX + 0.38);
    flyCam([a.x, a.y, a.z], [b.x, b.y, b.z]);
    toast('เดินในทางลอด ' + p.name + ' กด U อีกครั้งเพื่อดูจากด้านบน X ขึ้นมาบนดิน');
  } else {
    const k = Math.max(0, info.D - 1.9);            // wider stations: step back further
    const e = W(info.xu - 3.5 - k * 0.4, info.zMid + 5.5 + k * 0.8, 2.6 + k * 0.45);
    flyCam([e.x, e.y, e.z], [c.x, c.y + 0.3, c.z]);
    toast('มองทะลุพื้นลงไปที่ทางลอด ' + p.name + ' กด U อีกครั้งเพื่อเข้าไปในทางลอด');
  }
}

const fileMenu = $('#fileMenu');
function closeMenus() { fileMenu.hidden = true; $('#btnFile').setAttribute('aria-expanded', 'false'); }
$('#btnFile').onclick = (e) => {
  e.stopPropagation();
  const open = fileMenu.hidden;
  fileMenu.hidden = !open; $('#btnFile').setAttribute('aria-expanded', open);
  if (open) fileMenu.querySelector('button').focus();
};
document.addEventListener('click', (e) => {
  if (!e.target.closest('.menu-wrap')) closeMenus();
  if (!e.target.closest('.listbox-wrap')) $$('.listbox').forEach(l => (l.hidden = true));
});
fileMenu.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  closeMenus();
  const act = b.dataset.act;
  if (act === 'demo') { pushUndo(); buildDemo(); toast('โหลดเลย์เอาต์ตัวอย่างแล้ว'); }
  if (act === 'export') {
    const blob = new Blob([JSON.stringify(exportData(), null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'tracklab-layout.json';
    document.body.appendChild(a); a.click(); a.remove();
    toast('บันทึกไฟล์แล้ว');
  }
  if (act === 'import') $('#fileInput').click();
  if (act === 'clear') {
    if (!confirm('ล้างรางและรถไฟทั้งหมด? กด Ctrl+Z เพื่อย้อนกลับได้')) return;
    pushUndo();
    layout.pieces.clear(); relink(); sim.trains = []; clearPeople();
    select(null); ui.sticky = null; changed();
  }
});
$('#fileInput').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try { pushUndo(); importData(JSON.parse(await f.text())); toast('เปิดไฟล์ ' + f.name + ' แล้ว'); }
  catch { toast('ไฟล์นี้ไม่ใช่เลย์เอาต์ของ TrackLab', true); }
};

// ---------------------------------------------------------
// inspector
// ---------------------------------------------------------
const insp = $('#inspector');

function renderInspector() {
  renderInspectorBody();
  addCollapseButton(insp);   // innerHTML was replaced, put the fold button back
}
function renderInspectorBody() {
  const s = ui.sel;
  if (s?.tid != null && sim.trains.some(t => t.id === s.tid)) return renderTrainInspector(sim.trains.find(t => t.id === s.tid));
  if (s?.pid != null && layout.pieces.has(s.pid)) return renderPieceInspector(layout.pieces.get(s.pid));
  if (s) { ui.sel = null; app.classList.remove('has-selection'); }
  renderOverview();
}

function totalLength() {
  let L = 0;
  for (const p of layout.pieces.values()) L += DEFS[p.type].paths[0].g.L;
  return L;
}

function renderOverview() {
  const st = stations();
  insp.innerHTML = `
    <div class="insp-title"><div><span class="eyebrow">ภาพรวม</span><h2>เลย์เอาต์ของคุณ</h2></div></div>
    <div class="stat-row">
      <div class="stat lead"><b class="tnum">${Math.round(totalLength())}</b><span>เมตร ความยาวรางทั้งหมด</span></div>
      <div class="stat"><b>${layout.pieces.size}</b><span>ชิ้นราง</span></div>
      <div class="stat"><b>${st.length}</b><span>สถานี</span></div>
      <div class="stat"><b>${sim.trains.length}</b><span>ขบวน</span></div>
    </div>
    <div class="section">
      <h3>ขบวนรถไฟ</h3>
      ${sim.trains.length ? `<div class="train-list">${sim.trains.map(t => `
        <button class="train-card" data-tid="${t.id}">
          <span class="chip" style="background:${t.color}"></span>
          <span><b>${esc(t.name)}</b><small data-live-status="${t.id}">${esc(trainStatus(t).text)}</small></span>
          ${ICON.chev}
        </button>`).join('')}</div>`
      : `<div class="empty">ยังไม่มีรถไฟ เลือกเครื่องมือ <b>รถไฟ</b> แล้วคลิกบนราง</div>`}
      <button class="btn btn-block" data-act="addTrain">${ICON.plus}เพิ่มรถไฟ</button>
    </div>
    <div class="section">
      <div class="stepper-row"><h3>ปริมาณผู้โดยสาร</h3><span class="tnum" id="volOut">${Math.round(people.volume * 100)}%</span></div>
      <input type="range" class="range" min="0" max="200" step="10" value="${Math.round(people.volume * 100)}" data-act="volume" aria-label="ปริมาณผู้โดยสาร">
    </div>
    <div class="note">${ICON.info}<span>เริ่มจากเลือกชิ้นรางทางซ้าย ชี้ไปที่ปลายรางสีเหลืองแล้วคลิกเพื่อต่อ ใช้ <b>ทางลาดขึ้น</b> เพื่อทำทางยกระดับ</span></div>`;
}

function renderPieceInspector(p) {
  const def = DEFS[p.type];
  const linked = p.links.filter(Boolean).length;
  const usable = usableConns(p.type).length;
  const lvl = (y) => (y / LEVEL_H).toFixed(1).replace('.0', '');
  const endY = p.y + def.paths[0].g.dy;
  insp.innerHTML = `
    <div class="insp-title">
      <div><span class="eyebrow">${def.label}</span><h2>${esc(def.isStation ? p.name : def.label)}</h2></div>
      <button class="btn btn-icon btn-ghost" data-act="deselect" aria-label="ปิด">${ICON.x}</button>
    </div>
    ${def.isStation ? `<div class="section"><h3>ชื่อสถานี</h3><input class="text-input" id="stName" value="${esc(p.name)}" maxlength="30"></div>
      <div class="section"><h3>ผู้โดยสารรอรถ</h3>
        <dl class="kv">${def.paths.map((_, k) => k).map(k => `<dt>ชานชาลา ${k + 1}</dt><dd data-live-wait="${k}">0 คน</dd>`).join('')}</dl>
        <div class="stepper-row"><span class="field-label">มาใหม่ต่อนาที</span><span class="tnum" id="rateOut">${p.paxRate ?? 14} คน</span></div>
        <input type="range" class="range" min="0" max="60" step="2" value="${p.paxRate ?? 14}" data-act="paxRate" aria-label="ผู้โดยสารมาใหม่ต่อนาที">
      </div>` : ''}
    ${def.isStation ? `<div class="section"><div class="stepper-row"><h3>ราง</h3><span class="tnum">${stationTracks(p.type)} ราง</span></div>
      ${stationDiagram(p)}
      <div class="trk-grid">
        <button class="btn btn-sm" data-act="trk" data-v="L+" ${stationTracks(p.type) >= MAX_TRACKS ? 'disabled' : ''}>${ICON.plus}เพิ่มซ้าย</button>
        <button class="btn btn-sm" data-act="trk" data-v="R+" ${stationTracks(p.type) >= MAX_TRACKS ? 'disabled' : ''}>${ICON.plus}เพิ่มขวา</button>
        <button class="btn btn-sm" data-act="trk" data-v="L-" ${stationTracks(p.type) <= 1 ? 'disabled' : ''}>${ICON.minus}ลดซ้าย</button>
        <button class="btn btn-sm" data-act="trk" data-v="R-" ${stationTracks(p.type) <= 1 ? 'disabled' : ''}>${ICON.minus}ลดขวา</button>
      </div>
      <div class="segmented seg-full" role="radiogroup" aria-label="ความยาวชานชาลา">
        <button role="radio" aria-checked="${!stationIsLong(p.type)}" data-act="stlen" data-v="0">ชานชาลาสั้น</button>
        <button role="radio" aria-checked="${stationIsLong(p.type)}" data-act="stlen" data-v="1">ชานชาลายาว</button>
      </div>
      <p class="muted">ซ้ายและขวานับตามทิศหัวลูกศรในภาพ รางเดิมอยู่ที่เดิมเสมอ ระยะห่างรางตรงกับประแจมาตรฐาน ต่อด้วยประแจได้พอดี</p></div>` : ''}
    ${def.double ? `<div class="section"><h3>ทางข้ามระหว่างชานชาลา</h3>
      <div class="segmented seg-full" role="radiogroup" aria-label="ทางข้ามชานชาลา">
        <button role="radio" aria-checked="${p.cross !== 'bridge'}" data-act="cross" data-v="under">ทางลอดใต้ราง</button>
        <button role="radio" aria-checked="${p.cross === 'bridge'}" data-act="cross" data-v="bridge">สะพานลอย</button>
      </div>
      <div class="stepper-row"><span class="field-label">ป้ายข้อความ${p.cross === 'bridge' ? 'สะพานลอย' : 'ทางลอด'}</span>
        <div class="segmented" role="radiogroup" aria-label="ป้ายข้อความทางข้าม">
          <button role="radio" aria-checked="${p.crossSigns !== false}" data-act="signs" data-v="1">เปิด</button>
          <button role="radio" aria-checked="${p.crossSigns === false}" data-act="signs" data-v="0">ปิด</button>
        </div></div>
      <button class="btn" data-act="viewCross">${ICON.eye}${p.cross === 'bridge' ? 'ไปดูสะพานลอย' : 'มุดลงไปดูทางลอดใต้ดิน'}</button>
      <p class="muted">กด <kbd>U</kbd> ไปดูทางลอดที่ใกล้ที่สุด <kbd>Q</kbd> <kbd>E</kbd> เลื่อนกล้องลงและขึ้น <kbd>X</kbd> เปิดปิดมองทะลุพื้น</p></div>` : ''}
    ${def.isSwitch ? `<div class="section"><h3>ทิศทางประแจ</h3>
      <div class="segmented seg-full" role="radiogroup" aria-label="ทิศทางประแจ">
        <button role="radio" aria-checked="${p.state === 0}" data-act="sw" data-v="0">ทางตรง</button>
        <button role="radio" aria-checked="${p.state === 1}" data-act="sw" data-v="1">ทางแยก</button>
      </div>
      <p class="muted">รถไฟที่มีเส้นทางจะสับประแจให้เองอัตโนมัติ</p></div>` : ''}
    <dl class="kv">
      <dt>ความยาว</dt><dd>${def.paths[0].g.L.toFixed(2)} ม.</dd>
      <dt>ระดับความสูง</dt><dd>${lvl(p.y)}${Math.abs(endY - p.y) > 0.01 ? ' ถึง ' + lvl(endY) : ''}</dd>
      <dt>ปลายที่ต่อแล้ว</dt><dd>${linked} จาก ${usable}</dd>
    </dl>
    <div class="btn-row">
      <button class="btn" data-act="move">${ICON.move}ย้าย</button>
      ${linked < usable ? `<button class="btn" data-act="extend">${ICON.link}ต่อรางจากชิ้นนี้</button>` : ''}
      <button class="btn btn-danger" data-act="delete">${ICON.trash}ลบชิ้นนี้</button>
    </div>`;
  const nm = $('#stName');
  if (nm) nm.addEventListener('change', () => {
    const v = nm.value.trim();
    if (!v) { nm.setAttribute('aria-invalid', 'true'); toast('ใส่ชื่อสถานีก่อน', true); return; }
    nm.removeAttribute('aria-invalid');
    p.name = v; layout.version++; changed();
  });
}

function renderTrainInspector(t) {
  const st = trainStatus(t);
  const stList = stations();
  insp.innerHTML = `
    <div class="insp-title">
      <div style="flex:1"><span class="eyebrow">ขบวนรถไฟ</span>
        <input class="text-input" id="trName" value="${esc(t.name)}" maxlength="24" aria-label="ชื่อขบวน" style="font-size:var(--fs-xl);font-weight:700;min-height:44px">
      </div>
      <button class="btn btn-icon btn-ghost" data-act="deselect" aria-label="ปิด">${ICON.x}</button>
    </div>
    <div class="stepper-row"><span class="badge ${st.cls}" data-live-badge="${t.id}">${esc(st.text)}</span><span class="muted">ผู้โดยสาร <b class="tnum" data-live-load="${t.id}">${t.load || 0} คน</b></span></div>
    <div class="btn-row">
      ${t.running
        ? `<button class="btn btn-primary" data-act="stopTrain">${ICON.stop}หยุดรถ</button>`
        : `<button class="btn btn-primary" data-act="startTrain">${ICON.play}${t.route.stops.length ? 'เริ่มเดินตามเส้นทาง' : 'เริ่มวิ่ง'}</button>`}
      <button class="btn" data-act="reverse" title="กลับทิศ">${ICON.swap}กลับทิศ</button>
      <button class="btn" data-act="follow" aria-pressed="${cam.followId === t.id}">${ICON.eye}ตามกล้อง</button>
    </div>
    <div class="section">
      <h3>เส้นทางเดินรถ</h3>
      <button class="btn btn-block ${ui.routePick === t.id ? 'btn-primary' : ''}" data-act="pickRoute">${ICON.link}${ui.routePick === t.id ? 'กำลังคลิกกำหนดเส้นทาง... กดเพื่อจบ' : 'กำหนดเส้นทางบนแผนที่ (คลิกราง)'}</button>
      ${t.route.stops.length ? `<ol class="stops">${t.route.stops.map((s, i) => {
        const sp = layout.pieces.get(s.pid); const sd = sp ? DEFS[sp.type] : null;
        return `
        <li class="stop ${s.pass ? 'pass' : ''} ${i === t.ri && t.running ? 'current' : ''}" data-i="${i}">
          <span class="stop-num">${i + 1}</span>
          <span class="stop-name" title="${esc(sp ? (sp.name || sd.label) : '?')}">${esc(sp ? (sp.name || sd.label) : '?')}</span>
          ${s.pass ? '<span class="muted">ผ่าน ไม่จอด</span>' : `<span class="dwell"><button class="btn btn-icon btn-sm btn-ghost" data-act="dw-" aria-label="ลดเวลาจอด">${ICON.minus}</button>
            <input type="number" min="0" max="600" value="${s.dwell}" data-act="dwell" aria-label="เวลาจอด (วินาที)"><small>วิ</small>
            <button class="btn btn-icon btn-sm btn-ghost" data-act="dw+" aria-label="เพิ่มเวลาจอด">${ICON.plus}</button></span>`}
          <button class="btn btn-icon btn-sm btn-ghost" data-act="rmStop" aria-label="ลบจุดนี้">${ICON.x}</button>
          <span class="stop-meta">
            ${sd?.isStation ? `<button class="mini-tag" data-act="togglePass">${s.pass ? 'เปลี่ยนเป็นจุดจอด' : 'เปลี่ยนเป็นผ่าน'}</button>` : ''}
            ${sd && sd.paths.length > 1 ? `<button class="mini-tag" data-act="track">${sd.isSwitch ? 'ทาง: ' + (s.track == null ? 'อัตโนมัติ' : s.track ? 'แยก' : 'ตรง') : 'ชานชาลา: ' + (s.track == null ? 'อัตโนมัติ' : s.track + 1)}</button>` : ''}
            ${i > 0 ? `<button class="mini-tag" data-act="up" aria-label="เลื่อนขึ้น">เลื่อนขึ้น</button>` : ''}
          </span>
        </li>`; }).join('')}</ol>`
      : `<div class="empty">${stList.length ? 'ยังไม่มีจุดจอด เพิ่มสถานีที่ต้องการให้รถไฟวิ่งไปจอด' : 'ยังไม่มีสถานี วางชิ้น <b>สถานี</b> บนรางก่อน'}</div>`}
      <div class="listbox-wrap">
        <button class="btn btn-block" data-act="openStops" aria-haspopup="listbox" aria-expanded="false" ${stList.length ? '' : 'disabled'}>${ICON.plus}เพิ่มจุดจอด</button>
        <div class="listbox" role="listbox" aria-label="เลือกสถานี" hidden>
          ${stList.map(s => `<button class="opt" role="option" data-act="addStop" data-pid="${s.id}">${esc(s.name)}</button>`).join('')}
        </div>
      </div>
      <button class="btn" data-act="loop" aria-pressed="${t.route.loop}">วนซ้ำเส้นทาง ${t.route.loop ? 'เปิด' : 'ปิด'}</button>
    </div>
    <div class="section">
      <h3>สีขบวน</h3>
      <div class="swatches" role="radiogroup" aria-label="สีขบวน">
        ${TRAIN_COLORS.map(c => `<button class="swatch" role="radio" aria-checked="${c === t.color}" aria-label="สี ${c}" data-act="color" data-c="${c}" style="background:${c}"></button>`).join('')}
      </div>
    </div>
    <div class="section">
      <div class="stepper-row"><h3>จำนวนตู้</h3>
        <div class="stepper"><button class="btn btn-icon btn-sm" data-act="cars-" aria-label="ลดตู้">${ICON.minus}</button><output class="tnum">${t.cars}</output><button class="btn btn-icon btn-sm" data-act="cars+" aria-label="เพิ่มตู้">${ICON.plus}</button></div>
      </div>
      <h3 style="margin-top:var(--sp-3)">เลขตู้</h3>
      <div class="carno-grid">
        ${Array.from({ length: t.cars }, (_, c) => `<label class="carno"><span>${c === 0 ? 'ตู้หัว' : c === t.cars - 1 ? 'ตู้ท้าย' : 'ตู้ ' + (c + 1)}</span><input class="text-input tnum" data-act="carNo" data-c="${c}" value="${esc(carNo(t, c))}" maxlength="8" spellcheck="false" autocomplete="off" aria-label="เลขตู้ที่ ${c + 1}"></label>`).join('')}
      </div>
      ${t.carNos?.some(v => v) ? `<button class="mini-tag" data-act="carNoReset">ใช้เลขอัตโนมัติ</button>` : ''}
      <div class="stepper-row"><h3>ความเร็วสูงสุด</h3><span class="tnum" id="vOut">${Math.round(t.vmax * 20)} กม./ชม.</span></div>
      <input type="range" class="range" min="2" max="12" step="0.5" value="${t.vmax}" data-act="vmax" aria-label="ความเร็วสูงสุด">
    </div>
    <button class="btn btn-danger btn-block" data-act="delete">${ICON.trash}ลบขบวนนี้</button>`;
  $('#trName').addEventListener('change', (e) => { t.name = e.target.value.trim() || t.name; saveSoon(); });
  for (const inp of insp.querySelectorAll('[data-act="carNo"]')) {
    const commit = () => {
      const c = +inp.dataset.c, v = inp.value.replace(/\s+/g, '').slice(0, 8);
      t.carNos = t.carNos || [];
      t.carNos[c] = v;                       // empty = back to the automatic number
      inp.value = carNo(t, c);
      saveSoon();
      if (!insp.querySelector('[data-act="carNoReset"]') && t.carNos.some(x => x)) renderInspector();
    };
    inp.addEventListener('change', commit);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } e.stopPropagation(); });
  }
}

insp.addEventListener('click', (e) => {
  const card0 = e.target.closest('.train-card');
  if (card0) return select({ tid: +card0.dataset.tid });
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act;
  const t = ui.sel?.tid != null ? sim.trains.find(x => x.id === ui.sel.tid) : null;
  const p = ui.sel?.pid != null ? layout.pieces.get(ui.sel.pid) : null;
  const card = e.target.closest('.train-card');
  if (card) return select({ tid: +card.dataset.tid });
  switch (act) {
    case 'deselect': return select(null);
    case 'addTrain': return setTool('train');
    case 'delete': return deleteSelection();
    case 'sw': p.state = +b.dataset.v; layout.version++; changed(); return;
    case 'viewCross': return viewCrossing(p);
    case 'signs': pushUndo(); p.crossSigns = b.dataset.v === '1'; layout.version++; changed(); renderInspector(); return;
    case 'cross': p.cross = b.dataset.v; for (const q of people.list) if (q.pid === p.id) q.pid = -1; layout.version++; changed(); return;
    case 'move': startMove(p.id); return;
    case 'trk': editTracks(p, b.dataset.v[0] === 'L' ? -1 : 1, b.dataset.v[1] === '+' ? 1 : -1); return;
    case 'stlen': { const d = DEFS[p.type]; setStationType(p, stationKey(d.gaps, d.anchor, b.dataset.v === '1')); return; }
    case 'extend': {
      const free = p.conns.map((_, i) => i).filter(i => !p.links[i] && !DEFS[p.type].dead.includes(i));
      ui.sticky = { pid: p.id, c: free[0] };
      select(null); setTool('build');
      toast('เลือกชิ้นราง แล้วคลิกเพื่อต่อ');
      return;
    }
    case 'startTrain': startTrain(t); if (!t.plan && t.route.stops.length) toast(t.msg, true); renderInspector(); saveSoon(); return;
    case 'stopTrain': stopTrain(t); renderInspector(); saveSoon(); return;
    case 'reverse': reverseTrain(t); if (t.running) startTrain(t); saveSoon(); return;
    case 'follow': cam.followId = cam.followId === t.id ? null : t.id; renderInspector(); if (ui.tool === 'camera') renderCameraPanel(); return;
    case 'openStops': {
      const lb = b.nextElementSibling;
      lb.hidden = !lb.hidden; b.setAttribute('aria-expanded', !lb.hidden);
      if (!lb.hidden) lb.querySelector('.opt')?.focus();
      e.stopPropagation();
      return;
    }
    case 'addStop': t.route.stops.push({ pid: +b.dataset.pid, dwell: 10 }); routeChanged(t); return;
    case 'rmStop': {
      const i = +b.closest('.stop').dataset.i;
      t.route.stops.splice(i, 1);
      routeChanged(t); return;
    }
    case 'dw-': case 'dw+': {
      const i = +b.closest('.stop').dataset.i;
      const s = t.route.stops[i];
      s.dwell = Math.max(0, Math.min(600, s.dwell + (act === 'dw+' ? 5 : -5)));
      b.closest('.stop').querySelector('input').value = s.dwell; saveSoon(); return;
    }
    case 'loop': t.route.loop = !t.route.loop; routeChanged(t); return;
    case 'pickRoute': setRoutePick(ui.routePick === t.id ? null : t.id); return;
    case 'togglePass': { const s = t.route.stops[+b.closest('.stop').dataset.i]; s.pass = !s.pass; if (!s.pass && !s.dwell) s.dwell = 10; routeChanged(t); return; }
    case 'track': {
      const s = t.route.stops[+b.closest('.stop').dataset.i];
      const n = DEFS[layout.pieces.get(s.pid).type].paths.length;
      s.track = s.track == null ? 0 : s.track + 1 < n ? s.track + 1 : null;
      routeChanged(t); return;
    }
    case 'up': { const i = +b.closest('.stop').dataset.i; const a = t.route.stops; [a[i - 1], a[i]] = [a[i], a[i - 1]]; routeChanged(t); return; }
    case 'color': t.color = b.dataset.c; renderInspector(); saveSoon(); return;
    case 'carNoReset': t.carNos = []; renderInspector(); saveSoon(); toast('ใช้เลขตู้อัตโนมัติแล้ว'); return;
    case 'cars-': case 'cars+': t.cars = Math.max(1, Math.min(8, t.cars + (act === 'cars+' ? 1 : -1))); renderInspector(); saveSoon(); return;
  }
});
insp.addEventListener('change', (e) => {
  const t = ui.sel?.tid != null ? sim.trains.find(x => x.id === ui.sel.tid) : null;
  if (!t) return;
  if (e.target.dataset.act === 'dwell') {
    const i = +e.target.closest('.stop').dataset.i;
    const v = Math.max(0, Math.min(600, Math.round(+e.target.value || 0)));
    t.route.stops[i].dwell = v; e.target.value = v; saveSoon();
  }
});
insp.addEventListener('input', (e) => {
  if (e.target.dataset.act === 'paxRate') { const p = layout.pieces.get(ui.sel.pid); p.paxRate = +e.target.value; $('#rateOut').textContent = p.paxRate + ' คน'; saveSoon(); return; }
  if (e.target.dataset.act === 'volume') { people.volume = +e.target.value / 100; $('#volOut').textContent = e.target.value + '%'; return; }
  const t = ui.sel?.tid != null ? sim.trains.find(x => x.id === ui.sel.tid) : null;
  if (t && e.target.dataset.act === 'vmax') { t.vmax = +e.target.value; $('#vOut').textContent = Math.round(t.vmax * 20) + ' กม./ชม.'; saveSoon(); }
});
// listbox keyboard: arrows move, Esc closes
insp.addEventListener('keydown', (e) => {
  const opt = e.target.closest('.opt'); if (!opt) return;
  const opts = $$('.opt', opt.parentElement); const i = opts.indexOf(opt);
  if (e.key === 'ArrowDown') { e.preventDefault(); opts[(i + 1) % opts.length].focus(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); opts[(i - 1 + opts.length) % opts.length].focus(); }
  if (e.key === 'Escape') { opt.parentElement.hidden = true; e.stopPropagation(); }
});

/** Cheap live refresh (no re-render, keeps focus in inputs). */
let lastRi = new Map();
function liveUI() {
  for (const t of sim.trains) {
    const st = trainStatus(t);
    $$(`[data-live-status="${t.id}"]`).forEach(el => (el.textContent = st.text));
    $$(`[data-live-badge="${t.id}"]`).forEach(el => { el.textContent = st.text; el.className = 'badge ' + st.cls; });
    const key = t.ri + ':' + t.running;
    if (ui.sel?.tid === t.id && lastRi.get(t.id) !== key && !insp.contains(document.activeElement)) renderInspector();
    lastRi.set(t.id, key);
  }
  const selT = ui.sel?.tid != null ? sim.trains.find(x => x.id === ui.sel.tid) : null;
  showRoute(selT && !cam.rec && !cam.playing ? selT : null);
  const tt = totals();
  $('#paxWait').textContent = tt.waiting; $('#paxOn').textContent = tt.onboard; $('#paxOut').textContent = tt.alighted;
  if (ui.sel?.pid != null) {
    const w = waitingAt(ui.sel.pid);
    $$('[data-live-wait]').forEach(el => (el.textContent = (w[+el.dataset.liveWait] || 0) + ' คน'));
  }
  $$('[data-live-load]').forEach(el => { const t = sim.trains.find(x => x.id === +el.dataset.liveLoad); if (t) el.textContent = (t.load || 0) + ' คน'; });
  const s = Math.floor(sim.time);
  $('#clock').textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  if (cam.rec) {
    const r = Math.floor(recSeconds());
    $('#recTime').textContent = String(Math.floor(r / 60)).padStart(2, '0') + ':' + String(r % 60).padStart(2, '0');
  }
}

// ---------------------------------------------------------
// camera panel + recording
// ---------------------------------------------------------
function renderCameraPanel() {
  $('#camList').innerHTML = cam.shots.length ? cam.shots.map((s, i) => `
    <li class="stop" data-i="${i}">
      <span class="stop-num">${i + 1}</span>
      <button class="stop-name goto" data-cact="goto" title="ดูช็อตนี้">ช็อต ${i + 1}</button>
      <span class="muted">${i ? '' : 'เริ่ม'}</span>
      <button class="btn btn-icon btn-sm btn-ghost" data-cact="rm" aria-label="ลบช็อต">${ICON.x}</button>
      <div class="stop-meta">
        ${i ? `<span class="dwell"><small>เลื่อนมา</small><input type="number" min="0.5" max="60" step="0.5" value="${s.dur}" data-cact="dur" aria-label="เวลาเลื่อนมาช็อตนี้ (วินาที)"><small>วิ</small></span>` : ''}
        <span class="dwell"><small>หยุดนิ่ง</small><input type="number" min="0" max="60" step="0.5" value="${+s.hold || 0}" data-cact="hold" aria-label="หยุดนิ่งที่ช็อตนี้ก่อนไปช็อตถัดไป (วินาที)"><small>วิ</small></span>
      </div>
    </li>`).join('') : '<li class="empty">ยังไม่มีช็อต ต้องมีอย่างน้อย 2 ช็อตจึงเล่นได้</li>';
  $('#camFollow').innerHTML = [`<button role="radio" aria-checked="${cam.followId == null}" data-f="">ไม่ติดตาม</button>`]
    .concat(sim.trains.map(t => `<button role="radio" aria-checked="${cam.followId === t.id}" data-f="${t.id}">${esc(t.name)}</button>`)).join('');
  $('#camLoop').setAttribute('aria-pressed', cam.loop);
  $$('#recQuality button').forEach(b => b.setAttribute('aria-checked', +b.dataset.q === cam.quality));
  $('#camPlay').disabled = cam.shots.length < 2;
  $('#recPath').disabled = cam.shots.length < 2 || !canRecord();
  $('#recFree').disabled = !canRecord();
  $('#camPlay span').textContent = cam.playing ? 'หยุดกล้อง' : 'เล่นกล้อง';
}
$('#camAdd').onclick = () => { addShot(); renderCameraPanel(); saveSoon(); toast('เพิ่มช็อต ' + cam.shots.length + ' แล้ว'); };
$('#camList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cact]'); if (!b) return;
  const i = +b.closest('.stop').dataset.i;
  if (b.dataset.cact === 'goto') gotoShot(i);
  if (b.dataset.cact === 'rm') { cam.shots.splice(i, 1); if (cam.shots[0]) cam.shots[0].dur = 0; renderCameraPanel(); saveSoon(); }
});
$('#camList').addEventListener('change', (e) => {
  const act = e.target.dataset.cact;
  if (act !== 'dur' && act !== 'hold') return;
  const i = +e.target.closest('.stop').dataset.i;
  if (act === 'dur') { cam.shots[i].dur = Math.max(0.5, Math.min(60, +e.target.value || 4)); e.target.value = cam.shots[i].dur; }
  else { cam.shots[i].hold = Math.max(0, Math.min(60, +e.target.value || 0)); e.target.value = cam.shots[i].hold; }
  saveSoon();
});
$('#camFollow').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  cam.followId = b.dataset.f ? +b.dataset.f : null; renderCameraPanel();
});
$('#camLoop').onclick = () => { cam.loop = !cam.loop; renderCameraPanel(); saveSoon(); };
$('#recQuality').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  cam.quality = +b.dataset.q; renderCameraPanel(); saveSoon();
});
function enterCinema(on) { app.classList.toggle('cinema', on); setEndsVisible(!on && (ui.tool === 'build' || ui.tool === 'select')); if (on) { setGhost(null); ui.ghost = null; } }
$('#camPlay').onclick = () => {
  if (cam.playing) { stopPath(); return; }
  if (playPath(() => { enterCinema(false); renderCameraPanel(); })) { enterCinema(true); renderCameraPanel(); toast('กด Esc เพื่อหยุด'); }
};
function beginRecord(withPath) {
  enterCinema(true);
  if (!ui.playing) togglePlay();
  const onStop = (name) => { $('#recIndicator').hidden = true; enterCinema(false); renderCameraPanel(); toast('บันทึกวิดีโอแล้ว ' + name); };
  if (!startRecording(onStop)) { enterCinema(false); toast('เบราว์เซอร์นี้อัดวิดีโอไม่ได้ ลองใช้ Chrome หรือ Edge', true); return; }
  $('#recIndicator').hidden = false;
  if (withPath) playPath(() => stopRecording());
}
$('#recPath').onclick = () => beginRecord(true);
$('#recFree').onclick = () => beginRecord(false);
$('#recStop').onclick = () => { if (cam.playing) stopPath(); stopRecording(); };

// ---------------------------------------------------------
// minimap
// ---------------------------------------------------------
const mm = $('#minimap'), mctx = mm.getContext('2d');
let mmT = { s: 1, ox: 0, oy: 0 };
const PLAT_W_MM = 1.5; // platform width in world units (matches track.js PLAT_W)
function drawMinimap() {
  const W = mm.width, H = mm.height;
  const night = R.night;
  mctx.clearRect(0, 0, W, H);
  mctx.fillStyle = night ? '#18202a' : '#f3f4ef'; mctx.fillRect(0, 0, W, H);
  const pts = [];
  for (const p of layout.pieces.values()) for (const c of p.conns) pts.push(c);
  const tg = R.controls.target; pts.push({ x: tg.x, z: tg.z });
  let minX = Math.min(...pts.map(p => p.x)), maxX = Math.max(...pts.map(p => p.x));
  let minZ = Math.min(...pts.map(p => p.z)), maxZ = Math.max(...pts.map(p => p.z));
  const pad = 6; minX -= pad; maxX += pad; minZ -= pad; maxZ += pad;
  const s = Math.min(W / (maxX - minX), H / (maxZ - minZ));
  const ox = (W - (maxX - minX) * s) / 2 - minX * s, oy = (H - (maxZ - minZ) * s) / 2 - minZ * s;
  mmT = { s, ox, oy };
  const X = (x) => x * s + ox, Y = (z) => z * s + oy;
  mctx.lineCap = 'round'; mctx.lineJoin = 'round';
  const pathLine = (p, path, n = 12) => {
    mctx.beginPath();
    for (let i = 0; i <= n; i++) { const w = toWorld(p, sampleLocal(path.g, path.g.L * i / n)); i ? mctx.lineTo(X(w.x), Y(w.z)) : mctx.moveTo(X(w.x), Y(w.z)); }
  };
  // stations: a pale platform band behind the track
  for (const p of layout.pieces.values()) {
    const def = DEFS[p.type];
    if (!def.isStation) continue;
    const info = stationInfo(p);
    for (const P of info.plats) {
      const a = toWorld(p, { x: 0.3, z: P.zc, y: 0, h: 0 }), b = toWorld(p, { x: info.L - 0.3, z: P.zc, y: 0, h: 0 });
      mctx.strokeStyle = night ? '#6a3438' : '#f1c4c6'; mctx.lineWidth = Math.max(4, PLAT_W_MM * s);
      mctx.beginPath(); mctx.moveTo(X(a.x), Y(a.z)); mctx.lineTo(X(b.x), Y(b.z)); mctx.stroke();
    }
  }
  // track
  for (const p of layout.pieces.values()) {
    const def = DEFS[p.type];
    def.paths.forEach((path, pi) => {
      pathLine(p, path);
      const elev = p.y > 0.05 || p.y + path.g.dy > 0.05;
      mctx.strokeStyle = def.isStation ? (night ? '#ef6a6f' : '#b3202a') : elev ? (night ? '#8ea0c2' : '#6d7f9f') : (night ? '#6b7682' : '#9aa19b');
      mctx.lineWidth = def.isStation ? 3 : (def.isSwitch && pi ? 2 : 3);
      mctx.globalAlpha = def.isSwitch && p.state !== pi ? 0.45 : 1;
      mctx.stroke();
      mctx.globalAlpha = 1;
    });
  }
  // trains: follow the track (no straight chord on curves), dark outline so every colour reads
  for (const t of sim.trains) {
    if (!t.segs?.length) continue;
    const len = trainLength(t), pts = [];
    for (let d = 0; d <= len + 1e-6; d += Math.max(0.4, len / 40)) pts.push(pointBehind(t, Math.min(d, len)));
    pts.push(pointBehind(t, len));
    const line = () => { mctx.beginPath(); pts.forEach((q, i) => (i ? mctx.lineTo(X(q.x), Y(q.z)) : mctx.moveTo(X(q.x), Y(q.z)))); };
    const selT = ui.sel?.tid === t.id;
    line(); mctx.strokeStyle = night ? '#0d1116' : '#1c2320'; mctx.lineWidth = selT ? 10 : 8; mctx.stroke();
    line(); mctx.strokeStyle = t.color; mctx.lineWidth = selT ? 6 : 4.5; mctx.stroke();
    const h = pts[0];
    mctx.fillStyle = '#ffffff'; mctx.strokeStyle = '#1c2320'; mctx.lineWidth = 1.5;
    mctx.beginPath(); mctx.arc(X(h.x), Y(h.z), 3.2, 0, Math.PI * 2); mctx.fill(); mctx.stroke();
  }
  // camera target
  mctx.strokeStyle = night ? '#eef1f4' : '#1c2320'; mctx.lineWidth = 2;
  mctx.beginPath(); mctx.arc(X(tg.x), Y(tg.z), 7, 0, Math.PI * 2); mctx.stroke();
}
mm.addEventListener('click', (e) => {
  const r = mm.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width * mm.width - mmT.ox) / mmT.s;
  const z = ((e.clientY - r.top) / r.height * mm.height - mmT.oy) / mmT.s;
  const d = { x: x - R.controls.target.x, z: z - R.controls.target.z };
  R.controls.target.x += d.x; R.controls.target.z += d.z;
  R.camera.position.x += d.x; R.camera.position.z += d.z;
});

// ---------------------------------------------------------
// toast
// ---------------------------------------------------------
let toastT = 0;
function toast(msg, warn = false) {
  const el = $('#toast');
  el.textContent = msg; el.classList.toggle('warn', warn); el.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 2600);
}

// ---------------------------------------------------------
// demo layout: oval with a passing loop, elevated station, 2 trains
// ---------------------------------------------------------
function attach(type, toPiece, toConn, k = 0, extra = {}) {
  const end = toPiece.conns[toConn];
  const pl = placementForAttach(type, k, end);
  const p = makePiece(type, pl.x, pl.z, pl.y, pl.rot, extra);
  layout.pieces.set(p.id, p);
  return p;
}
function buildDemo() {
  layout.pieces.clear(); layout.nextId = 1; sim.trains = []; sim.nextId = 1;
  const sw1 = makePiece('switch_r', 0, 0, 0, 0); layout.pieces.set(sw1.id, sw1);
  // side A: double-track station with underpass between the two switches
  const a1 = attach('straight', sw1, 1);
  const stA = attach('station2_l', a1, 1, 0, { name: 'สถานีกลาง', cross: 'under' });
  const a2 = attach('straight', stA, 1);
  const g1 = attach('gentle_l', sw1, 2);          // its end meets track 2 of the station
  const g2 = attach('gentle_l', stA, 3);
  const sw2 = attach('switch_l', g2, 1, 2);
  const stB = stA;
  // far curve
  let c = sw2;
  let conn = 0;
  for (let i = 0; i < 4; i++) { c = attach('curve_l', c, conn); conn = 1; }
  // elevated side B
  const r1 = attach('ramp_up', c, 1);
  const stC = attach('station_l', r1, 1, 0, { name: 'สถานีลอยฟ้า' });
  const r2 = attach('ramp_down', stC, 1);
  c = r2;
  for (let i = 0; i < 4; i++) c = attach('curve_l', c, 1);
  // a spur with a buffer under the viaduct
  relink();
  ui.sel = null; ui.sticky = null; setSelection(null, null); app.classList.remove('has-selection');
  void a2; void g1;
  clearPeople();
  // trains
  const t1 = createTrain({ pid: a1.id, pi: 0, dir: 1 }, { name: 'ขบวน 1', color: TRAIN_COLORS[0], cars: 3, vmax: 5 });
  t1.route = { stops: [{ pid: stA.id, dwell: 8 }, { pid: stC.id, dwell: 6 }], loop: true };
  const firstCurve = [...layout.pieces.values()].find(p => p.type === 'curve_l' && p.id > stC.id);
  const t2 = createTrain({ pid: firstCurve.id, pi: 0, dir: 1 }, { name: 'ขบวน 2', color: TRAIN_COLORS[1], cars: 2, vmax: 6 });
  t2.route = { stops: [{ pid: stB.id, dwell: 10 }, { pid: stC.id, dwell: 8 }], loop: true };
  t1.load = 18; t2.load = 12;
  startTrain(t1); startTrain(t2);
  // promo camera shots
  cam.shots = [
    { pos: [-14, 20, 22], target: [12, 0, -8], dur: 0 },
    { pos: [6, 4.5, 6], target: [16, 0.6, 0], dur: 5 },
    { pos: [40, 6, -30], target: [24, 1.4, -16], dur: 6 },
    { pos: [30, 34, 26], target: [14, 0, -8], dur: 6 },
  ];
  R.camera.position.set(-6, 30, 34); R.controls.target.set(14, 0, -8);
  changed();
}

// ---------------------------------------------------------
// boot + main loop
// ---------------------------------------------------------
initRenderer($('#viewport'));
initPeopleMeshes();
sim.trackScore = (pid, pi) => (waitingAt(pid)[pi] || 0) * 2;
buildPalette();
for (const id of ['palette', 'cameraPanel', 'minimapWrap']) addCollapseButton(document.getElementById(id));
setTool('select');                                   // open on the Select tool
$('#btnPlay').setAttribute('aria-pressed', ui.playing);
let loaded = false;
try {
  const raw = localStorage.getItem(STORE);
  if (raw) { importData(JSON.parse(raw)); loaded = layout.pieces.size > 0; }
} catch { loaded = false; }
if (!loaded) buildDemo();

let last = performance.now(), acc10 = 0, acc4 = 0, accSave = 0;
function loop(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (ui.playing) {
    let simDt = dt * ui.timeScale;
    while (simDt > 1e-6) { const h = Math.min(1 / 60, simDt); stepSim(h); stepPeople(h); simDt -= h; }
  }
  renderPeople(sim.time);
  rebuildTrack();
  updateTrains();
  keyPan(dt);
  updateCamera(dt);
  renderFrame(dt);
  acc10 += dt; acc4 += dt; accSave += dt;
  if (acc10 > 0.1) { acc10 = 0; drawMinimap(); }
  if (acc4 > 0.25) { acc4 = 0; liveUI(); }
  if (accSave > 5) { accSave = 0; saveNow(); }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
window.addEventListener('beforeunload', saveNow);

// expose for debugging / other agents: window.TrackLab
window.TrackLab = { layout, sim, R, cam, ui, buildDemo, exportData, importData, select, setStationType };
