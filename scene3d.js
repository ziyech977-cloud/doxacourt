// Doxa Court - 3D gold & purple enamel medallion (three.js r160).
// Usage: const m = await mountMedallion(canvas, {mode:'hero'|'splash', onReady}); // null => use CSS fallback
import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';

let _ok = null;
export function webglOk() {
  if (_ok !== null) return _ok;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    _ok = !!gl;
    if (gl) { const x = gl.getExtension('WEBGL_lose_context'); x && x.loseContext(); }
  } catch (e) { _ok = false; }
  return _ok;
}

const GOLD = '#d9a21b', GOLD2 = '#f2cb63';
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const easeOutCubic = u => 1 - Math.pow(1 - u, 3);
const easeOutBack = u => { const c = 1.7; return 1 + (c + 1) * Math.pow(u - 1, 3) + c * Math.pow(u - 1, 2); };

function mkCanvas(n) { const c = document.createElement('canvas'); c.width = c.height = n; return c; }

function engravingTexture() {
  const S = 1024, c = mkCanvas(S), x = c.getContext('2d'), m = S / 2;
  const g = x.createLinearGradient(0, 0, S, S);
  g.addColorStop(0, '#f8dc82'); g.addColorStop(.3, GOLD); g.addColorStop(.55, GOLD2); g.addColorStop(.8, '#c08c14'); g.addColorStop(1, '#f2cb63');
  x.strokeStyle = g; x.fillStyle = g;
  x.shadowColor = 'rgba(15,0,28,.7)'; x.shadowBlur = 5; x.shadowOffsetY = 3;
  const ring = (r, w) => { x.lineWidth = w; x.beginPath(); x.arc(m, m, r, 0, 7); x.stroke(); };
  ring(500, 6); ring(485, 2); ring(372, 5); ring(359, 2);
  // bead dots between inner rings
  for (let i = 0; i < 120; i++) { const a = i / 120 * 6.2832; x.beginPath(); x.arc(m + Math.cos(a) * 492.5, m + Math.sin(a) * 492.5, 2.2, 0, 7); x.fill(); }
  const txt = 'DOXA COURT · BOLGATANGA ·', r = 427;
  x.font = '700 80px "Cormorant Garamond", Georgia, "Times New Roman", serif';
  x.textAlign = 'center'; x.textBaseline = 'alphabetic';
  const ch = [...txt], w = ch.map(k => x.measureText(k).width), tot = w.reduce((a, b) => a + b, 0);
  const gap = (6.2832 * r - tot) / ch.length;
  let p = 0;
  ch.forEach((k, i) => {
    const a = (p + w[i] / 2 + gap * i) / r; p += w[i];
    x.save(); x.translate(m, m); x.rotate(a); x.fillText(k, 0, -r + 28); x.restore();
  });
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function enamelTexture() {
  const S = 512, c = mkCanvas(S), x = c.getContext('2d'), m = S / 2;
  const g = x.createRadialGradient(m, m, 10, m, m, m);
  g.addColorStop(0, '#862aa8'); g.addColorStop(.6, '#5a1580'); g.addColorStop(1, '#380a58');
  x.fillStyle = g; x.fillRect(0, 0, S, S);
  x.lineWidth = 1;
  for (let i = 0; i < 144; i++) {
    const a = i / 144 * 6.2832; x.strokeStyle = i % 2 ? 'rgba(242,203,99,.06)' : 'rgba(180,110,230,.07)';
    x.beginPath(); x.moveTo(m + Math.cos(a) * 50, m + Math.sin(a) * 50); x.lineTo(m + Math.cos(a) * m, m + Math.sin(a) * m); x.stroke();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function noiseNormal(n = 128) {
  const h = new Float32Array(n * n), d = new Uint8Array(n * n * 4);
  for (let i = 0; i < h.length; i++) h[i] = Math.random();
  const H = (x, y) => h[((y + n) % n) * n + ((x + n) % n)];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const nx = (H(x - 1, y) - H(x + 1, y)) * 1.5, ny = (H(x, y - 1) - H(x, y + 1)) * 1.5, nz = 1, l = Math.hypot(nx, ny, nz), o = (y * n + x) * 4;
    d[o] = (nx / l * .5 + .5) * 255; d[o + 1] = (ny / l * .5 + .5) * 255; d[o + 2] = (nz / l * .5 + .5) * 255; d[o + 3] = 255;
  }
  const t = new THREE.DataTexture(d, n, n); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(4, 4);
  t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
}

function glowTexture() {
  const c = mkCanvas(128), x = c.getContext('2d'), g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(.35, 'rgba(255,255,255,.35)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function sweepTexture() {
  const c = mkCanvas(256), x = c.getContext('2d'), g = x.createLinearGradient(0, 0, 256, 0);
  g.addColorStop(0, 'rgba(255,240,200,0)'); g.addColorStop(.45, 'rgba(255,230,160,.0)'); g.addColorStop(.5, 'rgba(255,248,225,.8)'); g.addColorStop(.55, 'rgba(255,230,160,0)'); g.addColorStop(1, 'rgba(255,240,200,0)');
  x.fillStyle = g; x.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c); t.center.set(.5, .5); t.rotation = .55; return t;
}

function fallbackMonogram() {
  const c = mkCanvas(256), x = c.getContext('2d');
  x.fillStyle = GOLD2; x.font = '700 150px "Cormorant Garamond", Georgia, serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('DC', 128, 135);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function loadMonogram() {
  const url = new URL('./icons/monogram.png', import.meta.url).href;
  const p = new Promise((res, rej) => {
    const img = new Image(); img.onload = () => res(img); img.onerror = rej; img.src = url;
  });
  const to = new Promise((_, rej) => setTimeout(rej, 8000));
  return Promise.race([p, to]).then(img => { const t = new THREE.Texture(img); t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; return t; }, fallbackMonogram);
}

function rimGeometry() {
  const P = [[.775, -.045], [.80, -.078], [.86, -.092]];
  for (let i = 0; i <= 10; i++) { const a = -Math.PI / 2 + i / 10 * Math.PI; P.push([.93 + .07 * Math.cos(a), .09 * Math.sin(a)]); }
  P.push([.86, .092], [.815, .08], [.79, .055], [.775, .03], [.775, -.045]);
  return new THREE.LatheGeometry(P.map(p => new THREE.Vector2(p[0], p[1])), 112).rotateX(Math.PI / 2);
}

export async function mountMedallion(canvas, opts = {}) {
  let renderer, disposed = false;
  const tex = [];
  try {
    if (!webglOk()) return null;
    const mode = opts.mode === 'splash' ? 'splash' : 'hero';
    const lowEnd = (navigator.deviceMemory && navigator.deviceMemory <= 3) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4);
    const reduced = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    let dpr = Math.min(window.devicePixelRatio || 1, lowEnd ? 1.5 : 2);

    renderer = new THREE.WebGLRenderer({canvas, alpha: true, antialias: true, powerPreference: 'high-performance'});
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.2;
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    try { await Promise.race([document.fonts.load('700 70px "Cormorant Garamond"'), new Promise(r => setTimeout(r, 700))]); } catch (e) {}
    const monoTex = await loadMonogram();
    if (disposed) return null;

    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(28, 1, .1, 50);
    const aniso = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    const env = {};
    const buildEnv = () => {
      const pm = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
      env.rt && env.rt.dispose();
      env.rt = pm.fromScene(room, .04); scene.environment = env.rt.texture;
      room.dispose(); pm.dispose();
    };
    buildEnv();

    // textures
    const engr = engravingTexture(), enam = enamelTexture(), nrm = noiseNormal(), glow = glowTexture(), swp = sweepTexture();
    engr.anisotropy = monoTex.anisotropy = aniso;
    tex.push(engr, enam, nrm, glow, swp, monoTex);

    // materials
    const goldProps = {color: 0xf2c24a, metalness: 1, roughness: .25, envMapIntensity: 1.7};
    if (!lowEnd) { goldProps.clearcoat = .6; goldProps.clearcoatRoughness = .12; }
    const gold = new THREE.MeshPhysicalMaterial(goldProps);
    const enamel = new THREE.MeshPhysicalMaterial({
      map: enam, color: 0xffffff, metalness: .15, roughness: .4, clearcoat: 1, clearcoatRoughness: .06,
      normalMap: nrm, normalScale: new THREE.Vector2(.25, .25), envMapIntensity: .55
    });
    const engrMat = new THREE.MeshPhysicalMaterial({map: engr, transparent: true, metalness: 1, roughness: .3, envMapIntensity: 1.5, emissive: 0xffffff, emissiveMap: engr, emissiveIntensity: .3, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1});
    const monoMat = new THREE.MeshPhysicalMaterial({
      map: monoTex, transparent: true, metalness: .85, roughness: .32, envMapIntensity: 1.2,
      emissive: 0xffffff, emissiveMap: monoTex, emissiveIntensity: .35, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2
    });
    const rimGeo = rimGeometry(), discGeo = new THREE.CircleGeometry(.79, 72), planeGeo = new THREE.PlaneGeometry(1, 1);
    const beadGeo = new THREE.SphereGeometry(.017, 8, 6);

    const medal = new THREE.Group();
    medal.add(new THREE.Mesh(rimGeo, gold));
    const BEADS = 96, beads = new THREE.InstancedMesh(beadGeo, gold, BEADS * 2), mtx = new THREE.Matrix4();
    for (let i = 0; i < BEADS * 2; i++) {
      const a = (i % BEADS) / BEADS * 6.2832, z = i < BEADS ? .094 : -.094;
      mtx.makeTranslation(Math.cos(a) * .885, Math.sin(a) * .885, z); beads.setMatrixAt(i, mtx);
    }
    medal.add(beads);
    const faceSweep = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.MeshBasicMaterial({
      map: swp, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: .6
    }));
    faceSweep.position.z = .115; faceSweep.visible = false;
    for (const side of [1, -1]) {
      const f = new THREE.Group(); if (side < 0) f.rotation.y = Math.PI;
      const d = new THREE.Mesh(discGeo, enamel); d.position.z = .02;
      const e = new THREE.Mesh(planeGeo, engrMat); e.scale.set(1.58, 1.58, 1); e.position.z = .026;
      const mo = new THREE.Mesh(planeGeo, monoMat); mo.scale.set(1.2, 1.2, 1); mo.position.z = .03;
      f.add(d, e, mo); medal.add(f);
    }
    medal.add(faceSweep);

    const root = new THREE.Group(); root.add(medal); scene.add(root);

    // halo, glow & contact shadow
    const mkGlow = (color, op, blending, sx, sy, y, z) => {
      const m = new THREE.Mesh(planeGeo, new THREE.MeshBasicMaterial({map: glow, color, transparent: true, opacity: op, blending, depthWrite: false}));
      m.scale.set(sx, sy, 1); m.position.set(0, y, z); return m;
    };
    const halo = mkGlow(0xd9a21b, .32, THREE.AdditiveBlending, 3.4, 3.4, 0, -.7);
    const shadow = mkGlow(0x10001a, .6, THREE.NormalBlending, 2.4, .34, -1.3, -.2);
    const under = mkGlow(0xf2cb63, .18, THREE.AdditiveBlending, 2.0, .3, -1.27, -.15);
    root.add(halo, shadow, under);

    // gems
    const gemGeo = new THREE.OctahedronGeometry(.1, 0); gemGeo.scale(1, 1.5, 1);
    const gemMats = [
      new THREE.MeshPhysicalMaterial({color: 0xf0c04a, metalness: 1, roughness: .1, flatShading: true, envMapIntensity: 2.2, emissive: 0x6a4a08}),
      new THREE.MeshPhysicalMaterial({color: 0xcfa4ff, metalness: .4, roughness: .08, flatShading: true, envMapIntensity: 2.2, clearcoat: 1, emissive: 0x3a1a66}),
      new THREE.MeshPhysicalMaterial({color: 0xf8d97a, metalness: 1, roughness: .12, flatShading: true, envMapIntensity: 2.2, emissive: 0x6a4a08})
    ];
    const gems = gemMats.map((m, i) => {
      const g = new THREE.Mesh(gemGeo, m); g.scale.setScalar([1, .8, .65][i]); root.add(g);
      return {g, r: [1.34, 1.5, 1.25][i], sp: [.5, -.37, .3][i], ph: i * 2.1, tilt: [.5, -.7, .9][i]};
    });

    // particles
    const N = lowEnd ? 120 : 220, pos = new Float32Array(N * 3), seed = new Float32Array(N * 2);
    for (let i = 0; i < N; i++) {
      pos[i * 3] = (Math.random() - .5) * 5.2; pos[i * 3 + 1] = (Math.random() - .5) * 3.6; pos[i * 3 + 2] = (Math.random() - .5) * 2.6 - .2;
      seed[i * 2] = Math.random(); seed[i * 2 + 1] = .5 + Math.random();
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); pg.setAttribute('aSeed', new THREE.BufferAttribute(seed, 2));
    const pmat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: {uT: {value: 0}, uS: {value: 300}, uA: {value: 1}},
      vertexShader: `uniform float uT,uS; attribute vec2 aSeed; varying float vA;
        void main(){ vec3 p=position; p.y=mod(p.y+1.8+uT*.05*aSeed.y,3.6)-1.8; p.x+=sin(uT*.4*aSeed.y+aSeed.x*30.)*.12;
          vec4 mv=modelViewMatrix*vec4(p,1.); gl_Position=projectionMatrix*mv;
          gl_PointSize=(2.+aSeed.x*3.5)*uS/-mv.z; vA=.35+.65*(.5+.5*sin(uT*aSeed.y*1.6+aSeed.x*40.))*(1.-smoothstep(1.2,1.8,abs(p.y))*.9); }`,
      fragmentShader: `uniform float uA; varying float vA;
        void main(){ float d=length(gl_PointCoord-.5); float a=smoothstep(.5,0.,d); a*=a; gl_FragColor=vec4(vec3(1.,.8,.38)*a*vA*uA,a*vA*uA); }`
    });
    const pts = new THREE.Points(pg, pmat); pts.frustumCulled = false; root.add(pts);

    // lights
    const key = new THREE.DirectionalLight(0xfff0d0, 2.3); scene.add(key);
    const rim = new THREE.DirectionalLight(0xb27cff, 1.1); rim.position.set(-3, 1, -2); scene.add(rim);
    scene.add(new THREE.AmbientLight(0x6a3a90, .25));

    // state
    let W = 0, H = 0, Hw = 3, T = 0, px = 0, py = 0, cx = 0, cy = 0, userPaused = false, onScreen = true, lost = false, raf = 0;
    let last = 0, lastRender = 0, half = false, degraded = false, wS = 0, wN = 0, wT = 0, frames = 0, dirty = true, readyDone = false, baseX = 0;

    const layout = () => {
      const asp = W / H, ctr = mode === 'splash';
      const fh = ctr ? .66 * Math.min(1, asp) : Math.min(.7, .38 * asp);
      Hw = 2.06 / fh;
      cam.aspect = asp; cam.position.set(0, 0, Hw / 2 / Math.tan(14 * Math.PI / 180)); cam.updateProjectionMatrix();
      if (ctr) baseX = 0;
      else { const r = fh / asp / 2; baseX = (1 - .04 - r * 1.2 - .5) * Hw * asp; }
      root.position.x = baseX;
      pmat.uniforms.uS.value = H * dpr / (2 * Math.tan(14 * Math.PI / 180)) * .0075;
      if (ctr) { shadow.position.y = -1.32; under.position.y = -1.29; }
    };
    const applySize = () => {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return false;
      let pr = dpr; const maxPx = lowEnd ? 1.8e6 : 4.5e6;
      if (w * h * pr * pr > maxPx) pr = Math.sqrt(maxPx / (w * h));
      renderer.setPixelRatio(pr); renderer.setSize(w, h, false);
      W = w; H = h; layout(); return true;
    };

    const frame = (t, dt) => {
      const sp = mode === 'splash';
      let ent = 1, extra = 0, sc = 1;
      if (sp) { const u = clamp(t / 1.2, 0, 1); ent = u; sc = .1 + .9 * easeOutBack(u); extra = -(1 - easeOutCubic(u)) * Math.PI * 2.2; }
      else { const u = clamp(t / .8, 0, 1); sc = .9 + .1 * easeOutCubic(u); ent = u; }
      pmat.uniforms.uA.value = clamp(ent * 1.5, 0, 1); pmat.uniforms.uT.value = t;
      const k = 1 - Math.exp(-dt * 6);
      cx += (px - cx) * k; cy += (py - cy) * k;
      const ph = reduced ? .5 : t * .55 + .3;
      const yaw = ph - .35 * Math.sin(2 * ph) + extra;
      const lim = 18 * Math.PI / 180;
      medal.rotation.set(-cy * lim + (reduced ? 0 : .1 * Math.sin(t * .7)), yaw + cx * lim, reduced ? 0 : .045 * Math.sin(t * .5), 'XYZ');
      medal.scale.setScalar(sc);
      const bob = reduced ? 0 : .04 * Math.sin(t * 1.2);
      medal.position.y = bob; halo.position.y = bob;
      shadow.scale.x = 2.4 * (1 - bob * 2) * sc; under.scale.x = 2.0 * (1 - bob * 2) * sc;
      halo.material.opacity = .32 * (.9 + .1 * Math.sin(t * 1.3)) * ent;
      shadow.material.opacity = .6 * ent;
      // light sweep
      const st = sp ? t - .75 : (t % 7) - 5.5; const dur = 1.0;
      if (st >= 0 && st <= dur) { faceSweep.visible = true; swp.offset.x = 1.3 - 2.6 * (st / dur); } else faceSweep.visible = false;
      key.position.set(Math.cos(t * .6) * 3, 1.8 + Math.sin(t * .45), 3.2);
      gems.forEach(o => {
        const a = t * o.sp + o.ph, x = Math.cos(a) * o.r, z = Math.sin(a) * o.r * .8;
        o.g.position.set(x, Math.sin(a * 1.3) * .25 + x * o.tilt * .25, z);
        o.g.rotation.set(t * .8 + o.ph, t * 1.1, 0);
        o.g.visible = ent > .6;
      });
      renderer.render(scene, cam);
    };

    const canRun = () => !userPaused && onScreen && !document.hidden && !lost && !disposed;
    const tick = now => {
      raf = 0;
      if (!canRun()) return;
      const interval = half ? 33.3 : 16;
      if (now - lastRender >= interval - 2) {
        const gapMs = now - lastRender, dt = clamp((now - (last || now)) / 1000, 0, .1);
        last = now;
        if (!reduced) T += dt;
        if (W && H || applySize()) {
          frame(reduced ? 2 : T, dt || .016);
        }
        // adaptive perf
        if (++frames > 20 && gapMs < 250 && !degraded) {
          wS += gapMs; wN++; wT += gapMs;
          if (wT >= 2000) {
            if (wS / wN > 24) { degraded = true; half = true; if (dpr > 1) { dpr = Math.max(1, dpr - .5); applySize(); } }
            wS = wN = wT = 0;
          }
        }
        lastRender = now;
        if (!readyDone) { readyDone = true; try { opts.onReady && opts.onReady(); } catch (e) {} }
        if (reduced) { dirty = Math.abs(px - cx) > .002 || Math.abs(py - cy) > .002; }
      }
      if (!reduced || dirty) raf = requestAnimationFrame(tick);
    };
    const update = () => {
      if (canRun()) { if (!raf && (!reduced || dirty)) { last = 0; lastRender = 0; raf = requestAnimationFrame(tick); } }
      else if (raf) { cancelAnimationFrame(raf); raf = 0; }
    };

    // observers & events
    const ro = new ResizeObserver(() => { if (applySize()) { dirty = true; frames = 0; update(); } });
    ro.observe(canvas);
    const io = new IntersectionObserver(es => { onScreen = es[es.length - 1].isIntersecting; if (onScreen) { frames = 0; wS = wN = wT = 0; } update(); });
    io.observe(canvas);
    const onVis = () => { frames = 0; wS = wN = wT = 0; update(); };
    document.addEventListener('visibilitychange', onVis);
    const onLost = e => { e.preventDefault(); lost = true; update(); };
    const onRestored = () => { try { buildEnv(); scene.traverse(o => { if (o.material) o.material.needsUpdate = true; }); } catch (e) {} lost = false; dirty = true; update(); };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    applySize();
    update();

    return {
      get stats() { return {frames, half, degraded, dpr, T}; },
      dispose() {
        if (disposed) return; disposed = true;
        if (raf) cancelAnimationFrame(raf); raf = 0;
        ro.disconnect(); io.disconnect();
        document.removeEventListener('visibilitychange', onVis);
        canvas.removeEventListener('webglcontextlost', onLost); canvas.removeEventListener('webglcontextrestored', onRestored);
        scene.traverse(o => { o.geometry && o.geometry.dispose(); o.material && o.material.dispose(); });
        [rimGeo, discGeo, planeGeo, beadGeo, gemGeo].forEach(g => g.dispose());
        beads.dispose(); tex.forEach(t => t.dispose()); env.rt && env.rt.dispose();
        renderer.dispose();
      },
      pause() { userPaused = true; update(); },
      resume() { userPaused = false; last = 0; update(); },
      setPointer(x, y) { px = clamp(+x || 0, -1, 1); py = clamp(+y || 0, -1, 1); dirty = true; update(); }
    };
  } catch (e) {
    try { tex.forEach(t => t.dispose()); renderer && renderer.dispose(); } catch (_) {}
    return null;
  }
}
