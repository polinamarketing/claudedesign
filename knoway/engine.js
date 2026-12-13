/* (k)noway motion engine
   ------------------------------------------------------------------
   Shared by every animation page. It holds:
   - the logo glyphs, taken verbatim from logo.svg (one path per letter)
   - layout: places the glyphs for a given state and centres the composition
   - two renderers fed by the same state: a live SVG preview and a canvas for export
   - the physical toggle switch (drawn by both renderers)
   - a synthesized mechanical click
   - MP4 (WebCodecs + vendor/mp4-muxer.js) and GIF (built-in encoder) export
   A page calls Knoway.mount({ duration, layouts, frame, ... }) where frame(t, L)
   is a pure function of time, so preview and export are frame-identical.
   ------------------------------------------------------------------ */
(() => {
'use strict';

/* ---------- logo glyphs: logo-data.js, generated from logo.svg by tools/extract-logo.py ---------- */
const LOGO = window.KNOWAY_LOGO;
const MARK = ['p1', 'k', 'p2'], TEXT = ['n', 'o', 'w', 'a', 'y'], ALL = [...MARK, ...TEXT];

/* ---------- maths ---------- */
function bezier(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = s => ((ax * s + bx) * s + cx) * s, Y = s => ((ay * s + by) * s + cy) * s;
  const dX = s => (3 * ax * s + 2 * bx) * s + cx;
  return x => {
    if (x <= 0) return 0; if (x >= 1) return 1;
    let s = x;
    for (let i = 0; i < 8; i++) { const d = dX(s); if (Math.abs(d) < 1e-6) break; s -= (X(s) - x) / d; }
    return Y(Math.min(1, Math.max(0, s)));
  };
}
const prog = (t, [a, b]) => Math.min(1, Math.max(0, (t - a) / (b - a)));
const hexRGB = h => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const mix = (a, b, t) => { const A = hexRGB(a), B = hexRGB(b); return '#' + A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, '0')).join(''); };

/* ---------- looks ---------- */
const PALETTES = {
  brand: { label: 'Logo colours', bg: '#e2f482', ink: '#fe4e97', mark: '#fe4e97', plate: '#d0e266', hole: '#b4c64c', leverOff: '#a3b544', leverOn: '#fe4e97' },
  dark:  { label: 'Dark', bg: '#111111', ink: '#ffffff', mark: '#e2f482', plate: '#242424', hole: '#0a0a0a', leverOff: '#565656', leverOn: '#e2f482' },
};
const FORMATS = {
  '16x9': { label: '16:9', W: 1920, H: 1080, fit: 0.62 },
  '4x5':  { label: '4:5',  W: 1080, H: 1350, fit: 0.80 },
};

/* Toggle switch geometry, in logo units (the noway x-height is ~68). Pivot = plate centre. */
const SW = { plateW: 118, plateH: 46, hole: 12, lever: 62, stem: 15, knob: 22, gap: 46 };

/* ---------- click sound: deterministic, synthesized ---------- */
function clickSamples(sr) {
  const n = Math.round(sr * 0.12), out = new Float32Array(n);
  let seed = 7, prev = 0, hp = 0;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2147483648 - 1;
  for (let i = 0; i < n; i++) {
    const t = i / sr, z = rnd();
    hp = 0.86 * (hp + z - prev); prev = z;                       // high-passed noise = the snap
    const t2 = t - 0.017;                                         // second, softer latch tick
    out[i] = hp * Math.exp(-t / 0.0035) * 0.9
      + Math.sin(2 * Math.PI * 1900 * t) * Math.exp(-t / 0.010) * 0.30   // plastic ring
      + Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t / 0.028) * 0.55    // body thunk
      + (t2 > 0 ? hp * Math.exp(-t2 / 0.0025) * 0.35 : 0);
  }
  let peak = 0; for (const v of out) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < n; i++) out[i] *= 0.9 / peak;
  return out;
}
function trackSamples(sr, dur, at) {
  const out = new Float32Array(Math.ceil(sr * dur)), c = clickSamples(sr), o = Math.round(at * sr);
  out.set(c.subarray(0, Math.max(0, Math.min(c.length, out.length - o))), o);
  return out;
}

/* ---------- files ---------- */
let dl = null;
if (window.claude && claude.use) claude.use('downloads').then(d => { dl = d; }).catch(() => {});
async function saveFile(name, blob) {
  if (dl) {
    try { await dl.save({ filename: name, data: blob }); return 'saved'; }
    catch (err) { if (err && err.code === 'declined') return 'declined'; }
  }
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return 'saved';
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src));
    document.head.appendChild(s);
  });
}

/* ---------- page chrome ---------- */
const CSS = `
:root{color-scheme:dark;--page:#0a0a0a;--ink:#f2f2f2;--dim:#8d8d8d;--lime:#E2F482}
*{box-sizing:border-box;min-width:0}
html,body{height:100%}
body{margin:0;background:var(--page);color:var(--ink);font:500 15px/1.4 Inter,system-ui,sans-serif;overflow-x:clip}
main{min-height:100%;display:flex;flex-direction:column;justify-content:center;gap:16px;padding:16px}
.stage,.bar{width:min(100%,calc((100dvh - 200px) * var(--ar)));min-width:min(100%,320px);margin-inline:auto}
.stage{aspect-ratio:var(--ar)}
.stage svg{display:block;width:100%;height:100%}
.bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px}
button{font:600 14px/1 Inter,system-ui,sans-serif;color:var(--ink);background:#1b1b1b;border:0;border-radius:999px;height:44px;padding:0 16px;cursor:pointer}
button:hover{background:#262626}
button:disabled{opacity:.45;cursor:default}
button.icon{width:44px;padding:0;display:grid;place-items:center}
button.go{background:var(--lime);color:#111}
button.go:hover{background:#eef9a8}
button[aria-pressed=true]{background:#2e2e2e;color:var(--lime)}
button:focus-visible,input:focus-visible{outline:2px solid var(--lime);outline-offset:2px}
.scrub{flex:1 1 200px;display:flex;align-items:center;gap:10px}
input[type=range]{flex:1;accent-color:var(--lime);height:44px;margin:0}
.time{font-variant-numeric:tabular-nums;color:var(--dim);min-width:84px;text-align:right}
label.chk{display:flex;align-items:center;gap:8px;color:var(--dim);height:44px;cursor:pointer}
label.chk input{width:18px;height:18px;accent-color:var(--lime);margin:0}
.seg{display:flex;background:#1b1b1b;border-radius:999px;padding:3px}
.seg button{height:38px;padding:0 13px;background:transparent}
.seg button[aria-pressed=true]{background:#333;color:var(--ink)}
.exp{display:flex;gap:8px;margin-inline-start:auto}
.status{width:100%;color:var(--dim);font-size:13px;min-height:18px}
.status b{color:var(--lime);font-weight:600}
@media (max-width:640px){.exp{margin-inline-start:0}}
`;
const PAUSE = 'M3 2h3.5v12H3zM9.5 2H13v12H9.5z', PLAY = 'M4 2l10 6-10 6z';

/* ================================================================= */
function mount(cfg) {
  const NS = 'http://www.w3.org/2000/svg';
  const st = { fmt: cfg.format || '16x9', pal: cfg.palette || 'dark' };
  const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
  const app = document.getElementById('app');
  app.innerHTML = `
  <div class="stage"><svg id="kv" role="img" aria-label="${cfg.label}"></svg></div>
  <div class="bar">
    <button id="play" class="icon" aria-label="Pause" title="Play / pause (Space)"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path id="playIcon" fill="currentColor" d="${PAUSE}"/></svg></button>
    <button id="replay" title="Replay (R)">Replay</button>
    <div class="scrub"><input id="scrub" type="range" min="0" step="0.001" aria-label="Timeline"><span id="time" class="time"></span></div>
    <label class="chk"><input id="loop" type="checkbox" checked> Loop</label>
    ${cfg.clickAt != null ? '<button id="sound" aria-pressed="true" title="Click sound">Sound on</button>' : ''}
    <div class="seg" role="group" aria-label="Format">${Object.entries(FORMATS).map(([k, f]) => `<button data-fmt="${k}" aria-pressed="${k === st.fmt}">${f.label}</button>`).join('')}</div>
    <div class="seg" role="group" aria-label="Colours">${Object.entries(PALETTES).map(([k, p]) => `<button data-pal="${k}" aria-pressed="${k === st.pal}">${p.label}</button>`).join('')}</div>
    <div class="exp"><button id="mp4" class="go">Export MP4</button><button id="gif">Export GIF</button></div>
    <div id="status" class="status" aria-live="polite"></div>
  </div>`;
  const $ = id => document.getElementById(id);
  const svg = $('kv');

  /* --- scene graph: one persistent node per glyph --- */
  const bg = document.createElementNS(NS, 'rect');
  const world = document.createElementNS(NS, 'g');
  svg.append(bg, world);
  // The mark sits in its own group so a page can mask it (state.markClip = world x left edge).
  const clipId = 'kv-mark-clip';
  world.innerHTML = `<clipPath id="${clipId}" clipPathUnits="userSpaceOnUse"><rect x="-1e5" y="-1e5" width="2e5" height="2e5"/></clipPath>`;
  const clipRect = world.firstChild.firstChild;
  const markG = document.createElementNS(NS, 'g');
  markG.setAttribute('clip-path', `url(#${clipId})`);
  world.appendChild(markG);
  const nodes = {}, paths = {};
  for (const id of ALL) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', LOGO[id].d);
    p.setAttribute('transform', `translate(${LOGO[id].ox} ${LOGO[id].oy})`);
    (MARK.includes(id) ? markG : world).appendChild(p);
    nodes[id] = p; paths[id] = new Path2D(LOGO[id].d);
  }
  let swNode = null;
  if (cfg.toggle) {
    swNode = document.createElementNS(NS, 'g');
    swNode.innerHTML = `<rect x="${-SW.plateW / 2}" y="${-SW.plateH / 2}" width="${SW.plateW}" height="${SW.plateH}" rx="${SW.plateH / 2}"/>
      <circle r="${SW.hole}"/><g><line x1="0" y1="0" x2="0" y2="${-SW.lever}" stroke-width="${SW.stem}" stroke-linecap="round"/><circle cy="${-SW.lever}" r="${SW.knob}"/></g>`;
    world.appendChild(swNode);
  }

  /* --- measure ink boxes (abs logo units) --- */
  svg.setAttribute('viewBox', '0 0 810 1012');
  const BB = {};
  for (const id of ALL) {
    const b = nodes[id].getBBox(), o = LOGO[id];
    BB[id] = { l: o.ox + b.x, r: o.ox + b.x + b.width, t: o.oy + b.y, b: o.oy + b.y + b.height };
  }
  const baseline = LOGO.n.oy;
  const plateCY = baseline - SW.plateH / 2;
  const CY = (Math.min(...ALL.map(i => BB[i].t)) + Math.max(...ALL.map(i => BB[i].b))) / 2;

  /* --- layouts: dx per glyph (+ switch x), composition centred on x = 0 --- */
  function layout({ ids, gap = 0, sw = false }) {
    const dx = {};
    for (const id of ALL) dx[id] = gap && ['w', 'a', 'y'].includes(id) ? gap : 0;
    let L = Math.min(...ids.map(i => BB[i].l + dx[i])), R = Math.max(...ids.map(i => BB[i].r + dx[i]));
    let swx = null;
    if (sw) { swx = L - SW.gap - SW.plateW / 2; L = swx - SW.plateW / 2; }
    const shift = -(L + R) / 2;
    const x = {};
    for (const id of ALL) x[id] = LOGO[id].ox + dx[id] + shift;    // world x of each glyph's origin
    return { x, sw: swx == null ? null : swx + shift, width: R - L };
  }
  const L = Object.fromEntries(Object.entries(cfg.layouts).map(([k, v]) => [k, layout(v)]));
  const maxW = Math.max(...Object.values(L).map(l => l.width));
  const scaleFor = f => f.fit * f.W / maxW;

  /* --- shared state → draw --- */
  const colourOf = id => PALETTES[st.pal][MARK.includes(id) ? 'mark' : 'ink'];
  function renderSVG(s) {
    const f = FORMATS[st.fmt], P = PALETTES[st.pal];
    world.setAttribute('transform', `translate(${f.W / 2} ${f.H / 2}) scale(${(scaleFor(f) * s.scale).toFixed(5)}) translate(0 ${-CY})`);
    world.setAttribute('opacity', s.alpha.toFixed(4));
    clipRect.setAttribute('x', s.markClip != null ? s.markClip.toFixed(3) : -1e5);
    for (const id of ALL) {
      const g = s.glyphs[id], n = nodes[id];
      if (!g || g.alpha <= 0) { n.setAttribute('opacity', 0); continue; }
      n.setAttribute('opacity', g.alpha.toFixed(4));
      n.setAttribute('transform', `translate(${g.x.toFixed(3)} ${LOGO[id].oy})`);
      n.setAttribute('fill', colourOf(id));
    }
    if (swNode) {
      const w = s.sw, lever = mix(P.leverOff, P.leverOn, w.on);
      swNode.setAttribute('transform', `translate(${w.x.toFixed(3)} ${(plateCY + w.recoil).toFixed(3)})`);
      swNode.setAttribute('opacity', (w.alpha ?? 1).toFixed(4));
      const [plate, hole, arm] = swNode.children;
      plate.setAttribute('fill', P.plate); hole.setAttribute('fill', P.hole);
      arm.setAttribute('transform', `rotate(${w.angle.toFixed(3)})`);
      arm.children[0].setAttribute('stroke', lever); arm.children[1].setAttribute('fill', lever);
    }
  }
  function drawCanvas(ctx, s, f = FORMATS[st.fmt], k = 1) {
    const P = PALETTES[st.pal];
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.globalAlpha = 1; ctx.fillStyle = P.bg; ctx.fillRect(0, 0, f.W, f.H);
    ctx.translate(f.W / 2, f.H / 2); ctx.scale(scaleFor(f) * s.scale, scaleFor(f) * s.scale); ctx.translate(0, -CY);
    for (const id of ALL) {
      const g = s.glyphs[id]; if (!g || g.alpha <= 0) continue;
      ctx.globalAlpha = g.alpha * s.alpha; ctx.fillStyle = colourOf(id);
      ctx.save();
      if (s.markClip != null && MARK.includes(id)) { ctx.beginPath(); ctx.rect(s.markClip, -1e5, 2e5, 2e5); ctx.clip(); }
      ctx.translate(g.x, LOGO[id].oy); ctx.fill(paths[id]); ctx.restore();
    }
    if (swNode) {
      const w = s.sw, lever = mix(P.leverOff, P.leverOn, w.on);
      ctx.globalAlpha = (w.alpha ?? 1) * s.alpha;
      ctx.save(); ctx.translate(w.x, plateCY + w.recoil);
      ctx.fillStyle = P.plate; ctx.beginPath(); ctx.roundRect(-SW.plateW / 2, -SW.plateH / 2, SW.plateW, SW.plateH, SW.plateH / 2); ctx.fill();
      ctx.fillStyle = P.hole; ctx.beginPath(); ctx.arc(0, 0, SW.hole, 0, 7); ctx.fill();
      ctx.rotate(w.angle * Math.PI / 180);
      ctx.strokeStyle = lever; ctx.lineWidth = SW.stem; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -SW.lever); ctx.stroke();
      ctx.fillStyle = lever; ctx.beginPath(); ctx.arc(0, -SW.lever, SW.knob, 0, 7); ctx.fill();
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }
  const stateAt = t => cfg.frame(Math.min(cfg.duration, Math.max(0, t)), L);

  function applyFormat() {
    const f = FORMATS[st.fmt];
    svg.setAttribute('viewBox', `0 0 ${f.W} ${f.H}`);
    bg.setAttribute('width', f.W); bg.setAttribute('height', f.H);
    bg.setAttribute('fill', PALETTES[st.pal].bg);
    document.documentElement.style.setProperty('--ar', f.W / f.H);
  }
  applyFormat();

  /* --- sound (live preview) --- */
  let actx = null, clickBuf = null, soundOn = cfg.clickAt != null;
  function ensureAudio() {
    if (actx || cfg.clickAt == null) return;
    try {
      actx = new AudioContext();
      const s = clickSamples(actx.sampleRate);
      clickBuf = actx.createBuffer(1, s.length, actx.sampleRate); clickBuf.copyToChannel(s, 0);
    } catch { actx = null; }
  }
  function playClick() {
    if (!soundOn || !actx || !clickBuf) return;
    if (actx.state === 'suspended') actx.resume().catch(() => {});
    const src = actx.createBufferSource(); src.buffer = clickBuf; src.connect(actx.destination); src.start();
  }
  addEventListener('pointerdown', ensureAudio, { capture: true });
  addEventListener('keydown', ensureAudio, { capture: true });

  /* --- playback --- */
  const D = cfg.duration, scrub = $('scrub'), loopEl = $('loop'), statusEl = $('status');
  scrub.max = D;
  let t = 0, playing = false, last = null;
  const say = h => { statusEl.innerHTML = h; };
  function setPlaying(p) {
    playing = p; last = null;
    $('play').setAttribute('aria-label', p ? 'Pause' : 'Play');
    $('playIcon').setAttribute('d', p ? PAUSE : PLAY);
  }
  function tick(now) {
    if (playing) {
      const t0 = t;
      if (last != null) t += (now - last) / 1000;
      last = now;
      if (cfg.clickAt != null && t0 < cfg.clickAt && t >= cfg.clickAt) playClick();
      if (t >= D) {
        if (loopEl.checked) { t = t - D; if (cfg.clickAt != null && t >= cfg.clickAt) playClick(); }
        else { t = D; setPlaying(false); }
      }
    }
    renderSVG(stateAt(t));
    scrub.value = t;
    $('time').textContent = `${t.toFixed(2)} / ${D.toFixed(2)}s`;
    requestAnimationFrame(tick);
  }
  $('play').onclick = () => { if (!playing && t >= D - 1e-3) t = 0; setPlaying(!playing); };
  $('replay').onclick = () => { t = 0; setPlaying(true); };
  scrub.oninput = () => { setPlaying(false); t = +scrub.value; };
  if ($('sound')) $('sound').onclick = e => {
    soundOn = !soundOn;
    e.currentTarget.setAttribute('aria-pressed', soundOn);
    e.currentTarget.textContent = soundOn ? 'Sound on' : 'Sound off';
  };
  app.querySelectorAll('[data-fmt]').forEach(b => b.onclick = () => {
    st.fmt = b.dataset.fmt;
    app.querySelectorAll('[data-fmt]').forEach(x => x.setAttribute('aria-pressed', x === b));
    applyFormat();
  });
  app.querySelectorAll('[data-pal]').forEach(b => b.onclick = () => {
    st.pal = b.dataset.pal;
    app.querySelectorAll('[data-pal]').forEach(x => x.setAttribute('aria-pressed', x === b));
    applyFormat();
  });
  addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') return;
    if (e.code === 'Space') { e.preventDefault(); $('play').click(); }
    else if (e.key === 'r' || e.key === 'R') $('replay').click();
    else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      setPlaying(false); t = Math.min(D, Math.max(0, t + (e.key === 'ArrowRight' ? 1 : -1) / 60));
    }
  });

  /* --- MP4 export: every frame rendered exactly, click mixed into the audio track --- */
  async function makeMP4(onProgress = () => {}) {
    const f = FORMATS[st.fmt], fps = 60, n = Math.round(D * fps);
    const cv = document.createElement('canvas'); cv.width = f.W; cv.height = f.H;
    const ctx = cv.getContext('2d');
    let vcodec = null;
    if ('VideoEncoder' in window) for (const c of ['avc1.640033', 'avc1.4d0033', 'avc1.42003e']) {
      try { if ((await VideoEncoder.isConfigSupported({ codec: c, width: f.W, height: f.H, bitrate: 16e6, framerate: fps })).supported) { vcodec = c; break; } } catch {}
    }
    if (!vcodec) return recordFallback(cv, ctx, f, onProgress);
    if (!window.Mp4Muxer) await loadScript(new URL('vendor/mp4-muxer.js', document.baseURI).href);

    let audio = null;
    if (cfg.clickAt != null && 'AudioEncoder' in window) {
      for (const [codec, mux] of [['mp4a.40.2', 'aac'], ['opus', 'opus']]) {
        try { if ((await AudioEncoder.isConfigSupported({ codec, sampleRate: 48000, numberOfChannels: 1, bitrate: 128000 })).supported) { audio = { codec, mux }; break; } } catch {}
      }
    }
    const { Muxer, ArrayBufferTarget } = Mp4Muxer, target = new ArrayBufferTarget();
    const muxer = new Muxer({
      target, fastStart: 'in-memory',
      video: { codec: 'avc', width: f.W, height: f.H },
      ...(audio ? { audio: { codec: audio.mux, sampleRate: 48000, numberOfChannels: 1 } } : {}),
    });
    let failure = null;
    const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: e => { failure = e; } });
    venc.configure({ codec: vcodec, width: f.W, height: f.H, bitrate: 16e6, framerate: fps });
    for (let i = 0; i < n; i++) {
      if (failure) throw failure;
      drawCanvas(ctx, stateAt(i / fps), f);
      const vf = new VideoFrame(cv, { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) });
      venc.encode(vf, { keyFrame: i % fps === 0 }); vf.close();
      while (venc.encodeQueueSize > 6) await sleep(4);
      if (i % 8 === 0) { onProgress(i / n); await sleep(0); }
    }
    await venc.flush();
    if (audio) {
      const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: e => { failure = e; } });
      aenc.configure({ codec: audio.codec, sampleRate: 48000, numberOfChannels: 1, bitrate: 128000 });
      const pcm = trackSamples(48000, D, cfg.clickAt);
      for (let o = 0; o < pcm.length; o += 4800) {
        const part = pcm.slice(o, o + 4800);
        const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: part.length, numberOfChannels: 1, timestamp: Math.round(o / 48000 * 1e6), data: part });
        aenc.encode(ad); ad.close();
      }
      await aenc.flush();
    }
    if (failure) throw failure;
    muxer.finalize();
    return { blob: new Blob([target.buffer], { type: 'video/mp4' }), ext: 'mp4', note: cfg.clickAt != null && !audio ? ' (silent: this browser cannot encode audio)' : '' };
  }
  async function recordFallback(cv, ctx, f, onProgress) {
    const types = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
    const mime = types.find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
    if (!mime) throw new Error('This browser cannot encode video. Try a recent Chrome, Edge or Safari.');
    const rec = new MediaRecorder(cv.captureStream(60), { mimeType: mime, videoBitsPerSecond: 16e6 }), parts = [];
    rec.ondataavailable = e => e.data.size && parts.push(e.data);
    const done = new Promise(r => { rec.onstop = r; });
    drawCanvas(ctx, stateAt(0), f); rec.start();
    const t0 = performance.now();
    await new Promise(res => {
      const step = () => {
        const tt = (performance.now() - t0) / 1000;
        drawCanvas(ctx, stateAt(tt), f); onProgress(Math.min(1, tt / D));
        if (tt < D + 0.1) requestAnimationFrame(step); else res();
      };
      requestAnimationFrame(step);
    });
    rec.stop(); await done;
    return { blob: new Blob(parts, { type: mime.split(';')[0] }), ext: mime.startsWith('video/mp4') ? 'mp4' : 'webm', note: ' (silent, real-time recording)' };
  }

  /* --- GIF export: palette = ramps between every pair of the look's colours --- */
  function gifPalette() {
    const P = PALETTES[st.pal];
    const keys = [...new Set([P.bg, P.ink, P.mark, ...(cfg.toggle ? [P.plate, P.hole, P.leverOff, P.leverOn] : [])])].map(hexRGB);
    const pal = keys.map(k => k.slice()), steps = Math.max(2, Math.floor((256 - keys.length) / (keys.length * (keys.length - 1) / 2)) + 1);
    for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++)
      for (let s = 1; s < steps; s++) pal.push(keys[i].map((v, c) => Math.round(v + (keys[j][c] - v) * s / steps)));
    while (pal.length < 256) pal.push([0, 0, 0]);
    const used = Math.min(pal.length, 256);
    const lut = new Uint8Array(32768);
    for (let r = 0; r < 32; r++) for (let g = 0; g < 32; g++) for (let b = 0; b < 32; b++) {
      const R = r * 8 + 4, G = g * 8 + 4, B = b * 8 + 4;
      let best = 0, bd = Infinity;
      for (let i = 0; i < used; i++) { const p = pal[i], d = (p[0] - R) ** 2 + (p[1] - G) ** 2 + (p[2] - B) ** 2; if (d < bd) { bd = d; best = i; } }
      lut[(r << 10) | (g << 5) | b] = best;
    }
    return { pal: pal.slice(0, 256), lut };
  }
  function lzw(idx, minSize, out) {
    const clear = 1 << minSize, eoi = clear + 1;
    let size = minSize + 1, next = eoi + 1, buf = 0, bits = 0;
    const bytes = [], dict = new Map();
    const emit = c => { buf |= c << bits; bits += size; while (bits >= 8) { bytes.push(buf & 255); buf >>>= 8; bits -= 8; } };
    emit(clear);
    let cur = idx[0];
    for (let i = 1; i < idx.length; i++) {
      const k = idx[i], key = (cur << 8) | k, hit = dict.get(key);
      if (hit !== undefined) { cur = hit; continue; }
      emit(cur);
      if (next === 4096) { emit(clear); dict.clear(); next = eoi + 1; size = minSize + 1; }
      else { if (next >= (1 << size)) size++; dict.set(key, next++); }
      cur = k;
    }
    emit(cur); emit(eoi);
    if (bits > 0) bytes.push(buf & 255);
    out.push(minSize);
    for (let i = 0; i < bytes.length; i += 255) { const blk = bytes.slice(i, i + 255); out.push(blk.length); for (const v of blk) out.push(v); }
    out.push(0);
  }
  async function makeGIF(onProgress = () => {}) {
    const f = FORMATS[st.fmt], k = 0.5, w = Math.round(f.W * k), h = Math.round(f.H * k), fps = 50, delay = 2;
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    const { pal, lut } = gifPalette(), n = Math.round(D * fps);
    const u16 = v => [v & 255, v >> 8];
    const head = [...'GIF89a'].map(c => c.charCodeAt(0)).concat(u16(w), u16(h), [0xF7, 0, 0]);
    for (const p of pal) head.push(...p);
    head.push(0x21, 0xFF, 0x0B, ...[...'NETSCAPE2.0'].map(c => c.charCodeAt(0)), 3, 1, 0, 0, 0);
    const frames = [];
    let prev = null;
    for (let i = 0; i < n; i++) {
      drawCanvas(ctx, stateAt(i / fps), f, k);
      const px = ctx.getImageData(0, 0, w, h).data, idx = new Uint8Array(w * h);
      for (let j = 0, q = 0; j < idx.length; j++, q += 4) idx[j] = lut[((px[q] >> 3) << 10) | ((px[q + 1] >> 3) << 5) | (px[q + 2] >> 3)];
      let x0 = w, y0 = h, x1 = -1, y1 = -1;
      if (prev) {
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const j = y * w + x;
          if (idx[j] !== prev[j]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        }
      } else { x0 = 0; y0 = 0; x1 = w - 1; y1 = h - 1; }
      if (x1 < 0) frames[frames.length - 1].delay += delay; else frames.push({ x0, y0, x1, y1, idx, delay });
      prev = idx;
      if (i % 5 === 0) { onProgress(0.5 * i / n); await sleep(0); }
    }
    const parts = [new Uint8Array(head)];
    for (let fi = 0; fi < frames.length; fi++) {
      const { x0, y0, x1, y1, idx, delay: d } = frames[fi], fw = x1 - x0 + 1, fh = y1 - y0 + 1;
      const sub = new Uint8Array(fw * fh);
      for (let y = 0; y < fh; y++) sub.set(idx.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + fw), y * fw);
      const out = [0x21, 0xF9, 4, 0x04, ...u16(d), 0, 0, 0x2C, ...u16(x0), ...u16(y0), ...u16(fw), ...u16(fh), 0];
      lzw(sub, 8, out);
      parts.push(new Uint8Array(out));
      if (fi % 4 === 0) { onProgress(0.5 + 0.5 * fi / frames.length); await sleep(0); }
    }
    parts.push(new Uint8Array([0x3B]));
    return { blob: new Blob(parts, { type: 'image/gif' }), ext: 'gif', note: '' };
  }

  async function runExport(kind) {
    const btns = [$('mp4'), $('gif')];
    btns.forEach(b => b.disabled = true);
    try {
      const r = await (kind === 'gif' ? makeGIF : makeMP4)(p => say(`Rendering ${kind === 'gif' ? 'GIF' : 'video'}… <b>${Math.round(p * 100)}%</b>`));
      const name = `${cfg.fileBase}-${st.fmt}-${st.pal}.${r.ext}`;
      const res = await saveFile(name, r.blob);
      say(res === 'declined' ? 'Export cancelled.' : `Exported <b>${name}</b> (${(r.blob.size / 1048576).toFixed(1)} MB)${r.note}.`);
    } catch (err) {
      say(`Export failed: ${String(err && err.message || err).replace(/[<>&]/g, '')}`);
    } finally { btns.forEach(b => b.disabled = false); }
  }
  $('mp4').onclick = () => runExport('mp4');
  $('gif').onclick = () => runExport('gif');

  say(`Space plays or pauses, R replays, arrow keys step one frame. MP4 is full size at 60 fps${cfg.clickAt != null ? ' with the click' : ''}; GIF is half size at 50 fps.`);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  t = reduce ? D : 0;
  setPlaying(!reduce);
  requestAnimationFrame(tick);
  window.__knoway = { stateAt, makeMP4, makeGIF, L, BB, LOGO, SW, set: o => { Object.assign(st, o); applyFormat(); } };
}

window.Knoway = { mount, bezier, prog, MARK, TEXT, ALL, SW };
})();
