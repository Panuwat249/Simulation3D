// =========================================================
// textures.js : realistic surfaces drawn on canvas (no image files),
// projected in world space (triplanar) so swept track geometry without
// UVs gets texture too, with a large-scale noise to hide tiling.
// =========================================================
import * as THREE from 'three';

const cache = {};
const rnd = (a, b) => a + Math.random() * (b - a);

/** Draw fn at (x,y) and its wrapped copies so the texture tiles seamlessly. */
function wrap(N, x, y, r, fn) {
  for (const dx of [-N, 0, N]) for (const dy of [-N, 0, N]) {
    const X = x + dx, Y = y + dy;
    if (X + r < 0 || X - r > N || Y + r < 0 || Y - r > N) continue;
    fn(X, Y);
  }
}

function canvas(N, fill) {
  const cv = document.createElement('canvas'); cv.width = cv.height = N;
  const c = cv.getContext('2d');
  if (fill) { c.fillStyle = fill; c.fillRect(0, 0, N, N); }
  return [cv, c];
}

/** Soft blotches + fine speckles: base for concrete, plaster, ground. */
function blotches(c, N, n, rMin, rMax, light, dark, alpha) {
  for (let i = 0; i < n; i++) {
    const x = rnd(0, N), y = rnd(0, N), r = rnd(rMin, rMax);
    const col = Math.random() < 0.5 ? light : dark;
    wrap(N, x, y, r, (X, Y) => {
      const g = c.createRadialGradient(X, Y, 0, X, Y, r);
      g.addColorStop(0, `rgba(${col},${alpha})`); g.addColorStop(1, `rgba(${col},0)`);
      c.fillStyle = g; c.beginPath(); c.arc(X, Y, r, 0, Math.PI * 2); c.fill();
    });
  }
}
function speckle(c, N, n, rgb, aMin, aMax, rMax = 1.2) {
  for (let i = 0; i < n; i++) {
    c.fillStyle = `rgba(${rgb},${rnd(aMin, aMax)})`;
    c.beginPath(); c.arc(rnd(0, N), rnd(0, N), rnd(0.3, rMax), 0, Math.PI * 2); c.fill();
  }
}

const DRAW = {
  // track ballast: packed grey-brown stones with light and shadow
  gravel() {
    const N = 512; const [cv, c] = canvas(N, '#6f6a62');
    for (let i = 0; i < 3400; i++) {
      const x = rnd(0, N), y = rnd(0, N), r = rnd(3.5, 8.5), a = rnd(0, Math.PI);
      const l = rnd(38, 72), h = rnd(20, 40), s = rnd(4, 12);
      wrap(N, x, y, r + 2, (X, Y) => {
        c.save(); c.translate(X, Y); c.rotate(a);
        c.fillStyle = 'rgba(20,18,15,0.45)'; c.beginPath(); c.ellipse(1.4, 1.6, r, r * 0.72, 0, 0, Math.PI * 2); c.fill();
        c.fillStyle = `hsl(${h},${s}%,${l}%)`; c.beginPath(); c.ellipse(0, 0, r, r * 0.72, 0, 0, Math.PI * 2); c.fill();
        c.fillStyle = `hsla(${h},${s}%,${Math.min(92, l + 16)}%,0.55)`; c.beginPath(); c.ellipse(-r * 0.28, -r * 0.22, r * 0.45, r * 0.3, 0, 0, Math.PI * 2); c.fill();
        c.restore();
      });
    }
    return cv;
  },
  // cast concrete: light with stains, pores and faint form joints
  concrete() {
    const N = 512; const [cv, c] = canvas(N, '#ecebe7');
    blotches(c, N, 70, 30, 120, '255,255,255', '150,146,138', 0.13);
    speckle(c, N, 5000, '90,88,84', 0.08, 0.25);
    speckle(c, N, 400, '60,58,55', 0.2, 0.45, 1.6);
    c.fillStyle = 'rgba(120,116,110,0.18)'; c.fillRect(0, 0, N, 2); c.fillRect(0, 0, 2, N);
    return cv;
  },
  // platform paving: 4 x 4 tiles with grout and per-tile tone
  paving() {
    const N = 512, T = N / 4; const [cv, c] = canvas(N, '#b9b4aa');
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const v = Math.round(rnd(222, 240));
      c.fillStyle = `rgb(${v},${v - 2},${v - 7})`;
      c.fillRect(i * T + 2, j * T + 2, T - 4, T - 4);
    }
    blotches(c, N, 40, 20, 70, '255,255,255', '160,154,144', 0.1);
    speckle(c, N, 3500, '100,96,90', 0.06, 0.2);
    return cv;
  },
  // tactile warning strip: rows of domes (tinted yellow by the material)
  tactile() {
    const N = 256, n = 8, st = N / n; const [cv, c] = canvas(N, '#f2f2f2');
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const x = (i + 0.5) * st, y = (j + 0.5) * st, r = st * 0.3;
      const g = c.createRadialGradient(x - r * 0.3, y - r * 0.3, 1, x, y, r);
      g.addColorStop(0, '#ffffff'); g.addColorStop(0.7, '#e6e6e6'); g.addColorStop(1, '#b8b8b8');
      c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
    }
    return cv;
  },
  // corrugated metal roof sheet
  metalRoof() {
    const N = 256; const [cv, c] = canvas(N, '#ffffff');
    for (let x = 0; x < N; x++) {
      const v = Math.round(238 + 16 * Math.sin((x / N) * Math.PI * 2 * 10));
      c.fillStyle = `rgb(${v},${v},${v})`; c.fillRect(x, 0, 1, N);
    }
    speckle(c, N, 600, '255,255,255', 0.05, 0.15);
    blotches(c, N, 12, 20, 60, '255,255,255', '170,170,170', 0.08);
    return cv;
  },
  // painted plaster for buildings
  plaster() {
    const N = 512; const [cv, c] = canvas(N, '#f6f4ef');
    blotches(c, N, 60, 20, 90, '255,255,255', '200,195,186', 0.12);
    speckle(c, N, 6000, '150,145,138', 0.05, 0.14, 0.9);
    return cv;
  },
  // wood grain for benches
  wood() {
    const N = 256; const [cv, c] = canvas(N, '#e9dccb');
    for (let i = 0; i < 70; i++) {
      const y0 = rnd(0, N), amp = rnd(1, 4), f = rnd(1, 3);
      c.strokeStyle = `rgba(110,75,45,${rnd(0.08, 0.3)})`; c.lineWidth = rnd(0.6, 2.2);
      c.beginPath();
      for (let x = 0; x <= N; x += 4) c.lineTo(x, y0 + amp * Math.sin((x / N) * Math.PI * 2 * f));
      c.stroke();
    }
    return cv;
  },
  // grass with dirt patches
  grass() {
    const N = 512; const [cv, c] = canvas(N, '#748f4e');
    blotches(c, N, 50, 30, 110, '150,170,90', '80,96,52', 0.22);
    blotches(c, N, 10, 15, 45, '150,128,95', '120,100,72', 0.28);   // dirt
    for (let i = 0; i < 9000; i++) {
      const x = rnd(0, N), y = rnd(0, N), len = rnd(2, 6), a = rnd(-0.6, 0.6) - Math.PI / 2;
      const l = rnd(26, 52), h = rnd(70, 100);
      c.strokeStyle = `hsla(${h},${rnd(30, 50)}%,${l}%,0.7)`; c.lineWidth = rnd(0.6, 1.4);
      c.beginPath(); c.moveTo(x, y); c.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len); c.stroke();
    }
    return cv;
  },
  // soft clouds: large-scale variation multiplied on top of every surface
  macro() {
    const N = 256; const [cv, c] = canvas(N, '#808080');
    blotches(c, N, 90, 15, 70, '255,255,255', '0,0,0', 0.16);
    return cv;
  },
};

export function surfaceTexture(kind, anisotropy = 8) {
  if (!cache[kind]) {
    const t = new THREE.CanvasTexture(DRAW[kind]());
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = kind === 'macro' ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    t.anisotropy = anisotropy;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    cache[kind] = t;
  }
  return cache[kind];
}

/**
 * Give a MeshStandardMaterial a world-space (triplanar) texture.
 * scale = texture repeats per world unit; macro = strength of the large-scale variation.
 */
export function triplanar(material, kind, scale, macro = 0.35, anisotropy = 8) {
  material.map = surfaceTexture(kind, anisotropy);
  const macroTex = surfaceTexture('macro', anisotropy);
  material.onBeforeCompile = (sh) => {
    sh.uniforms.tpScale = { value: scale };
    sh.uniforms.tpMacro = { value: macro };
    sh.uniforms.tpMacroMap = { value: macroTex };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTpPos;\nvarying vec3 vTpNrm;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 tpP = vec4(transformed, 1.0);
        vec3 tpN = objectNormal;
        #ifdef USE_INSTANCING
          tpP = instanceMatrix * tpP;
          tpN = mat3(instanceMatrix) * tpN;
        #endif
        vTpPos = (modelMatrix * tpP).xyz;
        vTpNrm = normalize(mat3(modelMatrix) * tpN);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTpPos;\nvarying vec3 vTpNrm;\nuniform float tpScale;\nuniform float tpMacro;\nuniform sampler2D tpMacroMap;')
      .replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec3 tpW = pow(abs(vTpNrm), vec3(4.0));
          tpW /= (tpW.x + tpW.y + tpW.z + 1e-5);
          vec3 tpQ = vTpPos * tpScale;
          vec4 tpC = texture2D(map, tpQ.zy) * tpW.x + texture2D(map, tpQ.xz) * tpW.y + texture2D(map, tpQ.xy) * tpW.z;
          vec3 tpM3 = vTpPos * 0.045;
          float tpM = texture2D(tpMacroMap, tpM3.xz).r * tpW.y + texture2D(tpMacroMap, tpM3.zy).r * tpW.x + texture2D(tpMacroMap, tpM3.xy).r * tpW.z;
          diffuseColor *= tpC;
          diffuseColor.rgb *= 1.0 + (tpM - 0.5) * tpMacro * 2.0;
        #endif`);
  };
  material.customProgramCacheKey = () => 'tp-' + kind + '-' + scale + '-' + macro;
  material.needsUpdate = true;
  return material;
}
