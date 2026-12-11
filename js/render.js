// =========================================================
// render.js : three.js scene, track meshes, trains, ghost, markers
// =========================================================
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { triplanar } from './textures.js';
import { layout, DEFS, sampleLocal, toWorld, GAUGE, openEnds, stationInfo, PLAT_W, PLAT_H } from './track.js';
import { sim, pointBehind, CAR_LEN, CAR_GAP, routePreview, setCarLen, hasRealDoors, doorZ, carNo, DOOR_W, DOOR_Y0, DOOR_Y1 } from './sim.js';
import { segLen, segPoint } from './track.js';

const COL = {
  ground: 0xf4f6ee, groundNight: 0x2a3434,
  ballast: 0xbdb6aa, deck: 0xe4e0d8, pillar: 0xd6d2ca, sleeper: 0xb9b5ad, rail: 0xb3babf,
  platform: 0xf1ede6, canopy: 0xa51f27, select: 0xf2b5b8, ghost: 0xb3202a, ghostBad: 0xd0544a, end: 0xe3a13a,
};

export const R = {
  renderer: null, scene: null, camera: null, controls: null,
  trackRoot: null, endRoot: null, trainRoot: null, ghost: null, ghostKey: '',
  pieceMeshes: new Map(), trainMeshes: new Map(),
  hemi: null, sun: null, night: false, models: null,
  builtVersion: -1, builtSwitchVersion: -1, selectedPid: null, selectedTid: null,
};

const mats = {};
/** Realistic surfaces: material name -> [texture, repeats per unit, macro variation, colour override]. */
const SURF = {
  ballast: ['gravel', 1.15, 0.35, 0xffffff],
  deck: ['concrete', 0.45, 0.4],
  pillar: ['concrete', 0.45, 0.4],
  sleeper: ['concrete', 2.2, 0.2, 0xd2cec6],
  platform: ['paving', 0.55, 0.3],
  coping: ['concrete', 1.4, 0.2],
  tactile: ['tactile', 3.2, 0.15],
  canopy: ['metalRoof', 2.4, 0.2],
  roofUnder: ['metalRoof', 2.4, 0.15],
  tunnel: ['concrete', 0.6, 0.35],
  tunnelFloor: ['paving', 0.8, 0.3],
  bldWall: ['plaster', 0.5, 0.3],
  bench: ['wood', 1.6, 0.1],
  buffer: ['concrete', 1.2, 0.2],
};
function mat(name, params) {
  if (!mats[name]) {
    const s = SURF[name];
    const m = new THREE.MeshStandardMaterial(s && s[3] != null ? { ...params, color: s[3] } : params);
    if (s) triplanar(m, s[0], s[1], s[2]);
    mats[name] = m;
    if (name === 'tunnel') xrayMaterial(m);
  }
  return mats[name];
}

export function initRenderer(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', stencil: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe9ece6);
  scene.fog = new THREE.Fog(0xf1ede6, 110, 300);

  const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 600);
  camera.position.set(18, 30, 42);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(14, 0, -8);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.minDistance = 4;
  controls.maxDistance = 160;
  // left drag = pan, right drag = rotate (a short right click opens the edit menu, main.js), wheel = zoom
  controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.ROTATE };
  controls.screenSpacePanning = false; // left-drag slides the view across the ground (left/right, forward/back)
  controls.panSpeed = 1.15;

  const hemi = new THREE.HemisphereLight(0xffffff, 0xb9c2ad, 1.1);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff6e8, 2.0);
  sun.position.set(30, 50, 20);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -70, right: 70, top: 70, bottom: -70, near: 1, far: 160 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);

  // image-based lighting: soft reflections on rails, glass and train bodies
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.35;

  // sky dome with a vertical gradient
  const sky = new THREE.Mesh(new THREE.SphereGeometry(420, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(0x9cc3e6) }, horizon: { value: new THREE.Color(0xf1ede6) }, bottom: { value: new THREE.Color(0xe6e2da) } },
    vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom; varying vec3 vP; void main(){ float h = vP.y; vec3 c = h > 0.0 ? mix(horizon, top, pow(min(1.0, h * 1.6), 0.7)) : mix(horizon, bottom, min(1.0, -h * 4.0)); gl_FragColor = vec4(c, 1.0); }',
  }));
  sky.renderOrder = -10;
  scene.add(sky);

  // ground + soft grid
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), triplanar(new THREE.MeshStandardMaterial({ color: COL.ground, roughness: 1 }), 'grass', 0.16, 0.6, 16));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  // stair wells of underpasses write stencil 1: the ground is not drawn there, so you can look down the stairs
  Object.assign(ground.material, { stencilWrite: true, stencilRef: 1, stencilFunc: THREE.NotEqualStencilFunc, stencilZPass: THREE.KeepStencilOp });
  ground.name = 'ground';
  scene.add(ground);
  const grid = new THREE.GridHelper(400, 400 / 2, 0x9aa48f, 0xbfc8b3);
  grid.material.transparent = true; grid.material.opacity = 0.16; grid.position.y = 0.002;
  scene.add(grid);

  R.trackRoot = new THREE.Group(); R.endRoot = new THREE.Group(); R.trainRoot = new THREE.Group();
  scene.add(R.trackRoot, R.endRoot, R.trainRoot);
  Object.assign(R, { renderer, scene, camera, controls, hemi, sun, ground, grid, container, sky });
  R.treeRoot = new THREE.Group(); scene.add(R.treeRoot);

  window.addEventListener('resize', resize);
  loadModels();
  return R;
}

export function resize() {
  if (R.recording) return; // recording keeps a fixed 16:9 video size
  const c = R.container;
  R.camera.aspect = c.clientWidth / c.clientHeight;
  R.camera.updateProjectionMatrix();
  R.renderer.setSize(c.clientWidth, c.clientHeight);
}

export function setNight(on) {
  R.night = on;
  const bg = on ? 0x141b26 : 0xf1ede6;
  R.scene.background.set(bg); R.scene.fog.color.set(bg);
  const u = R.sky.material.uniforms;
  u.top.value.set(on ? 0x070b16 : 0x9cc3e6); u.horizon.value.set(on ? 0x1b2433 : 0xf1ede6); u.bottom.value.set(on ? 0x10151f : 0xe6e2da);
  R.scene.environmentIntensity = on ? 0.08 : 0.35;
  R.treeRoot.children.forEach(m => m.material.color.set(on ? 0x55606a : 0xffffff));
  R.hemi.intensity = on ? 0.25 : 1.1;
  R.hemi.color.set(on ? 0x8fa3c8 : 0xffffff);
  R.sun.intensity = on ? 0.35 : 2.0;
  R.sun.color.set(on ? 0x9fb4ff : 0xfff6e8);
  R.ground.material.color.set(on ? COL.groundNight : COL.ground);
  R.grid.material.opacity = on ? 0.08 : 0.16;
  for (const m of Object.values(mats)) if (m.userData.glow) m.emissiveIntensity = on ? 2.2 : 0.15;
  R.lampLights?.forEach(l => (l.visible = on));
  rebuildTrack(true);
}

/** Trees scattered around the layout, kept clear of track and stations. Deterministic per position. */
const trunkGeo = new THREE.CylinderGeometry(0.08, 0.12, 1, 7);
const crownGeo = new THREE.IcosahedronGeometry(1, 1);
function scatterTrees() {
  for (const c of [...R.treeRoot.children]) { R.treeRoot.remove(c); c.dispose?.(); }
  const pts = [], st = [];
  for (const p of layout.pieces.values()) {
    for (const path of DEFS[p.type].paths) for (let i = 0; i <= 6; i++) pts.push(toWorld(p, sampleLocal(path.g, path.g.L * i / 6)));
    if (DEFS[p.type].isStation) st.push(toWorld(p, sampleLocal(DEFS[p.type].paths[0].g, DEFS[p.type].paths[0].g.L / 2)));
  }
  if (!pts.length) return;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const q of pts) { minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minZ = Math.min(minZ, q.z); maxZ = Math.max(maxZ, q.z); }
  const pad = 26, cell = 3.2, trees = [];
  const hash = (x, z) => { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); };
  for (let x = Math.floor((minX - pad) / cell) * cell; x < maxX + pad; x += cell) {
    for (let z = Math.floor((minZ - pad) / cell) * cell; z < maxZ + pad; z += cell) {
      if (hash(x, z) > 0.2) continue;
      const tx = x + (hash(z, x) - 0.5) * cell, tz = z + (hash(x + 1, z) - 0.5) * cell;
      if (pts.some(q => (q.x - tx) ** 2 + (q.z - tz) ** 2 < 12)) continue;
      if (st.some(q => (q.x - tx) ** 2 + (q.z - tz) ** 2 < 64)) continue;
      trees.push({ x: tx, z: tz, s: 0.7 + hash(tx, tz) * 0.8, k: hash(tz, tx) });
      if (trees.length > 500) break;
    }
  }
  const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0x7a5c45, roughness: 0.9 }), trees.length);
  const crowns = new THREE.InstancedMesh(crownGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, flatShading: true }), trees.length * 2);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color();
  const greens = [0x5f8f4e, 0x6f9b52, 0x4f7f46, 0x7fa35a, 0x5b8a5f];
  trees.forEach((t, i) => {
    trunks.setMatrixAt(i, m4.compose(v.set(t.x, 0.6 * t.s, t.z), q.identity(), s.set(t.s, 1.2 * t.s, t.s)));
    const g = greens[Math.floor(t.k * greens.length)];
    crowns.setMatrixAt(i * 2, m4.compose(v.set(t.x, 1.7 * t.s, t.z), q.identity(), s.set(0.95 * t.s, 1.0 * t.s, 0.95 * t.s)));
    crowns.setColorAt(i * 2, c.setHex(g));
    crowns.setMatrixAt(i * 2 + 1, m4.compose(v.set(t.x + 0.25 * t.s, 2.3 * t.s, t.z - 0.1 * t.s), q.identity(), s.set(0.65 * t.s, 0.7 * t.s, 0.65 * t.s)));
    crowns.setColorAt(i * 2 + 1, c.setHex(g).offsetHSL(0, 0, 0.05));
  });
  for (const m of [trunks, crowns]) { m.castShadow = true; m.receiveShadow = true; R.treeRoot.add(m); }
  if (R.night) R.treeRoot.children.forEach(m => m.material.color.set(0x55606a));
}

// ---------------------------------------------------------
// geometry helpers
// ---------------------------------------------------------
function samplesFor(piece, path, step = 0.25) {
  const n = Math.max(2, Math.ceil(path.g.L / step));
  const out = [];
  for (let i = 0; i <= n; i++) out.push(toWorld(piece, sampleLocal(path.g, (path.g.L * i) / n)));
  return out;
}

/** Sweep a 2D profile [[lateral, up], ...] along samples. */
function sweep(samples, profile, closed, yOff = 0) {
  const pos = [], idx = [];
  const m = profile.length;
  for (const s of samples) {
    const rx = -Math.sin(s.h), rz = Math.cos(s.h);
    for (const [lat, up] of profile) pos.push(s.x + rx * lat, s.y + up + yOff, s.z + rz * lat);
  }
  const segs = closed ? m : m - 1;
  for (let i = 0; i < samples.length - 1; i++) {
    for (let j = 0; j < segs; j++) {
      const j2 = (j + 1) % m;
      const a = i * m + j, b = i * m + j2, c = (i + 1) * m + j, d = (i + 1) * m + j2;
      idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const BALLAST = [[-0.78, 0.0], [-0.56, 0.1], [0.56, 0.1], [0.78, 0.0]];
const DECK = [[-0.72, -0.38], [-0.8, -0.05], [-0.8, 0.1], [0.8, 0.1], [0.8, -0.05], [0.72, -0.38]];
const PARAPET_L = [[-0.8, 0.1], [-0.8, 0.34], [-0.7, 0.34], [-0.7, 0.1]];
const PARAPET_R = PARAPET_L.map(([a, b]) => [-a, b]).reverse();
const railProfile = (c) => [[c - 0.035, 0.12], [c - 0.035, 0.19], [c + 0.035, 0.19], [c + 0.035, 0.12]];

const sleeperGeo = new RoundedBoxGeometry(0.13, 0.055, 0.9, 1, 0.02);
const pillarGeo = new THREE.CylinderGeometry(0.24, 0.3, 1, 18);
const capGeo = new RoundedBoxGeometry(0.5, 0.14, 1.5, 2, 0.05);

/** Build the mesh group for one piece. opts.ghost => translucent preview. */
export function buildPieceGroup(piece, opts = {}) {
  const def = DEFS[piece.type];
  const g = new THREE.Group();
  g.userData.pid = piece.id;
  const ghost = !!opts.ghost;
  const sel = !ghost && R.selectedPid === piece.id;
  const gm = ghost ? new THREE.MeshStandardMaterial({ color: opts.bad ? COL.ghostBad : COL.ghost, transparent: true, opacity: 0.45, depthWrite: false }) : null;
  const elevated = Math.max(...def.paths.map(p => Math.max(Math.abs(piece.y), Math.abs(piece.y + p.g.dy)))) > 0.05;

  def.paths.forEach((path, pi) => {
    const sm = samplesFor(piece, path);
    const yOff = pi * -0.006; // avoid z-fighting where switch paths overlap
    // bed: ballast on the ground, concrete deck when elevated
    const bedMat = gm || (sel ? mat('sel', { color: COL.select, roughness: 0.8 }) : elevated ? mat('deck', { color: COL.deck, roughness: 0.9 }) : mat('ballast', { color: COL.ballast, roughness: 1 }));
    const bed = new THREE.Mesh(sweep(sm, elevated ? DECK : BALLAST, elevated, yOff), bedMat);
    bed.castShadow = !ghost; bed.receiveShadow = true; bed.userData.pid = piece.id;
    bed.material.side = THREE.DoubleSide;
    g.add(bed);
    if (elevated && pi === 0 && !ghost) {
      const pm = mat('deck', { color: COL.deck, roughness: 0.9 });
      g.add(new THREE.Mesh(sweep(sm, PARAPET_L, true), pm), new THREE.Mesh(sweep(sm, PARAPET_R, true), pm));
    }
    // rails
    const rm = gm || mat('rail', { color: COL.rail, metalness: 0.85, roughness: 0.28 });
    for (const c of [-GAUGE / 2, GAUGE / 2]) {
      const r = new THREE.Mesh(sweep(sm, railProfile(c), true, yOff), rm);
      r.castShadow = !ghost; g.add(r);
    }
    // sleepers
    if (!ghost) {
      const spacing = 0.36;
      const n = Math.max(1, Math.floor(path.g.L / spacing));
      const inst = new THREE.InstancedMesh(sleeperGeo, mat('sleeper', { color: COL.sleeper, roughness: 0.9 }), n);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
      for (let i = 0; i < n; i++) {
        const w = toWorld(piece, sampleLocal(path.g, (i + 0.5) * path.g.L / n));
        e.set(0, -w.h, 0); q.setFromEuler(e); v.set(w.x, w.y + 0.115 + yOff, w.z);
        inst.setMatrixAt(i, m4.compose(v, q, one));
      }
      inst.receiveShadow = true; inst.castShadow = true;
      g.add(inst);
    }
    // switch: highlight the path that is set
    if (def.isSwitch && !ghost) {
      const strip = new THREE.Mesh(sweep(sm, [[-0.14, 0.125], [0.14, 0.125]], false, yOff + 0.002),
        new THREE.MeshBasicMaterial({ color: 0xe0474f, transparent: true, opacity: piece.state === pi ? 0.85 : 0.0, depthWrite: false }));
      strip.material.side = THREE.DoubleSide;
      strip.renderOrder = 2;
      g.add(strip);
    }
  });

  // pillars under elevated track
  if (elevated && !ghost) for (const path of def.paths.filter((pa, i) => i === 0 || pa.g.oz)) {
    const L = path.g.L;
    const count = Math.max(1, Math.round(L / 3.2));
    for (let i = 0; i < count; i++) {
      const s = (i + 0.5) * L / count;
      const w = toWorld(piece, sampleLocal(path.g, s));
      const h = w.y - 0.38;
      if (h < 0.35) continue;
      const pil = new THREE.Mesh(pillarGeo, mat('pillar', { color: COL.pillar, roughness: 0.85 }));
      pil.scale.y = h; pil.position.set(w.x, h / 2, w.z);
      pil.castShadow = true; pil.receiveShadow = true;
      const cap = new THREE.Mesh(capGeo, pil.material);
      cap.position.set(w.x, h - 0.02, w.z); cap.rotation.y = -w.h;
      cap.castShadow = true;
      g.add(pil, cap);
    }
  }

  if (def.isStation) addStation(g, piece, ghost ? gm : null);
  if (piece.type === 'buffer') {
    const w = toWorld(piece, sampleLocal(def.paths[0].g, def.paths[0].g.L - 0.25));
    const b = new THREE.Mesh(new RoundedBoxGeometry(0.4, 0.5, 1.0, 2, 0.1), gm || mat('buffer', { color: 0xd0644f, roughness: 0.6 }));
    b.position.set(w.x, w.y + 0.42, w.z); b.rotation.y = -w.h; b.castShadow = true;
    g.add(b);
  }
  return g;
}

/**
 * Station: side platform(s), canopy, benches, building (ground) or end stairs
 * (elevated), and an underpass or footbridge between the two platforms.
 * Built in the station's local frame: a group placed at the piece origin,
 * x along the track, z lateral (+ right), y relative to the track base.
 */
function addStation(g, piece, gm) {
  const info = stationInfo(piece);
  const { L, plats } = info;
  const sg = new THREE.Group();
  sg.position.set(piece.x, piece.y, piece.z);
  sg.rotation.y = -piece.rot;
  g.add(sg);
  const box = (w, h, d, m, x, y, z, r = 0) => {
    const geo = r ? new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2, h / 2, d / 2)) : new THREE.BoxGeometry(w, h, d);
    const o = new THREE.Mesh(geo, m);
    // see-through parts (glass panes) do not throw solid shadows onto trains and platforms
    o.position.set(x, y, z); o.castShadow = !m.transparent; o.receiveShadow = true;
    sg.add(o);
    return o;
  };
  const M = {
    plat: gm || mat('platform', { color: COL.platform, roughness: 0.85 }),
    coping: mat('coping', { color: 0xfaf8f3, roughness: 0.6 }),
    tactile: mat('tactile', { color: 0xe8b23c, roughness: 0.7 }),
    roof: mat('canopy', { color: COL.canopy, roughness: 0.5, metalness: 0.1 }),
    roofUnder: mat('roofUnder', { color: 0xf3f1ec, roughness: 0.8 }),
    post: mat('post', { color: 0x3f4a46, roughness: 0.5, metalness: 0.3 }),
    lamp: mat('lamp', { color: 0xfff1cf, emissive: 0xffd48a, emissiveIntensity: R.night ? 2.4 : 0.12 }),
    bench: mat('bench', { color: 0x9b7653, roughness: 0.7 }),
    concrete: mat('pillar', { color: COL.pillar, roughness: 0.85 }),
    tunnel: mat('tunnel', { color: 0xdcd6cb, roughness: 0.9, side: THREE.DoubleSide }),
    tunnelFloor: mat('tunnelFloor', { color: 0xb9b1a3, roughness: 0.8 }),
    dark: mat('hole', { color: 0x1b2120, roughness: 1 }),
    rail: mat('handrail', { color: 0xb8c0c4, roughness: 0.3, metalness: 0.7 }),
    glass: mat('glassPanel', { color: 0xbfe0dc, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.35, depthWrite: false }),
    wall: mat('bldWall', { color: 0xf4f1ea, roughness: 0.85 }),
    window: mat('bldWin', { color: 0x2d3d45, roughness: 0.15, metalness: 0.4, emissive: 0xffd9a0, emissiveIntensity: R.night ? 0.8 : 0 }),
  };
  M.lamp.userData.glow = true;

  for (const P of plats) {
    const s = P.side;
    // slab (solid down to the ground when at ground level)
    // slab (solid down to the ground when at ground level), with a real opening over the underpass stairs
    const sh = info.elevated ? 0.36 : PLAT_H, sy = PLAT_H - sh / 2;
    const slabParts = [];
    if (info.cross === 'under') {
      const hx0 = info.xu + 0.1, hx1 = info.xu + 2.13;
      const za = P.zc - P.w / 2, zb = P.zc + P.w / 2, hz0 = P.zStair - 0.335, hz1 = P.zStair + 0.335;
      slabParts.push([0.3, hx0, za, zb], [hx1, L - 0.3, za, zb], [hx0, hx1, za, hz0], [hx0, hx1, hz1, zb]);
      // stencil mask over the opening (hides the ground plane inside the well)
      const mask = box(hx1 - hx0, 0.002, hz1 - hz0, wellMask, (hx0 + hx1) / 2, PLAT_H - 0.004, P.zStair);
      mask.castShadow = mask.receiveShadow = false; mask.renderOrder = -10;
    } else slabParts.push([0.3, L - 0.3, P.zc - P.w / 2, P.zc + P.w / 2]);
    for (const [x0, x1, z0, z1] of slabParts) {
      if (x1 - x0 < 0.01 || z1 - z0 < 0.01) continue;
      const slab = box(x1 - x0, sh, z1 - z0, M.plat, (x0 + x1) / 2, sy, (z0 + z1) / 2, slabParts.length > 1 ? 0.02 : 0.08);
      slab.userData.pid = piece.id;
    }
    if (gm) continue;
    box(L - 0.6, 0.02, 0.1, M.coping, L / 2, PLAT_H + 0.008, P.zEdge + s * 0.05);
    box(L - 0.9, 0.012, 0.07, M.tactile, L / 2, PLAT_H + 0.006, P.zEdge + s * 0.2);
    if (info.elevated) {
      for (const x of [1.2, L / 2, L - 1.2]) {
        const h = piece.y + PLAT_H - 0.36;
        const c = box(0.34, h, 0.34, M.concrete, x, -piece.y + h / 2, P.zc + s * 0.25, 0.08);
        c.castShadow = true;
      }
    }
    // canopy: skip the footbridge stairs so they don't cut through the roof
    const gaps = info.cross === 'bridge' ? [[info.xu - 0.7, info.xu + 2.3]] : [];
    const spans = splitSpan(0.9, L - 0.9, gaps);
    for (const [a, b] of spans) {
      // canopy from just over the platform edge to the back (island halves stop at the middle, no overlap)
      const len = b - a, cx = (a + b) / 2;
      const cz0 = P.zEdge - s * 0.09, cz1 = P.island ? P.zBack - s * 0.004 : P.zBack + s * 0.19;
      const cd = Math.abs(cz1 - cz0), zr = (cz0 + cz1) / 2;
      box(len, 0.06, cd, M.roofUnder, cx, PLAT_H + 1.72, zr);
      box(len + 0.06, 0.09, cd + (P.island ? 0 : 0.06), M.roof, cx, PLAT_H + 1.79, zr + (P.island ? 0 : s * 0.015), 0.04);
      box(len, 0.16, 0.06, M.roof, cx, PLAT_H + 1.7, zr - s * 0.9);       // fascia over the track side
      const n = Math.max(1, Math.round(len / 2.2));
      for (let i = 0; i <= n; i++) {
        const x = a + 0.25 + (len - 0.5) * i / n;
        box(0.07, 1.72, 0.07, M.post, x, PLAT_H + 0.86, P.zBack - s * 0.22);
        box(0.06, 0.06, Math.min(1.0, cd * 0.56), M.post, x, PLAT_H + 1.64, P.zBack - s * (0.22 + Math.min(1.0, cd * 0.56) / 2)); // bracket
        if (i < n) {
          const lx = x + (len - 0.5) / n / 2;
          box(0.6, 0.03, 0.12, M.lamp, lx, PLAT_H + 1.67, zr - s * 0.2);
          if (Math.abs(lx - info.xu - 1.1) > 1.4 || info.cross === 'none') {
            box(0.7, 0.06, 0.26, M.bench, lx, PLAT_H + 0.24, P.zBack - s * 0.3, 0.02);
            box(0.7, 0.22, 0.04, M.bench, lx, PLAT_H + 0.38, P.zBack - s * 0.18, 0.015);
            box(0.05, 0.22, 0.22, M.post, lx - 0.3, PLAT_H + 0.11, P.zBack - s * 0.3);
            box(0.05, 0.22, 0.22, M.post, lx + 0.3, PLAT_H + 0.11, P.zBack - s * 0.3);
          }
        }
      }
    }
    if (R.night) {
      const pl = new THREE.PointLight(0xffd9a0, 5, 8, 1.6);
      pl.position.set(L / 2, PLAT_H + 1.4, P.zc);
      sg.add(pl);
    }
    // platform number sign
    const tag = makeLabel(plats.length > 1 ? 'ชานชาลา ' + (P.track + 1) : (piece.name || 'สถานี'), plats.length > 1 ? 0.42 : 0.6);
    tag.position.set(L * 0.72, PLAT_H + 1.45, P.zc + s * 0.05);
    sg.add(tag);
  }
  if (gm) return;

  // crossing between platforms
  if (info.cross !== 'none') buildCrossing(sg, info, box, M, piece);

  if (info.elevated) {
    // stairs from the ground up to the end of the entrance platform + ticket kiosk
    const A = plats[Math.max(0, info.entry)];
    const x0 = L - 0.4, run = info.stairRun, top = PLAT_H, bottom = -piece.y;
    stairs(sg, box, M, x0, x0 + run, A.zStair, top, bottom, 0.62);
    const kx = x0 + run + 1.1, kz = A.zStair + A.side * 1.0;
    box(1.4, 0.9, 1.0, M.wall, kx, bottom + 0.45, kz, 0.12);
    box(1.6, 0.08, 1.2, M.roof, kx, bottom + 0.94, kz, 0.04);
    box(1.0, 0.3, 0.02, M.window, kx, bottom + 0.6, kz - A.side * 0.51);
    const nm = makeLabel(piece.name || 'สถานี', 0.5);
    nm.position.set(kx, bottom + 1.35, kz);
    sg.add(nm);
  } else {
    // station building behind the entrance platform, its door opens onto the platform; with only
    // island platforms it stands beside the tracks and the way in is down to the crossing
    if (info.entry < 0) {
      // beside track 1 over the end of the crossing: for an underpass the stairs down are inside the
      // building, for a footbridge the building stands next to the foot of the stairs up
      const bx = info.cross === 'bridge' ? info.xu + 4.1 : info.xu + 1.1, bz = info.bz;
      box(3.8, 1.7, 1.9, M.wall, bx, 0.85, bz, 0.1);
      box(4.2, 0.12, 2.3, M.roof, bx, 1.76, bz, 0.05);
      box(3.0, 0.5, 0.02, M.window, bx, 1.05, bz - 0.96);           // street side windows
      box(3.0, 0.32, 0.02, M.window, bx, 1.3, bz + 0.96);            // track side
      if (info.cross === 'bridge') box(0.04, 0.82, 0.8, M.dark, bx - 1.91, 0.41, bz);   // door to the stairs
      else {
        box(0.8, 0.82, 0.04, M.dark, bx + 1.0, 0.41, bz - 0.96);      // street door
        box(1.2, 0.05, 1.4, M.plat, bx + 1.0, 0.025, bz - 1.55);      // forecourt
      }
      const nm = makeLabel(piece.name || 'สถานี', 0.62);
      nm.position.set(bx, 2.25, bz);
      sg.add(nm);
      return;
    }
    const A = plats[info.entry], s = A.side;
    const bz = A.zBack + s * 0.95, bx = info.doorX;
    box(3.8, 1.7, 1.9, M.wall, bx, 0.85, bz, 0.1);
    box(4.2, 0.12, 2.3, M.roof, bx, 1.76, bz, 0.05);
    box(3.0, 0.32, 0.02, M.window, bx, 1.3, bz - s * 0.96);        // clerestory facing platform
    box(3.0, 0.5, 0.02, M.window, bx, 1.05, bz + s * 0.96);        // street side windows
    box(0.8, 0.82, 0.04, M.dark, bx, PLAT_H + 0.41, A.zBack + s * 0.005); // door
    box(1.2, 0.05, 1.4, M.plat, bx, 0.025, bz + s * 1.55);         // forecourt
    const nm = makeLabel(piece.name || 'สถานี', 0.62);
    nm.position.set(bx, 2.25, bz);
    sg.add(nm);
  }
}

function splitSpan(a, b, gaps) {
  let spans = [[a, b]];
  for (const [g0, g1] of gaps) {
    spans = spans.flatMap(([s0, s1]) => {
      if (g1 <= s0 || g0 >= s1) return [[s0, s1]];
      const out = [];
      if (g0 - s0 > 0.6) out.push([s0, g0]);
      if (s1 - g1 > 0.6) out.push([g1, s1]);
      return out;
    });
  }
  return spans;
}

/** Straight flight of steps along x from (xa, yA) to (xb, yB) at lateral z. */
function stairs(sg, box, M, xa, xb, z, yA, yB, width, withRails = true) {
  const rise = yA - yB, run = Math.abs(xb - xa);
  const n = Math.max(4, Math.round(Math.abs(rise) / 0.09));
  const dir = Math.sign(xb - xa);
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const x = xa + dir * run * t;
    const y = yA - rise * ((i + 1) / n);
    box(run / n + 0.01, 0.05, width, M.concrete, x, y + 0.025, z);
  }
  // slope of the flight: y goes from yA at xa to yB at xb (rails, stringers and soffit follow the steps)
  const len = Math.hypot(run, rise), ang = Math.atan((yB - yA) / (xb - xa));
  const soffit = box(len, 0.08, width, M.concrete, (xa + xb) / 2, (yA + yB) / 2 - 0.03, z);
  soffit.rotation.z = ang;
  if (!withRails) return;
  for (const side of [-1, 1]) {
    const rail = box(len, 0.035, 0.035, M.rail, (xa + xb) / 2, (yA + yB) / 2 + 0.36, z + side * (width / 2 + 0.02));
    rail.rotation.z = ang;
    const str = box(len, 0.12, 0.05, M.concrete, (xa + xb) / 2, (yA + yB) / 2 + 0.02, z + side * (width / 2 + 0.02));
    str.rotation.z = ang;
  }
}

const wellMask = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp });

function buildCrossing(sg, info, box, M, piece) {
  const plats = info.plats;
  const A = plats[0], B = plats[plats.length - 1];
  const xu = info.xu, yX = info.yX, xc = xu - 0.2;
  // without an outer platform the crossing runs on to the station building beside track 1
  const z0 = info.elevated || info.entry >= 0 ? A.zStair - 0.45 : Math.min(A.zStair - 0.45, info.bz - 0.3), z1 = B.zStair + 0.45;
  const many = plats.length > 2;
  const showSign = (P) => piece.crossSigns !== false && !(P.island && P.side < 0);  // one sign per island
  const signZ = (P) => P.island ? P.zBack : P.zStair;
  // only island platforms: a stair from the station building (ground) to the crossing
  const entrance = !info.elevated && info.entry < 0;
  if (info.cross === 'under') {
    for (const P of plats) {
      // opening in the platform (cut out of the slab) with railings around it
      for (const side of [-1, 1]) {
        box(2.0, 0.035, 0.035, M.rail, xu + 1.1, PLAT_H + 0.4, P.zStair + side * 0.35);
        box(2.0, 0.3, 0.012, M.glass, xu + 1.1, PLAT_H + 0.22, P.zStair + side * 0.35);
      }
      box(0.035, 0.035, 0.7, M.rail, xu + 0.1, PLAT_H + 0.4, P.zStair);
      box(0.012, 0.3, 0.7, M.glass, xu + 0.1, PLAT_H + 0.22, P.zStair);
      // stair flight down to the passage (visible with x-ray)
      stairs(sg, box, M, xu + 2.1, xu + 0.15, P.zStair, PLAT_H, yX, 0.62, false);
      for (const side of [-1, 1]) box(2.1, PLAT_H - yX, 0.05, M.tunnel, xu + 1.1, (PLAT_H + yX) / 2, P.zStair + side * 0.36);
      if (showSign(P)) {
        const sgn = makeLabel(many ? 'ทางลอด ไปชานชาลาอื่น' : 'ทางลอด ชานชาลา ' + (P === A ? 2 : 1), 0.34);
        sgn.position.set(xu + 1.1, PLAT_H + 0.85, signZ(P));
        sg.add(sgn);
      }
    }
    if (entrance) {
      // stairs down inside the station building, the passage runs on under it
      const z = info.bz;
      stairs(sg, box, M, xu + 2.1, xu + 0.15, z, 0, yX, 0.62, false);
      for (const side of [-1, 1]) box(2.1, -yX, 0.05, M.tunnel, xu + 1.1, yX / 2, z + side * 0.36);
      box(0.06, -yX, 0.78, M.tunnel, xu + 2.16, yX / 2, z);
      box(1.85, 0.06, 0.72, M.tunnelFloor, xu + 1.2, yX - 0.03, z);
    }
    // passage under all tracks
    const len = z1 - z0, zc = (z0 + z1) / 2;
    box(1.1, 0.08, len, M.tunnelFloor, xc, yX - 0.04, zc);
    box(1.1, 0.06, len, M.tunnel, xc, yX + 0.93, zc);
    box(0.06, 0.95, len, M.tunnel, xc - 0.55, yX + 0.47, zc);
    // stair side wall: solid between the stair openings
    const opens = plats.map(P => P.zStair).concat(entrance ? [info.bz] : []).sort((a, b) => a - b);
    for (let i = 0; i < opens.length - 1; i++) {
      const za = opens[i] + 0.36, zb = opens[i + 1] - 0.36;
      if (zb - za > 0.01) box(0.06, 0.95, zb - za, M.tunnel, xc + 0.55, yX + 0.47, (za + zb) / 2);
    }
    // close the passage: end walls, the short outer wall pieces beyond the end stairs
    for (const [ze, s] of [[z0, -1], [z1, 1]]) {
      box(1.16, 1.02, 0.06, M.tunnel, xc, yX + 0.47, ze + s * 0.03);
      const zi = (s < 0 ? opens[0] : opens[opens.length - 1]) + s * 0.36;
      box(0.06, 0.95, Math.abs(ze - zi) + 0.06, M.tunnel, xc + 0.55, yX + 0.47, (ze + zi) / 2);
    }
    if (entrance) {                                                                     // header over the building stair foot
      const hh = Math.max(0.01, -(yX + 0.96));
      box(0.05, hh, 0.72, M.tunnel, xu + 0.075, yX + 0.96 + hh / 2, info.bz);
    }
    for (const P of plats) {
      box(0.06, PLAT_H - yX, 0.78, M.tunnel, xu + 2.16, (PLAT_H + yX) / 2, P.zStair);      // far end under the top step
      box(1.85, 0.06, 0.72, M.tunnelFloor, xu + 1.2, yX - 0.03, P.zStair);                 // shaft floor
      const hh = PLAT_H - (yX + 0.96);                                                    // header over the stair foot
      box(0.05, hh, 0.72, M.tunnel, xu + 0.075, yX + 0.96 + hh / 2, P.zStair);
    }
    box(0.08, 0.02, len - 0.3, M.lamp, xc, yX + 0.89, zc);
    box(0.02, 0.06, len - 0.4, M.tactile, xc - 0.52, yX + 0.4, zc);
  } else {
    // footbridge
    const yB = yX;
    for (const P of plats) {
      stairs(sg, box, M, xu + 2.1, xu + 0.15, P.zStair, PLAT_H, yB, 0.62);
      for (const side of [-1, 1]) box(1.95, 0.5, 0.012, M.glass, xu + 1.12, (PLAT_H + yB) / 2 + 0.3, P.zStair + side * 0.33);
    }
    if (entrance) {
      stairs(sg, box, M, xu + 2.1, xu + 0.15, info.bz, 0, yB, 0.62);
      for (const side of [-1, 1]) box(1.95, 0.5, 0.012, M.glass, xu + 1.12, yB / 2 + 0.3, info.bz + side * 0.33);
    }
    const len = z1 - z0, zc = (z0 + z1) / 2;
    box(1.1, 0.14, len, M.concrete, xc, yB - 0.07, zc, 0.03);
    for (const side of [-1, 1]) {
      box(0.04, 0.6, len, M.glass, xc + side * 0.53, yB + 0.3, zc);
      box(0.05, 0.05, len, M.rail, xc + side * 0.53, yB + 0.62, zc);
    }
    box(1.3, 0.08, len + 0.2, M.roof, xc, yB + 1.05, zc, 0.03);
    for (const z of [z0 + 0.1, z1 - 0.1]) for (const side of [-1, 1]) box(0.05, 1.05, 0.05, M.post, xc + side * 0.55, yB + 0.52, z);
    // columns between neighbouring tracks that have no platform between them
    const zT = info.zT;
    for (let i = 0; i < zT.length - 1; i++) {
      const between = plats.some(P => (P.zEdge - zT[i]) * (P.zEdge - zT[i + 1]) < 0);
      if (between) continue;
      const zm = (zT[i] + zT[i + 1]) / 2;
      box(0.22, yB, 0.22, M.concrete, xc, yB / 2, zm, 0.05);
    }
    if (piece.crossSigns !== false) {
      const sgn = makeLabel('สะพานข้ามชานชาลา', 0.36);
      sgn.position.set(xc, yB + 1.35, zc);
      sg.add(sgn);
    }
  }
}

function makeLabel(text, size = 0.7) {
  const cv = document.createElement('canvas');
  const ctx = cv.getContext('2d');
  const font = '600 44px Anuphan, "Noto Sans Thai", sans-serif';
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + 56;
  cv.width = w; cv.height = 84;
  ctx.font = font;
  ctx.fillStyle = 'rgba(255,255,255,0.94)';
  roundRect(ctx, 2, 2, w - 4, 80, 30); ctx.fill();
  ctx.fillStyle = '#1c2320'; ctx.textBaseline = 'middle'; ctx.fillText(text, 28, 44);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: true, transparent: true }));
  sp.scale.set(w / 84 * size, size, 1);
  return sp;
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function disposeGroup(g) {
  g.traverse(o => {
    if (o.geometry && o.geometry !== sleeperGeo && o.geometry !== pillarGeo && o.geometry !== capGeo) o.geometry.dispose();
    if (o.material && !o.material.userData?.keep && !Object.values(mats).includes(o.material)) { o.material.map?.dispose(); o.material.dispose(); }
  });
}

/** Rebuild track meshes that changed (simple: rebuild all on version change). */
export function rebuildTrack(force = false) {
  if (!force && R.builtVersion === layout.version) {
    if (R.builtSwitchVersion !== layout.switchVersion) updateSwitchStrips();
    return;
  }
  R.builtVersion = layout.version;
  R.builtSwitchVersion = layout.switchVersion;
  for (const g of R.pieceMeshes.values()) { R.trackRoot.remove(g); disposeGroup(g); }
  R.pieceMeshes.clear();
  for (const p of layout.pieces.values()) {
    const g = buildPieceGroup(p);
    R.pieceMeshes.set(p.id, g);
    R.trackRoot.add(g);
  }
  rebuildEnds();
  // no trees in the scene (user preference); scatterTrees() is kept for anyone who wants them back
}

function updateSwitchStrips() {
  R.builtSwitchVersion = layout.switchVersion;
  for (const p of layout.pieces.values()) {
    if (!DEFS[p.type].isSwitch) continue;
    const g = R.pieceMeshes.get(p.id);
    if (!g) continue;
    let i = 0;
    g.traverse(o => { if (o.material?.isMeshBasicMaterial && o.renderOrder === 2) { o.material.opacity = p.state === i ? 0.85 : 0; i++; } });
  }
}

const endGeo = new THREE.SphereGeometry(0.26, 20, 14);
const endRing = new THREE.TorusGeometry(0.42, 0.05, 8, 32);
function rebuildEnds() {
  while (R.endRoot.children.length) R.endRoot.remove(R.endRoot.children[0]);
  const m = mat('end', { color: COL.end, emissive: COL.end, emissiveIntensity: 0.35, roughness: 0.4 });
  for (const e of openEnds()) {
    const s = new THREE.Mesh(endGeo, m);
    s.position.set(e.x, e.y + 0.45, e.z);
    s.userData.end = e;
    const ring = new THREE.Mesh(endRing, m);
    ring.rotation.x = Math.PI / 2; ring.position.set(e.x, e.y + 0.2, e.z);
    R.endRoot.add(s, ring);
  }
}
export function setEndsVisible(v) { R.endRoot.visible = v; }

/** Glowing line along a train's planned route + numbered pins at each stop. */
let routeObj = null, routeKey = '';
export function showRoute(t) {
  const segs = t ? routePreview(t) : null;
  const key = t && segs ? t.id + '|' + t.color + '|' + JSON.stringify(t.route) + '|' + segs.map(s => s.pid + ':' + s.pi + ':' + s.dir).join(',') + '|' + layout.version : '';
  if (key === routeKey) return;
  routeKey = key;
  if (routeObj) { R.scene.remove(routeObj); disposeGroup(routeObj); routeObj = null; }
  if (!segs) return;
  routeObj = new THREE.Group();
  const pts = [];
  for (const s of segs) {
    const L = segLen(s), n = Math.max(2, Math.ceil(L / 0.3));
    for (let i = (pts.length ? 1 : 0); i <= n; i++) pts.push(segPoint(s, L * i / n));
  }
  const m = new THREE.MeshBasicMaterial({ color: t.color, transparent: true, opacity: 0.75, depthWrite: false, side: THREE.DoubleSide });
  const line = new THREE.Mesh(sweep(pts, [[-0.09, 0.215], [0.09, 0.215]], false), m);
  line.renderOrder = 3;
  routeObj.add(line);
  t.route.stops.forEach((s, i) => {
    const p = layout.pieces.get(s.pid);
    if (!p) return;
    const path = DEFS[p.type].paths[s.track ?? 0] || DEFS[p.type].paths[0];
    const w = toWorld(p, sampleLocal(path.g, path.g.L / 2));
    const pin = makePin(String(i + 1), s.pass ? '#ffffff' : t.color, s.pass ? t.color : '#ffffff');
    pin.position.set(w.x, w.y + (s.pass ? 0.9 : 2.9), w.z);
    routeObj.add(pin);
  });
  R.scene.add(routeObj);
}
function makePin(text, bg, fg) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 96;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = bg; ctx.beginPath(); ctx.arc(48, 48, 40, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = 6; ctx.strokeStyle = fg; ctx.stroke();
  ctx.fillStyle = fg; ctx.font = '700 44px Anuphan, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, 48, 52);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sp.scale.set(0.55, 0.55, 1); sp.renderOrder = 5;
  return sp;
}

/** X-ray: make the ground see-through to show underpasses and people below. */
/**
 * X-ray / underground view: the ground turns see-through, the camera may go below
 * ground level, and underpass walls become glassy so people inside stay visible.
 */
export function setXray(on) {
  R.xray = on;
  const m = R.ground.material;
  m.transparent = on; m.opacity = on ? 0.22 : 1; m.depthWrite = !on; m.needsUpdate = true;
  R.grid.visible = !on;
  R.controls.maxPolarAngle = on ? Math.PI * 0.95 : Math.PI * 0.47;
  xrayMaterial(mats.tunnel);
  if (!on) {
    // come back above ground
    const c = R.controls;
    if (c.target.y < 0) { const d = -c.target.y; c.target.y = 0; R.camera.position.y += d; }
    if (R.camera.position.y < 1.5) R.camera.position.y = 1.5;
  }
}
/** Underpass walls: glassy when looking in from above ground in x-ray, solid when the camera is inside. */
function xrayMaterial(m) {
  if (!m) return;
  const want = !!R.xray && R.camera.position.y > -0.25;
  if (m.transparent === want && m.userData.xr === true) return;
  m.userData.xr = true;
  m.transparent = want; m.opacity = want ? 0.3 : 1; m.depthWrite = !want; m.needsUpdate = true;
}

// ---------------------------------------------------------
// ghost preview
// ---------------------------------------------------------
export function setGhost(piece, bad) {
  const key = piece ? [piece.type, piece.x.toFixed(3), piece.z.toFixed(3), piece.y.toFixed(3), piece.rot.toFixed(4), bad].join('|') : '';
  if (key === R.ghostKey) return;
  R.ghostKey = key;
  if (R.ghost) { R.scene.remove(R.ghost); disposeGroup(R.ghost); R.ghost = null; }
  if (!piece) return;
  R.ghost = buildPieceGroup(piece, { ghost: true, bad });
  R.ghost.position.y = 0.02;
  R.scene.add(R.ghost);
}

// ---------------------------------------------------------
// trains
// ---------------------------------------------------------
/**
 * The middle car's source model has a damaged -X side (a dark panel over the window band). The car
 * is symmetric, so rebuild that side from the good +X side: drop triangles lying wholly on the -X
 * side (|x| > 0.3) and add mirrored copies of the +X side ones. Roof, floor and ends stay as they are.
 */
function mirrorSides(scene, mirrorOn = true, cut = 0.3) {
  scene.updateMatrixWorld(true);
  const root = new THREE.Group();
  // the car number under the windows (thin black geometry): remembered per side, then removed; buildCar puts an
  // editable, sharper number label in its place
  const isNum = (o, xs, ys, zs) => o.material?.name === 'Stacy_Hair1' && xs.every(x => Math.abs(x) > cut)
    && ys.every(y => y > 0.326 && y < 0.365) && zs.every(z => Math.abs(z) > 0.6 && Math.abs(z) < 1.0);
  const numC = {};
  scene.traverse(o => {
    if (!o.isMesh) return;
    const P = o.geometry.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < P.count; i++) {
      v.fromBufferAttribute(P, i).applyMatrix4(o.matrixWorld);
      if (!isNum(o, [v.x], [v.y], [v.z])) continue;
      const s = v.x > 0 ? 1 : -1, c = numC[s] || (numC[s] = { y0: 9, y1: -9, z0: 9, z1: -9 });
      c.y0 = Math.min(c.y0, v.y); c.y1 = Math.max(c.y1, v.y); c.z0 = Math.min(c.z0, v.z); c.z1 = Math.max(c.z1, v.z);
      c.x = Math.max(c.x || 0, Math.abs(v.x));
    }
  });
  scene.traverse(o => {
    if (!o.isMesh) return;
    let g = o.geometry.clone().applyMatrix4(o.matrixWorld);
    if (g.index) g = g.toNonIndexed();
    const names = Object.keys(g.attributes);
    const P = g.attributes.position, n = P.count / 3;
    const keep = [], mirror = [];
    for (let i = 0; i < n; i++) {
      const xs = [0, 1, 2].map(k => P.getX(i * 3 + k)), ys = [0, 1, 2].map(k => P.getY(i * 3 + k)), zs = [0, 1, 2].map(k => P.getZ(i * 3 + k));
      if (isNum(o, xs, ys, zs)) continue;                   // the painted number is replaced by an editable label
      if (mirrorOn && xs.every(x => x < -cut)) continue;   // damaged side: rebuilt below
      keep.push(i);
      if (mirrorOn && xs.every(x => x > cut)) mirror.push(i);
    }
    const total = (keep.length + mirror.length) * 3;
    const ng = new THREE.BufferGeometry();
    for (const name of names) {
      const a = g.attributes[name], sz = a.itemSize, arr = new a.array.constructor(total * sz);
      let w = 0;
      const put = (vi, flipX) => {
        for (let c = 0; c < sz; c++) {
          let v = a.array[vi * sz + c];
          if (flipX && c === 0 && (name === 'position' || name === 'normal')) v = -v;
          if (flipX && name === 'tangent' && c === 0) v = -v;
          arr[w++] = v;
        }

      };
      for (const i of keep) for (let k = 0; k < 3; k++) put(i * 3 + k, false);
      for (const i of mirror) for (const k of [0, 2, 1]) put(i * 3 + k, true);   // mirrored copies: reversed winding
      ng.setAttribute(name, new THREE.BufferAttribute(arr, sz, a.normalized));
    }
    ng.computeBoundingSphere(); ng.computeBoundingBox();
    const m = new THREE.Mesh(ng, o.material);
    m.name = o.name;
    root.add(m);
  });
  const spot = (c) => c && { x: c.x, y: (c.y0 + c.y1) / 2, z: (c.z0 + c.z1) / 2 };
  const a = spot(numC[1]), b = mirrorOn ? a && { ...a } : spot(numC[-1]);
  root.userData.numSpots = [a && { ...a, side: 1 }, b && { ...b, side: -1 }].filter(Boolean);
  return root;
}

function loadModels() {
  const src = window.TRACKLAB_MODELS;
  if (!src) return;
  const loader = new GLTFLoader();
  const toBuf = (b64) => Uint8Array.from(atob(b64), c => c.charCodeAt(0)).buffer;
  const out = {};
  if (src.meta?.carLen) setCarLen(src.meta.carLen);
  const jobs = Object.entries(src).filter(([k]) => k !== 'meta').map(([k, b64]) => new Promise(res => {
    loader.parse(toBuf(b64), '', gltf => { out[k] = mirrorSides(gltf.scene, k === 'car'); res(); }, () => res());
  }));
  Promise.all(jobs).then(() => { R.models = out; for (const g of R.trainMeshes.values()) R.trainRoot.remove(g); R.trainMeshes.clear(); });
}

/** Car model: Blender GLB when available (nodes named "Body" get the train colour), else procedural. */
function buildCar(color, isLead, isTail, no = '') {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.1 });
  // EMU: cab cars at both ends, the tail cab is the lead model turned around
  const model = R.models && ((isLead || isTail) ? R.models.lead : R.models.car);
  if (model) {
    const m = model.clone(true);
    if (isTail && !isLead) m.rotation.y = Math.PI;
    m.traverse(o => {
      if (o.isMesh) {
        o.castShadow = true; o.receiveShadow = true;
        if (/body/i.test(o.name) || /body/i.test(o.material?.name || '')) o.material = bodyMat;
        if (/lamp|light/i.test(o.material?.name || '')) { o.material = o.material.clone(); o.material.emissiveIntensity = R.night ? 3 : 0.4; }
      }
    });
    g.add(m);
    if (no) for (const s of model.userData.numSpots || []) {
      const lab = carNumberMesh(no);
      lab.position.set(s.side * (s.x + 0.002), s.y, s.z);
      lab.rotation.y = s.side * Math.PI / 2;       // text runs left to right for someone facing that side
      m.add(lab);
    }
    if (hasRealDoors()) addDoorRig(g, doorZ(isLead ? 'lead' : isTail ? 'tail' : 'car'));
    g.userData.bodyMat = bodyMat;
    return g;
  }
  const body = new THREE.Mesh(new RoundedBoxGeometry(0.8, 0.78, CAR_LEN, 4, 0.2), bodyMat);
  body.position.y = 0.55; body.castShadow = true; body.receiveShadow = true;
  const glass = new THREE.Mesh(new RoundedBoxGeometry(0.82, 0.22, CAR_LEN - 0.4, 2, 0.08), mat('glass', { color: 0x22303a, roughness: 0.15, metalness: 0.3 }));
  glass.position.y = 0.66;
  const roof = new THREE.Mesh(new RoundedBoxGeometry(0.62, 0.08, CAR_LEN - 0.3, 2, 0.04), mat('roof', { color: 0xe9ebe8, roughness: 0.6 }));
  roof.position.y = 0.96;
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.81, 0.05, CAR_LEN - 0.25), mat('stripe', { color: 0xf5f3ee, roughness: 0.5 }));
  stripe.position.y = 0.42;
  g.add(body, glass, roof, stripe);
  for (const z of [-CAR_LEN / 2 + 0.38, CAR_LEN / 2 - 0.38]) {
    const bogie = new THREE.Mesh(new RoundedBoxGeometry(0.6, 0.16, 0.55, 2, 0.05), mat('bogie', { color: 0x30363a, roughness: 0.7 }));
    bogie.position.set(0, 0.12, z); g.add(bogie);
  }
  if (isLead) {
    const wind = new THREE.Mesh(new RoundedBoxGeometry(0.6, 0.3, 0.05, 2, 0.02), mat('glass', {}));
    wind.position.set(0, 0.68, CAR_LEN / 2 + 0.005);
    const lm = new THREE.MeshStandardMaterial({ color: 0xfffbe8, emissive: 0xfff2c0, emissiveIntensity: R.night ? 3 : 0.4 });
    g.add(wind);
    for (const x of [-0.24, 0.24]) { const l = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 8), lm); l.position.set(x, 0.36, CAR_LEN / 2 + 0.01); g.add(l); }
    if (R.night) { const sl = new THREE.SpotLight(0xfff1c8, 14, 14, 0.5, 0.6, 1.4); sl.position.set(0, 0.5, CAR_LEN / 2); sl.target.position.set(0, -0.6, CAR_LEN / 2 + 6); g.add(sl, sl.target); }
  }
  if (isTail) {
    const tm = new THREE.MeshStandardMaterial({ color: 0xff6a5a, emissive: 0xff3a2a, emissiveIntensity: R.night ? 2 : 0.3 });
    for (const x of [-0.24, 0.24]) { const l = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), tm); l.position.set(x, 0.36, -CAR_LEN / 2 - 0.01); g.add(l); }
  }
  g.userData.bodyMat = bodyMat;
  return g;
}

// Sliding doors laid over the real car's painted doors: two leaves per doorway part to show a
// lit doorway behind them. Leaves sit a hair outside the body so closed doors look like the model.
const DOOR_X = 0.366, LEAF_W = DOOR_W / 2, DOOR_H = DOOR_Y1 - DOOR_Y0;
const leafGeo = new THREE.BoxGeometry(0.008, DOOR_H, LEAF_W - 0.004);
const leafWinGeo = new THREE.BoxGeometry(0.01, 0.245, 0.09);
const holeGeo = new THREE.BoxGeometry(0.006, DOOR_H - 0.01, 1);
function addDoorRig(g, zs) {
  const leafMat = mat('doorLeaf', { color: 0xd6d6d4, roughness: 0.45, metalness: 0.15 });
  const winMat = mat('doorWin', { color: 0x1f262b, roughness: 0.1, metalness: 0.5 });
  const holeMat = mat('doorHole', { color: 0x2b3033, roughness: 0.9, emissive: 0xffe7c2, emissiveIntensity: 0.1 });
  const doors = [];
  for (const side of [-1, 1]) for (const z of zs) {
    const x = side * DOOR_X, yc = (DOOR_Y0 + DOOR_Y1) / 2;
    const hole = new THREE.Mesh(holeGeo, holeMat);
    hole.position.set(x, yc, z); hole.visible = false;
    const leaves = [-1, 1].map(k => {
      const leaf = new THREE.Group();
      const panel = new THREE.Mesh(leafGeo, leafMat); panel.castShadow = false;
      const win = new THREE.Mesh(leafWinGeo, winMat); win.position.set(side * 0.002, 0.657 - yc, 0);
      leaf.add(panel, win);
      leaf.position.set(x + side * 0.003, yc, z + k * LEAF_W / 2);
      leaf.userData.z0 = z + k * LEAF_W / 2; leaf.userData.k = k;
      g.add(leaf);
      return leaf;
    });
    g.add(hole);
    doors.push({ side, z, hole, leaves });
  }
  g.userData.doors = doors;
}
/** side: +1 = right of travel, -1 = left. In a car facing +Z, its right hand is local -X. */
function animateDoors(car, side, open, reversed) {
  const doors = car.userData.doors; if (!doors) return;
  const localSide = -side * (reversed ? -1 : 1);
  for (const d of doors) {
    const o = d.side === localSide ? open : 0;
    // bi-parting doors: the two leaves pop out a hair, then slide apart left and right along the body side
    const inset = Math.min(1, o * 5), slide = Math.max(0, (o - 0.12) / 0.88);
    for (const leaf of d.leaves) {
      leaf.position.x = d.side * (DOOR_X + 0.003 + 0.007 * inset);
      leaf.position.z = leaf.userData.z0 + leaf.userData.k * LEAF_W * slide;
    }
    d.hole.visible = o > 0.13;
    d.hole.scale.z = Math.max(0.001, LEAF_W * 2 * slide);
  }
}

// Car number labels: crisp canvas text in the livery's dark grey, one shared material per number.
const numMats = new Map();
const NUM_H = 0.046;
function carNumberMesh(text) {
  let e = numMats.get(text);
  if (!e) {
    const cv = document.createElement('canvas'), ctx = cv.getContext('2d');
    const font = '700 96px "Noto Sans Thai", "Segoe UI", Arial, sans-serif';
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width) + 24;
    cv.width = w; cv.height = 128;
    ctx.font = font; ctx.fillStyle = '#26292b'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, 68);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    const mat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.35, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2 });
    mat.userData.keep = true;                 // shared between trains: not disposed with a train
    e = { mat, aspect: w / 128 };
    numMats.set(text, e);
  }
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(NUM_H * e.aspect, NUM_H), e.mat);
  mesh.name = 'carNumber';
  return mesh;
}

function buildTrainGroup(t) {
  const g = new THREE.Group();
  g.userData.tid = t.id;
  g.userData.sig = trainSig(t);
  for (let c = 0; c < t.cars; c++) {
    const car = buildCar(t.color, c === 0, c === t.cars - 1, carNo(t, c));
    car.traverse(o => (o.userData.tid = t.id));
    g.add(car);
  }
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.05, 8, 40), new THREE.MeshBasicMaterial({ color: 0xb3202a }));
  ring.rotation.x = Math.PI / 2; ring.visible = false; ring.name = 'selRing';
  g.add(ring);
  return g;
}
const trainSig = (t) => [t.cars, t.color, R.night, !!R.models, (t.carNos || []).join(',')].join('|');

const _a = new THREE.Vector3(), _b = new THREE.Vector3();
export function updateTrains() {
  const live = new Set(sim.trains.map(t => t.id));
  for (const [id, g] of R.trainMeshes) if (!live.has(id)) { R.trainRoot.remove(g); disposeGroup(g); R.trainMeshes.delete(id); }
  for (const t of sim.trains) {
    let g = R.trainMeshes.get(t.id);
    if (g && g.userData.sig !== trainSig(t)) { R.trainRoot.remove(g); disposeGroup(g); g = null; }
    if (!g) { g = buildTrainGroup(t); R.trainMeshes.set(t.id, g); R.trainRoot.add(g); }
    for (let c = 0; c < t.cars; c++) {
      const off = c * (CAR_LEN + CAR_GAP);
      const f = pointBehind(t, off + 0.38), b = pointBehind(t, off + CAR_LEN - 0.38);
      _a.set(f.x, f.y + 0.19, f.z); _b.set(b.x, b.y + 0.19, b.z);
      const car = g.children[c];
      car.position.copy(_a).add(_b).multiplyScalar(0.5);
      car.lookAt(_a);
      if (car.userData.doors) animateDoors(car, t.doorSide || 0, t.doorOpen || 0, false);
    }
    const ring = g.getObjectByName('selRing');
    ring.visible = R.selectedTid === t.id;
    if (ring.visible) { const h = pointBehind(t, 0); ring.position.set(h.x, h.y + 0.25, h.z); }
  }
}

// ---------------------------------------------------------
// picking
// ---------------------------------------------------------
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
export function setPointer(clientX, clientY) {
  const r = R.renderer.domElement.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, R.camera);
}
export function pickPiece() {
  const hit = ray.intersectObjects(R.trackRoot.children, true).find(h => h.object.userData.pid != null || h.object.parent?.userData.pid != null);
  if (!hit) return null;
  return hit.object.userData.pid ?? hit.object.parent.userData.pid;
}
export function pickTrain() {
  const hit = ray.intersectObjects(R.trainRoot.children, true).find(h => h.object.userData.tid != null);
  return hit ? hit.object.userData.tid : null;
}
/** Ray hit with horizontal plane y=h. */
export function rayPlane(h) {
  const o = ray.ray.origin, d = ray.ray.direction;
  if (Math.abs(d.y) < 1e-6) return null;
  const t = (h - o.y) / d.y;
  if (t < 0) return null;
  return { x: o.x + d.x * t, z: o.z + d.z * t };
}
/** Nearest open end to the pointer (screen distance in px). */
export function nearestEnd(ends, clientX, clientY, maxPx = 46) {
  const r = R.renderer.domElement.getBoundingClientRect();
  let best = null, bd = maxPx;
  const v = new THREE.Vector3();
  for (const e of ends) {
    v.set(e.x, e.y + 0.3, e.z).project(R.camera);
    if (v.z > 1) continue;
    const sx = (v.x + 1) / 2 * r.width + r.left, sy = (1 - v.y) / 2 * r.height + r.top;
    const d = Math.hypot(sx - clientX, sy - clientY);
    if (d < bd) { bd = d; best = e; }
  }
  return best;
}

let pulseT = 0;
export function renderFrame(dt) {
  xrayMaterial(mats.tunnel);
  pulseT += dt;
  const s = 1 + Math.sin(pulseT * 4) * 0.12;
  for (const o of R.endRoot.children) if (o.geometry === endGeo) o.scale.setScalar(s);
  R.controls.update();
  // keep the shadow box around the camera target
  const tg = R.controls.target;
  R.sun.position.set(tg.x + 30, 50, tg.z + 20); R.sun.target.position.copy(tg);
  R.renderer.render(R.scene, R.camera);
}

export function setSelection(pid, tid) {
  const changed = R.selectedPid !== pid;
  R.selectedPid = pid; R.selectedTid = tid;
  if (changed) rebuildTrack(true);
}
