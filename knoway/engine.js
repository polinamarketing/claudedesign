/* (k)noway motion engine
   ------------------------------------------------------------------
   Shared by every animation page. It holds:
   - the logo glyphs (logo-data.js, generated from logo.svg)
   - layout: places the glyphs for a given state and centres the composition
   - renderers fed by one state object:
       live preview = SVG glyphs + a canvas layer for the switch
       export       = one canvas (same drawing code for the switch)
   - two switch designs: 'lever' (mechanical) and 'glass' (glass pill)
   - sound design: a score of timed, synthesized sound events rendered to one
     track, used both for live playback and for the MP4's audio
   - MP4 (WebCodecs + vendor/mp4-muxer.js) and GIF (built-in encoder) export
   A page calls Knoway.mount({ duration, layouts, frame, score, ... }) where
   frame(t, L) is a pure function of time, so preview and export match frame for frame.
   ------------------------------------------------------------------ */
(() => {
'use strict';

const LOGO = window.KNOWAY_LOGO;
const MARK = ['p1', 'k', 'p2'], TEXT = ['n', 'o', 'w', 'a', 'y'], ALL = [...MARK, ...TEXT];

/* ---------- maths & colour ---------- */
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
const toHex = c => '#' + c.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => { const A = hexRGB(a), B = hexRGB(b); return toHex(A.map((v, i) => v + (B[i] - v) * t)); };
const rgba = (h, a) => { const [r, g, b] = hexRGB(h); return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a)).toFixed(4)})`; };

/* ---------- looks ---------- */
const PALETTES = {
  brand: { label: 'Logo colours', bg: '#e2f482', ink: '#fe4e97', mark: '#fe4e97', plate: '#d0e266', hole: '#b4c64c', leverOff: '#a3b544', leverOn: '#fe4e97', off: '#fe4e97', on: '#e2f482',
    // glass switch on a light ground: frosted white glass, lime-tinted shadows, no black anywhere
    glass: { body: [0.62, 0.38, 0.52], sheen: 0.55, rim: [0.95, 0.35, 0.85], blend: 'source-over', light: 0.42,
             shade: 'rgba(122,138,38,0.45)', deep: '#7f8f2c', deepMix: 0.18, glowWhite: 0.75, ring: '#ffffff' } },
  dark:  { label: 'Dark', bg: '#111111', ink: '#ffffff', mark: '#e2f482', plate: '#242424', hole: '#0a0a0a', leverOff: '#565656', leverOn: '#e2f482', off: '#fe4e97', on: '#e2f482',
    glass: { body: [0.14, 0.05, 0.08], sheen: 0.20, rim: [0.50, 0.06, 0.22], blend: 'lighter', light: 0.34,
             shade: 'rgba(0,0,0,0.55)', deep: '#000000', deepMix: 0.3, glowWhite: 0, ring: '#e2f482' } },
};
// Transparent: the dark look with no background, for overlaying on video (PNG sequence export).
PALETTES.clear = { ...PALETTES.dark, label: 'Transparent', bg: null };

const FORMATS = {
  '16x9': { label: '16:9', W: 1920, H: 1080, fit: 0.62 },
  '4x5':  { label: '4:5',  W: 1080, H: 1350, fit: 0.80 },
};

/* Switch geometry, in logo units (the noway x-height is ~68). */
const SW = { plateW: 118, plateH: 46, hole: 12, lever: 62, stem: 15, knob: 22, gap: 46 };            // lever
const GLASS = { w: 158, h: 64, knob: 24, gap: 50 };                                                  // glass pill
const geomOf = type => type === 'glass' ? { w: GLASS.w, gap: GLASS.gap } : { w: SW.plateW, gap: SW.gap };

/* ---------- switch drawing (canvas, world units; px = device px per world unit) ---------- */
function pill(ctx, w, h) { ctx.beginPath(); ctx.roundRect(-w / 2, -h / 2, w, h, h / 2); }

function drawLever(ctx, w, P) {
  const lever = mix(P.leverOff, P.leverOn, w.on);
  ctx.translate(0, -SW.plateH / 2 + w.recoil);
  ctx.fillStyle = P.plate; pill(ctx, SW.plateW, SW.plateH); ctx.fill();
  ctx.fillStyle = P.hole; ctx.beginPath(); ctx.arc(0, 0, SW.hole, 0, 7); ctx.fill();
  ctx.rotate(w.angle * Math.PI / 180);
  ctx.strokeStyle = lever; ctx.lineWidth = SW.stem; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -SW.lever); ctx.stroke();
  ctx.fillStyle = lever; ctx.beginPath(); ctx.arc(0, -SW.lever, SW.knob, 0, 7); ctx.fill();
}

/* Glass pill. w.pos: knob 0 (OFF, left) → 1 (ON, right); w.on: colour 0 pink → 1 lime;
   w.pulse: 0..1 light pulse after landing; w.stretch: knob elongation while moving. */
function glassColour(P, e) {
  // pink → lime through a brief white-hot flash, never through a muddy orange midpoint
  return mix(mix(P.off, P.on, e), '#ffffff', 0.5 * Math.sin(Math.PI * e));
}
function drawGlass(ctx, w, P, px) {
  const { w: W, h: H, knob: R } = GLASS, travel = W / 2 - H / 2;
  const col = glassColour(P, w.on), other = w.on < 0.5 ? P.on : P.off;
  const kx = -travel + 2 * travel * w.pos, pulse = w.pulse || 0, pp = w.pulseP || 0, G = P.glass;
  const glow = mix(col, '#ffffff', G.glowWhite * w.on);   // on a lime ground a lime glow would vanish: it turns white
  ctx.translate(0, -34);   // centred on the x-height band of noway

  // 1. soft coloured glow around the glass
  ctx.save();
  ctx.shadowColor = rgba(glow, 0.38 + 0.3 * pulse); ctx.shadowBlur = (30 + 26 * pulse) * px;
  ctx.fillStyle = rgba(glow, 0.07); pill(ctx, W, H); ctx.fill();
  ctx.restore();

  // 2. glass body: translucent, lighter at the top
  let g = ctx.createLinearGradient(0, -H / 2, 0, H / 2);
  g.addColorStop(0, rgba('#ffffff', G.body[0])); g.addColorStop(0.55, rgba('#ffffff', G.body[1])); g.addColorStop(1, rgba('#ffffff', G.body[2]));
  ctx.fillStyle = g; pill(ctx, W, H); ctx.fill();

  // 3. light inside the glass: the active colour pools around the knob, the other colour waits at the far end
  ctx.save(); pill(ctx, W, H); ctx.clip();
  ctx.globalCompositeOperation = G.blend;   // on dark: additive, so overlapping light brightens instead of muddying
  g = ctx.createRadialGradient(kx, 0, 0, kx, 0, W * 0.42);
  g.addColorStop(0, rgba(col, G.light + 0.2 * pulse)); g.addColorStop(0.6, rgba(col, 0.08)); g.addColorStop(1, rgba(col, 0));
  ctx.fillStyle = g; ctx.fillRect(-W, -H, 2 * W, 2 * H);
  const fx = w.pos < 0.5 ? travel : -travel;
  g = ctx.createRadialGradient(fx, 0, 0, fx, 0, H * 0.5);
  g.addColorStop(0, rgba(other, 0.14 * Math.abs(1 - 2 * w.on))); g.addColorStop(1, rgba(other, 0));
  ctx.fillStyle = g; ctx.fillRect(-W, -H, 2 * W, 2 * H);
  ctx.globalCompositeOperation = 'source-over';
  // top sheen
  g = ctx.createLinearGradient(0, -H / 2, 0, 0);
  g.addColorStop(0, rgba('#ffffff', G.sheen)); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; pill(ctx, W - 10, H - 10); ctx.fill();
  ctx.restore();

  // 4. rim light
  g = ctx.createLinearGradient(0, -H / 2, 0, H / 2);
  g.addColorStop(0, rgba('#ffffff', G.rim[0])); g.addColorStop(0.5, rgba('#ffffff', G.rim[1])); g.addColorStop(1, rgba('#ffffff', G.rim[2]));
  ctx.strokeStyle = g; ctx.lineWidth = 1.6; pill(ctx, W - 1.6, H - 1.6); ctx.stroke();

  // 5. pulse ring
  if (pp > 0 && pp < 1) {
    ctx.strokeStyle = rgba(G.ring, 0.7 * (1 - pp)); ctx.lineWidth = 2.2 * (1 - pp) + 0.6;
    ctx.beginPath(); ctx.arc(kx, 0, R + 4 + 30 * pp, 0, 7); ctx.stroke();
  }

  // 6. knob: contact shadow, glow, glossy body, specular
  const sx = 1 + (w.stretch || 0), sy = 1 - 0.5 * (w.stretch || 0);
  ctx.save(); ctx.translate(kx, 0); ctx.scale(sx, sy);
  ctx.save();
  ctx.shadowColor = G.shade; ctx.shadowBlur = 10 * px; ctx.shadowOffsetY = 5 * px;
  ctx.fillStyle = G.deep; ctx.beginPath(); ctx.arc(0, 0, R - 1, 0, 7); ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.shadowColor = rgba(glow, 0.75 + 0.25 * pulse); ctx.shadowBlur = (18 + 18 * pulse) * px;
  ctx.fillStyle = col; ctx.beginPath(); ctx.arc(0, 0, R, 0, 7); ctx.fill();
  ctx.restore();
  g = ctx.createRadialGradient(-R * 0.35, -R * 0.45, R * 0.05, 0, 0, R * 1.05);
  g.addColorStop(0, mix(col, '#ffffff', 0.6)); g.addColorStop(0.45, col); g.addColorStop(1, mix(col, G.deep, G.deepMix));
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, R, 0, 7); ctx.fill();
  g = ctx.createRadialGradient(-R * 0.3, -R * 0.5, 0, -R * 0.3, -R * 0.5, R * 0.5);
  g.addColorStop(0, 'rgba(255,255,255,0.75)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(-R * 0.3, -R * 0.48, R * 0.42, R * 0.26, -0.35, 0, 7); ctx.fill();
  ctx.restore();
}

/* ---------- sound design: a score of synthesized events → one mono track ---------- */
function rng(seed) { let s = seed >>> 0 || 1; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2147483648 - 1; }
const SYNTH = {
  /* mechanical switch: snap + ring + body + latch */
  click(sr, { gain = 1 }) {
    const n = Math.round(sr * 0.12), out = new Float32Array(n), r = rng(7);
    let prev = 0, hp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, z = r(); hp = 0.86 * (hp + z - prev); prev = z;
      const t2 = t - 0.017;
      out[i] = gain * (hp * Math.exp(-t / 0.0035) * 0.55 + Math.sin(2 * Math.PI * 1900 * t) * Math.exp(-t / 0.010) * 0.18
        + Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t / 0.028) * 0.34 + (t2 > 0 ? hp * Math.exp(-t2 / 0.0025) * 0.22 : 0));
    }
    return out;
  },
  /* glass switch: soft tick + a glassy tone that drops a little in pitch */
  glass(sr, { gain = 1 }) {
    const n = Math.round(sr * 0.35), out = new Float32Array(n), r = rng(11);
    let prev = 0, hp = 0, ph1 = 0, ph2 = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, z = r(); hp = 0.9 * (hp + z - prev); prev = z;
      ph1 += 2 * Math.PI * (1320 + 260 * Math.exp(-t / 0.02)) / sr; ph2 += 2 * Math.PI * 2640 / sr;
      out[i] = gain * (hp * Math.exp(-t / 0.002) * 0.35 + Math.sin(ph1) * Math.exp(-t / 0.09) * 0.22
        + Math.sin(ph2) * Math.exp(-t / 0.05) * 0.06 + Math.sin(2 * Math.PI * 160 * t) * Math.exp(-t / 0.03) * 0.2);
    }
    return out;
  },
  /* letter landing: tiny, dry tick */
  tick(sr, { gain = 0.3, tone = 2600, seed = 3 }) {
    const n = Math.round(sr * 0.05), out = new Float32Array(n), r = rng(seed);
    let prev = 0, hp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, z = r(); hp = 0.8 * (hp + z - prev); prev = z;
      out[i] = gain * (hp * Math.exp(-t / 0.0018) * 0.8 + Math.sin(2 * Math.PI * tone * t) * Math.exp(-t / 0.006) * 0.4);
    }
    return out;
  },
  /* soft appearance: low rounded pop */
  pop(sr, { gain = 0.35, f0 = 420, f1 = 220 }) {
    const n = Math.round(sr * 0.18), out = new Float32Array(n);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr; ph += 2 * Math.PI * (f1 + (f0 - f1) * Math.exp(-t / 0.03)) / sr;
      out[i] = gain * Math.sin(ph) * Math.min(1, t / 0.003) * Math.exp(-t / 0.05);
    }
    return out;
  },
  /* movement: band-passed noise whose centre sweeps from f0 to f1 */
  whoosh(sr, { dur = 0.4, gain = 0.25, f0 = 500, f1 = 2500, q = 1.4, seed = 5 }) {
    const n = Math.round(sr * dur), out = new Float32Array(n), r = rng(seed);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < n; i++) {
      const p = i / n, f = f0 * Math.pow(f1 / f0, p);
      const w0 = 2 * Math.PI * f / sr, al = Math.sin(w0) / (2 * q), a0 = 1 + al;
      const b0 = al / a0, b2 = -al / a0, a1 = -2 * Math.cos(w0) / a0, a2 = (1 - al) / a0;
      const x = r(), y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      out[i] = gain * y * Math.pow(Math.sin(Math.PI * Math.pow(p, 0.75)), 2);
    }
    return out;
  },
  /* tension: very quiet low friction that builds */
  creak(sr, { dur = 0.45, gain = 0.12 }) {
    const n = Math.round(sr * dur), out = new Float32Array(n), r = rng(9);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const p = i / n; lp += 0.04 * (r() - lp);
      const grain = Math.sin(2 * Math.PI * (90 + 40 * p) * i / sr) > 0.6 ? 1 : 0.3;
      out[i] = gain * lp * 6 * grain * p * p;
    }
    return out;
  },
  /* resolve: airy two-note chime under the final lockup */
  chime(sr, { gain = 0.16, notes = [659.25, 987.77], decay = 0.55, dur = 0.9 }) {
    const n = Math.round(sr * dur), out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / sr, env = Math.min(1, t / 0.006) * Math.exp(-t / decay);
      let v = 0;
      notes.forEach((f, j) => { v += Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(2 * Math.PI * f * 2.01 * t) * Math.exp(-t / 0.15); });
      out[i] = gain * env * v / notes.length;
    }
    return out;
  },
  /* light pulse: a high, quick shimmer */
  shimmer(sr, { gain = 0.07, f = 3520, dur = 0.4 }) {
    const n = Math.round(sr * dur), out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / sr, env = Math.min(1, t / 0.01) * Math.exp(-t / 0.12);
      out[i] = gain * env * (Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(2 * Math.PI * f * 1.5 * t));
    }
    return out;
  },
};
function renderScore(score, sr, D) {
  const out = new Float32Array(Math.ceil(sr * D));
  for (const ev of score) {
    const s = SYNTH[ev.type](sr, ev), o = Math.round(ev.at * sr);
    for (let i = 0; i < s.length && o + i < out.length; i++) if (o + i >= 0) out[o + i] += s[i];
  }
  const fade = Math.round(sr * 0.05);   // no click at the loop point
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.tanh(out[i] * 1.1);
    if (i > out.length - fade) out[i] *= (out.length - i) / fade;
  }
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
.stage{aspect-ratio:var(--ar);position:relative}
.stage svg,.stage canvas{display:block;width:100%;height:100%}
.stage canvas{position:absolute;inset:0;pointer-events:none}
.stage svg.measure{visibility:hidden}
.stage.checker{background:repeating-conic-gradient(#2a2a2a 0 25%,#1c1c1c 0 50%) 0 0/24px 24px}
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
  const pals = cfg.palettes || Object.keys(PALETTES), fmts = cfg.formats || Object.keys(FORMATS);
  const st = { fmt: cfg.format || fmts[0], pal: cfg.palette || pals[0] };
  const hasSound = !!(cfg.score && cfg.score.length);
  const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
  const app = document.getElementById('app');
  app.innerHTML = `
  <div class="stage"><svg id="kv" role="img" aria-label="${cfg.label}"${cfg.draw ? ' class="measure"' : ''}></svg>${cfg.toggle || cfg.draw ? '<canvas id="ov" aria-hidden="true"></canvas>' : ''}</div>
  <div class="bar">
    <button id="play" class="icon" aria-label="Pause" title="Play / pause (Space)"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path id="playIcon" fill="currentColor" d="${PAUSE}"/></svg></button>
    <button id="replay" title="Replay (R)">Replay</button>
    <div class="scrub"><input id="scrub" type="range" min="0" step="0.001" aria-label="Timeline"><span id="time" class="time"></span></div>
    <label class="chk"><input id="loop" type="checkbox" checked> Loop</label>
    ${hasSound ? '<button id="sound" aria-pressed="true" title="Sound (M)">Sound on</button>' : ''}
    ${fmts.length > 1 ? `<div class="seg" role="group" aria-label="Format">${fmts.map(k => `<button data-fmt="${k}" aria-pressed="${k === st.fmt}">${FORMATS[k].label}</button>`).join('')}</div>` : ''}
    ${pals.length > 1 ? `<div class="seg" role="group" aria-label="Colours">${pals.map(k => `<button data-pal="${k}" aria-pressed="${k === st.pal}">${PALETTES[k].label}</button>`).join('')}</div>` : ''}
    <div class="exp"><button id="mp4" class="go">Export MP4</button><button id="gif">Export GIF</button><button id="png" class="go" hidden>Export PNG sequence</button></div>
    <div id="status" class="status" aria-live="polite"></div>
  </div>`;
  const $ = id => document.getElementById(id);
  const svg = $('kv'), ov = $('ov'), octx = ov && ov.getContext('2d');

  /* --- scene graph: one persistent SVG node per glyph --- */
  const bg = document.createElementNS(NS, 'rect');
  const world = document.createElementNS(NS, 'g');
  svg.append(bg, world);
  // The mark sits in its own group so a page can mask it (state.markClip = world x of the left edge).
  world.innerHTML = '<clipPath id="kv-mark-clip" clipPathUnits="userSpaceOnUse"><rect x="-1e5" y="-1e5" width="2e5" height="2e5"/></clipPath>';
  const clipRect = world.firstChild.firstChild;
  const markG = document.createElementNS(NS, 'g');
  markG.setAttribute('clip-path', 'url(#kv-mark-clip)');
  world.appendChild(markG);
  const nodes = {}, paths = {};
  for (const id of ALL) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', LOGO[id].d);
    p.setAttribute('transform', `translate(${LOGO[id].ox} ${LOGO[id].oy})`);
    (MARK.includes(id) ? markG : world).appendChild(p);
    nodes[id] = p; paths[id] = new Path2D(LOGO[id].d);
  }

  /* --- measure ink boxes (abs logo units) --- */
  svg.setAttribute('viewBox', '0 0 810 1012');
  const BB = {};
  for (const id of ALL) {
    const b = nodes[id].getBBox(), o = LOGO[id];
    BB[id] = { l: o.ox + b.x, r: o.ox + b.x + b.width, t: o.oy + b.y, b: o.oy + b.y + b.height };
  }
  const baseline = LOGO.n.oy;
  const CY = (Math.min(...ALL.map(i => BB[i].t)) + Math.max(...ALL.map(i => BB[i].b))) / 2;
  const geom = geomOf(cfg.toggle);

  /* --- layouts: world x of each glyph origin (+ switch centre), composition centred on x = 0 --- */
  function layout({ ids, gap = 0, sw = false }) {
    const dx = {};
    for (const id of ALL) dx[id] = gap && ['w', 'a', 'y'].includes(id) ? gap : 0;
    let L = Math.min(...ids.map(i => BB[i].l + dx[i])), R = Math.max(...ids.map(i => BB[i].r + dx[i]));
    let swx = null;
    if (sw) { swx = L - geom.gap - geom.w / 2; L = swx - geom.w / 2; }
    const shift = -(L + R) / 2, x = {};
    for (const id of ALL) x[id] = LOGO[id].ox + dx[id] + shift;
    return { x, sw: swx == null ? null : swx + shift, width: R - L };
  }
  const L = Object.fromEntries(Object.entries(cfg.layouts).map(([k, v]) => [k, layout(v)]));
  const maxW = Math.max(...Object.values(L).map(l => l.width));
  const scaleFor = f => f.fit * f.W / maxW;

  /* --- drawing --- */
  // Custom-draw pages (cfg.draw) render the whole frame themselves on canvas, with this kit.
  const kit = { LOGO, paths, BB, CY, L, MARK, TEXT, ALL, palette: () => PALETTES[st.pal], mix, rgba };
  const colourOf = id => PALETTES[st.pal][MARK.includes(id) ? 'mark' : 'ink'];
  function toWorld(ctx, f, s) {
    ctx.translate(f.W / 2, f.H / 2); ctx.scale(scaleFor(f) * s.scale, scaleFor(f) * s.scale); ctx.translate(0, -CY);
  }
  function drawSwitch(ctx, s, px) {
    if (!cfg.toggle || !s.sw) return;
    ctx.save();
    ctx.globalAlpha = (s.sw.alpha ?? 1) * s.alpha;
    ctx.translate(s.sw.x, baseline);
    if (cfg.toggle === 'glass') drawGlass(ctx, s.sw, PALETTES[st.pal], px); else drawLever(ctx, s.sw, PALETTES[st.pal]);
    ctx.restore();
  }
  function renderPreview(s) {
    const f = FORMATS[st.fmt];
    if (cfg.draw) {
      const r = ov.getBoundingClientRect(), d = devicePixelRatio || 1;
      const w = Math.round(r.width * d), h = Math.round(r.height * d);
      if (ov.width !== w || ov.height !== h) { ov.width = w; ov.height = h; }
      cfg.draw(octx, s, f, kit, w / f.W);
      return;
    }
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
    if (octx) {
      const r = ov.getBoundingClientRect(), d = devicePixelRatio || 1;
      const w = Math.round(r.width * d), h = Math.round(r.height * d);
      if (ov.width !== w || ov.height !== h) { ov.width = w; ov.height = h; }
      const k = w / f.W;
      octx.setTransform(1, 0, 0, 1, 0, 0); octx.clearRect(0, 0, w, h);
      octx.setTransform(k, 0, 0, k, 0, 0); toWorld(octx, f, s);
      drawSwitch(octx, s, k * scaleFor(f) * s.scale);
    }
  }
  function drawCanvas(ctx, s, f = FORMATS[st.fmt], k = 1) {
    if (cfg.draw) { cfg.draw(ctx, s, f, kit, k); return; }
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.globalAlpha = 1;
    if (PALETTES[st.pal].bg) { ctx.fillStyle = PALETTES[st.pal].bg; ctx.fillRect(0, 0, f.W, f.H); }
    else ctx.clearRect(0, 0, f.W, f.H);
    toWorld(ctx, f, s);
    for (const id of ALL) {
      const g = s.glyphs[id]; if (!g || g.alpha <= 0) continue;
      ctx.globalAlpha = g.alpha * s.alpha; ctx.fillStyle = colourOf(id);
      ctx.save();
      if (s.markClip != null && MARK.includes(id)) { ctx.beginPath(); ctx.rect(s.markClip, -1e5, 2e5, 2e5); ctx.clip(); }
      ctx.translate(g.x, LOGO[id].oy); ctx.fill(paths[id]); ctx.restore();
    }
    ctx.globalAlpha = 1;
    drawSwitch(ctx, s, k * scaleFor(f) * s.scale);
    ctx.globalAlpha = 1;
  }
  const stateAt = t => cfg.frame(Math.min(cfg.duration, Math.max(0, t)), L);

  function applyLook() {
    const f = FORMATS[st.fmt];
    svg.setAttribute('viewBox', `0 0 ${f.W} ${f.H}`);
    bg.setAttribute('width', f.W); bg.setAttribute('height', f.H);
    bg.setAttribute('fill', PALETTES[st.pal].bg || 'none');
    app.querySelector('.stage').classList.toggle('checker', !PALETTES[st.pal].bg);
    document.documentElement.style.setProperty('--ar', f.W / f.H);
    // transparent frames can't go into MP4 or GIF: offer the PNG sequence instead
    const clear = !PALETTES[st.pal].bg;
    $('mp4').hidden = clear; $('gif').hidden = clear; $('png').hidden = !clear;
  }
  applyLook();

  /* --- sound: the whole score is rendered once, then played from the playhead --- */
  const D = cfg.duration;
  const FPS = cfg.fps || 60, GIF_FPS = FPS < 30 ? 25 : 50;   // GIF delays are whole hundredths of a second
  let actx = null, track = null, voice = null, soundOn = hasSound;
  function ensureAudio() {
    if (actx || !hasSound) return;
    try {
      actx = new AudioContext();
      const pcm = renderScore(cfg.score, actx.sampleRate, D);
      track = actx.createBuffer(1, pcm.length, actx.sampleRate); track.copyToChannel(pcm, 0);
    } catch { actx = null; }
  }
  function stopAudio() { if (voice) { try { voice.stop(); } catch {} voice = null; } }
  function startAudio(from) {
    stopAudio();
    if (!soundOn || !actx || !track || from >= D - 0.02) return;
    if (actx.state === 'suspended') actx.resume().catch(() => {});
    voice = actx.createBufferSource(); voice.buffer = track; voice.connect(actx.destination);
    voice.start(0, Math.max(0, from));
  }
  addEventListener('pointerdown', ensureAudio, { capture: true });
  addEventListener('keydown', ensureAudio, { capture: true });

  /* --- playback --- */
  const scrub = $('scrub'), loopEl = $('loop'), statusEl = $('status');
  scrub.max = D;
  let t = 0, playing = false, last = null;
  const say = h => { statusEl.innerHTML = h; };
  function setPlaying(p) {
    playing = p; last = null;
    $('play').setAttribute('aria-label', p ? 'Pause' : 'Play');
    $('playIcon').setAttribute('d', p ? PAUSE : PLAY);
    if (p) startAudio(t); else stopAudio();
  }
  function tick(now) {
    if (playing) {
      if (last != null) t += (now - last) / 1000;
      last = now;
      if (t >= D) {
        if (loopEl.checked) { t -= D; startAudio(t); }
        else { t = D; setPlaying(false); }
      }
    }
    renderPreview(stateAt(t));
    scrub.value = t;
    $('time').textContent = `${t.toFixed(2)} / ${D.toFixed(2)}s`;
    requestAnimationFrame(tick);
  }
  $('play').onclick = () => { if (!playing && t >= D - 1e-3) t = 0; setPlaying(!playing); };
  $('replay').onclick = () => { t = 0; setPlaying(true); };
  scrub.oninput = () => { setPlaying(false); t = +scrub.value; };
  const toggleSound = () => {
    const b = $('sound'); if (!b) return;
    soundOn = !soundOn;
    b.setAttribute('aria-pressed', soundOn); b.textContent = soundOn ? 'Sound on' : 'Sound off';
    if (soundOn && playing) startAudio(t); else stopAudio();
  };
  if ($('sound')) $('sound').onclick = toggleSound;
  app.querySelectorAll('[data-fmt]').forEach(b => b.onclick = () => {
    st.fmt = b.dataset.fmt;
    app.querySelectorAll('[data-fmt]').forEach(x => x.setAttribute('aria-pressed', x === b));
    applyLook();
  });
  app.querySelectorAll('[data-pal]').forEach(b => b.onclick = () => {
    st.pal = b.dataset.pal;
    app.querySelectorAll('[data-pal]').forEach(x => x.setAttribute('aria-pressed', x === b));
    applyLook();
  });
  addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') return;
    if (e.code === 'Space') { e.preventDefault(); $('play').click(); }
    else if (e.key === 'r' || e.key === 'R') $('replay').click();
    else if (e.key === 'm' || e.key === 'M') toggleSound();
    else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      setPlaying(false); t = Math.min(D, Math.max(0, t + (e.key === "ArrowRight" ? 1 : -1) / FPS));
    }
  });

  /* --- MP4 export: every frame rendered exactly; the score becomes the audio track --- */
  async function makeMP4(onProgress = () => {}) {
    const f = FORMATS[st.fmt], fps = FPS, n = Math.round(D * fps);
    const cv = document.createElement('canvas'); cv.width = f.W; cv.height = f.H;
    const ctx = cv.getContext('2d');
    let vcodec = null;
    if ('VideoEncoder' in window) for (const c of ['avc1.640033', 'avc1.4d0033', 'avc1.42003e']) {
      try { if ((await VideoEncoder.isConfigSupported({ codec: c, width: f.W, height: f.H, bitrate: 16e6, framerate: fps })).supported) { vcodec = c; break; } } catch {}
    }
    if (!vcodec) return recordFallback(cv, ctx, f, onProgress);
    if (!window.Mp4Muxer) await loadScript(new URL('vendor/mp4-muxer.js', document.baseURI).href);

    let audio = null;
    if (hasSound && 'AudioEncoder' in window) {
      for (const [codec, mux] of [['mp4a.40.2', 'aac'], ['opus', 'opus']]) {
        try { if ((await AudioEncoder.isConfigSupported({ codec, sampleRate: 48000, numberOfChannels: 1, bitrate: 160000 })).supported) { audio = { codec, mux }; break; } } catch {}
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
      aenc.configure({ codec: audio.codec, sampleRate: 48000, numberOfChannels: 1, bitrate: 160000 });
      const pcm = renderScore(cfg.score, 48000, D);
      for (let o = 0; o < pcm.length; o += 4800) {
        const part = pcm.slice(o, o + 4800);
        const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: part.length, numberOfChannels: 1, timestamp: Math.round(o / 48000 * 1e6), data: part });
        aenc.encode(ad); ad.close();
      }
      await aenc.flush();
    }
    if (failure) throw failure;
    muxer.finalize();
    return { blob: new Blob([target.buffer], { type: 'video/mp4' }), ext: 'mp4', note: hasSound && !audio ? ' (silent: this browser cannot encode audio)' : '' };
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

  /* --- GIF export: 256-colour palette learnt from the animation's own frames --- */
  async function gifPalette(ctx, w, h, k, f) {
    // Sample a handful of frames, bucket colours (5 bits/channel), keep the most frequent 256.
    const counts = new Map();
    for (const tt of [0.3, 0.6, 0.9, 1.0, 1.05, 1.1, 1.2, 1.4, 1.7, 2.2].map(x => x * D / 2.5)) {
      drawCanvas(ctx, stateAt(tt), f, k);
      const px = ctx.getImageData(0, 0, w, h).data;
      for (let q = 0; q < px.length; q += 4) { const key = ((px[q] >> 3) << 10) | ((px[q + 1] >> 3) << 5) | (px[q + 2] >> 3); counts.set(key, (counts.get(key) || 0) + 1); }
      await sleep(0);
    }
    const P = PALETTES[st.pal], must = [P.bg, P.ink, P.mark, P.off, P.on].map(hexRGB);
    const pal = must.slice();
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([key]) => [((key >> 10) & 31) * 8 + 4, ((key >> 5) & 31) * 8 + 4, (key & 31) * 8 + 4]);
    for (const c of ranked) {
      if (pal.length >= 256) break;
      if (!pal.some(p => Math.abs(p[0] - c[0]) + Math.abs(p[1] - c[1]) + Math.abs(p[2] - c[2]) < 12)) pal.push(c);
    }
    while (pal.length < 256) pal.push([0, 0, 0]);
    const lut = new Uint8Array(32768);
    for (let r = 0; r < 32; r++) for (let g = 0; g < 32; g++) for (let b = 0; b < 32; b++) {
      const R = r * 8 + 4, G = g * 8 + 4, B = b * 8 + 4;
      let best = 0, bd = Infinity;
      for (let i = 0; i < 256; i++) { const p = pal[i], d = (p[0] - R) ** 2 + (p[1] - G) ** 2 + (p[2] - B) ** 2; if (d < bd) { bd = d; best = i; } }
      lut[(r << 10) | (g << 5) | b] = best;
    }
    return { pal, lut };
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
    const f = FORMATS[st.fmt], k = 0.5, w = Math.round(f.W * k), h = Math.round(f.H * k), fps = GIF_FPS, delay = 100 / GIF_FPS;
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    const { pal, lut } = await gifPalette(ctx, w, h, k, f), n = Math.round(D * fps);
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

  /* --- PNG sequence (transparent) in a ZIP, with the sound as WAV --- */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = d => { let c = 0xFFFFFFFF; for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  function zipStore(files) {          // uncompressed ZIP: PNG and WAV gain little from deflate
    const parts = [], central = [];
    let offset = 0;
    const enc = new TextEncoder();
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(10, 0, true); h.setUint16(12, 33, true);
      h.setUint32(14, crc, true); h.setUint32(18, size, true); h.setUint32(22, size, true); h.setUint16(26, name.length, true);
      parts.push(new Uint8Array(h.buffer), name, f.data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(14, 33, true);
      c.setUint32(16, crc, true); c.setUint32(20, size, true); c.setUint32(24, size, true); c.setUint16(28, name.length, true);
      c.setUint32(42, offset, true);
      central.push(new Uint8Array(c.buffer), name);
      offset += 30 + name.length + size;
    }
    const cdSize = central.reduce((n, p) => n + p.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, cdSize, true); e.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
  }
  function wav(pcm, sr) {
    const b = new DataView(new ArrayBuffer(44 + pcm.length * 2));
    const str = (o, s) => [...s].forEach((ch, i) => b.setUint8(o + i, ch.charCodeAt(0)));
    str(0, 'RIFF'); b.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, sr, true);
    b.setUint32(28, sr * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); str(36, 'data'); b.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 32767, true);
    return new Uint8Array(b.buffer);
  }
  async function makePNGs(onProgress = () => {}) {
    const f = FORMATS[st.fmt], fps = FPS, n = Math.round(D * fps);
    const cv = document.createElement('canvas'); cv.width = f.W; cv.height = f.H;
    const ctx = cv.getContext('2d'), files = [];
    for (let i = 0; i < n; i++) {
      drawCanvas(ctx, stateAt(i / fps), f);
      const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
      files.push({ name: `${cfg.fileBase}_${String(i).padStart(4, '0')}.png`, data: new Uint8Array(await blob.arrayBuffer()) });
      if (i % 4 === 0) onProgress(i / n);
    }
    if (hasSound) files.push({ name: `${cfg.fileBase}_sound.wav`, data: wav(renderScore(cfg.score, 48000, D), 48000) });
    files.push({ name: 'README.txt', data: new TextEncoder().encode(
      `${n} transparent PNG frames, ${f.W}x${f.H}, ${fps} fps (${D} s).\r\n` +
      `Import as an image sequence at ${fps} fps and place it above your footage.\r\n` +
      (hasSound ? `The sound is in ${cfg.fileBase}_sound.wav: line it up with frame 0000.\r\n` : '')) });
    return { blob: zipStore(files), ext: 'zip', note: '' };
  }

  async function runExport(kind) {
    const btns = [$('mp4'), $('gif'), $('png')];
    btns.forEach(b => b.disabled = true);
    try {
      const label = { gif: 'GIF', mp4: 'video', png: 'PNG frames' }[kind];
      const r = await ({ gif: makeGIF, mp4: makeMP4, png: makePNGs })[kind](p => say(`Rendering ${label}… <b>${Math.round(p * 100)}%</b>`));
      const name = `${cfg.fileBase}-${st.fmt}-${st.pal}.${r.ext}`;
      const res = await saveFile(name, r.blob);
      say(res === 'declined' ? 'Export cancelled.' : `Exported <b>${name}</b> (${(r.blob.size / 1048576).toFixed(1)} MB)${r.note}.`);
    } catch (err) {
      say(`Export failed: ${String(err && err.message || err).replace(/[<>&]/g, '')}`);
    } finally { btns.forEach(b => b.disabled = false); }
  }
  $('mp4').onclick = () => runExport('mp4');
  $('gif').onclick = () => runExport('gif');
  $('png').onclick = () => runExport('png');

  say(`Space plays or pauses, R replays, ${hasSound ? 'M mutes, ' : ''}arrow keys step one frame. MP4 is full size at ${FPS} fps${hasSound ? ' with sound' : ''}; GIF is half size at ${GIF_FPS} fps and silent.`);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  t = reduce ? D : 0;
  setPlaying(!reduce);
  requestAnimationFrame(tick);
  window.__knoway = { stateAt, makeMP4, makeGIF, makePNGs, L, BB, LOGO, renderScore: sr => renderScore(cfg.score || [], sr, D), set: o => { Object.assign(st, o); applyLook(); } };
}

/* ---------- the shared type motion: no way → (k)no way → (k)noway ----------
   TL needs kIn, sep, wMove, noShift, aMove, yMove. Options:
   - default: the (k) slides in from the left (travel, logo units) and fades up
   - swX + travel: the (k) rides with a switch at swX and slides out from behind it */
const EASE = { io: bezier(0.75, 0, 0.25, 1), w: bezier(0.80, 0, 0.10, 1) };
const P3 = { p1: 'noShift', k: 'noShift', p2: 'noShift', n: 'noShift', o: 'noShift', w: 'wMove', a: 'aMove', y: 'yMove' };
const K_ORDER = ['p2', 'k', 'p1'];   // the leading piece moves first, so the mark never collides with itself
function wordMotion(t, { s1, s2, f }, TL, o = {}) {
  const e2 = EASE.io(prog(t, TL.kIn)), glyphs = {};
  for (const id of ALL) {
    const e3 = (id === 'w' ? EASE.w : EASE.io)(prog(t, TL[P3[id]]));
    let x, alpha = 1;
    if (MARK.includes(id)) {
      const p = EASE.io(prog(t, [TL.kIn[0] + K_ORDER.indexOf(id) * (o.stagger ?? 0.035), TL.kIn[1]]));
      if (o.swX == null) {
        x = s2.x[id] - (o.travel ?? 160) * (1 - p) + (f.x[id] - s2.x[id]) * e3;
        alpha = Math.min(1, prog(t, [TL.kIn[0] + K_ORDER.indexOf(id) * (o.stagger ?? 0.035), TL.kIn[1]]) / 0.4);
      } else x = o.swX + (s2.x[id] - s2.sw) - o.travel * (1 - p);
    } else {
      x = s1.x[id] + (s2.x[id] - s1.x[id]) * e2 + (f.x[id] - s2.x[id]) * e3;
      if (id === 'a' || id === 'y') x += (o.sep ?? 10) * EASE.io(prog(t, TL.sep)) * (1 - e3);
    }
    glyphs[id] = { x, alpha };
  }
  return glyphs;
}
/* Where a switch sits at time t (it travels with the composition as it recentres). */
const switchX = (t, { s1, s2, f }, TL) =>
  s1.sw + (s2.sw - s1.sw) * EASE.io(prog(t, TL.kIn)) + (f.sw - s2.sw) * EASE.io(prog(t, TL.noShift));

window.Knoway = { mount, bezier, prog, wordMotion, switchX, EASE, MARK, TEXT, ALL, SW, GLASS, geomOf };
})();
