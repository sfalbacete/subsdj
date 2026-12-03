/* SUBSDJ · wave, octave and stack selectors + segments (voice mode,
   filter envelope…) + wavetable selector. Defaults from PARAMS
   (the HTML marks no .active). A seg can look like a row of buttons, a
   rotary selector (.rot, ui/rotary.js) or a switch with LED (.tog):
   for bindSeg it is all the same, a row of <button data-KEY>. */
import { part } from '../engine/parts.js';
import { PARAMS, LFO_DIVS } from '../engine/params.js';
import { WT_SETS } from '../engine/wavetable.js';
import { CONTROLS, applyTarget, bindSelect } from './registry.js';

// Generic button segment: <button data-KEY="value">. Registers the canonical
// control `name` and applies to the engine target. num: the value is a number
// (octave, stack): it is applied and stored as a number, not as text.
export function bindSeg(segId, key, name, target, num = false) {
  const seg = document.getElementById(segId);
  if (!seg) return;
  const val = b => (num ? +b.dataset[key] : b.dataset[key]);
  const select = b => {
    seg.querySelectorAll('button').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    applyTarget(target, val(b));
  };
  seg.querySelectorAll('button').forEach(b => b.addEventListener('click', () => select(b)));
  CONTROLS[name] = {
    get: () => val(seg.querySelector('button.active')),
    set: v => { const b = seg.querySelector('button[data-' + key + '="' + v + '"]'); if (b) select(b); },
    def: PARAMS[name].def,
    el: seg,
    opts: [...seg.querySelectorAll('button')].map(val),   // zones for midimap
  };
  CONTROLS[name].set(PARAMS[name].def);
}

// LFO waveform button: cycles sin→tri→saw→sqr→S&H→drift on each click
// (S&H = random steps at the LFO's speed; drift = smooth, slow random).
const SHAPES = ['sine', 'triangle', 'sawtooth', 'square', 'sh', 'drift'];
const SHAPE_LABEL = { sine: 'Sin', triangle: 'Tri', sawtooth: 'Saw', square: 'Sqr', sh: 'S&H', drift: 'Drift' };
function bindLfoShapes() {
  document.querySelectorAll('.lfoShape').forEach(btn => {
    const name = btn.dataset.shape;
    if (!PARAMS[name]) return;
    const set = v => {
      if (!SHAPES.includes(v)) v = 'sine';
      btn.dataset.cur = v; btn.textContent = SHAPE_LABEL[v];
      applyTarget(name, v);
    };
    btn.addEventListener('click', () => { part().resume(); set(SHAPES[(SHAPES.indexOf(btn.dataset.cur) + 1) % SHAPES.length]); });
    CONTROLS[name] = { get: () => btn.dataset.cur, set, def: PARAMS[name].def, el: btn, opts: SHAPES };
    set(PARAMS[name].def);
  });
}

// ❄ Freeze of the Room: a performance gesture, not a preset parameter (a frozen
// tail makes no sense saved). Plate only: with the IR the button is dimmed by its
// dependency rule (ui/deps.js), not disabled — a disabled button gets no pointer events and
// could not say what turns it on. Panic/Escape release it (keyboard.panic emits 'freeze-changed').
function bindFreeze() {
  const fz = document.getElementById('freezeBtn');
  if (!fz) return;
  const paint = () => { const s = part().room; fz.classList.toggle('on', !!(s && s.frozen)); };
  fz.addEventListener('click', () => { part().resume(); const s = part().room; if (s) s.setFreeze(!s.frozen); paint(); });
  document.addEventListener('freeze-changed', paint);
  document.addEventListener('param-change', e => { if (e.detail.target === 'reverbType') paint(); });
}

// Osc A Sync (Roadmap 7.0 · 3.2): a button in the module header that
// toggles off / on. It doesn't fold the module (a click on the header would).
// (the Recycler's Hold is the same kind of button: an off / on key, toggled in its module's header)
function bindH2Toggle(id, name = id) {
  const b = document.getElementById(id); if (!b) return;
  const on = () => b.classList.contains('active');
  const set = v => { b.classList.toggle('active', v === 'on'); b.setAttribute('aria-pressed', String(v === 'on')); applyTarget(name, v === 'on' ? 'on' : 'off'); };
  b.addEventListener('click', e => { e.stopPropagation(); part().resume(); set(on() ? 'off' : 'on'); });
  CONTROLS[name] = { get: () => (on() ? 'on' : 'off'), set, def: PARAMS[name].def, el: b, opts: ['off', 'on'] };
  set(PARAMS[name].def);
}
const bindSync = () => { bindH2Toggle('syncA'); bindH2Toggle('recHold'); };

// String's exciter (2026-11-01): a button in the module header that cycles the modes
// (pluck → bow → breath). Off = pluck; the text names the mode when on, and the three mini
// knobs are relabelled for it (Speed is the bow's speed or the jet's length; Noise the scratch or the air).
const EXC_MODES = ['pluck', 'bow', 'breath'];
const EXC_LABELS = {
  bow:    { excPress: ['Pressure', 'Bow pressure: light = thin, around 0.7 hollow, heavy = dark and fat'],
            excSpeed: ['Speed', 'Bow speed = the level of the bowed note (the key velocity scales it)'],
            excNoise: ['Noise', 'Scratch: slow noise on the bow speed, the grain of the hair'] },
  breath: { excPress: ['Breath', 'Breath: little = air, enough = the note, a lot = the octave (overblow)'],
            excSpeed: ['Jet', 'Jet length: short favours the fundamental, long the octave'],
            excNoise: ['Air', 'The air in the breath: white noise with the pressure'] },
};
EXC_LABELS.pluck = EXC_LABELS.bow;
function bindExc() {
  const b = document.getElementById('excModeBtn'); if (!b) return;
  const set = v => {
    if (!EXC_MODES.includes(v)) v = 'pluck';
    b.dataset.cur = v; b.textContent = v === 'pluck' ? 'Bow' : v.charAt(0).toUpperCase() + v.slice(1);
    b.classList.toggle('active', v !== 'pluck'); b.setAttribute('aria-pressed', String(v !== 'pluck'));
    for (const k in EXC_LABELS[v]) { const kn = document.querySelector('.knob[data-knob="' + k + '"]'); if (!kn) continue;
      const lab = kn.parentElement.querySelector('.lab'); if (lab) lab.textContent = EXC_LABELS[v][k][0]; kn.title = EXC_LABELS[v][k][1]; }
    applyTarget('excMode', v);
  };
  b.addEventListener('click', e => { e.stopPropagation(); part().resume(); set(EXC_MODES[(EXC_MODES.indexOf(b.dataset.cur) + 1) % EXC_MODES.length]); });
  CONTROLS.excMode = { get: () => b.dataset.cur, set, def: PARAMS.excMode.def, el: b, opts: EXC_MODES };
  set(PARAMS.excMode.def);
}

export function bindOscControls() {
  bindSync(); bindExc();
  bindSeg('waveA', 'w', 'waveA', 'oscA.wave');
  bindSeg('waveB', 'w', 'waveB', 'oscB.wave');
  bindSeg('modeSel', 'mode', 'mode', 'mode');              // Poly / Mono
  bindSeg('monoTrigSel', 'trig', 'monoTrig', 'monoTrig');  // Trigger in Mono: legato / retrig
  bindSeg('fenvModeSel', 'fenv', 'fenvMode', 'fenvMode');  // filter env: =Amp / Own
  bindSeg('filterSlopeSel', 'slope', 'filterSlope', 'filterSlope');  // 12 / 24 dB per octave
  bindSeg('filterTypeSel', 'ftype', 'filterType', 'filterType');     // LP↔HP / BP / Notch (structure: per note)
  bindSeg('driveCharSel', 'dchar', 'driveChar', 'driveChar');      // drive soft (tanh) / fold (live)
  bindSeg('envmModeSel', 'envm', 'envmMode', 'envmMode');           // Mod Env: normal / loop / trigger (per note)
  bindSeg('dlySyncSel', 'sync', 'dlySync', 'dlySync');     // delay: free / BPM division
  bindSeg('chModeSel', 'chm', 'chMode', 'chMode');         // chorus 2 lines / ensemble 3 phases
  bindSeg('distTypeSel', 'dt', 'distType', 'distType');    // Dist · Flanger: soft / hard / fuzz / rect
  bindSeg('reverbTypeSel', 'rt', 'reverbType', 'reverbType');   // reverb: hall (IR) / plate (Dattorro)
  bindSeg('fm4AlgSel', 'alg', 'fm4Alg', 'fm4Alg');              // FM4: algorithm (who modulates whom)
  bindSeg('uniVoicesSel', 'uv', 'uniVoices', 'uniVoices'); // unison: no. of copies per oscillator
  const ph = document.getElementById('lfoPhaseSel');   // LFOs: phase global / per voice (Weyl) / retrig / once (Roadmap 7.0 · 2.2)
  if (ph) bindSelect(ph, 'lfoPhase', [{ id: 'global', label: 'Global' }, { id: 'voice', label: 'Per voice' }, { id: 'retrig', label: 'Retrig' }, { id: 'once', label: 'Once' }]);
  const divs = [{ id: 'free', label: 'Free' }, ...Object.keys(LFO_DIVS).map(d => ({ id: d, label: d }))];
  document.querySelectorAll('select.lfoSync').forEach(sel => bindSelect(sel, sel.dataset.sync, divs));   // tempo-synced LFO
  bindSeg('shimIntSel', 'shi', 'shimInt', 'shimInt');      // shimmer: pitch shifter interval (a Room key)
  // Recycler: the grains' pitches and the tempo grid (Room keys)
  const rp = document.getElementById('recPitchSel'), rs = document.getElementById('recSyncSel');
  if (rp) bindSelect(rp, 'recPitch', [{ id: 'uni', label: '0' }, { id: 'sub', label: '−12' }, { id: 'oct', label: '+12' }, { id: 'fifth', label: '+7' }, { id: 'high', label: 'Hi' }]);
  if (rs) bindSelect(rs, 'recSync', [{ id: 'free', label: 'Free' }, ...['1/32', '1/16', '1/8', '1/4'].map(d => ({ id: d, label: d }))]);
  bindFreeze();
  bindSeg('arpOctSel', 'aoct', 'arpOct', 'arpOct');        // arpeggiator (its Mode, Direction, Division, Gate and Latch: ui/seqControls.js)
  bindLfoShapes();

  // Wavetable selector (the sets live in engine/wavetable.js)
  const wtSel = document.getElementById('wtSetSel');
  if (wtSel) {
    for (const n of Object.keys(WT_SETS)) wtSel.add(new Option(n.charAt(0).toUpperCase() + n.slice(1), n));   // the label capitalized, the id as it is
    wtSel.addEventListener('change', () => { part().resume(); applyTarget('wtSet', wtSel.value); });
    CONTROLS.wtSet = {
      get: () => wtSel.value,
      set: v => { if ([...wtSel.options].some(o => o.value === v)) wtSel.value = v; applyTarget('wtSet', wtSel.value); },
      def: PARAMS.wtSet.def, el: wtSel, opts: Object.keys(WT_SETS),
    };
    CONTROLS.wtSet.set(PARAMS.wtSet.def);
    // B's table: «= A» (B follows A's table and Morph) or one of its own
    const wtSelB = document.getElementById('wtSetBSel');
    if (wtSelB) bindSelect(wtSelB, 'wtSetB', [{ id: 'same', label: '= A' }, ...Object.keys(WT_SETS).map(n => ({ id: n, label: n.charAt(0).toUpperCase() + n.slice(1) }))]);
  }

  // Octave (oct: transposition −2..+2, in feet: 16' = sub-oscillator) and Stack
  // (octaves: 1-4 octaves upwards inside the oscillator): numeric selectors
  ['A', 'B'].forEach(s => {
    bindSeg('osc' + s + 'Oct', 'oct', 'oct' + s, 'osc' + s + '.oct', true);
    bindSeg('osc' + s + 'Stack', 'stk', 'octaves' + s, 'osc' + s + '.octaves', true);
  });
}
