// =========================================================
// camera.js : camera shots (keyframes), smooth fly-through,
// follow-a-train, and video recording of the 3D canvas only.
// =========================================================
import * as THREE from 'three';
import { R, resize } from './render.js';
import { sim, pointBehind } from './sim.js';

export const cam = {
  shots: [],            // [{pos:[x,y,z], target:[x,y,z], dur:seconds to fly here, hold:seconds to stay still here}]
  playing: false, loop: false, t: 0, onEnd: null,
  followId: null,
  rec: null,            // {recorder, chunks, start, mime, prevStyle}
  quality: 1440,
};

const ease = (u) => 0.5 - 0.5 * Math.cos(Math.PI * u); // ease-in-out (sine)

export function addShot() {
  const p = R.camera.position, t = R.controls.target;
  cam.shots.push({ pos: [p.x, p.y, p.z], target: [t.x, t.y, t.z], dur: cam.shots.length ? 4 : 0, hold: 0 });
}
export function gotoShot(i) {
  const s = cam.shots[i];
  if (!s) return;
  flyTo(s, 1.2);
}

let fly = null; // single-shot transition {from, to, t, dur}
export function flyCam(pos, target, dur = 1.2) { flyTo({ pos, target }, dur); }
function flyTo(shot, dur) {
  fly = {
    p0: R.camera.position.clone(), t0: R.controls.target.clone(),
    p1: new THREE.Vector3(...shot.pos), t1: new THREE.Vector3(...shot.target), t: 0, dur,
  };
}

const durOf = (s) => Math.max(0.2, +s.dur || 0);
const holdOf = (s) => Math.max(0, +s.hold || 0);

/**
 * Timeline of the camera path: holds (stand still at a shot) and runs (fly through shots).
 * Shots without a hold are flown through without stopping, eased over the whole run, so a path
 * with no holds moves exactly as before; a hold makes the camera ease in, stop, wait, and ease out.
 */
function timeline() {
  const n = cam.shots.length, ph = [];
  if (holdOf(cam.shots[0])) ph.push({ hold: 0, d: holdOf(cam.shots[0]) });
  let i = 0;
  while (i < n - 1) {
    let j = i + 1;
    while (j < n - 1 && !holdOf(cam.shots[j])) j++;
    let d = 0;
    for (let k = i + 1; k <= j; k++) d += durOf(cam.shots[k]);
    ph.push({ a: i, b: j, d });
    if (holdOf(cam.shots[j])) ph.push({ hold: j, d: holdOf(cam.shots[j]) });
    i = j;
  }
  return ph;
}

export function playPath(onEnd) {
  if (cam.shots.length < 2) return false;
  cam.followId = null;
  cam.playing = true; cam.t = 0; cam.onEnd = onEnd || null;
  fly = null;
  R.controls.enabled = false;
  return true;
}
export function stopPath() {
  cam.playing = false;
  R.controls.enabled = true;
  const cb = cam.onEnd; cam.onEnd = null;
  cb && cb();
}

function pathCurves() {
  const pts = cam.shots.map(s => new THREE.Vector3(...s.pos));
  const tgs = cam.shots.map(s => new THREE.Vector3(...s.target));
  return [new THREE.CatmullRomCurve3(pts, false, 'centripetal'), new THREE.CatmullRomCurve3(tgs, false, 'centripetal')];
}

let curves = null, curvesKey = '';
const _v = new THREE.Vector3();
let followPrev = null;

/** Call every frame with real (unscaled) dt. */
export function updateCamera(dt) {
  if (cam.playing) {
    const key = JSON.stringify(cam.shots);
    if (key !== curvesKey) { curves = pathCurves(); curvesKey = key; }
    const ph = timeline();
    const T = ph.reduce((a, p) => a + p.d, 0);
    cam.t += dt;
    if (cam.t >= T) {
      if (cam.loop && !cam.rec) cam.t = 0;
      else { cam.t = T; applyPathAt(T, ph); stopPath(); return; }
    }
    applyPathAt(cam.t, ph);
    return;
  }
  if (fly) {
    fly.t += dt;
    const u = ease(Math.min(1, fly.t / fly.dur));
    R.camera.position.lerpVectors(fly.p0, fly.p1, u);
    R.controls.target.lerpVectors(fly.t0, fly.t1, u);
    if (fly.t >= fly.dur) fly = null;
    return;
  }
  if (cam.followId != null) {
    const t = sim.trains.find(x => x.id === cam.followId);
    if (!t) { cam.followId = null; followPrev = null; return; }
    const h = pointBehind(t, 0.5);
    _v.set(h.x, h.y + 0.6, h.z);
    if (!followPrev) followPrev = R.controls.target.clone();
    const k = 1 - Math.exp(-dt * 6);
    const next = followPrev.clone().lerp(_v, k);
    const delta = next.clone().sub(R.controls.target);
    R.controls.target.add(delta); R.camera.position.add(delta);
    followPrev = next;
  } else followPrev = null;
}

function applyPathAt(t, ph) {
  const n = cam.shots.length;
  // find the phase that holds time t
  let acc = 0, cur = ph[ph.length - 1], local = cur.d;
  for (const p of ph) {
    if (t <= acc + p.d) { cur = p; local = t - acc; break; }
    acc += p.d;
  }
  let pos;
  if (cur.hold != null) pos = cur.hold / (n - 1);
  else {
    // eased time over the run, mapped through each shot's own fly time
    const te = ease(cur.d ? Math.min(1, local / cur.d) : 1) * cur.d;
    let a2 = 0, seg = cur.b - 1, u = 1;
    for (let i = cur.a + 1; i <= cur.b; i++) {
      const d = durOf(cam.shots[i]);
      if (te <= a2 + d || i === cur.b) { seg = i - 1; u = Math.min(1, (te - a2) / d); break; }
      a2 += d;
    }
    pos = (seg + u) / (n - 1);
  }
  R.camera.position.copy(curves[0].getPoint(pos));
  R.controls.target.copy(curves[1].getPoint(pos));
  R.camera.lookAt(R.controls.target);
}

// ---------------------------------------------------------
// Recording (MediaRecorder on the WebGL canvas). UI is never in the video.
// ---------------------------------------------------------
function pickMime() {
  const list = [
    ['video/mp4;codecs=avc1.640033', 'mp4'], ['video/mp4;codecs=avc1', 'mp4'], ['video/mp4', 'mp4'],
    ['video/webm;codecs=vp9', 'webm'], ['video/webm;codecs=vp8', 'webm'], ['video/webm', 'webm'],
  ];
  return list.find(([m]) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || null;
}

export function canRecord() { return !!pickMime() && !!HTMLCanvasElement.prototype.captureStream; }

/** Start recording at 16:9 of the chosen height. Canvas is letterboxed on screen while recording. */
export function startRecording(onStop) {
  const mm = pickMime();
  if (!mm) return false;
  const H = cam.quality, W = Math.round(H * 16 / 9);
  const canvas = R.renderer.domElement;
  R.recording = true;
  R.renderer.setPixelRatio(1);
  R.renderer.setSize(W, H, false);
  R.camera.aspect = W / H; R.camera.updateProjectionMatrix();
  fitCanvas();
  const stream = canvas.captureStream(60);
  const bps = { 1080: 16e6, 1440: 30e6, 2160: 60e6 }[H] || 24e6;
  const recorder = new MediaRecorder(stream, { mimeType: mm[0], videoBitsPerSecond: bps });
  const chunks = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = () => {
    const blob = new Blob(chunks, { type: mm[0].split(';')[0] });
    const a = document.createElement('a');
    const d = new Date();
    const stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '-' + String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0');
    a.href = URL.createObjectURL(blob);
    a.download = `tracklab-${stamp}-${H}p.${mm[1]}`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    onStop && onStop(a.download);
  };
  recorder.start(250);
  cam.rec = { recorder, start: performance.now() };
  window.addEventListener('resize', fitCanvas);
  return true;
}

function fitCanvas() {
  const c = R.renderer.domElement, box = R.container;
  const bw = box.clientWidth, bh = box.clientHeight;
  let w = bw, h = bw * 9 / 16;
  if (h > bh) { h = bh; w = bh * 16 / 9; }
  Object.assign(c.style, { width: w + 'px', height: h + 'px', position: 'absolute', left: (bw - w) / 2 + 'px', top: (bh - h) / 2 + 'px' });
  box.style.background = '#000';
}

export function stopRecording() {
  if (!cam.rec) return;
  const { recorder } = cam.rec;
  cam.rec = null;
  window.removeEventListener('resize', fitCanvas);
  recorder.stop();
  R.recording = false;
  const c = R.renderer.domElement;
  Object.assign(c.style, { position: '', left: '', top: '' });
  R.container.style.background = '';
  R.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  resize();
}

export function recSeconds() { return cam.rec ? (performance.now() - cam.rec.start) / 1000 : 0; }

export function serializeCamera() { return { shots: cam.shots, loop: cam.loop, quality: cam.quality }; }
export function loadCamera(d) {
  cam.shots = Array.isArray(d?.shots) ? d.shots : [];
  cam.loop = !!d?.loop;
  cam.quality = [1080, 1440, 2160].includes(d?.quality) ? d.quality : 1440;
}
