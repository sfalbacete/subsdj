/* SUBSDJ · modulation rings: around a knob, the RANGE its value travels under the modulations,
   and the POINT where it is right now.
   The knob shows the base the hand sets; the ring, what the modulations do with it — the matrix
   slots aimed at it, the LFO bank's Level of that LFO and the filter env's Amount.
   · RANGE (static): answers «does the sweep fit?». The worst case: every source at its extremes at
     once (the sum of the intervals). What falls outside the knob's travel spills into the gap at the
     bottom in the alarm colour, up to 45° per side (how much it overshoots, saturating at 1/6 of
     the travel). Recomputed on 'param-change', with a one-frame debounce like the activity LEDs.
   · LIVE POINT: while a note sounds, a dot runs along the ring with a short trail — the value of
     the LAST note played (in a chord each note has its own: the newest one is the one that
     counts). The same formulas, with each source valued at the instant being heard instead of
     its range: Voice.liveSrc computes it on the main thread from what the voice already knows
     (LFO phases, envelope segments, Steps, the note's S&H…). NOTHING is read from the audio
     graph and nothing is added to it; the frame loop only runs while some ring is drawn and a
     note of the selected part sounds.
   Each source's range: LFOs, Note, S&H and Drift ±1; Steps, the min..max of the lane's pattern;
   the rest (envelopes, velocity, accent, wheel, aftertouch, expression, macros) 0..1. A slot that
   does nothing (deps.slotOn: free, amount 0, a destination that can't move…) adds nothing.
   Left out: keytrack and the pitch env (they depend on the note), Pitch A (its knob, ±50 ct, isn't
   its scale), Pan (no knob); the LFO fade-in is not applied to the live point.
   Amp release, a time read at each note-off, is the one fader with a range: a thin bar beside it.
   CONTRACT WITH THE SKIN, like the knob's: the JS publishes on the .mr element --mlo / --mhi
   (0..1 of the travel, clamped), --mol / --moh (the spill below 0 and above 1, 0..1 of its room),
   --mtl / --mth (the trail) and --mp (the live point, −1/6 … 1+1/6: it can enter the spill);
   classes .live and .over (the point outside the travel). The CSS draws. */
import { part } from '../engine/parts.js';
import { PARAMS, MX_SLOTS, MX_SPAN, logLo } from '../engine/params.js';
import { parseSteps } from '../engine/Steps.js';
import { slotOn } from './deps.js';

// --- interval arithmetic: [lo, hi] --------------------------------------------
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, b) => { const p = [a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]]; return [Math.min(...p), Math.max(...p)]; };
const scale = (a, k) => (k >= 0 ? [a[0] * k, a[1] * k] : [a[1] * k, a[0] * k]);
const pt = v => [v, v];

// --- sources: their RANGE (static) or their VALUE now (live, a point) -----------------------
const BI = [-1, 1], UNI = [0, 1];
function srcRange(S, src) {
  if (/^lfo|^(note|rnd|drift)$/.test(src)) return BI;
  const st = /^st(\d)n?$/.exec(src);
  if (st) { const v = parseSteps(S['st' + st[1] + 'Pat']); return v.length ? [Math.min(...v), Math.max(...v)] : pt(0); }
  return UNI;
}
let live = null;   // {voice, t} while computing the live point
const SRC = (S, src) => (live ? pt(live.voice.liveSrc(src, live.t)) : srcRange(S, src));

// A slot's amount as an interval: its knob plus the slots that modulate it («Amount n»), in the knob's
// units (±1 of the modulator = ±1 of the amount, as Voice._mxSpan scales it); `depth` cuts the cycles.
function amtRange(S, i, depth = 0) {
  let r = pt(S['mx' + i + 'amt'] || 0);
  if (depth > MX_SLOTS) return r;
  for (let j = 1; j <= MX_SLOTS; j++)
    if (j !== i && S['mx' + j + 'dst'] === 'amt' + i && slotOn(S, j))
      r = add(r, mul(amtRange(S, j, depth + 1), SRC(S, S['mx' + j + 'src'])));
  return r;
}
// What the matrix adds to destination d, in its ±1 units (× MX_SPAN = the engine's units)
function mx(S, d) {
  let r = pt(0);
  for (let i = 1; i <= MX_SLOTS; i++)
    if (S['mx' + i + 'dst'] === d && slotOn(S, i)) r = add(r, mul(amtRange(S, i), SRC(S, S['mx' + i + 'src'])));
  return r;
}
// A dedicated route: the LFO bank's Level (±Level around the base) or the filter env's Amount (0..Amount)
const route = (S, src, amount) => (amount ? scale(SRC(S, src), amount) : pt(0));

// --- each control: the interval of its EFFECTIVE value, in the control's own units --------------
const lin = (k, d, span = 1, lfo = null, lvl = null) => S => add(add(pt(S[k]), scale(mx(S, d), span)), lfo ? route(S, lfo, S[lvl] > 0 ? S[lvl] : 0) : pt(0));
const oct = (k, d, span) => S => { const m = scale(mx(S, d), span); return [S[k] * 2 ** m[0], S[k] * 2 ** m[1]]; };
const TARGETS = {
  // cutoff: Hz on the frequency (the bank's LFO, the filter env), cents on the detune (the matrix):
  // f = (cutoff + Hz) · 2^(cents/1200), and the frequency doesn't go below 0
  cutoff: S => {
    const hz = add(route(S, 'lfoCut', S.cutLfoLvl > 0 ? S.cutLfoLvl : 0), route(S, 'env', S.filterEnvAmt || 0));
    const c = scale(mx(S, 'cutoff'), MX_SPAN.cutoff);
    return [Math.max(0, S.cutoff + hz[0]) * 2 ** (c[0] / 1200), Math.max(0, S.cutoff + hz[1]) * 2 ** (c[1] / 1200)];
  },
  reso:        lin('reso', 'reso', MX_SPAN.reso, 'lfoRes', 'resLfoLvl'),
  pulseWidth:  lin('pulseWidth', 'pw', MX_SPAN.pw, 'lfoPwm', 'pwmLfoLvl'),
  freqCents:   lin('freqCents', 'pitch', MX_SPAN.pitch, 'lfoFreq', 'freqLfoLvl'),
  // the tremolo moves the master gain (± Level); the matrix's Amplitude multiplies the voice by 1 ± mod
  amplitude:   S => mul(add(pt(S.amplitude), route(S, 'lfoAmp', S.ampLfoLvl > 0 ? S.ampLfoLvl : 0)), add(pt(1), mx(S, 'amp'))),
  wtPos:       lin('wtPos', 'wt'),
  wtPosB:      lin('wtPosB', 'wtB'),
  vocVowel:    lin('vocVowel', 'vow', 0.5),   // the vowel's control runs −1..1 (knob · 2 − 1): ±1 of the slot = half the travel
  fmIndex:     lin('fmIndex', 'fm', MX_SPAN.fm),
  levelA:      lin('levelA', 'lvlA'),
  levelB:      lin('levelB', 'lvlB'),
  ring:        lin('ring', 'lvlRing'),
  noise:       lin('noise', 'lvlNoise'),     // the colour's make-up gain scales the knob, not the slot: approximate
  filterDrive: lin('filterDrive', 'drive'),
  resMat:      lin('resMat', 'resMat'),
  excPress:    lin('excPress', 'excPress'),
  excSpeed:    lin('excSpeed', 'excSpeed'),
  dist:        lin('dist', 'dist'),
  crushBits:   lin('crushBits', 'bits'),
  crushRate:   lin('crushRate', 'rate'),
  flDelay:     oct('flDelay', 'flanger', MX_SPAN.flanger),   // the comb's position, in octaves of the delay
  r:           oct('r', 'rel', MX_SPAN.rel),                 // Amp release: R · 2^(3 · Σ), read at each note-off
};
for (let i = 1; i <= MX_SLOTS; i++) TARGETS['mx' + i + 'amt'] = S => amtRange(S, i);   // «Amount n»: other slots move this one
const FADERS = { r: 's_r' };   // controls that are a fader, not a knob: the bar goes beside the <input>

// The control's position for a value, NOT clamped (the controls clamp: here what is outside is the point)
function posOf(cfg, v) {
  if (!cfg.log) return (v - cfg.min) / (cfg.max - cfg.min);
  const lo = logLo(cfg);
  return v <= 0 ? -Infinity : Math.log(v / lo) / Math.log(cfg.max / lo);
}
const EPS = 0.002;          // a range narrower than this (of the travel) isn't drawn
const SPILL = 6;            // overshoot → spill: 1/6 of the travel fills its room
const TRAIL_MS = 160;       // how far back the trail reaches
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));

// The time being HEARD: the context's clock minus what is still in the output buffer
function heardTime(ctx) {
  const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
  return ts && ts.contextTime > 0 ? ts.contextTime + (performance.now() - ts.performanceTime) / 1000 : ctx.currentTime;
}
// The last note played that is sounding (held or in its release): the newest start already heard
function lastVoice(e, t) {
  let best = null;
  const see = v => { if (v && !v.disposed && v.t0 <= t && (!best || v.t0 > best.t0)) best = v; };
  if (e.voices) for (const v of e.voices.values()) see(v);
  if (e.tails) for (const v of e.tails) see(v);
  return best;
}

export function initModRings() {
  const rings = [];
  for (const k in TARGETS) {
    if (!PARAMS[k]) continue;
    let host = document.querySelector('.knob[data-knob="' + k + '"]'), fader = false;
    if (!host && FADERS[k]) { const inp = document.getElementById(FADERS[k]); host = inp && inp.closest('.slider'); fader = !!host; }
    if (!host) continue;
    const el = document.createElement('div'); el.className = fader ? 'mr mrb' : 'mr'; el.hidden = true;
    const dot = document.createElement('div'); dot.className = 'mp';
    (fader ? el : host).appendChild(dot);          // the knob's ring is masked: its dot sits beside it, on the same carrier
    if (!fader) dot.hidden = true;
    host.appendChild(el);
    rings.push({ el, dot, fader, host, cfg: PARAMS[k], f: TARGETS[k], on: false, trail: [] });
  }

  // --- the range ---
  let pending = false;
  const refresh = () => {
    pending = false;
    const S = part().S;
    let any = false;
    for (const r of rings) {
      const v = r.f(S), lo = posOf(r.cfg, v[0]), hi = posOf(r.cfg, v[1]);
      r.on = Number.isFinite(hi) && hi - lo > EPS;
      r.el.hidden = !r.on;
      if (!r.on) { stopLive(r); continue; }
      any = true;
      const s = r.el.style;
      s.setProperty('--mlo', clamp(lo).toFixed(4));
      s.setProperty('--mhi', clamp(hi).toFixed(4));
      s.setProperty('--mol', clamp(-lo * SPILL).toFixed(4));
      s.setProperty('--moh', clamp((hi - 1) * SPILL).toFixed(4));
    }
    if (any) loop();
  };
  document.addEventListener('param-change', () => {
    if (!pending) { pending = true; requestAnimationFrame(refresh); }
  });

  // --- the live point ---
  const stopLive = r => {
    if (!r.el.classList.contains('live')) return;
    r.el.classList.remove('live', 'over'); if (!r.fader) r.dot.hidden = true; r.trail.length = 0;
  };
  let running = false;
  const frame = () => {
    const e = part(), S = e.S;
    if (!rings.some(r => r.on)) { running = false; rings.forEach(stopLive); return; }
    const t = e.ctx ? heardTime(e.ctx) : 0, voice = e.ctx ? lastVoice(e, t) : null, now = performance.now();
    const shown = voice ? rings.filter(r => r.on && r.host.offsetParent) : [];   // visible: only asked while a note sounds
    for (const r of rings) if (!shown.includes(r)) stopLive(r);
    if (voice) {
      live = { voice, t };
      try {
        for (const r of shown) {
          const p = posOf(r.cfg, r.f(S)[0]), pc = clamp(Number.isFinite(p) ? p : -1, -1 / SPILL, 1 + 1 / SPILL);
          r.trail.push({ at: now, p: pc });
          while (r.trail.length && now - r.trail[0].at > TRAIL_MS) r.trail.shift();
          let tl = pc, th = pc; for (const x of r.trail) { if (x.p < tl) tl = x.p; if (x.p > th) th = x.p; }
          const s = r.el.style;
          s.setProperty('--mp', pc.toFixed(4));
          s.setProperty('--mtl', clamp(tl).toFixed(4));
          s.setProperty('--mth', clamp(th).toFixed(4));
          if (!r.fader) { r.dot.style.setProperty('--mp', pc.toFixed(4)); r.dot.hidden = false; }
          r.el.classList.add('live');
          const over = pc < 0 || pc > 1;
          r.el.classList.toggle('over', over); r.dot.classList.toggle('over', over);
        }
      } finally { live = null; }
    }
    requestAnimationFrame(frame);
  };
  const loop = () => { if (!running) { running = true; requestAnimationFrame(frame); } };
  refresh();
}
