/* SUBSDJ · Wave Editor: draws freehand the frames of the «user» table (it appears in the
   Wavetable selectors). Two to four frames (WE_MIN..WE_MAX): the Morph runs from the first to the
   last through the ones in between. A frame not drawn yet is added by clicking its number — it is
   born as a copy of the last one, to draw a variation instead of starting over — and «−» drops the last.
   The RECIPE is stored (the points, localStorage) and wavetable.js turns it
   into a spectrum + band-limited mips. «Smooth» attenuates high harmonics IN THE
   SPECTRUM and resynthesizes: it smooths the timbre, not just the line. The neighbouring
   frames are painted as ghosts so the morph can be drawn with intent. */
import { part } from '../engine/parts.js';
import { CONTROLS } from './registry.js';
import { WE_P, WE_MIN, WE_MAX, loadUserFrames, saveUserFrames, defaultUserFrames, getWtSet,
         spectrumOf, pointsFromSpectrum, encodeUserFrames, decodeUserFrames } from '../engine/wavetable.js';
import { token, tint } from './theme.js';
import { fitCanvas } from './frame.js';

const SMOOTH = n => 1 / (1 + Math.pow(n / 12, 1.6));   // rolloff per press of «Smooth»

export function initWaveEditor() {
  const cv = document.getElementById('weCanvas');
  if (!cv) return;
  const g = cv.getContext('2d');
  const frames = loadUserFrames() || defaultUserFrames();
  let cur = 0, dragging = false, last = null;

  function draw() {
    const { w, h } = fitCanvas(cv, g, 300, 96);   // design px; backing store at dpr × zoom
    g.clearRect(0, 0, w, h);
    g.strokeStyle = tint('--dim', .25); g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
    const path = (pts, color, width) => {
      g.strokeStyle = color; g.lineWidth = width; g.beginPath();
      for (let i = 0; i < WE_P; i++) {
        const x = i / (WE_P - 1) * w, y = (1 - pts[i]) * h / 2;
        i ? g.lineTo(x, y) : g.moveTo(x, y);
      }
      g.stroke(); g.lineWidth = 1;
    };
    if (frames[cur + 1]) path(frames[cur + 1], tint('--dim', .2), 1);    // the neighbours, as ghosts: the next one fainter
    if (frames[cur - 1]) path(frames[cur - 1], tint('--dim', .4), 1);
    path(frames[cur], token(cur % 2 ? '--accent2' : '--accent'), 2);
  }

  function commit() {
    saveUserFrames(frames);
    try { getWtSet('user'); } catch (e) {}   // prewarms: the next note already reads it
  }
  function paint(e) {
    const r = cv.getBoundingClientRect();
    const i = Math.max(0, Math.min(WE_P - 1, Math.round((e.clientX - r.left) / r.width * (WE_P - 1))));
    const v = Math.max(-1, Math.min(1, 1 - 2 * (e.clientY - r.top) / r.height));
    const pts = frames[cur];
    if (last && Math.abs(i - last.i) > 1) {     // interpolates the stretch skipped by a fast drag
      const d = i > last.i ? 1 : -1;
      for (let k = last.i + d; k !== i; k += d) pts[k] = last.v + (v - last.v) * (k - last.i) / (i - last.i);
    }
    pts[i] = v; last = { i, v };
    draw();
  }
  cv.addEventListener('pointerdown', e => { part().resume(); dragging = true; last = null; cv.setPointerCapture(e.pointerId); paint(e); e.preventDefault(); });
  cv.addEventListener('pointermove', e => { if (dragging) paint(e); });
  const end = e => { if (!dragging) return; dragging = false; last = null; try { cv.releasePointerCapture(e.pointerId); } catch (_) {} commit(); };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);

  // which frame is drawn (editor state, not synth state: outside CONTROLS on purpose) and how many there are
  const seg = document.getElementById('weFrameSel'), del = document.getElementById('weDel');
  const btns = [];
  const paintSeg = () => {
    cur = Math.min(cur, frames.length - 1);
    btns.forEach((b, k) => {
      const has = k < frames.length;
      b.classList.toggle('active', k === cur); b.classList.toggle('empty', !has);
      b.title = has ? 'Frame ' + (k + 1) + (k === 0 ? ': what sounds with Morph at 0' : k === frames.length - 1 ? ': what sounds with Morph at 100 %' : '')
        : 'Add frame ' + (k + 1) + ': a copy of the last one, to draw a variation';
    });
    del.disabled = frames.length <= WE_MIN;
  };
  for (let k = 0; k < WE_MAX; k++) {
    const b = document.createElement('button'); b.textContent = k + 1; seg.appendChild(b); btns.push(b);
    b.addEventListener('click', () => {
      const grew = k >= frames.length;
      while (frames.length <= k) frames.push([...frames[frames.length - 1]]);
      cur = k; last = null;
      if (grew) commit();
      paintSeg(); draw();
    });
  }
  del.addEventListener('click', () => {
    if (frames.length <= WE_MIN) return;
    frames.pop(); commit(); paintSeg(); draw();
  });
  paintSeg();

  const setFrame = fn => { const p = frames[cur]; for (let i = 0; i < WE_P; i++) p[i] = fn(i / WE_P); commit(); draw(); };
  document.getElementById('weSine').addEventListener('click', () => setFrame(t => Math.sin(2 * Math.PI * t)));
  document.getElementById('weSaw').addEventListener('click', () => setFrame(t => 2 * t - 1));
  document.getElementById('weSmooth').addEventListener('click', () => {
    const sp = spectrumOf(frames[cur]);
    for (let n = 1; n <= WE_P >> 1; n++) { sp.sin[n - 1] *= SMOOTH(n); sp.cos[n - 1] *= SMOOTH(n); }
    const pts = pointsFromSpectrum(sp);
    let peak = 0; for (const v of pts) peak = Math.max(peak, Math.abs(v));
    const k = peak > 0.05 ? Math.min(1, 0.95 / peak) : 1;    // restores level without amplifying residue
    for (let i = 0; i < WE_P; i++) frames[cur][i] = pts[i] * k;
    commit(); draw();
  });

  // VIRTUAL control wtUser (no DOM): puts the drawn wave INSIDE the preset.
  // get: only provides the recipe if the preset uses the 'user' table (the other
  // presets don't carry ~2.5 KB of points). set: '' = "I bring no wave,
  // keep the drawn one" (that is what the Reset before each load applies).
  CONTROLS.wtUser = {
    get: () => part().S.wtSet === 'user' || part().S.wtSetB === 'user' ? encodeUserFrames(frames) : '',
    set: v => {
      part().S.wtUser = v;                       // recorded in S (the engine has no case for it: recipe data)
      if (!v) return;
      const fr = decodeUserFrames(v);
      if (!fr) return;
      frames.splice(0, frames.length, ...fr);
      commit(); paintSeg(); draw();
    },
    def: '',
  };

  window.addEventListener('resize', draw);
  draw();
}
