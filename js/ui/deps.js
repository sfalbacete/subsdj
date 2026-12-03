/* SUBSDJ · dependencies: which part of the instrument DOES NOTHING with the
   current settings — and is switched off (dimmed IN PLACE).
   Each rule is [what, when]: WHAT is a section (by its h2 title:
   'sec:FM'), a registry control (by its key: 'fmRatio') or a CSS
   selector ('#seqCanvas'); WHEN is a function of the state that returns null if
   it is ALIVE or the REASON (short text) if it does nothing. The reason travels in
   data-off: the Output display shows it when touched and it appears in the tooltip.
   OFF IS NOT LOCKED: it is dimmed but can still be touched — to prepare a setting
   before switching on what activates it, as on hardware (the knob turns
   all the same). A control inside a switched-off section is not dimmed twice.
   (Locking was weighed and turned down, 2026-11-01: preparing before switching on
   is how the instrument is played, a wrong rule would make a control unreachable
   instead of just grey, and a hardware knob bound to it would go dead.)
   ENABLERS: each rule also says what turns its target on (its third element); with
   the pointer on a dimmed target, ui/enablers.js shows the reason at once and makes
   those controls pulse — or the tab of the screen they are on.
   The rules come from reading the engine (Voice.js, worklets/pulse-processor.js,
   Room.js, AudioEngine.js); if the engine changes, they change here:
   · A sounds if its level > 0 or Ring > 0; B the same (the Mixer sums
     levelA·A + levelB·B + ring·A×B; the ring needs both oscillators
     even if their levels are at 0). What depends on a WAVE only counts those
     of sounding oscillators.
   · Supersaw ignores Phase (random phases) and the unison (it already is one); Spread only
     widens it; P.Width only moves the Square; Ratio/Index only act on
     Sine; the FM module's Feedback, on Sine (with a modulator) — the FM4 has its own, on op 4.
   · The LFOs always run: Speed and shape matter if their Level > 0 or if the
     matrix uses them RAW. The filter env is also the «Filter env» source.
   · Delay and reverb: with no send (Amount / Mix at 0; in Parts, from no part)
     their times don't sound. The BPM is used by the synced delay, the arpeggiator,
     the sequencers and, with Parts, the conductor. */
import { part, sceneOn, getScene } from '../engine/parts.js';
import { MX_SLOTS, FX_DESTS, FX_SOURCES, MX_SOURCES } from '../engine/params.js';
import { CONTROLS } from './registry.js';

// --- what sounds ---------------------------------------------------------
// a level moved by the matrix also makes its oscillator sound (looked at raw: no dstWhy, which calls here)
const mxRaw = (S, d) => { for (let i = 1; i <= MX_SLOTS; i++) if (S['mx' + i + 'src'] !== 'off' && S['mx' + i + 'amt'] && S['mx' + i + 'dst'] === d) return true; return false; };
const oscOn = (S, o) => S['level' + o] > 0 || S.ring > 0 || mxRaw(S, 'lvl' + o) || mxRaw(S, 'lvlRing');
const waves = S => [oscOn(S, 'A') && S.oscA.wave, oscOn(S, 'B') && S.oscB.wave].filter(Boolean);
const has = (S, w) => waves(S).includes(w);
// Wavetable: B follows A (table, Morph, destination, Wave Sequence) unless it has a table of its own (wtSetB ≠ 'same')
const wtOsc = (S, o) => oscOn(S, o) && S['osc' + o].wave === 'wavetable';
const wtFree = S => !!S.wtSetB && S.wtSetB !== 'same';
const wtA = S => wtOsc(S, 'A') || (wtOsc(S, 'B') && !wtFree(S));   // something reads A's table and Morph
const wtB = S => wtOsc(S, 'B') && wtFree(S);                        // B reads its own
const wtUser = S => (wtA(S) && S.wtSet === 'user') || (wtB(S) && S.wtSetB === 'user');
const B_OWN = 'only B is on Wavetable, with its own table';
const NO_B = 'oscillator B isn\'t sounding on Wavetable';
// Parts: the Room keys (delay, reverb, bpm) belong to everyone — it is enough that ONE part uses them
const anyPart = (S, f) => (sceneOn() ? getScene().parts.some(p => f(p.engine.S)) : f(S));
const conductor = () => (sceneOn() ? getScene().conductor : null);
// the Arpeggiator / Sequencer module's Mode (the same rule as ui/seqControls.js and the engine: the Seq wins)
const asModeOf = S => (S.seqOn === 'on' ? 'seq' : S.arpMode !== 'off' ? 'arp' : 'off');

// --- matrix ----------------------------------------------------------------
// A destination that cannot move with the current settings (null = it can).
const dstWhy = (S, d) =>
  d === 'pw' ? (has(S, 'square') ? null : 'Pulse width: no sounding oscillator is on Square')
  : d === 'wt' ? (!has(S, 'wavetable') ? 'Wavetable: no sounding oscillator is on Wavetable' : wtA(S) ? null : 'Wavetable: ' + B_OWN + ' — use «Wavetable B»')
  : d === 'wtB' ? (!wtOsc(S, 'B') ? 'Wavetable B: ' + NO_B : wtFree(S) ? null : 'Wavetable B: B follows A — pick a table for B in Wavetable')
  : d === 'fm' ? (has(S, 'sine') ? null : 'FM index: only acts on oscillators on Sine')
  : d === 'vow' ? (S.vocAmt > 0 ? null : 'Vowel: the Vocal module\'s Mix is at 0')
  : d === 'drive' ? (S.filterDrive > 0 ? null : 'Drive: the Drive knob is at 0')
  : d === 'pitchA' ? (oscOn(S, 'A') ? null : 'Pitch A: oscillator A isn\'t sounding (Level A and Ring at 0)')
  : d === 'resMat' ? (S.resAmt > 0 ? null : 'Material: the Resonator\'s Mix is at 0')
  : d === 'flanger' ? (S.flAmt > 0 ? null : 'Flanger: its knob is at 0 — the flanger isn\'t in the signal')
  : /^amt\d$/.test(d) ? (S['mx' + d.slice(3) + 'src'] !== 'off' ? null : 'Amount ' + d.slice(3) + ': that slot is free (source «—»)')
  : null;
// another slot feeds this slot's amount: with the knob at 0 it still moves (the modulator sets the depth)
const amtFed = (S, i) => { for (let j = 1; j <= MX_SLOTS; j++) if (j !== i && S['mx' + j + 'src'] !== 'off' && S['mx' + j + 'amt'] && S['mx' + j + 'dst'] === 'amt' + i) return true; return false; };
export const slotOn = (S, i) => S['mx' + i + 'src'] !== 'off' && (!!S['mx' + i + 'amt'] || amtFed(S, i)) && !dstWhy(S, S['mx' + i + 'dst'])
  && !(fxAim(S, S['mx' + i + 'dst']) && !FX_SOURCES.has(S['mx' + i + 'src'])) && !relAmt(S, S['mx' + i + 'dst']);   // a per-note source can't reach the part's insert
const mxFrom = (S, src) => { for (let i = 1; i <= MX_SLOTS; i++) if (S['mx' + i + 'src'] === src && slotOn(S, i)) return true; return false; };
const mxTo = (S, dst) => { for (let i = 1; i <= MX_SLOTS; i++) if (S['mx' + i + 'dst'] === dst && slotOn(S, i)) return true; return false; };
// The Dist · Flanger insert is ONE per part (after the voices are summed): its destinations — and the
// Amount of a slot aimed at it — take only part-level sources (params.FX_SOURCES)
const fxAim = (S, d) => FX_DESTS.has(d) || (/^amt\d$/.test(d) && FX_DESTS.has(S['mx' + d.slice(3) + 'dst']));
// «Amp release» is a time read ONCE at each note-off (Voice.relScale): every source is valued at that
// instant (Voice.liveSrc, LFOs included), but an Amount slot can't reach it
const relAmt = (S, d) => /^amt\d$/.test(d) && S['mx' + d.slice(3) + 'dst'] === 'rel';
const srcLabel = id => (MX_SOURCES.find(s => s.id === id) || { label: id }).label;
const slotWhy = (S, i, isAmt) => {
  if (S['mx' + i + 'src'] === 'off') return 'source «—»: the slot is free';
  if (fxAim(S, S['mx' + i + 'dst']) && !FX_SOURCES.has(S['mx' + i + 'src']))
    return 'Dist · Flanger is one for the whole part: «' + srcLabel(S['mx' + i + 'src']) + '» is per note — use an LFO, wheel, aftertouch or macro';
  if (S['mx' + i + 'src'] === 'acc' && !(S.seqOn === 'on' && /!/.test(S.seqPat || '')))
    return 'Accent: only the sequencer gives it, when on, on steps marked «!»';
  if (relAmt(S, S['mx' + i + 'dst'])) return 'Amp release is read once per note-off: its amount can\'t be modulated';
  if (S['mx' + i + 'dst'] === 'amt' + i) return 'Amount ' + i + ': a slot cannot modulate its own amount';
  const w = dstWhy(S, S['mx' + i + 'dst']);
  if (w) return w;
  return !isAmt && !S['mx' + i + 'amt'] && !amtFed(S, i) ? 'amount 0: the slot moves nothing' : null;   // the amount knob is the switch: it doesn't switch itself off (unless another slot feeds it)
};

// --- shared conditions ----------------------------------------------------
const fmIdle = S => !(S.fmIndex > 0) && !mxTo(S, 'fm');            // no index, no modulator
const fenvUsed = S => S.filterEnvAmt !== 0 || mxFrom(S, 'env');
const LFO_SRC = { pwm: 'lfoPwm', cut: 'lfoCut', res: 'lfoRes', amp: 'lfoAmp', freq: 'lfoFreq' };
const lfoLive = (S, k) => k === 'pan' ? S.panLfoLvl > 0
  : ((S[k + 'LfoLvl'] > 0 && (k !== 'pwm' || has(S, 'square'))) || mxFrom(S, LFO_SRC[k]));
const dlyLive = S => S.dlyAmt > 0;   // its own delay (in the scene's space it isn't there: sceneSpace)
const recLive = S => S.recAmt > 0;
const destroying = S => S.dist > 0 || S.crushBits > 0 || S.crushRate > 0 || ['dist', 'bits', 'rate'].some(d => mxTo(S, d));
const flSynced = S => S.flAmt > 0 && S.flDepth > 0 && S.flSync && S.flSync !== 'free';   // the flanger's LFO in tempo
const revLive = S => S.reverbMix > 0;
const lfoSynced = (S, k) => S[k + 'LfoSync'] && S[k + 'LfoSync'] !== 'free';
const bpmUsed = S => (dlyLive(S) && S.dlySync !== 'free') || (recLive(S) && S.recSync !== 'free') || sceneOn()
  || anyPart(S, s => s.arpMode !== 'off' || s.seqOn === 'on' || (s.wsOn === 'on' && wtA(s))
    || ['pwm', 'cut', 'res', 'amp', 'freq', 'pan'].some(k => lfoSynced(s, k) && lfoLive(s, k)) || flSynced(s));   // a tempo-synced LFO in use
// the swing swings what runs in STEPS (Arp, Seq, Steps in the matrix, players); the delay and synced LFOs don't
const swingUsed = S => sceneOn() || anyPart(S, s => s.arpMode !== 'off' || s.seqOn === 'on' || [1, 2, 3, 4, 5, 6].some(j => /^st\d/.test(s['mx' + j + 'src'] || '') && s['mx' + j + 'amt']));
const NO = w => 'no sounding oscillator is on ' + w;
const DLY_IDLE = () => 'Amount at 0: nothing goes into the delay';
const REC_IDLE = () => 'Amount at 0: nothing goes into the Recycler';
const REV_IDLE = () => 'Mix at 0: nothing goes into the reverb';

// --- ENABLERS: what the hand has to touch for each target to do something ---
// A rule's third element (ui/enablers.js makes them pulse while the pointer is on the dimmed target):
// targets like the first one (registry keys, 'sec:…' or selectors), a list or a function of the state
// when it depends on the reason (A's phase: its wave, or Sync). Several are fine: all of them pulse.
// A wave condition is touched at the wave selectors — and at the level of an oscillator that isn't sounding.
const waveBy = S => [...(oscOn(S, 'A') ? ['waveA'] : ['waveA', 'levelA']), ...(oscOn(S, 'B') ? ['waveB'] : ['waveB', 'levelB'])];
const MX_SRCS = Array.from({ length: MX_SLOTS }, (_, j) => 'mx' + (j + 1) + 'src');
const waveBBy = S => (oscOn(S, 'B') ? ['waveB'] : ['waveB', 'levelB']);
const dstBy = (S, d) => (['pw', 'wt', 'fm'].includes(d) ? waveBy(S) : d === 'wtB' ? (wtOsc(S, 'B') ? ['wtSetB'] : waveBBy(S)) : d === 'vow' ? ['vocAmt'] : d === 'drive' ? ['filterDrive'] : d === 'flanger' ? ['flAmt']
  : d === 'pitchA' ? ['levelA', 'ring'] : d === 'resMat' ? ['resAmt'] : /^amt\d$/.test(d) ? ['mx' + d.slice(3) + 'src'] : []);
const slotBy = (S, i) => {           // the same order as slotWhy
  if (S['mx' + i + 'src'] === 'off') return ['mx' + i + 'src'];
  if (fxAim(S, S['mx' + i + 'dst']) && !FX_SOURCES.has(S['mx' + i + 'src'])) return ['mx' + i + 'src'];
  if (S['mx' + i + 'src'] === 'acc' && !(S.seqOn === 'on' && /!/.test(S.seqPat || ''))) return S.seqOn === 'on' ? ['#seqCanvas'] : ['asMode'];
  if (relAmt(S, S['mx' + i + 'dst'])) return ['mx' + i + 'dst'];
  if (S['mx' + i + 'dst'] === 'amt' + i) return ['mx' + i + 'dst'];
  if (dstWhy(S, S['mx' + i + 'dst'])) return dstBy(S, S['mx' + i + 'dst']);
  return ['mx' + i + 'amt'];
};
const fenvBy = S => (!fenvUsed(S) ? ['filterEnvAmt'] : ['fenvMode']);

const all = (keys, f, by) => keys.map(k => [k, f, by]);
const live = (keys, test, why, by) => all(keys, S => (test(S) ? null : (typeof why === 'function' ? why(S) : why)), by);
// Parts, a part in the SCENE's space: its delay and reverb don't work — its Delay Amount and Reverb Mix send to the
// scene's, whose times and sizes are set in the scene's modules (engine/parts.js). The part's space button turns them back on.
const sceneSpace = () => sceneOn() && part().space === 'scene';
const SCENE_SPACE = "the scene's space: set delay and reverb there, or light Own on the part's strip";
const spaced = rules => rules.map(([k, f, by]) => [k, S => (sceneSpace() ? SCENE_SPACE : f(S)), S => (sceneSpace() ? ['#mixStrips .spc'] : typeof by === 'function' ? by(S) : by)]);

export const RULES = [
  // ---------- Source ----------
  ['sec:Osc A', S => (oscOn(S, 'A') ? null : 'Level A and Ring at 0 in the Mixer: A doesn\'t reach the output'), ['levelA', 'ring']],
  // with Sync, B rules even when silent (level 0): its octave, detune and phase set A's timing
  ['sec:Osc B', S => (oscOn(S, 'B') || S.syncA === 'on' ? null : 'Level B and Ring at 0 in the Mixer: B doesn\'t reach the output'), ['levelB', 'ring', 'syncA']],
  ...live(['waveB', 'octavesB'], S => oscOn(S, 'B'), 'B is silent (level 0): with Sync only its octave, detune and phase count', ['levelB', 'ring']),
  ['phaseA', S => (S.oscA.wave === 'supersaw' ? 'Supersaw starts each saw at a random phase'
    : S.oscA.wave === 'metal' ? 'Metal starts each square at a random phase'
    : S.oscA.wave === 'string' ? 'String starts with the pluck: it has no phase'
    : S.syncA === 'on' ? 'with Sync, A restarts on every cycle of B: its start phase doesn\'t count' : null),
    S => (['supersaw', 'metal', 'string'].includes(S.oscA.wave) ? ['waveA'] : ['syncA'])],
  ['syncA', S => (['supersaw', 'metal', 'fm4', 'string'].includes(S.oscA.wave) ? 'Supersaw, Metal, FM4 and String have no sync'
    : S.oscA.wave === 'sine' && S.fmIndex > 0 ? 'Sine with FM (Index > 0) has no sync' : null),
    S => (S.oscA.wave === 'sine' ? ['fmIndex', 'waveA'] : ['waveA'])],
  ['phaseB', S => (S.oscB.wave === 'supersaw' ? 'Supersaw starts each saw at a random phase'
    : S.oscB.wave === 'metal' ? 'Metal starts each square at a random phase'
    : S.oscB.wave === 'string' ? 'String starts with the pluck: it has no phase' : null), ['waveB']],
  ['noiseColor', S => (S.noise > 0 ? null : 'Noise at 0'), ['noise']],
  ['spread', S => (has(S, 'supersaw') || has(S, 'metal') ? null : 'only widens the Supersaw and bends Metal: ' + NO('Supersaw')), waveBy],
  ['pulseWidth', S => (has(S, 'square') ? null : 'only moves the Square: ' + NO('Square')), waveBy],
  ['sec:Unison', S => (waves(S).some(w => w !== 'supersaw' && w !== 'metal') ? null : 'Supersaw and Metal are already unisons and ignore it'), waveBy],
  ['uniDetune', S => (+S.uniVoices > 1 ? null : '1 voice: no copies to detune'), ['uniVoices']],
  ['sec:FM', S => (has(S, 'sine') ? null : NO('Sine') + ' (the FM4 has its own Feedback)'), waveBy],
  ['fmIndex', S => (has(S, 'sine') ? null : 'the index only acts on Sine (FM4 uses its operators\' levels)'), waveBy],
  ['fmRatio', S => (!has(S, 'sine') ? 'the ratio only acts on Sine' : fmIdle(S) ? 'Index at 0: there is no modulator' : null),
    S => (!has(S, 'sine') ? waveBy(S) : ['fmIndex'])],
  ['fmFb', S => (has(S, 'sine') && fmIdle(S) ? 'Index at 0: there is no modulator to feed back' : null), ['fmIndex']],
  ['sec:FM4', S => (has(S, 'fm4') ? null : NO('FM4')), waveBy],
  // an operator at level 0 neither sounds nor modulates: all of it dims (op 4 takes the Feedback with it);
  // its Sustain also does nothing while its Decay is ∞ (it never decays). ONE rule per key: a second one would undo the first
  ...[1, 2, 3, 4].flatMap(i => {
    const off = S => !(+S['fm4L' + i] > 0), why0 = 'Op ' + i + ' at level 0: it neither sounds nor modulates';
    return [
      ...live(['fm4R' + i, 'fm4Hz' + i, 'fm4D' + i, 'fm4V' + i, 'fm4A' + i, 'fm4Rel' + i, 'fm4K' + i, 'fm4Det' + i, '#fm4Fix' + i + 'Ctl', ...(i === 4 ? ['fm4Fb'] : [])],
        S => !off(S), why0, ['fm4L' + i]),
      ['fm4S' + i, S => (off(S) ? why0 : +S['fm4D' + i] >= 3.99 ? 'Decay at ∞: the operator never reaches its Sustain' : null),
        S => (off(S) ? ['fm4L' + i] : ['fm4D' + i])],
    ];
  }),
  ['sec:String', S => (has(S, 'string') ? null : NO('String')), waveBy],
  ...live(['excPress', 'excSpeed', 'excNoise'], S => S.excMode !== 'pluck', 'Pluck: Pressure, Speed and Noise belong to the bow and the breath', ['excMode']),
  ['strPos', S => (S.excMode === 'breath' ? 'the breath has no bow point: Position does nothing on a pipe' : null), ['excMode']],
  ['sec:Wavetable', S => (has(S, 'wavetable') ? null : NO('Wavetable')), waveBy],
  // B on its own table leaves A's controls with nothing to move, and B's only move a B that has one
  ...live(['wtSet', 'wtPos'], S => !has(S, 'wavetable') || wtA(S), B_OWN, ['waveA']),
  ['wtSetB', S => (!has(S, 'wavetable') || wtOsc(S, 'B') ? null : NO_B), waveBBy],
  ['wtPosB', S => (!has(S, 'wavetable') ? null : !wtOsc(S, 'B') ? NO_B : wtFree(S) ? null : 'B follows A: pick a table for B to free its Morph'),
    S => (wtOsc(S, 'B') ? ['wtSetB'] : waveBBy(S))],
  ['sec:Wave Editor', S => (!has(S, 'wavetable') ? NO('Wavetable')
    : !wtUser(S) ? 'draws the «user» table: pick it in Wavetable' : null),
    S => (!has(S, 'wavetable') ? waveBy(S) : ['wtSet', 'wtSetB'])],

  // ---------- Voice ----------
  ...live(['vocVowel', 'vocSize', 'vocQ', 'vocLife', 'vocBright', 'vocAtk'], S => S.vocAmt > 0, 'Mix at 0: the vocal tract isn\'t in the signal', ['vocAmt']),
  ...live(['resMat', 'resDecay', 'resBright'], S => S.resAmt > 0, 'Mix at 0: the resonator isn\'t in the signal', ['resAmt']),
  ['morph', S => (S.filterType === 'morph' ? null : 'Low↔Hi only blends in LP↔HP'), ['filterType']],
  ...live(['driveChar', 'driveAsym'], S => S.filterDrive > 0, 'Drive at 0: the signal doesn\'t go through the curve', ['filterDrive']),
  ['filterSlope', S => (S.filterType === 'notch' ? 'Notch has no 2nd stage: it has no slope' : null), ['filterType']],
  ...live(['fenvMode'], fenvUsed, 'Amount at 0 (and the matrix doesn\'t use «Filter env»)', ['filterEnvAmt']),
  ...all(['fa', 'fd', 'fs', 'fr'], S => (!fenvUsed(S) ? 'Amount at 0 (and the matrix doesn\'t use «Filter env»)'
    : S.fenvMode !== 'own' ? 'follows Amp Env: these times aren\'t used' : null), fenvBy),
  ['hitGap', S => (Math.round(S.hits) > 1 ? null : 'a single hit: there is no gap between hits'), ['hits']],
  ['pitchEnvDec', S => (S.pitchEnvAmt ? null : 'P.Env Amt at 0: no pitch drop'), ['pitchEnvAmt']],
  ['monoTrig', S => (S.mode === 'mono' ? null : 'Mono only: in Poly each note always starts from zero'), ['mode']],

  // ---------- Modulation ----------
  ['pwmLfoLvl', S => (has(S, 'square') ? null : 'PWM only moves the Square: ' + NO('Square')), waveBy],
  ...['pwm', 'cut', 'res', 'amp', 'freq', 'pan'].flatMap(k => {
    const idle = k === 'pwm' ? 'no effect: Level at 0 (or no Square) and the matrix doesn\'t use it' : k === 'pan' ? 'Level at 0' : 'Level at 0 and the matrix doesn\'t use it';
    const lvlBy = S => (k === 'pwm' && S.pwmLfoLvl > 0 ? waveBy(S) : [k + 'LfoLvl']);   // the PWM row: a Level without a Square needs the wave
    return [
      ...live([k + 'LfoShape', k + 'LfoSync'].filter(x => x !== 'panLfoShape'), S => lfoLive(S, k), idle, lvlBy),
      [k + 'LfoSpd', S => (!lfoLive(S, k) ? idle : lfoSynced(S, k) ? 'in tempo: the BPM division rules (sync)' : null),
        S => (!lfoLive(S, k) ? lvlBy(S) : [k + 'LfoSync'])],
    ];
  }),
  ...live(['lfoFade'], S => S.freqLfoLvl > 0 || (S.pwmLfoLvl > 0 && has(S, 'square')),   // the ramp sits on the Level path, not in the matrix
    'it only ramps in the vibrato and the PWM, and neither is in use', ['freqLfoLvl', 'pwmLfoLvl']),
  ...live(['lfoPhase'], S => ['cut', 'res', 'freq', 'pwm', 'pan'].some(k => lfoLive(S, k)), 'no cutoff, reso, vibrato, PWM or pan LFO in use',
    ['cutLfoLvl', 'resLfoLvl', 'freqLfoLvl', 'pwmLfoLvl', 'panLfoLvl']),
  ...live(['mxDriftSpd'], S => mxFrom(S, 'drift'), 'no matrix slot uses «Drift (voice)»', MX_SRCS),
  ...live(['macro1'], S => mxFrom(S, 'mac1'), 'no matrix slot uses «Macro 1»', MX_SRCS),
  ...live(['macro2'], S => mxFrom(S, 'mac2'), 'no matrix slot uses «Macro 2»', MX_SRCS),
  ['sec:Mod Env', S => (mxFrom(S, 'envm') ? null : 'no matrix slot uses «Mod env»: pick it as a source in the Matrix'), MX_SRCS],
  ['sec:Steps', S => ([1, 2, 3, 4].some(i => mxFrom(S, 'st' + i) || mxFrom(S, 'st' + i + 'n')) ? null : 'no matrix slot uses «Steps»: pick «Steps 1…4» as a source in the Matrix'), MX_SRCS],
  ...[1, 2, 3, 4].map(i => ['.ps-row[data-lane="' + i + '"]', S => (mxFrom(S, 'st' + i) || mxFrom(S, 'st' + i + 'n') ? null : 'no matrix slot uses «Steps ' + i + '»'), MX_SRCS]),
  ['envmS', S => (S.envmMode === 'loop' ? 'in loop the sustain doesn\'t count: attack and decay repeat' : null), ['envmMode']],
  ...Array.from({ length: MX_SLOTS }, (_, j) => j + 1).flatMap(i => [
    ['mx' + i + 'dst', S => slotWhy(S, i, false), S => slotBy(S, i)],
    ['mx' + i + 'amt', S => slotWhy(S, i, true), S => slotBy(S, i)],
  ]),

  // ---------- Effects ----------
  // Dist · Flanger: the type only shapes the Dist; Lows only matters if something destroys; the flanger's
  // knobs need the flanger on, and its LFO's (speed, shape, sync) a Depth too
  ['distType', S => (S.dist > 0 || mxTo(S, 'dist') ? null : 'Dist at 0: the type only shapes the Dist'), ['dist']],
  ['distKeep', S => (destroying(S) ? null : 'nothing to keep the lows from: Dist, Bits and Rate are at 0'), ['dist', 'crushBits', 'crushRate']],
  ...live(['flDelay', 'flDepth', 'flFb'], S => S.flAmt > 0, 'Flanger at 0: the flanger isn\'t in the signal', ['flAmt']),
  ...all(['flShape', 'flSync'], S => (!(S.flAmt > 0) ? 'Flanger at 0: the flanger isn\'t in the signal' : !(S.flDepth > 0) ? 'Depth at 0: the LFO doesn\'t move the delay' : null),
    S => (!(S.flAmt > 0) ? ['flAmt'] : ['flDepth'])),
  ['flSpd', S => (!(S.flAmt > 0) ? 'Flanger at 0: the flanger isn\'t in the signal' : !(S.flDepth > 0) ? 'Depth at 0: the LFO doesn\'t move the delay'
    : S.flSync && S.flSync !== 'free' ? 'in tempo: the BPM division rules (sync)' : null),
    S => (!(S.flAmt > 0) ? ['flAmt'] : !(S.flDepth > 0) ? ['flDepth'] : ['flSync'])],
  ...live(['chMode', 'chSpd'], S => S.chAmt > 0, 'Amount at 0', ['chAmt']),
  ...live(['recDens', 'recSize', 'recMem', 'recRev', 'recColor', 'recPitch', 'recSync', 'recHold'], recLive, REC_IDLE, ['recAmt']),
  ...spaced([...live(['dlyDamp', 'dlyWow', 'dlySync', 'dlySat'], dlyLive, DLY_IDLE, ['dlyAmt']),
  ['dlyFb', S => (!dlyLive(S) ? DLY_IDLE() : null), S => (!dlyLive(S) ? ['dlyAmt'] : [])],
  ['dlyTime', S => (!dlyLive(S) ? DLY_IDLE() : S.dlySync !== 'free' ? 'synced: the BPM division rules' : null), S => (!dlyLive(S) ? ['dlyAmt'] : ['dlySync'])]]),
  ...live(['bpm'], bpmUsed, 'nothing runs in tempo: delay free or off, no arpeggiator or sequencers', ['asMode', 'dlySync', 'wsOn']),
  ['seqNotes', S => (asModeOf(S) !== 'seq' ? (asModeOf(S) === 'off' ? 'Mode Off' : 'Seq only: the Mode is on Arp')
    : S.seqNotes === 'harmony' && !sceneOn() ? 'no scene harmony without Parts: degrees play in major from the key' : null),
    S => (asModeOf(S) !== 'seq' ? ['asMode'] : ['#partsBtn'])],
  ...live(['swing'], swingUsed, 'nothing in tempo to swing: no arpeggiator, sequencer, Steps or players', ['asMode']),
  ...spaced([...live(['reverbSize', 'reverbDamp', 'reverbPre', 'reverbType', 'shimAmt'], revLive, REV_IDLE, ['reverbMix']),
  // Freeze holds the plate's tank: the Hall is a convolution, with no loop to hold (Room.setFreeze refuses it)
  ['#freezeBtn', S => (!revLive(S) ? REV_IDLE() : S.reverbType !== 'plate' ? 'Plate only: the Hall is a convolution and has no tail loop to hold' : null),
    S => (!revLive(S) ? ['reverbMix'] : ['reverbType'])],
  ['shimInt', S => (!revLive(S) ? REV_IDLE() : S.shimAmt > 0 ? null : 'Shimmer at 0'), S => (!revLive(S) ? ['reverbMix'] : ['shimAmt'])]]),

  // ---------- Sequencing ----------
  // Arpeggiator / Sequencer, one module: Off dims all but the Mode; Arp, the Seq's half; Seq, the Arp's.
  // The shared widgets are targeted through their virtual controls (asDiv…: ui/seqControls.js)
  ...live(['asDiv', 'asGate', 'asLatch'], S => asModeOf(S) !== 'off', 'Mode Off', ['asMode']),
  ...live(['asDir', '.ctl:has(#arpOctSel)'], S => asModeOf(S) === 'arp', S => (asModeOf(S) === 'off' ? 'Mode Off' : 'Arp only: the Mode is on Seq'), ['asMode']),
  ...live(['#seqRetrigCtl', '#seqPatSel', '#seqCanvas', '#seqLenCtl'], S => asModeOf(S) === 'seq', S => (asModeOf(S) === 'off' ? 'Mode Off' : 'Seq only: the Mode is on Arp'), ['asMode']),
  // Chord: Seq only, and Poly only — in Mono one voice cannot play a chord (Seq._roots ignores it there). ONE rule for both reasons
  ['#seqChordCtl', S => (asModeOf(S) !== 'seq' ? (asModeOf(S) === 'off' ? 'Mode Off' : 'Seq only: the Mode is on Arp')
    : S.mode === 'mono' ? 'Mono plays only the top note of a chord: Chord needs Poly' : null),
    S => (asModeOf(S) !== 'seq' ? ['asMode'] : ['mode'])],
  ['sec:Wave Sequence', S => (!has(S, 'wavetable') ? 'it only moves the Wavetable Morph: ' + NO('Wavetable') : wtA(S) ? null : 'it moves A\'s Morph: ' + B_OWN), waveBy],
  ...live(['wsDiv', 'wsMode', 'wsXf', '#wsCanvas', '.ctl:has(#wsLenNum)'], S => S.wsOn === 'on', 'State Off', ['wsOn']),
  ['#playBtn', () => (sceneOn() ? null : 'Parts off: Play runs the players of a scene, and there is none'), ['#partsBtn']],
  // scene (Parts): conductor state, not preset state
  ['#harmProg', () => (conductor() && conductor().harmony.mode === 'functions' ? 'Functions: the walk doesn\'t use the list' : null), ['#harmMode']],
  ['#harmPreset', () => (conductor() && conductor().harmony.mode === 'functions' ? 'Functions doesn\'t use the list (picking one switches to List)' : null), ['#harmMode']],
  ['#arrKnobs [data-key="cycle"]', () => (conductor() && !(conductor().arr.cfg.sway > 0) ? 'Sway at 0: there is no cycle' : null), ['#arrKnobs [data-key="sway"]']],
  ['#playerArr', () => { const c = conductor(); return c && c.players[getScene().sel].cfg.mode === 'off' ? 'the player is Off' : null; }, ['#playerMode']],
  ['#playerAhead', S => { const c = conductor(); return !c ? null : c.players[getScene().sel].cfg.mode === 'off' ? 'the player is Off'
    : S.seqOn === 'on' || S.arpMode !== 'off' ? 'the part\'s Arp / Seq is on: it sets the timing' : null; }, ['#playerMode']],
  ['#playerKnobs [data-key="breatheCycle"]', () => { const c = conductor(); return c && !(c.players[getScene().sel].cfg.breathe > 0) ? 'Breathe at 0: the pulse doesn\'t change from bar to bar' : null; }, ['#playerKnobs [data-key="breathe"]']],
  ['#playerArr [data-key="driftAmt"]', () => { const c = conductor(); return c && (c.players[getScene().sel].cfg.drift || 'off') === 'off' ? 'Drift «—»: no parameter to wander' : null; }, ['#derivaSel']],
];

// --- apply -------------------------------------------------------------------
const h2Text = h2 => [...h2.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();   // without LED or «?»
export function depTargets(what) {
  if (what.startsWith('sec:')) return [...document.querySelectorAll('.panel h2')].filter(h => h2Text(h) === what.slice(4)).map(h => h.closest('.panel'));
  if (/^[\w]+$/.test(what)) return CONTROLS[what] && CONTROLS[what].el ? [CONTROLS[what].el] : [];
  return [...document.querySelectorAll(what)];
}

// el._depBy: the enablers of the rule that dims it (resolved for the current state), for ui/enablers.js.
// While dimmed the element has NO title: its own tooltip (ui/enablers.js) says the reason, what turns it on
// and the original title (kept in data-title0), and the browser's would come up as well a second later.
function apply(el, why, by) {
  if (!el) return;
  el._depBy = why ? by || [] : null;
  const was = el.dataset.off;
  if (why) {
    if (was === why) return;
    if (!('title0' in el.dataset)) el.dataset.title0 = el.getAttribute('title') || el.dataset.tip || '';   // data-tip: the header's fast tooltip keeps it there (ui/tips.js)
    el.dataset.off = why; el.classList.add('dep-off');
    el.removeAttribute('title');
  } else if (was !== undefined) {
    delete el.dataset.off; el.classList.remove('dep-off');
    if (el.dataset.title0) el.title = el.dataset.title0; else { el.removeAttribute('title'); delete el.dataset.tip; }
    delete el.dataset.title0;
    // back on softly: a one-shot animation (style.css .dep-on) instead of a cut
    el.classList.add('dep-on'); clearTimeout(el._depOnT); el._depOnT = setTimeout(() => el.classList.remove('dep-on'), 400);
  }
}

export function refreshDeps() {
  const S = part().S;
  for (const [what, f, by] of RULES) {
    let why = null, en = null;
    try { why = f(S); } catch (e) { why = null; }   // half-built state (startup, scene being assembled): alive
    if (why) { try { en = typeof by === 'function' ? by(S) : by; } catch (e) { en = null; } }
    for (const el of depTargets(what)) apply(el, why, en);
  }
}

export function initDeps() {
  let pending = false;
  const later = () => { if (!pending) { pending = true; requestAnimationFrame(() => { pending = false; refreshDeps(); document.dispatchEvent(new Event('deps-changed')); }); } };   // deps-changed: the Output display re-reads the reason
  for (const ev of ['param-change', 'scene-changed', 'scene-loaded', 'parts-resized', 'part-changed', 'preset-loaded', 'deps-refresh'])
    document.addEventListener(ev, later);
  refreshDeps();
}
