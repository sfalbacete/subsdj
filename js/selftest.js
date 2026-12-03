/* =====================================================================
   SUBSDJ · self-test (?selftest=1)
   Regression net with no external tools: renders every factory preset
   in an OfflineAudioContext (C3 at t=0, +G3 at t=0.5, releases both
   at t=1.0, tail = the preset's release) and checks:
     1) that every key of the preset exists in CONTROLS (catches typos),
     2) that the render contains no NaN/Infinity,
     3) that it is not silence (peak > -40 dBFS),
     4) that there is no clipping (peak <= 0 dBFS).
   Also: a static check of the v1->v2 preset migration and a stress test of
   16 simultaneous notes that exercises MAX_POLY (voice stealing) and MAX_TAILS.
   It walks the SAME path as loading a real preset:
   loadState() over the controls -> engine.S (engine space) -> clone
   -> new engine on the offline context. So it also validates the
   control->engine mapping (logCut, ranges), not only the DSP.
   Results: on-screen panel + console.table + the tab title.
   ===================================================================== */
import { AudioEngine, engine, loadWorklets, VOICE_BUDGET, WHEEL_VIB_CT } from './engine/AudioEngine.js';
import { Voice } from './engine/Voice.js';
import { Room, ROOM_KEYS, plateDecay, reverbEnergyGain, HEADROOM_DB, LIM_LOOKAHEAD, LIM_CEIL_DB, LIM_MAKEUP_DB } from './engine/Room.js';
const HR = Math.pow(10, HEADROOM_DB / 20);   // fixed master headroom (1.1.0): the ABSOLUTE level thresholds include it
import { Arp } from './engine/Arp.js';
import { Clock, clockOf } from './engine/Clock.js';
import { Steps, cycleBars } from './engine/Steps.js';
import { Seq, parsePattern, stepFreq, stepToken, convertPattern, toDegrees, fromDegrees } from './engine/Seq.js';
import { parseWsPattern } from './engine/WaveSeq.js';
import { SEQ_PATTERNS } from './ui/seqControls.js';
import { FACTORY, BANK, META, BANK_REV, rootOf, factoryPreset, migrateV1 } from './engine/presets.js';
import { validateBank, coverage } from './engine/bankCheck.js';
import { LEGACY_FP, DEMO_FP, migratePreset, describeFormat, unreadableReason, KNOWN_FORMATS } from './engine/legacy.js';
import { spectrumOf, pointsFromSpectrum, saveUserFrames, defaultUserFrames, WT_LS, invalidateUserSet, getWtSet,
         encodeUserFrames, decodeUserFrames } from './engine/wavetable.js';
import { PARAMS, PRESET_BASE, MX_SLOTS, valToPos, posToVal, crushHzOf } from './engine/params.js';
import { makeDefaultState, applyPreset, toControls, migrateMix, withPresetBase } from './engine/state.js';
import { createScene, disposeScene, sceneToJSON, applySceneJSON, NoteRouter, part, sceneFromRack, getScene } from './engine/parts.js';
import { keyTargets, keyMode, setKeyMode, setPartZone, zoneDef, NOTE_MAX } from './engine/parts.js';
import { addPart, removePart, resizeScene, scenePartCount, MAX_PARTS, DEF_PARTS, setPartSpace, setPartSend } from './engine/parts.js';
import { Metronome, TapTempo } from './engine/Metronome.js';
import { metronome } from './ui/tempo.js';
import { velFromY, getTouch, setTouch, getChord, setChord } from './ui/keyboard.js';
import { feedMeter, meterLedOn } from './ui/meter.js';
import { PANELS as LED_PANELS } from './ui/activity.js';
import { lfoBuffers, makeIR, mkLFO, setLfoShape, seedRender, ctxRandom } from './engine/nodes.js';
import { Arrangement } from './engine/Arrangement.js';
import { Harmony, SCALES, stackThirds, voiceChord } from './engine/Harmony.js';
import { euclid, Player, PLAYER_DEF, patStart, AHEAD_MAX, autoAhead } from './engine/Player.js';
import { patRecording, patArmed, harmonyFromPattern, setHarmonyFromAll, saveSceneToLibrary } from './ui/playerControls.js';
import { inferHarmony } from './engine/inferHarmony.js';
import { patEdGeom, patZoom, patView, patEdSelection, patMagnet } from './ui/patternEditor.js';
import { playOn, playOff } from './engine/parts.js';
import { Conductor } from './engine/Conductor.js';
import { CONTROLS, loadState, snapshot } from './ui/registry.js';
import { encodeWav } from './ui/recorder.js';
import { makeSfzKit, makeZip, velocityLayers } from './ui/sfzExport.js';
import { ccToVal, zoneOf, applyCC, armLearn, learnCapture, setDevice, getDevice, getMap } from './ui/midimap.js';
import { loadPresetIndex, loadPresetId, navIds, presetBankReady, currentPresetId, currentPreset, markPreset, libraryExport, initItem } from './ui/presetBank.js';
import { userPhrases, mergePhrases, reloadPhrases, PHRASE_LS } from './ui/phraseBank.js';
import { undo, redo, historyDepth, isModified, enterCompare, exitCompare, isComparing, record } from './ui/history.js';
import { handleMidi } from './ui/midi.js';
import { resRatios, resQ, resGains } from './engine/reson.js';
import { library, Library, SEC_MINE, SEC_SCENES, SEC_IMPORT, REPO_SCENES, canon, fnv, MAX_NAME } from './engine/library.js';
import { SCREENS, showScreen, currentScreen } from './ui/screens.js';
import { frameSize, forceFrame, FRAME_W, FRAME_H, MAX_W, MAX_H, MIN_ZOOM } from './ui/frame.js';
import { canInstall, install } from './ui/install.js';
import { RULES, depTargets, refreshDeps } from './ui/deps.js';
import { listThemes, setTheme, currentTheme, token } from './ui/theme.js';
import { VERSION, RELEASE } from './version.js';
import { splashDate, SplashFx, AudioReact, bandLevels, openSplash, askOnWelcome } from './ui/splash.js';
import { captureSession, soloDirty, sceneCore, sceneDirty, sceneEdited, restoreSession, describe as describeSession } from './ui/session.js';
import { setDiscardAsk } from './ui/partsControls.js';
import { setAsLock, asLocked } from './ui/seqControls.js';
import { diffKeys } from './ui/history.js';
import { FM4_ALGS, layout as fm4Layout, svgFor as fm4Svg } from './ui/fm4Graph.js';

const SR = 44100;
const NOTE1 = 130.81, NOTE2 = 196.0;   // C3 + G3: a chord in poly, legato in mono
const SILENCE = 0.01;                  // -40 dBFS

const dB = v => v > 1e-6 ? (20 * Math.log10(v)).toFixed(1) + ' dB' : '−∞';

function analyze(buf) {
  let peak = 0, bad = 0;
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < d.length; i++) {
      const v = d[i];
      if (!Number.isFinite(v)) { bad++; continue; }
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
  }
  return { peak, bad };
}

async function renderBuf(state, vel = 1) {
  const dur = Math.min(6, 1.0 + (state.r || 0.3) + 0.3);   // 1 s of note + release tail
  const ctx = new OfflineAudioContext(2, Math.ceil(SR * dur), SR);
  const eng = new AudioEngine();
  eng.S = state;
  await eng.init(ctx);
  eng.noteOn('t1', NOTE1, vel);
  ctx.suspend(0.5).then(() => { eng.noteOn('t2', NOTE2, vel); ctx.resume(); });
  ctx.suspend(1.0).then(() => { eng.noteOff('t1'); eng.noteOff('t2'); ctx.resume(); });
  return ctx.startRendering();
}
async function renderState(state) { return analyze(await renderBuf(state)); }
// Render of ONE note (C3, velocity `vel`) lasting `secs` seconds with noteOff
// at `offAt`: for checks that measure time windows without the 2nd note
// of the standard render polluting them (tape delay, FM in the matrix).
async function renderOne(state, { secs = 2.2, offAt = 0.3, vel = 1 } = {}) {
  const ctx = new OfflineAudioContext(2, Math.ceil(SR * secs), SR);
  const eng = new AudioEngine(); eng.S = state;
  await eng.init(ctx);
  eng.noteOn('t1', NOTE1, vel);
  ctx.suspend(offAt).then(() => { eng.noteOff('t1'); ctx.resume(); });
  return ctx.startRendering();
}
// Spectral tilt of a window [t0,t1): energy of the 1st difference / energy
// (∝ centroid; level-independent). It rises with brightness.
function tiltW(buf, t0, t1) {
  const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
  let hf = 0, en = 0;
  for (let i = i0 + 1; i < i1; i++) { const e = d[i] - d[i - 1]; hf += e * e; en += d[i] * d[i]; }
  return hf / Math.max(1e-12, en);
}

// Telemetry for headless runs: every GET ends up in the http.server log
// (even if it answers 404), so an external runner can read the results.
// ?run=TOKEN: the runner tags the run and the pings carry it back, so a page left hanging from an
// earlier run (nine stray headless Chromes were found once) cannot end or pollute a later one
const RUN_TOKEN = new URLSearchParams(location.search).get('run') || '';
const ping = q => { try { fetch('selftest.ping?' + q + (RUN_TOKEN ? '&run=' + RUN_TOKEN : ''), { cache: 'no-store' }).catch(() => {}); } catch (e) {} };

async function renderStress(state) {
  const ctx = new OfflineAudioContext(2, Math.ceil(SR * 2), SR);
  const eng = new AudioEngine();
  eng.S = state;
  await eng.init(ctx);
  for (let i = 0; i < 16; i++) eng.noteOn('s' + i, 110 * Math.pow(2, i / 12));
  ctx.suspend(0.5).then(() => { for (let i = 0; i < 16; i++) eng.noteOff('s' + i); ctx.resume(); });
  return analyze(await ctx.startRendering());
}

// FROZEN presets for the checks that need a known sound (parts, scenes, headroom, plate,
// SFZ layers…): copies of the 1.4 bank, so the factory bank is free to change (docs/BANK.md).
const FX = {
  warmPad: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -10, detuneB: 14, octavesB: 2, levelA: 0.5, levelB: 0.5, cutoff: 1180, reso: 2, cutLfoLvl: 800, cutLfoSpd: 0.2,
    a: 0.8, d: 0.5, s: 0.8, r: 2.0, dlyAmt: 0.3, dlyTime: 0.5, width: 0.6, reverbMix: 0.32, reverbSize: 2.6, master: 0.95 },
  platePad: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -8, detuneB: 10, octavesB: 2, levelA: 0.5, levelB: 0.5, cutoff: 1400, reso: 1.5, a: 0.6, d: 0.5, s: 0.85, r: 1.8, width: 0.5,
    reverbType: 'plate', reverbMix: 0.4, reverbSize: 3.2, reverbDamp: 0.35, reverbPre: 0.02, master: 1.03 },
  glassPad: { waveA: 'sine', waveB: 'sine', ring: 0.3, detuneB: 12, octavesB: 2, levelA: 0.35, levelB: 0.35, cutoff: 5020, a: 0.5, d: 0.6, s: 0.7, r: 1.5, width: 0.5, reverbMix: 0.4, reverbSize: 3.2, master: 1.41 },
  cathedralPad: { waveA: 'sawtooth', waveB: 'triangle', detuneA: -6, detuneB: 8, octavesB: 2, levelA: 0.55, levelB: 0.45, cutoff: 1600, reso: 1, filterSlope: '24', chMode: 'ensemble', chAmt: 0.5, chSpd: 0.5, drift: 3,
    a: 0.7, d: 0.6, s: 0.85, r: 2.2, width: 0.6, reverbMix: 0.42, reverbSize: 3.6, reverbDamp: 0.6, reverbPre: 0.04, master: 1.11 },
  supersawPad: { waveA: 'supersaw', waveB: 'supersaw', spread: 0.7, detuneB: 6, levelA: 0.5, levelB: 0.5, cutoff: 1260, reso: 1.5, a: 0.6, d: 0.5, s: 0.85, r: 1.8, width: 0.7, reverbMix: 0.35, reverbSize: 3, master: 0.96 },
  solinaStrings: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -4, detuneB: 5, octavesB: 2, levelA: 0.65, levelB: 0.35, cutoff: 3600, reso: 0.7, morph: 0.12, chMode: 'ensemble', chAmt: 0.85, chSpd: 0.65, drift: 4,
    freqLfoLvl: 7, freqLfoSpd: 5.2, lfoFade: 0.7, a: 0.22, d: 0.3, s: 0.9, r: 0.9, width: 0.35, reverbMix: 0.22, reverbSize: 2.2, master: 0.9 },
  humanChoir: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -6, detuneB: 8, levelA: 0.5, levelB: 0.5, vocAmt: 0.75, vocVowel: 0.5, vocQ: 0.65, vocLife: 0.6, noise: 0.08, noiseColor: 0.5, drift: 3, cutoff: 4500, reso: 0.8,
    chMode: 'ensemble', chAmt: 0.55, chSpd: 0.5, freqLfoLvl: 8, freqLfoSpd: 5.2, lfoFade: 0.8, a: 0.5, d: 0.5, s: 0.85, r: 1.6, width: 0.5, reverbMix: 0.3, reverbSize: 2.6, master: 1.04 },
  pluckBass: { waveA: 'sawtooth', waveB: 'square', levelA: 0.65, levelB: 0.35, cutoff: 448, reso: 6, filterEnvAmt: 2600, a: 0.002, d: 0.2, s: 0.0, r: 0.13, master: 2.36 },
  squareLead: { waveA: 'square', waveB: 'square', pulseWidth: 0.35, detuneB: 6, levelA: 0.5, levelB: 0.5, cutoff: 2520, reso: 2, a: 0.01, d: 0.15, s: 0.8, r: 0.2, dlyAmt: 0.2, width: 0.25, master: 1 },
  kick808: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '0', fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 1, fm4L2: 0.9, fm4D2: 0.03, fm4R3: 0.5, fm4L3: 0.5, fm4D3: 0.02, fm4R4: 1, fm4L4: 0, fm4D4: 4,
    pitchEnvAmt: 700, pitchEnvDec: 0.04, cutoff: 2500, envCurve: 1, a: 0, d: 0.55, s: 0.0, r: 0.3, dist: 0.3, master: 2.02 },
  dxEpVel: { waveA: 'sine', waveB: 'sine', levelA: 0.6, levelB: 0.4, fmRatio: 1, fmIndex: 0.5, mx1src: 'vel', mx1dst: 'fm', mx1amt: 0.2, mx2src: 'env', mx2dst: 'fm', mx2amt: 0.15,
    fenvMode: 'own', fa: 0.002, fd: 0.12, fs: 0.0, fr: 0.2, a: 0.002, d: 0.9, s: 0.25, r: 0.4, chAmt: 0.25, chSpd: 0.5, width: 0.3, reverbMix: 0.22, master: 0.65 },
};

// Perceived loudness: BS.1770 K-weighting (shelf + high-pass), maximum over 400 ms blocks
// (≈ momentary max), between samples i0 and i1 of a stereo buffer
const biq = (b0, b1, b2, a1, a2) => x => { const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; } return y; };
const kShelf = (() => { const A = Math.pow(10, 4 / 40), w = 2 * Math.PI * 1681.97 / SR, c = Math.cos(w), al = Math.sin(w) / (2 * 0.7072), sA = 2 * Math.sqrt(A) * al, a0 = (A + 1) - (A - 1) * c + sA;
  return biq(A * ((A + 1) + (A - 1) * c + sA) / a0, -2 * A * ((A - 1) + (A + 1) * c) / a0, A * ((A + 1) + (A - 1) * c - sA) / a0, 2 * ((A - 1) - (A + 1) * c) / a0, ((A + 1) - (A - 1) * c - sA) / a0); })();
const kHp = (() => { const w = 2 * Math.PI * 38.135 / SR, c = Math.cos(w), al = Math.sin(w) / (2 * 0.5003), a0 = 1 + al; return biq((1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - al) / a0); })();
function lufs(b, i0 = 0, i1 = Infinity) {
  const l = kHp(kShelf(b.getChannelData(0))), rr = kHp(kShelf(b.getChannelData(1))), B = Math.round(0.4 * SR), H = Math.round(0.1 * SR), end = Math.min(l.length, i1);
  let best = 0; for (let i = i0; i + B <= end; i += H) { let s = 0; for (let k = i; k < i + B; k++) s += l[k] * l[k] + rr[k] * rr[k]; best = Math.max(best, s / B); }
  return best > 0 ? -0.691 + 10 * Math.log10(best) : -99;
}
// Spectral fingerprint of a buffer: energy (dB) in 24 third-octave bands (50 Hz – 12.8 kHz)
// over three windows [t0, t1), each vector centred on its own mean (level-independent).
// The distance between two presets is the RMS of the dB differences.
const FP_BANDS = Array.from({ length: 24 }, (_, i) => 50 * Math.pow(2, i / 3));
function fingerprint(b, windows) {
  const L = b.getChannelData(0), R = b.getChannelData(1), n = L.length, mono = new Float32Array(n);
  for (let i = 0; i < n; i++) mono[i] = 0.5 * (L[i] + R[i]);
  const out = [];
  for (const fc of FP_BANDS) {
    const w = 2 * Math.PI * fc / SR, al = Math.sin(w) / (2 * 4.3), a0 = 1 + al;   // band-pass, Q ≈ 4.3 (a third of an octave)
    const y = biq(al / a0, 0, -al / a0, -2 * Math.cos(w) / a0, (1 - al) / a0)(mono);
    for (const [t0, t1] of windows) { let e = 0; const i0 = Math.max(0, Math.floor(t0 * SR)), i1 = Math.min(n, Math.floor(t1 * SR)); for (let i = i0; i < i1; i++) e += y[i] * y[i]; out.push(10 * Math.log10(e / Math.max(1, i1 - i0) + 1e-12)); }
  }
  const mean = out.reduce((a, v) => a + v, 0) / out.length;
  return out.map(v => v - mean);
}
const fpDistance = (a, b) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) * (v - b[i]), 0) / a.length);

// A factory preset measured in its USE (docs/BANK.md): one note at `root`, a major triad or
// one hit, sequencer and arpeggiator off (they run on the wall clock). Returns the row for the
// panel, the numbers for the ping (with the Master that would land it on TARGET) and the fingerprint.
// SIM_MIN_DB: the closest pair allowed. First measurement (2026-10-26): median 16.8 dB, closest
// 1.8 (Cathedral Pad / Supersaw Pad — the fingerprint is the spectral envelope, not the motion)
const TARGET_LUFS = -14, HIT_PEAK_DB = -4, SIM_MIN_DB = 1.5, FP_TOL = 0.1;   // FP_TOL: the fingerprint alarm (7.2), see the factory batch
async function measurePreset(cat, p) {
  const name = p.name, problems = [], m = { ...p, cat }, use = p.use, root = rootOf(m);
  const badKeys = Object.keys(p.data).filter(k => !(k in CONTROLS));
  if (badKeys.length) problems.push('unknown keys: ' + badKeys.join(', '));
  if (!Object.keys(p.data).length) return { row: { name: cat + ' / ' + name, peak: 0, ok: !problems.length, problems } };   // Init = Reset
  const f0 = n => 440 * Math.pow(2, (n - 69) / 12), dBv = v => (v > 1e-9 ? 20 * Math.log10(v) : -99);
  let peak = 0, info = { use };
  try {
    loadState(p.data);
    const S = structuredClone(engine.S); S.seqOn = 'off'; S.arpMode = 'off';
    const notes = (use === 'chord' ? [root, root + 4, root + 7] : [root]).map(f0);
    const hold = use === 'hit' ? 0.05 : Math.min(20, Math.max(1.5, S.a + S.d + 1.5));   // the real sustain (1.1.0 lesson), not a fixed window
    const after = use === 'hit' ? 2 : Math.min(2, S.r + 0.3);
    const ctx = new OfflineAudioContext(2, Math.ceil(SR * (hold + after)), SR);
    const eng = new AudioEngine(); eng.S = S; await eng.init(ctx);
    notes.forEach((f, i) => eng.noteOn('n' + i, f, 1));
    ctx.suspend(hold).then(() => { notes.forEach((f, i) => eng.noteOff('n' + i)); ctx.resume(); });
    const b = await ctx.startRendering(), a = analyze(b);
    peak = a.peak;
    if (a.bad) problems.push(a.bad + ' NaN/Inf samples');
    else if (peak <= SILENCE) problems.push('silence (peak ' + dB(peak) + ')');
    const L = b.getChannelData(0), R = b.getChannelData(1), W = Math.round(0.01 * SR), TOP = Math.pow(10, -1.3 / 20);
    const span = use === 'hit' ? L.length : Math.floor(hold * SR);
    let hot = 0, n10 = 0;
    for (let i = 0; i + W <= span; i += W, n10++) { let pk = 0; for (let k = i; k < i + W; k++) pk = Math.max(pk, Math.abs(L[k]), Math.abs(R[k])); if (pk > TOP) hot++; }
    info.clip = +(100 * hot / Math.max(1, n10)).toFixed(1);
    info.peak = +dBv(peak).toFixed(1);
    info.master = S.master;
    if (use === 'hit') {
      info.lufs = +lufs(b).toFixed(1);
      info.sugg = +Math.min(4, S.master * Math.pow(10, (HIT_PEAK_DB - info.peak) / 20)).toFixed(2);
      if (Math.abs(info.peak - HIT_PEAK_DB) > 2) problems.push('peak ' + info.peak + ' dBFS (hits aim at ' + HIT_PEAK_DB + ' ± 2)');
    } else {
      info.lufs = +lufs(b, 0, span).toFixed(1);
      const ceiling = use === 'chord' ? -3 : -5;   // room for a fourth note / a tied note before the limiter
      const byLoud = S.master * Math.pow(10, (TARGET_LUFS - info.lufs) / 20), byPeak = S.master * Math.pow(10, (ceiling - info.peak) / 20);
      info.sugg = +Math.min(4, byLoud, byPeak).toFixed(2);
      // off target AND a different Master would help (≥ 1 dB: a peak-limited preset's peak moves ±0.5 dB between renders)
      if (Math.abs(info.lufs - TARGET_LUFS) > 3 && Math.abs(info.sugg - S.master) / S.master > 0.12) problems.push(info.lufs + ' LUFS (−14 ± 3): Master ' + S.master + ' → ' + info.sugg);
      if (info.clip >= 3) problems.push('the limiter works on ' + info.clip + ' % of the sustain (peak ' + info.peak + ' dBFS)');
      // DC: mean of the last 400 ms of the sustain against the peak
      let s = 0; const i0 = Math.max(0, span - Math.round(0.4 * SR)); for (let i = i0; i < span; i++) s += L[i] + R[i];
      info.dc = +(100 * Math.abs(s / (2 * Math.max(1, span - i0))) / Math.max(1e-9, peak)).toFixed(2);
      if (info.dc > 1) problems.push('DC ' + info.dc + ' % of the peak');
    }
    // the dry tail: a short second render without space FX — after the release the voice must be gone
    if (use !== 'hit' && S.r <= 5) {
      const S2 = { ...S, reverbMix: 0, dlyAmt: 0, shimAmt: 0 }, h2 = Math.min(1.5, Math.max(0.5, S.a + 0.3)), len = h2 + S.r + 0.4;
      const c2 = new OfflineAudioContext(2, Math.ceil(SR * len), SR);
      const e2 = new AudioEngine(); e2.S = S2; await e2.init(c2);
      notes.forEach((f, i) => e2.noteOn('n' + i, f, 1));
      c2.suspend(h2).then(() => { notes.forEach((f, i) => e2.noteOff('n' + i)); c2.resume(); });
      const b2 = await c2.startRendering(), l2 = b2.getChannelData(0), r2 = b2.getChannelData(1);
      let pAll = 0, pEnd = 0; const iEnd = l2.length - Math.round(0.05 * SR);
      for (let i = 0; i < l2.length; i++) { const v = Math.max(Math.abs(l2[i]), Math.abs(r2[i])); if (v > pAll) pAll = v; if (i >= iEnd && v > pEnd) pEnd = v; }
      info.tail = +(dBv(pEnd) - dBv(pAll)).toFixed(1);
      if (info.tail > -50) problems.push('still sounding ' + (0.4).toFixed(1) + ' s after the release (' + info.tail + ' dB below the peak)');
    }
    const wins = use === 'hit' ? [[0, 0.05], [0.05, 0.25], [0.25, 0.6]] : [[0, 0.25], [hold * 0.7 - 0.125, hold * 0.7 + 0.125], [hold, hold + 0.25]];
    info.print = fingerprint(b, wins);
  } catch (e) {
    problems.push('exception: ' + ((e && e.message) || e));
  }
  return { row: { name: cat + ' / ' + name, peak, problems, ok: problems.length === 0 }, info };
}

async function testPreset(name, data) {
  const problems = [];
  const badKeys = Object.keys(data).filter(k => !(k in CONTROLS));
  if (badKeys.length) problems.push('unknown keys: ' + badKeys.join(', '));
  let peak = 0;
  try {
    loadState(data);                        // applies the preset through the real path (UI -> S)
    const r = await renderState(structuredClone(engine.S));
    peak = r.peak;
    if (r.bad) problems.push(r.bad + ' NaN/Inf samples');
    else if (peak <= SILENCE) problems.push('silence (peak ' + dB(peak) + ')');
    else if (peak > 1.0) problems.push('clipping (peak ' + dB(peak) + ')');
  } catch (e) {
    problems.push('exception: ' + ((e && e.message) || e));
  }
  return { name, peak, problems, ok: problems.length === 0 };
}

// ---------- results panel ----------
function el(cls, text) {
  const d = document.createElement('div');
  d.className = cls;
  if (text) d.textContent = text;
  return d;
}
function makePanel() {
  const p = document.createElement('div');
  p.id = 'selftestPanel';
  p.innerHTML =
    '<div class="st-head"><b>Self-test</b><span id="stSummary">preparing…</span>' +
    '<button id="stClose" title="Close">✕</button></div><div id="stBody"></div>';
  document.body.appendChild(p);
  p.querySelector('#stClose').addEventListener('click', () => p.remove());
  return p;
}
function addRow(body, r) {
  const row = el('st-row ' + (r.ok ? 'ok' : 'fail'));
  row.appendChild(el('st-mark', r.ok ? '✓' : '✗'));
  row.appendChild(el('st-name', r.name));
  row.appendChild(el('st-peak', dB(r.peak)));
  body.appendChild(row);
  if (!r.ok) body.appendChild(el('st-err', r.problems.join(' · ')));
  body.scrollTop = body.scrollHeight;
}

export async function runSelfTest() {
  const t0 = performance.now();
  const panel = makePanel();
  const body = panel.querySelector('#stBody');
  const summary = panel.querySelector('#stSummary');
  await presetBankReady();   // seeding the repo banks is asynchronous: the selector must be complete before counting

  // duplicate names in the bank (the preset lookup is flat, by name)
  const seen = new Set(), dups = [];
  for (const cat in FACTORY) for (const name in FACTORY[cat]) {
    if (seen.has(name)) dups.push(name); else seen.add(name);
  }
  if (dups.length) body.appendChild(el('st-err', 'Duplicate names in FACTORY: ' + dups.join(', ')));

  const results = [];
  let ok = 0;
  const push = r => { results.push(r); if (r.ok) ok++; addRow(body, r); ping('step=' + encodeURIComponent(r.name)); };   // the runner says which check was the last to finish if the page hangs
  // BATCHES (?batch=checks | ?batch=factory). Hundreds of OfflineAudioContexts in ONE page
  // hang it with no error — neither the timers nor the debugger respond: it got stuck at
  // render ~330, on any preset — because each one drags along its worklet thread and
  // it is not released in time (not even calling gc() every 5 renders). Each batch stays under
  // the limit and the runner (tools/run-selftest.mjs) runs each one in a fresh browser. Without
  // ?batch everything runs in a row on the same page, as before: it may not reach the end.
  const BATCH = new URLSearchParams(location.search).get('batch');
  const inBatch = t => !BATCH || BATCH === t;

  if (inBatch('checks')) {   // ---------- «checks» batch: everything but the factory bank ----------
  // static check: migration of v1 user presets (cutoff 0..1) -> v2 (Hz)
  {
    body.appendChild(el('st-cat', 'Static'));
    const m = migrateV1({ cutoff: 0.5, reso: 3 }), keep = migrateV1({ cutoff: 6000 });
    const okM = m.reso === 3 && Math.abs(m.cutoff - 632.5) < 2 && keep.cutoff === 6000;
    push({ name: 'preset migration v1→v2', peak: 0, ok: okM,
           problems: okM ? [] : ['migrateV1: ' + JSON.stringify([m, keep])] });
  }
  {
    // mixer (1.2.0): Mix A↔B and Ring as a crossfade → independent levels,
    // with the SAME coefficients: (1−ring)(1−mix), (1−ring)·mix and ring
    const problems = [], eq = (o, a, b) => o.levelA === a && o.levelB === b && !('mix' in o);
    const cases = [
      [migrateMix({ mix: 0.35 }), 0.65, 0.35, 'Mix only'],
      [migrateMix({ mix: 0.5, ring: 0.3 }), 0.35, 0.35, 'Mix + Ring'],
      [migrateMix({ ring: 0.8 }), 0.12, 0.08, 'Ring without Mix (the Mix 0.4 of the old base)'],
      [withPresetBase({ mix: 0 }), 1, 0, 'Mix 0 over the base'],
    ];
    for (const [o, a, b, what] of cases) if (!eq(o, a, b)) problems.push(what + ': ' + JSON.stringify(o));
    const newPreset = { levelB: 0.3, ring: 0.5 };
    if (migrateMix(newPreset) !== newPreset) problems.push('a preset with levels is left untouched');
    if (!('levelA' in withPresetBase({ cutoff: 1000 })) || withPresetBase({ cutoff: 1000 }).levelA !== PRESET_BASE.levelA) problems.push('no Mix or Ring: the base levels');
    if (Object.keys(withPresetBase({})).length) problems.push('{} is no longer Reset');
    for (const cat in FACTORY) for (const n in FACTORY[cat]) {
      const p = FACTORY[cat][n];
      if ('mix' in p) problems.push(n + ': factory preset with Mix');
      if (p.ring > 0 && !('levelA' in p && 'levelB' in p)) problems.push(n + ': Ring without levels (it would be read as an old one)');
    }
    push({ name: 'mixer migration (Mix/Ring → levels A, B, Ring)', peak: 0, ok: !problems.length, problems: problems.slice(0, 4) });
  }
  {
    // arpeggiator: 'up' sequence over 2 octaves sorted by pitch
    const a = new Arp({ S: { arpOct: '2' }, ctx: null });
    a.held = [{ id: 1, freq: 200, vel: 1 }, { id: 2, freq: 100, vel: 1 }];
    const seq = a._seq().map(n => n.freq).join(',');
    const okA = seq === '100,200,200,400';
    push({ name: 'arpeggiator (×2 oct sequence)', peak: 0, ok: okA, problems: okA ? [] : ['seq: ' + seq] });
  }
  {
    // arpeggiator Latch (2026-11-01, the Hold of hardware arps), no ctx: a live timer is faked so hold()
    // does not start one. With Latch the chord is the GESTURE (every key since the hands were off, even
    // the ones let go meanwhile) and it stays once every key is up; the next key starts a new chord;
    // a foreign note-off touches nothing; switching Latch off with no key down lets it go. Without
    // Latch the arpeggio is the keys held, and nothing stays.
    const problems = [], freqs = a => a._seq().map(n => n.freq).join(',');
    const a = new Arp({ S: { arpOct: '1', arpLatch: 'on' }, ctx: null });
    a.timer = 1;
    a.hold(1, 100, 1); a.hold(2, 200, 1); a.unhold(1);
    if (freqs(a) !== '100,200') problems.push('latch: letting one key go drops it from the chord (' + freqs(a) + ')');
    a.unhold(2);
    if (freqs(a) !== '100,200' || !a.latched) problems.push('latch: the chord does not stay once every key is up (' + freqs(a) + ')');
    a.unhold(99);
    if (freqs(a) !== '100,200') problems.push('latch: a foreign note-off touched the latched chord');
    a.hold(3, 300, 1);
    if (freqs(a) !== '300') problems.push('latch: a new key does not start a new chord (' + freqs(a) + ')');
    a.unhold(3);
    a.timer = null; a.e.S.arpLatch = 'off'; a.unlatch();
    if (a.latched || freqs(a) !== '') problems.push('latch off with no key down does not let the chord go');
    const b = new Arp({ S: { arpOct: '1', arpLatch: 'off' }, ctx: null });
    b.timer = 1;
    b.hold(1, 100, 1); b.hold(2, 200, 1); b.unhold(1);
    if (freqs(b) !== '200') problems.push('no latch: the arpeggio is not the keys held (' + freqs(b) + ')');
    b.timer = null; b.unhold(2);
    if (b.latched || freqs(b) !== '') problems.push('no latch: something stays after letting go');
    push({ name: 'arpeggiator Latch (the gesture stays · a new key starts a new chord · off lets it go)', peak: 0, ok: !problems.length, problems });
  }
  {
    // Common clock (Roadmap 7.0 · 0.4). (1) The arithmetic: exact grid, a new BPM
    // does not move the current beat, the first one to join sets the origin and the others
    // go to the grid. (2) In real time (the Arp and the Seq run on a timer: they do not
    // run offline), two engines on one context with _directOn intercepted:
    // playing by hand, the arpeggio sounds +30 ms after the key (no added delay) and
    // a Seq that comes in 130 ms later lands on ITS grid (|Δ| < 1 sample); with the
    // origin anchored the way the conductor anchors it, a key with a time (a
    // Player's) starts EXACTLY there, not wherever a timer falls; and after
    // going from 120 to 90 BPM the steps stay on the grid, with no gap or jump.
    const problems = [];
    const fake = { currentTime: 10 }, c = new Clock(fake);
    c.anchor('d', 10, 120);
    if (Math.abs(c.nextGrid(10.2, 0.25) - 10.25) > 1e-9 || Math.abs(c.nextGrid(10.25, 0.25) - 10.25) > 1e-9) problems.push('nextGrid: ' + c.nextGrid(10.2, 0.25) + ' / ' + c.nextGrid(10.25, 0.25));
    if (c.stepAt(10.37, 0.25) !== 2) problems.push('stepAt: ' + c.stepAt(10.37, 0.25));
    const b0 = c.beatAt(11.3); c.setBpm(90, 11.3);
    if (Math.abs(c.beatAt(11.3) - b0) > 1e-9 || Math.abs(c.beatLen() - 60 / 90) > 1e-12) problems.push('setBpm: the current beat jumps ' + (c.beatAt(11.3) - b0));
    const c2 = new Clock(fake), t1 = c2.join('a', 5.03, 0.25, 120), t2 = c2.join('b', 5.17, 0.5, 120);
    if (t1 !== 5.03 || Math.abs(t2 - 5.28) > 1e-9) problems.push('join: ' + t1 + ' / ' + t2);
    // Parts: the BPM knob only reaches the S of the chosen part; every part's tempo is the room's
    try {
      const scB = await createScene(new OfflineAudioContext(2, 128, SR), []);
      scB.parts[0].engine.set('bpm', 97);
      const bpms = scB.parts.map(p => p.engine.bpm);
      if (!bpms.every(b => b === 97)) problems.push('Parts: the room BPM does not reach all of them (' + bpms.join(', ') + ')');
    } catch (e2) { problems.push('Parts: ' + ((e2 && e2.message) || e2)); }
    let live = null;
    try {
      live = new AudioContext(); await live.resume();
      const mk = (S) => { const e = new AudioEngine(); e.ctx = live; e.ready = true; Object.assign(e.S, S); e.log = [];
        e._directOn = (id, f, v, when) => e.log.push(when); e._directOff = () => {}; e.allNotesOff = () => {}; return e; };
      const eA = mk({ arpMode: 'up', arpDiv: '1/16', bpm: 120 }), eB = mk({ seqOn: 'on', seqPat: '0 3 7 12', seqDiv: '1/8', bpm: 120 });
      const clk = clockOf(live), wait = ms => new Promise(r => setTimeout(r, ms));
      const tHold = live.currentTime; eA.noteOn('k', 220, 1);
      await wait(130); eB.noteOn('k', 110, 1);
      await wait(420);
      const off = (t, div) => { const x = (t - clk.origin) / (div * clk.beatLen()); return Math.abs(x - Math.round(x)) * div * clk.beatLen(); };
      if (!(Math.abs(eA.log[0] - (tHold + 0.03)) < 0.002)) problems.push('by hand: the arpeggio starts ' + ((eA.log[0] - tHold) * 1000).toFixed(1) + ' ms after the key (expected 30)');
      const dA = Math.max(...eA.log.map(t => off(t, 0.25))), dB = Math.max(...eB.log.map(t => off(t, 0.5)));
      if (!(eA.log.length >= 4 && eB.log.length >= 2)) problems.push('too few steps: Arp ' + eA.log.length + ' · Seq ' + eB.log.length);
      if (!(dA < 0.5 / SR && dB < 0.5 / SR)) problems.push('off the grid: Arp ' + (dA * SR).toFixed(2) + ' · Seq ' + (dB * SR).toFixed(2) + ' samples');
      eA.noteOff('k'); eB.noteOff('k');
      // the conductor anchors; a key with a time (beat 2) starts exactly there
      clk.anchor('director', live.currentTime + 0.05, 120);
      const eC = mk({ arpMode: 'up', arpDiv: '1/16', bpm: 120 }), when = clk.timeAt(2);
      eC.noteOn('j', 330, 1, when);
      await wait(1150);
      if (!(eC.log.length && Math.abs(eC.log[0] - when) < 0.5 / SR)) problems.push('player: the key with a time starts ' + (eC.log.length ? ((eC.log[0] - when) * 1000).toFixed(2) + ' ms' : 'never') + ' from its beat');
      // tempo change while running
      const nBefore = eC.log.length; clk.setBpm(90, live.currentTime); eC.S.bpm = 90;
      await wait(500);
      const after = eC.log.slice(nBefore), gaps = after.slice(1).map((t, i) => t - after[i]);
      const dC = Math.max(...after.map(t => off(t, 0.25)));
      if (!(after.length >= 3 && dC < 0.5 / SR && gaps.every(g => Math.abs(g - 0.25 * 60 / 90) < 1e-6))) problems.push('after 120 → 90 BPM: ' + after.length + ' steps, off the grid ' + (dC * SR).toFixed(2) + ' samples, gaps ' + gaps.map(g => (g * 1000).toFixed(1)).join(' ') + ' ms');
      eC.noteOff('j'); clk.leave('director');
      console.log('common clock: by hand +' + ((eA.log[0] - tHold) * 1000).toFixed(1) + ' ms · Arp/Seq off the grid ' + (dA * SR).toFixed(3) + ' / ' + (dB * SR).toFixed(3) + ' samples · player Δ ' + ((eC.log[0] - when) * SR).toFixed(3) + ' samples · after 90 BPM ' + (dC * SR).toFixed(3));
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally { if (live) live.close(); }
    push({ name: 'common clock (grid · BPM without jumps · Arp and Seq together · the player\'s key on its beat)', peak: 0, ok: !problems.length, problems });
  }
  {
    // sequencer: pattern parser (rests, invalid tokens, ± clamp, phase-2 suffixes, 16 cap)
    const p1 = parsePattern('0 3 7 12 . 7 3 .').map(s => s ? s.off : '.').join(',');
    const p2 = parsePattern('x 1.5 40 -40 7! 5~');
    const okP = p1 === '0,3,7,12,.,7,3,.'
      && p2[0] === null && p2[1] === null && p2[2].off === 24 && p2[3].off === -12
      && p2[4].off === 7 && p2[4].accent && p2[5].off === 5 && p2[5].tie
      && parsePattern('').length === 0
      && parsePattern(Array(20).fill('0').join(' ')).length === 16;
    push({ name: 'sequencer (pattern parser)', peak: 0, ok: okP, problems: okP ? [] : ['p1: ' + p1 + ' p2: ' + JSON.stringify(p2)] });
  }
  {
    // sequencer: chromatic transposition (root × 2^(semis/12))
    const okT = Math.abs(stepFreq(110, 12) - 220) < 1e-9 && stepFreq(110, 0) === 110
      && Math.abs(stepFreq(220, -12) - 110) < 1e-9 && Math.abs(stepFreq(261.63, 7) - 391.995) < 0.02;
    push({ name: 'sequencer (transposition)', peak: 0, ok: okT, problems: okT ? [] : ['stepFreq'] });
  }
  {
    // sequencer: last-note root, latch and retrig (no ctx, like the arp test)
    const problems = [];
    const q = new Seq({ S: { seqLatch: 'on', seqRetrig: 'on' }, ctx: null });
    q.held = [{ id: 1, freq: 100, vel: 1 }, { id: 2, freq: 200, vel: 0.8 }];
    if (q._root().freq !== 200) problems.push('last-note priority');
    q.unhold(2);
    if (q._root().freq !== 100) problems.push('back to the previous note');
    q.unhold(1);
    if (!q._root() || q._root().freq !== 100 || q._root().vel !== 1) problems.push('latch does not capture the last one');
    q.timer = 1; q.idx = 5; q.hold(3, 300, 1);   // branch with a live timer: does not touch ctx
    if (q.idx !== 0 || q._root().freq !== 300) problems.push('retrig does not restart the phrase');
    const q2 = new Seq({ S: { seqLatch: 'off', seqRetrig: 'off' }, ctx: null });
    q2.held = [{ id: 1, freq: 100, vel: 1 }];
    q2.unhold(1);
    if (q2._root() !== null) problems.push('without latch it should be left with no root');
    push({ name: 'sequencer (root/latch/retrig)', peak: 0, ok: !problems.length, problems });
  }
  {
    // units semitones ↔ degrees (2026-11-02): converting keeps the melody (what is outside the scale goes
    // to the nearest degree, a tie to the lower one), the way back is exact, scale → scale keeps the
    // degrees, accents/ties/slides/repeats and rests stay; and the arithmetic matches Seq.semis.
    const problems = [], I = SCALES.major;
    const c1 = convertPattern('0 3 7 12 . 7! 3/ .', 'semitones', 'minor');
    if (c1.pat !== '0 2 4 7 . 4! 2/ .' || c1.moved) problems.push('semitones → minor: «' + c1.pat + '» moved ' + c1.moved);
    const c2 = convertPattern(c1.pat, 'minor', 'semitones');
    if (c2.pat !== '0 3 7 12 . 7! 3/ .') problems.push('minor → semitones not exact: «' + c2.pat + '»');
    const c3 = convertPattern('0 3 7 12', 'semitones', 'major');
    if (c3.pat !== '0 1 4 7' || c3.moved !== 1) problems.push('semitones → major (Eb between D and E → D): «' + c3.pat + '» moved ' + c3.moved);
    if (convertPattern('0 2 4 7', 'major', 'dorian').pat !== '0 2 4 7') problems.push('scale → scale does not keep the degrees');
    if (convertPattern('-1 -3x2 12~', 'semitones', 'major').pat !== '-1 -2x2 7~') problems.push('negative / suffixed: «' + convertPattern('-1 -3x2 12~', 'semitones', 'major').pat + '»');
    for (let j = -14; j <= 24; j++) if (toDegrees(fromDegrees(j, I), I).deg !== j) { problems.push('degree ' + j + ' does not round-trip'); break; }
    const q = new Seq({ S: { seqNotes: 'major' }, ctx: null });
    for (let j = -7; j <= 14; j++) if (q.semis(j, 261.63) !== fromDegrees(j, I)) { problems.push('fromDegrees ≠ Seq.semis at ' + j); break; }
    push({ name: 'sequencer units (semitones ↔ degrees keeps the melody · back exact · scale → scale = a new mode)', peak: 0, ok: !problems.length, problems });
  }
  {
    // Chord root (2026-11-02, Seq «Chord»), no ctx: with it OFF the step has one root (the last key) as
    // always; ON, every key held is a root — in semitones the chord moves in parallel, on a scale it moves
    // INSIDE it around the lowest note (C-E-G in major: +3 degrees = F-A-C, +1 = D-F-A, a minor chord);
    // with Latch the whole gesture stays once every key is up; Latch off lets it go.
    const problems = [], hz = m => 440 * Math.pow(2, (m - 69) / 12), mid = f => Math.round(69 + 12 * Math.log2(f / 440));
    const notes = (q, off) => q._stepFreqs(off, q._roots()).map(mid).join(',');
    const C4E4G4 = q => { q.timer = 1; q.hold(1, hz(60), 1); q.hold(2, hz(64), 0.8); q.hold(3, hz(67), 0.9); };
    const off = new Seq({ S: { seqChord: 'off', seqNotes: 'semitones' }, ctx: null });
    C4E4G4(off);
    if (off._roots().length !== 1 || notes(off, 2) !== '69') problems.push('Chord off: not one root, the last key (' + notes(off, 2) + ')');
    const par = new Seq({ S: { seqChord: 'on', seqNotes: 'semitones' }, ctx: null });
    C4E4G4(par);
    if (notes(par, 2) !== '62,66,69') problems.push('Chord in semitones: +2 = ' + notes(par, 2) + ' (expected D F# A: 62,66,69)');
    const dia = new Seq({ S: { seqChord: 'on', seqNotes: 'major', seqLatch: 'on' }, ctx: null });
    C4E4G4(dia);
    if (notes(dia, 3) !== '65,69,72' || notes(dia, 4) !== '67,71,74' || notes(dia, 1) !== '62,65,69') problems.push('Chord on major: +3 ' + notes(dia, 3) + ' · +4 ' + notes(dia, 4) + ' · +1 ' + notes(dia, 1) + ' (expected F-A-C, G-B-D, D-F-A)');
    dia.unhold(2); dia.unhold(1); dia.unhold(3);
    if (dia._roots().length !== 3 || notes(dia, 0) !== '60,64,67') problems.push('Chord + Latch: the chord does not stay once every key is up (' + notes(dia, 0) + ')');
    const mono = new Seq({ S: { seqChord: 'on', seqNotes: 'semitones', mode: 'mono' }, ctx: null });
    C4E4G4(mono);
    if (mono._roots().length !== 1 || notes(mono, 2) !== '69') problems.push('Chord in Mono: not one root, the last key (' + notes(mono, 2) + ')');
    dia.timer = null; dia.e.S.seqLatch = 'off'; dia.latched = null; dia.latchedChord = null;
    if (dia._roots().length) problems.push('Chord: with nothing held nor latched there are still roots');
    push({ name: 'sequencer chord root (off = one root as always · parallel in semitones · diatonic on a scale · Latch keeps the chord · Mono plays one root)', peak: 0, ok: !problems.length, problems });
  }
  {
    // Panic means silence (fixed 2026-11-02): allNotesOff lets go of a LATCHED arpeggio or sequence too —
    // the arpeggiator's Latch (1.7.0) used to survive it and keep playing.
    const problems = [];
    try {
      const ctx = new OfflineAudioContext(2, SR, SR);
      const sc = await createScene(ctx, [{ arpMode: 'up', arpLatch: 'on' }]);
      const e = sc.parts[0].engine;
      e.arp.latched = [{ id: 1, freq: 220, vel: 1, from: 0 }]; e.arp.gesture = e.arp.latched.slice();
      e.seq.latched = { freq: 220, vel: 1 }; e.seq.latchedChord = [{ id: 1, freq: 220, vel: 1, from: 0 }];
      e.allNotesOff();
      if (e.arp.latched || e.arp.gesture.length) problems.push('the arpeggiator\'s latched chord survives allNotesOff');
      if (e.seq.latched || e.seq.latchedChord) problems.push('the sequencer\'s latched root / chord survives allNotesOff');
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    push({ name: 'panic lets go of latched arpeggios and sequences', peak: 0, ok: !problems.length, problems });
  }
  {
    // step marker: selection by the audio clock and pruning of expired steps
    const q = new Seq({ S: {}, ctx: { currentTime: 1.0 } });
    q.timer = 1;
    q.playQ = [{ i: 2, t0: 0.5, t1: 0.9 }, { i: 3, t0: 0.9, t1: 1.3 }, { i: 4, t0: 1.3, t1: 1.7 }];
    const a = q.playingStep();                               // t=1.0: prunes i=2, i=3 is sounding
    const q2 = new Seq({ S: {}, ctx: { currentTime: 0 } });  // stopped (no timer) → -1
    const okM = a === 3 && q.playQ.length === 2 && q2.playingStep() === -1;
    push({ name: 'sequencer (step marker)', peak: 0, ok: okM,
           problems: okM ? [] : ['playingStep: ' + a + ' len ' + q.playQ.length] });
  }
  {
    // phrase bank: valid tokens, ≤16 steps, some note, offsets in range, unique names
    const bad = [], names = new Set();
    for (const p of SEQ_PATTERNS) {
      const toks = p.pat.trim().split(/\s+/), st = parsePattern(p.pat);
      if (!toks.length || toks.length > 16) bad.push(p.name + ': length ' + toks.length);
      if (!toks.every(t => t === '.' || /^-?\d+(?:!|~|\/|x[1-4])*$/.test(t))) bad.push(p.name + ': invalid token');   // articulation suffixes (5.1)
      if (!st.some(Boolean)) bad.push(p.name + ': no notes');
      if (st.some((s, i) => s && s.off !== parseInt(toks[i], 10))) bad.push(p.name + ': offset out of range');
      if (!['1/4', '1/8', '1/16'].includes(p.div)) bad.push(p.name + ': div ' + p.div);
      if (p.bpm != null && !(p.bpm >= 40 && p.bpm <= 220)) bad.push(p.name + ': bpm ' + p.bpm);
      if (names.has(p.name)) bad.push(p.name + ': duplicate name'); names.add(p.name);
    }
    push({ name: 'sequencer (phrase bank)', peak: 0, ok: !bad.length, problems: bad });
  }
  {
    // WAV encoder: header and size (44 bytes + n·4 in 16-bit stereo)
    const blob = encodeWav([new Float32Array(128)], [new Float32Array(128)], 44100);
    const okW = blob.size === 44 + 128 * 4 && blob.type === 'audio/wav';
    push({ name: 'WAV encoder', peak: 0, ok: okW, problems: okW ? [] : ['blob: ' + blob.size + ' ' + blob.type] });
  }
  {
    // SFZ exporter: a minimal kit through the real path (2 offline renders →
    // trim + normalization → WAVs + .sfz text → zip). Default state:
    // filterEnvAmt=0 ⇒ 1 layer; A3..A4 grid ⇒ 2 samples.
    let r;
    try {
      loadState({});
      const kit = await makeSfzKit(structuredClone(engine.S), 'Selftest',
        { lo: 57, hi: 69, step: 12, hold: 0.3, maxDur: 1.2 });
      const regions = (kit.sfz.match(/<region>/g) || []).length;
      const okN = kit.samples.length === 2 && regions === 2 && kit.layers === 1;
      const okWav = kit.samples.every(s => s.bytes.length > 44 + 2000 &&
        s.bytes[0] === 0x52 && s.bytes[1] === 0x49 && s.bytes[2] === 0x46 && s.bytes[3] === 0x46);
      const okRef = kit.samples.every(s => kit.sfz.includes('sample=' + s.fname));
      const okRange = kit.sfz.includes('lokey=0') && kit.sfz.includes('hikey=127');
      const zip = new Uint8Array(await makeZip([
        { name: kit.slug + '.sfz', data: new TextEncoder().encode(kit.sfz) },
        ...kit.samples.map(s => ({ name: 'samples/' + s.fname, data: s.bytes })),
      ]).arrayBuffer());
      const okZip = zip[0] === 0x50 && zip[1] === 0x4b && zip[2] === 3 && zip[3] === 4;
      // PCM peak of the first sample: neither silent nor saturated (normalizes to −1 dB)
      const dvS = new DataView(kit.samples[0].bytes.buffer, kit.samples[0].bytes.byteOffset + 44);
      let pk = 0;
      for (let i = 0; i < (kit.samples[0].bytes.length - 44) / 2; i++) {
        const v = Math.abs(dvS.getInt16(i * 2, true)); if (v > pk) pk = v;
      }
      const okPk = pk > 327 && pk <= 32767;
      // MEASURED velocity layers: a preset whose velocity moves FM through the matrix (it used
      // to come out with ONE layer: only the filter env was looked at) gives ≥ 2, with the soft one raised in level
      loadState(FX.dxEpVel);
      const vl = await velocityLayers(structuredClone(engine.S), 1.2);
      const okVel = vl.layers.length >= 2 && vl.layers[0].gain > 1;
      console.log('sfz layers: Reset Δ ' + kit.timbre.toFixed(1) + ' dB →', kit.layers, '· DX E-Piano Δ ' + vl.timbre.toFixed(1), 'dB →', vl.layers.length, '(soft gain ×' + vl.layers[0].gain.toFixed(2) + ')');
      loadState({});
      const okS = okN && okWav && okRef && okRange && okZip && okPk && okVel;
      r = { name: 'SFZ exporter (render → sfz + zip · measured velocity layers)', peak: pk / 32767, ok: okS,
            problems: okS ? [] : ['n:' + okN + ' wav:' + okWav + ' ref:' + okRef +
                                  ' range:' + okRange + ' zip:' + okZip + ' peak:' + okPk + ' vel layers:' + okVel + ' (' + vl.layers.length + ')'] };
    } catch (e) {
      r = { name: 'SFZ exporter (render → sfz + zip)', peak: 0, ok: false,
            problems: ['exception: ' + ((e && e.message) || e)] };
    }
    push(r);
  }
  {
    // MIDI mapping: CC→value conversion (linear and log) and discrete zones
    const okM =
      Math.abs(ccToVal(PARAMS.cutoff, 1) - 20000) < 0.5 &&      // log: top end
      Math.abs(ccToVal(PARAMS.cutoff, 0) - 20) < 0.01 &&        // log: bottom end
      Math.abs(ccToVal(PARAMS.detuneA, 0.5)) < 1e-9 &&          // linear: center of ±50
      zoneOf(['a', 'b', 'c'], 0) === 'a' && zoneOf(['a', 'b', 'c'], 0.34) === 'b' &&
      zoneOf(['a', 'b', 'c'], 1) === 'c';
    push({ name: 'MIDI mapping (CC→value and zones)', peak: 0, ok: okM,
           problems: okM ? [] : ['ccToVal/zoneOf return unexpected values'] });
  }
  {
    // MIDI learn end to end: bind a CC, move a real control (continuous and
    // by zones), per-device persistence in localStorage and pickup mode
    const prevDev = getDevice();
    const K = 'subsdj.midimap.v1:selftest';
    localStorage.removeItem(K);
    setDevice('selftest');                        // clean (factory) map for the fake device
    armLearn('reso'); learnCapture(33);
    applyCC(33, 1);
    const okBind = Math.abs(CONTROLS.reso.get() - 24) < 0.11;   // top of the range (step 0.1)
    armLearn('waveA'); learnCapture(34);
    applyCC(34, 0.3);                             // zone 3 of 9 → 'sine' (9 waves since Metal: 0.3·9 = 2.7 → index 2)
    const okZone = CONTROLS.waveA.get() === 'sine';
    const okFree = applyCC(99, 1) === false;      // an unbound CC is not consumed
    setDevice('selftest');                        // rereads from localStorage: the binding survives
    const okPersist = !!getMap().ccs[33] && getMap().ccs[33].id === 'reso' && !getMap().ccs[71];
    getMap().pickup = true;                       // pickup: far away and without crossing it does NOT jump…
    CONTROLS.levelB.set(0.5);
    armLearn('levelB'); learnCapture(35);
    applyCC(35, 0.9);
    const okHold = Math.abs(CONTROLS.levelB.get() - 0.5) < 1e-9;
    applyCC(35, 0.4);                             // …but crossing 0.5 it catches
    const okCross = Math.abs(CONTROLS.levelB.get() - 0.4) < 1e-9;
    // a map saved before the mixer (CC → 'mix') still moves its successor
    localStorage.setItem(K, JSON.stringify({ pickup: false, ccs: { 36: { id: 'mix', lo: 0, hi: 1 } } }));
    setDevice('selftest');
    const okRen = !!getMap().ccs[36] && getMap().ccs[36].id === 'levelB';
    localStorage.removeItem(K);
    setDevice(prevDev);                           // restores the user's real map
    const okL = okBind && okZone && okFree && okPersist && okHold && okCross && okRen;
    push({ name: 'MIDI learn (bind · zones · persistence · pickup · renamed keys)', peak: 0, ok: okL,
           problems: okL ? [] : ['bind:' + okBind + ' zone:' + okZone + ' free:' + okFree +
                                 ' persist:' + okPersist + ' pickup:' + okHold + '/' + okCross + ' mix→levelB:' + okRen] });
  }
  {
    // MIDI actions on the bank: ‹ › on the rising edge and program change
    const prevDev = getDevice();
    const K = 'subsdj.midimap.v1:selftest2';
    localStorage.removeItem(K);
    setDevice('selftest2');
    const nav = navIds(), n = nav.length;         // ‹ › and program change walk the library in order
    const i0 = Math.max(0, nav.indexOf(currentPresetId()));
    const at = i => nav[((i % n) + n) % n];
    armLearn('presetNext'); learnCapture(36);
    applyCC(36, 1);                               // press (127) → next preset
    const okStep = currentPresetId() === at(i0 + 1);
    applyCC(36, 1);                               // held: does NOT repeat
    const okOnce = currentPresetId() === at(i0 + 1);
    applyCC(36, 0); applyCC(36, 1);               // release and press → advances again
    const okEdge = currentPresetId() === at(i0 + 2);
    loadPresetIndex(i0 + 130);                    // program change: modulo the library size
    const okPC = currentPresetId() === at(i0 + 130);
    localStorage.removeItem(K);
    setDevice(prevDev);
    const okA = okStep && okOnce && okEdge && okPC;
    push({ name: 'MIDI actions (bank: ‹ › and program change)', peak: 0, ok: okA,
           problems: okA ? [] : ['step:' + okStep + ' once:' + okOnce + ' edge:' + okEdge + ' pc:' + okPC] });
  }
  {
    // screens (fixed panel): each tab is its own .screen, in the order of
    // SCREENS, and every .panel lives inside one. Switching tabs shows
    // EXACTLY its body (computed style), marks the tab and is remembered;
    // the shared modules (data-slot) move to the slot of the screen that
    // declares it and are visible; the header with the presets is on all of them. NOTHING
    // CLIPPED: the instrument measures what it measures (1920 × 1000) and the bands
    // hide what overflows, so one control too many would be hidden
    // silently — neither the instrument nor any band may overflow. The list
    // on the Presets screen reflects the bank and a click loads through the same
    // path as the selector and is marked as current.
    body.appendChild(el('st-cat', 'Screens'));
    const bodies = [...document.querySelectorAll('.screen')];
    const title = p => ([...(p.querySelector('h2')?.childNodes || [])].filter(n => n.nodeType === 3).map(n => n.textContent).join('') || p.id || '?').trim();   // without the LED or the «?»
    const problems = [];
    if (bodies.map(b => b.dataset.screenBody).join() !== SCREENS.join()) problems.push('bodies: ' + bodies.map(b => b.dataset.screenBody).join() + ' ≠ ' + SCREENS.join());
    const orphans = [...document.querySelectorAll('.panel')].filter(p => !p.closest('.screen')).map(title);
    if (orphans.length) problems.push('outside any screen: ' + orphans.join(', '));
    const bar = document.getElementById('presetBar'), inst = document.getElementById('inst');
    const over = (e, tol = 1) => e.scrollWidth > e.clientWidth + tol || e.scrollHeight > e.clientHeight + tol;
    const before = currentScreen();
    for (const s of SCREENS) {
      showScreen(s);
      const shown = bodies.filter(b => getComputedStyle(b).display !== 'none').map(b => b.dataset.screenBody);
      if (shown.join() !== s) problems.push(s + ': showing ' + (shown.join(', ') || 'none'));
      if (localStorage.getItem('subsdj.screen.v1') !== s) problems.push(s + ': not remembered');
      if (!document.querySelector('#screenTabs button.active[data-screen="' + s + '"]')) problems.push(s + ': tab not marked');
      for (const m of document.querySelectorAll('[data-slot]')) {
        const host = document.querySelector('.screen[data-screen-body="' + s + '"] [data-slot-host="' + m.dataset.slot + '"]');
        if (host && (m.parentElement !== host || !m.offsetParent)) problems.push(s + ': «' + m.dataset.slot + '» is not in its slot');
      }
      if (getComputedStyle(bar).display === 'none') problems.push(s + ': no preset bar');
      if (inst && over(inst)) problems.push(s + ': the instrument overflows (' + inst.scrollWidth + '×' + inst.scrollHeight + ')');
      for (const b of document.querySelectorAll('.screen[data-screen-body="' + s + '"] .band'))
        if (over(b)) problems.push(s + ': band ' + (b.id || '?') + ' clips (' + b.scrollWidth + '×' + b.scrollHeight + ' in ' + b.clientWidth + '×' + b.clientHeight + ')');
      // a module that spills out treads on its neighbor or gets cut by the band (those that scroll, like the Library, do not count)
      for (const p of document.querySelectorAll('.screen[data-screen-body="' + s + '"] .panel'))
        if (p.offsetParent && !/auto|scroll/.test(getComputedStyle(p).overflow) && over(p))
          problems.push(s + ': the module ' + title(p) + ' spills out (' + p.scrollWidth + '×' + p.scrollHeight + ' in ' + p.clientWidth + '×' + p.clientHeight + ')');
    }
    showScreen('presets');
    const items = [...document.querySelectorAll('#presetList .pl-item')];
    if (!items.length || items.length !== library.items().length) problems.push('list: ' + items.length + ' items vs ' + library.items().length + ' in the library');
    const target = items.find(b => !b.classList.contains('scene') && b.dataset.id !== currentPresetId());   // a preset (scenes load something else)
    if (target) {
      target.click();
      const curs = document.querySelectorAll('#presetList .pl-item.cur');
      if (currentPresetId() !== target.dataset.id || curs.length !== 1 || curs[0] !== target) problems.push('click does not load/mark (' + currentPresetId() + ')');
    }
    showScreen(before);
    push({ name: 'screens (fixed panel · slots · memory · nothing clipped · preset list)', peak: 0, ok: !problems.length, problems });
  }
  {
    // Elastic frame (ui/frame.js): a window of another shape than the base grows the side with room to
    // spare instead of leaving bars. (1) The rule: 16:9 full screen fills in height, a wide tab in
    // width, never both, never past the caps, never a px over the window, and a small window is the base
    // at MIN_ZOOM. (2) The layout at the three extremes — widest, tallest and both: on every screen nothing
    // overflows or clips, the bands keep their height (only the keyboard takes the height) and fill the width.
    const problems = [], inst = document.getElementById('inst'), kb = document.getElementById('kbWrap');
    const sz = (iw, ih) => { const f = frameSize(iw, ih); return f.w + '×' + f.h + '@' + f.zoom.toFixed(3); };
    const want = [[1920, 1000, '1920×1000@1.000'], [1920, 1080, '1920×1080@1.000'], [2560, 1440, '1920×1080@1.333'], [2560, 1300, '1969×1000@1.300'],
                  [2050, 1000, '2050×1000@1.000'], [3440, 1440, MAX_W + '×1000@1.440'], [1600, 1200, '1920×' + MAX_H + '@0.833'], [800, 600, '1920×1000@0.600']];
    for (const [iw, ih, w] of want) if (sz(iw, ih) !== w) problems.push(iw + '×' + ih + ' → ' + sz(iw, ih) + ' (expected ' + w + ')');
    for (let iw = 700; iw <= 4000; iw += 137) for (let ih = 500; ih <= 2200; ih += 91) {
      const f = frameSize(iw, ih);
      if (f.zoom > MIN_ZOOM && (f.w * f.zoom > iw + 0.01 || f.h * f.zoom > ih + 0.01)) problems.push(iw + '×' + ih + ': the object is larger than the window');
      if (f.w > FRAME_W && f.h > FRAME_H) problems.push(iw + '×' + ih + ': grows on both sides');
    }
    const over = (e, tol = 1) => e.scrollWidth > e.clientWidth + tol || e.scrollHeight > e.clientHeight + tol;
    const before = currentScreen();
    const bandH = () => [...document.querySelectorAll('.screen:not([hidden]) .band:not(.band-full)')].map(b => b.id + ' ' + b.offsetHeight).join();
    try {
      for (const s of SCREENS) {
        forceFrame(FRAME_W, FRAME_H); showScreen(s);
        const h0 = bandH(), kb0 = kb.offsetHeight;
        for (const [w, h] of [[MAX_W, FRAME_H], [FRAME_W, MAX_H], [MAX_W, MAX_H]]) {
          forceFrame(w, h); showScreen(s);   // both fire resize: canvases and keys refit
          const at = s + ' at ' + w + '×' + h + ': ';
          if (over(inst)) problems.push(at + 'the instrument overflows (' + inst.scrollWidth + '×' + inst.scrollHeight + ')');
          if (bandH() !== h0) problems.push(at + 'the bands changed height (' + bandH() + ' ≠ ' + h0 + ')');
          if (kb.offsetHeight !== kb0 + h - FRAME_H) problems.push(at + 'the keyboard is ' + kb.offsetHeight + ' px tall (expected ' + (kb0 + h - FRAME_H) + ')');
          for (const b of document.querySelectorAll('.screen:not([hidden]) .band')) {
            if (over(b)) problems.push(at + 'band ' + (b.id || '?') + ' clips');
            const bw = b.closest('.screen').clientWidth;   // (Design scrolls: its bands leave the scrollbar's gutter free)
            if (Math.abs(b.offsetWidth - bw) > 1 || Math.abs(bw - (w - 20)) > 12) problems.push(at + 'band ' + (b.id || '?') + ' is ' + b.offsetWidth + ' px wide (expected ' + bw + ', of ' + (w - 20) + ')');
          }
          for (const p of document.querySelectorAll('.screen:not([hidden]) .panel'))
            if (p.offsetParent && !/auto|scroll/.test(getComputedStyle(p).overflow) && over(p)) problems.push(at + 'a module spills out (' + (p.querySelector('h2')?.textContent.trim() || p.id) + ')');
        }
      }
    } finally { forceFrame(); showScreen(before); }
    push({ name: 'elastic frame (the side with room to spare grows, up to its cap · bands keep their height, the keyboard takes it · nothing clips)', peak: 0, ok: !problems.length, problems });
  }
  {
    // Header (2026-11-01): the buttons are ICONS with a fast tooltip of their own (ui/tips.js) and a
    // clock holds BPM and swing (ui/clock.js). (1) Every icon button has its SVG, an aria-label and a
    // tooltip text, and no title left (the browser's tooltip would show up as well). (2) Hovering
    // shows #hdrTip at once with that text; a title written later (Save, Undo…) moves into it; leaving
    // hides it. (3) ONE line with the Parts on, with room to spare. (4) The clock: what the controls
    // set is shown and reaches the engine; typing (double-click + Enter) sets it, Esc cancels, the swing
    // is typed in percent, out of range is clamped; BPM and swing are no longer knobs in the modules.
    const NAME = 'header (icon buttons with a fast tooltip · one line with the Parts on · clock: BPM and swing set, typed, Esc cancels)';
    const problems = [], wait = ms => new Promise(r => setTimeout(r, ms)), isOn = () => document.body.classList.contains('parts');
    const hdr = document.querySelector('header'), wasOn = isOn(), keepBpm = CONTROLS.bpm && CONTROLS.bpm.get(), keepSw = CONTROLS.swing && CONTROLS.swing.get();
    const mid = document.getElementById('midiLearnBtn'), tip0 = mid && mid.dataset.tip;
    try {
      // (1) after a turn of the event loop: the observer moves a title that was JUST written (loading a
      // preset rewrites Save's) in a microtask, and the previous check ends without yielding
      await wait(0);
      const icons = [...hdr.querySelectorAll('.btn.hico')];
      if (icons.length < 14) problems.push('only ' + icons.length + ' icon buttons in the header (expected 14: ‹ › save, save as, file, undo, redo, compare, tap, MIDI map, record, parts, reset, panic)');
      for (const b of icons) {
        const id = b.id || '?';
        if (!b.querySelector('svg')) problems.push(id + ': no icon');
        if (!b.getAttribute('aria-label')) problems.push(id + ': no aria-label');
        if (b.hasAttribute('title')) problems.push(id + ': keeps a title (two tooltips)');
        if (!(b.dataset.tip || '').trim()) problems.push(id + ': no tooltip text');
        if (b.textContent.trim() && b.id !== 'recBtn') problems.push(id + ': still has text («' + b.textContent.trim() + '»)');
      }
      // (2) through the pointer's path
      const tipEl = document.getElementById('hdrTip');
      mid.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
      if (!tipEl || tipEl.hidden || !tipEl.textContent.startsWith('MIDI map')) problems.push('hovering MIDI map does not show its tooltip (' + (tipEl ? tipEl.textContent : 'no #hdrTip') + ')');
      mid.title = 'Selftest: a title written later'; await wait(0);
      if (mid.hasAttribute('title') || mid.dataset.tip !== 'Selftest: a title written later' || !(tipEl && tipEl.textContent.includes('written later'))) problems.push('a title written later does not move into the tooltip');
      hdr.dispatchEvent(new PointerEvent('pointerleave'));
      if (tipEl && !tipEl.hidden) problems.push('the tooltip does not hide when leaving the header');
      // (3)
      if (!wasOn) { document.getElementById('partsBtn').click(); for (let i = 0; i < 50 && !isOn(); i++) await wait(100); }
      if (!isOn()) problems.push('the Parts do not turn on');
      else {
        const sp = hdr.querySelector('.sp');
        if (hdr.scrollWidth > hdr.clientWidth + 1) problems.push('with the Parts on the header overflows (' + hdr.scrollWidth + ' in ' + hdr.clientWidth + ')');
        if (!sp || sp.offsetWidth < 4) problems.push('with the Parts on there is no room left in the header (' + (sp ? sp.offsetWidth : '?') + ' px · ' + [...hdr.children].map(e => (e.id || e.className) + ' ' + e.offsetWidth).join(', ') + ')');
      }
      // (4)
      const cb = document.getElementById('clkBpm'), cs = document.getElementById('clkSwing'), shown = c => c.querySelector('.val').textContent;
      if (document.querySelector('[data-knob="bpm"], [data-knob="swing"]')) problems.push('BPM / swing are still knobs in a module');
      if (!cb || !cs || CONTROLS.bpm.el !== cb || CONTROLS.swing.el !== cs) problems.push('BPM / swing are not registered on the clock');
      else {
        CONTROLS.bpm.set(97); CONTROLS.swing.set(0.6);
        if (shown(cb) !== '97' || shown(cs) !== '60%') problems.push('the clock does not show what is set (' + shown(cb) + ' · ' + shown(cs) + ')');
        if (Math.abs(part().bpm - 97) > 1e-9) problems.push('the engine does not get the BPM (' + part().bpm + ')');
        const type = (cell, text, key) => {
          cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
          const f = cell.querySelector('input'); if (!f) return false;
          f.value = text; f.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
          return true;
        };
        if (!type(cb, '133', 'Enter') || CONTROLS.bpm.get() !== 133) problems.push('typing 133 + Enter in the clock gives ' + CONTROLS.bpm.get());
        type(cb, '150', 'Escape');
        if (CONTROLS.bpm.get() !== 133 || cb.querySelector('input') || shown(cb) !== '133') problems.push('Esc does not cancel the typing (' + CONTROLS.bpm.get() + ' · «' + shown(cb) + '»)');
        type(cs, '62', 'Enter');
        if (Math.abs(CONTROLS.swing.get() - 0.62) > 1e-9) problems.push('typing 62 in the swing gives ' + CONTROLS.swing.get());
        type(cb, '999', 'Enter');
        if (CONTROLS.bpm.get() !== PARAMS.bpm.max) problems.push('a typed BPM out of range is not clamped (' + CONTROLS.bpm.get() + ')');
      }
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally {
      if (mid && tip0) mid.title = tip0;
      if (keepBpm !== undefined) CONTROLS.bpm.set(keepBpm);
      if (keepSw !== undefined) CONTROLS.swing.set(keepSw);
      if (!wasOn && isOn()) { document.getElementById('partsBtn').click(); for (let i = 0; i < 50 && isOn(); i++) await wait(100); }
    }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }
  {
    // Nothing clipped WITH THE PARTS (2026-10-25). The screens check looks with the
    // Parts off, and then the scene modules are empty or «off»: with them on,
    // the Player spilled into the Arrangement in all its modes and the Part Mixer cut off each
    // part's M and the Room's Layer checkbox without anything failing. Here: Parts
    // on, every player mode, and no Sequencing module or band spills out.
    const NAME = 'nothing clipped with the Parts (Part Mixer · Player in every mode · Arrangement)';
    const wait = ms => new Promise(r => setTimeout(r, ms)), isOn = () => document.body.classList.contains('parts');
    const over = (e, tol = 1) => e.scrollWidth > e.clientWidth + tol || e.scrollHeight > e.clientHeight + tol;
    const title = p => ([...(p.querySelector('h2')?.childNodes || [])].filter(n => n.nodeType === 3).map(n => n.textContent).join('') || p.id || '?').trim();
    const before = currentScreen(), wasOn = isOn(), bad = new Map(), problems = [];
    try {
      showScreen('sequencing');
      if (!wasOn) { document.getElementById('partsBtn').click(); for (let i = 0; i < 50 && !isOn(); i++) await wait(100); }
      if (!isOn()) problems.push('the Parts do not turn on');
      else {
        const btns = [...document.querySelectorAll('#playerMode button')], mode0 = btns.find(b => b.classList.contains('active'));
        for (const b of btns) {
          b.click();
          for (const p of document.querySelectorAll('.screen[data-screen-body="sequencing"] .panel, .screen[data-screen-body="sequencing"] .band'))
            if (p.offsetParent && over(p)) {
              const k = (p.classList.contains('band') ? 'band ' + (p.id || '?') : title(p)) + ' (' + p.scrollWidth + '×' + p.scrollHeight + ' in ' + p.clientWidth + '×' + p.clientHeight + ')';
              bad.set(k, [...(bad.get(k) || []), b.dataset.pm]);
            }
        }
        if (mode0) mode0.click();
      }
      for (const [k, modes] of bad) problems.push(k + ' spills out · modes: ' + modes.join(', '));
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally {
      if (!wasOn && isOn()) document.getElementById('partsBtn').click();
      showScreen(before);
    }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }
  {
    // canvas: the on-screen size is set ONLY by the CSS. fitCanvas sets the
    // backing store to size × dpr × zoom; if a canvas box took that
    // backing store as its natural width, each redraw would enlarge it another
    // ×dpr×zoom until it blew up (it happened on a 4K at 150 %: zoom 1.3 × dpr 1.5;
    // here, with dpr 1 and zoom ≤ 1, it does not grow, which is why the RULE is tested and not the
    // symptom): the backing store of every visible canvas is tripled, on every
    // screen, and its box must not move.
    const problems = [];
    const before = currentScreen();
    for (const s of SCREENS) {
      showScreen(s);
      for (const c of document.querySelectorAll('#inst canvas')) {
        if (!c.offsetParent) continue;
        const w0 = c.clientWidth, h0 = c.clientHeight, bw = c.width, bh = c.height;
        c.width = bw * 3 + 7; c.height = bh * 3 + 7;
        if (c.clientWidth !== w0 || c.clientHeight !== h0) problems.push(s + ': #' + c.id + ' ' + w0 + '×' + h0 + ' → ' + c.clientWidth + '×' + c.clientHeight);
        c.width = bw; c.height = bh;
      }
    }
    showScreen(before);   // triggers resize: the canvases are redrawn
    push({ name: 'canvas: the size is set by the CSS, not the backing store (no loop with dpr × zoom)', peak: 0, ok: !problems.length, problems });
  }
  {
    // dependencies (ui/deps.js): whatever does NOTHING with the current
    // settings is dimmed in place, with its reason. Every rule points at something that
    // exists (renaming an h2 or a control would silence it without warning; the
    // scene ones point at knobs that are born with the Parts) and a few sample
    // cases through the controls path: each one starts from Reset, touches
    // its own thing and looks at the reason (a fragment) or that it is live (null). Dimmed is not
    // blocked: the control can still be touched.
    const problems = [];
    for (const [what] of RULES) if (!/data-key/.test(what) && !depTargets(what).length) problems.push('rule without a target: ' + what);
    const keep = snapshot(), C = CONTROLS;
    const off = what => { const t = depTargets(what)[0]; return t ? (t.dataset.off || null) : 'NO TARGET'; };
    const testCase = (label, setup, checks) => {
      loadState({}); setup(); refreshDeps();
      for (const [what, want] of checks) {
        const got = off(what), ok = want === null ? got === null : !!(got && got.includes(want));
        if (!ok) problems.push(label + ': ' + what + ' → ' + (got || 'live') + ' (expected ' + (want || 'live') + ')');
      }
    };
    testCase('Reset', () => {}, [['sec:Osc A', null], ['sec:Osc B', 'Level B'], ['pulseWidth', 'Square'], ['spread', 'Supersaw'],
      ['sec:FM', 'Sine'], ['sec:FM4', 'FM4'], ['sec:Wavetable', 'Wavetable'], ['sec:Wave Editor', 'Wavetable'],
      ['noiseColor', 'Noise'], ['vocVowel', 'Mix at 0'], ['resMat', 'Mix at 0'], ['fa', 'Amount'], ['fenvMode', 'Amount'],
      ['hitGap', 'hit'], ['pitchEnvDec', 'Amt'], ['monoTrig', 'Mono'], ['uniDetune', '1 voice'], ['cutLfoSpd', 'Level'], ['lfoFade', 'vibrato'],
      ['mx1dst', 'free'], ['mx1amt', 'free'], ['flSpd', 'Flanger at 0'], ['flFb', 'Flanger at 0'], ['distType', 'Dist at 0'], ['distKeep', 'nothing'],
      ['chSpd', 'Amount'], ['dlyTime', 'Amount'],
      ['bpm', 'tempo'], ['reverbSize', 'Mix'], ['shimInt', 'Mix'], ['arpGate', 'Off'], ['seqGate', 'Off'],
      ['#seqCanvas', 'Off'], ['sec:Wave Sequence', 'Wavetable'], ['sec:Unison', null], ['levelB', null], ['cutoff', null]]);
    testCase('Osc B halfway: B sounds (square)', () => C.levelB.set(0.5), [['sec:Osc B', null], ['pulseWidth', null], ['pwmLfoLvl', null], ['pwmLfoSpd', 'Level']]);
    testCase('B only: A goes dim', () => { C.levelA.set(0); C.levelB.set(1); }, [['sec:Osc A', 'Level A'], ['sec:Osc B', null]]);
    testCase('Ring only: both sound (A×B)', () => { C.levelA.set(0); C.ring.set(1); }, [['sec:Osc A', null], ['sec:Osc B', null]]);
    testCase('Sine without index', () => C.waveA.set('sine'), [['sec:FM', null], ['fmIndex', null], ['fmRatio', 'Index'], ['fmFb', 'Index']]);
    testCase('Sine with index', () => { C.waveA.set('sine'); C.fmIndex.set(2); }, [['fmRatio', null], ['fmFb', null]]);
    testCase('Sine + env → FM index', () => { C.waveA.set('sine'); C.mx1src.set('env'); C.mx1dst.set('fm'); C.mx1amt.set(0.5); },
      [['fmRatio', null], ['mx1dst', null], ['fenvMode', null], ['fa', 'Amp Env']]);
    testCase('FM4 only: the FM module goes dim (FM4 has its own Feedback)', () => C.waveA.set('fm4'), [['sec:FM', 'Sine'], ['sec:FM4', null], ['fm4R2', null], ['fm4Fb', null], ['fm4S1', 'Decay at ∞'], ['fm4S2', null]]);
    testCase('FM4 with op 3 muted', () => { C.waveA.set('fm4'); C.fm4L3.set(0); }, [['fm4R3', 'level 0'], ['fm4D3', 'level 0'], ['fm4V3', 'level 0'], ['fm4A3', 'level 0'], ['fm4S3', 'level 0'], ['fm4K3', 'level 0'], ['#fm4Fix3Ctl', 'level 0'], ['fm4R2', null], ['fm4V2', null], ['fm4Fb', null]]);
    testCase('FM4 with op 4 muted: its Feedback goes dim too', () => { C.waveA.set('fm4'); C.fm4L4.set(0); }, [['fm4Fb', 'level 0'], ['fm4R3', null]]);
    testCase('Mono', () => C.mode.set('mono'), [['monoTrig', null]]);
    // Dist · Flanger: ONE per part — a per-note source can't reach it; a part-level one can, even with the knob at 0
    testCase('Velocity → Dist: a per-note source can\'t reach the part\'s insert', () => { C.mx1src.set('vel'); C.mx1dst.set('dist'); C.mx1amt.set(1); },
      [['mx1dst', 'one for the whole part'], ['mx1amt', 'one for the whole part'], ['distType', 'Dist at 0']]);
    testCase('Steps 1 → Dist with the knob at 0: alive', () => { C.mx1src.set('st1'); C.mx1dst.set('dist'); C.mx1amt.set(1); },
      [['mx1dst', null], ['distType', null], ['distKeep', null], ['sec:Steps', null]]);
    testCase('Flanger on, its LFO in tempo', () => { C.flAmt.set(0.5); C.flSync.set('1 bar'); },
      [['flFb', null], ['flShape', null], ['flSpd', 'tempo'], ['bpm', null]]);
    testCase('Flanger with Depth 0: its LFO does nothing', () => { C.flAmt.set(0.5); C.flDepth.set(0); },
      [['flDelay', null], ['flShape', 'Depth'], ['flSpd', 'Depth']]);
    testCase('LFO → Flanger with the flanger at 0', () => { C.mx1src.set('lfoCut'); C.mx1dst.set('flanger'); C.mx1amt.set(0.5); },
      [['mx1dst', 'Flanger']]);
    testCase('Seq in Poly: Chord live', () => C.asMode.set('seq'), [['#seqChordCtl', null]]);
    testCase('Seq in Mono: Chord dims (one voice, no chord)', () => { C.asMode.set('seq'); C.mode.set('mono'); }, [['#seqChordCtl', 'Mono'], ['#seqPatSel', null]]);
    testCase('Wavetable without «user»', () => C.waveA.set('wavetable'), [['sec:Wavetable', null], ['sec:Wave Editor', 'user'], ['sec:Wave Sequence', null], ['wsDiv', 'Off']]);
    testCase('Wavetable «user»', () => { C.waveA.set('wavetable'); C.wtSet.set('user'); }, [['sec:Wave Editor', null]]);
    testCase('Wavetable on A alone: B\'s table and Morph dim', () => C.waveA.set('wavetable'), [['wtSet', null], ['wtPos', null], ['wtSetB', 'B'], ['wtPosB', 'B']]);
    testCase('Wavetable on both, B following', () => { C.waveA.set('wavetable'); C.waveB.set('wavetable'); C.levelB.set(0.5); C.mx1src.set('env'); C.mx1dst.set('wtB'); C.mx1amt.set(0.5); },
      [['wtSetB', null], ['wtPosB', 'follows'], ['mx1dst', 'follows']]);
    testCase('Wavetable on both, B on its own table', () => { C.waveA.set('wavetable'); C.waveB.set('wavetable'); C.levelB.set(0.5); C.wtSetB.set('metallic'); C.mx1src.set('env'); C.mx1dst.set('wtB'); C.mx1amt.set(0.5); },
      [['wtPosB', null], ['mx1dst', null], ['wtPos', null]]);
    testCase('Wavetable on B alone with its own table: A\'s Morph and the Wave Sequence have nothing to move', () => { C.waveB.set('wavetable'); C.levelB.set(0.5); C.wtSetB.set('user'); },
      [['wtPos', 'only B'], ['wtPosB', null], ['sec:Wave Sequence', 'only B'], ['sec:Wave Editor', null]]);
    testCase('Supersaw', () => C.waveA.set('supersaw'), [['phaseA', 'Supersaw'], ['spread', null], ['sec:Unison', 'Supersaw']]);
    testCase('Unison', () => C.uniVoices.set('3'), [['uniDetune', null]]);
    testCase('Notch', () => C.filterType.set('notch'), [['morph', 'LP↔HP'], ['filterSlope', 'Notch']]);
    testCase('BP', () => C.filterType.set('bp'), [['morph', 'LP↔HP'], ['filterSlope', null]]);
    testCase('Filter Env linked', () => C.filterEnvAmt.set(2000), [['fenvMode', null], ['fa', 'Amp Env']]);
    testCase('Filter Env own', () => { C.filterEnvAmt.set(2000); C.fenvMode.set('own'); }, [['fa', null], ['fr', null]]);
    testCase('Vocal and resonator', () => { C.vocAmt.set(0.5); C.resAmt.set(0.5); }, [['vocVowel', null], ['vocAtk', null], ['resDecay', null]]);
    testCase('Matrix to Wavetable without a wavetable', () => { C.mx2src.set('lfoCut'); C.mx2dst.set('wt'); C.mx2amt.set(0.5); },
      [['mx2dst', 'Wavetable'], ['mx2amt', 'Wavetable'], ['cutLfoSpd', 'Level'], ['lfoPhase', 'in use']]);
    testCase('Raw LFO in the matrix', () => { C.mx2src.set('lfoCut'); C.mx2dst.set('pan'); C.mx2amt.set(0.5); },
      [['cutLfoSpd', null], ['cutLfoShape', null], ['lfoPhase', null], ['mx2dst', null]]);
    testCase('Slot with a source and amount 0', () => C.mx3src.set('vel'), [['mx3dst', 'amount 0'], ['mx3amt', null]]);
    testCase('Drift (voice)', () => { C.mx1src.set('drift'); C.mx1amt.set(0.3); }, [['mxDriftSpd', null]]);
    testCase('Vibrato with fade', () => C.freqLfoLvl.set(20), [['freqLfoSpd', null], ['lfoFade', null], ['lfoPhase', null]]);
    testCase('Free delay', () => C.dlyAmt.set(0.3), [['dlyTime', null], ['dlyDamp', null], ['bpm', 'tempo']]);
    testCase('Synced delay', () => { C.dlyAmt.set(0.3); C.dlySync.set('1/4'); }, [['dlyTime', 'synced'], ['bpm', null]]);
    testCase('Arpeggiator', () => C.arpMode.set('up'), [['arpGate', null], ['bpm', null]]);
    testCase('Reverb with shimmer', () => { C.reverbMix.set(0.3); C.shimAmt.set(0.4); }, [['reverbSize', null], ['shimInt', null], ['#freezeBtn', 'Plate only']]);
    testCase('Plate reverb', () => { C.reverbMix.set(0.3); C.reverbType.set('plate'); }, [['#freezeBtn', null]]);
    testCase('Flam', () => C.hits.set(3), [['hitGap', null]]);
    testCase('Drive at 0', () => {}, [['driveAsym', 'Drive at 0'], ['driveChar', 'Drive at 0']]);
    testCase('Folded drive', () => { C.filterDrive.set(0.5); C.driveChar.set('fold'); }, [['driveAsym', null], ['driveChar', null]]);
    testCase('Matrix → Drive without Drive', () => { C.mx1src.set('vel'); C.mx1dst.set('drive'); C.mx1amt.set(0.5); }, [['mx1dst', 'Drive knob'], ['mx1amt', 'Drive knob']]);
    testCase('Matrix → Level B turns B on', () => { C.mx1src.set('lfoCut'); C.mx1dst.set('lvlB'); C.mx1amt.set(0.5); }, [['sec:Osc B', null], ['mx1amt', null]]);
    testCase('Matrix → Material without Resonator', () => { C.mx1src.set('vel'); C.mx1dst.set('resMat'); C.mx1amt.set(0.5); }, [['mx1amt', 'Resonator']]);
    loadState({}); refreshDeps();
    const fr = depTargets('fmRatio')[0];
    if (!fr.closest('.dep-off')) problems.push('Reset: FM does not show as dimmed (.dep-off)');
    if (getComputedStyle(fr).pointerEvents === 'none' || getComputedStyle(fr.querySelector('.knob')).pointerEvents === 'none') problems.push('a dimmed control cannot be touched');
    loadState(keep); refreshDeps();
    push({ name: 'dependencies: whatever does nothing is dimmed in place, with its reason (' + RULES.length + ' rules)', peak: 0, ok: !problems.length, problems: problems.slice(0, 14) });
  }
  {
    // Arpeggiator / Sequencer, one module (2026-11-01): the Mode knob sets arpMode / seqOn; Division,
    // Gate and Latch show and write the ACTIVE mode's own key (the other one stays); the Direction set
    // while the arp is off waits for it; the virtual controls are never a preset key and the real ones
    // leave MIDI learn to them; what the Mode leaves idle is dimmed; the switches toggle with a click
    // (the inactive button is on top), the Wave Sequence's state too.
    const NAME = 'Arpeggiator / Sequencer (Mode · shared Division, Gate, Latch write the active mode · virtual controls out of presets · dimming · switches)';
    const problems = [], C = CONTROLS, keep = snapshot();
    try {
      loadState({});
      if (C.asMode.get() !== 'off') problems.push('Reset: the Mode is not Off (' + C.asMode.get() + ')');
      C.asDir.set('down'); C.asMode.set('arp');
      if (C.arpMode.get() !== 'down' || C.seqOn.get() !== 'off') problems.push('Mode Arp: arpMode ' + C.arpMode.get() + ' · seqOn ' + C.seqOn.get() + ' (expected down · off)');
      C.asGate.set(0.3); C.asDiv.set('1/8'); C.asLatch.set('on');
      if (C.arpGate.get() !== 0.3 || C.arpDiv.get() !== '1/8' || C.arpLatch.get() !== 'on') problems.push('the shared controls do not write the arp\'s keys in Arp');
      if (C.seqGate.get() !== PARAMS.seqGate.def || C.seqDiv.get() !== PARAMS.seqDiv.def || C.seqLatch.get() !== 'off') problems.push('writing the arp\'s keys touched the seq\'s');
      C.asMode.set('seq');
      if (C.arpMode.get() !== 'off' || C.seqOn.get() !== 'on') problems.push('Mode Seq: arpMode ' + C.arpMode.get() + ' · seqOn ' + C.seqOn.get());
      if (C.asGate.get() !== PARAMS.seqGate.def || C.asDiv.get() !== PARAMS.seqDiv.def) problems.push('in Seq the shared controls do not show the seq\'s keys (' + C.asGate.get() + ' · ' + C.asDiv.get() + ')');
      C.asDir.set('random');
      if (C.arpMode.get() !== 'off') problems.push('the Direction switched the arp on while in Seq');
      C.asMode.set('arp');
      if (C.arpMode.get() !== 'random' || C.asGate.get() !== 0.3) problems.push('back in Arp: arpMode ' + C.arpMode.get() + ' · gate ' + C.asGate.get() + ' (expected random · 0.3)');
      C.seqOn.set('on');                                            // a preset or a MIDI CC turning the seq on: the arp goes off
      if (C.arpMode.get() !== 'off' || C.asMode.get() !== 'seq') problems.push('seqOn on does not switch the arp off (' + C.arpMode.get() + ')');
      const snap = snapshot(), virt = Object.keys(C).filter(k => C[k].virtual);
      if (virt.length < 5) problems.push('only ' + virt.length + ' virtual controls');
      if (virt.some(k => k in snap)) problems.push('virtual controls in the snapshot: ' + virt.filter(k => k in snap).join(', '));
      if (!('arpLatch' in snap)) problems.push('arpLatch is not a preset key');
      if (['arpMode', 'seqOn', 'arpDiv', 'seqDiv', 'arpGate', 'seqGate', 'arpLatch', 'seqLatch'].some(k => C[k].learn !== false)) problems.push('a real key still takes the MIDI learn of its widget');
      refreshDeps();
      const off = what => (depTargets(what)[0] || {}).dataset?.off || null;
      if (!(off('asDir') || '').includes('Arp only') || !(off('.ctl:has(#arpOctSel)') || '').includes('Arp only') || off('#seqCanvas')) problems.push('Seq: dimming (dir ' + off('asDir') + ' · canvas ' + off('#seqCanvas') + ')');
      C.asMode.set('arp'); refreshDeps();
      if (!(off('#seqCanvas') || '').includes('Seq only') || !(off('#seqRetrigCtl') || '').includes('Seq only') || off('asDir') || off('asGate')) problems.push('Arp: dimming (canvas ' + off('#seqCanvas') + ' · dir ' + off('asDir') + ' · gate ' + off('asGate') + ')');
      // switches: the inactive button covers the switch, a click toggles
      const latch = document.getElementById('asLatchSel'), ws = document.getElementById('wsOnSel');
      C.asLatch.set('off');
      latch.querySelector('button:not(.active)').click();
      if (C.arpLatch.get() !== 'on') problems.push('clicking the Latch switch does not turn it on');
      if (!ws || !ws.classList.contains('sw')) problems.push('the Wave Sequence\'s state is not a switch');
      else { const w0 = C.wsOn.get(); ws.querySelector('button:not(.active)').click(); if (C.wsOn.get() === w0) problems.push('clicking the Wave Sequence switch does not toggle it'); C.wsOn.set(w0); }
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally { loadState(keep); refreshDeps(); }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }
  {
    // The units combo by hand (2026-11-02): it rewrites the phrase so the melody stays (and scale → scale
    // keeps the degrees); a programmatic set (a preset, undo, MIDI) does not convert; a factory phrase
    // brings its units (semitones sets semitones back; one by degrees keeps the scale you have on).
    const NAME = 'sequencer units by hand (the combo rewrites the phrase · a set from a preset does not · each factory phrase brings its units)';
    const problems = [], C = CONTROLS, keep = snapshot();
    try {
      loadState({}); C.seqNotes.set('semitones'); C.seqPat.set('0 3 7 12');
      const sel = document.getElementById('seqNotesSel'), ps = document.getElementById('seqPatSel');
      const pick = v => { sel.value = v; sel.dispatchEvent(new Event('change')); };
      const got = () => C.seqPat.get() + ' [' + C.seqNotes.get() + ']';
      pick('minor');
      if (got() !== '0 2 4 7 [minor]') problems.push('semitones → minor by hand: ' + got());
      pick('dorian');
      if (got() !== '0 2 4 7 [dorian]') problems.push('minor → dorian by hand: ' + got());
      pick('semitones');
      if (got() !== '0 3 7 12 [semitones]') problems.push('dorian → semitones by hand: ' + got());
      C.seqNotes.set('major');
      if (C.seqPat.get() !== '0 3 7 12') problems.push('a programmatic set converted the phrase: ' + got());
      const choose = name => { const i = SEQ_PATTERNS.findIndex(p => p.name === name); ps.value = String(i); ps.dispatchEvent(new Event('change')); };
      choose('Acid Bass');
      if (C.seqNotes.get() !== 'semitones') problems.push('a factory phrase in semitones does not set semitones back (' + C.seqNotes.get() + ')');
      C.seqNotes.set('dorian'); choose('Scale Arpeggio');
      if (C.seqNotes.get() !== 'dorian') problems.push('a factory phrase by degrees changed the scale you had on (' + C.seqNotes.get() + ')');
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally { loadState(keep); refreshDeps(); }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }
  {
    // Phrases as objects (2026-11-02). (1) Yours: the disk in the module's title asks a name and keeps steps,
    // division and UNITS; choosing it brings them back exactly; the bin deletes only yours (faded on any
    // other phrase); the list holds phrases only, no actions; Export library carries them
    // and importing them back does not duplicate. (2) The module's lock: while on, loading a preset leaves
    // the whole Arpeggiator / Sequencer as it is; off, the preset brings its own. The user's phrases and
    // the current preset are put back afterwards.
    const NAME = 'phrases as objects (yours keep steps, division and units · delete · they travel with the library · the lock keeps the module across presets)';
    const problems = [], C = CONTROLS, keep = snapshot(), id0 = currentPresetId(), lockBtn = document.getElementById('asLockBtn');
    let saved = null; try { saved = localStorage.getItem(PHRASE_LS); } catch { /* no storage */ }
    try {
      try { localStorage.removeItem(PHRASE_LS); } catch { /* no storage */ }
      reloadPhrases(); loadState({});
      C.seqNotes.set('dorian'); C.seqPat.set('0 2 4 7! . 4 2~ 0'); C.seqDiv.set('1/8');
      const sel = document.getElementById('seqPatSel'), pick = v => { sel.value = v; sel.dispatchEvent(new Event('change')); };
      const pop = document.getElementById('phrasePop'), inp = document.getElementById('phraseName');
      const saveBtn = document.getElementById('phraseSaveBtn'), delBtn = document.getElementById('phraseDelBtn');
      if (!saveBtn || !delBtn) throw new Error('no disk or no bin in the title');
      if (sel.querySelector('option[value^="+"], option[value^="-"]')) problems.push('the phrase list still holds actions');
      if (delBtn.getAttribute('aria-disabled') !== 'true') problems.push('the bin is live on a phrase that is not yours');
      delBtn.click();
      if (userPhrases().length) problems.push('the bin deleted something with no phrase of yours on');
      saveBtn.click();
      if (!pop || pop.hidden) problems.push('the disk does not open its popover');
      inp.value = 'Selftest phrase'; inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const ups = userPhrases();
      if (ups.length !== 1 || ups[0].name !== 'Selftest phrase' || ups[0].pat !== '0 2 4 7! . 4 2~ 0' || ups[0].div !== '1/8' || ups[0].notes !== 'dorian') problems.push('saved: ' + JSON.stringify(ups));
      if (!pop.hidden) problems.push('the popover stays open after saving');
      if (sel.value !== 'u0') problems.push('the selector does not show the phrase just saved (' + sel.value + ')');
      C.seqNotes.set('semitones'); C.seqPat.set('0 12'); C.seqDiv.set('1/16');
      pick('u0');
      if (C.seqPat.get() !== '0 2 4 7! . 4 2~ 0' || C.seqDiv.get() !== '1/8' || C.seqNotes.get() !== 'dorian') problems.push('choosing yours does not bring it back exactly: ' + C.seqPat.get() + ' · ' + C.seqDiv.get() + ' · ' + C.seqNotes.get());
      const j = libraryExport();
      if (!Array.isArray(j.phrases) || !j.phrases.length || j.phrases[0].name !== 'Selftest phrase') problems.push('Export library does not carry your phrases');
      if (delBtn.getAttribute('aria-disabled') !== 'false') problems.push('the bin is faded on a phrase of yours');
      delBtn.click();
      if (userPhrases().length) problems.push('the bin did not delete');
      if (mergePhrases(j.phrases) !== 1 || !userPhrases().length || userPhrases()[0].name !== 'Selftest phrase') problems.push('importing the exported phrases does not bring them back');
      if (mergePhrases(j.phrases) !== 0) problems.push('importing them twice duplicates them');
      // (2) the lock
      const warm = library.presets().find(it => it.name === 'Warm Pad');
      if (!warm || !lockBtn) throw new Error('no Warm Pad or no lock');
      C.asMode.set('seq'); C.seqPat.set('0 12 7');
      lockBtn.click();
      if (!lockBtn.classList.contains('active')) problems.push('the lock does not switch on');
      loadPresetId(warm.id);
      if (C.seqOn.get() !== 'on' || C.seqPat.get() !== '0 12 7') problems.push('locked: loading Warm Pad changed the module (' + C.seqOn.get() + ' · ' + C.seqPat.get() + ')');
      lockBtn.click();
      loadPresetId(warm.id);
      if (C.seqOn.get() !== 'off' || C.seqPat.get() !== PARAMS.seqPat.def) problems.push('unlocked: the preset does not bring its own module (' + C.seqOn.get() + ' · ' + C.seqPat.get() + ')');
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally {
      if (lockBtn && lockBtn.classList.contains('active')) lockBtn.click();
      try { if (saved === null) localStorage.removeItem(PHRASE_LS); else localStorage.setItem(PHRASE_LS, saved); } catch { /* no storage */ }
      reloadPhrases();
      if (id0) loadPresetId(id0);
      loadState(keep); refreshDeps();
    }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }
  {
    // Step recording (2026-11-02; looping, on the keyboard bar's «Seq Rec» switch, 2026-11-07): switching
    // it on puts the module on Seq (its own undo step) and arms the take; a live key reaches
    // AudioEngine.recHook and APPENDS a step: the phrase starts empty and grows with every key; full
    // (16), the cursor goes back to the first step and writes over it. 0 = the C of the first note's
    // octave; Space = rest; Backspace = back (growing: the last step goes; writing over: back one,
    // blanked); a chord struck at once is one step with its lowest note; on a scale, the nearest degree;
    // the take is ONE undo step; nothing recorded leaves the phrase as it was; loading a preset drops the
    // take without touching it. The first key sets the phrase looping over the take's C (Seq.pin), with
    // no key held; at the end the loop goes on, latched on that C — arming switches Latch on along with
    // the Mode, in ONE undo step (2026-11-08) — and the Mode stays on Seq. Another part chosen in the
    // middle of a take ends it there, as Enter would (the phrase and the loop stay on that part).
    const NAME = 'step recording (Seq Rec switch puts the Mode on Seq and Latch on · empty phrase that grows with each key and loops from the first · full, wraps and writes over · the loop goes on after the take · another part ends the take there · Space rest · Backspace back · a chord = its lowest · degrees · one undo step)';
    const problems = [], C = CONTROLS, keep = snapshot(), sw = document.getElementById('seqRecSw');
    let partsByMe = false;   // the Parts switched on here (for the part change): off again at the end
    const wait = ms => new Promise(r => setTimeout(r, ms)), f = m => 440 * Math.pow(2, (m - 69) / 12);
    const key = (id, m) => { part().noteOn(id, f(m)); part().noteOff(id); };
    const kd = (k, code) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, code, bubbles: true }));
    const on = () => !!sw && sw.lastElementChild.classList.contains('active');
    const toggle = () => sw.querySelector('button:not(.active)').click();
    try {
      if (!sw) throw new Error('no «Seq Rec» switch');
      loadState({}); C.seqNotes.set('semitones'); C.seqPat.set('0 3 7 12 . 7 3 .');
      const before = C.seqPat.get();
      if (C.asMode.get() !== 'off') problems.push('Init does not start with the Mode Off (' + C.asMode.get() + ')');
      toggle();
      if (!on() || !part().recHook) problems.push('«Seq Rec» does not arm the recording');
      if (C.asMode.get() !== 'seq') problems.push('«Seq Rec» does not put the module on Seq (' + C.asMode.get() + ')');
      if (C.seqLatch.get() !== 'on') problems.push('«Seq Rec» does not switch Latch on (the loop would die with the take)');
      if (C.seqPat.get() !== '') problems.push('arming does not empty the phrase («' + C.seqPat.get() + '»)');
      if (part().ready && part().seq.timer) problems.push('the phrase plays before the first key');
      key('st1', 64); await wait(60);              // E4: the take's 0 is C4 → 4
      if (!part().ready) problems.push('the live engine is not running: the loop cannot be checked');
      else {
        const pin = part().seq.pinned;
        if (!part().seq.timer || !pin || Math.abs(pin.freq - f(60)) > 0.01) problems.push('the first key does not set the phrase looping over the take\'s C (' + (pin ? pin.freq.toFixed(2) + ' Hz' : 'no root') + ')');
      }
      if (C.seqPat.get() !== '4') problems.push('after one key the phrase is «' + C.seqPat.get() + '» (expected «4»: one step)');
      key('st2', 67); await wait(60);              // G4 → 7
      kd(' ', 'Space'); await wait(60);            // a rest
      key('st3', 72); await wait(60);              // C5 → 12…
      kd('Backspace', 'Backspace'); await wait(60);   // …taken back
      part().noteOn('st4', f(69)); part().noteOn('st5', f(65)); part().noteOff('st4'); part().noteOff('st5');   // A4 + F4 at once → F4 = 5
      await wait(60);
      toggle();
      if (on() || part().recHook) problems.push('«Seq Rec» off does not stop the recording');
      if (C.asMode.get() !== 'seq') problems.push('switching «Seq Rec» off leaves the Seq (' + C.asMode.get() + ')');
      if (part().ready) {                          // the loop goes on after the take, latched on the take's C (Latch went on with the take)
        const lt = part().seq.latched;
        if (!part().seq.timer || part().seq.pinned || !lt || Math.abs(lt.freq - f(60)) > 0.01) problems.push('after the take the loop does not go on latched on the take\'s C');
        part().seq.stop();
      }
      if (C.seqPat.get() !== '4 7 . 5') problems.push('recorded «' + C.seqPat.get() + '» (expected «4 7 . 5»)');
      undo();
      if (C.seqPat.get() !== before) problems.push('one undo does not bring the phrase back (' + C.seqPat.get() + ')');
      undo();
      if (C.asMode.get() !== 'off' || C.seqLatch.get() !== 'off') problems.push('a second undo does not take the Mode and Latch back (' + C.asMode.get() + ' · Latch ' + C.seqLatch.get() + ')');
      // on a scale: nearest degree (F#4 → between F and G → F, the lower)
      C.seqNotes.set('major'); toggle();
      key('st6', 64); await wait(60); key('st7', 66); await wait(60);
      kd('Enter', 'Enter');
      if (on()) problems.push('Enter does not end the take');
      if (C.seqPat.get() !== '2 3') problems.push('on major: «' + C.seqPat.get() + '» (expected «2 3»)');
      // full (16 steps), the cursor goes back to the first and writes over it; Backspace there blanks
      C.seqNotes.set('semitones'); toggle();
      for (let i = 0; i < 16; i++) { key('sf' + i, 60 + (i % 12)); await wait(45); }   // offsets 0…11, 0…3
      key('sf16', 67); await wait(45);             // the 17th: G over step 1
      const full = ['7', ...Array.from({ length: 15 }, (_, i) => String((i + 1) % 12))].join(' ');
      if (C.seqPat.get() !== full) problems.push('full: «' + C.seqPat.get() + '» (expected «' + full + '»)');
      kd('Backspace', 'Backspace'); await wait(45);
      if (C.seqPat.get() !== full.replace(/^7/, '.')) problems.push('Backspace while writing over: «' + C.seqPat.get() + '»');
      kd('Enter', 'Enter');
      // another part chosen in the middle of a take (2026-11-08): the take ends as with Enter — the phrase
      // stays on the part that recorded it, its loop goes on (Latch) and the take is on THAT part's undo stack
      if (part().ready) {
        const isOn = () => document.body.classList.contains('parts');
        if (!isOn()) { partsByMe = true; document.getElementById('partsBtn').click(); for (let i = 0; i < 50 && !isOn(); i++) await wait(100); }
        const sc = getScene();
        if (!sc) problems.push('the Parts do not turn on: the part change cannot be checked');
        else {
          const sel0 = sc.sel, e1 = sc.parts[sel0].engine, other = (sel0 + 1) % sc.parts.length;
          const pick = i => document.querySelector('#partSel button[data-p="' + i + '"]').click();
          const pat1 = C.seqPat.get();
          toggle(); key('sp1', 62); await wait(60); key('sp2', 65); await wait(60);   // D4, F4 over the take's C4 → «2 5»
          pick(other);
          if (on() || e1.recHook) problems.push('choosing another part does not end the take');
          if (e1.S.seqPat !== '2 5') problems.push('the part that recorded does not keep the phrase («' + e1.S.seqPat + '»)');
          if (!e1.seq.timer || !e1.seq.latched) problems.push('the loop of the part that recorded does not go on after the part change');
          e1.seq.stop();
          pick(sel0); undo();
          if (C.seqPat.get() !== pat1) problems.push('undo on the part that recorded does not bring its phrase back (' + C.seqPat.get() + ')');
        }
      }
      // nothing recorded: as it was
      const p0 = C.seqPat.get(); toggle(); toggle();
      if (C.seqPat.get() !== p0) problems.push('an empty take changed the phrase (' + C.seqPat.get() + ')');
      // a preset during the take: dropped, the preset's phrase stays
      toggle(); key('st8', 60); await wait(60);
      const warm = library.presets().find(it => it.name === 'Warm Pad'), id0 = currentPresetId();
      if (warm) {
        loadPresetId(warm.id);
        if (part().recHook || on()) problems.push('loading a preset does not stop the recording');
        if (C.seqPat.get() !== PARAMS.seqPat.def) problems.push('a dropped take touched the loaded preset\'s phrase (' + C.seqPat.get() + ')');
        if (id0) loadPresetId(id0);
      }
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally {
      if (on()) toggle(); if (part().ready) part().seq.stop();
      if (partsByMe && document.body.classList.contains('parts')) { document.getElementById('partsBtn').click(); for (let i = 0; i < 50 && document.body.classList.contains('parts'); i++) await wait(100); }
      loadState(keep); refreshDeps();
    }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }
  {
    // Metronome and tap tempo (2026-11-08, the keyboard bar's Click and Tap). (1) Offline: the clock anchored
    // at 0.1 s at 120 BPM and the metronome scheduling 1.9 s at once → clicks at 100 / 600 / 1100 / 1600 ms,
    // the first (the 1) louder than the other three, which are alike. (2) Pure: taps every 500 ms give 120
    // from the third one; a stray tap (200 ms) does not move the median; a 3 s pause starts a new count; out
    // of range is clamped to the BPM range. (3) Live: the switch starts and stops it as a user of the common
    // clock (the next Arp/Seq lands on its grid).
    body.appendChild(el('st-cat', 'Metronome and tap tempo'));
    const NAME = 'metronome and tap tempo (a click on every beat of the common clock · the 1 accented · tap = the median of the last intervals from the 3rd tap · a pause starts over · clamped · the Click switch joins the clock)';
    let r;
    try {
      const problems = [];
      const c = new OfflineAudioContext(1, Math.ceil(SR * 2.0), SR), clk = clockOf(c);
      clk.anchor('director', 0.1, 120);
      new Metronome(c, () => 120).scheduleAll(1.9, 0.1);
      const d = (await c.startRendering()).getChannelData(0), HOP = Math.round(0.001 * SR);
      const env = []; for (let i = 0; i + HOP <= d.length; i += HOP) { let s = 0; for (let k = i; k < i + HOP; k++) s += d[k] * d[k]; env.push(Math.sqrt(s / HOP)); }
      const top = Math.max(...env), at = [], pk = []; let up = false, cur = 0;
      env.forEach((v, i) => { if (!up && v > top * 0.2) { up = true; at.push(i); cur = v; } else if (up) { if (v > cur) cur = v; if (v < top * 0.05) { up = false; pk.push(cur); } } });
      if (up) pk.push(cur);
      const ms = at.map(i => i * HOP / SR * 1000);
      if (at.length !== 4 || ms.some((t, i) => Math.abs(t - (100 + 500 * i)) > 3)) problems.push('clicks at ' + ms.map(t => t.toFixed(0)).join(' / ') + ' ms (expected 100 / 600 / 1100 / 1600)');
      else {
        const db = 20 * Math.log10(pk[0] / Math.max(pk[1], pk[2], pk[3])), alike = Math.max(pk[1], pk[2], pk[3]) / Math.min(pk[1], pk[2], pk[3]);
        if (!(db > 2)) problems.push('the 1 is not accented (' + db.toFixed(1) + ' dB over the other beats)');
        if (alike > 1.1) problems.push('the other beats are not alike (' + alike.toFixed(2) + ')');
      }
      // (2)
      const tt = new TapTempo({ lo: 40, hi: 220 }), got = [0, 500, 1000, 1500, 2000, 2500].map(t => tt.tap(t));
      if (got.join() !== ',,120,120,120,120') problems.push('taps every 500 ms: ' + got.map(v => v === null ? '·' : v).join(' ') + ' (expected · · 120 120 120 120)');
      const s1 = tt.tap(2700), s2 = tt.tap(3000);
      if (s1 !== 120 || s2 !== 120) problems.push('a stray tap moves the tempo (' + s1 + ' / ' + s2 + ')');
      const again = [6000, 6400, 6800].map(t => tt.tap(t));
      if (again.join() !== ',,150') problems.push('after a 3 s pause: ' + again.map(v => v === null ? '·' : v).join(' ') + ' (expected a new count: · · 150)');
      tt.reset(); const fast = [0, 100, 200].map(t => tt.tap(t))[2];
      tt.reset(); const slow = [0, 1900, 3800].map(t => tt.tap(t))[2];
      if (fast !== 220 || slow !== 40) problems.push('clamp: ' + fast + ' / ' + slow + ' (expected 220 / 40)');
      // (3)
      const sw = document.getElementById('clickSw'), swOn = () => !!sw && sw.lastElementChild.classList.contains('active');
      if (!sw || !document.getElementById('tapBtn')) problems.push('no Click switch or Tap button by the clock in the header');
      else if (part().ready) {
        sw.querySelector('button:not(.active)').click();
        const live = clockOf(part().ctx), mt = metronome();
        if (!swOn() || !mt || !mt.running || !live.users.has(mt)) problems.push('the switch does not start the click as a user of the common clock');
        sw.querySelector('button:not(.active)').click();
        if (swOn() || (mt && (mt.running || live.users.has(mt)))) problems.push('the switch does not stop the click');
      }
      console.log('metronome: clicks at ' + ms.map(t => t.toFixed(1)).join(' / ') + ' ms');
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }
  {
    // Activity LEDs (ui/activity.js): every section it lists has its LED in the title. They are found by
    // the title's TEXT, and a button inside a title («lock», 2026-11-02) once made a module lose its LED.
    const problems = [];
    const titles = new Map([...document.querySelectorAll('.panel h2')].map(h => [[...h.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim(), h]));
    for (const name of Object.keys(LED_PANELS)) {
      const h = titles.get(name);
      if (!h) problems.push('«' + name + '»: no module with that title');
      else if (!h.querySelector('.led')) problems.push('«' + name + '»: no LED in its title');
    }
    push({ name: 'activity LEDs (every section listed has its LED, buttons in a title or not)', peak: 0, ok: !problems.length, problems });
  }
  {
    // Label case (2026-11-02): every label and option on the panel is written «Capitalized» (Carbon shows
    // it as written) and Classic puts all of them in UPPERCASE through --lab-case; and since uppercase is
    // wider, Classic must clip nothing either (the screens check looks at the default theme only: the
    // uppercase «FOLLOW AMP ENV» once pushed the Voice band 15 px out).
    const problems = new Set(), before = currentTheme(), scr0 = currentScreen();
    const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const SEL = '.panel .lab, .panel .fieldlab, .panel .th, .panel .rn, .panel .h2tog, .panel .seg button, .lfoShape, .noshape, #kbTouch button';
    const own = el => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
    const over = (e, tol = 1) => e.scrollWidth > e.clientWidth + tol || e.scrollHeight > e.clientHeight + tol;
    try {
      for (const s of SCREENS) {
        showScreen(s); await frames();
        for (const el of document.querySelectorAll(SEL)) { const t = own(el); if (el.offsetParent && /^[a-z]/.test(t)) problems.add(s + ': «' + t + '» starts in lowercase'); }
      }
      setTheme('clasico', { remember: false });
      for (const s of SCREENS) {
        showScreen(s); await frames();
        for (const el of document.querySelectorAll(SEL)) { const t = own(el); if (el.offsetParent && /[a-z]/.test(t) && getComputedStyle(el).textTransform !== 'uppercase') problems.add('Classic, ' + s + ': «' + t + '» is not in uppercase'); }
        for (const b of document.querySelectorAll('.screen[data-screen-body="' + s + '"] .band'))
          if (over(b)) problems.add('Classic, ' + s + ': band ' + (b.id || '?') + ' clips (' + b.scrollWidth + ' in ' + b.clientWidth + ')');
        for (const p of document.querySelectorAll('.screen[data-screen-body="' + s + '"] .panel'))
          if (p.offsetParent && !/auto|scroll/.test(getComputedStyle(p).overflow) && over(p)) problems.add('Classic, ' + s + ': a module spills out (' + (p.querySelector('h2')?.textContent || p.id) + ')');
      }
    } catch (e2) { problems.add('exception: ' + ((e2 && e2.message) || e2)); }
    finally { setTheme(before, { remember: false }); showScreen(scr0); }
    push({ name: 'label case (Capitalized as written · UPPERCASE in Classic · Classic clips nothing either)', peak: 0, ok: !problems.size, problems: [...problems].slice(0, 10) });
  }
  {
    // Who turns it on (2026-11-01, ui/enablers.js). (1) Coverage: in a handful of states, EVERY dimmed
    // element says what turns it on, and every enabler is a real control (a typo in a key would point
    // at nothing and nothing would pulse). (2) The pointer's path: over the delay's Time with Amount at 0,
    // the reason shows at once (#depTip), Amount gets one ring right around it, the dimmed element keeps
    // no title (the browser's tooltip would double it) and gets it back when it comes alive. (3) Another
    // screen: over the Wave Sequence (no Wavetable) on Sequencing, the Design tab is the one that pulses.
    const NAME = 'who turns it on (every dimmed control names its enablers · they exist · the reason and the rings on hover · another screen: its tab)';
    const problems = [], C = CONTROLS, keep = snapshot(), scr0 = currentScreen();
    const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const hover = el => { const r = el.getBoundingClientRect(), x = r.left + Math.min(30, r.width / 2), y = r.top + Math.min(30, r.height / 2);
      document.body.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
      el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, clientX: x, clientY: y })); };
    const unhover = () => document.body.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
    try {
      const STATES = [['Reset', () => {}], ['Seq', () => C.asMode.set('seq')], ['Arp', () => C.asMode.set('arp')],
        ['Square with an LFO and matrix slots', () => { C.waveA.set('square'); C.cutLfoLvl.set(500); C.mx1src.set('lfoCut'); C.mx2src.set('vel'); C.mx2dst.set('drive'); C.mx2amt.set(0.5); }],
        ['Sine, FM4 on B', () => { C.waveA.set('sine'); C.waveB.set('fm4'); C.levelB.set(0.5); C.fm4L2.set(0); }],
        ['Mono, delay synced, reverb', () => { C.mode.set('mono'); C.dlyAmt.set(0.3); C.dlySync.set('1/4'); C.reverbMix.set(0.3); }]];
      for (const [label, setup] of STATES) {
        loadState({}); setup(); refreshDeps();
        for (const el of document.querySelectorAll('[data-off]')) {
          const who = el.id || el.dataset.lab || el.querySelector?.('.lab')?.textContent || el.className;
          if (!el._depBy || !el._depBy.length) { problems.push(label + ': «' + who + '» is dimmed and names nothing that turns it on'); continue; }
          for (const t of el._depBy) if (!depTargets(t).length) problems.push(label + ': «' + who + '» names an enabler that does not exist: ' + t);
        }
      }
      for (const [what, , by] of RULES) {   // the fixed lists, checked even if their target is not dimmed now
        if (Array.isArray(by)) for (const t of by) if (!/data-key|#derivaSel/.test(t) && !depTargets(t).length) problems.push('rule «' + what + '»: enabler «' + t + '» does not exist');
        if (by === undefined) problems.push('rule «' + what + '» names no enabler');
      }
      // (2) the delay's Time with Amount at 0, on Design
      loadState({}); refreshDeps(); showScreen('design'); await frames();
      const time = CONTROLS.dlyTime.el, amt = CONTROLS.dlyAmt.el, frz = document.getElementById('freezeBtn');
      hover(time);
      const tip = document.getElementById('depTip'), rings = [...document.querySelectorAll('.dep-ring')];
      if (!tip || tip.hidden || !/Amount at 0/.test(tip.textContent) || !/Turns on with Amount/.test(tip.textContent)) problems.push('hovering the delay\'s Time: the tooltip says «' + (tip ? tip.textContent : 'no #depTip') + '»');
      const ra = amt.getBoundingClientRect(), rr = rings[0] && rings[0].getBoundingClientRect();
      if (rings.length !== 1 || !rr || Math.abs(rr.left + 4 - ra.left) > 2 || Math.abs(rr.top + 4 - ra.top) > 2) problems.push('the ring is not around Amount (' + rings.length + ' rings)');
      unhover();
      if (document.querySelector('.dep-ring') || !tip.hidden) problems.push('leaving the dimmed control does not take the rings and the tooltip away');
      if (!frz || frz.hasAttribute('title') || !(frz.dataset.title0 || '').startsWith('Freeze')) problems.push('a dimmed control keeps its title, or loses it (Freeze)');
      C.reverbMix.set(0.3); C.reverbType.set('plate'); refreshDeps();   // Freeze needs the send AND the plate
      if (!frz.getAttribute('title') || !frz.getAttribute('title').startsWith('Freeze')) problems.push('Freeze does not get its title back when it comes alive');
      // (3) another screen
      loadState({}); refreshDeps(); showScreen('sequencing'); await frames();
      const wsPanel = document.getElementById('wsOnSel').closest('.panel');
      hover(wsPanel.querySelector('.hrow') || wsPanel);
      const tab = document.querySelector('#screenTabs button[data-screen="design"]').getBoundingClientRect(), r3 = [...document.querySelectorAll('.dep-ring')];
      if (!r3.some(d => Math.abs(d.getBoundingClientRect().left + 4 - tab.left) < 2)) problems.push('over the Wave Sequence, the Design tab does not pulse');
      if (!/on the Design screen/.test(document.getElementById('depTip').textContent)) problems.push('the tooltip does not say the Design screen');
      unhover();
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally { unhover(); loadState(keep); refreshDeps(); showScreen(scr0); }
    push({ name: NAME, peak: 0, ok: !problems.length, problems: problems.slice(0, 12) });
  }
  {
    // FM4 algorithm graph (ui/fm4Graph.js): its table is a COPY of the
    // worklet's (a worklet cannot be imported from the page) — if they
    // drift apart, the drawing would lie about the sound. And the layout reads as
    // on the Yamahas: each operator in its place, carriers on the bottom row,
    // each modulator above whatever it modulates. On the page, the graph
    // follows the selector (alg 5 = one modulator for three carriers).
    const problems = [];
    try {
      const src = await (await fetch('js/engine/worklets/pulse-processor.js', { cache: 'no-store' })).text();
      const m = /const FM4_ALGS = (\[[\s\S]*?\n\]);/.exec(src);
      const wk = m ? new Function('return ' + m[1])() : null;
      if (!wk) problems.push('FM4_ALGS not found in the worklet');
      else if (JSON.stringify(wk) !== JSON.stringify(FM4_ALGS)) problems.push('the graph table and the worklet table differ');
    } catch (e2) { problems.push('worklet: ' + ((e2 && e2.message) || e2)); }
    FM4_ALGS.forEach((alg, i) => {
      const pos = fm4Layout(alg), n = 'alg ' + (i + 1) + ': ';
      if (new Set(pos.map(p => p.col + ',' + p.row)).size !== 4) problems.push(n + 'operators on top of each other');
      alg.car.forEach(c => { if (pos[c].row !== 0) problems.push(n + 'carrier ' + (c + 1) + ' is not at the bottom'); });
      alg.mods.forEach((ms, t) => ms.forEach(mm => { if (!(pos[mm].row > pos[t].row)) problems.push(n + 'op ' + (mm + 1) + ' is not above op ' + (t + 1)); }));
      if (/NaN|Infinity/.test(fm4Svg(i))) problems.push(n + 'non-finite coordinates');
    });
    const keep = snapshot();
    const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));   // the panel repaints on the next frame
    loadState({ waveA: 'fm4', fm4Alg: '4' }); await frame();
    const g = document.querySelector('#fm4Graph svg');
    if (!g || g.querySelectorAll('g.op.car').length !== 3) problems.push('the page graph does not follow the selector (alg 5 → 3 carriers)');
    loadState({ waveA: 'fm4', fm4Fb: 0.5 }); await frame();
    if (!document.querySelector('#fm4Graph path.fb.on')) problems.push('the feedback loop does not light up with Feedback > 0');
    loadState(keep);
    push({ name: 'Yamaha-style FM4 graph: same table as the worklet, carriers below, modulators above', peak: 0, ok: !problems.length, problems });
  }
  {
    // The FM4 panel (2026-11-02, ui/fm4Panel.js): ‹ › step through the algorithms (and wrap); the
    // number opens the eight and choosing one closes them; a box of the row (or of the graph) selects
    // its operator, whose detail row is the only one shown; Fixed swaps the row's ratio for its Hz;
    // the envelope picture draws a release ∞ dashed (the Amp Env ends the note) and a set one solid.
    const NAME = 'FM4 panel (‹ › and the eight algorithms · a box selects its operator · Fixed shows the Hz · the envelope as it runs)';
    const problems = [], C = CONTROLS, keep = snapshot();
    const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const shown = el => !!(el && el.offsetParent);
    const scr0 = currentScreen();
    try {
      showScreen('design');
      loadState({ waveA: 'fm4', fm4Alg: '0' }); await frame();
      document.getElementById('fm4AlgPrev').click(); await frame();
      if (C.fm4Alg.get() !== '7' || document.getElementById('fm4AlgNum').textContent !== '8') problems.push('‹ from the first does not wrap to the eighth (' + C.fm4Alg.get() + ')');
      document.getElementById('fm4AlgNext').click(); document.getElementById('fm4AlgNext').click(); await frame();
      if (C.fm4Alg.get() !== '1' || document.getElementById('fm4AlgName').textContent !== 'Two pairs') problems.push('› › does not land on «2 · Two pairs» (' + C.fm4Alg.get() + ')');
      const pop = document.getElementById('fm4AlgPop');
      document.getElementById('fm4AlgNum').click();
      if (pop.hidden) problems.push('the number does not open the eight algorithms');
      if (pop.querySelectorAll('button svg').length !== 8) problems.push('the picker does not draw the eight graphs');
      pop.querySelector('button[data-alg="4"]').click(); await frame();
      if (C.fm4Alg.get() !== '4' || !pop.hidden) problems.push('choosing «5» in the picker: ' + C.fm4Alg.get() + (pop.hidden ? '' : ', still open'));
      if (document.querySelectorAll('#fm4Graph g.op.car').length !== 3) problems.push('the large graph does not follow (alg 5 → 3 carriers)');
      if (document.querySelectorAll('#fm4Ops .f4-box.car').length !== 3) problems.push('the rows do not mark the 3 carriers');
      // selecting: a row's box, then a box of the graph
      document.querySelector('.f4-box[data-op="3"]').click(); await frame();
      const rows = [...document.querySelectorAll('.f4-detrow')];
      if (rows.filter(shown).length !== 1 || !shown(rows[2]) || document.getElementById('fm4DetOp').textContent !== 'Op 3') problems.push('the box of op 3 does not show (only) its detail');
      document.querySelector('#fm4Graph g.op[data-op="4"]').dispatchEvent(new MouseEvent('click', { bubbles: true })); await frame();
      if (!shown(rows[3]) || !document.querySelector('#fm4Graph g.op.sel[data-op="4"]')) problems.push('a box of the graph does not select its operator');
      if (!/modulator/.test(document.getElementById('fm4DetRole').textContent)) problems.push('op 4 in alg 5 is not said to be a modulator («' + document.getElementById('fm4DetRole').textContent + '»)');
      // Fixed: the row swaps its ratio for its Hz
      const rat = document.querySelector('.f4-rat[data-op="4"]');
      if (!shown(rat.children[0]) || shown(rat.children[1])) problems.push('without Fixed the row does not show the ratio');
      C.fm4Fix4.set('on'); await frame();
      if (shown(rat.children[0]) || !shown(rat.children[1])) problems.push('with Fixed the row does not show its Hz');
      // the envelope picture: release ∞ dashed, a set one solid
      if (!document.querySelector('.f4-env[data-op="1"] path.amp')) problems.push('release ∞ is not drawn dashed');
      C.fm4Rel1.set(0.3); await frame();
      if (document.querySelector('.f4-env[data-op="1"] path.amp')) problems.push('a set release is still drawn dashed');
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally { loadState(keep); showScreen(scr0); }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }
  {
    // Output display (ui/display.js): whatever does not fit shrinks the font down to its
    // minimum and, if even that fails, scrolls; the parameter name never
    // disappears (a button's whole title used to swallow the box). A seg shows
    // its SHORT value and what it means goes on the line above.
    const problems = [], keep = snapshot(), scr = currentScreen();
    showScreen('design');
    const v = document.getElementById('dispVal'), who = document.getElementById('dispWho'), side = document.getElementById('dispWhy');
    const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    // idle, the display shows the picker's own label (the preset in use): a long name goes in there
    const pick = document.getElementById('presetPickName'), pick0 = pick.textContent;
    document.dispatchEvent(new CustomEvent('preset-loaded', { detail: {} }));   // back to idle (a control touched by an earlier check may still be on show)
    pick.textContent = 'Performance Pad (wheel, aftertouch, pedal) — a name that does not fit even when shrunk';
    await frame();   // (no 'preset-loaded': the picker would put its own name back)
    if (!v.clientWidth) problems.push('the Output display is not visible on Design');
    else {
      if (!v.classList.contains('scroll')) problems.push('a value that does not fit even at the minimum font size does not scroll');
      if (!(who.clientWidth > 20)) problems.push('the parameter name disappears with a long value');
    }
    pick.textContent = pick0;
    const b = document.querySelector('#fm4AlgSel button[data-alg="2"]');
    b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); b.click(); document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    await frame();
    if (v.textContent !== '3 · 2·3·4→1') problems.push('FM4 algorithm: value «' + v.textContent + '» (expected the short «3 · 2·3·4→1»)');
    if (v.clientWidth && v.classList.contains('scroll')) problems.push('the short algorithm value does not fit');
    if (!side.textContent) problems.push('the line above says nothing (neither what it means nor why it does nothing)');
    loadState(keep); showScreen(scr);
    push({ name: 'Output display: long text shrinks or scrolls, the parameter is always visible', peak: 0, ok: !problems.length, problems });
  }
  {
    // voice CPU budget (AudioEngine.VOICE_BUDGET): SHARED by the engines
    // of one context — the 4 parts of a scene share an audio thread.
    // Offline it does not act (there are no deadlines), so live is simulated without
    // rendering: a 4-part scene with offline = false. Part 1 HOLDS 8
    // notes; part 2 plays 10 and releases them (tails); part 3 plays too many. The cap
    // is never exceeded; tails go first of all, the oldest first, from any
    // part; then the oldest pressed voice of the part asking for the note — never
    // a held note of another part. And offline there is no cap.
    const problems = [];
    try {
      const ctx = new OfflineAudioContext(2, SR, SR);
      const st = { waveA: 'sawtooth', waveB: 'sawtooth', levelA: 0.5, levelB: 0.5, vocAmt: 0.6 };
      const sc = await createScene(ctx, [st, st, st, st]);
      const E = sc.parts.map(p => p.engine);
      E.forEach(e => { e.offline = false; });
      const cost = Voice.cost(E[0].S);
      const live = v => !v.disposed && !v._going;
      const used = () => [...E[0].budget].reduce((a, e) => a + e.engineCost() + [...e.voices.values(), ...e.tails].filter(live).reduce((b, v) => b + v.cost, 0), 0);   // like the engine: everything in the context's budget (parts, the scene's Room) + the voices
      let maxUsed = 0;
      const on = (e, id) => { e.noteOn(id, 220, 0.8); maxUsed = Math.max(maxUsed, used()); };
      for (let i = 0; i < 8; i++) on(E[0], 'a' + i);                        // part 1: holds 8
      const held0 = [...E[0].voices.values()];
      for (let i = 0; i < 10; i++) on(E[1], 'b' + i);                       // part 2: plays 10…
      for (let i = 0; i < 10; i++) E[1].noteOff('b' + i);                   // …and releases them: 10 tails
      const tails1 = [...E[1].tails];
      const nRoom = Math.floor((VOICE_BUDGET - used()) / cost + 1e-9);      // what fits without touching anything
      for (let i = 0; i < nRoom + 3; i++) on(E[2], 'c' + i);                // part 3: three too many → 3 tails go
      const gone1 = tails1.filter(v => v._going).length;
      if (gone1 !== 3) problems.push('going 3 voices over drops ' + gone1 + ' tails (expected 3)');
      if (!tails1.slice(0, gone1).every(v => v._going)) problems.push('the oldest tails did not go first');
      if (held0.some(v => v._going || v.disposed) || E[0].voices.size !== 8) problems.push('tails: a held note of another part was touched');
      for (const e of E) { e.offline = true; e.allNotesOff(); }
      // no tails to fade: it steals from the part that ASKS for the note, never from another
      const ctxB = new OfflineAudioContext(2, SR, SR);
      const costly = { waveA: 'fm4', waveB: 'fm4', levelA: 0.5, levelB: 0.5, vocAmt: 0.6, filterDrive: 0.5, driveChar: 'fold', resAmt: 0.5 };   // ~3 voices each: 10 of them (MAX_POLY) go over the cap
      const scB = await createScene(ctxB, [st, st, costly, st]), EB = scB.parts.map(p => p.engine);
      EB.forEach(e => { e.offline = false; });
      const usedB = () => [...EB[0].budget].reduce((a, e) => a + e.engineCost() + [...e.voices.values(), ...e.tails].filter(live).reduce((b, v) => b + v.cost, 0), 0);
      for (let i = 0; i < 8; i++) EB[0].noteOn('a' + i, 220, 0.8);
      const heldB = [...EB[0].voices.values()];
      for (let i = 0; i < 10; i++) { EB[2].noteOn('c' + i, 220, 0.8); maxUsed = Math.max(maxUsed, usedB()); }
      const stolen3 = [...EB[2].tails].filter(v => v._going).length;
      if (!(stolen3 > 0)) problems.push('without tails, the asking part did not give up its oldest voice (cost ' + Voice.cost(EB[2].S).toFixed(2) + ')');
      if (heldB.some(v => v._going || v.disposed) || EB[0].voices.size !== 8) problems.push('without tails: a held note of ANOTHER part was stolen');
      if (maxUsed > VOICE_BUDGET + 1e-9) problems.push('usage reached ' + maxUsed.toFixed(2) + ' > ' + VOICE_BUDGET);
      for (const e of EB) { e.offline = true; e.allNotesOff(); }
      // offline: no cap
      const ctx2 = new OfflineAudioContext(2, SR, SR), e2 = new AudioEngine(); e2.S = structuredClone(E[0].S); await e2.init(ctx2);
      const n = Math.ceil(VOICE_BUDGET / cost) + 5;
      for (let i = 0; i < Math.min(n, 10); i++) e2.noteOn('o' + i, 220, 0.8);
      for (let i = 0; i < 10; i++) e2.noteOff('o' + i);
      for (let i = 0; i < 10; i++) e2.noteOn('p' + i, 220, 0.8);
      if ([...e2.tails].some(v => v._going)) problems.push('offline also cuts tails');
      console.log('budget: voice ' + cost.toFixed(2) + ' · cap ' + VOICE_BUDGET + ' · max usage ' + maxUsed.toFixed(2) + ' · tails faded ' + tails1.filter(v => v._going).length + '/10 · stolen from the asking part ' + stolen3);
    } catch (e) { problems.push('exception: ' + (e.message || e)); }
    push({ name: 'voice budget shared by the parts (tails first; never another part\'s held note; offline without a cap)', peak: 0, ok: !problems.length, problems });
  }
  {
    // The players' notes and the limits (2026-11-16, Sergio: a Pattern of 8-note DX E-Piano chords «sounds a
    // fraction of a second and then stutters, and never recovers»). A player schedules the note-off together with
    // the note-on, so its notes enter `tails` while they still sound. (1) MAX_TAILS counts only the tails really in
    // their release: 24 scheduled notes are not trimmed, 20 released ones are, down to 16. (2) The CPU budget never
    // fades out a note that has not started (that only swaps a note for another): with a costly sound and 30
    // notes scheduled ahead, none is touched. (3) A tail faded by the budget lasts what it had left, at most
    // BUDGET_FADE — not 350 ms more (fading voices still render). Live simulated without rendering, as above.
    const problems = [];
    try {
      const mk = async st => { const ctx = new OfflineAudioContext(2, SR, SR), e = new AudioEngine(); e.S = { ...e.S, ...st }; await e.init(ctx); e.offline = false; return e; };
      const st = { waveA: 'sawtooth', waveB: 'sawtooth', levelA: 0.5, levelB: 0.5 };
      const e = await mk(st), f = k => 110 * Math.pow(2, (k % 24) / 12);
      for (let k = 0; k < 24; k++) { e._directOn('s' + k, f(k), 0.7, 0.5); e._directOff('s' + k, 1); }   // a player's chord: on at 0.5 s, off at 1 s
      const scheduled = [...e.tails], cut = scheduled.filter(v => v._going).length;
      if (cut) problems.push(cut + ' of 24 scheduled notes (still to sound) faded out as if they were tails');
      for (const v of scheduled) { if (v._timer) clearTimeout(v._timer); v.dispose(); } e.tails.clear();
      for (let k = 0; k < 20; k++) { e._directOn('r' + k, f(k), 0.7); e._directOff('r' + k); }      // 20 keys released now: real tails
      const rel = [...e.tails].filter(v => !v._going).length;
      if (rel !== 16) problems.push('20 real tails: ' + rel + ' left (expected MAX_TAILS = 16)');
      e.offline = true; e.allNotesOff();
      const costly = await mk({ waveA: 'fm4', waveB: 'fm4', levelA: 0.5, levelB: 0.5, vocAmt: 0.6 });
      for (let k = 0; k < 30; k++) { costly._directOn('c' + k, f(k), 0.7, 0.5); costly._directOff('c' + k, 0.6); }
      const lost = [...costly.tails, ...costly.going].filter(v => v._going).length;
      if (lost) problems.push(lost + ' notes that had not started were faded out by the budget (cost ' + Voice.cost(costly.S).toFixed(2) + ' each)');
      costly.offline = true; costly.allNotesOff();
      console.log('players and limits: scheduled notes cut ' + cut + '/24 · real tails kept ' + rel + '/20 · not-started notes lost ' + lost + '/30');
    } catch (e2) { problems.push('exception: ' + (e2.message || e2)); }
    push({ name: 'players\' notes and the limits (a scheduled note-off is not a tail · MAX_TAILS on real tails · the budget never drops a note that has not started)', peak: 0, ok: !problems.length, problems });
  }

  {
    // skin (10): the ONLY source of color is the token block of style.css
    // (:root and [data-theme]). Outside it, in the js/ui canvases (which read
    // the tokens through theme.js) and in index.html there can be no hex/rgb/hsl
    // literals, except black/white with alpha (shadow and highlight: relief, not
    // color). That way a new theme is made by redefining tokens and nothing is
    // hard-coded. The files are read over HTTP as the runner serves them; the
    // js files are those main.js imports from ui/ (except theme.js, which serves them).
    body.appendChild(el('st-cat', 'Skin'));
    const problems = [];
    const LIT = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(\s*\d[^)]*\)/gi;   // literal: hex, or rgb()/hsl() starting with a digit
    const shade = s => /^rgba?\(\s*(?:0\s*,\s*0\s*,\s*0|255\s*,\s*255\s*,\s*255)\s*[,/]/.test(s);   // black/white with alpha
    const lineOf = (txt, i) => txt.slice(0, i).split('\n').length;
    const blank = m => m.replace(/[^\n]/g, ' ');                       // blanks text without moving the lines
    const tokenBlock = sel => sel.split(',').every(s => /^\s*(:root|html)?(\[data-theme[^\]]*\])?\s*$/.test(s) && s.trim());
    const found = (label, txt, from, off) => { let h; LIT.lastIndex = 0;
      while ((h = LIT.exec(from))) if (!shade(h[0])) problems.push(label + ':' + lineOf(txt, off + h.index) + ' ' + h[0]); };
    try {
      const get = async f => (await fetch(f + '?t=' + Date.now())).text();
      const css = (await get('css/style.css')).replace(/\/\*[\s\S]*?\*\//g, blank);
      const re = /([^{}]+)\{([^{}]*)\}/g; let m;                        // block = selector { declarations }
      while ((m = re.exec(css))) if (!tokenBlock(m[1].trim())) found('style.css', css, m[2], m.index + m[1].length + 1);
      const main = await get('js/main.js');
      const files = [...main.matchAll(/from '\.\/ui\/(\w+)\.js'/g)].map(x => x[1]).filter(n => n !== 'theme');
      if (!files.length) problems.push('main.js without ui/ imports');
      for (const n of files) {
        const js = (await get('js/ui/' + n + '.js')).replace(/\/\*[\s\S]*?\*\//g, blank).replace(/\/\/[^\n]*/g, blank);
        found(n + '.js', js, js, 0);
      }
      const html = (await get('index.html')).replace(/<!--[\s\S]*?-->/g, blank);
      found('index.html', html, html, 0);
    } catch (e) { problems.push('reading: ' + e.message); }
    push({ name: 'skin: tokens (color only in :root/[data-theme]; canvases through theme.js)', peak: 0, ok: !problems.length, problems: problems.slice(0, 12) });
  }
  {
    // skin (10): the knob does not draw, it PUBLISHES. knobs.js sets --pos (0..1) on the
    // .knob and the CSS rotates the .ind carrier with it (−135° + pos·270°); log
    // knobs publish the position, not the value; amount knobs (act) at 0 get
    // .off and their indicator turns --edge-hi. On real visible knobs; they are restored.
    const problems = [];
    const byCfg = f => [...document.querySelectorAll('.knob[data-knob]')].find(k => k.offsetParent && PARAMS[k.dataset.knob] && CONTROLS[k.dataset.knob] && f(PARAMS[k.dataset.knob]));
    const lin = byCfg(c => !c.log && !c.act), lg = byCfg(c => c.log), act = byCfg(c => c.act);
    const pos = k => +k.style.getPropertyValue('--pos');
    const angle = k => { const m = getComputedStyle(k.querySelector('.ind')).transform.match(/matrix\(([^)]+)\)/); if (!m) return NaN;
      const [a, b] = m[1].split(',').map(Number); return Math.atan2(b, a) * 180 / Math.PI; };
    const near = (x, y, tol) => Math.abs(x - y) <= tol;
    if (!lin || !lg || !act) problems.push('missing sample knobs (visible linear/log/act)');
    else {
      const test = (k, label, v, want) => { CONTROLS[k.dataset.knob].set(v); if (!near(pos(k), want, 1e-3)) problems.push(label + ': --pos ' + pos(k) + ' ≠ ' + want.toFixed(3)); return angle(k); };
      for (const [k, label] of [[lin, 'linear ' + lin.dataset.knob], [lg, 'log ' + lg.dataset.knob]]) {
        const cfg = PARAMS[k.dataset.knob], keep = CONTROLS[k.dataset.knob].get();
        const a0 = test(k, label + ' min', cfg.min, 0), a1 = test(k, label + ' max', cfg.max, 1);
        if (!near(a0, -135, 0.5) || !near(a1, 135, 0.5)) problems.push(label + ': rotation ' + a0.toFixed(1) + '° / ' + a1.toFixed(1) + '° (expected −135 / 135)');
        test(k, label + ' def', cfg.def, cfg.log ? valToPos(cfg, cfg.def) : (cfg.def - cfg.min) / (cfg.max - cfg.min));
        CONTROLS[k.dataset.knob].set(keep);
      }
      const name = act.dataset.knob, keep = CONTROLS[name].get(), edgeHi = getComputedStyle(document.documentElement).getPropertyValue('--edge-hi').trim();
      CONTROLS[name].set(0);
      await new Promise(r => setTimeout(r, 450));   // --knob-ind is a registered <color> that FADES (0.3 s) to the off color
      const toRgb = c => { const d = document.createElement('div'); d.style.color = c; document.body.appendChild(d); const r = getComputedStyle(d).color; d.remove(); return r; };
      const ind0 = getComputedStyle(act).getPropertyValue('--knob-ind').trim();
      if (!act.classList.contains('off')) problems.push('act ' + name + ' at 0 without .off');
      if (toRgb(ind0) !== toRgb(edgeHi)) problems.push('act ' + name + ' at 0: indicator ' + ind0 + ' ≠ ' + edgeHi);
      CONTROLS[name].set(PARAMS[name].max);
      if (act.classList.contains('off')) problems.push('act ' + name + ' at maximum still .off');
      CONTROLS[name].set(keep);
    }
    const sl = document.getElementById('s_a');                        // the slider publishes the same way (sliders.js)
    if (!sl || !CONTROLS.a) problems.push('no sample slider (s_a)');
    else {
      const keep = CONTROLS.a.get(), sp = () => +sl.style.getPropertyValue('--pos');
      CONTROLS.a.set(PARAMS.a.min); if (!near(sp(), 0, 1e-3)) problems.push('slider at min: --pos ' + sp());
      CONTROLS.a.set(PARAMS.a.max); if (!near(sp(), 1, 1e-3)) problems.push('slider at max: --pos ' + sp());
      CONTROLS.a.set(keep);
    }
    push({ name: 'skin: knob and slider publish --pos; the CSS rotates and dims the indicator', peak: 0, ok: !problems.length, problems });
  }
  {
    // skin (10): theme selector. A theme is a `:root[data-theme="id"]` block
    // with --theme-name; the base :root is the default theme (--theme-id).
    // theme.js reads the stylesheets to fill the selector (one button per theme in the
    // File menu): adding a theme is adding CSS. A test theme is injected, chosen (via
    // the API and via its button), and it checks that the computed token changes and the
    // one theme.js serves to the canvases, that it is remembered and that it notifies
    // (theme-changed); everything is restored.
    const problems = [];
    const html = document.documentElement, before = currentTheme(), seg = document.getElementById('themeSeg');
    const btns = () => seg ? [...seg.querySelectorAll('button[data-theme-id]')] : [];
    let savedLS = null; try { savedLS = localStorage.getItem('subsdj.theme.v1'); } catch { /* no persistence */ }
    const st = document.createElement('style');
    st.textContent = ':root[data-theme="st-prueba"]{--theme-name:"Prueba";--accent:rgb(18 52 86);}';
    document.head.appendChild(st);
    try {
      const themes = listThemes(), base = themes.find(t => t.base), test = themes.find(t => t.id === 'st-prueba');
      if (!base || !base.name) problems.push('no base theme (:root with --theme-id / --theme-name)');
      if (!test || test.name !== 'Prueba') problems.push('the injected theme does not show up in listThemes()');
      if (!seg) problems.push('no theme selector (#themeSeg)');
      else if (btns().length < themes.length - 1) problems.push('the selector has ' + btns().length + ' buttons for ' + (themes.length - 1) + ' themes');
      let fired = 0; const onT = e => { if (e.detail.theme === 'st-prueba') fired++; };
      document.addEventListener('theme-changed', onT);
      const accent0 = getComputedStyle(html).getPropertyValue('--accent').trim();
      setTheme('st-prueba');
      const accent1 = getComputedStyle(html).getPropertyValue('--accent').trim();
      if (html.dataset.theme !== 'st-prueba') problems.push('data-theme not set');
      if (accent1 === accent0 || !/18/.test(accent1)) problems.push('computed --accent did not change: ' + accent1);
      if (token('--accent') !== '#123456') problems.push('theme.js serves ' + token('--accent') + ' ≠ #123456 (cache not cleared)');
      if (!fired) problems.push('no theme-changed event');
      if (localStorage.getItem('subsdj.theme.v1') !== 'st-prueba') problems.push('not remembered');
      document.removeEventListener('theme-changed', onT);
      if (seg && base) {                                  // through the user's path: its button in the File menu
        const on = btns().filter(b => b.classList.contains('active')).map(b => b.dataset.themeId);
        if (on.join() !== 'st-prueba') problems.push('the selector does not mark the theme (' + (on.join() || 'none') + ')');
        const bb = btns().find(b => b.dataset.themeId === base.id);
        if (!bb) problems.push('no button for the base theme');
        else {
          bb.click();
          if (html.dataset.theme) problems.push('choosing the base leaves data-theme=' + html.dataset.theme);
          if (getComputedStyle(html).getPropertyValue('--accent').trim() !== accent0) problems.push('the base does not restore --accent');
          if (localStorage.getItem('subsdj.theme.v1') !== base.id) problems.push('the selector does not remember the base');
          if (!bb.classList.contains('active')) problems.push('the base button is not marked');
        }
      }
      setTheme('no-existe');
      if (html.dataset.theme) problems.push('an unknown id does not fall back to the base');
    } catch (e) { problems.push('error: ' + e.message); }
    st.remove();
    setTheme(before, { remember: false });
    try { if (savedLS === null) localStorage.removeItem('subsdj.theme.v1'); else localStorage.setItem('subsdj.theme.v1', savedLS); } catch { /* no persistence */ }
    push({ name: 'skin: theme selector (stylesheets → buttons in the File menu, computed and served token, memory, event)', peak: 0, ok: !problems.length, problems });
  }

  {
    // library (13b), with a fake storage (the user's is not touched):
    // factory seeding + migrated v1 user presets; reseeding does not duplicate; deleting from
    // factory and «restoring» puts it back in ITS section; renamed/tweaked does not come
    // back in; sections (create, rename, move with order, reorder,
    // delete); favorites; accent-insensitive search; export → import into another
    // library (exact round trip, repeating does not duplicate); loose v2 bank and
    // scene; persistence; and the repo files by fetch (twice).
    body.appendChild(el('st-cat', 'Library'));
    const problems = [];
    const mkStore = () => { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } }; };
    const store = mkStore();
    const L = new Library({ key: 'subsdj.biblioteca.selftest', storage: store });
    const isNew = L.load({ user: { 'Mío 1': { cutoff: 0.5, reso: 3 } } });
    const nFactory = Object.values(FACTORY).reduce((a, c) => a + Object.keys(c).length, 0);
    if (!isNew) problems.push('load did not see it as new');
    if (L.presets().length !== nFactory + 1) problems.push('seeding: ' + L.presets().length + ' ≠ ' + (nFactory + 1));
    if (L.sections().map(s => s.name).join('|') !== Object.keys(FACTORY).join('|') + '|' + SEC_MINE) problems.push('sections: ' + L.sections().map(s => s.name).join('|'));
    const mine = L.presets().find(p => p.name === 'Mío 1');
    if (!mine || !(mine.data.cutoff > 1) || mine.data.reso !== 3) problems.push('v1 user preset not migrated');
    if (L.seedFactory() !== 0) problems.push('reseeding the factory duplicates');
    if (L.data.bankRev !== BANK_REV) problems.push('bankRev not stored');
    // factory metadata travels with the item (tags, play, the seed key with the revision, the seeding fingerprint)
    const bs = L.presets().find(p => p.name === 'Berlin Sequence');
    if (!bs || !bs.play || !(bs.tags || []).includes('berlin') || !bs.seedFp || bs.seedSec !== 'Motion' || bs.seed !== 'factory:' + BANK_REV + ':Berlin Sequence')
      problems.push('factory metadata or seed: ' + JSON.stringify(bs && { seed: bs.seed, tags: bs.tags, play: !!bs.play, fp: bs.seedFp, sec: bs.seedSec }));
    if (!L.search('berlin').some(i => i.name === 'Berlin Sequence')) problems.push('search by tag');
    // kinds: as seeded → factory; edited in place → modified, and resetToFactory brings the factory values
    // back; deletions (an item, a whole section) come back with restore; wipe forgets every key
    if (L.kind(bs) !== 'factory' || L.kind(mine) !== 'user') problems.push('kind: ' + L.kind(bs) + ' / ' + L.kind(mine));
    L.update(bs.id, { ...bs.data, cutoff: 123 });
    if (L.kind(bs) !== 'modified') problems.push('edited in place is not «modified»');
    if (!L.resetToFactory(bs.id) || L.kind(bs) !== 'factory' || bs.data.cutoff === 123 || !bs.play) problems.push('reset to factory');
    const snapI = L.remove(bs.id);
    if (L.item(bs.id) || !L.restore(snapI) || !L.item(bs.id) || L.items(bs.section).indexOf(L.item(bs.id)) < 0) problems.push('remove → restore');
    const secM = L.sectionByName('Motion'), nM = L.items(secM.id).length, snapS = L.deleteSectionUndoable(secM.id);
    if (L.sectionByName('Motion') || snapS.items.length !== nM || !L.restore(snapS) || !L.sectionByName('Motion') || L.items(secM.id).length !== nM) problems.push('delete section → restore');
    { const st2 = mkStore(), W = new Library({ key: 'subsdj.library.wipe', storage: st2 }); W.load(); st2.setItem('subsdj.presets.v2', '{}');
      W.wipe(); if (st2.getItem('subsdj.library.wipe') !== null || st2.getItem('subsdj.presets.v2') !== null || !W.load() || W.presets().length < 100) problems.push('wipe'); }
    const acid = L.presets().find(p => p.name === 'Acid Line'), secAcid = acid && acid.section;
    L.remove(acid.id);
    if (L.presets().some(p => p.name === 'Acid Line')) problems.push('delete does not delete');
    if (L.seedFactory() !== 1) problems.push('restore factory does not put back exactly 1');
    const acid2 = L.presets().find(p => p.name === 'Acid Line');
    if (!acid2 || acid2.section !== secAcid) problems.push('restored outside its section');
    L.rename(acid2.id, 'Ácido mío'); L.update(mine.id, { cutoff: 999 });
    if (L.seedFactory() !== 0) problems.push('renamed or tweaked gets duplicated on restore');
    const sT = L.createSection('Prueba'); L.renameSection(sT, 'Prueba 2');
    if (!L.section(sT) || L.section(sT).name !== 'Prueba 2') problems.push('rename section');
    const [a, b, c] = L.presets().slice(0, 3);
    L.move(a.id, sT); L.move(b.id, sT); L.move(c.id, sT, a.id);          // c before a → c, a, b
    if (L.items(sT).map(i => i.id).join() !== [c.id, a.id, b.id].join()) problems.push('move/order: ' + L.items(sT).map(i => i.name).join(','));
    L.moveSection(sT, -1);
    const secs = L.sections(); if (secs[secs.length - 2].id !== sT) problems.push('reorder section');
    L.fav(a.id); if (L.favorites().length !== 1 || !L.item(a.id).fav) problems.push('favorite');
    L.fav(a.id); if (L.favorites().length !== 0) problems.push('remove favorite');
    if (!L.search('acido').some(i => i.id === acid2.id) || L.search('ACIDO MIO').length !== 1) problems.push('accent-insensitive search');
    const fingerprint = X => X.sections().map(s => s.name + ':' + X.items(s.id).map(i => i.name + (i.fav ? '*' : '') + '/' + i.type).join(',')).join('|');
    const json = JSON.parse(JSON.stringify(L.exportData()));
    const M = new Library({ key: 'x', storage: mkStore() }); M.load({ seed: false });
    const r1 = M.importData(json), r2 = M.importData(json);
    if (r1.type !== 'library' || r1.n !== L.items().length || r2.n !== 0) problems.push('import round trip: ' + r1.n + '/' + L.items().length + ', repeated ' + r2.n);
    if (fingerprint(M) !== fingerprint(L)) problems.push('content after importing');
    const rb = M.importData({ formato: 'subsdj-presets-v2', presets: { 'Nuevo': { cutoff: 500 }, 'Mío 1': { cutoff: 999 } } });   // «Mío 1» is already there, identical
    if (rb.type !== 'bank' || rb.n !== 1 || !M.sectionByName(SEC_IMPORT)) problems.push('import v2 bank: ' + rb.n);
    const re = M.importData({ formato: 'subsdj-escena-v1', nombre: 'Esc', partes: [] });
    const mScenesSec = M.sectionByName(SEC_SCENES);
    if (re.type !== 'scene' || re.n !== 1 || !mScenesSec || M.items(mScenesSec.id)[0].type !== 'scene') problems.push('import scene');
    const sP = M.sectionByName('Prueba 2');
    if (M.deleteSection(sP.id) !== 3 || M.sectionByName('Prueba 2')) problems.push('delete section with content');
    const L2 = new Library({ key: 'subsdj.biblioteca.selftest', storage: store }); L2.load();
    if (fingerprint(L2) !== fingerprint(L)) problems.push('does not persist');
    const f1 = await L.seedRepoFiles(), f2 = await L.seedRepoFiles();
    const lScenesSec = L.sectionByName(SEC_SCENES), scenes = lScenesSec ? L.items(lScenesSec.id) : [];
    if (f1.n !== REPO_SCENES.length || f2.n !== 0 || f1.errors.length || scenes.length !== REPO_SCENES.length || scenes.some(i => i.type !== 'scene'))   // the repo scenes (no repo bank since 1.5.0)
      problems.push('files: ' + f1.n + '/' + f2.n + ' errors ' + f1.errors.join(',') + ' scenes ' + scenes.length);
    // ⟲ Restore factory also REFRESHES an untouched copy seeded with older content (the bank is
    // tuned between revisions: Sergio heard the old Marimba after Ctrl+F5 and Restore, 2026-10-31)
    const wp = L.presets().find(p => p.name === 'Warm Pad' && p.origin === 'factory');
    wp.data = { ...wp.data, cutoff: 999 }; wp.seedFp = fnv(canon(wp.data));   // «seeded that way»: untouched, but older
    const rf = await L.restoreFactory();
    const wp2 = L.presets().find(p => p.name === 'Warm Pad' && p.origin === 'factory');
    if (!(rf.replaced >= 1) || !wp2 || wp2.data.cutoff === 999 || L.kind(wp2) !== 'factory') problems.push('restore factory does not refresh an outdated untouched copy (replaced ' + rf.replaced + ')');
    // names are cut to MAX_NAME (24) on add and on rename, presets and sections alike: longer ones broke
    // the header (the picker shows «Section · Preset») and the cards (Sergio, 2026-11-01)
    const sLong = L.createSection('S'.repeat(60)), pLong = L.add({ name: 'P'.repeat(60), section: sLong, data: {} });
    if (L.section(sLong).name.length !== MAX_NAME || L.item(pLong).name.length !== MAX_NAME) problems.push('long names are not cut to ' + MAX_NAME + ' on add: section ' + L.section(sLong).name.length + ', preset ' + L.item(pLong).name.length);
    L.rename(pLong, 'R'.repeat(60)); L.renameSection(sLong, 'T'.repeat(60));
    if (L.section(sLong).name.length !== MAX_NAME || L.item(pLong).name.length !== MAX_NAME) problems.push('long names are not cut to ' + MAX_NAME + ' on rename');
    if (MAX_NAME !== 24 || +document.getElementById('presetName').maxLength !== MAX_NAME) problems.push('the Save-as field does not share the limit (' + document.getElementById('presetName').maxLength + ')');
    console.log('library: factory ' + nFactory + ' · repo ' + f1.n + ' · sections ' + L.sections().length + ' · items ' + L.items().length + ' · restore refreshed ' + rf.replaced + ' · names ≤ ' + MAX_NAME);
    push({ name: 'library (seeding · delete/restore · sections · move · ★ · search · export/import · files · names ≤ ' + MAX_NAME + ')', peak: 0, ok: !problems.length, problems });
  }
  {
    // The factory bank (docs/BANK.md): metadata (unique short names, a play line, tags from the
    // vocabulary, a valid use, keys the registry knows, the Ring and cutLFO rules) and COVERAGE:
    // every feature of the synth — waves, filters, LFO shapes, matrix sources and destinations… —
    // shown by at least one preset (tools/bank-report.mjs prints the table).
    body.appendChild(el('st-cat', 'Factory bank'));
    const problems = validateBank(k => k in CONTROLS);
    const cov = coverage();
    if (cov.holes.length) problems.push('features no preset shows: ' + cov.holes.join(', '));
    const n = Object.keys(META).length;
    console.log('bank: rev ' + BANK_REV + ' · ' + n + ' presets in ' + BANK.length + ' categories · coverage ' + (cov.features.length - cov.holes.length) + '/' + cov.features.length);
    push({ name: 'factory bank: metadata of ' + n + ' presets and coverage of ' + cov.features.length + ' features', peak: 0, ok: !problems.length, problems: problems.slice(0, 6) });
  }
  {
    // Bank revision sync (1.5.0, docs/BANK.md): a library seeded by 1.4 (no bankRev, items without
    // seedFp) loads under the new bank: the untouched, unstarred factory / repo-bank / scene copies go,
    // the renamed, moved, edited or ★ ones stay, the empty old sections go (a user's empty one stays),
    // the new bank comes in with its categories first (an old copy identical to a new preset is not
    // duplicated), the scenes are re-seeded (files = false); loading again changes nothing.
    body.appendChild(el('st-cat', 'Bank sync'));
    const problems = [];
    try {
      const mkStore = () => { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } }; };
      const store = mkStore(), fp = d => fnv(canon(d));
      const oldWarm = FX.warmPad, oldPluck = FX.pluckBass, oldKick = FX.kick808;   // 1.4 data: their fingerprints are in LEGACY_FP
      for (const [k, d] of [['factory:Warm Pad', oldWarm], ['factory:Pluck Bass', oldPluck], ['factory:808 Kick', oldKick]])
        if (!LEGACY_FP[k] || !LEGACY_FP[k].f.includes(fp(d))) problems.push('LEGACY_FP does not match the 1.4 data of ' + k + ' (canon/fnv changed?)');
      // a library seeded earlier holds OLDER content (Restore factory never updated a copy): any version counts
      if (!(LEGACY_FP['factory:Warm Pad'].f.length > 1)) problems.push('LEGACY_FP has a single version of Warm Pad (the history is missing)');
      const dawn = { format: 'subsdj-scene-v2', name: 'Dawn', parts: [] };   // a scene seeded the 1.5.0 way: its fingerprint stored with it
      // a demo pair flattened into «★ Mine» before the library (origin user): its untouched copy goes, a tweaked one stays
      const demos = await (await fetch('subsdj-demos.json', { cache: 'no-store' })).json();
      // one of the demos those old versions did flatten (DEMO_FP): new pairs go on top of the file and never were
      const asCopy = n => migratePreset(migrateV1(demos.presets[n]));
      const demoName = Object.keys(demos.presets).find(n => DEMO_FP.has(fnv(canon(asCopy(n))))), demoData = asCopy(demoName);
      const lib = { format: 'subsdj-library-v2', next: 20, files: true,
        sections: [{ id: 's1', name: 'Pads' }, { id: 's2', name: 'Bass' }, { id: 's3', name: 'Presets 2.0' }, { id: 's4', name: '★ Mine' }, { id: 's5', name: 'Scenes' }, { id: 's6', name: 'My empty one' }, { id: 's7', name: 'Keys' }],
        items: [
          { id: 'p1', type: 'preset', name: 'Warm Pad', section: 's1', fav: false, origin: 'factory', seed: 'factory:Warm Pad', data: { ...oldWarm } },       // untouched → goes
          { id: 'p2', type: 'preset', name: 'Warm Pad', section: 's4', fav: false, origin: 'factory', seed: 'factory:Warm Pad', data: { ...oldWarm } },       // moved → stays
          { id: 'p3', type: 'preset', name: 'Pluck Bass', section: 's2', fav: true, origin: 'factory', seed: 'factory:Pluck Bass', data: { ...oldPluck } },   // ★ → stays
          { id: 'p4', type: 'preset', name: 'My bass', section: 's2', fav: false, origin: 'factory', seed: 'factory:Pluck Bass', data: { ...oldPluck } },     // renamed → stays
          { id: 'p5', type: 'preset', name: 'Pluck Bass', section: 's2', fav: false, origin: 'factory', seed: 'factory:Pluck Bass', data: { ...oldPluck, dist: 0.9 } },   // edited → stays
          { id: 'p6', type: 'preset', name: 'Rhodes', section: 's7', fav: true, origin: 'factory', seed: 'factory:Rhodes', data: { ...META['Rhodes'].data } },   // ★ and identical to a new preset → stays, the new one is not duplicated
          { id: 'p7', type: 'preset', name: 'Mine', section: 's4', fav: false, origin: 'user', seed: null, data: { cutoff: 500 } },                           // user → stays
          { id: 'p9', type: 'preset', name: demoName, section: 's4', fav: false, origin: 'user', seed: 'user:' + demoName, data: { ...demoData } },           // demo copy → goes
          { id: 'p10', type: 'preset', name: demoName + ' mine', section: 's4', fav: false, origin: 'user', seed: 'user:' + demoName + ' mine', data: { ...demoData } },   // renamed → stays
          { id: 'e8', type: 'scene', name: 'Dawn', section: 's5', fav: false, origin: 'scene', seed: 'scene:1:Dawn', seedFp: fp(dawn), seedSec: 'Scenes', data: dawn } ] };   // untouched repo scene → goes
      store.setItem('subsdj.library.sync', JSON.stringify(lib));
      const L = new Library({ key: 'subsdj.library.sync', storage: store });
      const wasNew = L.load();
      const it = id => L.item(id), count = n => L.items().filter(i => i.name === n).length;
      if (wasNew) problems.push('treated as new');
      if (L.data.bankRev !== BANK_REV) problems.push('bankRev not set');
      if (it('p1')) problems.push('untouched factory copy kept');
      if (!it('p2') || L.section(it('p2').section).name !== '★ Mine') problems.push('moved copy lost');
      if (!it('p3') || !it('p3').fav) problems.push('★ copy lost');
      if (!it('p4') || it('p4').name !== 'My bass') problems.push('renamed copy lost');
      if (!it('p5') || it('p5').data.dist !== 0.9) problems.push('edited copy lost');
      if (!it('p6') || count('Rhodes') !== 1) problems.push('★ copy identical to the new preset: kept ' + !!it('p6') + ', ×' + count('Rhodes'));
      if (!it('p7')) problems.push('user preset lost');
      if (it('p9')) problems.push('demo copy in ★ Mine kept');
      if (!it('p10')) problems.push('renamed demo copy lost');
      if (it('e8')) problems.push('untouched repo scene kept');
      if (L.sectionByName('Presets 2.0')) problems.push('empty «Presets 2.0» section kept');
      if (!L.sectionByName('My empty one')) problems.push('the user\'s empty section went');
      if (L.data.files !== false) problems.push('files not reset (the scenes would not re-seed)');
      const secs = L.sections().map(s => s.name), want = BANK.map(c => c.cat);
      if (secs.slice(0, want.length).join('|') !== want.join('|')) problems.push('bank categories not first and in order: ' + secs.join('|'));
      const missing = Object.keys(META).filter(n => !count(n));
      if (missing.length) problems.push('new bank not fully in: ' + missing.slice(0, 5).join(', '));
      if (count('Warm Pad') !== 2) problems.push('Warm Pad: expected the moved old one + the new one, got ' + count('Warm Pad'));
      if (count('Pluck Bass') !== 2) problems.push('Pluck Bass: expected ★ + edited, got ' + count('Pluck Bass'));
      const before = JSON.stringify(L.data);
      const L2 = new Library({ key: 'subsdj.library.sync', storage: store }); L2.load();
      if (JSON.stringify(L2.data) !== before) problems.push('a second load changes the library');
      // importing a library exported by an older version (here a 1.3.0 one, in Spanish): its untouched
      // factory copies are skipped (the bank has their successors), the tweaked ones come in
      const oldSaw = FX.supersawPad;
      if (!LEGACY_FP['factory:Supersaw Pad'].f.includes(fp(oldSaw))) problems.push('LEGACY_FP does not know the 1.4 Supersaw Pad');
      const exp = { formato: 'subsdj-biblioteca-v1', next: 3, secciones: [{ id: 's1', nombre: 'Pads' }], items: [
        { id: 'p1', tipo: 'preset', nombre: 'Supersaw pad', seccion: 's1', fav: false, origen: 'fabrica', semilla: 'fabrica:Supersaw pad', datos: { ...oldSaw } },
        { id: 'p2', tipo: 'preset', nombre: 'Supersaw pad', seccion: 's1', fav: false, origen: 'fabrica', semilla: 'fabrica:Supersaw pad', datos: { ...oldSaw, cutoff: 777 } } ] };
      const n0 = count('Supersaw Pad'), ri = L.importData(exp);
      if (ri.n !== 1 || count('Supersaw Pad') !== n0 + 1) problems.push('import of an old library: ' + ri.n + ' added, Supersaw Pad ×' + count('Supersaw Pad') + ' (expected the untouched copy skipped, the tweaked one in)');
      console.log('bank sync: ' + lib.items.length + ' old items → ' + L.items().length + ' (' + L.sections().length + ' sections)');
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    push({ name: 'bank sync: a 1.4 library follows the new bank, keeping what the user touched or starred', peak: 0, ok: !problems.length, problems });
  }
  {
    // Format version (7.4): everything SUBSDJ writes says 'subsdj-<kind>-v<N>'. A stored library a
    // NEWER SUBSDJ wrote (or junk) is never overwritten: it is kept aside under key.unreadable, reported
    // (unreadable.reason), can be exported raw and discarded, and a fresh library is seeded; a second
    // load still reports it. Importing such a file throws and brings nothing in; a scene too. A file from
    // a newer version with settings this one does not know: the cleaner counts what it drops (the UI
    // says so). exportData carries the app version. A save that does not land is reported (onSaveError).
    body.appendChild(el('st-cat', 'Format version'));
    const problems = [];
    try {
      const mkStore = () => { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; }, m }; };
      const store = mkStore(), KEY = 'subsdj.library.fmt';
      const newer = { format: 'subsdj-library-v9', next: 1, sections: [{ id: 's1', name: 'Future' }], items: [{ id: 'p1', type: 'preset', name: 'Tomorrow', section: 's1', data: { cutoff: 1234, hyperdrive: 1 } }] };
      store.setItem(KEY, JSON.stringify(newer));
      const L = new Library({ key: KEY, storage: store });
      const isNew = L.load();
      if (!isNew) problems.push('a newer library was taken as readable');
      if (!L.unreadable || !/newer SUBSDJ/.test(L.unreadable.reason)) problems.push('unreadable not reported: ' + JSON.stringify(L.unreadable));
      if (!(L.unreadableRaw() || '').includes('hyperdrive')) problems.push('the newer library was not kept aside as it was');
      if (!L.presets().find(p => p.name === 'Warm Pad')) problems.push('no fresh library seeded beside it');
      if ((store.getItem(KEY) || '').includes('hyperdrive')) problems.push('the newer library was overwritten');
      const L2 = new Library({ key: KEY, storage: store }); L2.load();
      if (!L2.unreadable) problems.push('a second load forgot the copy kept aside');
      L2.discardUnreadable();
      if (store.getItem(KEY + '.unreadable') !== null || L2.unreadable) problems.push('discard did not forget it');
      // junk in the key (not JSON, not ours) is kept aside too, never overwritten
      const s2 = mkStore(); s2.setItem(KEY, '{"hello":1}');
      const L3 = new Library({ key: KEY, storage: s2 }); L3.load();
      if (!L3.unreadable || !(L3.unreadableRaw() || '').includes('hello')) problems.push('junk in the key was not kept aside');
      // importing a newer file: refused whole; an unknown kind: refused; nothing comes in
      const n0 = L.items().length;
      for (const [j, re] of [[newer, /newer SUBSDJ/], [{ format: 'subsdj-fingerprints-v1', presets: { X: { cutoff: 1 } } }, /not a SUBSDJ/], [{ format: 'subsdj-scene-v9', parts: [] }, /newer SUBSDJ/]]) {
        let msg = ''; try { L.importData(j); } catch (e) { msg = (e && e.message) || ''; }
        if (!re.test(msg)) problems.push('import of ' + j.format + ' not refused as expected: «' + msg + '»');
      }
      if (L.items().length !== n0) problems.push('a refused import added items');
      let sceneMsg = ''; try { applySceneJSON(null, { format: 'subsdj-scene-v9', parts: [] }); } catch (e) { sceneMsg = (e && e.message) || ''; }
      if (!/newer SUBSDJ/.test(sceneMsg)) problems.push('a newer scene is not refused with the right message: «' + sceneMsg + '»');
      // a v2 file with settings we do not know: counted by the cleaner, the preset comes in without them
      let dropped = 0;
      const clean = d => { const c = {}; for (const k in d) if (k in CONTROLS) c[k] = d[k]; dropped += Object.keys(d).length - Object.keys(c).length; return c; };
      const v2 = { format: 'subsdj-library-v2', app: '9.0.0', sections: [{ id: 's1', name: 'Future' }], items: [{ id: 'p1', type: 'preset', name: 'Tomorrow', section: 's1', origin: 'user', data: { cutoff: 1234, hyperdrive: 1, warp: 2 } }] };
      const ri = L.importData(v2, { clean });
      const tm = L.presets().find(p => p.name === 'Tomorrow');
      if (ri.n !== 1 || !tm || 'hyperdrive' in tm.data || tm.data.cutoff !== 1234 || dropped !== 2) problems.push('newer settings: added ' + ri.n + ', dropped ' + dropped + ', data ' + JSON.stringify(tm && tm.data));
      const ex = L.exportData();
      if (ex.app !== VERSION || !describeFormat(ex) || !describeFormat(ex).known) problems.push('export without the app version or a known format: ' + ex.app + ' ' + ex.format);
      if (unreadableReason({ cutoff: 1 }) !== null || unreadableReason({ format: 'subsdj-presets-v2', presets: {} }) !== null) problems.push('a loose map or a v2 bank reported unreadable');
      // a save that does not land is reported
      const bad = mkStore(); bad.setItem = () => { throw new Error('QuotaExceededError'); };
      const L4 = new Library({ key: KEY, storage: bad }); let told = 0; L4.onSaveError = () => told++;
      L4.load();
      if (!told || !L4.saveError) problems.push('a failed save was not reported (told ' + told + ')');
      console.log('format: known ' + JSON.stringify(KNOWN_FORMATS) + ' · newer library kept aside ' + (L.unreadable ? L.unreadable.size : 0) + ' chars');
    } catch (e) { problems.push('exception: ' + ((e && e.message) || e)); }
    push({ name: 'format version: a newer library is kept aside, a newer file refused whole, unknown settings counted', peak: 0, ok: !problems.length, problems });
  }
  {
    // The 1.4 bank archive (subsdj-bank-1.4.json): a library file with the whole old bank —
    // factory, «Presets 2.0» and the four scenes with their presets inlined — importable
    // (File ▾ → Import) into a library that already has the new bank; twice, without duplicates.
    body.appendChild(el('st-cat', 'Bank archive'));
    const problems = [];
    try {
      const j = await (await fetch('subsdj-bank-1.4.json', { cache: 'no-store' })).json();
      const m = {}, store = { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } };
      const L = new Library({ key: 'subsdj.library.archive', storage: store }); L.load();
      // an archived preset identical (name and content) to one of the new bank is not duplicated
      const same = j.items.filter(it => META[it.name] && canon(META[it.name].data) === canon(it.data)).length;
      const n0 = L.items().length, r1 = L.importData(j), r2 = L.importData(j);
      if (r1.type !== 'library' || r1.n !== j.items.length - same || r2.n !== 0) problems.push('import: ' + r1.n + '/' + (j.items.length - same) + ' (' + same + ' identical to the new bank), repeated ' + r2.n);
      if (L.items().length !== n0 + j.items.length - same) problems.push('count after import');
      if (!(j.items.length >= 160) || j.sections.some(s => !s.name.startsWith('1.4 · '))) problems.push('archive content: ' + j.items.length + ' items, sections ' + j.sections.map(s => s.name).join(','));
      const sc = L.items().filter(i => i.type === 'scene' && i.origin === 'archive');
      if (sc.length !== 4 || !sc.every(s => s.data.parts.every(p => p.state))) problems.push('archived scenes: ' + sc.length + ', presets inlined: ' + sc.every(s => s.data.parts.every(p => p.state)));
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    push({ name: 'bank archive: subsdj-bank-1.4.json imports whole (164 items), twice without duplicates', peak: 0, ok: !problems.length, problems });
  }
  {
    // 1.3.0 compatibility (1.4.0, everything in English): what was saved up to 1.3.0 had
    // keys, values and names in Spanish and is translated ON LOAD (engine/legacy.js).
    // (1) a preset with old values = its English equivalent, over the base; (2) an
    // applied v1 scene = the same scene written in v2 (identical JSON); (3) a v1
    // library under its old key: v2 format, factory sections and names translated, the
    // seed translated (restoring the factory does not duplicate it), favorite and user data
    // kept, the A/B demos gone; (4) a MIDI map with a renamed key.
    body.appendChild(el('st-cat', 'Compatibility'));
    const NAME = '1.3.0 compatibility (preset · scene · library · MIDI map in Spanish are translated on load)';
    const problems = [];
    try {
      // (1) preset
      const ES = { waveA: 'tabla', waveB: 'cuerda', wtSet: 'formante', reverbType: 'placa', driveChar: 'plegado', envmMode: 'bucle',
        lfoPhase: 'voz', stReset: 'tocar', cutLfoSync: '1 c', dlySync: 'libre', st2Div: '1 c', st3Drift: '2 c', seqNotes: 'dórica', vocVida: 0.4, resBrillo: 0.7 };
      const EN = { waveA: 'wavetable', waveB: 'string', wtSet: 'formant', reverbType: 'plate', driveChar: 'fold', envmMode: 'loop',
        lfoPhase: 'voice', stReset: 'play', cutLfoSync: '1 bar', dlySync: 'free', st2Div: '1 bar', st3Drift: '2 bars', seqNotes: 'dorian', vocLife: 0.4, resBright: 0.7 };
      const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v);
      if (canon(withPresetBase(ES)) !== canon(withPresetBase(EN))) problems.push('preset: the Spanish values do not translate to the same as their English version');
      for (const k in EN) if (!(k in PARAMS)) problems.push('preset: «' + k + '» is not a parameter');
      // (2) v1 scene = the same in v2
      const v1 = { formato: 'subsdj-escena-v1', nombre: 'Coro robótico', fecha: '2026-10-01T00:00:00Z',
        sala: { bpm: 66, dlySync: 'libre', reverbType: 'placa', fb: 0.4, master: 1 },
        director: { seed: 3, armonia: { root: 2, scale: 'penta menor', prog: [1, 4], bars: 2, modo: 'funciones' },
          arreglo: { energia: 0.5, vaiven: 0.3, ciclo: 8, apertura: 0.4, sorpresa: 0.1 },
          jugadores: [{ mode: 'pulso', k: 5, n: 12, acento: 0.4, respira: 2, cicloP: 4, umbral: 0.2, deriva: 'cutoff', derivaAmt: 0.2 },
            { mode: 'acorde', notas: 4 }, { mode: 'melodia', densidad: 0.5, silencio: 0.2, gravedad: 0.7, rango: 2 }, { mode: 'raiz', quinta: 1, cada: 2 }] },
        partes: [{ preset: 'Bombo 808', ajustes: { reverbMix: 0 } }, { nombre: 'Mi pad', presetVal: 'f:Pad cálido', estado: { waveA: 'tabla', wtSet: 'formante', reverbType: 'placa', vocVida: 0.3 } }] };
      const v2 = { format: 'subsdj-scene-v2', name: 'Robot Choir', date: '2026-10-01T00:00:00Z',
        room: { bpm: 66, dlySync: 'free', reverbType: 'plate', fb: 0.4, master: 1 },
        conductor: { seed: 3, harmony: { root: 2, scale: 'minor penta', prog: [1, 4], bars: 2, mode: 'functions' },
          arrangement: { energy: 0.5, sway: 0.3, cycle: 8, open: 0.4, surprise: 0.1 },
          players: [{ mode: 'pulse', k: 5, n: 12, accent: 0.4, breathe: 2, breatheCycle: 4, threshold: 0.2, drift: 'cutoff', driftAmt: 0.2 },
            { mode: 'chord', notes: 4 }, { mode: 'melody', density: 0.5, rest: 0.2, gravity: 0.7, range: 2 }, { mode: 'root', fifth: 1, every: 2 }] },
        parts: [{ preset: '808 Kick', settings: { reverbMix: 0 } }, { name: 'Mi pad', presetVal: 'f:Warm Pad', state: { waveA: 'wavetable', wtSet: 'formant', reverbType: 'plate', vocLife: 0.3 } }] };
      const viaScene = async j => { const ctx = new OfflineAudioContext(2, SR, SR), sc = await createScene(ctx, []); applySceneJSON(sc, j); const o = sceneToJSON(sc); delete o.date; return canon(o); };
      const s1 = await viaScene(JSON.parse(JSON.stringify(v1))), s2 = await viaScene(v2);
      if (s1 !== s2) problems.push('scene: the v1 does not end up equal to the v2');
      if (!s1.includes('"808 Kick"') || !s1.includes('"mode":"functions"') || !s1.includes('"threshold":0.2')) problems.push('scene: names, mode or keys not translated');
      // (3) v1 library under its old key
      const m = {}, store = { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } };
      const lib1 = { formato: 'subsdj-biblioteca-v1', next: 9, ficheros: true,
        secciones: [{ id: 's1', nombre: 'Pads' }, { id: 's2', nombre: 'Demos A/B' }, { id: 's3', nombre: '★ Míos' }, { id: 's4', nombre: 'Escenas' }],
        items: [
          { id: 'p1', tipo: 'preset', nombre: 'Pad cálido', seccion: 's1', fav: true, origen: 'fabrica', semilla: 'fabrica:Pad cálido', datos: { ...FX.warmPad } },
          { id: 'p2', tipo: 'preset', nombre: 'DUB 1 · algo', seccion: 's2', fav: false, origen: 'demos', semilla: 'demos:DUB 1 · algo', datos: { cutoff: 900 } },
          { id: 'p3', tipo: 'preset', nombre: 'Mi pad', seccion: 's3', fav: false, origen: 'usuario', semilla: null, datos: { reverbType: 'placa', vocBrillo: 0.6 } },
          { id: 'p4', tipo: 'preset', nombre: 'Mi bombo', seccion: 's1', fav: false, origen: 'fabrica', semilla: 'fabrica:Bombo 808', datos: { cutoff: 120 } },
          { id: 'e5', tipo: 'escena', nombre: 'Coro robótico', seccion: 's4', fav: false, origen: 'escena', semilla: 'escena:Coro robótico', datos: v1 }] };
      store.setItem('subsdj.biblioteca.v1', JSON.stringify(lib1));
      const L = new Library({ key: 'subsdj.library.compat', storage: store });
      const wasNew = L.load();
      const sec = L.sections().map(s => s.name).join('|'), it = id => L.item(id);
      if (wasNew) problems.push('library: the v1 was treated as new');
      if (L.data.format !== 'subsdj-library-v2' || !store.getItem('subsdj.library.compat') || !store.getItem('subsdj.biblioteca.v1')) problems.push('library: format or storage keys');
      // translated AND synced with the 1.5.0 bank (the bank's categories first, then ★ Mine and Scenes)
      if (sec !== BANK.map(c => c.cat).join('|') + '|★ Mine|Scenes') problems.push('library: sections ' + sec);
      if (!it('p1') || it('p1').name !== 'Warm Pad' || it('p1').seed !== 'factory:Warm Pad' || !it('p1').fav || it('p1').origin !== 'factory') problems.push('library: factory preset not translated');
      if (it('p2')) problems.push('library: the A/B demos are still there');
      if (!it('p3') || it('p3').name !== 'Mi pad' || it('p3').data.reverbType !== 'plate' || it('p3').data.vocBright !== 0.6 || it('p3').origin !== 'user') problems.push('library: user preset');
      if (!it('p4') || it('p4').name !== 'Mi bombo' || it('p4').seed !== 'factory:808 Kick') problems.push('library: renamed by the user');
      if (!it('e5') || it('e5').type !== 'scene' || it('e5').name !== 'Robot Choir' || it('e5').data.format !== 'subsdj-scene-v2') problems.push('library: scene');
      if (L.data.bankRev !== BANK_REV) problems.push('library: not synced with the bank');
      if (L.seedFactory() !== 0) problems.push('library: restoring the factory after the sync adds items');
      const dup = n => L.items().filter(x => x.name === n).length;
      // the ★ old Warm Pad stays next to the new one; the renamed «Mi bombo» stays and the new 808 Kick comes in
      if (dup('Warm Pad') !== 2 || dup('808 Kick') !== 1 || dup('Mi bombo') !== 1) problems.push('library: after the bank sync (Warm Pad ×' + dup('Warm Pad') + ', 808 Kick ×' + dup('808 Kick') + ', Mi bombo ×' + dup('Mi bombo') + ')');
      // (4) MIDI map with an old key
      const prevDev = getDevice(), K = 'subsdj.midimap.v1:compat';
      localStorage.setItem(K, JSON.stringify({ pickup: false, ccs: { 41: { id: 'vocVida', lo: 0, hi: 1 } } }));
      setDevice('compat');
      if (!getMap().ccs[41] || getMap().ccs[41].id !== 'vocLife') problems.push('MIDI map: vocVida does not become vocLife');
      localStorage.removeItem(K); setDevice(prevDev);
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }

  {
    // modulation matrix: two A/B renders through the real path.
    // B1: env→amp at −1 must clearly ATTENUATE against the base render (the route
    //     really sounds). B2: cutoff modulated to the negative maximum NEVER silences
    //     (it goes through the filter detune, exponential: 0 Hz is unreachable).
    body.appendChild(el('st-cat', 'Matrix'));
    let r;
    try {
      loadState({});
      const rA = await renderState(structuredClone(engine.S));
      loadState({ mx1src: 'env', mx1dst: 'amp', mx1amt: -1 });
      const rB1 = await renderState(structuredClone(engine.S));
      loadState({ mx1src: 'lfoCut', mx1dst: 'cutoff', mx1amt: -1, cutLfoSpd: 3 });
      const rB2 = await renderState(structuredClone(engine.S));
      const problems = [];
      if (rB1.bad || rB2.bad) problems.push('NaN/Inf in renders with the matrix');
      if (!(rB1.peak > SILENCE * 0.2 && rB1.peak < rA.peak * 0.75))
        problems.push('env→amp −1 does not attenuate (base ' + dB(rA.peak) + ' vs ' + dB(rB1.peak) + ')');
      if (!(rB2.peak > SILENCE))
        problems.push('cutoff at −1 silenced the render (impossible by design: ' + dB(rB2.peak) + ')');
      r = { name: 'matrix (env→amp attenuates · cutoff never reaches 0 Hz)', peak: rB2.peak, ok: !problems.length, problems };
    } catch (e) {
      r = { name: 'matrix (env→amp attenuates · cutoff never reaches 0 Hz)', peak: 0, ok: false,
            problems: ['exception: ' + ((e && e.message) || e)] };
    }
    push(r);
  }

  {
    // wavetable: morph 0 (sine frame) and morph 1 (pulse frame) must give
    // CLEARLY different, clean renders. Deterministic: copy 0 of the
    // unison keeps the configured phase and the base state has no randomness.
    body.appendChild(el('st-cat', 'Wavetable'));
    let r;
    try {
      loadState({ waveA: 'wavetable', levelA: 1, levelB: 0, wtPos: 0 });
      const bA = await renderBuf(structuredClone(engine.S));
      loadState({ waveA: 'wavetable', levelA: 1, levelB: 0, wtPos: 1 });
      const bB = await renderBuf(structuredClone(engine.S));
      const aA = analyze(bA), aB = analyze(bB);
      const cA = bA.getChannelData(0), cB = bB.getChannelData(0);
      let d = 0, en = 0;
      for (let i = 0; i < cA.length; i += 16) { const x = cA[i] - cB[i]; d += x * x; en += cA[i] * cA[i]; }
      const diff = Math.sqrt(d / Math.max(1e-12, en));
      const problems = [];
      if (aA.bad || aB.bad) problems.push('NaN/Inf');
      if (aA.peak <= SILENCE || aB.peak <= SILENCE) problems.push('silence (' + dB(aA.peak) + ' / ' + dB(aB.peak) + ')');
      if (aA.peak > 1 || aB.peak > 1) problems.push('clipping');
      if (!(diff > 0.3)) problems.push('morph 0 vs 1 barely differs (diff ' + diff.toFixed(3) + ')');
      r = { name: 'wavetable (morph 0 ≠ 1, clean render)', peak: aB.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'wavetable (morph 0 ≠ 1, clean render)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // a table per oscillator (2026-12-03): B alone, so the render IS B. (1) following A ('same'), wtPosB
    // and wtSetB do nothing and A's Morph moves it; (2) with its own table B reads wtSetB at wtPosB and
    // A's Morph no longer reaches it; (3) «Wavetable B» moves B, «Wavetable» doesn't.
    const NAME = 'wavetable per oscillator (B follows A · own table and Morph · own destination)';
    let r;
    try {
      const base = { waveA: 'sawtooth', waveB: 'wavetable', levelA: 0, levelB: 1, wtSet: 'analog', wtPos: 0 };
      const ren = async over => { loadState({ ...base, ...over }); return (await renderBuf(structuredClone(engine.S))).getChannelData(0); };
      const dist = (a, b) => { let d = 0, en = 0; for (let i = 0; i < a.length; i += 16) { const x = a[i] - b[i]; d += x * x; en += a[i] * a[i]; } return Math.sqrt(d / Math.max(1e-12, en)); };
      const follow = await ren({}), followB = await ren({ wtPosB: 1 }), followA = await ren({ wtPos: 1 });
      const own0 = await ren({ wtSetB: 'analog' }), own1 = await ren({ wtSetB: 'analog', wtPosB: 1 }), ownA = await ren({ wtSetB: 'analog', wtPos: 1 });
      const metal = await ren({ wtSetB: 'metallic' });
      const mxB = await ren({ wtSetB: 'analog', mx1src: 'vel', mx1dst: 'wtB', mx1amt: 1 }), mxA = await ren({ wtSetB: 'analog', mx1src: 'vel', mx1dst: 'wt', mx1amt: 1 });
      const problems = [];
      let pk = 0; for (const v of follow) pk = Math.max(pk, Math.abs(v));
      if (pk <= SILENCE) problems.push('silence');
      if (dist(follow, followB) > 1e-6) problems.push('B following A: Morph B moved it (' + dist(follow, followB).toFixed(4) + ')');
      if (!(dist(follow, followA) > 0.3)) problems.push('B following A: A\'s Morph does not move it');
      if (dist(follow, own0) > 1e-6) problems.push('B on the same table at the same Morph does not sound like B following (' + dist(follow, own0).toFixed(4) + ')');
      if (!(dist(own0, own1) > 0.3)) problems.push('own table: Morph B does not move B');
      if (dist(own0, ownA) > 1e-6) problems.push('own table: A\'s Morph still moves B');
      if (!(dist(own0, metal) > 0.3)) problems.push('own table: B does not read wtSetB');
      if (dist(mxB, own1) > 0.02) problems.push('«Wavetable B» at full velocity is not Morph B at 1 (' + dist(mxB, own1).toFixed(4) + ')');
      if (dist(mxA, own0) > 1e-6) problems.push('«Wavetable» moves a B that has its own table');
      r = { name: NAME, peak: pk, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // clean wavetable (Roadmap 7.0 · 0.3): the «Wavetable» oscillator alone, on a
    // full-band frame (frame 4 of 'analog': saw + square, 512 harmonics), at
    // f0 = k·SR/N: each harmonic lands EXACTLY on a bin that is a multiple of k (no window
    // and no leakage) and everything else is reading error (interpolation, aliasing).
    // Energy outside the harmonics relative to the fundamental: with linear and 4× tables
    // it was −49 dB at C2 and −43 at C4; with Hermite and 8× tables, −76 or less.
    body.appendChild(el('st-cat', 'Clean wavetable'));
    const NAME = 'clean wavetable (energy between harmonics < −65 dB at C2, C4 and C6)';
    let r;
    try {
      const N = 32768, problems = [], floors = [];
      const fft = (re, im) => {
        const n = re.length;
        for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
        for (let len = 2; len <= n; len <<= 1) {
          const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
          for (let i = 0; i < n; i += len) { let cr = 1, ci = 0;
            for (let q = 0; q < len / 2; q++) { const p = i + q, s = p + len / 2, tr = re[s] * cr - im[s] * ci, ti = re[s] * ci + im[s] * cr;
              re[s] = re[p] - tr; im[s] = im[p] - ti; re[p] += tr; im[p] += ti; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } }
        }
      };
      for (const [note, k] of [['C2', 49], ['C4', 194], ['C6', 778]]) {
        const ctx = new OfflineAudioContext(1, 4096 + N, SR);
        await loadWorklets(ctx);
        const node = new AudioWorkletNode(ctx, 'pulse-processor', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
          processorOptions: { type: 'wavetable', octaves: 1, wt: getWtSet('analog') } });
        node.parameters.get('frequency').value = k * SR / N;
        node.parameters.get('wtPos').value = 4 / 7;
        node.connect(ctx.destination);
        const d = (await ctx.startRendering()).getChannelData(0);
        const re = Float64Array.from(d.subarray(4096, 4096 + N)), im = new Float64Array(N);
        fft(re, im);
        const P = b => re[b] * re[b] + im[b] * im[b];
        let inh = 0; for (let b = 1; b <= Math.floor(20000 * N / SR); b++) if (b % k) inh += P(b);
        const floorDb = 10 * Math.log10(inh / P(k) + 1e-30);
        floors.push(note + ' ' + floorDb.toFixed(1) + ' dB');
        if (!(floorDb < -65)) problems.push(note + ': ' + floorDb.toFixed(1) + ' dB between harmonics');
      }
      console.log('clean wavetable: ' + floors.join(' · '));
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Hard sync (Roadmap 7.0 · 3.2), measured at f0 = k·SR/N like the clean wavetable: everything
    // that does not land on a multiple of k is aliasing (or error). (1) Through the engine: A saw with
    // Sync, B silent (level 0: it only keeps time) and the matrix «Pitch A» at +702 ct from
    // Macro 1. With sync the wave repeats at B's rate — energy on its harmonics and the
    // fundamental present —; without sync A sounds at 1.5× and almost everything lands outside. If «Pitch
    // A» also moved the master, the sync would give 1.5× and fail. (2) Bare oscillator at
    // C4: the saw sync is no dirtier than the FREE saw at the same pitch (+1.5 dB
    // of margin) and removes ≥ 15 dB from the uncorrected sync (computed here); the sine with sync,
    // with its slope correction, below −75 dB. (3) Live: the button reaches
    // the sounding notes with the octave ratio (B at −1: 0.5) and the Supersaw dims it.
    body.appendChild(el('st-cat', 'Hard sync'));
    const NAME = 'hard sync (the note is B\'s · Pitch A moves only the slave · aliasing like the free oscillator · clean sine · live)';
    let r;
    try {
      const N = 32768, problems = [], keep = snapshot();
      const fft = (re, im) => {
        const n = re.length;
        for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
        for (let len = 2; len <= n; len <<= 1) {
          const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
          for (let i = 0; i < n; i += len) { let cr = 1, ci = 0;
            for (let q = 0; q < len / 2; q++) { const p = i + q, s = p + len / 2, tr = re[s] * cr - im[s] * ci, ti = re[s] * ci + im[s] * cr;
              re[s] = re[p] - tr; im[s] = im[p] - ti; re[p] += tr; im[p] += ti; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } }
        }
      };
      // energy outside the multiples of k and the fundamental, both relative to the harmonics' energy (dB)
      const floor = (d, k) => {
        const re = Float64Array.from(d), im = new Float64Array(N); fft(re, im);
        const P = b => re[b] * re[b] + im[b] * im[b];
        let inh = 0, harm = 0; for (let b = 1; b <= Math.floor(20000 * N / SR); b++) if (b % k) inh += P(b); else harm += P(b);
        return { inh: 10 * Math.log10(inh / harm + 1e-30), fund: 10 * Math.log10(P(k) / harm + 1e-30) };
      };
      const k = 179, fB = k * SR / N, ST = 702;   // C4 (exact bin) · A a fifth above
      // (1) through the engine
      const viaEngine = async sync => {
        loadState({ waveA: 'sawtooth', waveB: 'square', levelA: 1, levelB: 0, detuneA: 0, detuneB: 0, syncA: sync, cutoff: 20000, reso: 0.7,
          a: 0.005, d: 0.05, s: 1, r: 0.05, amplitude: 0.3, master: 0.4, mx1src: 'mac1', mx1dst: 'pitchA', mx1amt: ST / 1200, macro1: 1 });
        const ctx = new OfflineAudioContext(2, 8192 + N, SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx); eng.noteOn('s', fB);
        return floor((await ctx.startRendering()).getChannelData(0).subarray(8192, 8192 + N), k);
      };
      const mOn = await viaEngine('on'), mOff = await viaEngine('off');
      if (!(mOn.inh < -35)) problems.push('with sync the wave does not repeat at B\'s rate (outside its harmonics ' + mOn.inh.toFixed(1) + ' dB)');
      if (!(mOn.fund > -10)) problems.push('with sync B\'s fundamental is missing (' + mOn.fund.toFixed(1) + ' dB)');
      if (!(mOff.inh > -10)) problems.push('without sync A should sound at 1.5× (outside B\'s harmonics ' + mOff.inh.toFixed(1) + ' dB)');
      // (2) the bare oscillator: sync against the free wave at its pitch and against the uncorrected sync
      const osc = async (type, f, sync, slave) => {
        const ctx = new OfflineAudioContext(1, 4096 + N, SR);
        await loadWorklets(ctx);
        const node = new AudioWorkletNode(ctx, 'pulse-processor', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { type, octaves: 1 } });
        node.parameters.get('frequency').value = f;
        node.parameters.get('syncRatio').value = sync; node.parameters.get('slave').value = slave;
        node.connect(ctx.destination);
        return (await ctx.startRendering()).getChannelData(0).subarray(4096, 4096 + N);
      };
      const naive = ratio => {   // naive saw sync: the uncorrected step
        const d = new Float64Array(N); let p = 0, g = 0; const dt = fB * ratio / SR, dtm = fB / SR;
        for (let i = 0; i < 4096 + N; i++) {
          if (i >= 4096) d[i - 4096] = 2 * p - 1;
          p += dt; if (p >= 1) p -= 1;
          g += dtm; if (g >= 1) { g -= 1; p = g / dtm * dt; }
        }
        return d;
      };
      const kFree = 268;   // the free saw at 1.5× C4 (exact bin closest to the fifth)
      const sSync = floor(await osc('sawtooth', fB, 1, ST), k).inh, sFree = floor(await osc('sawtooth', kFree * SR / N, 0, 0), kFree).inh;
      const sNaive = floor(naive(Math.pow(2, ST / 1200)), k).inh;
      const sSine = floor(await osc('sine', fB, 1, ST), k).inh;
      if (!(sSync <= sFree + 1.5)) problems.push('saw with sync ' + sSync.toFixed(1) + ' dB outside the harmonics, dirtier than the free one (' + sFree.toFixed(1) + ')');
      if (!(sSync <= sNaive - 15)) problems.push('the reset correction removes too little: ' + sSync.toFixed(1) + ' against ' + sNaive.toFixed(1) + ' dB naive');
      if (!(sSine < -75)) problems.push('sine with sync ' + sSine.toFixed(1) + ' dB outside the harmonics (expected < −75)');
      // (3) live: the button reaches the sounding notes; dimmed with the Supersaw
      loadState({ waveA: 'sawtooth', octB: -1, detuneA: 0, detuneB: 0, syncA: 'off' });
      engine.noteOn('syncLive', 220);
      const v = engine.voices.get('syncLive'), a = v && v.oscs[0];
      const r0 = a && a.syncR ? a.syncR.value : NaN;
      CONTROLS.syncA.set('on');
      const r1 = a && a.syncR ? a.syncR.value : NaN;
      engine.allNotesOff();
      if (!(r0 === 0 && Math.abs(r1 - 0.5) < 1e-6)) problems.push('live: ratio ' + r0 + ' → ' + r1 + ' (expected 0 → 0.5: B one octave down)');
      loadState({ waveA: 'supersaw', syncA: 'on' });
      await new Promise(res => setTimeout(res, 50));
      const btn = document.getElementById('syncA');
      if (!btn || !btn.classList.contains('dep-off')) problems.push('with the Supersaw the Sync button does not show as dimmed');
      // with Sync B is in charge even when silent: its module stays live, except the wave and the stack
      loadState({ waveA: 'sawtooth', levelB: 0, syncA: 'on' });
      await new Promise(res => setTimeout(res, 50));
      const h2B = [...document.querySelectorAll('.panel h2')].find(h => [...h.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim() === 'Osc B');
      const panelB = h2B && h2B.closest('.panel'), waveB = document.getElementById('waveB');
      if (!panelB || panelB.classList.contains('dep-off') || !waveB || !waveB.closest('.dep-off')) problems.push('with Sync and B at level 0, Osc B should stay live (except wave and stack)');
      loadState(keep);
      console.log('sync: engine outside harmonics with/without ' + mOn.inh.toFixed(1) + '/' + mOff.inh.toFixed(1) + ' dB (fund ' + mOn.fund.toFixed(1) + ') · saw C4 +702 sync ' + sSync.toFixed(1) + ' · free at 1.5× ' + sFree.toFixed(1) + ' · naive ' + sNaive.toFixed(1) + ' · sine sync ' + sSine.toFixed(1) + ' dB · live ' + r0 + ' → ' + r1);
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // Blown pipe (the String's exciter, breath, 2026-11-01): the loop as a bore blown by a jet — see
    // pulse-processor _blown. Through the engine, at C4 unless said: (1) it SUSTAINS at the reference
    // breath (0.5): the level between 0.9 and 1.4 s within 3 dB of 0.4-0.9 s; (2) the pitch locks to
    // the note within ±8 cents at C3, C4 and C5 (the DC blocker's lead is paid back in the line);
    // (3) little breath (0.05) is air: ≥ 20 dB below the note; (4) a lot (0.9) OVERBLOWS: the strongest
    // partial sits at the octave (1200 ± 60 cents); (5) aftertouch → Bow pressure 0.5 over a 0.45
    // breath takes the pipe from the fundamental to the octave through the real path; (6) the Jet
    // knob (where the jet rests on the edge) changes the 2nd harmonic by ≥ 4 dB between 0 and 1;
    // (7) the breath lands over the Amp Env's attack: with a = 0.6 the level at 0.2-0.4 s is ≥ 12 dB
    // below the sustain.
    body.appendChild(el('st-cat', 'Blown pipe'));
    const NAME = 'blown pipe (sustains · tuning ±8 ct C3-C5 · little breath is air · a lot overblows to the octave · aftertouch overblows · the edge colours · lands over the attack)';
    let r;
    try {
      const problems = [], keep = snapshot(), log = [];
      const BASE = { waveA: 'string', levelA: 0.8, levelB: 0, excMode: 'breath', excPress: 0.5, excSpeed: 0.5, excNoise: 0.2, strBright: 0.6, strDecay: 0.3, strPos: 0.12,
                     cutoff: 20000, reso: 0.7, a: 0.05, d: 0.05, s: 1, r: 0.3, amplitude: 0.3, master: 0.4 };
      const render = async (st, f, { vel = 1, secs = 1.6, perf = null } = {}) => {
        loadState({ ...BASE, ...st });
        const ctx = new OfflineAudioContext(2, Math.ceil(SR * secs), SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx);
        if (perf) eng.setPerf(perf[0], perf[1]);
        eng.noteOn('w', f, vel);
        return (await ctx.startRendering()).getChannelData(0);
      };
      const rmsDb = (d, t0, t1) => { const i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR)); let s = 0; for (let i = i0; i < i1; i++) s += d[i] * d[i]; return 10 * Math.log10(s / Math.max(1, i1 - i0) + 1e-20); };
      const magAt = (d, f, i0, n) => { const w = 2 * Math.PI * f / SR, cr = Math.cos(w), ci = Math.sin(w); let re = 0, im = 0, pr = 1, pi = 0;
        for (let i = 0; i < n; i++) { const x = d[i0 + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1))); re += x * pr; im -= x * pi; const t = pr * cr - pi * ci; pi = pr * ci + pi * cr; pr = t; } return Math.hypot(re, im); };
      const peak = (d, f, i0, n, span) => { let best = -1, bc = 0;   // cents of the strongest partial around f (span wide: the octave shows as ~1200)
        for (let c = -span; c <= span; c += 4) { const m = magAt(d, f * Math.pow(2, c / 1200), i0, n); if (m > best) { best = m; bc = c; } }
        for (let c = bc - 4; c <= bc + 4; c += 0.5) { const m = magAt(d, f * Math.pow(2, c / 1200), i0, n); if (m > best) { best = m; bc = c; } }
        return bc; };
      const f4 = 261.63, i0 = Math.round(0.4 * SR), n = 32768;
      // (1) sustains
      const mid = await render({}, f4);
      const sA = rmsDb(mid, 0.4, 0.9), sB = rmsDb(mid, 0.9, 1.4);
      if (!(Math.abs(sA - sB) < 3)) problems.push('does not sustain: ' + sA.toFixed(1) + ' → ' + sB.toFixed(1) + ' dB');
      log.push('sustain ' + sA.toFixed(1) + ' / ' + sB.toFixed(1) + ' dB');
      // (2) tuning
      for (const [nm, f] of [['C3', 130.81], ['C4', f4], ['C5', 523.25]]) {
        const d = nm === 'C4' ? mid : await render({}, f), c = peak(d, f, i0, n, 60);
        log.push(nm + ' ' + c.toFixed(1) + ' ct');
        if (!(Math.abs(c) <= 8)) problems.push(nm + ': ' + c.toFixed(1) + ' cents off');
      }
      // (3) air · (4) overblow
      const air = rmsDb(await render({ excPress: 0.05 }, f4), 0.4, 1.4), note = rmsDb(mid, 0.4, 1.4);
      if (!(note - air >= 20)) problems.push('little breath is not just air: ' + air.toFixed(1) + ' against ' + note.toFixed(1) + ' dB');
      const ob = peak(await render({ excPress: 0.9 }, f4), f4, i0, n, 1300);
      if (!(Math.abs(ob - 1200) <= 60)) problems.push('a lot of breath does not overblow: the strongest partial at ' + ob.toFixed(0) + ' cents (expected ~1200)');
      // (5) aftertouch → Bow pressure: from the fundamental to the octave
      const mxP = { excPress: 0.45, mx1src: 'at', mx1dst: 'excPress', mx1amt: 0.5 };
      const at0 = peak(await render(mxP, f4, { perf: ['at', 0] }), f4, i0, n, 1300), at1 = peak(await render(mxP, f4, { perf: ['at', 1] }), f4, i0, n, 1300);
      if (!(Math.abs(at0) <= 60 && Math.abs(at1 - 1200) <= 60)) problems.push('aftertouch → Bow pressure does not overblow: ' + at0.toFixed(0) + ' → ' + at1.toFixed(0) + ' cents');
      // (6) the edge
      const h2 = d => 20 * Math.log10(magAt(d, 2 * f4, i0, n) / Math.max(1e-12, magAt(d, f4, i0, n)));
      const j0 = h2(await render({ excSpeed: 0 }, f4)), j1 = h2(await render({ excSpeed: 1 }, f4));
      if (!(Math.abs(j1 - j0) >= 4)) problems.push('the edge barely colours: 2nd harmonic ' + j0.toFixed(1) + ' / ' + j1.toFixed(1) + ' dB');
      // (7) the landing
      const slow = await render({ a: 0.6 }, f4), dSlow = rmsDb(slow, 0.9, 1.4) - rmsDb(slow, 0.2, 0.4);
      if (!(dSlow >= 12)) problems.push('the breath does not land over the attack: a 0.6 → ' + dSlow.toFixed(1) + ' dB');
      loadState(keep);
      console.log('breath: ' + log.join(' · ') + ' · air ' + (note - air).toFixed(1) + ' dB below · overblow ' + ob.toFixed(0) + ' ct · aftertouch ' + at0.toFixed(0) + ' → ' + at1.toFixed(0) + ' ct · edge h2 ' + j0.toFixed(1) + '/' + j1.toFixed(1) + ' · landing ' + dSlow.toFixed(1));
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }
  {
    // Bowed string (the String's exciter, 2026-11-01): the same loop, bowed — see pulse-processor
    // _bowed. Through the engine, at C3 unless said: (1) it SUSTAINS: the level between 0.9 and
    // 1.4 s is within 3 dB of the one between 0.4 and 0.9 s (a pluck drops ~9 dB there); (2) the
    // pitch locks to the note within ±6 cents at C2, C4 and C6 (the two-segment loop is tuned like
    // the pluck's; the friction pulls a few cents, as on a real string); (3) the bow point colours:
    // sul ponticello (Position 4 %) keeps ≥ 8 dB more upper partials (h6-30 against h1-3) than sul
    // tasto (40 %); (4) Pressure is a regime, not a volume: light (0.1), mid (0.5) and heavy (1)
    // all sustain within 12 dB of each other (heavy is the loudest: the fundamental), and heavy is another regime — its harmonics 2-8 sit
    // ≥ 6 dB RMS away from the mid bow's (the fundamental takes over: measured 10 dB); (5) the bow
    // LANDS over the Amp Env's attack: with a = 0.6 the level at 0.2-0.4 s is ≥ 12 dB below the
    // sustain, with a = 0.05 within 6 dB; (6) the Matrix plays it: aftertouch → Bow pressure 0.5
    // from a light bow changes the sound (level + colour ≥ 2 dB) and expression → Bow speed −0.8
    // lowers the level ≥ 6 dB.
    body.appendChild(el('st-cat', 'Bowed string'));
    const NAME = 'bowed string (sustains · tuning ±6 ct C2-C6 · the bow point colours · pressure is a regime · lands over the attack · aftertouch → pressure · expression → speed)';
    let r;
    try {
      const problems = [], keep = snapshot(), log = [];
      const BASE = { waveA: 'string', levelA: 0.8, levelB: 0, excMode: 'bow', excPress: 0.5, excSpeed: 0.5, excNoise: 0.1, strBright: 0.5, strDecay: 3, strPos: 0.12,
                     cutoff: 20000, reso: 0.7, a: 0.05, d: 0.05, s: 1, r: 0.3, amplitude: 0.3, master: 0.4 };
      const render = async (st, f, { vel = 1, secs = 1.6, perf = null } = {}) => {
        loadState({ ...BASE, ...st });
        const ctx = new OfflineAudioContext(2, Math.ceil(SR * secs), SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx);
        if (perf) eng.setPerf(perf[0], perf[1]);
        eng.noteOn('b', f, vel);
        return (await ctx.startRendering()).getChannelData(0);
      };
      const rmsDb = (d, t0, t1) => { const i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR)); let s = 0; for (let i = i0; i < i1; i++) s += d[i] * d[i]; return 10 * Math.log10(s / Math.max(1, i1 - i0) + 1e-20); };
      const magAt = (d, f, i0, n) => { const w = 2 * Math.PI * f / SR, cr = Math.cos(w), ci = Math.sin(w); let re = 0, im = 0, pr = 1, pi = 0;
        for (let i = 0; i < n; i++) { const x = d[i0 + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1))); re += x * pr; im -= x * pi; const t = pr * cr - pi * ci; pi = pr * ci + pi * cr; pr = t; } return Math.hypot(re, im); };
      const cents = (d, f, i0, n) => { let best = -1, bc = 0;
        for (let c = -60; c <= 60; c += 4) { const m = magAt(d, f * Math.pow(2, c / 1200), i0, n); if (m > best) { best = m; bc = c; } }
        for (let c = bc - 4; c <= bc + 4; c += 0.5) { const m = magAt(d, f * Math.pow(2, c / 1200), i0, n); if (m > best) { best = m; bc = c; } }
        return bc; };
      const hiLo = (d, f, i0, n) => { let lo = 0, hi = 0; for (let h = 1; h <= 3; h++) lo += magAt(d, h * f, i0, n) ** 2; for (let h = 6; h <= 30; h++) hi += magAt(d, h * f, i0, n) ** 2; return 10 * Math.log10(hi / Math.max(1e-20, lo)); };
      const f3 = 130.81, i0 = Math.round(0.4 * SR), n = 32768;
      // (1) sustains
      const mid = await render({}, f3);
      const sA = rmsDb(mid, 0.4, 0.9), sB = rmsDb(mid, 0.9, 1.4);
      if (!(Math.abs(sA - sB) < 3)) problems.push('does not sustain: ' + sA.toFixed(1) + ' → ' + sB.toFixed(1) + ' dB');
      log.push('sustain ' + sA.toFixed(1) + ' / ' + sB.toFixed(1) + ' dB');
      // (2) tuning
      for (const [nm, f] of [['C2', 65.406], ['C4', 261.63], ['C6', 1046.5]]) {
        const d = await render({}, f), c = cents(d, f, i0, n);
        log.push(nm + ' ' + c.toFixed(1) + ' ct');
        if (!(Math.abs(c) <= 6)) problems.push(nm + ': ' + c.toFixed(1) + ' cents off');
      }
      // (3) the bow point
      const pont = hiLo(await render({ strPos: 0.04 }, f3), f3, i0, n), tasto = hiLo(await render({ strPos: 0.4 }, f3), f3, i0, n);
      if (!(pont - tasto >= 8)) problems.push('the bow point barely colours: ponticello ' + pont.toFixed(1) + ' / tasto ' + tasto.toFixed(1) + ' dB');
      // (4) pressure
      const light = await render({ excPress: 0.1 }, f3), heavy = await render({ excPress: 1 }, f3);
      const lL = rmsDb(light, 0.4, 1.4), lM = rmsDb(mid, 0.4, 1.4), lH = rmsDb(heavy, 0.4, 1.4);
      if (!(Math.abs(lL - lM) < 12 && Math.abs(lH - lM) < 12)) problems.push('a pressure does not sustain: light ' + lL.toFixed(1) + ' · mid ' + lM.toFixed(1) + ' · heavy ' + lH.toFixed(1) + ' dB');
      const harm = d => { const m1 = magAt(d, f3, i0, n); return [2, 3, 4, 5, 6, 8].map(h => 20 * Math.log10(magAt(d, h * f3, i0, n) / Math.max(1e-12, m1))); };
      const hM = harm(mid), hH = harm(heavy), dH = Math.sqrt(hH.reduce((s, v, i) => s + (v - hM[i]) ** 2, 0) / hH.length);
      if (!(dH >= 6)) problems.push('heavy pressure does not change the regime: harmonics ' + dH.toFixed(1) + ' dB RMS from the mid bow');
      // (5) the bow lands over the attack
      const slow = await render({ a: 0.6 }, f3);
      const dSlow = rmsDb(slow, 0.9, 1.4) - rmsDb(slow, 0.2, 0.4), dFast = rmsDb(mid, 0.9, 1.4) - rmsDb(mid, 0.2, 0.4);
      if (!(dSlow >= 12 && dFast <= 6)) problems.push('the landing does not follow the attack: a 0.6 → ' + dSlow.toFixed(1) + ' dB, a 0.05 → ' + dFast.toFixed(1) + ' dB');
      // (6) the matrix
      const mxP = { excPress: 0.1, mx1src: 'at', mx1dst: 'excPress', mx1amt: 0.5 };
      const at0 = await render(mxP, f3, { perf: ['at', 0] }), at1 = await render(mxP, f3, { perf: ['at', 1] });
      const dAt = Math.abs(hiLo(at1, f3, i0, n) - hiLo(at0, f3, i0, n)) + Math.abs(rmsDb(at1, 0.4, 1.4) - rmsDb(at0, 0.4, 1.4));
      if (!(dAt >= 2)) problems.push('aftertouch → Bow pressure changes nothing (' + dAt.toFixed(1) + ' dB)');
      const mxS = { mx1src: 'expr', mx1dst: 'excSpeed', mx1amt: -0.8 };
      const ex0 = await render(mxS, f3, { perf: ['expr', 0] }), ex1 = await render(mxS, f3, { perf: ['expr', 1] });
      const dEx = rmsDb(ex0, 0.4, 1.4) - rmsDb(ex1, 0.4, 1.4);
      if (!(dEx >= 6)) problems.push('expression → Bow speed does not lower the level (' + dEx.toFixed(1) + ' dB)');
      loadState(keep);
      console.log('bow: ' + log.join(' · ') + ' · ponticello/tasto ' + pont.toFixed(1) + '/' + tasto.toFixed(1) + ' · pressure light/mid/heavy ' + lL.toFixed(1) + '/' + lM.toFixed(1) + '/' + lH.toFixed(1) + ' dB, heavy regime Δ ' + dH.toFixed(1) + ' · landing ' + dSlow.toFixed(1) + '/' + dFast.toFixed(1) + ' · at ' + dAt.toFixed(1) + ' · expr ' + dEx.toFixed(1));
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }
  {
    // String (Roadmap 7.0 · 3.3: extended Karplus-Strong), through the engine (the whole voice,
    // with the filter open): (1) tuning: the peak of the fundamental (DFT with Hann,
    // fine sweep) within ±2 cents of the note from C2 to C6, with and without Stiffness — the fractional
    // all-pass and the loop's phase delays, compensated IN the note; (2) it dies away
    // like a string: at C3 the fundamental loses what its T60 dictates (Decay 3 s at C4,
    // ×√2 an octave down: 18.4 dB in 1.3 s, ±2) and the 5th harmonic loses more; with Decay
    // 20 s the ratio holds (Bright is relative); (3) velocity is the
    // pick strength: at 0.3 the attack highs are ≥ 6 dB lower than at 1;
    // (4) Stiffness stretches the harmonics: at 1, the 10th rises more than a semitone.
    body.appendChild(el('st-cat', 'String'));
    const NAME = 'string (tuning ±2 ct C2-C6 · the fundamental lasts longer than the 5th · Decay without changing the color · velocity = brightness · stiffness stretches)';
    let r;
    try {
      const problems = [], keep = snapshot(), log = [];
      const render = async (st, f, vel = 1, secs = 2) => {
        loadState({ waveA: 'string', levelA: 0.8, levelB: 0, cutoff: 20000, reso: 0.7, a: 0, d: 0.05, s: 1, r: 0.05, amplitude: 0.3, master: 0.4, ...st });
        const ctx = new OfflineAudioContext(2, Math.ceil(SR * secs), SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx); eng.noteOn('c', f, vel);
        return (await ctx.startRendering()).getChannelData(0);
      };
      const hann = new Map();   // windows by size (reused)
      const mag = (d, f, i0, n) => {   // DFT with a Hann window at frequency f (the phasor rotates by multiplication: no per-sample trigonometry)
        let wv = hann.get(n); if (!wv) { wv = new Float32Array(n); for (let i = 0; i < n; i++) wv[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)); hann.set(n, wv); }
        const w = 2 * Math.PI * f / SR, cr = Math.cos(w), ci = Math.sin(w);
        let re = 0, im = 0, pr = 1, pi = 0;
        for (let i = 0; i < n; i++) { const x = d[i0 + i] * wv[i]; re += x * pr; im -= x * pi; const t = pr * cr - pi * ci; pi = pr * ci + pi * cr; pr = t; }
        return Math.hypot(re, im);
      };
      const peakCents = (d, f, i0, n, span = 30) => {   // cents of the peak near f
        let best = -1, bc = 0;
        for (let c = -span; c <= span; c += 4) { const m = mag(d, f * Math.pow(2, c / 1200), i0, n); if (m > best) { best = m; bc = c; } }
        for (let c = bc - 4, c1 = bc + 4; c <= c1; c += 0.5) { const m = mag(d, f * Math.pow(2, c / 1200), i0, n); if (m > best) { best = m; bc = c; } }
        for (let c = bc - 0.5, c1 = bc + 0.5; c <= c1; c += 0.05) { const m = mag(d, f * Math.pow(2, c / 1200), i0, n); if (m > best) { best = m; bc = c; } }
        return bc;
      };
      // (1) tuning
      for (const stiff of [0, 1]) {
        const row = [];
        for (const [n, f] of [['C2', 65.406], ['C4', 261.63], ['C6', 1046.5]]) {
          const d = await render({ strStiff: stiff }, f, 1, 1.6);
          const c = peakCents(d, f, Math.round(0.1 * SR), 65536);
          row.push(n + ' ' + c.toFixed(2));
          if (!(Math.abs(c) <= 2)) problems.push('stiffness ' + stiff + ', ' + n + ': ' + c.toFixed(2) + ' cents');
        }
        log.push('stiffness ' + stiff + ' ' + row.join(' '));
      }
      // (2) how it dies away (C3)
      const f3 = 130.81, W = Math.round(0.3 * SR), t0 = Math.round(0.1 * SR), t1 = Math.round(1.4 * SR);
      const drop = (d, h) => 20 * Math.log10(mag(d, h * f3, t0, W) / mag(d, h * f3, t1, W));
      const dN = await render({}, f3), dL = await render({ strDecay: 20 }, f3);
      const h1 = drop(dN, 1), h5 = drop(dN, 5), h1L = drop(dL, 1), h5L = drop(dL, 5);
      if (!(Math.abs(h1 - 18.4) < 2)) problems.push('the fundamental drops ' + h1.toFixed(1) + ' dB in 1.3 s (expected 18.4: Decay 3 s at C4, ×√2 at C3)');
      if (!(h5 > h1 + 10)) problems.push('the 5th harmonic does not die away sooner (' + h5.toFixed(1) + ' against ' + h1.toFixed(1) + ' dB)');
      const prop = (h5 / h1), propL = (h5L / h1L);
      if (!(Math.abs(propL / prop - 1) < 0.2)) problems.push('with Decay 20 s the color changes: 5th/1st ' + propL.toFixed(2) + ' against ' + prop.toFixed(2));
      // (3) velocity = pick strength (attack highs, h6-30 against h1-3, first 50 ms)
      const highs = async vel => { const d = await render({}, f3, vel, 0.3); let lo = 0, hi = 0;
        for (let h = 1; h <= 3; h++) lo += mag(d, h * f3, 0, 2400) ** 2; for (let h = 6; h <= 30; h++) hi += mag(d, h * f3, 0, 2400) ** 2; return 10 * Math.log10(hi / lo); };
      const v03 = await highs(0.3), v1 = await highs(1);
      if (!(v1 - v03 >= 6)) problems.push('velocity barely changes the brightness: ' + v03.toFixed(1) + ' / ' + v1.toFixed(1) + ' dB');
      // (4) stiffness: the 10th harmonic
      const dS = await render({ strStiff: 1, strBright: 1 }, f3, 1, 1.2);
      const h10 = peakCents(dS, 10 * f3, Math.round(0.05 * SR), 32768, 300);
      if (!(h10 > 100)) problems.push('with Stiffness 1 the 10th harmonic rises only ' + h10.toFixed(1) + ' cents');
      loadState(keep);
      console.log('string: tuning ' + log.join(' · ') + ' ct · C3 in 1.3 s h1 ' + h1.toFixed(1) + ' dB h5 ' + h5.toFixed(1) + ' · Decay 20 s h1 ' + h1L.toFixed(1) + ' h5 ' + h5L.toFixed(1) + ' · highs vel 0.3/1 ' + v03.toFixed(1) + '/' + v1.toFixed(1) + ' dB · stiffness 1: h10 +' + h10.toFixed(0) + ' ct');
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  // Render of one note at f0 = SR/336 (131.25 Hz: one period = 336 samples) and its
  // EXACT spectrum over a window of 60 periods (from 0.4 s on): each
  // harmonic lands on its bin and the window mean is the true DC.
  const F336 = SR / 336, WIN336 = 336 * 60;
  const renderF336 = async (state, vel = 1, mult = 1) => {
    const ctx = new OfflineAudioContext(2, Math.ceil(SR * 1.2), SR);
    const eng = new AudioEngine(); eng.S = structuredClone(state);
    await eng.init(ctx);
    eng.noteOn('t', F336 * mult, vel);
    ctx.suspend(1.0).then(() => { eng.noteOff('t'); ctx.resume(); });
    return (await ctx.startRendering()).getChannelData(0).slice(Math.round(0.4 * SR), Math.round(0.4 * SR) + WIN336);
  };
  const harm336 = (d, k) => { let re = 0, im = 0; for (let i = 0; i < d.length; i++) { const a = 2 * Math.PI * k * 60 * i / d.length; re += d[i] * Math.cos(a); im += d[i] * Math.sin(a); } return 2 * Math.hypot(re, im) / d.length; };
  const mean336 = d => d.reduce((a, x) => a + x, 0) / d.length;
  const centroid336 = d => { let w = 0, s = 0; for (let k = 1; k <= 30; k++) { const a = harm336(d, k); w += a * a * k; s += a * a; } return w / Math.max(1e-30, s); };

  {
    // Character drive (Roadmap 7.0 · 3.1): (1) soft + Asymmetry gives EVEN
    // harmonics (2nd > −30 dB below the 1st) with no DC (< −80 dB: the 5 Hz blocker) and
    // without Asymmetry there are no even ones; (2) in silence, exact silence (the bias is
    // compensated: f(g·x + b) − f(b)); (3) fold with the Drive swept by the matrix
    // (velocity → Drive, at Drive 1 = fully saturated): the brightness RISES overall but
    // not monotonically — harmonics appear and drop again; the
    // soft one, in contrast, only rises; (4) fold with full symmetry: only even ones (the
    // fundamental falls more than 30 dB below the 2nd).
    body.appendChild(el('st-cat', 'Character drive'));
    const NAME = 'character drive (asymmetry = even harmonics without DC · exact silence · non-monotonic fold · symmetry = octave)';
    let r;
    try {
      const problems = [], base = { waveA: 'sine', levelA: 0.6, levelB: 0, cutoff: 20000, reso: 0, a: 0.005, d: 0.05, s: 1, r: 0.05, width: 0 };
      const st = o => { loadState({ ...base, ...o }); return structuredClone(engine.S); };
      const asym = await renderF336(st({ filterDrive: 0.5, driveAsym: 1 })), sym = await renderF336(st({ filterDrive: 0.5 }));
      const h2a = harm336(asym, 2) / harm336(asym, 1), dca = Math.abs(mean336(asym)) / harm336(asym, 1), h2s = harm336(sym, 2) / harm336(sym, 1);
      if (!(h2a > 0.0316)) problems.push('asymmetric: 2nd harmonic ' + dB(h2a) + ' (expected > −30 dB)');
      if (!(dca < 1e-4)) problems.push('asymmetric: DC ' + dB(dca) + ' (expected < −80 dB)');
      if (!(h2s < 1e-3)) problems.push('symmetric with even harmonics: ' + dB(h2s));
      // (2) silence: no source (levels at 0) and full bias, in both characters
      let sil = 0;
      for (const driveChar of ['soft', 'fold']) { const d = await renderF336(st({ levelA: 0, filterDrive: 1, driveAsym: 1, driveChar })); for (const x of d) sil = Math.max(sil, Math.abs(x)); }
      if (!(sil < 1e-6)) problems.push('silence with bias: peak ' + dB(sil));
      // (3) brightness against the input gain: vel 1 → gain 1 … vel 0.1 → 9.1
      const sweep = async driveChar => { const S = st({ filterDrive: 1, driveChar, mx1src: 'vel', mx1dst: 'drive', mx1amt: -1 }), c = [];
        for (let v = 10; v >= 1; v--) c.push(centroid336(await renderF336(S, v / 10))); return c; };
      const cF = await sweep('fold'), cS = await sweep('soft');
      const drops = cF.filter((x, i) => i > 0 && x < cF[i - 1] - 0.05).length, sDrops = cS.filter((x, i) => i > 0 && x < cS[i - 1] - 0.05).length;
      if (!(cF[cF.length - 1] > 2 * cF[0])) problems.push('fold: the brightness does not rise with the Drive (' + cF[0].toFixed(2) + ' → ' + cF[cF.length - 1].toFixed(2) + ')');
      if (!(drops >= 1)) problems.push('fold: the brightness rises monotonically (no folds)');
      if (sDrops) problems.push('soft: the brightness drops as the Drive rises (' + sDrops + ' times)');
      // (4) full symmetry in the fold = even curve: the fundamental disappears
      const oct = await renderF336(st({ filterDrive: 1, driveChar: 'fold', driveAsym: 1 }));
      const h1o = harm336(oct, 1) / harm336(oct, 2);
      if (!(h1o < 0.0316)) problems.push('fully symmetric fold: fundamental ' + dB(h1o) + ' below the 2nd (expected < −30 dB)');
      loadState({});
      console.log('drive: asymmetric H2 ' + dB(h2a) + ' DC ' + dB(dca) + ' · symmetric H2 ' + dB(h2s) + ' · silence ' + dB(sil) +
        ' · fold brightness ' + cF.map(x => x.toFixed(2)).join(' ') + ' · soft ' + cS.map(x => x.toFixed(2)).join(' ') + ' · symmetry H1/H2 ' + dB(h1o));
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Tempo LFO (Roadmap 7.0 · 2.2). (1) A global LFO with sync 1/8 at 120 BPM runs at
    // 4 Hz and its cycle (sine: upward crossing = phase 0) lands on the grid of an
    // origin anchored the way the conductor anchors it (±1 ms); after switching to 90 BPM, at 3 Hz and
    // on the NEW grid. (2) «retrig»: two notes that start at different
    // times move the same from their start (in «global», they do not). (3) «once»:
    // the LFO runs one cycle and stays still.
    body.appendChild(el('st-cat', 'Tempo LFO'));
    const NAME = 'tempo LFO (sync on the grid · BPM change · per-note retrig · once)';
    let r;
    try {
      const problems = [];
      // (1)
      const ctxS = new OfflineAudioContext(1, SR * 2, SR), clkS = clockOf(ctxS);
      clkS.anchor('director', 0.137, 120);
      loadState({ cutLfoSync: '1/8' });
      const eS = new AudioEngine(); eS.S = structuredClone(engine.S); await eS.init(ctxS);
      // it is hooked to the output at 0.6 s, as when a voice uses it: if the LFO did not run with nobody
      // listening (Chrome does not process what does not reach the destination), it would come out off the grid
      ctxS.suspend(0.6).then(() => { eS.cutLFO.out.connect(ctxS.destination); ctxS.resume(); });
      ctxS.suspend(1.0).then(() => { eS.set('bpm', 90); ctxS.resume(); });
      const dS = (await ctxS.startRendering()).getChannelData(0), ups = [];
      for (let i = 1; i < dS.length; i++) if (dS[i - 1] < 0 && dS[i] >= 0) ups.push((i - 1 + dS[i - 1] / (dS[i - 1] - dS[i])) / SR);
      const pre = ups.filter(t => t > 0.62 && t < 0.99), post = ups.filter(t => t > 1.1);
      const offGrid = (ts, timeAtBeat, div) => Math.max(...ts.map(t => { const k = Math.round((t - timeAtBeat(0)) / (timeAtBeat(div) - timeAtBeat(0))); return Math.abs(t - timeAtBeat(k * div)); }));
      const e1 = offGrid(pre, b => 0.137 + b * 0.5, 0.5), e2 = offGrid(post, b => clkS.timeAt(b), 0.5);
      const hz1 = (pre.length - 1) / (pre[pre.length - 1] - pre[0]), hz2 = (post.length - 1) / (post[post.length - 1] - post[0]);
      if (!(Math.abs(hz1 - 4) < 0.01 && e1 < 0.001)) problems.push('120 BPM · 1/8: ' + hz1.toFixed(3) + ' Hz, ' + (e1 * 1000).toFixed(2) + ' ms from the grid');
      if (!(Math.abs(hz2 - 3) < 0.01 && e2 < 0.001)) problems.push('after switching to 90 BPM: ' + hz2.toFixed(3) + ' Hz, ' + (e2 * 1000).toFixed(2) + ' ms from the new grid');
      // (2) and (3): raw cutoff LFO → Amplitude through the matrix, envelope by note periods
      const st = o => { loadState({ waveA: 'sine', levelA: 0.6, levelB: 0, cutoff: 20000, reso: 0, a: 0.002, d: 0.05, s: 1, r: 0.05, width: 0,
        cutLfoSpd: 2, mx1src: 'lfoCut', mx1dst: 'amp', mx1amt: 0.5, ...o }); return structuredClone(engine.S); };
      const envFrom = async (S, at) => {
        const ctx = new OfflineAudioContext(1, Math.ceil(SR * (at + 1.3)), SR), eng = new AudioEngine(); eng.S = S; await eng.init(ctx);
        ctx.suspend(Math.round(at * SR / 128) * 128 / SR).then(() => { eng.noteOn('t', F336, 1); ctx.resume(); });
        const d = (await ctx.startRendering()).getChannelData(0);
        let i0 = 0; while (i0 < d.length && Math.abs(d[i0]) < 1e-4) i0++;
        const env = []; for (let i = i0 + 336 * 4; i + 336 <= Math.min(d.length, i0 + SR * 1.2); i += 336) { let e = 0; for (let k = i; k < i + 336; k++) e += d[k] * d[k]; env.push(Math.sqrt(e / 336)); }
        return env;
      };
      const rel = (a, b) => { let d = 0, e = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) { d += (a[i] - b[i]) ** 2; e += a[i] ** 2; } return Math.sqrt(d / e); };
      const SR2 = st({ lfoPhase: 'retrig' }), SG = st({ lfoPhase: 'global' });
      const dRe = rel(await envFrom(SR2, 0), await envFrom(structuredClone(SR2), 0.37)), dGl = rel(await envFrom(SG, 0), await envFrom(structuredClone(SG), 0.37));
      if (!(dRe < 0.01 && dGl > 0.1)) problems.push('retrig: two notes differ by ' + dRe.toFixed(4) + ' (global: ' + dGl.toFixed(3) + ')');
      const eOnce = await envFrom(st({ lfoPhase: 'once' }), 0);
      const nOnce = Math.round((0.5 - 4 * 336 / SR) / (336 / SR)), during = eOnce.slice(0, nOnce), after = eOnce.slice(nOnce + 6);
      const swing = Math.max(...during) / Math.min(...during), still = Math.max(...after) / Math.min(...after);
      if (!(swing > 1.5 && still < 1.01)) problems.push('once: swings ×' + swing.toFixed(2) + ' in its cycle and ×' + still.toFixed(3) + ' afterwards (expected still)');
      loadState({});
      console.log('tempo lfo: 120 BPM 1/8 ' + hz1.toFixed(3) + ' Hz at ' + (e1 * 1000).toFixed(3) + ' ms · 90 BPM ' + hz2.toFixed(3) + ' Hz at ' + (e2 * 1000).toFixed(3) +
        ' ms · retrig ' + dRe.toFixed(4) + ' (global ' + dGl.toFixed(3) + ') · once cycle ×' + swing.toFixed(2) + ' afterwards ×' + still.toFixed(4));
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Mod Env (Roadmap 7.0 · 2.1), its raw output on a separate channel: (1) loop with
    // A 10 ms + D 90 ms = periodic at EXACTLY 0.1 s (the signal shifted by 4410 samples
    // matches), from 0 to 1; on release, it continues from where it was (no jump) and reaches 0
    // within R; (2) trigger with a 20 ms note: the whole curve (at t0 + A + D it is at the
    // sustain, at t0 + A + D + R it is 0), and in normal the same note cuts it earlier;
    // (3) normal: holds at S while pressed.
    body.appendChild(el('st-cat', 'Mod Env'));
    const NAME = 'Mod Env (exact loop · release from its point · whole trigger · sustain)';
    let r;
    try {
      const problems = [];
      const run = async (o, offAt, secs = 1.6) => {
        loadState({ waveA: 'sine', levelA: 0.5, levelB: 0, a: 0.002, s: 1, r: 0.6, mx1src: 'envm', mx1dst: 'pan', mx1amt: 0.5, ...o });
        const ctx = new OfflineAudioContext(3, Math.ceil(SR * secs), SR), eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx);
        const m = ctx.createChannelMerger(3); m.connect(ctx.destination);
        eng.noteOn('t', NOTE1, 1);
        const v = eng.voices.get('t'); v.envm.out.connect(m, 0, 2);
        ctx.suspend(Math.round(offAt * SR / 128) * 128 / SR).then(() => { eng.noteOff('t'); ctx.resume(); });
        return { d: (await ctx.startRendering()).getChannelData(2), t0: v.t0, tOff: Math.round(offAt * SR / 128) * 128 / SR };
      };
      const at = (x, t) => x.d[Math.round(t * SR)];
      // (1) loop
      const B = await run({ envmMode: 'loop', envmA: 0.01, envmD: 0.09, envmR: 0.2 }, 0.8);
      let per = 0, mx = 0, mn = 1;
      for (let i = Math.round((B.t0 + 0.05) * SR); i < Math.round((B.t0 + 0.6) * SR); i++) { per = Math.max(per, Math.abs(B.d[i] - B.d[i + 4410])); mx = Math.max(mx, B.d[i]); mn = Math.min(mn, B.d[i]); }
      const iOff = Math.round(B.tOff * SR), jump = Math.abs(B.d[iOff] - B.d[iOff - 1]), endB = Math.abs(at(B, B.tOff + 0.2 + 0.02));
      if (!(per < 2e-3 && mx > 0.99 && mn < 0.01)) problems.push('loop: 0.1 s period with error ' + per.toExponential(1) + ', range ' + mn.toFixed(3) + '…' + mx.toFixed(3));
      if (!(jump < 0.02 && endB < 1e-3)) problems.push('loop on release: jump ' + jump.toFixed(3) + ', after R ' + endB.toFixed(4));
      // (2) trigger against normal with a 20 ms note
      const env = { envmA: 0.01, envmD: 0.2, envmS: 0.5, envmR: 0.3 };
      const P = await run({ envmMode: 'trigger', ...env }, 0.02), N = await run({ envmMode: 'normal', ...env }, 0.02);
      const pS = at(P, P.t0 + 0.21), pEnd = at(P, P.t0 + 0.52), nMid = at(N, N.t0 + 0.21);
      if (!(Math.abs(pS - 0.5) < 0.02 && Math.abs(pEnd) < 0.01)) problems.push('trigger: at A + D it is ' + pS.toFixed(3) + ' (expected 0.5) and after R ' + pEnd.toFixed(3));
      if (!(nMid < 0.4)) problems.push('normal with 20 ms: does not release (' + nMid.toFixed(3) + ' at A + D)');
      // (3) normal sustain
      const H = await run({ envmMode: 'normal', ...env }, 1.2);
      const hS = at(H, H.t0 + 0.8);
      if (!(Math.abs(hS - 0.5) < 0.005)) problems.push('normal: holds at ' + hS.toFixed(3) + ' (expected 0.5)');
      loadState({});
      console.log('mod env: loop error ' + per.toExponential(1) + ' range ' + mn.toFixed(3) + '…' + mx.toFixed(3) + ' jump on release ' + jump.toFixed(4) +
        ' · trigger A+D ' + pS.toFixed(3) + ' after R ' + pEnd.toFixed(4) + ' · normal 20 ms ' + nMid.toFixed(3) + ' · sustain ' + hS.toFixed(3));
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Steps (Roadmap 7.0 · 2.3): (1) the staircase of the continuous flavor over time —
    // exact values at the middle of each step and steps on the grid —, smoothing 0 with no
    // click (the maximum jump between samples from −1 to +1 is that of a 4 ms ramp) and
    // smoothing 1 = a ramp over the whole step; (2) arithmetic: rotation + drift, the cycle
    // of 16 · 12 · 5 = 15 bars (and with drift); (3) «· note» takes the step in which
    // the note starts; (4) reset «on play»: after the silence the phrase goes back to
    // step 0 (with «never», it carries on where it was).
    body.appendChild(el('st-cat', 'Steps'));
    const NAME = 'Steps (exact staircase · no click · smoothing · rotation and drift · cycle · per note · reset)';
    let r;
    try {
      const problems = [], step = 0.125;   // 1/16 at 120 BPM
      const base = { waveA: 'sine', levelA: 0.5, levelB: 0, a: 0.002, s: 1, r: 0.05, bpm: 120, st1Pat: '1 -1 0.5 0', st1Div: '1/16' };
      // (1)
      const raw = async o => {
        loadState({ ...base, mx1src: 'st1', mx1dst: 'pan', mx1amt: 0.5, ...o });
        const ctx = new OfflineAudioContext(3, Math.ceil(SR * 2.2), SR), eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx);
        const m = ctx.createChannelMerger(3); m.connect(ctx.destination);
        eng.noteOn('t', NOTE1, 1); eng.steps.src[1].connect(m, 0, 2);
        return (await ctx.startRendering()).getChannelData(2);
      };
      const d0 = await raw({ st1Smooth: 0 }), want = [1, -1, 0.5, 0];
      let errV = 0, jump = 0;
      for (let k = 0; k < 16; k++) errV = Math.max(errV, Math.abs(d0[Math.round((k + 0.5) * step * SR)] - want[k % 4]));
      for (let i = 1; i < Math.round(2 * SR); i++) jump = Math.max(jump, Math.abs(d0[i] - d0[i - 1]));
      const edge = d0[Math.round((step + 0.002) * SR)];   // halfway through the 4 ms ramp of step 1 (from 1 to −1)
      if (!(errV < 1e-6)) problems.push('staircase: error ' + errV.toExponential(1) + ' at mid-step');
      if (!(jump < 0.02 && Math.abs(edge) < 0.15)) problems.push('step edge: maximum jump ' + jump.toFixed(4) + ' per sample, 2 ms into the step ' + edge.toFixed(3));
      const d1 = await raw({ st1Smooth: 1 });
      const mid1 = d1[Math.round(1.5 * step * SR)];        // step 1 halfway: from 1 towards −1 = 0
      if (!(Math.abs(mid1) < 0.01)) problems.push('smoothing 1: halfway through the step it is ' + mid1.toFixed(3) + ' (expected 0)');
      // (2) arithmetic on a mock engine (no audio)
      const fakeCtx = { currentTime: 0 }, clk = clockOf(fakeCtx); clk.anchor('d', 0, 120);
      const fe = { ctx: fakeCtx, bpm: 120, S: { ...structuredClone(engine.S), stReset: 'never', st2Pat: '0 0.25 0.5 0.75 1', st2Div: '1/16', st2Rot: 2, st2Drift: '1 bar' } };
      const sp = new Steps(fe);
      const r0 = sp.valueAt(2, 0.01), r16 = sp.valueAt(2, 2.01);   // step 0: index 2 · step 16 (bar 1): 16 + 2 + 1 = 19 → 4
      if (!(r0 === 0.5 && r16 === 1)) problems.push('rotation and drift: ' + r0 + ' / ' + r16 + ' (expected 0.5 / 1)');
      const cyc = cycleBars({ st1Pat: Array(16).fill(0).join(' '), st2Pat: Array(12).fill(0).join(' '), st3Pat: '0 0 0 0 0', st1Div: '1/16', st2Div: '1/16', st3Div: '1/16', stReset: 'play' }, [1, 2, 3]);
      const cycD = cycleBars({ st1Pat: Array(16).fill(0).join(' '), st3Pat: '0 0 0 0 0', st1Div: '1/16', st3Div: '1/16', st3Drift: '2 bars', stReset: 'play' }, [1, 3]);
      if (!(cyc === 15 && cycD === 10)) problems.push('cycle: 16 · 12 · 5 = ' + cyc + ' bars (expected 15); 16 · 5 with a 2-bar drift = ' + cycD + ' (expected 10)');
      // (3) and (4): per note and reset, reading each voice's fixed value
      const perNote = async (reset, idleBetween) => {
        loadState({ ...base, mx1src: 'st1n', mx1dst: 'pan', mx1amt: 0.5, stReset: reset });
        const ctx = new OfflineAudioContext(2, Math.ceil(SR * 2), SR), eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx);
        const vals = [];
        eng.noteOn('a', NOTE1, 1); vals.push(eng.voices.get('a')._mxConsts.st1n.offset.value);
        ctx.suspend(Math.round(0.3 * SR / 128) * 128 / SR).then(() => { eng.noteOn('b', NOTE2, 1); vals.push(eng.voices.get('b')._mxConsts.st1n.offset.value); eng.noteOff('a'); eng.noteOff('b'); ctx.resume(); });
        ctx.suspend(Math.round(1.37 * SR / 128) * 128 / SR).then(() => { if (idleBetween) eng.steps.idle(); eng.noteOn('c', NOTE1, 1); vals.push(eng.voices.get('c')._mxConsts.st1n.offset.value); vals.t0c = eng.voices.get('c').t0; ctx.resume(); });
        await ctx.startRendering();
        return vals;
      };
      const pPlay = await perNote('play', true), pNever = await perNote('never', true);
      // a: step 0 (1) · b at 0.30 s: step 2 (0.5) · c at 1.37 s after the silence: «on play» = step 0 (1);
      // «never» = the step its start falls on (t0 = key + look-ahead: 11 → 0), which is not 0
      const wantN = want[Math.floor(pNever.t0c / step + 1e-9) % 4];
      if (!(pPlay[0] === 1 && pPlay[1] === 0.5)) problems.push('per note: ' + pPlay.slice(0, 2).join(' / ') + ' (expected 1 / 0.5)');
      if (!(pPlay[2] === 1 && pNever[2] === wantN && wantN !== 1)) problems.push('reset: after the silence «on play» ' + pPlay[2] + ' (expected 1), «never» ' + pNever[2] + ' (expected ' + wantN + ')');
      loadState({});
      console.log('steps: staircase error ' + errV.toExponential(1) + ' · max jump ' + jump.toFixed(4) + ' · smoothing 1 halfway ' + mid1.toFixed(4) + ' · rotation/drift ' + r0 + ' ' + r16 +
        ' · cycle ' + cyc + ' and ' + cycD + ' bars · per note ' + pPlay.join(' ') + ' · never ' + pNever.join(' '));
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // New matrix targets (Roadmap 7.0 · 2.4), each one moves what it says
    // (velocity 1 as a constant source): Level A and B at 0 silence their oscillator; Level
    // Noise and Level Ring make what was at 0 sound; Pitch A raises A by an octave
    // and not B. (Material through the matrix: in the resonator check, which measures the
    // tuning of the modes in their free tail.)
    body.appendChild(el('st-cat', 'Matrix · new targets'));
    const NAME = 'matrix · new targets (levels A/B/Ring/noise · Pitch A)';
    let r;
    try {
      const problems = [], base = { waveA: 'sine', waveB: 'sine', levelA: 0, levelB: 0, cutoff: 20000, reso: 0, a: 0.005, d: 0.05, s: 1, r: 0.05, width: 0 };
      const st = o => { loadState({ ...base, ...o }); return structuredClone(engine.S); };
      const rms = d => Math.sqrt(d.reduce((a, x) => a + x * x, 0) / d.length);
      const mx = (dst, amt) => ({ mx1src: 'vel', mx1dst: dst, mx1amt: amt });
      const lA = rms(await renderF336(st({ levelA: 0.5, ...mx('lvlA', -0.5) }))), lA0 = rms(await renderF336(st({ levelA: 0.5 })));
      const lB = rms(await renderF336(st({ levelB: 0.5, ...mx('lvlB', -0.5) })));
      const lN = rms(await renderF336(st({ ...mx('lvlNoise', 0.5) })));
      const lR = rms(await renderF336(st({ ...mx('lvlRing', 1) })));
      if (!(lA < 1e-5 && lA0 > 0.01)) problems.push('Level A: with −0.5 over 0.5 it sounds at ' + dB(lA) + ' (without matrix ' + dB(lA0) + ')');
      if (!(lB < 1e-5)) problems.push('Level B: with −0.5 over 0.5 it sounds at ' + dB(lB));
      if (!(lN > 0.01)) problems.push('Level Noise: the noise does not appear (' + dB(lN) + ')');
      if (!(lR > 0.01)) problems.push('Level Ring: the ring does not appear (' + dB(lR) + ')');
      const pA = await renderF336(st({ levelA: 1, ...mx('pitchA', 1) })), pB = await renderF336(st({ levelB: 1, ...mx('pitchA', 1) }));
      const qA = harm336(pA, 2) / Math.max(1e-12, harm336(pA, 1)), qB = harm336(pB, 1) / Math.max(1e-12, harm336(pB, 2));
      if (!(qA > 100)) problems.push('Pitch A: A does not rise an octave (2f/f ' + qA.toFixed(1) + ')');
      if (!(qB > 100)) problems.push('Pitch A: it also moves B (f/2f ' + qB.toFixed(1) + ')');
      loadState({});
      console.log('matrix targets: level A ' + dB(lA) + ' (without matrix ' + dB(lA0) + ') · B ' + dB(lB) + ' · noise ' + dB(lN) + ' · ring ' + dB(lR) +
        ' · pitch A 2f/f ' + qA.toFixed(0) + ' · B f/2f ' + qB.toFixed(0) + ' (Material: in the resonator check)');
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // wave editor: (1) the short DFT recovers a known spectrum
    // (sine h1 + cosine h3), (2) points→spectrum→points reproduces the drawing
    // (band-limited input by construction), (3) the 'user' table (default
    // sine/saw frames on a clean profile) gives morph 0 ≠ 1.
    body.appendChild(el('st-cat', 'Wave Editor'));
    let r;
    try {
      const P = 256, pts = new Array(P);
      for (let i = 0; i < P; i++) pts[i] = Math.sin(2 * Math.PI * i / P) + 0.5 * Math.cos(2 * Math.PI * 3 * i / P);
      const sp = spectrumOf(pts);
      const okDft = Math.abs(sp.sin[0] - 1) < 0.01 && Math.abs(sp.cos[2] - 0.5) < 0.01 &&
                    Math.abs(sp.sin[2]) < 0.01 && Math.abs(sp.cos[0]) < 0.01;
      const back = pointsFromSpectrum(sp, P);
      let err = 0; for (let i = 0; i < P; i++) err = Math.max(err, Math.abs(back[i] - pts[i]));
      const okRt = err < 0.02;
      // default frames DURING the test (the user may have drawn A≈B); restored on the way out
      const prevWt = localStorage.getItem(WT_LS);
      saveUserFrames(defaultUserFrames());
      loadState({ waveA: 'wavetable', wtSet: 'user', levelA: 1, levelB: 0, wtPos: 0 });
      const bA = await renderBuf(structuredClone(engine.S));
      loadState({ waveA: 'wavetable', wtSet: 'user', levelA: 1, levelB: 0, wtPos: 1 });
      const bB = await renderBuf(structuredClone(engine.S));
      if (prevWt === null) localStorage.removeItem(WT_LS); else localStorage.setItem(WT_LS, prevWt);
      invalidateUserSet();
      const aA = analyze(bA), aB = analyze(bB);
      const cA = bA.getChannelData(0), cB = bB.getChannelData(0);
      let d = 0, en = 0;
      for (let i = 0; i < cA.length; i += 16) { const x = cA[i] - cB[i]; d += x * x; en += cA[i] * cA[i]; }
      const diff = Math.sqrt(d / Math.max(1e-12, en));
      // wtUser recipe: encode/decode reproduces the frames (it travels in the preset)
      const fr0 = defaultUserFrames(), fr1 = decodeUserFrames(encodeUserFrames(fr0));
      let errEnc = fr1 && fr1.length === fr0.length ? 0 : 1;
      if (!errEnc) for (let i = 0; i < fr0.length; i++)
        for (let k = 0; k < fr0[i].length; k++) errEnc = Math.max(errEnc, Math.abs(fr1[i][k] - fr0[i][k]));
      // two to four frames: three and four travel, one and five don't; with three, the middle one sits at Morph 0.5
      const one = encodeUserFrames([fr0[0]]), enc = n => Array.from({ length: n }, () => one).join(';');
      const okN = decodeUserFrames(enc(1)) === null && decodeUserFrames(enc(5)) === null && (decodeUserFrames(enc(3)) || []).length === 3 && (decodeUserFrames(enc(4)) || []).length === 4;
      const mid = new Array(P); for (let i = 0; i < P; i++) mid[i] = Math.sin(2 * Math.PI * 3 * i / P);
      saveUserFrames([fr0[0], mid, fr0[1]]);
      const set3 = getWtSet('user'), nF = set3.frames.length;
      loadState({ waveA: 'wavetable', wtSet: 'user', levelA: 1, levelB: 0, wtPos: 0.5 });
      const cM = (await renderBuf(structuredClone(engine.S))).getChannelData(0);
      let dM = 0; for (let i = 0; i < cA.length; i += 16) { const x = cA[i] - cM[i]; dM += x * x; }
      const diffMid = Math.sqrt(dM / Math.max(1e-12, en));
      if (prevWt === null) localStorage.removeItem(WT_LS); else localStorage.setItem(WT_LS, prevWt);
      invalidateUserSet();
      const okEnc = errEnc < 0.001 && decodeUserFrames('') === null && decodeUserFrames('1,2;3') === null;
      const problems = [];
      if (!okDft) problems.push('DFT does not recover the spectrum (h1s ' + sp.sin[0].toFixed(3) + ' h3c ' + sp.cos[2].toFixed(3) + ')');
      if (!okRt) problems.push('round trip with error ' + err.toFixed(4));
      if (!okEnc) problems.push('wtUser recipe does not reproduce the frames (err ' + errEnc + ')');
      if (!okN) problems.push('wtUser recipe: two to four frames must travel, one or five must not');
      if (nF !== 3 || !(diffMid > 0.3)) problems.push('three frames: the table has ' + nF + ' and Morph 0.5 barely differs from 0 (diff ' + diffMid.toFixed(3) + ')');
      if (aA.bad || aB.bad) problems.push('NaN/Inf');
      if (aA.peak <= SILENCE || aB.peak <= SILENCE) problems.push('silence (' + dB(aA.peak) + ' / ' + dB(aB.peak) + ')');
      if (!(diff > 0.3)) problems.push('user: morph 0 vs 1 barely differs (diff ' + diff.toFixed(3) + ')');
      r = { name: 'wave editor (DFT · round trip · user 1≠2 · two to four frames)', peak: aB.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'wave editor (DFT · round trip · user 1≠2 · two to four frames)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // vocal (formant bank): (1) turning the bank on CLEARLY changes the
    // render against the dry one (the stage sounds and the makeup neither silences it nor
    // blows it up), (2) vowel /u/ ≠ /i/ (vowel identity is spectral and
    // the morph via WaveShaper→detune really moves it). Deterministic:
    // base saw without randomness and vocLife at 0.
    body.appendChild(el('st-cat', 'Vocal'));
    let r;
    try {
      loadState({});
      const bDry = await renderBuf(structuredClone(engine.S));
      loadState({ vocAmt: 1, vocVowel: 0.5 });
      const bA = await renderBuf(structuredClone(engine.S));
      loadState({ vocAmt: 1, vocVowel: 0 });
      const bU = await renderBuf(structuredClone(engine.S));
      loadState({ vocAmt: 1, vocVowel: 1 });
      const bI = await renderBuf(structuredClone(engine.S));
      const diff = (x, y) => {
        const cX = x.getChannelData(0), cY = y.getChannelData(0);
        let d = 0, en = 0;
        for (let i = 0; i < cX.length; i += 16) { const e = cX[i] - cY[i]; d += e * e; en += cX[i] * cX[i]; }
        return Math.sqrt(d / Math.max(1e-12, en));
      };
      const aDry = analyze(bDry), aA = analyze(bA), aU = analyze(bU), aI = analyze(bI);
      const problems = [];
      if (aA.bad || aU.bad || aI.bad) problems.push('NaN/Inf');
      for (const [n, a] of [['a', aA], ['u', aU], ['i', aI]]) {
        if (a.peak <= SILENCE) problems.push('vowel /' + n + '/ silent (' + dB(a.peak) + ')');
        if (a.peak > 1) problems.push('vowel /' + n + '/ clipping (' + dB(a.peak) + ')');
      }
      const dWet = diff(bDry, bA), dVow = diff(bU, bI);
      if (!(dWet > 0.3)) problems.push('turning the bank on barely changes the render (diff ' + dWet.toFixed(3) + ')');
      if (!(dVow > 0.3)) problems.push('/u/ vs /i/ barely differ (diff ' + dVow.toFixed(3) + ')');
      r = { name: 'vocal (bank sounds · /u/ ≠ /i/)', peak: aA.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'vocal (bank sounds · /u/ ≠ /i/)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // vocal 2.0: (1) the glottal source really morphs (relaxed ≠ pressed:
    // effort changes the spectrum), (2) Bright moves F4-F5 (audible),
    // (3) the consonant Bite puts extra energy into the ONSET (RMS of
    // the first 50 ms clearly higher than without it), and (4) its formant
    // TRANSITION exists: the onset is «u-ish» (closed mouth, low F1)
    // against the «a-ish» sustain — measured with Goertzel on harmonics
    // 2 and 5 of C3 (262/654 Hz ≈ F1 of /u/ and of /a/), normalized against the
    // render without Bite to cancel the attack's own color.
    // The burst starts at a RANDOM point of the noise (each consonant is
    // different) and is added on top: with ONE hit, each Goertzel bin is a
    // draw and the ratio of two draws went from 6 to 238 (threshold 5: it failed
    // ~1 in 10; measured with 20 repetitions, Oct 2026). With K hits in one
    // render and the powers SUMMED before dividing (2K degrees of freedom),
    // 15-38 over 20 repetitions. Without the transition, the burst alone (centered on
    // F2) would bring the ratio below 1.
    body.appendChild(el('st-cat', 'Vocal 2.0'));
    let r;
    try {
      const diff = (x, y) => {
        const cX = x.getChannelData(0), cY = y.getChannelData(0);
        let d = 0, en = 0;
        for (let i = 0; i < cX.length; i += 16) { const e = cX[i] - cY[i]; d += e * e; en += cX[i] * cX[i]; }
        return Math.sqrt(d / Math.max(1e-12, en));
      };
      // K C3 notes in one render, one every P (block boundary), released at 0.5 s with a short release
      const K = 8, P = 206 * 128 / SR;
      const renderK = async st => {
        loadState(st);
        const ctx = new OfflineAudioContext(2, Math.ceil(SR * K * P), SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx);
        eng.noteOn('n0', NOTE1);
        for (let i = 0; i < K; i++) {
          if (i) ctx.suspend(i * P).then(() => { eng.noteOn('n' + i, NOTE1); ctx.resume(); });
          ctx.suspend(i * P + 0.5).then(() => { eng.noteOff('n' + i); ctx.resume(); });
        }
        return ctx.startRendering();
      };
      loadState({ waveA: 'wavetable', wtSet: 'glottal', levelA: 1, levelB: 0, wtPos: 0 });
      const bG0 = await renderBuf(structuredClone(engine.S));
      loadState({ waveA: 'wavetable', wtSet: 'glottal', levelA: 1, levelB: 0, wtPos: 1 });
      const bG1 = await renderBuf(structuredClone(engine.S));
      loadState({ vocAmt: 1, vocBright: 0 });
      const bB0 = await renderBuf(structuredClone(engine.S));
      loadState({ vocAmt: 1, vocBright: 1 });
      const bB1 = await renderBuf(structuredClone(engine.S));
      const bK0 = await renderK({ vocAmt: 1, vocAtk: 0, a: 0.005, r: 0.02 });
      const bK1 = await renderK({ vocAmt: 1, vocAtk: 1, a: 0.005, r: 0.02 });
      const problems = [];
      const aG0 = analyze(bG0), aG1 = analyze(bG1), aB1 = analyze(bB1), aK1 = analyze(bK1);
      if (aG0.bad || aG1.bad || aB1.bad || aK1.bad) problems.push('NaN/Inf');
      if (aG0.peak <= SILENCE || aG1.peak <= SILENCE) problems.push('glottal silent (' + dB(aG0.peak) + ' / ' + dB(aG1.peak) + ')');
      if (aG1.peak > 1 || aK1.peak > 1) problems.push('clipping (glottal ' + dB(aG1.peak) + ' · bite ' + dB(aK1.peak) + ')');
      const dG = diff(bG0, bG1), dB_ = diff(bB0, bB1);
      const sumK = (b, fn, t0, t1) => { const d = b.getChannelData(0); let s = 0; for (let i = 0; i < K; i++) s += fn(d, i * P + t0, i * P + t1); return s; };
      const en = (d, t0, t1) => { let s = 0; for (let i = Math.floor(t0 * SR); i < Math.floor(t1 * SR); i++) s += d[i] * d[i]; return s; };
      const kRatio = Math.sqrt(sumK(bK1, en, 0, 0.05) / Math.max(1e-12, sumK(bK0, en, 0, 0.05)));   // RMS of the first 50 ms
      const goe = f => (d, t0, t1) => {         // Goertzel energy of a tone in a window
        const i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
        const cw = 2 * Math.cos(2 * Math.PI * f / SR);
        let s1 = 0, s2 = 0;
        for (let i = i0; i < i1; i++) { const s0 = d[i] + cw * s1 - s2; s2 = s1; s1 = s0; }
        return s1 * s1 + s2 * s2 - cw * s1 * s2;
      };
      const uVsA = (b, t0, t1) => sumK(b, goe(261.62), t0, t1) / Math.max(1e-12, sumK(b, goe(654.06), t0, t1));
      const rr = b => uVsA(b, 0.008, 0.045) / Math.max(1e-12, uVsA(b, 0.3, 0.5));
      const trans = rr(bK1) / Math.max(1e-6, rr(bK0));   // measured 15-38 (median 24) over 20 repetitions
      if (!(dG > 0.3)) problems.push('glottal: effort 0 vs 1 barely differs (diff ' + dG.toFixed(3) + ')');
      if (!(dB_ > 0.05)) problems.push('Bright 0 vs 1 barely differs (diff ' + dB_.toFixed(3) + ')');
      if (!(kRatio > 1.2)) problems.push('the Bite adds no energy to the onset (ratio ' + kRatio.toFixed(2) + ')');
      if (!(trans > 5)) problems.push('the Bite does not start with the mouth closed (transition ' + trans.toFixed(1) + ')');
      console.log('vocal 2: glottal diff', dG.toFixed(3), '· bright diff', dB_.toFixed(3), '· bite onset ×' + kRatio.toFixed(2), '· transition', trans.toFixed(1), '(' + K + ' hits)');
      r = { name: 'vocal 2.0 (glottal morphs · bright · bite + transition)', peak: aK1.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'vocal 2.0 (glottal morphs · bright · bite + transition)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // wave sequence (wave sequencing): (1) the parser reads frames/holds
    // and clamps to 0..7, (2) sequencing CLEARLY changes the render against the
    // static morph, (3) in '1shot' the phrase converges: with '0 7' the FINAL
    // stretch must sound identical to a static wtPos=1 (the automation ends
    // stuck on the last frame) while the ONSET differs (it starts at 0).
    // Deterministic: the offline scheduling is all done in the noteOn, no timers.
    body.appendChild(el('st-cat', 'Wave Sequence'));
    let r;
    try {
      const p = parseWsPattern('0 7 . 3 9 -2');
      const okParse = p.length === 6 && p[0] === 0 && p[1] === 7 && p[2] === null &&
                      p[3] === 3 && p[4] === 7 && p[5] === 0 && parseWsPattern('').length === 0;
      const base = { waveA: 'wavetable', levelA: 1, levelB: 0, wtPos: 0, bpm: 120 };
      loadState(base);
      const bOff = await renderBuf(structuredClone(engine.S));
      loadState({ ...base, wsOn: 'on', wsPat: '0 7', wsDiv: '1/16', wsXf: 0.1 });
      const bLoop = await renderBuf(structuredClone(engine.S));
      loadState({ ...base, wsOn: 'on', wsPat: '0 7', wsDiv: '1/16', wsXf: 0.1, wsMode: '1shot' });
      const b1s = await renderBuf(structuredClone(engine.S));
      loadState({ ...base, wtPos: 1 });
      const bTop = await renderBuf(structuredClone(engine.S));
      // relative diff over a WINDOW [t0,t1) — the 1shot convergence is
      // measured where both voices have settled, the onset where they have not yet
      const diffW = (x, y, t0, t1) => {
        const cX = x.getChannelData(0), cY = y.getChannelData(0);
        const i0 = Math.floor(t0 * SR), i1 = Math.min(cX.length, Math.floor(t1 * SR));
        let d = 0, en = 0;
        for (let i = i0; i < i1; i += 4) { const e = cX[i] - cY[i]; d += e * e; en += cX[i] * cX[i]; }
        return Math.sqrt(d / Math.max(1e-12, en));
      };
      const aLoop = analyze(bLoop), a1s = analyze(b1s);
      const problems = [];
      if (aLoop.bad || a1s.bad) problems.push('NaN/Inf');
      if (aLoop.peak <= SILENCE || a1s.peak <= SILENCE) problems.push('silence (' + dB(aLoop.peak) + ' / ' + dB(a1s.peak) + ')');
      if (aLoop.peak > 1 || a1s.peak > 1) problems.push('clipping');
      if (!okParse) problems.push('parser: ' + JSON.stringify(p));
      const dOn = diffW(bOff, bLoop, 0.05, 1.0);
      if (!(dOn > 0.2)) problems.push('sequencing barely changes the render (diff ' + dOn.toFixed(3) + ')');
      const dEarly = diffW(bTop, b1s, 0.02, 0.12), dLate = diffW(bTop, b1s, 0.8, 1.0);
      if (!(dEarly > 0.2)) problems.push('1shot: the onset does not differ from the final frame (diff ' + dEarly.toFixed(3) + ')');
      if (!(dLate < 0.05)) problems.push('1shot: does not converge to the last frame (final diff ' + dLate.toFixed(3) + ')');
      r = { name: 'wave sequence (parser · audible sequence · 1shot converges)', peak: aLoop.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'wave sequence (parser · audible sequence · 1shot converges)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // tape delay: its OWN render of a single note (C3, pluck with s=0: it
    // dies in ~60 ms) so that the echoes are clean copies of the note.
    // (1) at Damp 0 the loop is TRANSPARENT: the echoes have the same spectral
    // tilt (energy of the 1st difference / energy ∝ centroid) as the
    // direct note — the biquad's identity at Nyquist / 0 Hz, and 0.25 s is
    // exactly 11025 samples at 44.1 kHz (no interpolation loss);
    // (2) Damp 1 DARKENS the echoes (tilt below half) without killing them;
    // (3) the wow changes the echoes (detunes them) without NaN. Windows: direct
    // [0, 0.2) (the note dies in ~0.13 s); echoes only, L channel, [0.22, end)
    // (0.25, 0.75, 1.25, 1.75 s; Amount 0.9 ⇒ feedback 0.77, so the
    // late echoes still have energy to measure).
    body.appendChild(el('st-cat', 'Tape delay'));
    let r;
    try {
      const base = { waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 12000, reso: 0.7, a: 0.002, d: 0.12, s: 0, r: 0.1,
                     dlyAmt: 0.9, dlyTime: 0.25, dlySync: 'free', width: 0 };
      loadState(base);
      const b0 = await renderOne(structuredClone(engine.S));
      loadState({ ...base, dlyDamp: 1 });
      const b1 = await renderOne(structuredClone(engine.S));
      loadState({ ...base, dlyWow: 1 });
      const bW = await renderOne(structuredClone(engine.S));
      const win = (buf, t0, t1) => { const d = buf.getChannelData(0); return [d, Math.floor(t0 * SR), Math.min(d.length, Math.floor(t1 * SR))]; };
      const tilt = tiltW;
      const rms = (buf, t0, t1) => { const [d, i0, i1] = win(buf, t0, t1); let s = 0;
        for (let i = i0; i < i1; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
      const diffW = (x, y, t0, t1) => { const cX = x.getChannelData(0), cY = y.getChannelData(0);
        const i0 = Math.floor(t0 * SR), i1 = Math.min(cX.length, Math.floor(t1 * SR)); let d = 0, en = 0;
        for (let i = i0; i < i1; i += 4) { const e = cX[i] - cY[i]; d += e * e; en += cX[i] * cX[i]; }
        return Math.sqrt(d / Math.max(1e-12, en)); };
      const end = b0.length / SR;
      const a0 = analyze(b0), a1 = analyze(b1), aW = analyze(bW);
      const problems = [];
      if (a0.bad || a1.bad || aW.bad) problems.push('NaN/Inf');
      if (a0.peak > 1 || a1.peak > 1 || aW.peak > 1) problems.push('clipping');
      const T_ECHO = 0.22;
      const tDir = tilt(b0, 0, 0.2), tEcho0 = tilt(b0, T_ECHO, end), tEcho1 = tilt(b1, T_ECHO, end);
      const rEcho0 = rms(b0, T_ECHO, end), rEcho1 = rms(b1, T_ECHO, end);
      if (!(rEcho0 > 1e-3 * HR)) problems.push('no echoes in the tail window (rms ' + dB(rEcho0) + ')');
      const transp = tEcho0 / Math.max(1e-12, tDir);
      if (!(transp > 0.8 && transp < 1.25)) problems.push('at Damp 0 the echoes are not copies (echo/direct tilt ' + transp.toFixed(3) + ')');
      if (!(tEcho1 < 0.5 * tEcho0)) problems.push('Damp 1 does not darken the echoes (tilt ' + tEcho1.toExponential(2) + ' vs ' + tEcho0.toExponential(2) + ')');
      if (!(rEcho1 > 0.25 * rEcho0)) problems.push('Damp 1 kills the echoes (rms ' + dB(rEcho1) + ' vs ' + dB(rEcho0) + ')');
      const dW = diffW(b0, bW, T_ECHO, end);
      if (!(dW > 0.2)) problems.push('the wow barely changes the echoes (diff ' + dW.toFixed(3) + ')');
      console.log('tape delay: direct tilt', tDir.toExponential(3), 'echoes@0', tEcho0.toExponential(3), 'echoes@1', tEcho1.toExponential(3),
                  'echo rms', rEcho0.toFixed(4), rEcho1.toFixed(4), 'wow diff', dW.toFixed(3));
      r = { name: 'tape delay (transparent at 0 · damp darkens · wow detunes)', peak: a1.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'tape delay (transparent at 0 · damp darkens · wow detunes)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Runaway delay (Roadmap 7.0 · 4.1). (1) Exact migration: a preset without
    // dlyFb gets the old feedback, 0.85·Amount capped at 0.8; one with dlyFb
    // keeps it; {} is still Reset. (2) With Saturation 0 and feedback ≤ 0.9 the
    // whole loop goes through the clean path (the usual one: saturated branch at 0). (3) Through the
    // Room, with a burst into the send: at feedback 1.1 the echo grows and SETTLES
    // (less than 1.5 dB between seconds 5-6 and 9-10, and it keeps sounding, with no NaN and without going over the
    // ceiling); at 0.5 it dies out. (4) Saturation dirties the echoes: at 1, the 3rd harmonic of
    // the repeats of a loud sine rises more than 20 dB.
    body.appendChild(el('st-cat', 'Runaway delay'));
    const NAME = 'runaway delay (exact migration · clean path at 0 · settles at 110 % · dies out at 50 % · saturation dirties)';
    let r;
    try {
      const problems = [];
      // (1) migration
      const m1 = withPresetBase({ dlyAmt: 0.5 }).dlyFb, m2 = withPresetBase({ dlyAmt: 0.9 }).dlyFb, m3 = withPresetBase({ dlyAmt: 0.3, dlyFb: 1.05 }).dlyFb;
      if (m1 !== 0.425 || m2 !== 0.765 || m3 !== 1.05 || 'dlyFb' in withPresetBase({})) problems.push('migration: ' + m1 + ' / ' + m2 + ' / ' + m3);
      // (2) and (3): the Room alone, with a sine burst into the delay send
      const roomRun = async (fb, sat, secs, amp = 0.3, f = 440) => {
        const ctx = new OfflineAudioContext(2, Math.ceil(SR * secs), SR);
        await loadWorklets(ctx);
        const st = makeDefaultState(); st.dlyTime = 0.3; st.dlySync = 'free'; st.dlyDamp = 0; st.dlyWow = 0; st.dlySat = sat;
        const room = new Room(ctx, st, { fb, dlyToRev: 0, master: 1 });
        const o = ctx.createOscillator(); o.frequency.value = f; const g = ctx.createGain(); g.gain.value = amp;
        o.connect(g); g.connect(room.dlyIn); o.start(0); o.stop(0.2);
        const clean = room.fbSatL.wet.gain.value === 0 && room.fbSatL.dry.gain.value === 1;
        return { buf: await ctx.startRendering(), clean };
      };
      const rms = (b, t0, t1) => { let s = 0, n = 0; for (let ch = 0; ch < 2; ch++) { const d = b.getChannelData(ch); for (let i = Math.floor(t0 * SR); i < Math.floor(t1 * SR); i++) { s += d[i] * d[i]; n++; } } return 10 * Math.log10(s / n + 1e-30); };
      const health = b => { let pk = 0, bad = 0; for (let ch = 0; ch < 2; ch++) for (const x of b.getChannelData(ch)) { if (!Number.isFinite(x)) bad++; else pk = Math.max(pk, Math.abs(x)); } return { pk, bad }; };
      const n0 = await roomRun(0.6, 0, 1);
      if (!n0.clean) problems.push('with Saturation 0 and feedback 0.6 the saturated branch is not at 0');
      const run = await roomRun(1.1, 0, 10.5), dec = await roomRun(0.5, 0, 10.5);
      const L56 = rms(run.buf, 5, 6), L910 = rms(run.buf, 9, 10), D12 = rms(dec.buf, 1, 2), D910 = rms(dec.buf, 9, 10);
      const sr = health(run.buf);
      if (run.clean) problems.push('at 110 % the saturation did not kick in by itself');
      if (!(Math.abs(L910 - L56) < 1.5)) problems.push('at 110 % the level does not settle (' + L56.toFixed(1) + ' → ' + L910.toFixed(1) + ' dB)');
      if (!(L910 > -40)) problems.push('at 110 % the echo dies out (' + L910.toFixed(1) + ' dB at 9 s)');
      if (sr.bad || sr.pk > 1) problems.push('at 110 %: ' + sr.bad + ' NaN samples, peak ' + sr.pk.toFixed(3));
      if (!(D910 < D12 - 40)) problems.push('at 50 % the echo does not die out (' + D12.toFixed(1) + ' → ' + D910.toFixed(1) + ' dB)');
      // (4) saturation dirties: 3rd harmonic of the repeats (0.6-1.8 s) of a loud 300 Hz sine
      const h3 = b => { const d = b.getChannelData(0), i0 = Math.floor(0.6 * SR), n = Math.floor(1.2 * SR);
        const at = f => { let re = 0, im = 0; const w = 2 * Math.PI * f / SR; for (let i = 0; i < n; i++) { const x = d[i0 + i]; re += x * Math.cos(w * i); im -= x * Math.sin(w * i); } return Math.hypot(re, im); };
        return 20 * Math.log10(at(900) / at(300)); };
      const s0 = h3((await roomRun(0.5, 0, 2, 0.9, 300)).buf), s1 = h3((await roomRun(0.5, 1, 2, 0.9, 300)).buf);
      if (!(s1 > s0 + 20)) problems.push('saturation barely dirties (3rd harmonic ' + s0.toFixed(1) + ' → ' + s1.toFixed(1) + ' dB)');
      console.log('runaway delay: 110 % ' + L56.toFixed(1) + ' / ' + L910.toFixed(1) + ' dB (s 5-6 / 9-10), peak ' + sr.pk.toFixed(2) + ' · 50 % ' + D12.toFixed(1) + ' → ' + D910.toFixed(1) + ' dB · 3rd harmonic sat 0/1 ' + s0.toFixed(1) + ' / ' + s1.toFixed(1) + ' dB');
      r = { name: NAME, peak: sr.pk, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // FM in the matrix + feedback: (1) env→«FM index»: the index rides the
    // envelope ⇒ the spectral tilt of the ONSET is clearly greater than that
    // of the SUSTAIN (control: with a fixed index that ratio stays ≈ 1 — the
    // amplitude does not enter the tilt); (2) velocity→index: hitting hard (vel
    // 1) gives more brightness than hitting softly (vel 0.3); (3) the modulator's
    // feedback adds harmonics (tilt rises) — measured at MAXIMUM feedback
    // (chaotic loop, broad spectrum): with medium feedback the gain
    // depends on the modulator's random phase (1.3-2.4×) and the check
    // was flaky — and at full + maximum index it produces no NaN or clipping (the
    // carrier is a sine: ≤ 1 by construction).
    body.appendChild(el('st-cat', 'FM in the matrix'));
    let r;
    try {
      const base = { waveA: 'sine', waveB: 'sine', levelA: 0.5, levelB: 0.5, fmRatio: 2, fmIndex: 0.5, cutoff: 20000,
                     a: 0.002, d: 0.4, s: 0.1, r: 0.1, width: 0 };
      const opt = { secs: 1.2, offAt: 1.0 };
      loadState(base);
      const bFix = await renderOne(structuredClone(engine.S), opt);
      loadState({ ...base, mx1src: 'env', mx1dst: 'fm', mx1amt: 0.8 });
      const bEnv = await renderOne(structuredClone(engine.S), opt);
      loadState({ ...base, mx1src: 'vel', mx1dst: 'fm', mx1amt: 0.8 });
      const bVelHi = await renderOne(structuredClone(engine.S), { ...opt, vel: 1 });
      const bVelLo = await renderOne(structuredClone(engine.S), { ...opt, vel: 0.3 });
      loadState({ ...base, fmIndex: 2, fmFb: 0 });
      const bFb0 = await renderOne(structuredClone(engine.S), opt);
      loadState({ ...base, fmIndex: 2, fmFb: 1 });
      const bFb1 = await renderOne(structuredClone(engine.S), opt);
      loadState({ ...base, fmIndex: 12, fmFb: 1 });
      const bFbMax = await renderOne(structuredClone(engine.S), opt);
      const problems = [];
      const aEnv = analyze(bEnv), aFb1 = analyze(bFb1), aMax = analyze(bFbMax);
      if (aEnv.bad || aFb1.bad || aMax.bad) problems.push('NaN/Inf');
      if (aEnv.peak > 1 || aFb1.peak > 1 || aMax.peak > 1) problems.push('clipping');
      if (aMax.peak <= SILENCE) problems.push('full feedback is silent (' + dB(aMax.peak) + ')');
      // onset [0.01, 0.06) vs sustain [0.6, 0.95): the decay (0.4 s) is already over
      const ratioEnv = tiltW(bEnv, 0.01, 0.06) / Math.max(1e-12, tiltW(bEnv, 0.6, 0.95));
      const ratioFix = tiltW(bFix, 0.01, 0.06) / Math.max(1e-12, tiltW(bFix, 0.6, 0.95));
      if (!(ratioEnv > 2.5)) problems.push('env→FM does not brighten the onset (onset/sustain tilt ' + ratioEnv.toFixed(2) + ')');
      if (!(ratioFix < 1.5)) problems.push('control: with a fixed index the onset already differs (' + ratioFix.toFixed(2) + ')');
      const tHi = tiltW(bVelHi, 0.2, 0.95), tLo = tiltW(bVelLo, 0.2, 0.95);
      if (!(tHi > 1.3 * tLo)) problems.push('vel→FM: hitting hard does not brighten (tilt ' + tHi.toExponential(2) + ' vs ' + tLo.toExponential(2) + ')');
      const tF0 = tiltW(bFb0, 0.2, 0.95), tF1 = tiltW(bFb1, 0.2, 0.95);
      if (!(tF1 > 1.3 * tF0)) problems.push('the feedback adds no harmonics (tilt ' + tF1.toExponential(2) + ' vs ' + tF0.toExponential(2) + ')');
      console.log('fm matrix: env onset/sustain', ratioEnv.toFixed(2), 'control', ratioFix.toFixed(2),
                  'vel hi/lo', (tHi / Math.max(1e-12, tLo)).toFixed(2), 'fb 1/0', (tF1 / Math.max(1e-12, tF0)).toFixed(2), 'fb max peak', dB(aMax.peak));
      r = { name: 'FM in the matrix (env→index · vel→index · feedback)', peak: aMax.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'FM in the matrix (env→index · vel→index · feedback)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Parts (Roadmap 4.0 · C1): (1) state↔controls: applyPreset and toControls
    // are inverses and respect the defaults; (2) offline scene with 4 parts
    // over ONE Room: each part sounds in its window, the muted one does not, with no
    // NaN or clipping; (3) the room is shared: a BPM change from one
    // part and a predelay change from the room reach every part's S; (4) part 4's
    // reverb send leaves a tail in the room once its VCA has closed.
    body.appendChild(el('st-cat', 'Parts'));
    // Parts switched on from the rack (enableScene → sceneFromRack): part 1 must sound as the single engine
    // did. The scene's master used to start at the preset's Master too: Master² (+7.5 dB at ×2.38, −6.6 at ×0.47)
    {
      const NAME = 'Parts on from the rack: part 1 sounds as the single engine did (the scene\'s master starts neutral, not at the preset\'s Master)';
      let r0;
      try {
        // a sound with nothing random in it (no drift, no unison, no reverb): a scene builds more engines, so
        // seeded random draws (phases, drift, the IR) come out different — ±1 dB on a pad, not a level error
        const problems = [], out = [], dry = { waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 3000, reso: 0, a: 0.01, d: 0.1, s: 1, r: 0.2, reverbMix: 0, dlyAmt: 0 };
        for (const pr of [{ ...dry, master: 1 }, { ...dry, master: 2.4 }, { ...dry, master: 0.47 }]) {
          const S = applyPreset(makeDefaultState(), pr), secs = 1.6;
          const rend = async mk => { const ctx = new OfflineAudioContext(2, Math.ceil(SR * secs), SR), e = await mk(ctx);
            e.noteOn('a', NOTE1); e.noteOn('b', NOTE2); ctx.suspend(1).then(() => { e.noteOff('a'); e.noteOff('b'); ctx.resume(); });
            return ctx.startRendering(); };
          const bOff = await rend(async ctx => { const e = new AudioEngine(); e.S = structuredClone(S); await e.init(ctx); return e; });
          const bOn = await rend(async ctx => (await createScene(ctx, [toControls(S)], sceneFromRack(S))).parts[0].engine);
          const rms = b => { const d = b.getChannelData(0); let s = 0; for (const v of d) s += v * v; return Math.sqrt(s / d.length); };
          const jump = 20 * Math.log10(rms(bOn) / rms(bOff));
          out.push('×' + S.master + ' ' + jump.toFixed(2) + ' dB');
          if (!(Math.abs(jump) < 0.1)) problems.push('Master ×' + S.master + ': the part jumps ' + jump.toFixed(1) + ' dB when Parts goes on');
        }
        console.log('parts on from the rack:', out.join(' · '));
        r0 = { name: NAME, peak: 0, ok: !problems.length, problems };
      } catch (e2) { r0 = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
      push(r0);
    }
    let r;
    try {
      const problems = [];
      const def = toControls(makeDefaultState());
      for (const k in PARAMS) if (def[k] !== PARAMS[k].def) { problems.push('toControls: ' + k + ' ≠ default'); break; }
      const pr = FX.cathedralPad, back = toControls(applyPreset(makeDefaultState(), pr));
      for (const k in pr) if (back[k] !== pr[k]) { problems.push('applyPreset/toControls is not a round trip at ' + k); break; }
      const secs = 3.2, ctx = new OfflineAudioContext(2, Math.ceil(SR * secs), SR);
      // part 4 (the last to sound) has a short attack and the reverb send at
      // full: its tail is the only thing left at the end of the render
      const presets = [FX.pluckBass, FX.squareLead, FX.kick808, { ...FX.glassPad, a: 0.01, r: 0.15, reverbMix: 0.6 }];
      // reverbSize goes in at creation: regenerating the IR live is debounced (real timer: not deterministic offline)
      const sc = await createScene(ctx, presets, { roomS: { reverbSize: 2.6 } });
      sc.parts[1].engine.setMute(true);
      sc.parts[0].engine.set('bpm', 99);                       // from a part…
      sc.room.set('reverbPre', 0.02);                          // the scene's own reverb: nobody's preset
      if (!(sc.parts.every(p => p.engine.S.bpm === 99 && p.engine.room.S.bpm === 99) && sc.S.bpm === 99)) problems.push('the clock is not one (a bpm set from a part does not reach every part and the scene)');
      if (sc.parts.some(p => p.engine.S.reverbPre === 0.02 || p.engine.S.reverbSize === 2.6) || sc.S.reverbPre !== 0.02 || sc.S.reverbSize !== 2.6) problems.push('the scene\'s reverb and the presets\' are not apart (the scene\'s Size / Predelay reach a part, or do not stay in the scene)');
      if (sc.parts.some(p => !p.engine.room.insert || p.engine.room === sc.room || p.engine.bus !== sc.room)) problems.push('a part does not have its own Room as an insert into the scene\'s mixer');
      { const e = sc.parts[2].engine, before = JSON.stringify(toControls(e.S)); e.setLevel(0.9); e.setSend('rev', 0.3); e.setSend('dly', 0.2); e.setPan(-0.2);
        if (JSON.stringify(toControls(e.S)) !== before) problems.push('the mixer\'s channel (level, pan, sends) writes into the part\'s preset'); }
      const T = i => 0.1 + 0.6 * i;                            // each part plays C3 in its window
      sc.parts.forEach((p, i) => {
        ctx.suspend(T(i)).then(() => { p.engine.noteOn('n', NOTE1); ctx.resume(); });
        ctx.suspend(T(i) + 0.25).then(() => { p.engine.noteOff('n'); ctx.resume(); });
      });
      const buf = await ctx.startRendering();
      const a = analyze(buf);
      if (a.bad) problems.push('NaN/Inf');
      if (a.peak > 1) problems.push('clipping (' + dB(a.peak) + ')');
      const rmsW = (t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
        let s = 0; for (let i = i0; i < i1; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
      const lv = sc.parts.map((p, i) => rmsW(T(i) + 0.02, T(i) + 0.25));
      [0, 2, 3].forEach(i => { if (!(lv[i] > SILENCE)) problems.push('part ' + (i + 1) + ' does not sound (' + dB(lv[i]) + ')'); });
      if (!(lv[1] < SILENCE * 0.3)) problems.push('the muted part 2 sounds (' + dB(lv[1]) + ')');
      const tail = rmsW(2.75, 3.2);  // part 4: note 1.9-2.15 s, VCA closed at ~2.4 s (r 0.15) → only the shared reverb tail is left
      if (!(tail > 1e-3 * HR)) problems.push('no reverb tail from part 4 in the room (' + dB(tail) + ')');
      console.log('parts: levels', lv.map(v => dB(v)).join(' · '), '· tail', dB(tail), '· peak', dB(a.peak));
      r = { name: 'parts (state↔controls · scene of 4 · one clock, own effects, a channel that is the scene\'s · mute · tail)', peak: a.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'parts (state↔controls · scene of 4 · one clock, own effects, a channel that is the scene\'s · mute · tail)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // A PART'S SPACE (2026-11-28, the multitimbral synths' model: Roland Studio Sets, Korg Combis, Yamaha
    // Performances). Scene's space (the usual): the part's own delay and reverb don't work — its Delay Amount /
    // Reverb Mix send to the scene's, times the channel's send (Korg: «multiplying», Kronos Op. Guide p.224);
    // own space: its own delay and reverb, as alone. (1) born in the scene's space: one convolution for 4 parts
    // with reverb; (2) the effective send is the product: preset 0.4 × channel 0.5 renders as 0.2 × 1;
    // (3) the scene's reverb only works while somebody sends (channel at 0, preset at 0); (4) O swaps the space
    // live and each space keeps its pair of sends; (5) the send to the reverb follows the pan; (6) old scenes:
    // 2.2.0's (one Room) → the scene's space with the preset's amounts; mix 2 (own Rooms) → own space.
    const NAME = 'a part\'s space (scene\'s: the preset\'s Delay / Reverb send to the scene\'s, × the channel · one convolution · own space, live · send after pan · old scenes)';
    let r;
    try {
      const problems = [];
      const wet = { waveA: 'sawtooth', levelA: 0.6, levelB: 0, a: 0.005, r: 0.05, reverbMix: 0.4, dlyAmt: 0.3 };
      const sc = await createScene(new OfflineAudioContext(2, SR, SR), [wet, wet, wet, wet]);
      if (sc.parts.some(p => p.space !== 'scene' || p.dly !== 1 || p.rev !== 1)) problems.push('parts not born in the scene\'s space with the channel at 1');
      if (sc.parts.some(p => p.engine.room.revOn || p.engine.room._dlyIn)) problems.push('scene\'s space: a part\'s own delay or reverb works');
      if (!sc.room.revOn || !sc.room._dlyIn) problems.push('the scene\'s Delay / Reverb do not work with every part sending');
      if (Math.abs(sc.parts[0].engine.sceneSend('rev') - 0.4) > 1e-9) problems.push('effective reverb send ' + sc.parts[0].engine.sceneSend('rev') + ' (expected 0.4 × 1)');
      // (3) nobody sends → the scene's reverb stops; the delay's echoes alone keep it (Dly→Rev)
      sc.parts.forEach((p, i) => setPartSend(i, 'rev', 0, sc)); sc.parts.forEach(p => p.engine.set('dlyAmt', 0));
      if (sc.room.revOn) problems.push('the scene\'s reverb still works with every send at 0');
      sc.parts[1].engine.set('reverbMix', 0); setPartSend(1, 'rev', 1, sc);
      if (sc.room.revOn) problems.push('a preset at 0 with its channel at 1 turns the scene\'s reverb on (the send is a product)');
      sc.parts[1].engine.set('reverbMix', 0.2);
      if (!sc.room.revOn) problems.push('the scene\'s reverb does not come back with a send');
      // (4) own space, live
      setPartSend(2, 'rev', 0.7, sc);
      setPartSpace(2, 'own', sc);
      const p2 = sc.parts[2];
      if (p2.space !== 'own' || p2.engine.space !== 'own' || !p2.engine.room.revOn) problems.push('O: the part does not get its own reverb back');
      if (p2.rev !== 0 || p2.alt.rev !== 0.7) problems.push('O: the sends of each space are not kept apart (rev ' + p2.rev + ', kept ' + p2.alt.rev + ')');
      setPartSpace(2, 'scene', sc);
      if (p2.engine.room.revOn || p2.rev !== 0.7) problems.push('back to the scene\'s space: own reverb ' + p2.engine.room.revOn + ', send ' + p2.rev);
      // (6) old scenes
      const j = sceneToJSON(sc);
      const old = { ...j, mix: undefined, parts: j.parts.map(pj => ({ ...pj, space: undefined, alt: undefined, dly: undefined, rev: undefined, state: { ...pj.state, reverbMix: 0.33 } })) };
      applySceneJSON(sc, old);
      if (sc.parts.some(p => p.space !== 'scene' || p.rev !== 1 || p.engine.S.reverbMix !== 0.33)) problems.push('a 2.2.0 scene does not load in the scene\'s space with its presets\' amounts');
      applySceneJSON(sc, { ...j, mix: 2, parts: j.parts.map(pj => ({ ...pj, space: undefined, alt: undefined, rev: 0.25 })) });
      if (sc.parts.some(p => p.space !== 'own' || !p.engine.room.revOn || p.rev !== 0.25)) problems.push('a mix-2 scene (own Rooms) does not load in the own space as it was');
      disposeScene(sc);
      // (2) the product, rendered: 0.4 × 0.5 = 0.2 × 1 — the whole output equal
      const render = async (mix, ch, pan = 0) => {
        const ctx = new OfflineAudioContext(2, Math.ceil(SR * 1.2), SR);
        const s2 = await createScene(ctx, [{ ...wet, dlyAmt: 0, reverbMix: mix }], { n: 1, roomS: { reverbSize: 0.8 } });
        setPartSend(0, 'rev', ch, s2); s2.parts[0].engine.setPan(pan);
        ctx.suspend(0.05).then(() => { s2.parts[0].engine.noteOn('n', NOTE1); ctx.resume(); });
        ctx.suspend(0.25).then(() => { s2.parts[0].engine.noteOff('n'); ctx.resume(); });
        const b = await ctx.startRendering(); disposeScene(s2); return [b.getChannelData(0), b.getChannelData(1)];
      };
      const [A] = await render(0.4, 0.5), [B] = await render(0.2, 1);
      let dmax = 0, tail = 0; for (let i = 0; i < A.length; i++) { dmax = Math.max(dmax, Math.abs(A[i] - B[i])); if (i > SR * 0.6) tail = Math.max(tail, Math.abs(A[i])); }
      if (!(tail > 1e-4)) problems.push('no reverb tail from the scene\'s Reverb (' + dB(tail) + ')');
      if (!(dmax <= tail * 1e-3)) problems.push('preset 0.4 × channel 0.5 ≠ 0.2 × 1 (max difference ' + dmax.toExponential(2) + ')');
      // (5) panned hard left, the scene's reverb answers from the left (the send is taken after the pan)
      const [L, R] = await render(0.4, 1, -1);
      let eL = 0, eR = 0; for (let i = Math.floor(SR * 0.6); i < L.length; i++) { eL += L[i] * L[i]; eR += R[i] * R[i]; }
      if (!(eL > 20 * eR)) problems.push('panned left, the reverb tail is not on the left (L/R ' + (eL / Math.max(1e-20, eR)).toFixed(1) + ')');
      console.log('space: product diff ' + dmax.toExponential(2) + ' · tail ' + dB(tail) + ' · panned L/R ' + (eL / Math.max(1e-20, eR)).toExponential(1));
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + (e.message || e)] }; }
    push(r);
  }

  {
    // On-screen keyboard velocity (mouse): the HEIGHT of the press. (1) The
    // curve: 0.2 at the top, straight up to 85 % of the key length, then 1.
    // (2) Through the real path: a pointerdown at 10 % of a white key → the voice
    // is born with that velocity, the key publishes --vel (its brightness) and the Output
    // display shows it; at the very bottom → 1, as before there was velocity.
    const NAME = 'on-screen keyboard: velocity from the press height (curve · voice · key · display)';
    let r;
    try {
      const problems = [], near = (a, b) => Math.abs(a - b) < 1e-9, tk = getTouch();
      setTouch('linear');                          // the browser's touch curve does not count here
      if (!(near(velFromY(0), 0.2) && near(velFromY(0.425), 0.6) && near(velFromY(0.85), 1) && near(velFromY(1), 1) && near(velFromY(-0.1), 0.2)))
        problems.push('curve: ' + [0, 0.425, 0.85, 1].map(velFromY).map(v => v.toFixed(3)).join(' '));
      const keep = snapshot();
      loadState({});
      const key = document.querySelector('#keyboard .wkey'), midi = +key.dataset.midi, rc = key.getBoundingClientRect();
      const tap = f => {
        const opt = { bubbles: true, pointerId: 77, clientX: rc.left + rc.width / 2, clientY: rc.top + f * rc.height, buttons: 1 };
        key.dispatchEvent(new PointerEvent('pointerdown', opt));
        const v = part().voices.get('m' + midi), res = { vel: v ? v.vel : null, css: key.style.getPropertyValue('--vel'),
          disp: (document.getElementById('dispVal')?.textContent || '').trim() };
        key.dispatchEvent(new PointerEvent('pointerup', { ...opt, buttons: 0 }));
        return res;
      };
      const lo = tap(0.1), hi = tap(0.97), eLo = velFromY(0.1);
      if (!(rc.height > 20)) problems.push('keyboard without height (' + rc.height + ' px)');
      if (!(lo.vel !== null && Math.abs(lo.vel - eLo) < 0.02)) problems.push('top: the voice is born with vel ' + lo.vel + ' (expected ' + eLo.toFixed(2) + ')');
      if (!(hi.vel !== null && Math.abs(hi.vel - 1) < 1e-9)) problems.push('bottom: vel ' + hi.vel + ' (expected 1)');
      if (lo.css !== eLo.toFixed(2)) problems.push('the key does not publish --vel («' + lo.css + '»)');
      if (!lo.disp.includes(eLo.toFixed(2))) problems.push('the Output display does not show the velocity («' + lo.disp + '»)');
      part().allNotesOff();
      loadState(keep); setTouch(tk);
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // The keyboard's CHORD (2026-12-01): one key = a chord of the chosen key, led from the chord before.
    // (1) Pure: thirds over the scale give each degree its own kind of chord (C major: C-E-G, D-F-A, B-D-F) and never
    // a note outside it, pentatonics included; voiceChord always keeps the key, starts with it at the bottom and
    // then moves as little as it can (C-E-G → F = C-F-A → G = B-D-G).
    // (2) Through the real path: with C major on the bar, a pointerdown on a key sounds three voices and lights the
    // chord's keys; a key outside the scale plays its neighbour's chord; letting go leaves nothing sounding or lit;
    // «Harmony» with no scene, and Off, play the key alone.
    const NAME = 'keyboard Chord: one key plays a chord of the key (thirds over the scale · voice leading · real path)';
    let r;
    try {
      const problems = [], same = (a, b) => a.join(' ') === b.join(' '), was = getChord();
      const tri = (root, scale, d) => stackThirds(root, SCALES[scale], d, 3);
      if (!same(tri(0, 'major', 0), [0, 4, 7]) || !same(tri(0, 'major', 1), [2, 5, 9]) || !same(tri(0, 'major', 6), [11, 2, 5]) || !same(tri(9, 'minor', 0), [9, 0, 4]))
        problems.push('thirds: I ' + tri(0, 'major', 0) + ' · ii ' + tri(0, 'major', 1) + ' · vii ' + tri(0, 'major', 6) + ' · A minor i ' + tri(9, 'minor', 0));
      for (const [name, sc] of Object.entries(SCALES)) for (let d = 0; d < sc.length; d++) {
        const t = stackThirds(3, sc, d, 3);
        if (new Set(t).size !== 3 || t.some(pc => !sc.includes((pc - 3 + 12) % 12))) problems.push(name + ' degree ' + (d + 1) + ': ' + t);
      }
      const c1 = voiceChord(60, [0, 4, 7]), c2 = voiceChord(65, [5, 9, 0], c1), c3 = voiceChord(67, [7, 11, 2], c2);
      if (!same(c1, [60, 64, 67]) || !same(c2, [60, 65, 69]) || !same(c3, [59, 62, 67])) problems.push('voice leading: ' + [c1, c2, c3].join(' | '));
      const keep = snapshot(), sel = document.getElementById('chordScale'), root = document.getElementById('chordRoot');
      loadState({});
      const choose = (el, v) => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };
      const tap = midi => {
        const key = document.querySelector('#keyboard [data-midi="' + midi + '"]'), rc = key.getBoundingClientRect();
        const opt = { bubbles: true, pointerId: 78, clientX: rc.left + rc.width / 2, clientY: rc.top + rc.height / 2, buttons: 1 };
        key.dispatchEvent(new PointerEvent('pointerdown', opt));
        const res = { ids: [...part().voices.keys()].filter(k => k.startsWith('m' + midi)).sort().join(' '),
          lit: [...document.querySelectorAll('#keyboard .cn')].map(e => +e.dataset.midi).sort((a, b) => a - b).join(' ') };
        key.dispatchEvent(new PointerEvent('pointerup', { ...opt, buttons: 0 }));
        return res;
      };
      const m = +document.querySelector('#keyboard .wkey').dataset.midi;   // the first key on screen: a C
      choose(sel, 'major'); choose(root, '0');
      const a = tap(m), b = tap(m + 1);
      if (a.ids !== `m${m}c0 m${m}c1 m${m}c2` || a.lit !== [m, m + 4, m + 7].join(' ')) problems.push('C major, the C key: voices «' + a.ids + '», lit «' + a.lit + '»');
      if (b.lit !== a.lit) problems.push('C#, outside the scale, should play the chord of C: lit «' + b.lit + '»');
      if (document.querySelector('#keyboard .cn, #keyboard .on')) problems.push('keys still lit after letting go');
      if (!document.getElementById('kbChord').classList.contains('on') || root.disabled) problems.push('the control is not lit with a scale chosen');
      // Lead: on, F after C keeps the C (C-F-A, the F key in the middle); off, the key is always at the bottom (F-A-C)
      const lead = () => document.querySelector('#leadSw button:not(.active)').click();
      if (!getChord().lead) lead();
      tap(m); const led = tap(m + 5);
      lead(); tap(m); const fixed = tap(m + 5), again = tap(m + 5);
      lead();
      if (led.lit !== [m, m + 5, m + 9].join(' ')) problems.push('Lead on, F after C: lit «' + led.lit + '»');
      if (fixed.lit !== [m + 5, m + 9, m + 12].join(' ') || again.lit !== fixed.lit || !getChord().lead) problems.push('Lead off, F after C: lit «' + fixed.lit + '», again «' + again.lit + '»');
      choose(sel, 'harmony');
      const h = tap(m);
      if (h.ids !== 'm' + m || h.lit || !root.disabled || document.getElementById('kbChord').classList.contains('on')) problems.push('«Harmony» with no scene should play the key alone: voices «' + h.ids + '», lit «' + h.lit + '»');
      choose(sel, 'off');
      const o = tap(m);
      if (o.ids !== 'm' + m || document.getElementById('kbChord').classList.contains('on')) problems.push('off: voices «' + o.ids + '»');
      part().allNotesOff();
      setChord(was); loadState(keep);
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // Undo / redo / compare (Roadmap 7.0 · 1.1 and 1.2), through the real path:
    // (1) a GESTURE (press inside the screen → change → release → quiet) is one
    // step; (2) a change from code without a gesture (the drift) is NOT; (3) undo and
    // redo restore the value and do not cut the sounding note; (4) loading a preset
    // is a step; (5) ● and Compare: toggle saved ↔ edit, and touching something while
    // comparing goes back to the edit; (6) Ctrl+Z undoes and does not play a C.
    const NAME = 'undo · redo · compare (gestures yes, drift no; notes keep going; preset as a step; ● and Compare; Ctrl+Z)';
    let r;
    try {
      const problems = [], keep = snapshot(), wait = ms => new Promise(res => setTimeout(res, ms));
      const lab = CONTROLS.cutoff.el.querySelector('.lab'), lo = PARAMS.cutoff.def;
      const gesture = async fn => {
        lab.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 91, buttons: 1 }));
        fn();
        lab.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 91 }));
        await wait(600);                                               // QUIET_MS closes the gesture
      };
      document.getElementById('resetBtn').click();                     // Reset as an action: saved = neutral
      const d0 = historyDepth().undo;
      await gesture(() => CONTROLS.cutoff.set(1234));
      if (historyDepth().undo !== d0 + 1) problems.push('a gesture does not leave a step (' + (historyDepth().undo - d0) + ')');
      if (!isModified()) problems.push('● does not light up after changing the cutoff');
      CONTROLS.reso.set(5); await wait(600);                           // like the drift: no gesture
      if (historyDepth().undo !== d0 + 1) problems.push('a change without a gesture (the drift) enters the history');
      CONTROLS.reso.set(PARAMS.reso.def);
      const e = part(); e.noteOn('hst', 220, 1);
      undo();
      if (Math.abs(CONTROLS.cutoff.get() - lo) > 1e-6) problems.push('undo does not restore the cutoff (' + CONTROLS.cutoff.get() + ')');
      if (!e.voices.has('hst')) problems.push('undo cuts the sounding note');
      redo();
      if (Math.abs(CONTROLS.cutoff.get() - 1234) > 1e-6) problems.push('redo does not go back to 1234');
      e.noteOff('hst');
      const ids = library.presets().map(it => it.id), d1 = historyDepth().undo;
      loadPresetId(ids.find(id => library.item(id).name !== 'Init'));
      if (historyDepth().undo !== d1 + 1) problems.push('loading a preset is not a step');
      undo();
      if (Math.abs(CONTROLS.cutoff.get() - 1234) > 1e-6) problems.push('undoing the load does not bring back the previous sound');
      document.getElementById('resetBtn').click();
      await gesture(() => CONTROLS.cutoff.set(1234));
      enterCompare();
      if (!isComparing() || Math.abs(CONTROLS.cutoff.get() - lo) > 1e-6) problems.push('Compare does not play the saved version');
      exitCompare();
      if (Math.abs(CONTROLS.cutoff.get() - 1234) > 1e-6) problems.push('leaving Compare does not bring back the edit');
      enterCompare();
      await gesture(() => {});                                         // touch something while comparing
      if (isComparing() || Math.abs(CONTROLS.cutoff.get() - 1234) > 1e-6) problems.push('touching while comparing does not go back to the edit');
      await gesture(() => CONTROLS.cutoff.set(lo));
      if (isModified()) problems.push('● stays lit with everything as saved');
      const before = CONTROLS.cutoff.get();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
      if (Math.abs(CONTROLS.cutoff.get() - before) < 1e-6) problems.push('Ctrl+Z does not undo');
      if ([...e.voices.keys()].some(k => /^m\d+$/.test(k))) problems.push('Ctrl+Z plays a note');
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyZ', key: 'z', ctrlKey: true, bubbles: true }));
      e.allNotesOff();
      loadState(keep);
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }
  {
    // Init is the blank page (2026-11-02): the synth starts on it and Reset goes back to it — the
    // library's Init loaded, marked as the current preset, «saved» (no ●) and ONE undo step; still the
    // neutral but for its envelope (B off, filter open). The parts Parts adds are born with it (enableScene).
    const NAME = 'Init is the start (Reset loads Init: marked, saved, one undo step · B off, filter open)';
    const problems = [], keep = snapshot(), id0 = currentPresetId();
    try {
      const it = initItem();
      if (!it) throw new Error('no Init in the library');
      CONTROLS.cutoff.set(900); CONTROLS.levelB.set(0.5);
      const d0 = historyDepth().undo;
      document.getElementById('resetBtn').click();
      if (Math.abs(CONTROLS.a.get() - it.data.a) > 1e-9 || Math.abs(CONTROLS.r.get() - it.data.r) > 1e-9) problems.push('Reset does not load Init\'s envelope (A ' + CONTROLS.a.get() + ' · R ' + CONTROLS.r.get() + ')');
      if (CONTROLS.levelB.get() !== PARAMS.levelB.def || CONTROLS.cutoff.get() !== PARAMS.cutoff.def || CONTROLS.detuneB.get() !== PARAMS.detuneB.def) problems.push('Init is not the blank page (B ' + CONTROLS.levelB.get() + ' · cutoff ' + CONTROLS.cutoff.get() + ')');
      if (currentPresetId() !== it.id) problems.push('after Reset the current preset is not Init');
      if (isModified()) problems.push('● is lit right after Reset');
      if (historyDepth().undo !== d0 + 1) problems.push('Reset is not one undo step (' + (historyDepth().undo - d0) + ')');
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally { if (id0) loadPresetId(id0); loadState(keep); }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }

  {
    // Keyboard without stuck notes (Roadmap 7.0 · 0.1), through the real path (keyboard
    // and pointer events on the real keyboard): (1) Shift between press and release
    // — with the note filed by e.key, Shift+2 arrived as «"» and the note got stuck —;
    // (2) Ctrl+Z is a shortcut, not a C; (3) a touch CANCELED by the system releases;
    // (4) two fingers on the same key: it sounds until the last one is lifted.
    const NAME = 'keyboard without stuck notes (Shift between press and release · Ctrl+key does not play · canceled touch · two fingers)';
    let r;
    try {
      const problems = [], keep = snapshot();
      loadState({});
      const mv = () => [...part().voices.keys()].filter(k => /^m\d+$/.test(k)).length;
      const key = (type, code, k, mods = {}) => window.dispatchEvent(new KeyboardEvent(type, { code, key: k, bubbles: true, cancelable: true, ...mods }));
      key('keydown', 'Digit2', '2');
      if (mv() !== 1) problems.push('Digit2 does not play (voices ' + mv() + ')');
      key('keyup', 'Digit2', '"', { shiftKey: true });                 // Shift pressed in between: another «letter», the same key
      if (mv()) problems.push('Shift between press and release leaves the note stuck');
      key('keydown', 'KeyZ', 'z', { ctrlKey: true });
      if (mv()) problems.push('Ctrl+Z plays a note');
      key('keyup', 'KeyZ', 'z', { ctrlKey: true });
      const el = document.querySelector('#keyboard .wkey'), rc = el.getBoundingClientRect();
      const ptr = (type, id) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: id, clientX: rc.left + rc.width / 2, clientY: rc.bottom - 4, buttons: type === 'pointerdown' ? 1 : 0 }));
      ptr('pointerdown', 81);
      if (mv() !== 1) problems.push('the pointer does not play');
      ptr('pointercancel', 81);
      if (mv()) problems.push('a canceled touch leaves the note stuck');
      ptr('pointerdown', 82); ptr('pointerdown', 83);
      ptr('pointerup', 82);
      if (mv() !== 1) problems.push('two fingers: lifting the first cuts the second one\'s note');
      ptr('pointerup', 83);
      if (mv()) problems.push('two fingers: after lifting both it keeps sounding');
      part().allNotesOff();
      loadState(keep);
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // Keyboard: (1) the QWERTY has its own octave and reaches the very top. It used to
    // share the view's, which with 6 octaves on screen stops at C3–C9, and the P
    // (two octaves and a third above the Z) stayed at E5. Now the Z goes from C0 to
    // C7 (the I gives C9) and the view scrolls to show it. (2) Glissando: with the
    // button held, moving to another key plays it and releases the previous one; on lifting, nothing
    // sounds. Through the real path: − / + buttons, keyboard and pointer events.
    const NAME = 'keyboard: the QWERTY reaches C9 · glissando with the mouse';
    let r;
    try {
      const problems = [], keep = snapshot();
      loadState({});
      const num = () => document.getElementById('kbOctNum').textContent;
      const btn = d => document.querySelector('#kbOct button[data-kbo="' + d + '"]');
      const on = m => !!document.querySelector('#keyboard [data-midi="' + m + '"].on');
      const zAt = () => +[...document.querySelectorAll('#keyboard .klab')].find(e => e.textContent === 'Z')?.closest('[data-midi]')?.dataset.midi;
      const key = (type, code, k) => window.dispatchEvent(new KeyboardEvent(type, { code, key: k, bubbles: true, cancelable: true }));
      const start = num();
      if (start !== 'C3–E5') problems.push('initial octave: ' + start + ' (expected C3–E5: the Q on middle C)');
      for (let k = 0; k < 10; k++) btn(1).click();
      if (num() !== 'C7–E9') problems.push('at the very top: ' + num());
      if (zAt() !== 96) problems.push('the Z is not on C7 (' + zAt() + ')');
      key('keydown', 'KeyI', 'i');
      if (!part().voices.has('m120') || !on(120)) problems.push('the I does not play C9 (or it is not visible)');
      key('keyup', 'KeyI', 'i');
      for (let k = 0; k < 10; k++) btn(-1).click();
      if (num() !== 'C0–E2' || zAt() !== 12) problems.push('at the very bottom: ' + num() + ', Z on ' + zAt());
      for (let k = 0; k < 10 && num() !== start; k++) btn(1).click();
      // glissando: the first two white keys (on the left: the selftest panel is on the right)
      const [a, b] = document.querySelectorAll('#keyboard .wkey');
      const sc = document.body, sx = sc.scrollLeft, sy = sc.scrollTop;   // with a small window (the runner) the instrument scrolls: make them visible
      if (b.getBoundingClientRect().bottom > innerHeight) b.scrollIntoView({ block: 'end', inline: 'nearest' });
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(), ma = +a.dataset.midi, mb = +b.dataset.midi;
      const y = ra.bottom - 6, kb = document.getElementById('keyboard');
      const ptr = (type, el, x, buttons) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 91, clientX: x, clientY: y, buttons }));
      const hit = document.elementFromPoint(rb.left + rb.width / 2, y);
      if (hit?.closest('[data-midi]') !== b) problems.push('(cannot aim at the second key: at ' + Math.round(rb.left + rb.width / 2) + ',' + Math.round(y) + ' there is ' + (hit ? hit.tagName + '#' + hit.id + '.' + hit.className : 'nothing') + ' · window ' + innerWidth + '×' + innerHeight + ')');
      else {
        ptr('pointerdown', a, ra.left + ra.width / 2, 1);
        const s1 = part().voices.has('m' + ma);
        ptr('pointermove', kb, rb.left + rb.width / 2, 1);
        const s2 = part().voices.has('m' + mb) && !on(ma) && on(mb);
        ptr('pointermove', kb, ra.left + ra.width / 2, 0);            // no button: passing over does not play
        const s3 = on(mb) && !on(ma);
        ptr('pointerup', kb, rb.left + rb.width / 2, 0);
        const s4 = !on(ma) && !on(mb);
        if (!s1) problems.push('pressing does not play');
        if (!s2) problems.push('dragging to the next key does not play it (or does not release the first)');
        if (!s3) problems.push('with no button held, passing over changes the note');
        if (!s4) problems.push('after lifting a key stays lit');
      }
      sc.scrollLeft = sx; sc.scrollTop = sy;
      part().allNotesOff();
      loadState(keep);
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // Quick preset selector (ui/presetPicker.js), through the real path (clicks and
    // keys): it opens with the search box focused; search ignores accents and case;
    // a category leaves only its own and the counters say how many match in
    // each one; ↓ loads the next of the filtered list; Enter closes; after a click on the
    // list (the focus leaves the search box) the keyboard plays and Esc closes WITHOUT panic; and
    // «Browse all» takes you to the Presets screen with the same search. The button shows
    // «Section · Preset», and both search boxes have an × that shows while there is text and clears it.
    const NAME = 'preset selector (accent-insensitive search · categories · ↓ loads · Esc without panic · Browse all · «Section · Preset» · × clears)';
    let r;
    try {
      const problems = [], keep = snapshot(), id0 = currentPresetId(), scr0 = currentScreen();
      const $ = id => document.getElementById(id);
      const pop = $('presetPop'), search = $('ppSearch');
      const type = t => { search.value = t; search.dispatchEvent(new Event('input')); };
      const ids = () => [...document.querySelectorAll('#ppList .pp-item')].map(e => e.dataset.id);
      const mv = () => [...part().voices.keys()].filter(k => /^m\d+$/.test(k)).length;
      $('presetPick').click();
      if (pop.hidden || document.activeElement !== search) problems.push('it does not open with the search box focused');
      // a preset searched in upper case (and without accents, if any has them; the factory no longer does)
      const accented = library.presets().find(it => /[áéíóúñ]/i.test(it.name)) || library.presets().find(it => it.name.length > 8);
      if (accented) {
        const plain = accented.name.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
        type(plain);
        if (!ids().includes(accented.id)) problems.push('«' + plain + '» does not find «' + accented.name + '»');
        type('');
      }
      // category: only its own, and its counter = what is visible
      const catEls = [...document.querySelectorAll('#ppCats .pp-cat')];
      const sec = library.sections().find(x => library.items(x.id).filter(it => it.type === 'preset').length > 3);
      const catEl = catEls.find(c => c.querySelector('.pp-cname').textContent === sec.name);
      if (catEls[0]?.querySelector('.pp-cname').textContent !== 'All' || +catEls[0].querySelector('.pp-cn').textContent !== library.presets().length)
        problems.push('«All» does not count the whole library');
      if (!catEl) problems.push('the category «' + sec.name + '» is missing');
      else {
        catEl.click();
        const v = ids();
        if (!v.length || v.some(id => library.item(id).section !== sec.id)) problems.push('«' + sec.name + '» shows presets from other sections');
        const cnt = +document.querySelector('#ppCats .pp-cat.on .pp-cn')?.textContent;
        if (cnt !== v.length) problems.push('counter ' + cnt + ' ≠ ' + v.length + ' visible');
        // click loads; ↓ from there loads the next one
        document.querySelector('#ppList .pp-item').click();
        if (currentPresetId() !== v[0]) problems.push('click does not load');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true, cancelable: true }));
        if (currentPresetId() !== v[1]) problems.push('↓ does not load the next one');
        // the focus is no longer on the search box: the keyboard plays and Esc closes without cutting the note
        if (document.activeElement === search) search.blur();   // (in the browser the real click does it)
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', key: 'z', bubbles: true, cancelable: true }));
        const playing = part().voices.size;   // all held voices: the loaded preset may be mono (its voice is «mono», not «m1»)
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true }));
        if (!playing) problems.push('outside the search box the keyboard does not play');
        if (!pop.hidden) problems.push('Esc does not close');
        if (playing && part().voices.size !== playing) problems.push('Esc with the selector open triggers panic');
        window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyZ', key: 'z', bubbles: true }));
        // reopen: it remembers the category; Enter closes
        $('presetPick').click();
        if (!document.querySelector('#ppCats .pp-cat.on .pp-cname')?.textContent.startsWith(sec.name)) problems.push('it does not remember the category');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
        if (!pop.hidden) problems.push('Enter does not close');
      }
      // the button: «Section · Preset»
      { const cur = currentPreset(), nm = $('presetPickName').textContent, secName = cur && library.section(cur.section)?.name;
        if (!cur || !nm.includes(cur.name) || (secName && !nm.startsWith(secName + ' · '))) problems.push('the button does not show «Section · Preset»: «' + nm + '»'); }
      // the ×: shows while there is text, clears, the list is back to everything
      $('presetPick').click(); document.querySelector('#ppCats .pp-cat').click();
      type('pad');
      const xBtn = search.parentElement.querySelector('.srch-x');
      if (!xBtn || getComputedStyle(xBtn).display === 'none') problems.push('the × does not show while there is text');
      else {
        xBtn.click();
        if (search.value !== '' || ids().length !== library.presets().length || getComputedStyle(xBtn).display !== 'none') problems.push('the × does not clear the search («' + search.value + '», ' + ids().length + ' shown)');
      }
      // Browse all: to the Presets screen with the search
      type('pad');
      $('ppAll').click();
      if (currentScreen() !== 'presets') problems.push('«Browse all» does not go to Presets');
      if ($('libSearch').value !== 'pad') problems.push('the search does not travel («' + $('libSearch').value + '»)');
      if (!pop.hidden) problems.push('«Browse all» does not close the selector');
      const lx = $('libSearch').parentElement.querySelector('.srch-x');
      if (!lx || getComputedStyle(lx).display === 'none') problems.push('the Presets screen × does not show while there is text');
      else { lx.click(); if ($('libSearch').value !== '') problems.push('the Presets screen × does not clear'); }
      $('libSearch').value = ''; $('libSearch').dispatchEvent(new Event('input'));
      showScreen(scr0);
      part().allNotesOff();
      if (id0) loadPresetId(id0);
      loadState(keep);
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // Save / Save as (2026-10-27): Save is enabled only with a preset loaded AND changed, and
    // updates that preset (a factory one becomes «modified»); Save as needs a name in the
    // field and makes a new preset in «★ Mine», the current one from then on. The field lives in a
    // popover (2026-11-01): its button opens it with the current name, Esc closes it, saving too.
    body.appendChild(el('st-cat', 'Save bar'));
    const NAME = 'Save / Save as (Save only when loaded and changed, updates it · Save as in a popover, needs a name, goes to «★ Mine»)';
    const problems = [], frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const hadMine = !!library.sectionByName(SEC_MINE);
    let r, warm = null, made = null;
    try {
      const g = id => document.getElementById(id), save = g('saveBtn'), saveAs = g('saveAsBtn'), inp = g('presetName'), keep = snapshot(), id0 = currentPresetId();
      const pop = g('saveAsPop'), go = g('saveAsGo');
      if (!pop || !go) throw new Error('no Save-as popover (#saveAsPop / #saveAsGo)');
      warm = library.presets().find(it => it.name === 'Warm Pad' && library.kind(it) === 'factory');
      if (!warm) throw new Error('no pristine Warm Pad to test with');
      loadPresetId(warm.id); await frames();
      if (!save.disabled) problems.push('Save enabled right after loading');
      record('selftest change', () => CONTROLS.cutoff.set(777)); await frames();
      if (save.disabled) problems.push('Save disabled after a change');
      const n0 = library.items().length;
      saveAs.click();                                              // opens the popover, saves nothing
      if (pop.hidden) problems.push('the Save-as button does not open its popover');
      if (inp.value !== 'Warm Pad') problems.push('the popover does not start with the current name («' + inp.value + '»)');
      if (library.items().length !== n0) problems.push('opening Save as saved something');
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      if (!pop.hidden) problems.push('Esc does not close the Save-as popover');
      saveAs.click(); inp.value = ''; go.click();
      if (library.items().length !== n0 || currentPresetId() !== warm.id) problems.push('Save as without a name did something');
      saveAs.click();                                              // closes it again (the button toggles)
      if (!pop.hidden) problems.push('the Save-as button does not close its popover');
      save.click(); await frames();
      if (library.item(warm.id).data.cutoff !== 777) problems.push('Save did not update the loaded preset');
      if (library.kind(library.item(warm.id)) !== 'modified') problems.push('the saved factory preset is not «modified»');
      if (!save.disabled) problems.push('Save still enabled right after saving');
      saveAs.click(); inp.value = 'Selftest save as';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await frames();   // Enter in the field saves
      if (!pop.hidden) problems.push('the popover stays open after saving');
      made = currentPreset();
      if (!made || made.name !== 'Selftest save as' || library.section(made.section)?.name !== SEC_MINE || made.data.cutoff !== 777) problems.push('Save as did not make the new preset in «★ Mine» (current: ' + (made && made.name) + ')');
      if (library.item(warm.id).name !== 'Warm Pad') problems.push('Save as touched the loaded preset');
      if (id0) { loadPresetId(id0); } loadState(keep);
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    // leave the library as it was: the factory values back, the new preset gone, «★ Mine» gone if it did not exist
    if (warm) library.resetToFactory(warm.id);
    if (made) library.remove(made.id);
    if (!hadMine) { const s = library.sectionByName(SEC_MINE); if (s && !library.items(s.id).length) library.deleteSection(s.id); }
    push(r);
  }

  {
    // Keyboard ↔ parts (caught by the user, 2026-10-01: «I switch parts
    // while playing and the audio gets corrupted»): the keyboard's note-off went to the
    // CURRENT part, not to the one that received the note-on → stuck note in the other
    // part (a voice taken forever; in mono, the player slid in
    // legato over it). (1) NoteRouter: the off reaches the engine that sounded even if
    // the «current» one is another; (2) Layer: on in several, off in the same ones; (3) a
    // foreign id does not stop the latched Seq; (4) nor re-glides someone else's mono voice.
    // No render: the voices of each engine are inspected (offline, no tail timers).
    const NAME = 'keyboard ↔ parts (note-off to the part that sounded · Layer · foreign ids: latched Seq carries on, mono does not slide)';
    let r;
    try {
      const problems = [];
      const ctx = new OfflineAudioContext(2, SR, SR);
      const sc = await createScene(ctx, [{}, {}, { seqOn: 'on', seqLatch: 'on' }, { mode: 'mono', glide: 0.3 }]);
      const [A, B, C, D] = sc.parts.map(p => p.engine);
      const router = new NoteRouter();
      // (1) note-on in A, «part switch» to B, note-off: A releases, B does not even notice
      router.on('m60', [A], NOTE1);
      if (!A.voices.has('m60')) problems.push('the note does not reach part A');
      router.off('m60', [B]);
      if (A.voices.has('m60') || A.tails.size !== 1) problems.push('the note-off does not reach the part that sounded (A is still held)');
      if (B.voices.size || B.tails.size) problems.push('the note-off plays on the current part instead of the one that sounded');
      // (2) Layer: on in A and B, off in the same ones even if the «current» one is C
      router.on('m62', [A, B], NOTE1);
      router.off('m62', [C]);
      if (A.voices.has('m62') || B.voices.has('m62') || C.voices.size) problems.push('Layer: the note-off does not go back to the same parts');
      // (3) latched Seq: releasing the root leaves the phrase latched; a foreign id does not stop it
      C.noteOn('k', NOTE1); C.noteOff('k');
      if (!C.seq.latched) problems.push('Seq: the latch does not hold the phrase when the root is released');
      C.noteOff('ajeno');
      if (!C.seq.latched || !C.seq.timer) problems.push('Seq: a foreign note-off stops the latched phrase');
      C.allNotesOff();
      if (C.seq.latched || C.seq.timer) problems.push('Seq: allNotesOff does not clear the latch');
      // (4) mono: a foreign id neither re-glides the voice (glideTo) nor releases it
      D.noteOn('p', NOTE1); D.noteOn('q', NOTE2);
      let glides = 0; const v = D.monoVoice; const g0 = v.glideTo.bind(v); v.glideTo = (...a) => { glides++; g0(...a); };
      D.noteOff('ajeno');
      if (glides || D.monoVoice !== v || D.heldStack.length !== 2) problems.push('mono: a foreign note-off re-glides or releases the voice');
      D.noteOff('q');
      if (glides !== 1 || D.heldStack.length !== 1) problems.push('mono: releasing the upper one does not go back to the lower one');
      D.allNotesOff();
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Key zones (2026-11-22): with keyMode 'zones' a key goes to every part whose zone holds it. (1) a scene is born
    // on «part» and split at middle C — part 1 below, part 2 from it up, 3 and 4 with no keys; (2) on «part» the keys
    // go to the edited part, whatever the zones; (3) on «zones», to the zone's part — the split point belongs to the
    // upper one; (4) two zones that overlap are a layer there; (5) a muted part and a part with its zone off get
    // nothing, and a note no zone holds goes nowhere; (6) a zone is cleaned: whole notes in 0..127, lo ≤ hi; (7) a note
    // is released where it sounded even if its zone moved meanwhile (NoteRouter); (8) mode and zones travel in the
    // scene's JSON, and a scene from before the zones comes back on «part» with the split it is born with.
    const NAME = 'key zones (a scene is born split at C4 · «part»: the edited part · «zones»: the zone\'s part · overlap = layer · muted / no zone / outside: nothing · zones cleaned · the off goes where the on went · saved with the scene)';
    let r;
    try {
      const problems = [];
      const ctx = new OfflineAudioContext(2, SR, SR);
      const sc = await createScene(ctx, [{}, {}, {}, {}]);
      const [A, B, C] = sc.parts.map(p => p.engine);
      const to = m => keyTargets(m, sc), is = (m, list) => { const t = to(m); return t.length === list.length && list.every(e => t.includes(e)); };
      const z = sc.parts.map(p => p.zone);
      if (keyMode(sc) !== 'part') problems.push('a scene is born with the keys on «' + keyMode(sc) + '» (expected «part»)');
      if (!(z[0].on && z[0].lo === 0 && z[0].hi === 59 && z[1].on && z[1].lo === 60 && z[1].hi === NOTE_MAX && !z[2].on && !z[3].on)) problems.push('a scene is not born split at C4 with parts 3 and 4 off: ' + JSON.stringify(z));
      sc.sel = 2;
      if (!is(48, [C]) || !is(72, [C])) problems.push('on «part» the keys do not go to the edited part');
      setKeyMode('zones', sc);
      if (!is(48, [A]) || !is(59, [A]) || !is(60, [B]) || !is(100, [B])) problems.push('on «zones» the keys do not go to their zone\'s part (the split point belongs to the upper one)');
      setPartZone(1, { lo: 55 }, sc);
      if (!is(54, [A]) || !is(55, [A, B]) || !is(59, [A, B]) || !is(60, [B])) problems.push('two zones that overlap do not layer exactly there');
      sc.parts[0].mute = true;
      if (!is(57, [B]) || !is(40, [])) problems.push('a muted part still gets its zone\'s keys');
      sc.parts[0].mute = false;
      setPartZone(1, { on: false }, sc);
      if (!is(57, [A]) || !is(72, [])) problems.push('a part with its zone off still gets keys, or a note no zone holds goes somewhere');
      setPartZone(1, { on: true, lo: 200, hi: -5 }, sc);
      const zc = sc.parts[1].zone;
      if (zc.lo !== 0 || zc.hi !== NOTE_MAX) problems.push('a zone out of range is not cleaned: ' + JSON.stringify(zc));
      setPartZone(1, { lo: 70.4, hi: 62 }, sc);
      if (sc.parts[1].zone.lo !== 62 || sc.parts[1].zone.hi !== 70) problems.push('a zone with lo > hi is not put in order: ' + JSON.stringify(sc.parts[1].zone));
      setPartZone(1, { lo: 60, hi: NOTE_MAX }, sc);
      // the off goes where the on went, even if the zone moved under the held key
      const router = new NoteRouter();
      router.on('m48', to(48), NOTE1);
      setPartZone(0, { lo: 50 }, sc);                 // 48 is in nobody's zone now
      router.off('m48', to(48));
      if (!A.voices.size && A.tails.size !== 1) problems.push('the note did not sound in its zone\'s part');
      if (A.voices.has('m48')) problems.push('a key held while its zone moved stays stuck');
      if (B.voices.size || B.tails.size || C.voices.size) problems.push('a zone key leaked into another part');
      router.on('x', to(20), NOTE1);                  // outside every zone: silent
      if ([A, B, C].some(e => e.voices.has('x'))) problems.push('a note no zone holds sounds');
      router.off('x', []);
      setPartZone(0, { lo: 0 }, sc);
      // saved with the scene
      setPartZone(2, { on: true, lo: 36, hi: 47 }, sc);
      const j = JSON.parse(JSON.stringify(sceneToJSON(sc)));
      const sc2 = await createScene(new OfflineAudioContext(2, SR, SR), [{}, {}, {}, {}]);
      applySceneJSON(sc2, j);
      if (keyMode(sc2) !== 'zones' || JSON.stringify(sc2.parts.map(p => p.zone)) !== JSON.stringify(sc.parts.map(p => p.zone))) problems.push('mode and zones do not come back from the scene\'s JSON: ' + keyMode(sc2) + ' ' + JSON.stringify(sc2.parts.map(p => p.zone)));
      delete j.keyMode; j.parts.forEach(p => { delete p.zone; });
      applySceneJSON(sc2, j);
      if (keyMode(sc2) !== 'part' || JSON.stringify(sc2.parts.map(p => p.zone)) !== JSON.stringify(sc2.parts.map((_, i) => zoneDef(i)))) problems.push('a scene from before the zones does not come back on «part», split at C4');
      for (const e of [A, B, C]) e.allNotesOff();
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }
  // A SCENE HAS THE PARTS IT HAS (1..MAX_PARTS): born with DEF_PARTS, parts added and removed live, each with
  // its player; a part is its place, so removing one renumbers the rest; a file brings its own number.
  {
    const NAME = 'parts added and removed (born with ' + DEF_PARTS + ', 1 to ' + MAX_PARTS + ' · a new part has its player and the room\'s tempo · the cap holds against quick adds · removing renumbers parts and players, follows the edited part and frees the engine · never the last one · the keys held by a removed part are let go · a scene file brings its own number of parts · it still sounds)';
    let r;
    try {
      const problems = [];
      const off = () => new OfflineAudioContext(2, SR, SR);
      const count = async n => (await createScene(off(), [], n === undefined ? {} : { n })).parts.length;
      const born = [await count(), await count(1), await count(99)];
      if (born[0] !== DEF_PARTS || born[1] !== 1 || born[2] !== MAX_PARTS) problems.push('born with ' + born.join(' / ') + ' parts (expected ' + DEF_PARTS + ' / 1 / ' + MAX_PARTS + ')');
      // adding
      const ctx = off(), sc = await createScene(ctx, [{}, {}], { n: 2, roomS: { bpm: 97 } });
      const p3 = await addPart({ cutoff: 777 }, sc), pl = sc.conductor.players;
      if (!p3 || sc.parts.length !== 3 || sc.parts[2] !== p3 || p3.i !== 2) problems.push('addPart does not seat the new part at the end');
      else {
        if (pl.length !== 3 || pl[2].part !== p3 || pl[2].i !== 2 || pl[2].cfg.mode !== 'off') problems.push('the new part has no player of its own (off, in its place)');
        if (p3.engine.S.cutoff !== 777 || p3.engine.bpm !== 97 || p3.engine.bus !== sc.room || p3.engine.room === sc.room || !p3.engine.room.insert || !sc.room.engines.includes(p3.engine)) problems.push('the new part is not born with its state, its own Room as an insert, the scene\'s mixer and its tempo');
        if (p3.zone.on) problems.push('the new part is born with a key zone');
        if (typeof p3.engine.harmony !== 'function' || p3.engine.harmony() !== sc.conductor.harmony) problems.push('the new part does not see the scene\'s harmony');
      }
      const many = await Promise.all(Array.from({ length: MAX_PARTS + 2 }, () => addPart({}, sc)));
      if (sc.parts.length !== MAX_PARTS || many.filter(Boolean).length !== MAX_PARTS - 3 || pl.length !== MAX_PARTS) problems.push('the cap does not hold against quick adds: ' + sc.parts.length + ' parts, ' + pl.length + ' players');
      if ((await addPart({}, sc)) !== null) problems.push('a full scene takes one more part');
      // removing
      sc.parts.forEach((p, i) => { p.label = 'p' + i; });
      const gone = sc.parts[1].engine, kept = sc.parts.map(p => p.engine);
      sc.sel = 3; const edited = sc.parts[3];
      gone.noteOn('x', 220, 1);
      if (!removePart(1, sc)) problems.push('removePart refuses a part that is there');
      const labels = sc.parts.map(p => p.label).join(' ');
      if (labels !== ['p0', ...Array.from({ length: MAX_PARTS - 2 }, (_, k) => 'p' + (k + 2))].join(' ')) problems.push('after removing part 2 the order is «' + labels + '»');
      if (!sc.parts.every((p, i) => p.i === i && p.name === 'Part ' + (i + 1) && pl[i] && pl[i].part === p && pl[i].i === i) || pl.length !== sc.parts.length) problems.push('parts and players are not renumbered together');
      if (sc.parts[sc.sel] !== edited) problems.push('the edited part does not follow its part (sel ' + sc.sel + ')');
      if (gone.ready || sc.room.engines.includes(gone) || gone.budget.has(gone)) problems.push('the removed part\'s engine is not freed (room / CPU budget)');
      if (!kept.filter(e => e !== gone).every(e => e.ready)) problems.push('removing a part tears down another one');
      sc.sel = sc.parts.length - 1; removePart(sc.sel, sc);
      if (sc.sel !== sc.parts.length - 1) problems.push('removing the edited part (the last) leaves sel at ' + sc.sel + ' of ' + sc.parts.length);
      if (removePart(99, sc)) problems.push('removePart takes a part that is not there');
      // the keys a removed part was holding
      const log = [], stub = n => ({ ready: true, noteOn() {}, noteOff(id) { log.push(n + id); } });
      const ro = new NoteRouter(), sa = stub('a'), sb = stub('b');
      ro.on('k', [sa, sb], 220); ro.drop(sa); ro.off('k');
      if (log.join(' ') !== 'bk') problems.push('the router still releases a key in a removed part: «' + log.join(' ') + '»');
      // a file brings its own number of parts
      sc.parts[2].pan = -0.4; sc.conductor.players[5].cfg.mode = 'pulse';
      const j = JSON.parse(JSON.stringify(sceneToJSON(sc))), n = sc.parts.length;
      const sc2 = await createScene(off(), []);
      if (scenePartCount(j) !== n) problems.push('scenePartCount: ' + scenePartCount(j) + ' (expected ' + n + ')');
      await resizeScene(scenePartCount(j), {}, sc2); applySceneJSON(sc2, j);
      const j2 = JSON.parse(JSON.stringify(sceneToJSON(sc2))); delete j.date; delete j2.date;
      if (sc2.parts.length !== n || JSON.stringify(j2) !== JSON.stringify(j)) problems.push('a scene of ' + n + ' parts does not come back the same from its file (' + sc2.parts.length + ' parts)');
      const j4 = JSON.parse(JSON.stringify(sceneToJSON(await createScene(off(), []))));
      await resizeScene(scenePartCount(j4), {}, sc2);
      if (sc2.parts.length !== DEF_PARTS || sc2.conductor.players.length !== DEF_PARTS) problems.push('a scene of ' + DEF_PARTS + ' loaded over one of ' + n + ' leaves ' + sc2.parts.length + ' parts');
      if (scenePartCount({ format: 'nope', parts: [{}] }) !== null || scenePartCount(null) !== null) problems.push('scenePartCount counts the parts of a file that is not a scene');
      if (scenePartCount({ ...j4, parts: Array.from({ length: MAX_PARTS + 4 }, () => j4.parts[0]) }) !== MAX_PARTS) problems.push('a file with more parts than the cap is not held to it');
      // never the last one
      await resizeScene(1, {}, sc2);
      if (sc2.parts.length !== 1 || removePart(0, sc2) || sc2.parts.length !== 1) problems.push('the last part can be removed');
      // …and it still sounds: a part added and one left after a removal, rendered
      const c3 = new OfflineAudioContext(2, Math.round(SR * 0.3), SR), s3 = await createScene(c3, [{}, {}], { n: 2 });
      const added = await addPart({}, s3); removePart(0, s3);
      added.engine.noteOn('n', 330, 1);
      const peak = (() => { let m = 0; return b => { for (const v of b.getChannelData(0)) m = Math.max(m, Math.abs(v)); return m; }; })()(await c3.startRendering());
      if (!(peak > 0.01) || !Number.isFinite(peak)) problems.push('an added part does not sound after removing another (peak ' + peak + ')');
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }
  // …and in the Part Mixer: «+ Part» and the × of a strip, live
  {
    const NAME = 'Part Mixer: + Part and × (a part added is born at the end and the rack goes to it · strips and the header\'s selector follow · compact strips past four, in the same module · the scene fills at ' + MAX_PARTS + ' and + Part says so · removing a part keeps the rack on the one it was editing)';
    let r;
    try {
      const problems = [], $ = id => document.getElementById(id), wait = ms => new Promise(res => setTimeout(res, ms));
      const isOn = () => document.body.classList.contains('parts'), wasOn = isOn(), before = currentScreen();
      const until = async f => { for (let i = 0; i < 80 && !f(); i++) await wait(100); return !!f(); };
      showScreen('sequencing');
      if (!wasOn) { $('partsBtn').click(); await until(isOn); }
      const sc = getScene(), n0 = sc.parts.length, host = $('mixStrips');
      const strips = () => host.querySelectorAll('.strip:not(.room)').length, sels = () => document.querySelectorAll('#partSel button').length;
      const mixer = $('mixer'), inside = (a, b) => { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return x.left >= y.left - 1 && x.right <= y.right + 1 && x.top >= y.top - 1 && x.bottom <= y.bottom + 1; };
      // (the × badge sits on the strip's corner on purpose: what must stay inside is the name, K · M and the knobs)
      const cut = () => mixer.scrollHeight > mixer.clientHeight + 1 || host.scrollWidth > host.clientWidth + 1 || [...host.querySelectorAll('.strip')].some(s => [...s.querySelectorAll('.shead > *, .ctl')].some(c => c.offsetParent && !inside(c, s)));
      const h0 = $('mixer').offsetHeight;
      if (strips() !== n0 || sels() !== n0 || host.classList.contains('compact')) problems.push('a scene of ' + n0 + ': ' + strips() + ' strips, ' + sels() + ' selector buttons' + (host.classList.contains('compact') ? ', compact' : ''));
      if ($('partAdd').getAttribute('aria-disabled') !== 'false') problems.push('+ Part is dimmed in a scene with room');
      $('partAdd').click();
      if (!(await until(() => sc.parts.length === n0 + 1 && strips() === n0 + 1))) problems.push('+ Part does not add a part and its strip (' + sc.parts.length + ' parts, ' + strips() + ' strips)');
      else {
        if (sels() !== n0 + 1) problems.push('the header\'s selector has ' + sels() + ' buttons for ' + (n0 + 1) + ' parts');
        if (sc.sel !== n0 || part() !== sc.parts[n0].engine || !document.querySelector('#partSel button[data-p="' + n0 + '"]').classList.contains('active')) problems.push('the rack does not go to the new part (sel ' + sc.sel + ')');
        if (host.classList.contains('dense')) problems.push('five parts: the strips are already dense (that is for more than 16)');
        if (h0 && ($('mixer').offsetHeight !== h0 || cut())) problems.push('five parts: the module grows or a strip is cut (' + $('mixer').offsetHeight + ' px, was ' + h0 + ')');
        // removing part 2: the edited one (the last) follows, the kept ones keep their order
        sc.parts[2].label = 'keep';
        document.querySelector('#partSel button[data-p="1"] .pdel').click();
        if (!(await until(() => sc.parts.length === n0 && strips() === n0))) problems.push('× does not remove the part and its strip');
        else {
          if (sc.parts[1].label !== 'keep' || !host.querySelector('.strip[data-i="1"] .pname').textContent.includes('keep')) problems.push('after removing part 2, part 3 is not the new part 2 in its strip');
          if (sc.sel !== n0 - 1 || part() !== sc.parts[sc.sel].engine || !host.querySelector('.strip[data-i="' + sc.sel + '"]').classList.contains('cur')) problems.push('the rack does not stay on the part it was editing (sel ' + sc.sel + ')');
          if (sels() !== n0 || host.classList.contains('compact')) problems.push('back at ' + n0 + ' parts: ' + sels() + ' selector buttons' + (host.classList.contains('compact') ? ', still compact' : ''));
          sc.parts[1].label = '';
        }
        // up to the ceiling
        for (let k = sc.parts.length; k < MAX_PARTS; k++) { $('partAdd').click(); if (!(await until(() => sc.parts.length === k + 1 && strips() === k + 1))) break; }
        $('partAdd').click(); await wait(400);
        if (sc.parts.length !== MAX_PARTS || strips() !== MAX_PARTS) problems.push('the scene does not fill at ' + MAX_PARTS + ' (' + sc.parts.length + ' parts)');
        if ($('partAdd').getAttribute('aria-disabled') !== 'true') problems.push('+ Part is not dimmed in a full scene');
        if (h0 && ($('mixer').offsetHeight !== h0 || cut())) problems.push(MAX_PARTS + ' parts: the module grows or a strip is cut (' + $('mixer').offsetHeight + ' px, was ' + h0 + ')');
        while (sc.parts.length > n0) { const k = sc.parts.length; document.querySelector('#partSel button[data-p="' + (k - 1) + '"] .pdel').click(); if (!(await until(() => sc.parts.length === k - 1 && strips() === k - 1))) break; }
        if (sc.parts.length !== n0) problems.push('the added parts cannot be removed again (' + sc.parts.length + ' left)');
      }
      if (!wasOn && isOn()) { $('partsBtn').click(); await until(() => !isOn()); }
      if ($('partAdd').getAttribute('aria-disabled') !== 'true') problems.push('+ Part is not dimmed with Parts off');
      showScreen(before);
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }
  // AHEAD: a player's notes start early so that a slow attack lands on the beat (engine/Player.js)
  {
    const NAME = 'player Ahead (the notes sound that many ms before their place · the first one stays on beat 0 · the events keep their place in time · Auto follows the Amp Env\'s attack, capped at ' + AHEAD_MAX + ' ms · not with the part\'s Arp on · saved with the scene, old scenes at 0)';
    let r;
    try {
      const problems = [], BPM = 120, beat = 60 / BPM;
      const dry = { a: 0.001, d: 0.04, s: 0, r: 0.02, reverbMix: 0, dlyAmt: 0, chAmt: 0 };   // a tick: silent well before the next beat
      // the second hit of a pulse on the quarters: where does it SOUND?
      const run = async ahead => {
        const ctx = new OfflineAudioContext(2, Math.round(SR * 1.5), SR), sc = await createScene(ctx, [dry], { n: 1, roomS: { bpm: BPM } });
        const pl = sc.conductor.players[0]; pl.setMode('pulse'); Object.assign(pl.cfg, { k: 4, n: 16, prob: 1, gate: 0.3, ahead }); pl.log = [];
        sc.conductor.scheduleAll(1.5, 0);
        const d = (await ctx.startRendering()).getChannelData(0);
        const onset = (from, to) => { for (let i = Math.round(from * SR); i < to * SR; i++) if (Math.abs(d[i]) > 0.01) return i / SR; return -1; };
        return { first: onset(0, 0.2), second: onset(0.25, 0.75), ons: pl.log.filter(e => e[1] === 'on').map(e => e[0]) };
      };
      const A = await run(0), B = await run(100);
      if (A.second < 0 || B.second < 0) problems.push('the pulse is not heard (onsets ' + A.second + ' / ' + B.second + ')');
      else {
        const early = (A.second - B.second) * 1000;
        if (Math.abs(early - 100) > 2) problems.push('Ahead 100 ms: the second hit sounds ' + early.toFixed(1) + ' ms early (at ' + B.second.toFixed(4) + ' s, was ' + A.second.toFixed(4) + ')');
        if (Math.abs(A.second - beat) > 0.03) problems.push('with Ahead 0 the second hit is not on its beat (' + A.second.toFixed(4) + ' s)');
        if (Math.abs(A.first - B.first) > 0.001) problems.push('the first hit moves with Ahead (' + B.first.toFixed(4) + ' s, was ' + A.first.toFixed(4) + '): nothing starts before beat 0');
        if (A.ons.join() !== B.ons.join()) problems.push('Ahead moves the events\' place in time: ' + B.ons.slice(0, 4).join(' ') + ' (was ' + A.ons.slice(0, 4).join(' ') + ')');
      }
      // Auto, the cap, the Arp
      const sc = await createScene(new OfflineAudioContext(2, 128, SR), [{ a: 0.22, envCurve: 0 }], { n: 1 }), pl = sc.conductor.players[0], S = sc.parts[0].engine.S;
      pl.setMode('chord');
      if (pl.aheadMs() !== 0 || pl.aheadBeats() !== 0) problems.push('a player is born ahead (' + pl.aheadMs() + ' ms)');
      pl.cfg.ahead = 999; if (pl.aheadMs() !== AHEAD_MAX) problems.push('Ahead is not capped: ' + pl.aheadMs() + ' ms');
      pl.cfg.ahead = 40; pl.cfg.aheadAuto = 1;
      const a1 = pl.aheadMs(); S.envCurve = 1; const a2 = pl.aheadMs(); S.a = 5; const a3 = pl.aheadMs(); S.a = 0.001; const a4 = pl.aheadMs();
      if (a1 !== autoAhead({ a: 0.22, envCurve: 0 }) || !(a1 > 100 && a1 < 140) || !(a2 > 30 && a2 < 60) || a3 !== AHEAD_MAX || a4 > 1) problems.push('Auto does not follow the attack: ' + [a1, a2, a3, a4].join(' / ') + ' ms (attack 0.22 straight / 0.22 RC / 5 s / 1 ms)');
      S.a = 0.22; S.envCurve = 0;
      if (!(Math.abs(pl.aheadBeats() - a1 / 1000 / (60 / sc.S.bpm)) < 1e-9)) problems.push('aheadBeats is not the Ahead at the room\'s tempo');
      S.arpMode = 'up'; if (pl.aheadBeats() !== 0) problems.push('with the part\'s Arp on the player is still scheduled ahead');
      S.arpMode = 'off'; pl.setMode('off'); if (pl.aheadBeats() !== 0) problems.push('a player that is Off is scheduled ahead');
      // the scene
      pl.cfg.aheadAuto = 0; pl.cfg.ahead = 120;
      const j = JSON.parse(JSON.stringify(sceneToJSON(sc))), sc2 = await createScene(new OfflineAudioContext(2, 128, SR), [], { n: 1 });
      applySceneJSON(sc2, j);
      if (sc2.conductor.players[0].cfg.ahead !== 120) problems.push('Ahead does not come back from the scene\'s JSON');
      delete j.conductor.players[0].ahead; delete j.conductor.players[0].aheadAuto; applySceneJSON(sc2, j);
      if (sc2.conductor.players[0].aheadMs() !== 0) problems.push('a scene from before Ahead does not load at 0');
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Harmony + players (Roadmap 4.0 · C2): (1) harmony — quantization to the
    // scale (ties go down), chords stacked in thirds on the scale, a deterministic
    // walk through functions with the seed (and different with another); (2)
    // Euclidean — E(3,8) is the tresillo and E(k,n) has k hits in any
    // rotation; (3) offline scene with 4 players (pulse, melody, chord,
    // root) over 4 parts, 2 bars at 120: ALL the emitted notes are
    // in the scale, the pulse emits k per bar, the chord `notes` per change,
    // the root 2 per bar (with fifth), with no NaN or clipping and audible; (4)
    // determinism — two conductors with the same seed emit exactly
    // the same events; with another seed, different ones.
    body.appendChild(el('st-cat', 'Harmony and players'));
    let r;
    try {
      const problems = [];
      const h = new Harmony({ root: 0, scale: 'major', prog: [1, 6, 4, 5], bars: 1, seed: 3 });
      const q = [h.quantize(61), h.quantize(66), h.quantize(62)];
      if (q.join() !== '60,65,62') problems.push('quantization: ' + q.join());
      const tri = b => h.chordAt(b).tones.slice(0, 3).join('.');
      if (tri(0) !== '0.4.7' || tri(1) !== '9.0.4' || tri(3) !== '7.11.2') problems.push('chords: ' + [tri(0), tri(1), tri(3)].join(' | '));
      const walk = seed => { const hf = new Harmony({ mode: 'functions', seed }); return [...Array(16)].map((_, i) => hf.degreeAt(i)); };
      const w = walk(5), w2 = walk(5), w3 = walk(6);
      if (w.join() !== w2.join()) problems.push('functions walk not deterministic');
      if (w.join() === w3.join()) problems.push('functions walk the same with another seed');
      if (!w.every(d => d >= 1 && d <= 7)) problems.push('degree outside 1..7');
      const e38 = euclid(3, 8).join('');
      if (e38 !== '10010010') problems.push('E(3,8) = ' + e38);
      for (const [k, n] of [[5, 8], [7, 16], [4, 16], [9, 12]]) for (let rot = 0; rot < n; rot += 3) {
        const s = euclid(k, n, rot).reduce((a, b) => a + b, 0);
        if (s !== k) { problems.push('E(' + k + ',' + n + ') rot ' + rot + ': ' + s + ' hits'); break; }
      }
      const secs = 4.0, ctx = new OfflineAudioContext(2, Math.ceil(SR * secs), SR);
      const presets = [FX.kick808, FX.squareLead, { ...FX.glassPad, a: 0.01, r: 0.2 }, FX.pluckBass];
      const sc = await createScene(ctx, presets, { roomS: { bpm: 120 } });
      const setup = cd => {
        Object.assign(cd.harmony, { root: 2, scale: 'minor', prog: [1, 6, 4, 5], bars: 1, mode: 'list' });
        const [p1, p2, p3, p4] = cd.players;
        p1.setMode('pulse');   Object.assign(p1.cfg, { k: 4, n: 16, prob: 1 });
        p2.setMode('melody'); Object.assign(p2.cfg, { density: 0.7, rest: 0.1 });
        p3.setMode('chord');  Object.assign(p3.cfg, { notes: 3 });
        p4.setMode('root');    Object.assign(p4.cfg, { every: 1, fifth: 1 });
        Object.assign(cd.arr.cfg, { energy: 1, sway: 0, surprise: 0, open: 0 });   // neutral arrangement: the players are what is tested here
        cd.players.forEach(p => { p.log = []; });
      };
      const logs = cd => JSON.stringify(cd.players.map(p => p.log));
      const cdA = new Conductor(sc, { seed: 11 }), cdB = new Conductor(sc, { seed: 11 }), cdC = new Conductor(sc, { seed: 12 });
      for (const cd of [cdA, cdB, cdC]) { cd.dry = true; setup(cd); cd.scheduleAll(secs); }
      if (logs(cdA) !== logs(cdB)) problems.push('players not deterministic with the same seed');
      if (logs(cdA) === logs(cdC)) problems.push('players identical with another seed');
      // probability 100 % means EVERY hit whatever the energy (the arrangement thins only below 100 %):
      // at energy 0.2 the pulse at 100 % still gives 4 × 2 bars; at 50 % it gives fewer
      const low = prob => { const cd = new Conductor(sc, { seed: 11 }); cd.dry = true; setup(cd); Object.assign(cd.arr.cfg, { energy: 0.2 }); cd.players[0].cfg.prob = prob; cd.scheduleAll(secs); return cd.players[0].log.filter(e => e[1] === 'on').length; };
      const full = low(1), half = low(0.5);
      if (full !== 8) problems.push('pulse at 100 % loses hits at low energy: ' + full + '/8');
      if (!(half < 8)) problems.push('pulse at 50 % at low energy: ' + half + '/8 (expected fewer)');
      // Fixed: a pulse that follows the chords changes note with them (2 bars, 2 chords); fixed, it is one note — the C of its octave
      const pitches = fixed => { const cd = new Conductor(sc, { seed: 11 }); cd.dry = true; setup(cd); cd.players[0].cfg.fixed = fixed; cd.scheduleAll(secs);
        return [...new Set(cd.players[0].log.filter(e => e[1] === 'on').map(e => e[2]))]; };
      const moving = pitches(0), still = pitches(1);
      if (!(moving.length > 1)) problems.push('pulse following the harmony: one single note over two chords (' + moving.join(',') + ')');
      if (still.length !== 1 || still[0] % 12 !== 0) problems.push('pulse Fixed: notes ' + still.join(',') + ' (expected one, a C)');
      const cd = sc.conductor; cd.setSeed(11); setup(cd); cd.scheduleAll(secs);
      const buf = await ctx.startRendering();
      const a = analyze(buf);
      if (a.bad) problems.push('NaN/Inf');
      if (a.peak > 1) problems.push('clipping (' + dB(a.peak) + ')');
      if (a.peak <= SILENCE) problems.push('silence');
      const scale = cd.harmony.scaleSet();
      const ons = cd.players.map(p => p.log.filter(e => e[1] === 'on'));
      const outside = ons.flat().filter(e => !scale.has(((e[2] % 12) + 12) % 12)).length;
      if (outside) problems.push(outside + ' notes outside the scale');
      if (ons[0].length !== 8) problems.push('pulse: ' + ons[0].length + ' hits (expected 4 × 2 bars)');
      if (ons[2].length !== 6) problems.push('chord: ' + ons[2].length + ' notes (expected 3 × 2 chords)');
      if (ons[3].length !== 4) problems.push('root: ' + ons[3].length + ' notes (expected 2 × 2 bars)');
      if (!(ons[1].length >= 4)) problems.push('melody: only ' + ons[1].length + ' notes');
      const grid = ons[0].every(e => Math.abs(e[0] / 0.125 - Math.round(e[0] / 0.125)) < 1e-3);
      if (!grid) problems.push('pulse off the sixteenth-note grid');
      console.log('players: notes', ons.map(o => o.length).join('/'), '· outside the scale', outside, '· peak', dB(a.peak), '· walk', w.join(' '));
      r = { name: 'harmony and players (scale · chords · Euclidean · offline scene · determinism)', peak: a.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'harmony and players (scale · chords · Euclidean · offline scene · determinism)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Follow (Pattern 2.0, P4): the loop transposed on playback by the harmony's chord of each bar, the stored loop
    // untouched. A C-E-G on beat 1 of a 1-bar loop over C major I IV V vi (a chord a bar). Degree: by scale steps,
    // inside the key — IV F-A-C, V G-B-D (DOWN: the nearer way, chosen once per chord so a voicing is never split),
    // vi A-C-E (minor); Root: by the chord's root in semitones, keeping the intervals — vi A-C#-E. Off: as recorded.
    const NAME = 'pattern Follow (Degree: scale steps, the nearer way for the whole chord · Root: semitones · Off · the loop untouched)';
    const problems = [];
    try {
      const ctx = new OfflineAudioContext(2, SR, SR);
      const sc = await createScene(ctx, [FX.pluckBass], { roomS: { bpm: 120 } });
      const run = how => {
        const cd = new Conductor(sc, { seed: 3 }); cd.dry = true; Object.assign(cd.arr.cfg, { energy: 1, sway: 0, surprise: 0, open: 0 });
        Object.assign(cd.harmony, { root: 0, scale: 'major', prog: [1, 4, 5, 6], bars: 1, mode: 'list', offset: 0 });
        const pl = cd.players[0];
        pl.setMode('pattern'); pl.cfg.pat = { bars: 1, notes: [60, 64, 67].map(m => ({ b: 0, len: 1, m, v: 1 })) }; pl.cfg.quant = 0.25; pl.cfg.follow = how; pl.log = [];
        cd.scheduleAll(8);                                   // four bars at 120 BPM
        if (pl.cfg.pat.notes.map(n => n.m).join() !== '60,64,67') problems.push(how + ': the stored loop changed');
        const bars = [[], [], [], []];
        for (const e of pl.log) if (e[1] === 'on') bars[Math.floor(e[0] / 2 + 1e-6)]?.push(e[2]);
        return bars.map(b => b.sort((x, y) => x - y).join(' ')).join(' | ');
      };
      const exp = { off: '60 64 67 | 60 64 67 | 60 64 67 | 60 64 67', degree: '60 64 67 | 65 69 72 | 55 59 62 | 57 60 64', root: '60 64 67 | 65 69 72 | 55 59 62 | 57 61 64' };
      for (const how of ['off', 'degree', 'root']) { const got = run(how); if (got !== exp[how]) problems.push(how + ': ' + got + ' (expected ' + exp[how] + ')'); }
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }

  {
    // A muted part's player starts nothing (2026-11-16, Sergio: mute stops the player). Its voices were unheard
    // but rendered, and took the shared CPU budget from the parts that are heard. It keeps its place in time:
    // unmuted, it comes in on its next note.
    const NAME = 'a muted part\'s player starts nothing (and keeps its place: unmuted, it plays on)';
    const problems = [];
    try {
      const ctx = new OfflineAudioContext(2, SR * 4, SR);
      const sc = await createScene(ctx, [FX.pluckBass, FX.pluckBass], { roomS: { bpm: 120 } });
      const cd = new Conductor(sc, { seed: 3 }); Object.assign(cd.arr.cfg, { energy: 1, sway: 0, surprise: 0, open: 0 });
      const pat = { bars: 1, notes: [0, 1, 2, 3].map(b => ({ b, len: 0.5, m: 48, v: 1 })) };
      cd.players.forEach(p => { p.setMode('pattern'); p.cfg.pat = structuredClone(pat); p.cfg.quant = 0.25; });
      sc.parts[1].mute = true;
      const n = e => e.voices.size + e.tails.size;
      cd.scheduleAll(2);
      const [a0, b0] = sc.parts.map(p => n(p.engine));
      if (!(a0 >= 4)) problems.push('the part that is heard started ' + a0 + ' notes in 2 s (expected 4)');
      if (b0) problems.push('the muted part started ' + b0 + ' notes');
      sc.parts[1].mute = false;
      cd.players[1].log = [];
      cd.players[1].schedule(8);                             // two more seconds: it plays on from where it was
      const ons = cd.players[1].log.filter(x => x[1] === 'on').length;
      if (ons !== 4) problems.push('unmuted, the player starts ' + ons + ' notes in the next bar (expected 4)');
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }

  {
    // The Pattern player (2026-11-12): a loop of notes of your own. The engine side, with no audio (dry conductor,
    // 120 bpm: a beat = 0.5 s): playback on the grid and as played, the loop's length truncating without losing
    // notes, a take from its bar line (early keys, the count-in, the length in whole bars), overdub, undo and redo,
    // and the loop through the scene's JSON.
    const NAME = 'pattern player (the loop on the grid and as played · Bars truncates and keeps · a take: count-in, early 1, whole bars · overdub · undo · scene JSON)';
    const problems = [];
    try {
      const ctx = new OfflineAudioContext(2, SR, SR);
      const sc = await createScene(ctx, [FX.pluckBass], { roomS: { bpm: 120 } });
      const mk = () => { const cd = new Conductor(sc, { seed: 3 }); cd.dry = true; Object.assign(cd.arr.cfg, { energy: 1, sway: 0, surprise: 0, open: 0 }); return cd; };
      const NOTES = [{ b: 0.04, len: 0.9, m: 36, v: 1 }, { b: 1.1, len: 0.4, m: 39, v: 0.7 }, { b: 2.46, len: 1, m: 41, v: 0.8 }, { b: 3.95, len: 0.3, m: 43, v: 0.9 }, { b: 5.5, len: 0.5, m: 48, v: 1 }];
      const run = (bars, quant, secs) => {
        const cd = mk(), pl = cd.players[0];
        pl.setMode('pattern'); pl.cfg.pat = { bars, notes: NOTES.map(n => ({ ...n })) }; pl.cfg.quant = quant; pl.log = [];
        cd.scheduleAll(secs);
        return pl.log;
      };
      const ons = log => log.filter(e => e[1] === 'on').map(e => +(e[0] / 0.5).toFixed(3) + ':' + e[2]).join(' ');
      const beats = a => a.map(x => (+x[0].toFixed(3)) + ':' + x[1]).join(' ');
      // 2 bars on sixteenths, two laps (8 s): 0.04 → 0, 1.1 → 1, 2.46 → 2.5, 3.95 → 4, 5.5 stays
      const g = ons(run(2, 0.25, 8)), gExp = beats([[0, 36], [1, 39], [2.5, 41], [4, 43], [5.5, 48], [8, 36], [9, 39], [10.5, 41], [12, 43], [13.5, 48]]);
      if (g !== gExp) problems.push('2 bars at 1/16: ' + g + ' (expected ' + gExp + ')');
      // as played
      const raw = run(2, 0, 4).filter(e => e[1] === 'on').map(e => +(e[0] / 0.5).toFixed(3) + ':' + e[2]).join(' '), rawExp = '0.04:36 1.1:39 2.46:41 3.95:43 5.5:48';
      if (raw !== rawExp) problems.push('as played: ' + raw + ' (expected ' + rawExp + ')');
      // 1 bar: the note at 5.5 is beyond the loop and the one at 3.95, quantized to the loop's end, is its start
      const one = ons(run(1, 0.25, 4)), oneExp = beats([[0, 36], [0, 43], [1, 39], [2.5, 41], [4, 36], [4, 43], [5, 39], [6.5, 41]]);
      if (one.split(' ').sort().join(' ') !== oneExp.split(' ').sort().join(' ')) problems.push('1 bar at 1/16: ' + one + ' (expected ' + oneExp + ')');
      if (patStart({ b: 3.95 }, 0.25, 4) !== 0) problems.push('a note quantized to the loop\'s end does not come round to its start');
      // note lengths: the off of the first note, 0.9 beats after its on
      const lg = run(2, 0.25, 3), i0 = lg.findIndex(e => e[1] === 'on');
      if (!(Math.abs(lg[i0 + 1][0] - lg[i0][0] - 0.45) < 1e-6)) problems.push('length of the first note: ' + (lg[i0 + 1][0] - lg[i0][0]) + ' s (expected 0.45)');

      // a take from the bar line at beat 4 (count-in = bar 1): t in seconds, beat = t / 0.5
      const cd = mk(), pl = cd.players[0];
      cd.clock.anchor(cd, 0, 120); pl.setMode('pattern');
      pl.startTake(4, false);
      if (pl.recOn('a', 30, 1, 0.6) !== false) problems.push('a key during the count-in is recorded');
      pl.recOn('b', 36, 0.9, 1.9); pl.recOff('b', 2.4);                  // beat 3.8: a little early on the 1 → beat 0, 0.8 beats long from the bar line
      pl.recOn('c', 39.02, 0.5, 3.03); pl.recOff('c', 3.28);             // beat 6.06 → 2.06
      pl.recOn('d', 43, 2, 5.5);                                         // beat 11 → 7; still held when the take ends (5.9 s = beat 11.8)
      const changed = pl.endTake(5.9);
      const pat = pl.cfg.pat;
      if (!changed || !pat) problems.push('the take leaves no loop');
      else {
        if (pat.bars !== 2) problems.push('take of 7.8 beats: ' + pat.bars + ' bars (expected 2)');
        const got = pat.notes.map(n => [n.b, n.len, n.m, n.v].map(x => +x.toFixed(3)).join('/')).join(' ');
        if (got !== '0/0.8/36/0.9 2.06/0.5/39/0.5 7/0.8/43/1') problems.push('take: ' + got);
      }
      if (pl.take) problems.push('the take is still open after endTake');
      // a take stopped just after the bar line does not add a bar; an empty take changes nothing
      pl.startTake(16, false); pl.recOn('e', 50, 1, 8.1); pl.recOff('e', 8.3);
      pl.endTake(10.2);                                                 // beat 20.4: 4.4 beats → 1 bar
      if (pl.cfg.pat.bars !== 1 || pl.cfg.pat.notes.length !== 1) problems.push('take of 4.4 beats: ' + pl.cfg.pat.bars + ' bars, ' + pl.cfg.pat.notes.length + ' notes (expected 1 and 1)');
      pl.startTake(24, false);
      if (pl.endTake(14) || pl.cfg.pat.notes.length !== 1) problems.push('an empty take replaces the loop');
      // undo: the loop before the last take, and back
      pl.undo(); if (!(pl.cfg.pat && pl.cfg.pat.bars === 2 && pl.cfg.pat.notes.length === 3)) problems.push('↶ does not bring back the loop before the take');
      pl.redo(); if (pl.cfg.pat.notes.length !== 1) problems.push('↷ does not bring the take back');
      pl.undo();                                                        // the 2-bar loop (origin: beat 16, the last take's)
      // overdub: a key at beat 16 + 8 + 3.3 lands at 3.3 of the loop, and is not played back on the lap it was played in
      pl.startTake(0, true);
      if (!pl.take || !pl.take.dub) problems.push('+ Dub on a loop with notes is not an overdub');
      pl.recOn('f', 60, 1, (16 + 8 + 3.3) * 0.5); pl.recOff('f', (16 + 8 + 3.6) * 0.5);
      const nf = pl.cfg.pat.notes[pl.cfg.pat.notes.length - 1];
      if (!(Math.abs(nf.b - 3.3) < 1e-6 && nf.m === 60)) problems.push('overdub: the note lands at ' + nf.b + ' (expected 3.3)');
      pl.cfg.quant = 0.25; pl.log = []; pl.nextBeat = 27.25; pl.schedule(36);   // the rest of this lap and the next one
      const dubOn = pl.log.filter(e => e[1] === 'on' && e[2] === 60).map(e => +(e[0] / 0.5).toFixed(3)).join(' ');
      if (dubOn !== '35.25') problems.push('overdubbed note played back at beats ' + (dubOn || '—') + ' (expected only 35.25: not on the lap it was played in)');
      pl.endTake(18);
      if (pl.cfg.pat.notes.length !== 4) problems.push('overdub: ' + pl.cfg.pat.notes.length + ' notes (expected 4)');
      pl.undo(); if (pl.cfg.pat.notes.length !== 3) problems.push('↶ does not take the overdub away');
      pl.startTake(0, true); pl.endTake(19); pl.redo();                 // an empty overdub is no change: the redo is still there
      if (pl.cfg.pat.notes.length !== 4) problems.push('an overdub with no notes counts as a change (it ate the redo)');
      pl.clearPat(); pl.undo();
      if (!pl.cfg.pat || pl.cfg.pat.notes.length !== 4) problems.push('↶ does not bring a cleared loop back');
      for (let i = 0; i < 60; i++) pl.pushUndo();
      if (pl.hist.length !== 40) problems.push('the undo stack keeps ' + pl.hist.length + ' copies (expected 40)');
      // Bars: shorter truncates, the notes stay; a take does not survive leaving the mode
      pl.setPatBars(1); if (pl.cfg.pat.notes.length !== 4 || pl.cfg.pat.bars !== 1) problems.push('Bars 1 loses notes');
      pl.setPatBars(99); if (pl.cfg.pat.bars !== 16) problems.push('Bars above the maximum: ' + pl.cfg.pat.bars);
      pl.setPatBars(2);
      // scene JSON: a copy going out and coming in
      const j = cd.toJSON(), cd2 = mk();
      j.players[0].pat.notes[0].m = 99;
      if (pl.cfg.pat.notes[0].m === 99) problems.push('toJSON shares the loop with the live player');
      j.players[0].pat.notes[0].m = pl.cfg.pat.notes[0].m;
      cd2.fromJSON(JSON.parse(JSON.stringify(j)));
      const p2 = cd2.players[0];
      if (p2.cfg.mode !== 'pattern' || JSON.stringify(p2.cfg.pat) !== JSON.stringify(pl.cfg.pat) || p2.cfg.quant !== 0.25) problems.push('the loop does not come back from the scene JSON');
      cd2.fromJSON({ seed: 1, players: [{ mode: 'pattern', pat: { bars: 2 } }] });
      if (cd2.players[0].cfg.pat !== null) problems.push('a broken loop in the JSON is not dropped');
      pl.startTake(40, false); pl.setMode('root');
      if (pl.take) problems.push('the take survives leaving the Pattern mode');
      console.log('pattern: grid', g, '· raw', raw, '· 1 bar', one);
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }

  {
    // The harmony FROM a pattern (engine/inferHarmony.js): known lines give the key and the progression one would write —
    // a bass of roots A F C G is A minor · 1 6 3 7; arpeggios C F G C are C major · 1 4 5 1, and with each chord two
    // bars, the same at 2 bars each; the candidates are several and different; the best one holds all the notes; a
    // pentatonic riff offers its pentatonic; an empty loop gives nothing. Harmony.offset moves where the progression starts.
    const NAME = 'harmony from a pattern (a bass of roots → A minor 1 6 3 7 · arpeggios → C major 1 4 5 1 · two bars a chord · several candidates · a second loop · empty · the progression starts where the loop does)';
    const problems = [];
    try {
      const top = (pats, n = 0) => { const r = inferHarmony(pats)[n]; return r ? [r.root, r.scale, r.prog.join(' '), r.bars].join('|') : '—'; };
      const arp = (b, ms) => ms.map((m, i) => ({ b: b + i + 0.02, len: 0.9, m, v: 1 }));
      const bass = [{ bars: 4, quant: 0.25, notes: [[0.02, 45], [4, 41], [8.03, 48], [12, 43]].map(([b, m]) => ({ b, len: 3.5, m, v: 1 })) }];
      if (top(bass) !== '9|minor|1 6 3 7|1') problems.push('a bass A F C G: ' + top(bass) + ' (expected A minor · 1 6 3 7)');
      const C = [60, 64, 67], F = [65, 69, 72], G = [67, 71, 74];
      const maj = [{ bars: 4, quant: 0.25, notes: [...arp(0, C), ...arp(4, F), ...arp(8, G), ...arp(12, C)] }];
      if (top(maj) !== '0|major|1 4 5 1|1') problems.push('arpeggios C F G C: ' + top(maj) + ' (expected C major · 1 4 5 1)');
      const maj2 = [{ bars: 8, quant: 0.25, notes: [C, C, F, F, G, G, C, C].flatMap((ch, i) => arp(i * 4, ch)) }];
      if (top(maj2) !== '0|major|1 4 5 1|2') problems.push('the same, two bars a chord: ' + top(maj2) + ' (expected C major · 1 4 5 1 at 2 bars)');
      const list = inferHarmony(maj);
      if (list.length < 3 || new Set(list.map(c => c.root + c.scale)).size !== list.length) problems.push('candidates: ' + list.map(c => c.label).join(' / '));
      if (!list[0] || Math.abs(list[0].fit - 1) > 1e-9) problems.push('the best candidate leaves notes outside (fit ' + (list[0] && list[0].fit) + ')');
      if (!list.every((c, i) => !i || c.score <= list[i - 1].score + 1e-12)) problems.push('the candidates are not in order');
      const riff = [{ bars: 2, quant: 0.25, notes: [[0, 40], [1, 43], [1.5, 45], [2.5, 47], [3, 50], [4, 40], [5, 47], [6, 45], [7, 43]].map(([b, m]) => ({ b, len: 0.5, m, v: 1 })) }];
      const rl = inferHarmony(riff).slice(0, 2).map(c => c.root + '|' + c.scale);
      if (!rl.every(x => x.startsWith('4|')) || !rl.includes('4|minor penta')) problems.push('an E minor pentatonic riff: ' + rl.join(' / ') + ' (expected E, with the minor pentatonic among the first two)');
      // a second loop, one bar long and recorded a bar later, sounds against both bars of the first: still A minor · 1 6
      const two = [{ bars: 2, quant: 0, origin: 0, notes: [{ b: 0, len: 3.5, m: 45, v: 1 }, { b: 4, len: 3.5, m: 41, v: 1 }] },
                   { bars: 1, quant: 0, origin: 4, notes: [{ b: 0, len: 1, m: 72, v: 1 }, { b: 1, len: 1, m: 76, v: 1 }, { b: 2, len: 2, m: 74, v: 1 }] }];
      if (top(two) !== '9|minor|1 6|1') problems.push('two loops: ' + top(two) + ' (expected A minor · 1 6)');
      if (inferHarmony([{ bars: 1, notes: [] }]).length || inferHarmony([]).length) problems.push('an empty loop gives candidates');
      if (inferHarmony([{ bars: 1, quant: 0, notes: [{ b: 6, len: 1, m: 60, v: 1 }] }]).length) problems.push('a loop whose only note is beyond its end gives candidates');
      // the progression starts where the loop does
      const h = new Harmony({ root: 9, scale: 'minor', prog: [1, 6, 3, 7], bars: 1 });
      h.offset = 3;
      const degs = [0, 1, 2, 3, 4, 5, 6, 7].map(b => h.degreeAt(b)).join(' ');
      if (degs !== '6 3 7 1 6 3 7 1') problems.push('offset 3: degrees ' + degs + ' (expected 6 3 7 1 6 3 7 1)');
      h.offset = 0; if (h.degreeAt(0) !== 1 || h.degreeAt(5) !== 6) problems.push('offset 0 changed the progression');
      console.log('harmony from a pattern:', inferHarmony(bass).slice(0, 3).map(c => c.label + ' ' + c.score.toFixed(2)).join(' / '));
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }

  {
    // The Pattern player from its panel: ● Rec switches the mode and ARMS; the first live key (the same path as QWERTY,
    // the screen and MIDI: parts.playOn) starts the players, the Click and the take — it is beat 0 — and the keys are
    // written down; ● again closes the loop and gives the Click back; with the players running, the take is the bar the
    // first key falls in; ↶, Clear, Bars and Quantize act on the loop; stopping the players ends a take.
    const NAME = 'pattern player panel (● Rec arms · the first key starts players, Click and take · ● closes the loop, the Click goes back off · playing: the key\'s bar · ↶ · Clear · Bars · Quantize · ■ Stop ends a take · ★ Save keeps the scene with its loop in the Library)';
    const wait = ms => new Promise(r => setTimeout(r, ms)), isOn = () => document.body.classList.contains('parts');
    const $ = id => document.getElementById(id), problems = [], wasOn = isOn(), before = currentScreen();
    try {
      showScreen('sequencing');
      if (!wasOn) { $('partsBtn').click(); for (let i = 0; i < 50 && !isOn(); i++) await wait(100); }
      const sc = getScene();
      if (!sc) problems.push('the Parts do not turn on');
      else {
        const c = sc.conductor, pl = c.players[sc.sel], keep = { ...pl.cfg }, click0 = !!(metronome() && metronome().running);
        $('patRec').click();
        if (pl.cfg.mode !== keep.mode) problems.push('● Rec changes the player\'s mode before any key (' + keep.mode + ' → ' + pl.cfg.mode + '): a part joins the take with its first key');
        if (c.running || pl.take || !patArmed()) problems.push('● Rec does not just arm (players ' + c.running + ' · take ' + !!pl.take + ' · armed ' + patArmed() + ')');
        if (!$('patRec').classList.contains('rec') || !$('patDub').disabled) problems.push('the buttons do not show the armed take');
        if (!/Armed/.test($('patInfo').textContent)) problems.push('armed, the line says «' + $('patInfo').textContent + '»');
        playOn('pt1', 220, 0.8);
        if (!c.running) problems.push('the first key does not start the players');
        if (pl.cfg.mode !== 'pattern' || $('playerPat').hidden || !$('playerKnobs').hidden) problems.push('the first key does not put the player on Pattern (and show it)');
        if (!pl.take || patArmed()) problems.push('the first key does not start the take');
        else {
          if (pl.take.origin !== 0) problems.push('from a standstill the take starts at beat ' + pl.take.origin + ' (expected 0: the first key)');
          if (Math.abs(c.beatAt(c.ctx.currentTime)) > 0.25) problems.push('the first key is beat ' + c.beatAt(c.ctx.currentTime).toFixed(2) + ' of the players (expected 0)');
          if (!(metronome() && metronome().running)) problems.push('the Click does not go on for the take');
          await wait(60); playOff('pt1');
          $('patRec').click();
          const pat = pl.cfg.pat;
          if (pl.take || patRecording()) problems.push('● again does not close the take');
          if (!pat || pat.notes.length !== 1 || pat.notes[0].m !== 57 || Math.abs(pat.notes[0].v - 0.8) > 1e-9) problems.push('the key is not in the loop: ' + JSON.stringify(pat));
          else if (pat.bars !== 1 || pat.notes[0].b > 0.1) problems.push('the loop is ' + pat.bars + ' bars and its key at beat ' + pat.notes[0].b.toFixed(2) + ' (expected 1 and 0)');
          if (pl.cfg.quant !== 0 || !document.querySelector('#patQuant [data-q="0"]').classList.contains('active')) problems.push('a new loop is not born with Quantize off (' + pl.cfg.quant + '): it would not play back as it was played');
          if (!!(metronome() && metronome().running) !== click0) problems.push('the Click is not given back after the take');
          if ($('patUndo').disabled || $('patClear').disabled || $('patDub').disabled) problems.push('↶, Clear or + Dub off with a loop');
          if (!/1 note/.test($('patInfo').textContent)) problems.push('the line under the loop: «' + $('patInfo').textContent + '»');
          if (pat) {
            const b0 = pat.bars;
            document.querySelector('#patBarsBox [data-pat="bar+"]').click();
            if (pl.cfg.pat.bars !== b0 + 1 || $('patBars').textContent !== String(b0 + 1)) problems.push('Bars + does not lengthen the loop');
            document.querySelector('#patQuant [data-q="0.5"]').click();
            if (pl.cfg.quant !== 0.5 || !document.querySelector('#patQuant [data-q="0.5"]').classList.contains('active')) problems.push('Quantize does not take 1/8');
            $('patClear').click();
            if (pl.cfg.pat !== null) problems.push('Clear leaves the loop');
            $('patUndo').click();
            if (!pl.cfg.pat || pl.cfg.pat.notes.length !== 1) problems.push('↶ does not bring the cleared loop back');
          }
          // with the players running, an armed take is the bar its first key falls in
          $('patRec').click();
          if (!patArmed() || !c.running || pl.take) problems.push('● Rec with the players running does not arm');
          const bNow = c.beatAt(c.ctx.currentTime);
          playOn('pt3', 330, 1);
          if (!pl.take || pl.take.origin % 4 !== 0 || pl.take.origin > bNow + 0.6 || pl.take.origin < bNow - 4.1) problems.push('playing, the take starts at beat ' + (pl.take && pl.take.origin) + ' with the key at ' + bNow.toFixed(2));
          await wait(40); playOff('pt3'); $('patRec').click();
          if (!pl.cfg.pat || pl.cfg.pat.notes.length !== 1 || pl.cfg.pat.notes[0].m !== 64) problems.push('the second take does not replace the loop');
          $('patUndo').click();
          if (!pl.cfg.pat || pl.cfg.pat.notes[0].m !== 57) problems.push('↶ does not bring back the loop before the take');
          $('patRec').click(); $('patRec').click();
          if (patRecording() || pl.take) problems.push('● again on an armed take does not cancel it');
          // a take ends when the players stop, with what was played
          $('patDub').click();
          if (!pl.take || !pl.take.dub) problems.push('+ Dub arms no overdub');
          playOn('pt2', 440, 1); await wait(40); playOff('pt2');
          $('playBtn').click();
          if (pl.take || patRecording() || c.running) problems.push('■ Stop does not end the take');
          if (!pl.cfg.pat || pl.cfg.pat.notes.length !== 2) problems.push('the overdub is lost on ■ Stop');
        }
        if (c.running) $('playBtn').click();
        // «From pattern» in the Harmony module: the loop's key into the harmony; again = the next candidate; «All parts»
        {
          const h = c.harmony, h0 = { root: h.root, scale: h.scale, prog: h.prog.slice(), bars: h.bars, mode: h.mode }, pat0 = pl.cfg.pat, q0 = pl.cfg.quant;
          pl.cfg.pat = { bars: 4, notes: [[0, 45], [4, 41], [8, 48], [12, 43]].map(([b, m]) => ({ b, len: 3.5, m, v: 1 })) };
          h.mode = 'functions';
          $('harmFrom').click();
          if (h.root !== 9 || h.scale !== 'minor' || h.prog.join(' ') !== '1 6 3 7' || h.bars !== 1 || h.mode !== 'list') problems.push('From pattern: ' + [h.root, h.scale, h.prog.join(' '), h.bars, h.mode].join(' · ') + ' (expected A minor · 1 6 3 7 · List)');
          if (+$('harmRoot').value !== 9 || $('harmScale').value !== 'minor' || $('harmProg').value !== '1 6 3 7') problems.push('From pattern does not show in the Harmony module');
          if (!/^1\/\d+ · A minor/.test($('harmFromInfo').textContent)) problems.push('From pattern says «' + $('harmFromInfo').textContent + '»');
          $('harmFrom').click();
          if (h.root === 9 && h.scale === 'minor') problems.push('From pattern again does not take the next candidate');
          if (!/^2\//.test($('harmFromInfo').textContent)) problems.push('the second candidate says «' + $('harmFromInfo').textContent + '»');
          const other = c.players[(sc.sel + 1) % c.players.length], om = other.cfg.mode, op = other.cfg.pat;
          other.cfg.mode = 'pattern'; other.cfg.pat = { bars: 4, notes: [{ b: 0, len: 2, m: 61, v: 1 }, { b: 2, len: 2, m: 63, v: 1 }, { b: 4, len: 2, m: 66, v: 1 }, { b: 6, len: 2, m: 68, v: 1 }, { b: 8, len: 2, m: 70, v: 1 }] };
          $('harmFrom').click(); const alone = [h.root, h.scale].join();
          document.querySelector('#harmFromAll button').click();
          $('harmFrom').click();
          if ([h.root, h.scale].join() === alone && /^1\//.test($('harmFromInfo').textContent) && !/outside/.test($('harmFromInfo').textContent)) problems.push('All parts on reads the same as one part (' + alone + ')');
          setHarmonyFromAll(false);
          if (document.querySelector('#harmFromAll button:last-child').classList.contains('active')) problems.push('the All parts switch does not go off');
          pl.cfg.pat = null; $('harmFrom').click();
          if (!/no pattern/i.test($('harmFromInfo').textContent)) problems.push('with no loop, From pattern says «' + $('harmFromInfo').textContent + '»');
          other.cfg.mode = om; other.cfg.pat = op; pl.cfg.pat = pat0; pl.cfg.quant = q0; Object.assign(h, h0, { offset: 0 });
        }
        // ★ Save: the scene, with the loop inside, into the Library's «Scenes»; again under the same name, over it
        const SN = 'Selftest pattern scene', mine = () => library.items().filter(it => it.type === 'scene' && it.name === SN.slice(0, MAX_NAME));
        for (const it of mine()) library.remove(it.id);
        $('sceneName').value = SN; $('sceneSave').click();
        const saved = mine();
        const patIn = it => it && it.data && it.data.conductor && it.data.conductor.players[sc.sel] && it.data.conductor.players[sc.sel].pat;
        if (saved.length !== 1) problems.push('★ Save leaves ' + saved.length + ' scenes of that name in the Library');
        else if (!patIn(saved[0]) || patIn(saved[0]).notes.length !== (pl.cfg.pat ? pl.cfg.pat.notes.length : -1)) problems.push('the saved scene does not carry the loop');
        if (pl.cfg.pat) pl.cfg.pat.notes.push({ b: 1, len: 0.5, m: 70, v: 1 });
        $('sceneSave').click();
        if (mine().length !== 1 || !patIn(mine()[0]) || patIn(mine()[0]).notes.length !== pl.cfg.pat.notes.length) problems.push('★ Save again does not write over the saved scene');
        for (const it of mine()) library.remove(it.id);
        sc.name = undefined; $('sceneName').value = '';
        pl.setMode(keep.mode); Object.assign(pl.cfg, keep); pl.clearHist();
        document.dispatchEvent(new CustomEvent('part-changed', { detail: { i: sc.sel } }));
      }
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally {
      if (!wasOn && isOn()) $('partsBtn').click();
      showScreen(before);
    }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }

  {
    // Key zones from the panel, and the two recorders through them (2026-11-22). The Room column's «Keys» selector puts
    // the scene on zones and the bars show over the keyboard, aligned with the keys; K on a strip gives a part its zone
    // or takes it away; dragging a bar's end moves the zone's end. PATTERN: one take, and each key is written down in
    // the player of the part it goes to — a part joins with its first key (only then does its player go to Pattern),
    // both loops are closed together with the same bars, born with Quantize off; a part nobody played keeps its
    // player. SEQ REC: each key writes its step in the phrase of its zone's part; the part the rack shows starts at
    // once, the other with its first key (Seq + Latch then), and its take is one step on ITS undo stack.
    const NAME = 'key zones panel and takes (Keys · Zones shows the bars, aligned with the keys · K · dragging an end · one pattern take, each key in its part\'s player, joined on its first key, same bars, Quantize off · Seq Rec: each key a step in its zone\'s phrase, each part its undo)';
    const wait = ms => new Promise(r => setTimeout(r, ms)), isOn = () => document.body.classList.contains('parts');
    const $ = id => document.getElementById(id), problems = [], wasOn = isOn(), before = currentScreen(), f = m => 440 * Math.pow(2, (m - 69) / 12);
    const sw = $('seqRecSw'), recOn = () => !!sw && sw.lastElementChild.classList.contains('active'), recToggle = () => sw.querySelector('button:not(.active)').click();
    let sc = null, keepZ = null, keepMode = 'part', keepPl = null, keepS = null, sel0 = 0;
    try {
      showScreen('sequencing');
      if (!wasOn) { $('partsBtn').click(); for (let i = 0; i < 50 && !isOn(); i++) await wait(100); }
      sc = getScene();
      if (!sc) problems.push('the Parts do not turn on');
      else {
        const c = sc.conductor, P = sc.parts, pick = i => document.querySelector('#partSel button[data-p="' + i + '"]').click();
        keepZ = P.map(p => ({ ...p.zone })); keepMode = keyMode(); sel0 = sc.sel;
        keepPl = c.players.map(pl => ({ cfg: { ...pl.cfg } }));
        keepS = P.map(p => ({ seqPat: p.engine.S.seqPat, arpMode: p.engine.S.arpMode, seqOn: p.engine.S.seqOn, seqLatch: p.engine.S.seqLatch }));
        if (sc.sel !== 0) pick(0);
        P.forEach((_, i) => setPartZone(i, zoneDef(i)));
        // --- the panel ---
        const zones = $('kbZones'), kmBtn = m => document.querySelector('#keyModeSel [data-km="' + m + '"]');
        if (!zones || !kmBtn('zones')) problems.push('no «Keys» selector or no zone lanes');
        else {
          if (keyMode() !== 'part') kmBtn('part').click();
          if (!zones.hidden) problems.push('on «Part» the zone bars show');
          kmBtn('zones').click();
          if (keyMode() !== 'zones' || !kmBtn('zones').classList.contains('active') || zones.hidden) problems.push('«Zones» does not put the scene on zones and show the bars');
          const lanes = [...zones.querySelectorAll('.zlane')], shown = lanes.filter(l => !l.hidden);
          if (lanes.length !== P.length || shown.length !== 2) problems.push(shown.length + ' zone bars for the two parts a scene gives keys to');
          else {
            // the split is drawn where the keys are: part 1's bar ends, and part 2's starts, at the left edge of middle C
            const key = document.querySelector('#keyboard [data-midi="60"]');
            const b0 = lanes[0].querySelector('.zbar').getBoundingClientRect(), b1 = lanes[1].querySelector('.zbar').getBoundingClientRect();
            if (key) { const x = key.getBoundingClientRect().left;
              if (Math.abs(b0.right - x) > 3 || Math.abs(b1.left - x) > 3) problems.push('the bars do not meet at middle C (' + b0.right.toFixed(0) + ' · ' + b1.left.toFixed(0) + ' against ' + x.toFixed(0) + ')'); }
            // dragging part 2's lower end to the left edge of E3 (52) makes that its lowest note
            const tgt = document.querySelector('#keyboard [data-midi="52"]'), bar = lanes[1].querySelector('.zbar'), h = bar.querySelector('.zh.l');
            if (tgt) {
              const hr = h.getBoundingClientRect(), tr = tgt.getBoundingClientRect(), y = hr.top + hr.height / 2;
              const pe = (type, x, target) => target.dispatchEvent(new PointerEvent(type, { pointerId: 77, bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: type === 'pointerup' ? 0 : 1 }));
              pe('pointerdown', hr.left + 2, h); pe('pointermove', tr.left + tr.width / 2, bar); pe('pointerup', tr.left + tr.width / 2, bar);
              if (P[1].zone.lo !== 52) problems.push('dragging the lower end of part 2\'s bar to E3 leaves its zone from ' + P[1].zone.lo + ' (expected 52)');
              if (!/E3/.test(bar.textContent)) problems.push('the bar does not say its new range («' + bar.textContent + '»)');
            }
            setPartZone(1, zoneDef(1)); document.dispatchEvent(new CustomEvent('zones-changed'));
          }
          const k3 = document.querySelectorAll('#mixStrips .strip .zkey')[2];
          if (!k3) problems.push('no K button on the strips');
          else {
            k3.click();
            if (!P[2].zone.on || !k3.classList.contains('on') || zones.querySelectorAll('.zlane:not([hidden])').length !== 3) problems.push('K does not give part 3 its zone (and its bar)');
            k3.click();
            if (P[2].zone.on || k3.classList.contains('on')) problems.push('K again does not take the zone away');
          }
        }
        setKeyMode('zones'); document.dispatchEvent(new CustomEvent('zones-changed'));
        // --- the keys go to their zone ---
        playOn('z1', f(48), 0.8); playOn('z2', f(72), 0.8);
        const [A, B, C3] = P.map(p => p.engine), sounds = (e, id) => e.voices.has(id) || [...(e.seq.held || []), ...(e.arp.held || [])].some(h => h.id === id);
        if (!sounds(A, 'z1') || sounds(B, 'z1') || !sounds(B, 'z2') || sounds(A, 'z2') || C3.voices.size) problems.push('a key below middle C does not play part 1 only, or one above it part 2 only');
        playOff('z1'); playOff('z2');
        // --- one pattern take, two parts ---
        const pl = c.players, m0 = pl.map(p => p.cfg.mode);
        pl[0].setMode('pulse'); pl[1].setMode('off'); pl[2].setMode('melody');
        pl[0].cfg.pat = null; pl[1].cfg.pat = null; pl[0].cfg.quant = 0.25; pl[1].cfg.quant = 0.25;
        $('patRec').click();
        if (!patArmed() || pl[0].cfg.mode !== 'pulse' || pl[1].cfg.mode !== 'off') problems.push('arming the take already changes a player\'s mode');
        playOn('t1', f(45), 0.9);                     // part 1's zone
        if (!pl[0].take || pl[0].cfg.mode !== 'pattern') problems.push('the first key does not put ITS part\'s player on Pattern and start its take');
        if (pl[1].take || pl[1].cfg.mode !== 'off') problems.push('a part nobody has played yet has already joined the take');
        await wait(50); playOff('t1');
        playOn('t2', f(76), 0.7); await wait(50); playOff('t2');   // part 2's zone
        if (!pl[1].take || pl[1].cfg.mode !== 'pattern') problems.push('part 2 does not join the take with its first key');
        else if (pl[0].take && pl[1].take.origin !== pl[0].take.origin) problems.push('the two parts\' takes do not share the bar line');
        $('patRec').click();
        const p0 = pl[0].cfg.pat, p1 = pl[1].cfg.pat;
        if (patRecording() || pl[0].take || pl[1].take) problems.push('● again does not close the take in every part');
        if (!p0 || p0.notes.length !== 1 || p0.notes[0].m !== 45 || !p1 || p1.notes.length !== 1 || p1.notes[0].m !== 76) problems.push('each key is not in the loop of its own part: ' + JSON.stringify([p0 && p0.notes.map(n => n.m), p1 && p1.notes.map(n => n.m)]));
        else {
          if (p0.bars !== p1.bars) problems.push('the two loops are not the same length (' + p0.bars + ' and ' + p1.bars + ' bars)');
          if (!(p1.notes[0].b > p0.notes[0].b)) problems.push('the second part\'s key is not later in its loop than the first one\'s (' + p0.notes[0].b.toFixed(3) + ' · ' + p1.notes[0].b.toFixed(3) + ')');
          if (pl[0].cfg.quant !== 0 || pl[1].cfg.quant !== 0) problems.push('the new loops are not born with Quantize off');
        }
        if (pl[2].cfg.mode !== 'melody' || pl[2].cfg.pat) problems.push('a part nobody played lost its player (' + pl[2].cfg.mode + ')');
        if (c.running) $('playBtn').click();
        pl.forEach((p, i) => { p.setMode(m0[i]); });
        // --- Seq Rec, a phrase in each part ---
        if (sw && A.ready) {
          for (const e of [A, B]) { e.set('arpMode', 'off'); e.set('seqOn', 'off'); e.set('seqLatch', 'off'); e.set('seqNotes', 'semitones'); e.set('seqPat', '0 3 7'); }
          CONTROLS.seqNotes.set('semitones'); CONTROLS.asMode.set('off'); CONTROLS.seqLatch.set('off'); CONTROLS.seqPat.set('0 3 7');
          const d0 = historyDepth();
          recToggle();
          if (!recOn() || !A.recHook || !B.recHook || C3.recHook) problems.push('«Seq Rec» does not listen to exactly the parts that have a zone');
          if (A.S.seqPat !== '' || A.S.seqOn !== 'on') problems.push('the part the rack shows does not start its take at once');
          if (B.S.seqPat !== '0 3 7' || B.S.seqOn !== 'off') problems.push('the other part is touched before any key of its zone');
          const key = (id, m) => { playOn(id, f(m), 1); playOff(id); };
          key('s1', 52); await wait(60);              // E3 → part 1: the take's 0 is C3 → 4
          key('s2', 74); await wait(60);              // D5 → part 2: its 0 is C5 → 2
          key('s3', 55); await wait(60);              // G3 → part 1 → 7
          key('s4', 77); await wait(60);              // F5 → part 2 → 5
          if (A.S.seqPat !== '4 7' || B.S.seqPat !== '2 5') problems.push('the steps are not in the phrase of their zone\'s part: «' + A.S.seqPat + '» · «' + B.S.seqPat + '» (expected «4 7» · «2 5»)');
          if (B.S.seqOn !== 'on' || B.S.seqLatch !== 'on') problems.push('the other part does not go to Seq + Latch with its first key');
          if (!A.seq.pinned || !B.seq.pinned) problems.push('each part does not loop its own phrase during the take');
          recToggle();
          if (recOn() || A.recHook || B.recHook) problems.push('«Seq Rec» off does not stop every part\'s take');
          if (A.S.seqPat !== '4 7' || B.S.seqPat !== '2 5') problems.push('the phrases do not stay after the take: «' + A.S.seqPat + '» · «' + B.S.seqPat + '»');
          if (!A.seq.latched || !B.seq.latched) problems.push('the loops do not go on, latched, after the take');
          A.seq.stop(); B.seq.stop();
          undo();
          if (CONTROLS.seqPat.get() !== '0 3 7' || B.S.seqPat !== '2 5') problems.push('undo on the rack does not bring back ITS phrase only («' + CONTROLS.seqPat.get() + '» · «' + B.S.seqPat + '»)');
          pick(1); undo();
          if (CONTROLS.seqPat.get() !== '0 3 7' || B.S.seqOn !== 'off' || B.S.seqLatch !== 'off') problems.push('the other part\'s take is not one step on its own undo stack («' + CONTROLS.seqPat.get() + '» · Seq ' + B.S.seqOn + ' · Latch ' + B.S.seqLatch + ')');
          pick(0);
          void d0;
        }
      }
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally {
      if (recOn()) recToggle();
      if (patRecording()) $('patRec').click();
      if (sc && isOn()) {
        const c = sc.conductor;
        if (c.running) $('playBtn').click();
        sc.parts.forEach((p, i) => { if (p.engine.ready) { p.engine.seq.stop(); for (const k in keepS[i]) p.engine.set(k, keepS[i][k]); } setPartZone(i, keepZ[i]); });
        c.players.forEach((pl, i) => { pl.setMode(keepPl[i].cfg.mode); Object.assign(pl.cfg, keepPl[i].cfg); pl.clearHist(); });
        setKeyMode(keepMode);
        if (sc.sel !== sel0) document.querySelector('#partSel button[data-p="' + sel0 + '"]').click();
        document.dispatchEvent(new CustomEvent('zones-changed'));
        document.dispatchEvent(new CustomEvent('part-changed', { detail: { i: sc.sel } }));
      }
      if (!wasOn && isOn()) $('partsBtn').click();
      showScreen(before);
    }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }

  {
    // The Pattern screen's editor (ui/patternEditor.js), with synthetic pointers on its canvas: a note dragged a beat to
    // the right and two rows up lands on the grid and two semitones higher; a drag that only changes the pitch leaves the
    // timing as played; the right edge is the length; the wheel is the velocity (a run of notches, one undo step); a double
    // click adds on empty space and deletes on a note; Delete removes the selected one; each gesture is ONE undo step;
    // armed for a take, the grid does not edit.
    // ZOOM: zoomed in, a drag of one beat's width is still one beat, Ctrl + wheel zooms, Fit goes back to the whole loop,
    // and the pitch bar on the right takes the view to where you point. The Pattern TAB is off without Parts.
    const NAME = 'pattern editor (drag: time on the grid and pitch · pitch alone keeps the timing · the edge is the length · wheel = velocity · double click adds and deletes · Delete · one undo step each · zoom and the scroll bars · read-only while recording · the tab needs Parts · the magnet)';
    const wait = ms => new Promise(r => setTimeout(r, ms)), isOn = () => document.body.classList.contains('parts');
    const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const $ = id => document.getElementById(id), problems = [], wasOn = isOn(), before = currentScreen();
    const tab = document.querySelector('#screenTabs [data-screen="pattern"]');
    try {
      if (!wasOn) {
        showScreen('design');
        if (!tab.classList.contains('off')) problems.push('the Pattern tab is not off without Parts');
        tab.click();
        if (currentScreen() !== 'design') problems.push('the Pattern tab opens without Parts');
        $('partsBtn').click(); for (let i = 0; i < 50 && !isOn(); i++) await wait(100);
      }
      if (tab.classList.contains('off')) problems.push('the Pattern tab stays off with Parts on');
      const sc = getScene();
      if (!sc) problems.push('the Parts do not turn on');
      else {
        const pl = sc.conductor.players[sc.sel], keep = { ...pl.cfg }, cv = $('patEd');
        showScreen('pattern');
        pl.setMode('pattern'); pl.clearHist(); pl.cfg.quant = 0.25;
        pl.cfg.pat = { bars: 2, notes: [{ b: 0.03, len: 1, m: 60, v: 0.8 }, { b: 2.48, len: 0.5, m: 64, v: 0.8 }, { b: 5, len: 1, m: 67, v: 0.8 }] };
        const [n0, n1, n2] = pl.cfg.pat.notes;
        document.dispatchEvent(new CustomEvent('part-changed', { detail: { i: sc.sel } }));   // the grid centers on these notes
        await frames();
        const pe = (type, p, buttons = 1) => cv.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, pointerId: 9, button: 0, buttons }));
        const dragBy = (p, dx, dy) => { pe('pointerdown', p); pe('pointermove', { x: p.x + dx, y: p.y + dy }); pe('pointerup', { x: p.x + dx, y: p.y + dy }, 0); };
        const near = (a, b) => Math.abs(a - b) < 1e-6;
        let G = patEdGeom(n1);
        if (!G || !(G.beatPx > 20)) problems.push('the grid has no size: ' + JSON.stringify(G));
        else {
          dragBy(G.mid, G.beatPx, -2 * G.rowPx);                  // drawn at 2.5 (1/16): a beat later, two semitones up
          if (!near(n1.b, 3.5) || n1.m !== 66) problems.push('drag: the note lands at beat ' + n1.b + ', note ' + n1.m + ' (expected 3.5 and 66)');
          if (pl.hist.length !== 1) problems.push('a drag is ' + pl.hist.length + ' undo steps');
          G = patEdGeom(n0); dragBy(G.mid, 0, G.rowPx);           // pitch only: a semitone down
          if (n0.m !== 59 || !near(n0.b, 0.03)) problems.push('a pitch drag: note ' + n0.m + ' at beat ' + n0.b + ' (expected 59, and its timing as played: 0.03)');
          G = patEdGeom(n2); dragBy(G.edge, G.beatPx / 2, 0);
          if (!near(n2.len, 1.5) || !near(n2.b, 5)) problems.push('dragging the edge: length ' + n2.len + ' at beat ' + n2.b + ' (expected 1.5 at 5)');
          G = patEdGeom(n2);
          const wh = () => cv.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: G.mid.x, clientY: G.mid.y, deltaY: -100 }));
          wh(); wh();
          if (!near(n2.v, 0.9)) problems.push('two notches of the wheel: velocity ' + n2.v + ' (expected 0.9)');
          if (pl.hist.length !== 4) problems.push('after a move, a pitch, a length and a run of the wheel: ' + pl.hist.length + ' undo steps (expected 4)');
          const empty = { x: G.left + 6.3 * G.beatPx, y: G.top + (G.topNote - 72 + 0.5) * G.rowPx };
          cv.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: empty.x, clientY: empty.y }));
          const added = pl.cfg.pat.notes[3];
          if (!added || !near(added.b, 6.25) || added.m !== 72 || !near(added.len, 0.25)) problems.push('double click on empty: ' + JSON.stringify(added) + ' (expected beat 6.25, note 72, a sixteenth)');
          else {
            const Ga = patEdGeom(added);
            cv.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: Ga.mid.x, clientY: Ga.mid.y }));
            if (pl.cfg.pat.notes.length !== 3) problems.push('double click on a note does not delete it');
          }
          G = patEdGeom(n0); pe('pointerdown', G.mid); pe('pointerup', G.mid, 0);                 // select
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
          if (pl.cfg.pat.notes.length !== 2 || pl.cfg.pat.notes.includes(n0)) problems.push('Delete does not remove the selected note');
          if (pl.hist.length !== 7) problems.push('seven gestures: ' + pl.hist.length + ' undo steps');
          const undoBtn = document.querySelector('.pat-top [data-pat="undo"]'), redoBtn = document.querySelector('.pat-top [data-pat="redo"]');
          if (undoBtn.disabled) problems.push('↶ off after editing');
          undoBtn.click();
          if (pl.cfg.pat.notes.length !== 3) problems.push('↶ does not bring the deleted note back');
          redoBtn.click();
          if (pl.cfg.pat.notes.length !== 2) problems.push('↷ does not delete it again');
          // on this screen the header's ↶ ↷ and Ctrl+Z / Ctrl+Y are the loop's too (the rack's history is the preset's)
          await frames();
          if ($('undoBtn').disabled) problems.push('the ↶ of the header is off with loop steps to undo');
          window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', key: 'z', ctrlKey: true, bubbles: true }));
          if (pl.cfg.pat.notes.length !== 3) problems.push('Ctrl+Z on the Pattern screen does not undo the loop');
          await frames();                                    // the header's buttons are repainted on the next frame
          $('redoBtn').click();
          if (pl.cfg.pat.notes.length !== 2) problems.push('the ↷ of the header does not redo the loop');
          if (!/2 notes/.test(document.querySelector('.pat-top [data-pat="info"]').textContent)) problems.push('the line above the grid: «' + document.querySelector('.pat-top [data-pat="info"]').textContent + '»');
          // zoom: in twice, a drag of one beat's width is one beat; Ctrl + wheel out; Fit; the pitch bar
          const z0 = pl.cfg.pat.notes[0], zb = z0.b, k0 = patEdGeom(z0).beatPx;
          patZoom('+'); patZoom('+');
          G = patEdGeom(z0);
          if (!(patView().zoomK > 0) || !(G.beatPx > k0 * 1.2)) problems.push('Zoom + does not zoom in (' + k0.toFixed(1) + ' → ' + G.beatPx.toFixed(1) + ' px per beat)');
          if (!(G.mid.x >= G.gridLeft && G.mid.x <= G.gridLeft + G.gridW)) patZoom('fit');   // (the note scrolled out of view: nothing to grab)
          G = patEdGeom(z0); dragBy(G.mid, -G.beatPx, 0);
          if (!near(z0.b, zb - 1)) problems.push('zoomed, a drag of one beat moves the note from ' + zb + ' to ' + z0.b);
          cv.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: G.gridLeft + 50, clientY: G.top + 50, deltaY: 100, ctrlKey: true }));
          if (!(patEdGeom(z0).beatPx < G.beatPx)) problems.push('Ctrl + wheel does not zoom out');
          patZoom('fit');
          if (patView().zoomK !== 0 || patView().scrollX !== 0 || Math.abs(patEdGeom(z0).beatPx - k0) > 0.01) problems.push('Fit does not go back to the whole loop');
          G = patEdGeom(z0);
          pe('pointerdown', { x: G.barX, y: G.barY(24) }); pe('pointerup', { x: G.barX, y: G.barY(24) }, 0);
          const tp = patView().top;
          if (!(tp >= 24 && tp < 24 + 60) || tp === G.topNote) problems.push('the pitch bar does not take the view to C1 (first row: note ' + tp + ', was ' + G.topNote + ')');
          document.dispatchEvent(new CustomEvent('part-changed', { detail: { i: sc.sel } })); await frames();   // back on the notes
          // the MAGNET (Quantize Off): a start 3 px from a bar line sticks to it; an end 4 px from the next note's start
          // sticks to it (legato); Ctrl inverts it (free); with Quantize on the switch is dimmed; its Off button turns it off
          {
            const wasMag = patMagnet(), keepPat = pl.cfg.pat;
            patMagnet(true); pl.cfg.quant = 0;
            pl.cfg.pat = { bars: 2, notes: [{ b: 0, len: 1, m: 60, v: 0.8 }, { b: 2.6, len: 0.5, m: 62, v: 0.8 }, { b: 4.3, len: 1, m: 64, v: 0.8 }] };
            const [A, B, C] = pl.cfg.pat.notes;
            document.dispatchEvent(new CustomEvent('part-changed', { detail: { i: sc.sel } })); await frames();
            let M = patEdGeom(C);
            if (!(M.beatPx > 45)) problems.push('magnet: the grid is too narrow to test it (' + M.beatPx.toFixed(1) + ' px per beat)');
            else {
              dragBy(M.mid, (4 - 4.3) * M.beatPx + 3, 0);
              if (!near(C.b, 4)) problems.push('magnet: a start dropped 3 px from the bar line lands at ' + C.b + ' (expected 4)');
              M = patEdGeom(A); dragBy(M.edge, (2.6 - 1) * M.beatPx - 4, 0);
              if (!near(A.len, 2.6)) problems.push('magnet: an end dropped 4 px before the next note is ' + A.len + ' long (expected 2.6: legato)');
              M = patEdGeom(B);
              const pc = (type, p, buttons = 1) => cv.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, pointerId: 9, button: 0, buttons, ctrlKey: true }));
              const dx = (3 - 2.6) * M.beatPx - 3, q = { x: M.mid.x + dx, y: M.mid.y };
              pc('pointerdown', M.mid); pc('pointermove', q); pc('pointerup', q, 0);
              if (!near(B.b, 2.6 + dx / M.beatPx)) problems.push('magnet: Ctrl + drag still sticks (' + B.b + ', expected ' + (2.6 + dx / M.beatPx).toFixed(4) + ')');
              pl.cfg.quant = 0.25; await frames();
              if (!$('patMagnetCtl').classList.contains('dep-off')) problems.push('magnet: the switch is not dimmed with Quantize on');
              pl.cfg.quant = 0; await frames();
              if ($('patMagnetCtl').classList.contains('dep-off')) problems.push('magnet: the switch stays dimmed with Quantize Off');
              $('patMagnetCtl').querySelector('[data-v="off"]').click();
              if (patMagnet()) problems.push('magnet: its Off button does not turn it off');
            }
            patMagnet(wasMag); pl.cfg.quant = 0.25; pl.cfg.pat = keepPat;
          }
          // armed for a take: the grid does not edit
          const m1 = pl.cfg.pat.notes[0], b1 = m1.b, p1 = m1.m;
          document.querySelector('.pat-top [data-pat="rec"]').click();
          G = patEdGeom(m1); dragBy(G.mid, G.beatPx, -G.rowPx);
          if (!near(m1.b, b1) || m1.m !== p1) problems.push('the grid edits while a take is armed');
          document.querySelector('.pat-top [data-pat="rec"]').click();
          if (patRecording()) problems.push('● on the Pattern screen does not cancel the armed take');
          // a player on another mode: writing a note puts it on Pattern
          pl.setMode('root'); pl.cfg.pat = null;
          document.dispatchEvent(new CustomEvent('part-changed', { detail: { i: sc.sel } })); await frames();
          const Ge = patEdGeom({ b: 0, len: 1, m: 60, v: 1 });
          cv.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: Ge.left + 1.1 * Ge.beatPx, clientY: Ge.top + (Ge.topNote - 60 + 0.5) * Ge.rowPx }));
          if (pl.cfg.mode !== 'pattern' || !pl.cfg.pat || pl.cfg.pat.notes.length !== 1 || pl.cfg.pat.notes[0].m !== 60 || !near(pl.cfg.pat.notes[0].b, 1)) problems.push('a double click on an empty grid does not write the first note: ' + pl.cfg.mode + ' ' + JSON.stringify(pl.cfg.pat));
        }
        pl.setMode(keep.mode); Object.assign(pl.cfg, keep); pl.clearHist();
        document.dispatchEvent(new CustomEvent('part-changed', { detail: { i: sc.sel } }));
      }
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally {
      if (!wasOn && isOn()) {
        showScreen('pattern'); $('partsBtn').click();
        if (currentScreen() !== 'sequencing') problems.push('Parts off while on the Pattern screen: it stays on «' + currentScreen() + '» (expected Sequencing)');
      }
      showScreen(before);
    }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }

  {
    // The Pattern screen's SELECTION (Pattern 2.0, P1): a rubber band takes the notes it touches; dragging one of them
    // moves the whole block (in time on the grid and in pitch); the block stops whole at the loop's start, a chord never
    // gets out of shape; ↓ a semitone, Shift+↑ an octave, → a grid step; Ctrl+D copies the block right after itself and
    // selects the copies; Shift+click adds and takes out; Alt + drag leaves a copy behind; the wheel over a selected note
    // is the velocity of all; Ctrl+A takes the whole loop and Delete deletes it; a click on empty lets go; every gesture
    // is ONE undo step and ↶ brings the deleted block back.
    const NAME = 'pattern editor: selection (rubber band · the block moves whole and stops whole · arrows · Ctrl+D · Shift+click · Alt + drag copies · wheel · Ctrl+A · Delete · one undo step each)';
    const wait = ms => new Promise(r => setTimeout(r, ms)), isOn = () => document.body.classList.contains('parts');
    const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const $ = id => document.getElementById(id), problems = [], wasOn = isOn(), before = currentScreen();
    try {
      if (!wasOn) { $('partsBtn').click(); for (let i = 0; i < 50 && !isOn(); i++) await wait(100); }
      const sc = getScene();
      if (!sc) problems.push('the Parts do not turn on');
      else {
        const pl = sc.conductor.players[sc.sel], keep = { ...pl.cfg }, cv = $('patEd');
        showScreen('pattern');
        pl.setMode('pattern'); pl.clearHist(); pl.cfg.quant = 0.25;
        pl.cfg.pat = { bars: 2, notes: [{ b: 0.03, len: 1, m: 60, v: 0.5 }, { b: 0.02, len: 1, m: 64, v: 0.5 }, { b: 0.04, len: 1, m: 67, v: 0.5 },
                                         { b: 2.48, len: 0.5, m: 62, v: 0.5 }, { b: 5, len: 1, m: 69, v: 0.5 }] };
        const [c0, c1, c2, d0, a0] = pl.cfg.pat.notes, chord = [c0, c1, c2];
        document.dispatchEvent(new CustomEvent('part-changed', { detail: { i: sc.sel } }));
        await frames();
        const opt = (o = {}) => ({ bubbles: true, cancelable: true, pointerId: 9, button: 0, ...o });
        const pe = (type, p, o = {}) => cv.dispatchEvent(new PointerEvent(type, opt({ clientX: p.x, clientY: p.y, buttons: type === 'pointerup' ? 0 : 1, ...o })));
        const dragTo = (p, q, o = {}) => { pe('pointerdown', p, o); pe('pointermove', { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, o); pe('pointermove', q, o); pe('pointerup', q, o); };
        const click = (p, o = {}) => { pe('pointerdown', p, o); pe('pointerup', p, o); };
        const keyDown = (key, o = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...o }));
        const near = (a, b) => Math.abs(a - b) < 1e-6;
        const selOf = () => patEdSelection();
        const same = (a, b) => a.length === b.length && a.every(x => b.includes(x));
        let G = patEdGeom(c0);
        const cell = (beat, m) => ({ x: G.left + beat * G.beatPx, y: G.top + (G.topNote - m + 0.5) * G.rowPx });
        if (!G || !(G.beatPx > 20)) problems.push('the grid has no size: ' + JSON.stringify(G));
        else {
          // rubber band from empty space over the chord (beats 0.5–1.5, notes 59–72): the chord, not the D at 2.5
          dragTo(cell(1.5, 72), cell(0.5, 59));
          if (!same(selOf(), chord)) problems.push('the rubber band selects ' + selOf().map(n => n.m).join(' ') + ' (expected 60 64 67)');
          if (pl.hist.length !== 0) problems.push('a rubber band is an undo step');
          // drag the E a beat right and two semitones up: the whole chord goes, on the grid
          G = patEdGeom(c1); dragTo(G.mid, { x: G.mid.x + G.beatPx, y: G.mid.y - 2 * G.rowPx });
          if (!chord.every(n => near(n.b, 1)) || c0.m !== 62 || c1.m !== 66 || c2.m !== 69) problems.push('dragging the block: ' + JSON.stringify(chord) + ' (expected all at beat 1, notes 62 66 69)');
          if (pl.hist.length !== 1) problems.push('a block drag is ' + pl.hist.length + ' undo steps');
          // five beats to the left: it stops whole at the loop's start
          G = patEdGeom(c0); dragTo(G.mid, { x: G.mid.x - 5 * G.beatPx, y: G.mid.y });
          if (!chord.every(n => near(n.b, 0)) || c1.m - c0.m !== 4 || c2.m - c0.m !== 7) problems.push('the block at the loop\'s start: ' + JSON.stringify(chord) + ' (expected all at 0, the chord whole)');
          // arrows: ↓ a semitone, Shift+↑ an octave, → a sixteenth
          keyDown('ArrowDown'); keyDown('ArrowUp', { shiftKey: true }); keyDown('ArrowRight');
          if (c0.m !== 73 || c1.m !== 77 || c2.m !== 80 || !chord.every(n => near(n.b, 0.25))) problems.push('arrows: ' + JSON.stringify(chord) + ' (expected 73 77 80 at beat 0.25)');
          if (pl.hist.length !== 5) problems.push('two drags and three arrows: ' + pl.hist.length + ' undo steps (expected 5)');
          // a held arrow (repeat) is still one step
          keyDown('ArrowDown'); keyDown('ArrowDown', { repeat: true }); keyDown('ArrowUp', { repeat: true }); keyDown('ArrowUp', { repeat: true });
          if (pl.hist.length !== 6 || c0.m !== 73) problems.push('a held arrow: ' + pl.hist.length + ' undo steps, note ' + c0.m + ' (expected 6 and 73)');
          // Ctrl+D: a copy right after the block (it is a beat long: at 1.25), and the copies are the selection
          keyDown('d', { code: 'KeyD', ctrlKey: true });
          const cps = pl.cfg.pat.notes.slice(5);
          if (pl.cfg.pat.notes.length !== 8 || !cps.every(n => near(n.b, 1.25)) || cps.map(n => n.m).join() !== '73,77,80') problems.push('Ctrl+D: ' + JSON.stringify(cps) + ' (expected 73 77 80 at beat 1.25)');
          if (!same(selOf(), cps)) problems.push('after Ctrl+D the copies are not the selection');
          // Shift+click adds the D, and takes it out again
          G = patEdGeom(d0); click(G.mid, { shiftKey: true });
          if (selOf().length !== 4 || !selOf().includes(d0)) problems.push('Shift+click does not add a note to the selection');
          click(G.mid, { shiftKey: true });
          if (selOf().length !== 3 || selOf().includes(d0)) problems.push('Shift+click on a selected note does not take it out');
          // Alt + drag: the copies stay at 1.25 and the block goes a beat later
          G = patEdGeom(cps[0]); dragTo(G.mid, { x: G.mid.x + G.beatPx, y: G.mid.y }, { altKey: true });
          const at125 = pl.cfg.pat.notes.filter(n => near(n.b, 1.25)).map(n => n.m).sort().join();
          if (pl.cfg.pat.notes.length !== 11 || !cps.every(n => near(n.b, 2.25)) || at125 !== '73,77,80') problems.push('Alt + drag does not leave a copy behind: ' + JSON.stringify(pl.cfg.pat.notes));
          // the wheel over a selected note: all of them
          G = patEdGeom(cps[0]);
          cv.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: G.mid.x, clientY: G.mid.y, deltaY: -100 }));
          if (!cps.every(n => near(n.v, 0.55))) problems.push('the wheel over a selected note: velocities ' + cps.map(n => n.v).join(' ') + ' (expected 0.55 each)');
          // Ctrl+A, Delete, ↶
          const steps = pl.hist.length;
          keyDown('a', { code: 'KeyA', ctrlKey: true });
          if (selOf().length !== 11) problems.push('Ctrl+A selects ' + selOf().length + ' of 11');
          keyDown('Delete');
          if (pl.cfg.pat.notes.length !== 0 || selOf().length) problems.push('Delete leaves ' + pl.cfg.pat.notes.length + ' notes');
          if (pl.hist.length !== steps + 1) problems.push('Delete of a block is ' + (pl.hist.length - steps) + ' undo steps');
          document.querySelector('.pat-top [data-pat="undo"]').click();
          if (pl.cfg.pat.notes.length !== 11) problems.push('↶ does not bring the deleted block back');
          // a click on empty lets go
          await frames();
          const n0 = pl.cfg.pat.notes[0];
          G = patEdGeom(n0); click(G.mid);
          if (selOf().length !== 1) problems.push('a click on a note does not select only it');
          click(cell(7.5, n0.m));
          if (selOf().length) problems.push('a click on empty space does not let the selection go');
        }
        pl.setMode(keep.mode); Object.assign(pl.cfg, keep); pl.clearHist();
        document.dispatchEvent(new CustomEvent('part-changed', { detail: { i: sc.sel } }));
      }
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally {
      if (!wasOn && isOn()) { showScreen('design'); $('partsBtn').click(); }
      showScreen(before);
    }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }

  {
    // The loop's operations (Pattern 2.0, P2): ×2 doubles it with a copy of itself — the notes beyond the end move with
    // it and stay beyond, and a note played a hair before the 1 (it sounds on the 1) is written at 0 so it does not end
    // up in the middle —; Rotate ◂ ▸ and Ctrl + ← → shift the whole loop a grid step, coming round at the ends (Off: a
    // sixteenth, keeping the timing as played); one undo step each, a held key one too; ×2 is off past 16 bars.
    const NAME = 'pattern loop operations (×2 with the notes beyond and the early 1 · Rotate on the grid and round the ends · Off keeps the timing · Ctrl + ← → · one undo step each · ×2 off past 16 bars)';
    const wait = ms => new Promise(r => setTimeout(r, ms)), isOn = () => document.body.classList.contains('parts');
    const $ = id => document.getElementById(id), problems = [], wasOn = isOn(), before = currentScreen();
    try {
      if (!wasOn) { $('partsBtn').click(); for (let i = 0; i < 50 && !isOn(); i++) await wait(100); }
      const sc = getScene();
      if (!sc) problems.push('the Parts do not turn on');
      else {
        const pl = sc.conductor.players[sc.sel], keep = { ...pl.cfg };
        showScreen('pattern');
        pl.setMode('pattern'); pl.clearHist(); pl.cfg.quant = 0.25;
        pl.cfg.pat = { bars: 1, notes: [{ b: 0.02, len: 1, m: 60, v: 0.8 }, { b: 1.5, len: 0.5, m: 62, v: 0.8 }, { b: 3.95, len: 0.5, m: 64, v: 0.8 }, { b: 5, len: 1, m: 65, v: 0.8 }] };
        document.dispatchEvent(new CustomEvent('part-changed', { detail: { i: sc.sel } }));
        const [A, B, W, X] = pl.cfg.pat.notes, btn = k => document.querySelector('.pat-top [data-pat="' + k + '"]');
        const near = (a, b) => Math.abs(a - b) < 1e-6, bs = () => pl.cfg.pat.notes.map(n => +n.b.toFixed(3)).join(' ');
        const keyDown = (key, o = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...o }));
        if (!btn('x2') || !btn('rot-') || !btn('rot+')) problems.push('×2 or Rotate missing from the Pattern screen');
        else {
          btn('x2').click();
          if (pl.cfg.pat.bars !== 2 || bs() !== '0.02 1.5 0 9 4.02 5.5 4') problems.push('×2: ' + pl.cfg.pat.bars + ' bars, beats ' + bs() + ' (expected 2 bars, 0.02 1.5 0 9 4.02 5.5 4)');
          btn('rot+').click();
          if (bs() !== '0.25 1.75 0.25 9 4.25 5.75 4.25') problems.push('▸: beats ' + bs() + ' (expected 0.25 1.75 0.25 9 4.25 5.75 4.25)');
          btn('rot-').click();
          keyDown('ArrowLeft', { ctrlKey: true });
          if (!near(A.b, 7.75) || !near(B.b, 1.25) || !near(W.b, 7.75) || !near(X.b, 9)) problems.push('◂ and Ctrl+←: beats ' + bs() + ' (expected A and the early 1 round the end at 7.75, B at 1.25, the one beyond at 9)');
          keyDown('ArrowLeft', { ctrlKey: true, repeat: true });
          if (pl.hist.length !== 4) problems.push('×2, ▸, ◂, Ctrl+← and a held Ctrl+←: ' + pl.hist.length + ' undo steps (expected 4)');
          for (let i = 0; i < 4; i++) btn('undo').click();
          if (pl.cfg.pat.bars !== 1 || bs() !== '0.02 1.5 3.95 5') problems.push('four ↶ do not bring the loop back: ' + pl.cfg.pat.bars + ' bars, ' + bs());
          pl.cfg.quant = 0; pl.cfg.pat.notes[0].b = 0.03; btn('rot+').click();
          if (!near(pl.cfg.pat.notes[0].b, 0.28)) problems.push('Off: ▸ moves 0.03 to ' + pl.cfg.pat.notes[0].b + ' (expected 0.28, a sixteenth, the timing kept)');
          pl.cfg.pat.bars = 9; document.dispatchEvent(new CustomEvent('pattern-edited'));
          if (!btn('x2').disabled || pl.doublePat()) problems.push('×2 works on a loop of 9 bars (more than 16)');
          const fb = document.querySelector('.pat-top [data-pat="follow"] [data-f="degree"]');   // Follow (P4): the selector writes the player's cfg and shows it
          if (!fb) problems.push('no Follow on the Pattern screen');
          else { fb.click(); if (pl.cfg.follow !== 'degree' || !fb.classList.contains('active')) problems.push('Follow Degree: cfg ' + pl.cfg.follow); }
        }
        pl.setMode(keep.mode); Object.assign(pl.cfg, keep); pl.clearHist();
        document.dispatchEvent(new CustomEvent('part-changed', { detail: { i: sc.sel } }));
      }
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally {
      if (!wasOn && isOn()) { showScreen('design'); $('partsBtn').click(); }
      showScreen(before);
    }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }

  {
    // Copy and paste between parts (Pattern 2.0, P3): Copy with nothing selected takes the whole loop; Ctrl+V in a part
    // without a loop gives it one as long as the original, puts its player on Pattern and selects what was pasted (so
    // Shift+↓ takes it an octave down, and the original does not move); Copy with a selection takes only that; pasting
    // ADDS; notes beyond a shorter loop are kept and said; one undo step each.
    const NAME = 'pattern copy and paste between parts (the whole loop or the selection · a part without a loop takes one · added, selected, independent of the original · beyond a shorter loop · one undo step)';
    const wait = ms => new Promise(r => setTimeout(r, ms)), isOn = () => document.body.classList.contains('parts');
    const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const $ = id => document.getElementById(id), problems = [], wasOn = isOn(), before = currentScreen();
    let sc = null, keeps = null, sel0 = 0;
    try {
      if (!wasOn) { $('partsBtn').click(); for (let i = 0; i < 50 && !isOn(); i++) await wait(100); }
      sc = getScene();
      if (!sc || sc.conductor.players.length < 2) problems.push('no scene with two parts');
      else {
        sel0 = sc.sel;
        const P = sc.conductor.players, pick = i => document.querySelector('#partSel button[data-p="' + i + '"]').click();
        keeps = P.map(p => ({ ...p.cfg }));
        showScreen('pattern');
        pick(0);
        const p0 = P[0], p1 = P[1];
        p0.setMode('pattern'); p0.clearHist(); p0.cfg.quant = 0.25;
        p0.cfg.pat = { bars: 1, notes: [{ b: 0.02, len: 1, m: 60, v: 0.8 }, { b: 0, len: 1, m: 64, v: 0.7 }, { b: 0.03, len: 1, m: 67, v: 0.6 }, { b: 2, len: 1, m: 62, v: 0.5 }] };
        p1.setMode('root'); p1.cfg.pat = null; p1.clearHist();
        document.dispatchEvent(new CustomEvent('part-changed', { detail: { i: 0 } })); await frames();
        const keyDown = (key, o = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...o }));
        const ms = p => p.cfg.pat ? p.cfg.pat.notes.map(n => n.m).join(' ') : '–';
        document.querySelector('.pat-top [data-patclip="copy"]').click();             // nothing selected: the whole loop
        pick(1); await frames();
        keyDown('v', { code: 'KeyV', ctrlKey: true });
        if (p1.cfg.mode !== 'pattern' || !p1.cfg.pat || p1.cfg.pat.bars !== 1 || ms(p1) !== '60 64 67 62') problems.push('Ctrl+V in a part without a loop: ' + p1.cfg.mode + ', ' + JSON.stringify(p1.cfg.pat));
        else {
          if (p1.cfg.pat.notes[0].b !== 0.02) problems.push('the paste does not keep the timing as played: ' + p1.cfg.pat.notes[0].b);
          if (patEdSelection().length !== 4) problems.push('the pasted notes are not the selection (' + patEdSelection().length + ')');
          keyDown('ArrowDown', { shiftKey: true });
          if (ms(p1) !== '48 52 55 50' || ms(p0) !== '60 64 67 62') problems.push('an octave down after pasting: part 2 ' + ms(p1) + ', part 1 ' + ms(p0) + ' (expected 48 52 55 50, and the original untouched)');
          if (p1.hist.length !== 2) problems.push('paste and an octave: ' + p1.hist.length + ' undo steps (expected 2)');
          // Copy with a selection: only that (Ctrl+A, and Shift+click takes the D out), and pasting adds
          document.dispatchEvent(new CustomEvent('part-changed', { detail: { i: 1 } })); await frames();   // the view on the notes, an octave down
          keyDown('a', { code: 'KeyA', ctrlKey: true });
          const G = patEdGeom(p1.cfg.pat.notes[3]);
          const pe = (type, o) => $('patEd').dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 9, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: G.mid.x, clientY: G.mid.y, ...o }));
          pe('pointerdown', { shiftKey: true }); pe('pointerup', { shiftKey: true });
          keyDown('c', { code: 'KeyC', ctrlKey: true });
          keyDown('v', { code: 'KeyV', ctrlKey: true });
          if (ms(p1) !== '48 52 55 50 48 52 55') problems.push('copy of a selection and paste: ' + ms(p1) + ' (expected the chord added: 48 52 55 50 48 52 55)');
          // beyond a shorter loop: a note at beat 5 of a 2-bar loop pasted in a 1-bar one is kept, not selected, and said
          p1.cfg.pat = { bars: 2, notes: [{ b: 5, len: 1, m: 70, v: 0.8 }] }; document.dispatchEvent(new CustomEvent('pattern-changed'));
          keyDown('a', { code: 'KeyA', ctrlKey: true }); keyDown('c', { code: 'KeyC', ctrlKey: true });
          pick(0); await frames();
          const h0 = p0.hist.length;
          keyDown('v', { code: 'KeyV', ctrlKey: true });
          if (p0.cfg.pat.notes.length !== 5 || patEdSelection().length !== 0 || !/beyond/.test($('patEdNote').textContent)) problems.push('a paste beyond the loop: ' + p0.cfg.pat.notes.length + ' notes, ' + patEdSelection().length + ' selected, «' + $('patEdNote').textContent + '»');
          document.querySelector('.pat-top [data-pat="undo"]').click();
          if (p0.cfg.pat.notes.length !== 4 || p0.hist.length !== h0) problems.push('↶ does not take the paste out');
        }
      }
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally {
      if (sc && keeps) {
        sc.conductor.players.forEach((p, i) => { p.setMode(keeps[i].mode); Object.assign(p.cfg, keeps[i]); p.clearHist(); });
        const b = document.querySelector('#partSel button[data-p="' + sel0 + '"]'); if (b) b.click();
      }
      if (!wasOn && isOn()) { showScreen('design'); $('partsBtn').click(); }
      showScreen(before);
    }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }

  {
    // Arrangement and scenes (Roadmap 4.0 · C3): (1) energy: bounded, starts at
    // energy − sway/2 and peaks halfway through the cycle; a part with a high
    // threshold is silent at the start and comes in at the peak; the surprise is
    // deterministic; (2) scene JSON: export → alter → import gives back
    // exactly what was exported (room, conductor, parts); (3) same seed
    // ⇒ same SAMPLES: two offline renders of the same scene (the randomness of the
    // offline engine is seeded, Roadmap 7.0 · 7.1) match
    // down to the LAST BIT (WebAudio sums a node's inputs in an order
    // that depends on memory addresses: differences ~1e-7, −140 dB), and
    // with another seed they really differ; (4) the repo's demo scene
    // loads and sounds.
    body.appendChild(el('st-cat', 'Arrangement and scenes'));
    let r;
    try {
      const problems = [];
      const fake = { seed: 3 }, arr = new Arrangement(fake);
      Object.assign(arr.cfg, { energy: 0.6, sway: 0.6, cycle: 16, surprise: 0 });
      const E0 = arr.energyAt(0), E8 = arr.energyAt(8), Emax = Math.max(...[...Array(64)].map((_, b) => arr.energyAt(b))), Emin = Math.min(...[...Array(64)].map((_, b) => arr.energyAt(b)));
      if (!(Math.abs(E0 - 0.3) < 1e-9 && Math.abs(E8 - 0.9) < 1e-9)) problems.push('energy: E(0)=' + E0.toFixed(3) + ' E(8)=' + E8.toFixed(3));
      if (Emin < 0 || Emax > 1) problems.push('energy outside [0,1]');
      const pc = { threshold: 0.85 };
      if (arr.stateAt(0, 0, pc).active || !arr.stateAt(8, 0, pc).active) problems.push('threshold: the part does not go quiet/come in where it should');
      arr.cfg.surprise = 1;
      const rests = [...Array(40)].map((_, b) => arr.rest(b, 1)), rests2 = [...Array(40)].map((_, b) => arr.rest(b, 1));
      const nRest = rests.filter(Boolean).length;
      if (rests.join() !== rests2.join()) problems.push('surprise not deterministic');
      if (!(nRest >= 3 && nRest <= 20)) problems.push('surprise: ' + nRest + ' rests out of 40 (expected ~10)');
      // (2)-(4): offline scene
      const presets = [FX.kick808, FX.squareLead, { ...FX.glassPad, a: 0.01, r: 0.2 }, FX.pluckBass];
      const conf = cd => {
        Object.assign(cd.harmony, { root: 4, scale: 'dorian', prog: [1, 4], bars: 1, mode: 'list' });
        Object.assign(cd.arr.cfg, { energy: 0.6, sway: 0.6, cycle: 2, open: 1, surprise: 0.3 });
        const [p1, p2, p3, p4] = cd.players;
        p1.setMode('pulse');   Object.assign(p1.cfg, { k: 4, n: 16, threshold: 0.4 });
        p2.setMode('melody'); Object.assign(p2.cfg, { density: 0.7, rest: 0.1 });
        p3.setMode('chord');  Object.assign(p3.cfg, { notes: 3, threshold: 0.2 });
        p4.setMode('root');    Object.assign(p4.cfg, { every: 1, fifth: 1 });
      };
      const secs = 4.0;
      const render = async seed => {
        const ctx = new OfflineAudioContext(2, Math.ceil(SR * secs), SR);
        const sc = await createScene(ctx, presets, { roomS: { bpm: 120 } });
        conf(sc.conductor); sc.conductor.setSeed(seed); sc.conductor.scheduleAll(secs);
        return { sc, buf: await ctx.startRendering() };
      };
      const A = await render(11), B = await render(11), C = await render(12);
      const aA = analyze(A.buf);
      if (aA.bad) problems.push('NaN/Inf'); if (aA.peak > 1) problems.push('clipping'); if (aA.peak <= SILENCE) problems.push('silence');
      const cmp = (x, y) => { const a = x.getChannelData(0), b = y.getChannelData(0); let n = 0, mx = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > 0) { n++; if (d > mx) mx = d; } } return { n, mx }; };
      const dAB = cmp(A.buf, B.buf), dAC = cmp(A.buf, C.buf);
      if (!(dAB.mx < 1e-5)) problems.push('same seed, different renders (' + dAB.n + ' samples, max ' + dAB.mx.toExponential(2) + ')');
      if (!(dAC.mx > 1e-3)) problems.push('another seed, identical render (max ' + dAC.mx.toExponential(2) + ')');
      // macro: with Open 1 the energy moves the filters' detune
      const cents0 = A.sc.conductor.arr.macroCents(0), cents1 = A.sc.conductor.arr.macroCents(1);
      if (!(cents0 < -400 && cents1 > 500)) problems.push('Open macro: ' + cents0.toFixed(0) + ' / ' + cents1.toFixed(0) + ' ct');   // E 0.3 → −480 · E 0.9 → +960
      // JSON round trip on scene A
      const sc = A.sc, strip = j => { const o = JSON.parse(JSON.stringify(j)); delete o.date; return JSON.stringify(o); };
      sc.parts[1].pan = -0.4; sc.parts[3].mute = true; sc.roomCfg.fb = 0.61; sc.parts[1].label = 'My Pad';   // a part's own name travels with the scene
      const J1 = sceneToJSON(sc);
      sc.parts[1].label = '';
      sc.conductor.setSeed(1); Object.assign(sc.conductor.harmony, { root: 0, scale: 'major', prog: [1], bars: 2 });
      Object.assign(sc.conductor.arr.cfg, { energy: 0.1, cycle: 8 }); sc.conductor.players.forEach(p => { p.cfg.mode = 'off'; p.cfg.threshold = 0; });
      sc.parts[1].pan = 0; sc.parts[3].mute = false; sc.roomCfg.fb = 0.2; sc.S.reverbSize = 1.0;
      sc.parts[0].engine.set('cutoff', 555);
      const J2 = sceneToJSON(sc);
      if (strip(J1) === strip(J2)) problems.push('altering the scene does not change its JSON');
      applySceneJSON(sc, JSON.parse(JSON.stringify(J1)));
      const J3 = sceneToJSON(sc); disposeScene(B.sc); disposeScene(C.sc);
      if (strip(J3) !== strip(J1)) problems.push('scene JSON: the round trip is not exact');
      if (sc.parts[0].engine.S.cutoff !== J1.parts[0].state.cutoff) problems.push('import does not restore the part state');
      if (sc.parts[1].label !== 'My Pad' || sc.parts[0].label !== '' || J1.parts[0].label !== undefined) problems.push('a part\u2019s own name: «' + sc.parts[1].label + '» after the round trip (expected «My Pad»; none on the others)');
      // (4) the repo scenes (scenes/*.json): they load, their presets are
      // applied, they sound with no NaN or clipping, everything emitted is in their scale and
      // the part reserved for the player («keys») is selected and has its player off
      const peaks = [];
      for (const sceneName of REPO_SCENES) {
        const j = await (await fetch('scenes/' + sceneName + '.json', { cache: 'no-store' })).json();
        const SECS = 16;   // long enough for the players with a threshold to come in (the peaks are logged: the scenes are levelled by them)
        const ctxD = new OfflineAudioContext(2, Math.ceil(SR * SECS), SR);
        const scD = await createScene(ctxD, []);
        applySceneJSON(scD, j);
        if (j.keys && (scD.sel !== j.keys - 1 || scD.conductor.players[j.keys - 1].cfg.mode !== 'off')) problems.push(sceneName + ': the keys part is not selected or its player is on');
        if (j.parts.some(p => p.preset && !factoryPreset(p.preset))) problems.push(sceneName + ': a preset name is not in the bank');
        scD.conductor.players.forEach(p => { p.log = []; });
        scD.conductor.scheduleAll(SECS);
        const aD = analyze(await ctxD.startRendering());
        peaks.push(sceneName + ' ' + dB(aD.peak));
        if (aD.bad) problems.push(sceneName + ': NaN/Inf'); if (aD.peak > 1) problems.push(sceneName + ': clipping'); if (aD.peak <= SILENCE) problems.push(sceneName + ' silent (' + dB(aD.peak) + ')');
        if (scD.parts.map(p => p.presetName).join('|') !== j.parts.map(p => p.preset).join('|')) problems.push(sceneName + ': preset names not applied');
        const scaleSet = scD.conductor.harmony.scaleSet(), ons = scD.conductor.players.flatMap(p => p.log.filter(x => x[1] === 'on'));
        if (!ons.length) problems.push(sceneName + ': no player emits');
        if (ons.some(x => !scaleSet.has(((x[2] % 12) + 12) % 12))) problems.push(sceneName + ': notes outside the scale');
        disposeScene(scD);   // a scene is five Rooms (each part its own, and the mixer's): eight of them piled up bring the page down
      }
      console.log('scenes: E(0)', E0.toFixed(2), 'E(8)', E8.toFixed(2), '· surprises', nRest + '/40', '· A=B max', dAB.mx.toExponential(1), '· A≠C max', dAC.mx.toExponential(1), '· macro', cents0.toFixed(0) + '/' + cents1.toFixed(0), 'ct · peaks', peaks.join(' · '));
      r = { name: 'arrangement and scenes (energy · threshold · surprise · JSON round trip · same seed = same samples · demo)', peak: aA.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'arrangement and scenes (energy · threshold · surprise · JSON round trip · same seed = same samples · demo)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2) + ' @ ' + String(e2 && e2.stack || '').split('\n').slice(1, 3).join(' | ')] };
    }
    push(r);
  }

  {
    // Seeded randomness in offline renders (Roadmap 7.0 · 7.1): a state
    // with ALL the engine's randomness — free phases of the FM modulator and the unison,
    // supersaw, worklet drift, noise, reverb IR, Life and Bite of the
    // Vocal, S&H per note — rendered twice gives the same samples (except
    // for WebAudio's summing order, ~1e-7); with another seed (seedRender)
    // it sounds different; and outside an offline render the randomness is Math.random.
    body.appendChild(el('st-cat', 'Seeded randomness'));
    const NAME = 'seeded offline randomness (two renders = same samples · another seed ≠ · live Math.random)';
    let r;
    try {
      const problems = [];
      loadState({ waveA: 'sine', fmIndex: 3, fmRatio: 2, uniVoices: '3', drift: 8, waveB: 'supersaw', levelB: 0.5,
                  noise: 0.3, reverbMix: 0.3, vocAmt: 0.6, vocLife: 0.5, vocAtk: 0.8, mx1src: 'rnd', mx1dst: 'cutoff', mx1amt: 0.5 });
      const S = structuredClone(engine.S);
      const render = async seed => {
        const ctx = new OfflineAudioContext(2, Math.ceil(SR * 1.2), SR);
        if (seed !== undefined) seedRender(ctx, seed);
        const eng = new AudioEngine(); eng.S = structuredClone(S);
        await eng.init(ctx);
        eng.noteOn('t1', NOTE1, 1); eng.noteOn('t2', NOTE2, 0.8);
        ctx.suspend(0.6).then(() => { eng.noteOff('t1'); eng.noteOff('t2'); ctx.resume(); });
        return ctx.startRendering();
      };
      const A = await render(), B = await render(), C = await render(12345);
      const cmp = (x, y) => { let mx = 0; for (let ch = 0; ch < 2; ch++) { const a = x.getChannelData(ch), b = y.getChannelData(ch); for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > mx) mx = d; } } return mx; };
      const aA = analyze(A), dAB = cmp(A, B), dAC = cmp(A, C);
      if (aA.bad) problems.push('NaN/Inf'); if (aA.peak <= SILENCE) problems.push('silence');
      if (!(dAB < 1e-5)) problems.push('same seed, different renders (max ' + dAB.toExponential(2) + ')');
      if (!(dAC > 1e-2)) problems.push('another seed, identical render (max ' + dAC.toExponential(2) + ')');
      if (ctxRandom({}) !== Math.random) problems.push('outside an offline render the randomness is not Math.random');
      console.log('seeded randomness: A=B max', dAB.toExponential(1), '· A≠C max', dAC.toExponential(1));
      r = { name: NAME, peak: aA.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Plate reverb (Roadmap 4.0 · A2): impulse response of a Room in
    // «plate» mode: (1) no NaN, bounded peak; (2) the tail DECAYS
    // monotonically (RMS over 250 ms windows) and is still alive at 1.5 s with Size 3;
    // (3) Size 0.5 leaves much less tail than Size 3 (the RT60 follows the knob);
    // (4) L and R decorrelated (|corr| < 0.6 between 0.2 and 1.2 s: two sets of
    // taps from the same tank); (5) the DENSITY grows — between 100 and 120 ms
    // there are more «live» samples than in the first 20 ms (the allpasses
    // multiply the reflections: something a noise IR does not do); (6) a
    // preset in «plate» sounds different than in «hall» (the switch exists).
    body.appendChild(el('st-cat', 'Plate reverb'));
    let r;
    try {
      const problems = [];
      const ir = async (size, damp = 0.3) => {
        const ctx = new OfflineAudioContext(2, Math.ceil(SR * 2.5), SR);
        await loadWorklets(ctx);
        const S = makeDefaultState(); Object.assign(S, { reverbType: 'plate', reverbSize: size, reverbDamp: damp, reverbPre: 0 });
        const room = new Room(ctx, S, { master: 1 });
        const b = ctx.createBuffer(1, 8, SR); b.getChannelData(0)[0] = 1;
        const src = ctx.createBufferSource(); src.buffer = b; src.connect(room.revIn); src.start(0);
        return ctx.startRendering();
      };
      const big = await ir(3), small = await ir(0.5);
      const a = analyze(big);
      if (a.bad) problems.push('NaN/Inf');
      if (a.peak > 1.5) problems.push('excessive peak (' + dB(a.peak) + ')');
      if (a.peak <= SILENCE) problems.push('the plate does not respond to the impulse');
      const rmsW = (buf, ch, t0, t1) => { const d = buf.getChannelData(ch), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
        let s = 0; for (let i = i0; i < i1; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
      const env = [...Array(9)].map((_, i) => rmsW(big, 0, 0.25 * i + 0.25, 0.25 * i + 0.5));   // 0.25 … 2.5 s
      for (let i = 1; i < env.length; i++) if (env[i] > env[i - 1] * 1.1) { problems.push('the tail does not decay (window ' + i + ': ' + dB(env[i]) + ' after ' + dB(env[i - 1]) + ')'); break; }
      if (!(env[3] > 1e-4 * HR)) problems.push('Size 3: tail dead at 1 s (' + dB(env[3]) + ')');
      const tailS = rmsW(small, 0, 1.0, 1.25);
      if (!(env[3] > 5 * tailS)) problems.push('Size does not govern the RT (' + dB(env[3]) + ' vs ' + dB(tailS) + ')');
      let corr = 0;
      { const L = big.getChannelData(0), R = big.getChannelData(1), i0 = Math.floor(0.2 * SR), i1 = Math.floor(1.2 * SR);
        let sl = 0, sr = 0, sx = 0; for (let i = i0; i < i1; i++) { sl += L[i] * L[i]; sr += R[i] * R[i]; sx += L[i] * R[i]; }
        corr = sx / Math.max(1e-12, Math.sqrt(sl * sr));
        if (!(Math.abs(corr) < 0.6)) problems.push('L/R too similar (corr ' + corr.toFixed(2) + ')'); }
      let early = 0, late = 0;
      { const d = big.getChannelData(0), thr = a.peak * 0.01;
        const alive = (t0, t1) => { let n = 0; for (let i = Math.floor(t0 * SR); i < Math.floor(t1 * SR); i++) if (Math.abs(d[i]) > thr) n++; return n; };
        early = alive(0.001, 0.021); late = alive(0.1, 0.12);
        if (!(late > early)) problems.push('the density does not grow (' + early + ' → ' + late + ' live samples)'); }
      loadState({ ...FX.platePad, reverbType: 'hall' });
      const bHall = await renderBuf(structuredClone(engine.S));
      loadState(FX.platePad);
      const bPlate = await renderBuf(structuredClone(engine.S));
      const diff = (x, y) => { const cX = x.getChannelData(0), cY = y.getChannelData(0); let d = 0, en = 0;
        for (let i = 0; i < cX.length; i += 16) { const e = cX[i] - cY[i]; d += e * e; en += cX[i] * cX[i]; } return Math.sqrt(d / Math.max(1e-12, en)); };
      const dd = diff(bHall, bPlate);
      if (!(dd > 0.2)) problems.push('hall vs plate barely differ (' + dd.toFixed(3) + ')');
      console.log('plate: tail', env.map(v => dB(v)).join(' '), '· size 0.5 @1 s', dB(tailS), '· corr L/R', corr.toFixed(2), '· density', early + '→' + late, '· diff hall/plate', dd.toFixed(3), '· peak', dB(a.peak));
      r = { name: 'plate reverb (impulse decays · RT follows Size · L/R decorrelated · density grows · hall ≠ plate)', peak: a.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'plate reverb (impulse decays · RT follows Size · L/R decorrelated · density grows · hall ≠ plate)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // FM4 (Roadmap 4.0 · B2): (1) the 8 algorithms sound with no NaN or clipping
    // and each one differs from the previous (same operators, another graph ⇒ another
    // spectrum); (2) per-operator decay works: with modulator 2 on a
    // short decay the onset tilt clearly exceeds the sustain's,
    // and with a flat decay it does not; (3) FM4 ≠ the 2-operator FM sine.
    body.appendChild(el('st-cat', 'FM4'));
    let r;
    try {
      const problems = [];
      const base = { waveA: 'fm4', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.002, d: 0.3, s: 0.8, r: 0.1, width: 0,
                     fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 2, fm4L2: 0.6, fm4D2: 4, fm4R3: 1, fm4L3: 0.5, fm4D3: 4, fm4R4: 3, fm4L4: 0.4, fm4D4: 4 };
      const opt = { secs: 1.0, offAt: 0.9 };
      const diffW = (x, y, t0, t1) => { const cX = x.getChannelData(0), cY = y.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(cX.length, Math.floor(t1 * SR));
        let d = 0, en = 0; for (let i = i0; i < i1; i += 4) { const e = cX[i] - cY[i]; d += e * e; en += cX[i] * cX[i]; } return Math.sqrt(d / Math.max(1e-12, en)); };
      const bufs = [];
      for (let alg = 0; alg < 8; alg++) {
        loadState({ ...base, fm4Alg: String(alg) });
        const b = await renderOne(structuredClone(engine.S), opt), a = analyze(b);
        if (a.bad) problems.push('alg ' + alg + ': NaN/Inf');
        if (a.peak > 1) problems.push('alg ' + alg + ': clipping');
        if (a.peak <= SILENCE) problems.push('alg ' + alg + ' silent');
        bufs.push(b);
      }
      const dAlg = bufs.map((b, i) => i ? diffW(bufs[i - 1], b, 0.3, 0.85) : 1);
      dAlg.forEach((d, i) => { if (i && !(d > 0.15)) problems.push('alg ' + (i - 1) + ' and ' + i + ' barely differ (' + d.toFixed(3) + ')'); });
      loadState({ ...base, fm4Alg: '0', fm4D2: 0.06 });
      const bDec = await renderOne(structuredClone(engine.S), opt);
      const rDec = tiltW(bDec, 0.005, 0.05) / Math.max(1e-12, tiltW(bDec, 0.5, 0.85));
      const rFlat = tiltW(bufs[0], 0.005, 0.05) / Math.max(1e-12, tiltW(bufs[0], 0.5, 0.85));
      if (!(rDec > 2)) problems.push('op 2 decay: the onset is not brighter (' + rDec.toFixed(2) + ')');
      if (!(rFlat < 1.4)) problems.push('control: with flat decays the onset already differs (' + rFlat.toFixed(2) + ')');
      loadState({ ...base, waveA: 'sine', fmRatio: 2, fmIndex: 2 });
      const b2op = await renderOne(structuredClone(engine.S), opt);
      const d2 = diffW(bufs[0], b2op, 0.3, 0.85);
      if (!(d2 > 0.2)) problems.push('FM4 stack ≈ 2-op sine (' + d2.toFixed(3) + ')');
      console.log('fm4: diffs between algorithms', dAlg.slice(1).map(d => d.toFixed(2)).join(' '), '· op2 decay onset/sustain', rDec.toFixed(2), 'control', rFlat.toFixed(2), '· vs 2-op', d2.toFixed(2));
      r = { name: 'FM4 (8 different algorithms · per-operator decay · ≠ 2-op)', peak: analyze(bufs[0]).peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'FM4 (8 different algorithms · per-operator decay · ≠ 2-op)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // FM4 · operator envelope clock: they must count from the note's
    // START, not from when the worklet is born (bug caught by the user with the
    // 808 Kick: «the hit only comes in sometimes»). An operator with a 30 ms decay is
    // a bright click; if the note is scheduled 250 ms into the future (as
    // the arp and the players do, and as happens live with main-thread
    // jitter), the click must still be there when the VCA opens: the spectral tilt of
    // the first 25 ms of the scheduled note ≈ that of the immediate note, and
    // both ≫ that of the body (sine) at 200 ms.
    body.appendChild(el('st-cat', 'FM4 · operator clock'));
    let r;
    try {
      const problems = [];
      const st = { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '0', fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 1, fm4L2: 0.9, fm4D2: 0.03,
                   fm4R3: 1, fm4L3: 0, fm4D3: 4, fm4R4: 1, fm4L4: 0, fm4D4: 4, cutoff: 20000, reso: 0.7,
                   envCurve: 1, a: 0.001, d: 0.5, s: 0, r: 0.1, width: 0 };
      const render = async (S, when) => {
        const c = new OfflineAudioContext(2, Math.ceil(SR * 1.0), SR);
        const eng = new AudioEngine(); eng.S = S; await eng.init(c);
        if (when) eng._directOn('k1', NOTE1, 1, when); else eng.noteOn('k1', NOTE1, 1);
        c.suspend(0.9).then(() => { eng.noteOff('k1'); c.resume(); });
        return c.startRendering();
      };
      const onset = buf => { const d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > 1e-3) return i / SR; return 0; };
      loadState(st);
      const bNow = await render(structuredClone(engine.S), 0);
      const bLater = await render(structuredClone(engine.S), 0.25);
      const aN = analyze(bNow), aL = analyze(bLater);
      if (aN.bad || aL.bad) problems.push('NaN/Inf');
      const oN = onset(bNow), oL = onset(bLater);
      if (!(oL > 0.2)) problems.push('the scheduled note does not start in the future (' + (oL * 1000).toFixed(0) + ' ms)');
      const atkN = tiltW(bNow, oN, oN + 0.025), atkL = tiltW(bLater, oL, oL + 0.025), body_ = tiltW(bNow, oN + 0.2, oN + 0.3);
      if (!(atkN > 2 * body_)) problems.push('the 30 ms operator does not give an attack brighter than the body (' + atkN.toExponential(2) + ' vs ' + body_.toExponential(2) + ')');
      if (!(atkL / Math.max(1e-12, atkN) > 0.7)) problems.push('the scheduled note loses the click (tilt ×' + (atkL / Math.max(1e-12, atkN)).toFixed(2) + ' relative to the immediate one)');
      console.log('fm4 clock: immediate attack tilt', atkN.toExponential(2), '· scheduled', atkL.toExponential(2), '· body', body_.toExponential(2), '· scheduled onset', (oL * 1000).toFixed(1), 'ms');
      r = { name: 'FM4 operator clock (the 30 ms click survives a note scheduled 250 ms into the future)', peak: aL.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'FM4 operator clock (the 30 ms click survives a note scheduled 250 ms into the future)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // FM4 · the operators' shape (2026-11-02), measured on one carrier alone (algorithm 8, op 1; the
    // Amp Env a gate with a long release, so what moves is the operator): (1) Attack ramps up;
    // (2) the Decay comes down to the Sustain; (3) the Release starts at the note-off (∞ = it ignores
    // the key); (4) Key time: a decay is longer below C4 and shorter above it; (5) Key level −: half
    // the level one octave above C4, untouched below; (6) Detune in cents; (7) Fixed: the same Hz
    // on every key; (8) the Feedback that was the FM module's comes along into fm4Fb.
    body.appendChild(el('st-cat', 'FM4 · operator shape'));
    const NAME = 'FM4 operator shape (ADSR per operator · key time · key level · detune · fixed Hz · feedback migrated)';
    let r;
    try {
      const problems = [], C3 = 130.81, C5 = 523.25;
      const base = { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '7', fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4L2: 0, fm4L3: 0, fm4L4: 0,
                     cutoff: 20000, reso: 0.7, a: 0.001, d: 0.05, s: 1, r: 2, width: 0, reverbMix: 0, dlyAmt: 0, chAmt: 0 };
      const render = async (extra, freq = C3, offAt = 0.5, secs = 1) => {
        loadState({ ...base, ...extra });
        const c = new OfflineAudioContext(2, Math.ceil(SR * secs), SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(c);
        eng.noteOn('k1', freq, 1);
        c.suspend(offAt).then(() => { eng.noteOff('k1'); c.resume(); });
        return c.startRendering();
      };
      const rms = (b, t0, t1) => { const d = b.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
        let s = 0; for (let i = i0; i < i1; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
      // frequency from the first and last rising zero crossings (interpolated): exact to well under 0.1 %
      const hz = (b, t0, t1) => { const d = b.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.floor(t1 * SR); let first = -1, last = -1, n = 0;
        for (let i = i0 + 1; i < i1; i++) if (d[i - 1] < 0 && d[i] >= 0) { const x = i - 1 + d[i - 1] / (d[i - 1] - d[i]); if (first < 0) first = x; last = x; n++; }
        return n > 1 ? (n - 1) * SR / (last - first) : 0; };
      const flat = await render({});
      const full = rms(flat, 0.4, 0.45);
      if (analyze(flat).bad) problems.push('NaN/Inf');
      // (1) attack
      const bA = await render({ fm4A1: 0.2 });
      const atk = rms(bA, 0.02, 0.05) / full, top = rms(bA, 0.4, 0.45) / full;
      if (!(atk < 0.35 && top > 0.9)) problems.push('attack 200 ms: ' + atk.toFixed(2) + ' early, ' + top.toFixed(2) + ' later (expected <0.35 · >0.9)');
      // (2) decay to the sustain
      const bS = await render({ fm4D1: 0.05, fm4S1: 0.5 });
      const sus = rms(bS, 0.4, 0.45) / full;
      if (!(Math.abs(sus - 0.5) < 0.06)) problems.push('sustain 0.5 lands at ' + sus.toFixed(2));
      // (3) release from the note-off (and ∞ = it carries on: the Amp Env, 2 s here, ends the note)
      const bR = await render({ fm4Rel1: 0.05 }), relOn = rms(bR, 0.75, 0.8) / full, relInf = rms(flat, 0.75, 0.8) / full;
      if (!(relOn < 0.05)) problems.push('release 50 ms: still ' + relOn.toFixed(3) + ' a quarter of a second after the key');
      if (!(relInf > 0.3)) problems.push('release ∞: the operator fell with the key (' + relInf.toFixed(2) + ')');
      // (4) key time: a 0.2 s decay at full Key time = 0.4 s at C3 and 0.1 s at C5
      const kt = { fm4D1: 0.2, fm4Kt: 1 };
      const bK3 = await render(kt, C3), bK5 = await render(kt, C5);
      const fall = b => rms(b, 0.25, 0.3) / Math.max(1e-9, rms(b, 0.01, 0.03));
      const f3 = fall(bK3), f5 = fall(bK5);
      if (!(f3 > 0.35 && f5 < 0.15)) problems.push('key time: what remains at 0.28 s is ' + f3.toFixed(2) + ' at C3 and ' + f5.toFixed(2) + ' at C5 (expected >0.35 · <0.15)');
      // (5) key level −1: −6 dB one octave above C4, nothing below
      const l5 = rms(await render({ fm4K1: -1 }, C5), 0.4, 0.45) / rms(await render({}, C5), 0.4, 0.45);
      const l3 = rms(await render({ fm4K1: -1 }, C3), 0.4, 0.45) / full;
      if (!(Math.abs(l5 - 0.5) < 0.04 && Math.abs(l3 - 1) < 0.03)) problems.push('key level −1: ×' + l5.toFixed(2) + ' at C5, ×' + l3.toFixed(2) + ' at C3 (expected 0.5 · 1)');
      // (6) detune +50 ct · (7) fixed 1000 Hz on two keys
      const fRef = hz(flat, 0.1, 0.45), fDet = hz(await render({ fm4Det1: 50 }), 0.1, 0.45);
      if (!(Math.abs(fDet / fRef - Math.pow(2, 50 / 1200)) < 0.001)) problems.push('detune +50 ct: ×' + (fDet / fRef).toFixed(4) + ' (expected ×' + Math.pow(2, 50 / 1200).toFixed(4) + ')');
      const fx3 = hz(await render({ fm4Fix1: 'on', fm4Hz1: 1000 }, C3), 0.1, 0.45), fx5 = hz(await render({ fm4Fix1: 'on', fm4Hz1: 1000 }, C5), 0.1, 0.45);
      if (!(Math.abs(fx3 - 1000) < 2 && Math.abs(fx5 - 1000) < 2)) problems.push('fixed 1000 Hz: ' + fx3.toFixed(1) + ' at C3, ' + fx5.toFixed(1) + ' at C5');
      // (8) the feedback migrates from the FM module's into the FM4's own
      const m1 = withPresetBase({ waveA: 'fm4', fmFb: 0.4 }).fm4Fb, m2 = withPresetBase({ waveA: 'fm4', fmFb: 0.4, fm4Fb: 0 }).fm4Fb;
      if (m1 !== 0.4 || m2 !== 0) problems.push('feedback migration: ' + m1 + ' / ' + m2 + ' (expected 0.4 / 0)');
      console.log('fm4 shape: attack', atk.toFixed(2), '→', top.toFixed(2), '· sustain', sus.toFixed(2), '· release 50 ms', relOn.toFixed(3), '∞', relInf.toFixed(2),
        '· key time C3/C5', f3.toFixed(2), f5.toFixed(2), '· key level C5/C3', l5.toFixed(2), l3.toFixed(2), '· detune ×', (fDet / fRef).toFixed(4), '· fixed', fx3.toFixed(1), fx5.toFixed(1));
      r = { name: NAME, peak: analyze(flat).peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Deterministic onset (percussion): with attack 0 the VCA opens as a STEP at t0
    // (the first quarter millisecond is already at level) and the worklet, which stays silent and
    // freezes its phases until t0 (quantized to a block boundary), starts the wave
    // at its configured phase: two notes scheduled in the future (200 and 300 ms,
    // like the live ones: the adaptive look-ahead always keeps t0 ahead
    // of the worklet's birth) give, aligned at their onset, the SAME
    // samples. Without the gate, the oscillator ran free from birth and the phase
    // at t0 was random (the kick's hit changed from one note to the next). The immediate
    // offline note (look-ahead 5 ms < worklet birth) does not go through the
    // gate: it is only used for the step.
    body.appendChild(el('st-cat', 'Deterministic onset'));
    let r;
    try {
      const problems = [];
      const st = { waveA: 'sine', phaseA: 90, levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, envCurve: 1, a: 0, d: 0.2, s: 0, r: 0.05, width: 0 };
      const render = async (S, when) => {
        const c = new OfflineAudioContext(2, Math.ceil(SR * 0.6), SR);
        const eng = new AudioEngine(); eng.S = S; await eng.init(c);
        if (when) eng._directOn('d1', NOTE1, 1, when); else eng.noteOn('d1', NOTE1, 1);
        c.suspend(0.5).then(() => { eng.noteOff('d1'); c.resume(); });
        return c.startRendering();
      };
      const onsetI = buf => { const d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > 1e-3) return i; return -1; };
      loadState(st);
      const bNow = await render(structuredClone(engine.S), 0);
      const bL1 = await render(structuredClone(engine.S), 0.2);
      const bL2 = await render(structuredClone(engine.S), 0.3);
      const aN = analyze(bNow), aL = analyze(bL1);
      if (aN.bad || aL.bad || analyze(bL2).bad) problems.push('NaN/Inf');
      const iN = onsetI(bNow), i1 = onsetI(bL1), i2 = onsetI(bL2);
      if (iN < 0 || i1 < 0 || i2 < 0) problems.push('silence');
      else {
        const dN = bNow.getChannelData(0), d1 = bL1.getChannelData(0), d2 = bL2.getChannelData(0);
        const rmsI = (d, i0, n) => { let s = 0; for (let i = i0; i < i0 + n; i++) s += d[i] * d[i]; return Math.sqrt(s / n); };
        const q = Math.round(SR * 0.00025);
        const stepN = rmsI(dN, iN, q) / Math.max(1e-9, rmsI(dN, iN + 20 * q, q));   // first ¼ ms vs 5 ms later
        const step1 = rmsI(d1, i1, q) / Math.max(1e-9, rmsI(d1, i1 + 20 * q, q));
        if (!(stepN > 0.8 && step1 > 0.8)) problems.push('with attack 0 the VCA does not open as a step (initial ¼ ms / 5 ms = ' + stepN.toFixed(2) + ' · ' + step1.toFixed(2) + ')');
        // aligned by onset with a ±1 sample tolerance: the instant of the VCA
        // step is rounded to a sample from t0 in seconds and can fall one
        // sample earlier or later between renders (measured: 264 vs 265 samples after t0,
        // everything else identical); a random phase would give tens of dB at any offset
        const n = Math.floor(SR * 0.05);
        const diffAt = sh => { let m = 0; for (let i = 2; i < n && i1 + i < d1.length && i2 + i + sh < d2.length; i++) m = Math.max(m, Math.abs(d1[i1 + i] - d2[i2 + i + sh])); return m; };
        const maxDiff = Math.min(diffAt(-1), diffAt(0), diffAt(1));
        if (!(maxDiff < 1e-3)) problems.push('two scheduled notes do not start the same (max |Δ| ' + maxDiff.toExponential(2) + ' in the first 50 ms, best offset ±1 sample)');
        console.log('onset: step ¼ ms/5 ms', stepN.toFixed(3), '/', step1.toFixed(3), '· scheduled 200 vs 300 ms max |Δ|', maxDiff.toExponential(2), '· onsets', (iN / SR * 1000).toFixed(1), '/', (i1 / SR * 1000).toFixed(1), '/', (i2 / SR * 1000).toFixed(1), 'ms');
      }
      r = { name: 'deterministic onset (attack 0 = step · same phase in two scheduled notes)', peak: aN.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'deterministic onset (attack 0 = step · same phase in two scheduled notes)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Envelope curve (Roadmap 4.0 · A3): with Curve 1 the attack rises quickly
    // (RMS halfway through the attack ≫ than with linear ramps) and the decay settles
    // early (RMS halfway through the decay ≪); the sustain is the same. With Curve 0 the
    // path is the usual one (linear ramps: covered by the golden).
    body.appendChild(el('st-cat', 'Envelope curve'));
    let r;
    try {
      const problems = [];
      const base = { waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.3, d: 0.5, s: 0.3, r: 0.1, width: 0 };
      const opt = { secs: 1.4, offAt: 1.3 };
      loadState({ ...base, envCurve: 0 });
      const b0 = await renderOne(structuredClone(engine.S), opt);
      loadState({ ...base, envCurve: 1 });
      const b1 = await renderOne(structuredClone(engine.S), opt);
      const a0 = analyze(b0), a1 = analyze(b1);
      if (a0.bad || a1.bad) problems.push('NaN/Inf');
      if (a0.peak > 1 || a1.peak > 1) problems.push('clipping');
      const rmsW = (buf, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
        let s = 0; for (let i = i0; i < i1; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
      const atk = rmsW(b1, 0.14, 0.18) / Math.max(1e-9, rmsW(b0, 0.14, 0.18));     // halfway through the attack (0.3 s)
      const dec = rmsW(b1, 0.53, 0.58) / Math.max(1e-9, rmsW(b0, 0.53, 0.58));     // halfway through the decay (0.3 + 0.5/2)
      const sus = rmsW(b1, 1.0, 1.25) / Math.max(1e-9, rmsW(b0, 1.0, 1.25));       // sustain: the same
      if (!(atk > 1.5)) problems.push('the curve does not speed up the attack (' + atk.toFixed(2) + ')');
      if (!(dec < 0.6)) problems.push('the curve does not settle the decay (' + dec.toFixed(2) + ')');
      if (!(Math.abs(sus - 1) < 0.1)) problems.push('the sustain changes with the curve (' + sus.toFixed(3) + ')');
      // release with the knob's curve: r = 0.5 s releasing in the sustain (1.0 s). Curve 0 → straight
      // (halfway through the release, half the amplitude); Curve 1 → RC (it settles: much less); both at 0 by r
      const baseR = { ...base, r: 0.5 }, optR = { secs: 1.6, offAt: 1.0 };
      loadState({ ...baseR, envCurve: 0 });
      const r0 = await renderOne(structuredClone(engine.S), optR);
      loadState({ ...baseR, envCurve: 1 });
      const r1 = await renderOne(structuredClone(engine.S), optR);
      const lin = rmsW(r0, 1.23, 1.27) / Math.max(1e-9, rmsW(r0, 0.9, 1.0));
      const relRC = rmsW(r1, 1.23, 1.27) / Math.max(1e-9, rmsW(r0, 1.23, 1.27));
      const relEnd = Math.max(rmsW(r0, 1.55, 1.6), rmsW(r1, 1.55, 1.6));
      if (!(Math.abs(lin - 0.5) < 0.12)) problems.push('the straight release is not at half halfway through (' + lin.toFixed(2) + ')');
      if (!(relRC < 0.6)) problems.push('the curve does not settle the release (' + relRC.toFixed(2) + ')');
      if (!(relEnd < 1e-4)) problems.push('the release does not reach 0 by r (' + dB(relEnd) + ')');
      // releasing DURING the attack (bug caught by the user: with setValueCurveAtTime
      // the release threw an exception and the voice got stuck) → the note must die
      loadState({ ...base, envCurve: 1 });
      const bCut = await renderOne(structuredClone(engine.S), { secs: 1.2, offAt: 0.15 });
      const tail = rmsW(bCut, 0.9, 1.2), aCut = analyze(bCut);
      if (aCut.bad) problems.push('releasing in the attack: NaN/Inf');
      if (!(tail < 1e-4)) problems.push('releasing during the attack does not silence the note (' + dB(tail) + ' at 0.9-1.2 s)');
      console.log('env curve: attack ×', atk.toFixed(2), '· decay ×', dec.toFixed(2), '· sustain ×', sus.toFixed(3), '· straight release halfway', lin.toFixed(2), '· RC release ×', relRC.toFixed(2), '· tail after releasing in the attack', dB(tail));
      r = { name: 'envelope curve (faster RC attack · decay settles · same sustain · release follows the knob)', peak: a1.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'envelope curve (faster RC attack · decay settles · same sustain)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Clap flam (percussion): with Hits 3 and Gap 12 ms, before the ADSR
    // two bursts sound that fall to 0 before the next one — the end of each
    // gap is a VALLEY (RMS ≪ than halfway through the burst); with Hits 1 those
    // same windows are in the sustain (no valleys) and the path is the usual
    // one (bit-identical: covered by the golden). The last hit is the full ADSR
    // (the sustain arrives the same) and releasing DURING the flam silences the
    // note. Sine at 880 Hz (period 1.1 ms: the 2-3 ms windows average out).
    // The windows are measured from the real ONSET of the sound (first audible
    // sample), not from 0: the noteOn has look-ahead and the worklet takes time to be born.
    body.appendChild(el('st-cat', 'Clap flam'));
    let r;
    try {
      const problems = [];
      const F = 880, GAP = 0.012;
      const onset = buf => { const d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > 1e-3) return i / SR; return 0; };
      const base = { waveA: 'sine', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.001, d: 0.1, s: 0.8, r: 0.05, width: 0, hitGap: GAP };
      const render = async (st, { secs = 0.6, offAt = 0.4 } = {}) => {
        const c = new OfflineAudioContext(2, Math.ceil(SR * secs), SR);
        const eng = new AudioEngine(); eng.S = st; await eng.init(c);
        eng.noteOn('f1', F, 1);
        c.suspend(offAt).then(() => { eng.noteOff('f1'); c.resume(); });
        return c.startRendering();
      };
      const rmsW = (buf, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
        let s = 0; for (let i = i0; i < i1; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
      loadState({ ...base, hits: 1 });
      const b1 = await render(structuredClone(engine.S));
      loadState({ ...base, hits: 3 });
      const b3 = await render(structuredClone(engine.S));
      const a1 = analyze(b1), a3 = analyze(b3);
      if (a1.bad || a3.bad) problems.push('NaN/Inf');
      if (a1.peak > 1 || a3.peak > 1) problems.push('clipping');
      const T1 = onset(b1), T3 = onset(b3);
      if (Math.abs(T1 - T3) > 0.002) problems.push('the flam moves the note onset (' + (T1 * 1000).toFixed(1) + ' / ' + (T3 * 1000).toFixed(1) + ' ms)');
      const mid = (buf, i) => { const T0 = onset(buf); return rmsW(buf, T0 + i * GAP + 0.002, T0 + i * GAP + 0.005); };          // middle of burst i
      const valley = (buf, i) => { const T0 = onset(buf); return rmsW(buf, T0 + (i + 1) * GAP - 0.002, T0 + (i + 1) * GAP); };   // end of gap i
      const v3 = Math.max(valley(b3, 0), valley(b3, 1)) / Math.max(1e-9, Math.min(mid(b3, 0), mid(b3, 1)));
      const v1 = Math.min(valley(b1, 0), valley(b1, 1)) / Math.max(1e-9, mid(b1, 0));
      if (!(v3 < 0.5)) problems.push('the bursts do not fall to 0 before the next one (valley/burst ' + v3.toFixed(2) + ')');
      if (!(v1 > 0.7)) problems.push('without flam there are valleys (' + v1.toFixed(2) + ')');
      const sus = rmsW(b3, 0.25, 0.35) / Math.max(1e-9, rmsW(b1, 0.25, 0.35));
      if (!(Math.abs(sus - 1) < 0.05)) problems.push('the sustain changes with the flam (' + sus.toFixed(3) + ')');
      const tail = rmsW(b3, 0.5, 0.6);
      if (!(tail < 1e-4)) problems.push('the note with flam does not die after release (' + dB(tail) + ')');
      // releasing DURING the flam (at 12 ms, between the 1st and 2nd of four bursts): it must die
      loadState({ ...base, hits: 4 });
      const bCut = await render(structuredClone(engine.S), { secs: 0.4, offAt: 0.012 });
      const tailCut = rmsW(bCut, 0.2, 0.4);
      if (analyze(bCut).bad) problems.push('releasing in the flam: NaN/Inf');
      if (!(tailCut < 1e-4)) problems.push('releasing during the flam does not silence the note (' + dB(tailCut) + ')');
      console.log('flam: onset', (T3 * 1000).toFixed(1), 'ms · valley/burst with 3 hits', v3.toFixed(3), '· without flam', v1.toFixed(3), '· sustain ×', sus.toFixed(3), '· tail after release', dB(tail), '· release in the flam', dB(tailCut));
      r = { name: 'clap flam (bursts with valleys · no valleys without flam · same sustain · releasing in the flam silences)', peak: a3.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'clap flam (bursts with valleys · no valleys without flam · same sustain · releasing in the flam silences)', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // A4 · filter type. Saw at C3 with the cutoff on its 4th harmonic (C5,
    // 523.25 Hz): Goertzel measures the energy of that harmonic against that of the
    // fundamental (2 octaves below). Notch: the cutoff harmonic
    // disappears (> 20 dB less than in LP). BP: the fundamental drops and the cutoff
    // one passes (> 10 dB more than in LP); at 24 dB, even more. And the cookbook
    // demonstration: the morph at 50 % IS the notch at −6 dB → RMS exactly half.
    body.appendChild(el('st-cat', 'BP / notch filter'));
    let r;
    try {
      const base = { waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 523.25, reso: 2, a: 0.001, d: 0.01, s: 1, r: 0.05, master: 0.7 };
      const rend = async extra => { loadState({ ...base, ...extra }); return renderOne(structuredClone(engine.S), { secs: 0.8, offAt: 0.6 }); };
      const bLP = await rend({ morph: 0 }), bM50 = await rend({ morph: 0.5 }), bN = await rend({ filterType: 'notch' });
      const bBP = await rend({ filterType: 'bp' }), bBP24 = await rend({ filterType: 'bp', filterSlope: '24' });
      const goe = (buf, f, t0, t1) => {         // Goertzel energy of a tone in a window
        const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
        const cw = 2 * Math.cos(2 * Math.PI * f / SR);
        let s1 = 0, s2 = 0;
        for (let i = i0; i < i1; i++) { const s0 = d[i] + cw * s1 - s2; s2 = s1; s1 = s0; }
        return s1 * s1 + s2 * s2 - cw * s1 * s2;
      };
      const ratio = b => goe(b, 523.25, 0.15, 0.55) / Math.max(1e-12, goe(b, 130.81, 0.15, 0.55));   // cutoff harmonic / fundamental
      const rms = b => { const d = b.getChannelData(0), i0 = Math.floor(0.15 * SR), i1 = Math.floor(0.55 * SR); let e = 0; for (let i = i0; i < i1; i++) e += d[i] * d[i]; return Math.sqrt(e / (i1 - i0)); };
      const problems = [];
      for (const [n, b] of [['LP', bLP], ['morph 50', bM50], ['notch', bN], ['BP', bBP], ['BP 24', bBP24]]) {
        const a = analyze(b);
        if (a.bad) problems.push(n + ': NaN/Inf'); if (a.peak <= SILENCE) problems.push(n + ': silence'); if (a.peak > 1) problems.push(n + ': clipping ' + dB(a.peak));
      }
      const rLP = ratio(bLP), rN = ratio(bN), rBP = ratio(bBP), rBP24 = ratio(bBP24), half = rms(bM50) / Math.max(1e-12, rms(bN));
      const dBr = (x, y) => (10 * Math.log10(x / Math.max(1e-30, y))).toFixed(1);
      if (!(rN < rLP * 0.01)) problems.push('notch: the cutoff harmonic does not drop 20 dB (' + dBr(rN, rLP) + ' dB against LP)');
      if (!(rBP > rLP * 10)) problems.push('BP: the cutoff does not dominate the fundamental (' + dBr(rBP, rLP) + ' dB against LP)');
      if (!(rBP24 > rBP * 3)) problems.push('BP 24 dB is not narrower than 12 (' + dBr(rBP24, rBP) + ' dB)');
      if (!(Math.abs(half - 0.5) < 0.03)) problems.push('morph 50 % ≠ notch at −6 dB (RMS ×' + half.toFixed(3) + ')');
      console.log('filter BP notch: notch', dBr(rN, rLP), 'dB · BP', dBr(rBP, rLP), 'dB · BP24 vs BP', dBr(rBP24, rBP), 'dB · morph 50 / notch RMS ×', half.toFixed(3));
      r = { name: 'BP / notch filter (Goertzel at the cutoff · morph 50 % = notch at −6 dB)', peak: analyze(bN).peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'BP / notch filter (Goertzel at the cutoff · morph 50 % = notch at −6 dB)', peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // 9 · S&H and drift LFO. (1) The buffers: S&H = steps (constant within
    // each unit, jumps between units), drift = continuous (tiny per-sample
    // jump), peak 1 and a seamless loop. (2) In the engine: cutoff with
    // 'sh' and 'drift' sounds, differs from the sine and from each other; the spectral tilt over
    // 4-period windows is a STAIRCASE with S&H (most windows do not
    // change) and makes no big jumps with the drift. (3) The matrix reads the
    // new source (lfoCut→cutoff with the LFO Level at 0: S&H ≠ sine).
    body.appendChild(el('st-cat', 'LFO S&H / drift'));
    let r;
    try {
      const problems = [];
      const bufs = lfoBuffers(new OfflineAudioContext(1, 8, SR));
      const sh = bufs.sh.getChannelData(0), dr = bufs.drift.getChannelData(0), uLen = Math.round(8000 * bufs.unit), steps = sh.length / uLen;
      let flat = true, jumps = 0;
      for (let k = 0; k < steps; k++) { const v = sh[k * uLen]; for (let i = 1; i < uLen; i += 97) if (sh[k * uLen + i] !== v) flat = false; if (k && Math.abs(v - sh[(k - 1) * uLen]) > 0.05) jumps++; }
      if (!flat) problems.push('S&H: not constant within the step');
      if (jumps < steps * 0.8) problems.push('S&H: only ' + jumps + ' jumps out of ' + (steps - 1));
      let maxD = 0, pk = 0; for (let i = 1; i < dr.length; i++) { maxD = Math.max(maxD, Math.abs(dr[i] - dr[i - 1])); pk = Math.max(pk, Math.abs(dr[i])); }
      if (!(maxD < 0.01)) problems.push('drift: per-sample jump ' + maxD.toFixed(4));
      if (!(pk > 0.99 && pk <= 1.0001)) problems.push('drift: peak ' + pk.toFixed(3) + ' ≠ 1');
      if (!(Math.abs(dr[0] - dr[dr.length - 1]) < 0.01)) problems.push('drift: seam in the loop ' + Math.abs(dr[0] - dr[dr.length - 1]).toFixed(3));
      const base = { waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 2500, reso: 3, cutLfoLvl: 1800, cutLfoSpd: 6, a: 0.005, d: 0.05, s: 1, r: 0.05, master: 0.7 };
      const rend = async extra => { loadState({ ...base, ...extra }); return renderOne(structuredClone(engine.S), { secs: 1.3, offAt: 1.1 }); };
      const diffB = (x, y) => { const cX = x.getChannelData(0), cY = y.getChannelData(0), len = Math.min(cX.length, cY.length); let d = 0, en = 0;
        for (let k = 0; k < len; k += 4) { const e = cX[k] - cY[k]; d += e * e; en += cX[k] * cX[k]; } return Math.sqrt(d / Math.max(1e-12, en)); };
      const bSin = await rend({ cutLfoShape: 'sine' }), bSH = await rend({ cutLfoShape: 'sh' }), bDr = await rend({ cutLfoShape: 'drift', cutLfoSpd: 1.5 });
      for (const [n, b] of [['sine', bSin], ['S&H', bSH], ['drift', bDr]]) { const a = analyze(b); if (a.bad) problems.push(n + ': NaN/Inf'); if (a.peak <= SILENCE) problems.push(n + ': silence'); if (a.peak > 1) problems.push(n + ': clipping ' + dB(a.peak)); }
      const dSH = diffB(bSin, bSH), dDr = diffB(bSin, bDr), dX = diffB(bSH, bDr);
      if (!(dSH > 0.1 && dDr > 0.1 && dX > 0.1)) problems.push('the shapes cannot be told apart (diffs ' + dSH.toFixed(2) + ' / ' + dDr.toFixed(2) + ' / ' + dX.toFixed(2) + ')');
      const W = 4 / NOTE1;   // windows of exactly 4 periods of C3 (30.6 ms): within a step the signal is periodic and the tilt does not oscillate
      const tilts = b => { const out = []; for (let t = 0.2; t < 1.0; t += W) out.push(tiltW(b, t, t + W)); return out; };
      const stair = ts => { const d = ts.slice(1).map((v, i) => Math.abs(v - ts[i])), range = Math.max(...ts) - Math.min(...ts);
        return { still: d.filter(x => x < range * 0.03).length / d.length, maxJump: Math.max(...d) / range }; };
      const sSH = stair(tilts(bSH)), sDr = stair(tilts(bDr));
      if (!(sSH.still > 0.6)) problems.push('S&H is not a staircase (only ' + (sSH.still * 100).toFixed(0) + ' % of windows still)');
      if (!(sDr.maxJump < 0.35)) problems.push('the drift jumps (maximum ' + (sDr.maxJump * 100).toFixed(0) + ' % of the range per window)');
      const bMx1 = await rend({ cutLfoLvl: 0, cutLfoShape: 'sine', mx1src: 'lfoCut', mx1dst: 'cutoff', mx1amt: 0.8 });
      const bMx2 = await rend({ cutLfoLvl: 0, cutLfoShape: 'sh', mx1src: 'lfoCut', mx1dst: 'cutoff', mx1amt: 0.8 });
      const dMx = diffB(bMx1, bMx2);
      if (!(dMx > 0.1)) problems.push('the matrix does not see the S&H shape (diff ' + dMx.toFixed(2) + ')');
      console.log('lfo sh drift: diffs vs sine', dSH.toFixed(2), dDr.toFixed(2), '· S&H still windows', (sSH.still * 100).toFixed(0) + '%', '· drift max jump', (sDr.maxJump * 100).toFixed(0) + '%', '· matrix', dMx.toFixed(2));
      r = { name: 'LFO S&H / drift (buffers · distinct shapes · staircase vs continuous · matrix)', peak: analyze(bSH).peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'LFO S&H / drift (buffers · distinct shapes · staircase vs continuous · matrix)', peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  // ---------- Roadmap 5.0 · block 1: time ×10 + per-oscillator octave ----------
  {
    body.appendChild(el('st-cat', 'Time ×10 and octave'));
    const rmsW = (buf, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
      let s = 0; for (let i = i0; i < i1; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
    // Per-oscillator octave: fundamental frequency from the zero crossings of a clean
    // sine (C3 = 130.81 Hz: at −1 it must give ~65.4 Hz, at +1 ~261.6) and the mono
    // glide keeps the octave (glideTo multiplies by the oscillator's ratio).
    {
      const NAME = 'per-oscillator octave (−1 = sub · +1 · glide keeps the octave)';
      let r;
      try {
        const problems = [];
        const base = { waveA: 'sine', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.005, d: 0.05, s: 1, r: 0.05, width: 0 };
        const hzOf = (buf, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
          let n = 0; for (let i = i0 + 1; i < i1; i++) if ((d[i - 1] < 0) !== (d[i] < 0)) n++; return n / 2 / ((i1 - i0) / SR); };
        const one = async st => { loadState(st); return renderOne(structuredClone(engine.S), { secs: 1.6, offAt: 1.5 }); };
        const b0 = await one({ ...base, octA: 0 }), bSub = await one({ ...base, octA: -1 }), bUp = await one({ ...base, octA: 1 });
        const f0 = hzOf(b0, 0.5, 1.5), fSub = hzOf(bSub, 0.5, 1.5), fUp = hzOf(bUp, 0.5, 1.5);
        if (!(Math.abs(f0 - NOTE1) < 2)) problems.push('octave 0 does not give C3 (' + f0.toFixed(1) + ' Hz)');
        if (!(Math.abs(fSub - NOTE1 / 2) < 1.5)) problems.push('octave −1 does not give C2 (' + fSub.toFixed(1) + ' Hz)');
        if (!(Math.abs(fUp - NOTE1 * 2) < 3)) problems.push('octave +1 does not give C4 (' + fUp.toFixed(1) + ' Hz)');
        // mono glide: C3 → G3 with octave −1 must end on G2 (98 Hz)
        loadState({ ...base, octA: -1, mode: 'mono', glide: 0.2 });
        const ctxG = new OfflineAudioContext(2, Math.ceil(SR * 1.6), SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctxG);
        eng.noteOn('g1', NOTE1);
        ctxG.suspend(0.5).then(() => { eng.noteOn('g2', NOTE2); ctxG.resume(); });
        const bG = await ctxG.startRendering();
        const fG = hzOf(bG, 1.0, 1.5);
        if (!(Math.abs(fG - NOTE2 / 2) < 1.5)) problems.push('the glide does not keep the octave (' + fG.toFixed(1) + ' Hz, expected ' + (NOTE2 / 2).toFixed(1) + ')');
        console.log('octave: 0 / −1 / +1', f0.toFixed(1), fSub.toFixed(1), fUp.toFixed(1), 'Hz · glide at −1 ends on', fG.toFixed(1), 'Hz');
        r = { name: NAME, peak: analyze(bSub).peak, ok: !problems.length, problems };
      } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
      push(r);
    }
    // Times ×10: 10 s attack (linear ramp: the level at 1 s is half that at
    // 2 s), 20 s release (2 s after release ~90 % is left), the PARAMS table is
    // consistent (every log has a floor; with min 0, position 0 is exactly 0) and the
    // controls give back EXACTLY what they are set to (the sliders no longer quantize).
    {
      const NAME = 'times ×10 (10 s attack · 20 s release · log PARAMS with exact 0 · exact controls)';
      let r;
      try {
        const problems = [];
        const base = { waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, d: 0.1, s: 1, width: 0, envCurve: 0 };
        loadState({ ...base, a: 10, r: 0.1 });
        const bA = await renderOne(structuredClone(engine.S), { secs: 2.2, offAt: 2.1 });
        const qA = rmsW(bA, 0.9, 1.0) / Math.max(1e-9, rmsW(bA, 1.9, 2.0));
        if (!(qA > 0.4 && qA < 0.6)) problems.push('10 s attack: level at 1 s / at 2 s = ' + qA.toFixed(3) + ' (expected ≈0.49)');
        loadState({ ...base, a: 0.005, r: 20 });
        const bR = await renderOne(structuredClone(engine.S), { secs: 2.5, offAt: 0.3 });
        const qR = rmsW(bR, 2.2, 2.4) / Math.max(1e-9, rmsW(bR, 0.1, 0.3));
        if (!(qR > 0.8 && qR < 0.97)) problems.push('20 s release: level 2 s after release / sustain = ' + qR.toFixed(3) + ' (expected ≈0.90)');
        for (const k in PARAMS) {
          const p = PARAMS[k]; if (!p.log) continue;
          const lo = p.min > 0 ? p.min : p.lmin;
          if (!(lo > 0 && lo < p.max)) { problems.push(k + ': log without a floor'); continue; }
          for (const v of [p.def, lo * 3, p.max]) if (!(Math.abs(posToVal(p, valToPos(p, v)) - v) <= 1e-9 * Math.max(1, v))) problems.push(k + ': round trip of ' + v + ' → ' + posToVal(p, valToPos(p, v)));
          if (p.min === 0 && (valToPos(p, 0) !== 0 || posToVal(p, 0) !== 0)) problems.push(k + ': 0 is not position 0');
        }
        const ex = (name, v) => { CONTROLS[name].set(v); const g = CONTROLS[name].get(); if (g !== v) problems.push(name + ': set ' + v + ' → get ' + g); };
        ex('a', 12.345); ex('a', 0); ex('d', 0.001); ex('r', 30); ex('cutoff', 1180); ex('cutLfoSpd', 0.005); ex('glide', 0); ex('reverbSize', 20);
        loadState({});
        console.log('long times: attack 10 s level 1 s/2 s', qA.toFixed(3), '· release 20 s at 2 s', qR.toFixed(3));   // (prefix without «×» or commas: the runner filters the measurement logs by /^[a-z0-9 ]+:/)
        r = { name: NAME, peak: analyze(bR).peak, ok: !problems.length, problems };
      } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
      push(r);
    }
    // LFO at a true 0.005 Hz: the native sine travels sin(2π·0.005·1 s) = 0.031
    // in one second (neither clipped to 0.05 nor stopped) and the S&H (buffer at
    // playbackRate 0.0005) holds its step for the whole render.
    {
      const NAME = 'LFO at 0.005 Hz (native sine and buffer S&H)';
      let r;
      try {
        const problems = [];
        const ctxL = new OfflineAudioContext(2, SR, SR);
        const merge = ctxL.createChannelMerger(2); merge.connect(ctxL.destination);
        const l1 = mkLFO(ctxL, 0.005, 1); l1.out.connect(merge, 0, 0);
        const l2 = mkLFO(ctxL, 0.005, 1); setLfoShape(ctxL, l2, 'sh'); l2.out.connect(merge, 0, 1);
        const b = await ctxL.startRendering();
        const s = b.getChannelData(0), h = b.getChannelData(1);
        let sMax = -2, sMin = 2, hMax = -2, hMin = 2;
        for (let i = 0; i < s.length; i++) { if (s[i] > sMax) sMax = s[i]; if (s[i] < sMin) sMin = s[i]; if (h[i] > hMax) hMax = h[i]; if (h[i] < hMin) hMin = h[i]; }
        const expected = Math.sin(2 * Math.PI * 0.005);
        if (!(Math.abs(sMax - expected) < 0.004 && sMin > -1e-4)) problems.push('sine at 0.005 Hz: max ' + sMax.toFixed(4) + ' min ' + sMin.toFixed(4) + ' (expected to rise up to ' + expected.toFixed(4) + ')');
        if (!(hMax - hMin < 1e-4)) problems.push('S&H at 0.005 Hz changes step within 1 s (range ' + (hMax - hMin).toExponential(2) + ')');
        console.log('slow lfo: sine at 0.005 Hz max', sMax.toFixed(4), 'expected', expected.toFixed(4), '· S&H range', (hMax - hMin).toExponential(2));
        r = { name: NAME, peak: Math.abs(sMax), ok: !problems.length, problems };
      } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
      push(r);
    }
    // Long hall and delay: the 20 s IR is 20 s long and at 10 s it keeps
    // (1/2)^2.5 ≈ 18 % of its initial level; plateDecay is monotonic up to 20 s and
    // stays under the worklet's cap (0.98); with a pluck, the Size 20 tail at
    // 3.5 s is ≫ that of Size 4 (IR and plate); the delay at 3.5 s returns the
    // echo where it should (the line used to be 2 s long and the time was clipped).
    {
      const NAME = 'long hall and delay (20 s IR · plate up to 20 s · echo at 3.5 s)';
      let r;
      try {
        const problems = [];
        const ctxI = new OfflineAudioContext(2, SR, SR);
        const tIR = performance.now(), ir = makeIR(ctxI, 20, 2.5, 0), msIR = performance.now() - tIR;
        if (ir.length !== 20 * SR) problems.push('the 20 s IR is ' + ir.length + ' samples long');
        const qIR = rmsW(ir, 9.9, 10.1) / Math.max(1e-9, rmsW(ir, 0.05, 0.25));
        if (!(qIR > 0.12 && qIR < 0.26)) problems.push('IR at 10 s / start = ' + qIR.toFixed(3) + ' (expected ≈0.18)');
        const pd = [4, 8.25, 12, 16.2, 20].map(plateDecay);
        if (!pd.every((v, i) => i === 0 || v > pd[i - 1]) || !(pd[4] > 0.93 && pd[4] < 0.98)) problems.push('plateDecay is not monotonic/bounded: ' + pd.map(x => x.toFixed(3)).join(' '));
        const pl = { waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 8000, reso: 0.7, a: 0.002, d: 0.08, s: 0, r: 0.05, width: 0, reverbMix: 0.6, reverbPre: 0 };
        const tails = {};
        for (const type of ['hall', 'plate']) {
          loadState({ ...pl, reverbType: type, reverbSize: 4 });
          const b4 = await renderOne(structuredClone(engine.S), { secs: 4, offAt: 0.1 });
          loadState({ ...pl, reverbType: type, reverbSize: 20 });
          const b20 = await renderOne(structuredClone(engine.S), { secs: 4, offAt: 0.1 });
          const c20 = rmsW(b20, 3.5, 4), c4 = rmsW(b4, 3.5, 4);
          tails[type] = [c20, c4];
          if (!(c20 > 1e-3 * HR)) problems.push(type + ': Size 20 with no audible tail at 3.5 s (' + dB(c20) + ')');
          if (!(c20 > 3 * c4)) problems.push(type + ': the Size 20 tail at 3.5 s is not ≫ that of Size 4 (' + dB(c20) + ' vs ' + dB(c4) + ')');
          if (analyze(b20).bad) problems.push(type + ': NaN/Inf with Size 20');
        }
        const dl = { waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 8000, reso: 0.7, a: 0.002, d: 0.05, s: 0, r: 0.05, width: 0,
                     dlyAmt: 0.6, dlyTime: 3.5, dlySync: 'free', dlyDamp: 0, reverbMix: 0 };
        loadState(dl);
        const bD = await renderOne(structuredClone(engine.S), { secs: 4.2, offAt: 0.1 });
        const echo = rmsW(bD, 3.5, 3.8), gap = rmsW(bD, 2.0, 3.4);
        if (!(echo > 1e-3 && echo > 10 * gap)) problems.push('3.5 s echo: ' + dB(echo) + ' against ' + dB(gap) + ' in the gap before it');
        loadState({});
        console.log('long hall: IR 20 s in', msIR.toFixed(0), 'ms · level at 10 s', qIR.toFixed(3), '· plateDecay 4/8.25/12/16.2/20 =', pd.map(x => x.toFixed(3)).join(' '),
                    '· tail 3.5 s IR 20/4', dB(tails.hall[0]), dB(tails.hall[1]), '· plate 20/4', dB(tails.plate[0]), dB(tails.plate[1]), '· echo 3.5 s', dB(echo), 'gap', dB(gap));
        r = { name: NAME, peak: analyze(bD).peak, ok: !problems.length, problems };
      } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
      push(r);
    }
  }

  // ---------- Roadmap 5.0 · block 2: per-voice drift + per-voice phase ----------
  {
    body.appendChild(el('st-cat', 'Per-voice drift and phase'));
    // Amplitude track of ONE note inside the chord: Goertzel with a Hann window
    // in 50 ms hops at the note's frequency (the other note lies more than
    // three bins away and the Hann puts it below −31 dB). Amplitude per window.
    const track = (buf, f, t0, t1, hop = 0.05) => {
      const d = buf.getChannelData(0), N = Math.floor(hop * SR), w = 2 * Math.PI * f / SR, c = 2 * Math.cos(w), out = [];
      for (let t = t0; t + hop <= t1 + 1e-9; t += hop) {
        const i0 = Math.floor(t * SR); let s1 = 0, s2 = 0;
        for (let i = 0; i < N; i++) { const x = d[i0 + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); const s0 = x + c * s1 - s2; s2 = s1; s1 = s0; }
        out.push(Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / N);
      }
      return out;
    };
    const corr = (a, b) => { const n = Math.min(a.length, b.length); let ma = 0, mb = 0; for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
      let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
      return sab / Math.sqrt(Math.max(1e-18, saa * sbb)); };
    const swing = a => Math.max(...a) / Math.max(1e-9, Math.min(...a));
    // C3 + G3 chord pressed together and held for the whole render
    const chord = async (st, secs = 2.5) => { loadState(st); const ctx = new OfflineAudioContext(2, Math.ceil(SR * secs), SR);
      const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx);
      eng.noteOn('c1', NOTE1); eng.noteOn('c2', NOTE2); return ctx.startRendering(); };
    // Low level on purpose: two sines with their amplitude modulated up to ×2 would add up to
    // ~2.0 and the Room's LIMITER (threshold −3 dB) would compress them together,
    // coupling the two tracks (false corr). This way the chord's peak stays at ~0.4.
    const base = { waveA: 'sine', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.005, d: 0.05, s: 1, r: 0.05, width: 0, amplitude: 0.25, master: 0.4 };
    // Per-voice phase: with the cutoff LFO (raw, via matrix → amplitude) the two
    // notes rise and fall together in 'global' (corr ≈ 1) and 0.618 of a cycle
    // apart in 'voice' (corr ≈ cos(2π·0.618) = −0.74). The first voice in 'voice'
    // sounds as in 'global' (phase 0: the sine buffer ≡ the native oscillator).
    {
      const NAME = 'per-voice LFO phase (global: together · per voice: 0.618 of a cycle apart · voice 0 = the global one · shape buffers)';
      let r;
      try {
        const problems = [];
        const st = { ...base, cutLfoLvl: 0, cutLfoSpd: 1, cutLfoShape: 'sine', mx1src: 'lfoCut', mx1dst: 'amp', mx1amt: 0.8 };
        const bG = await chord({ ...st, lfoPhase: 'global' }), bV = await chord({ ...st, lfoPhase: 'voice' });
        const g1 = track(bG, NOTE1, 0.3, 2.3), g2 = track(bG, NOTE2, 0.3, 2.3), v1 = track(bV, NOTE1, 0.3, 2.3), v2 = track(bV, NOTE2, 0.3, 2.3);
        const cG = corr(g1, g2), cV = corr(v1, v2), c11 = corr(g1, v1);
        if (!(swing(g1) > 2 && swing(v1) > 2 && swing(v2) > 2)) problems.push('the LFO does not move the amplitude (swing ' + [swing(g1), swing(v1), swing(v2)].map(x => x.toFixed(2)).join(' / ') + ')');
        if (!(cG > 0.95)) problems.push('global phase: the two notes do not move together (corr ' + cG.toFixed(3) + ')');
        if (!(cV < -0.4)) problems.push('per-voice phase: the two notes are not out of phase (corr ' + cV.toFixed(3) + ', expected ≈ −0.74)');
        if (!(c11 > 0.98)) problems.push('the first voice in «per voice» does not sound as in «global» (corr ' + c11.toFixed(3) + ')');
        // buffers of the native shapes: the native oscillator's phases (sin/tri/saw start at 0 rising, sqr at +1)
        const bf = lfoBuffers(new OfflineAudioContext(1, 8, SR)), q = n => bf[n].getChannelData(0), L = bf.sine.length;
        const okB = Math.abs(q('sine')[L / 4] - 1) < 1e-3 && q('square')[0] === 1 && q('square')[L / 2] === -1
          && Math.abs(q('triangle')[L / 4] - 1) < 1e-3 && Math.abs(q('sawtooth')[L / 4] - 0.5) < 1e-3 && Math.abs(q('sawtooth')[L / 2] + 1) < 1e-3;
        if (!okB) problems.push('the shape buffers do not reproduce the native oscillator\'s phases');
        console.log('voice phase: global corr', cG.toFixed(3), '· per voice', cV.toFixed(3), '· voice 0 vs global', c11.toFixed(3), '· swing', swing(v1).toFixed(2));
        r = { name: NAME, peak: analyze(bV).peak, ok: !problems.length, problems };
      } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
      push(r);
    }
    // Per-voice drift: 'drift' source → amplitude at 3 Hz (fast so it shows in
    // 2 s): each note wanders on its own (both move and not in step), the
    // render is REPRODUCIBLE (Weyl sequence: two renders bit-identical) and
    // at 0.005 Hz the drift barely moves in 2 s.
    {
      const NAME = 'per-voice drift («Drift (voice)» source · decorrelated voices · reproducible render · still at 0.005 Hz)';
      let r;
      try {
        const problems = [];
        const st = { ...base, mx1src: 'drift', mx1dst: 'amp', mx1amt: 1, mxDriftSpd: 3 };
        const bA = await chord(st), bB = await chord(st);
        const a1 = track(bA, NOTE1, 0.3, 2.3), a2 = track(bA, NOTE2, 0.3, 2.3);
        const cD = corr(a1, a2);
        if (!(swing(a1) > 1.5 && swing(a2) > 1.5)) problems.push('the drift does not move the amplitude (swing ' + swing(a1).toFixed(2) + ' / ' + swing(a2).toFixed(2) + ')');
        if (!(Math.abs(cD) < 0.85)) problems.push('the two voices drift the same (corr ' + cD.toFixed(3) + ')');
        const dA = bA.getChannelData(0), dB = bB.getChannelData(0); let md = 0;
        for (let i = 0; i < dA.length; i++) { const e = Math.abs(dA[i] - dB[i]); if (e > md) md = e; }
        if (!(md < 1e-6)) problems.push('two identical renders differ (max |Δ| ' + md.toExponential(2) + '): the drift is not deterministic');
        const bS = await chord({ ...st, mxDriftSpd: 0.005 });
        const s1 = track(bS, NOTE1, 0.3, 2.3);
        if (!(swing(s1) < 1.3)) problems.push('at 0.005 Hz the drift moves too much in 2 s (swing ' + swing(s1).toFixed(3) + ')');
        console.log('voice drift: corr between notes', cD.toFixed(3), '· swing', swing(a1).toFixed(2), swing(a2).toFixed(2), '· renders max |Δ|', md.toExponential(2), '· at 0.005 Hz swing', swing(s1).toFixed(3));
        r = { name: NAME, peak: analyze(bA).peak, ok: !problems.length, problems };
      } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
      push(r);
    }
  }

  // ---------- Recycler (Room): grains cut from the last seconds played ----------
  {
    body.appendChild(el('st-cat', 'Recycler'));
    const rmsW = (buf, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
      let q = 0; for (let i = i0; i < i1; i++) q += d[i] * d[i]; return Math.sqrt(q / Math.max(1, i1 - i0)); };
    const goertzel = (buf, f, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR)), N = i1 - i0;
      const c = 2 * Math.cos(2 * Math.PI * f / SR); let s1 = 0, s2 = 0;
      for (let i = i0; i < i1; i++) { const s0 = d[i] + c * s1 - s2; s2 = s1; s1 = s0; }
      return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / N; };
    // The worklet on its own, fed a 440 Hz sine that stops at `stop` s
    const run = async (secs, stop, params, pitch) => {
      const ctx = new OfflineAudioContext(2, Math.ceil(SR * secs), SR); await loadWorklets(ctx);
      const osc = ctx.createOscillator(); osc.frequency.value = 440;
      const rec = new AudioWorkletNode(ctx, 'recycle-processor', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
      for (const k in params) rec.parameters.get(k).value = params[k];
      rec.port.postMessage({ pitch });
      osc.connect(rec); rec.connect(ctx.destination); osc.start(0); osc.stop(stop);
      return ctx.startRendering();
    };
    {
      const NAME = 'recycler grains (an octave up: 880 from 440 · they outlive the input by the Memory and then stop — with Hold they stay · same input, same output · Color: each grain a band of its own)';
      let r;
      try {
        const problems = [];
        const P = { density: 20, size: 0.08, memory: 1, reverse: 0, color: 0, step: 0 };
        const a = await run(3.2, 1, P, 'oct'), b = await run(3.2, 1, P, 'oct');
        const q = goertzel(a, 880, 0.3, 1) / Math.max(1e-9, goertzel(a, 440, 0.3, 1));
        const during = rmsW(a, 0.3, 1), after = rmsW(a, 1.2, 1.8), gone = rmsW(a, 2.4, 3.2);
        if (!(q > 5)) problems.push('+12: 880 Hz / 440 Hz = ' + q.toFixed(1) + ' (expected ≫ 1)');
        if (!(during > 0.05)) problems.push('no grains while the input sounds (rms ' + during.toExponential(2) + ')');
        if (!(after > 0.02)) problems.push('the grains do not outlive the input (rms ' + after.toExponential(2) + ' at 1.2-1.8 s)');
        if (!(gone < 1e-5)) problems.push('grains still sound past the Memory (rms ' + gone.toExponential(2) + ' at 2.4-3.2 s)');
        const da = a.getChannelData(0), db = b.getChannelData(0); let same = true;
        for (let i = 0; i < da.length; i++) if (da[i] !== db[i]) { same = false; break; }
        if (!same) problems.push('two renders of the same input differ: the grains are not deterministic');
        // Color: a 440 Hz sine through bands drawn between 350 Hz and 6 kHz — grains far from it come out much
        // quieter, the few near it louder (up to ×Q): no longer the same signal, and bounded
        const c = await run(3.2, 1, { ...P, color: 1 }, 'uni'), c0 = await run(3.2, 1, P, 'uni');
        const col = rmsW(c, 0.3, 1) / Math.max(1e-9, rmsW(c0, 0.3, 1));
        if (analyze(c).bad || !(Math.abs(col - 1) > 0.1 && col > 0.05 && col < 2.5)) problems.push('Color: rms ×' + col.toFixed(2) + ' of the uncolored grains (expected different from 1 and bounded)');
        if (analyze(c).peak > 6) problems.push('Color: peak ' + analyze(c).peak.toFixed(2) + ' (the gain of the band is at most Q = 5)');
        // Hold: the same second of sine, and the grains are still there three seconds later; then sound again, and still
        const h = await run(4.2, 1, { ...P, hold: 1 }, 'oct'), held = rmsW(h, 3.2, 4.2);
        if (!(held > 0.5 * during)) problems.push('Hold: the grains do not stay after the input stops (rms ' + held.toExponential(2) + ' at 3.2-4.2 s, ' + during.toFixed(3) + ' while it sounded)');
        if (analyze(h).bad) problems.push('Hold: NaN/Inf');
        const u = await run(2, 2, { ...P, density: 40, size: 0.3 }, 'uni'), lvl = rmsW(u, 1, 2) / Math.SQRT1_2;
        if (!(lvl > 0.3 && lvl < 1.5)) problems.push('12 grains overlapping: level ×' + lvl.toFixed(2) + ' of the input (expected about ×0.6: 1/√N per grain)');
        console.log('recycler: +12 880/440', q.toFixed(1), '· rms during', during.toFixed(3), 'after', after.toFixed(3), 'gone', gone.toExponential(1), '· color rms ×' + col.toFixed(2), '· dense level ×' + lvl.toFixed(2), '· hold rms at 3.2-4.2 s', held.toFixed(3));
        r = { name: NAME, peak: analyze(a).peak, ok: !problems.length, problems };
      } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
      push(r);
    }
    {
      const NAME = 'recycler in tempo (one slice per step, on the grid · silence between slices)';
      let r;
      try {
        const problems = [];
        const STEP = 0.125, b = await run(3, 3, { chance: 1, size: 0.06, memory: 0.5, reverse: 0, color: 0, step: STEP }, 'uni');
        let inMin = 1, gapMax = 0;
        for (let k = 8; k < 22; k++) { inMin = Math.min(inMin, rmsW(b, k * STEP + 0.012, k * STEP + 0.05)); gapMax = Math.max(gapMax, rmsW(b, k * STEP + 0.07, k * STEP + 0.12)); }
        if (!(inMin > 0.05)) problems.push('a step without its slice (lowest rms inside a slice ' + inMin.toFixed(3) + ')');
        if (!(gapMax < 1e-4)) problems.push('sound between slices: they are off the grid (rms ' + gapMax.toExponential(2) + ')');
        console.log('recycler in tempo: lowest rms inside a slice', inMin.toFixed(3), '· highest between slices', gapMax.toExponential(1));
        r = { name: NAME, peak: analyze(b).peak, ok: !problems.length, problems };
      } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
      push(r);
    }
    // In the engine: a short pluck. Without the send the worklet is not even created; with it, the grains
    // keep the pluck going after it has died, and Parts / the Room see the same keys.
    {
      const NAME = 'recycler in the Room (no send: no worklet · with it, grains after the note has died · the tempo follows the BPM · panic silences it)';
      let r;
      try {
        const problems = [];
        const pl = { waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 6000, reso: 0.7, a: 0.002, d: 0.15, s: 0, r: 0.05, width: 0 };
        let born = null, step = null;
        const rend = async st => { loadState(st); const ctx = new OfflineAudioContext(2, Math.ceil(SR * 2.5), SR);
          const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx);
          born = !!eng.room.rec;
          if (born) ctx.suspend(1.5).then(() => { eng.set('recSync', '1/16'); eng.set('bpm', 90); ctx.resume(); });
          eng.noteOn('f', NOTE1); ctx.suspend(0.1).then(() => { eng.noteOff('f'); ctx.resume(); });
          const buf = await ctx.startRendering();
          if (born) step = eng.room.rec.parameters.get('step').value;   // read after the render: a scheduled value shows once the clock has passed it
          return buf; };
        const dry = await rend(pl); if (born) problems.push('Amount at 0 and the Recycler\'s worklet exists');
        const wet = await rend({ ...pl, recAmt: 0.8, recDens: 20, recSize: 0.1, recMem: 1, recPitch: 'oct' }); if (!born) problems.push('Amount at 0.8 and there is no worklet');
        const e0 = rmsW(dry, 0.5, 1.2), e1 = rmsW(wet, 0.5, 1.2);   // which grains hit the pluck is chance: a wide window, a low bar
        if (!(e1 > 1e-4 && e1 > 20 * e0)) problems.push('no grains after the pluck has died (rms ' + e1.toExponential(2) + ' with, ' + e0.toExponential(2) + ' without)');
        if (!(Math.abs(step - 60 / 90 / 4) < 1e-6)) problems.push('1/16 at 90 BPM: step ' + step + ' s (expected ' + (60 / 90 / 4).toFixed(4) + ')');
        if (analyze(wet).bad) problems.push('NaN/Inf');
        // panic: the memory is forgotten — grains at 0.6 s, clearRec at 0.7 s, silence from 0.75 s on
        { loadState({ ...pl, recAmt: 0.8, recDens: 20, recSize: 0.1, recMem: 1, recHold: 'on', reverbMix: 0 }); const ctx = new OfflineAudioContext(2, Math.ceil(SR * 1.5), SR);
          const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx);
          eng.noteOn('f', NOTE1); ctx.suspend(0.1).then(() => { eng.noteOff('f'); ctx.resume(); });
          ctx.suspend(0.7).then(() => { eng.allNotesOff(); eng.room.clearRec(); ctx.resume(); });
          const b = await ctx.startRendering(), before = rmsW(b, 0.45, 0.7), afterP = rmsW(b, 0.9, 1.5);
          if (!(before > 1e-3)) problems.push('panic test: no grains before the panic (rms ' + before.toExponential(2) + ')');
          if (!(afterP < 1e-6)) problems.push('after a panic the Recycler keeps sounding (rms ' + afterP.toExponential(2) + ')'); }
        console.log('recycler in the Room: rms 0.6-1.1 s with', e1.toExponential(2), 'without', e0.toExponential(2));
        r = { name: NAME, peak: analyze(wet).peak, ok: !problems.length, problems };
      } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
      push(r); loadState({});
    }
  }

  // ---------- Roadmap 5.0 · block 3: shimmer + freeze ----------
  {
    body.appendChild(el('st-cat', 'Shimmer and freeze'));
    const rmsW = (buf, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
      let s = 0; for (let i = i0; i < i1; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
    const goertzel = (buf, f, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR)), N = i1 - i0;
      const c = 2 * Math.cos(2 * Math.PI * f / SR); let s1 = 0, s2 = 0;
      for (let i = i0; i < i1; i++) { const s0 = d[i] + c * s1 - s2; s2 = s1; s1 = s0; }
      return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / N; };
    // The shifter on its own: a 440 Hz sine goes in and comes out at 880 (+12) or at
    // 659.3 (+7), with the original fundamental ≫ below and the energy preserved
    // (sin² + cos² = 1 between the two heads).
    {
      const NAME = 'pitch shifter (440 Hz → 880 at +12 · → 659 at +7 · energy preserved)';
      let r;
      try {
        const problems = [];
        const shift = async semis => {
          const ctx = new OfflineAudioContext(1, Math.ceil(SR * 2), SR); await loadWorklets(ctx);
          const osc = ctx.createOscillator(); osc.frequency.value = 440;
          const sh = new AudioWorkletNode(ctx, 'shift-processor', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
          sh.parameters.get('semitones').value = semis;
          osc.connect(sh); sh.connect(ctx.destination); osc.start();
          return ctx.startRendering();
        };
        const b12 = await shift(12), b7 = await shift(7);
        const q12 = goertzel(b12, 880, 0.5, 2) / Math.max(1e-9, goertzel(b12, 440, 0.5, 2));
        const q7 = goertzel(b7, 440 * Math.pow(2, 7 / 12), 0.5, 2) / Math.max(1e-9, goertzel(b7, 440, 0.5, 2));
        const e12 = rmsW(b12, 0.5, 2) / Math.SQRT1_2;   // RMS of a sine of amplitude 1 = 0.707
        if (!(q12 > 10)) problems.push('+12: 880 Hz / 440 Hz = ' + q12.toFixed(1) + ' (expected ≫ 1)');
        if (!(q7 > 10)) problems.push('+7: 659 Hz / 440 Hz = ' + q7.toFixed(1) + ' (expected ≫ 1)');
        if (!(e12 > 0.5 && e12 < 1.4)) problems.push('+12: the energy is not preserved (relative RMS ' + e12.toFixed(2) + ')');
        if (analyze(b12).bad) problems.push('NaN/Inf');
        console.log('shifter: +12 880/440', q12.toFixed(1), '· +7 659/440', q7.toFixed(1), '· energy', e12.toFixed(2));
        r = { name: NAME, peak: analyze(b12).peak, ok: !problems.length, problems };
      } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
      push(r);
    }
    // Shimmer in the Room: a pluck (Size 4) with and without the loop, on the plate and on the
    // IR. With full shimmer the tail at 3-4 s is brighter (tilt) and MUCH
    // denser (RMS) than without it, and it does not grow (energy per pass 0.8 < 1): at
    // 7-8 s it weighs less than at 2-3 s. The loop gain comes from the energy
    // of the reverb (reverbEnergyGain): it checks that the value computed for
    // the plate at Size 4 reproduces the Node measurement (0.19).
    {
      const NAME = 'shimmer in the Room (plate and IR: the tail brightens and fills up · stable with the loop at full · calibrated gain)';
      let r;
      try {
        const problems = [], meas = {};
        const pl = { waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 6000, reso: 0.7, a: 0.002, d: 0.1, s: 0, r: 0.05, width: 0,
                     reverbMix: 0.6, reverbSize: 4, reverbDamp: 0, reverbPre: 0, shimInt: '+12' };
        let peak = 0;
        for (const type of ['plate', 'hall']) {
          loadState({ ...pl, reverbType: type, shimAmt: 0 });
          const b0 = await renderOne(structuredClone(engine.S), { secs: 8, offAt: 0.1 });
          loadState({ ...pl, reverbType: type, shimAmt: 1 });
          const b1 = await renderOne(structuredClone(engine.S), { secs: 8, offAt: 0.1 });
          const t0 = tiltW(b0, 3, 4), t1 = tiltW(b1, 3, 4), e0 = rmsW(b0, 3, 4), e1 = rmsW(b1, 3, 4);
          const growth = rmsW(b1, 7, 8) / Math.max(1e-9, rmsW(b1, 2, 3));
          meas[type] = { t0, t1, e0, e1, growth };
          if (!(e1 > 1e-3 * HR)) problems.push(type + ': no tail with shimmer (' + dB(e1) + ')');
          if (!(t1 > 1.5 * t0)) problems.push(type + ': the shimmer does not brighten the tail (tilt ' + t1.toExponential(2) + ' vs ' + t0.toExponential(2) + ')');
          if (!(e1 > 3 * e0)) problems.push(type + ': the shimmer does not fill the tail (rms ' + dB(e1) + ' vs ' + dB(e0) + ')');
          if (!(growth < 1)) problems.push(type + ': the tail GROWS with the loop at full (×' + growth.toFixed(2) + ' between 2 s and 7 s)');
          const a1 = analyze(b1); peak = Math.max(peak, a1.peak);
          if (a1.bad || a1.peak > 1) problems.push(type + ': NaN/Inf or clipping with shimmer');
        }
        const gP = reverbEnergyGain('plate', 4), gI = reverbEnergyGain('hall', 4);
        if (!(Math.abs(gP - 0.189) < 0.01 && Math.abs(gI - 0.28) < 0.01)) problems.push('reverbEnergyGain at Size 4: plate ' + gP.toFixed(3) + ' (measured 0.189) · IR ' + gI.toFixed(3) + ' (0.280)');
        console.log('shimmer: plate tilt with/without', meas.plate.t1.toExponential(2), meas.plate.t0.toExponential(2), 'rms', dB(meas.plate.e1), dB(meas.plate.e0), '7 s/2 s', meas.plate.growth.toFixed(3),
                    '· IR tilt', meas.hall.t1.toExponential(2), meas.hall.t0.toExponential(2), 'rms', dB(meas.hall.e1), dB(meas.hall.e0), '7 s/2 s', meas.hall.growth.toFixed(3), '· G plate/IR', gP.toFixed(3), gI.toFixed(3));
        r = { name: NAME, peak, ok: !problems.length, problems };
      } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
      push(r);
    }
    // Freeze: pluck on a SHORT plate (Size 2); freezing at 0.5 s keeps the tail
    // (at 5 s it weighs as much as at 1 s) while without freezing it has died out; releasing
    // at 3 s lets it fall; with the IR, setFreeze does nothing (there is no state).
    {
      const NAME = 'freeze (the tail stays · release and it falls · plate only)';
      let r;
      try {
        const problems = [];
        const pl = { waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 6000, reso: 0.7, a: 0.002, d: 0.1, s: 0, r: 0.05, width: 0,
                     reverbType: 'plate', reverbMix: 0.6, reverbSize: 2, reverbDamp: 0, reverbPre: 0 };
        const rend = async (st, actions) => { loadState(st); const ctx = new OfflineAudioContext(2, Math.ceil(SR * 6), SR);
          const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx);
          eng.noteOn('f', NOTE1); ctx.suspend(0.1).then(() => { eng.noteOff('f'); ctx.resume(); });
          for (const [t, fn] of actions) ctx.suspend(t).then(() => { fn(eng); ctx.resume(); });
          return ctx.startRendering(); };
        const bFree = await rend(pl, []);
        const bFrz = await rend(pl, [[0.5, e => { if (!e.room.setFreeze(true)) problems.push('setFreeze(true) did not act with the plate'); }]]);
        const bReleased = await rend(pl, [[0.5, e => e.room.setFreeze(true)], [3.0, e => e.room.setFreeze(false)]]);
        let irOk = true;
        await rend({ ...pl, reverbType: 'hall' }, [[0.5, e => { irOk = e.room.setFreeze(true) === false && !e.room.frozen; }]]);
        const hold = rmsW(bFrz, 5, 5.5) / Math.max(1e-9, rmsW(bFrz, 1, 1.5)), free = rmsW(bFree, 5, 5.5) / Math.max(1e-9, rmsW(bFree, 1, 1.5));
        const drop = rmsW(bReleased, 5.5, 6) / Math.max(1e-9, rmsW(bReleased, 2.5, 3));
        if (!(rmsW(bFrz, 5, 5.5) > 1e-3)) problems.push('frozen, the tail dies out (' + dB(rmsW(bFrz, 5, 5.5)) + ' at 5 s)');
        if (!(hold > 0.6 && hold < 1.5)) problems.push('frozen, the tail does not hold (5 s / 1 s = ' + hold.toFixed(3) + ')');
        if (!(free < 0.05)) problems.push('without freezing, the Size 2 tail should have died out (5 s / 1 s = ' + free.toFixed(3) + ')');
        if (!(drop < 0.2)) problems.push('on release it does not fall (6 s / 3 s = ' + drop.toFixed(3) + ')');
        if (!irOk) problems.push('with the IR, setFreeze should do nothing');
        if (analyze(bFrz).bad || analyze(bFrz).peak > 1) problems.push('NaN/Inf or clipping while frozen');
        console.log('freeze: 5 s / 1 s frozen', hold.toFixed(3), '· free', free.toExponential(2), '· after release 6 s / 3 s', drop.toExponential(2));
        r = { name: NAME, peak: analyze(bFrz).peak, ok: !problems.length, problems };
      } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
      push(r);
    }
  }

  // ---------- Dist · Flanger: the part's insert (worklets/destroy-processor.js, 2026-11-07) ----------
  // The worklet on its own (a known signal in, the parameters set) and then through the engine:
  // transparent at 0 and its two Dist branches aligned (the old one had the wet 128 frames late:
  // a comb at every in-between amount) · Soft = the old Dist's law · the types · the crush · Lows ·
  // the flanger's tuned comb and its splices · the matrix at part level.
  {
    body.appendChild(el('st-cat', 'Dist · Flanger'));
    const LAT = 31;
    const one = async (NAME, fn) => {
      let r;
      try { const problems = [], peak = await fn(problems); r = { name: NAME, peak: peak || 0, ok: !problems.length, problems }; }
      catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
      push(r);
    };
    // the worklet alone: `sig` in (mono, upmixed), each parameter a number or a function(param) that automates it
    const fxRun = async (sig, params) => {
      const ctx = new OfflineAudioContext(2, sig.length, SR); await loadWorklets(ctx);
      const fx = new AudioWorkletNode(ctx, 'destroy-processor', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
        channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
      for (const [k, v] of Object.entries(params)) { const p = fx.parameters.get(k); if (typeof v === 'function') v(p); else p.value = v; }
      const b = ctx.createBuffer(1, sig.length, SR); b.copyToChannel(sig, 0);
      const s = ctx.createBufferSource(); s.buffer = b; s.connect(fx); fx.connect(ctx.destination); s.start();
      return (await ctx.startRendering()).getChannelData(0);
    };
    const gen = (secs, f) => { const n = Math.round(secs * SR), x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = f(i / SR, i); return x; };
    const sine = (hz, amp, secs) => gen(secs, t => amp * Math.sin(2 * Math.PI * hz * t));
    const noise = (amp, secs) => { let s = 12345; return gen(secs, () => { s = (s * 1664525 + 1013904223) >>> 0; return amp * (s / 4294967296 * 2 - 1); }); };
    const peakOf = d => { let p = 0; for (const v of d) p = Math.max(p, Math.abs(v)); return p; };
    const rmsW1 = (d, t0, t1) => { let s = 0; const i0 = Math.round(t0 * SR), i1 = Math.min(d.length, Math.round(t1 * SR)); for (let i = i0; i < i1; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
    const goe = (d, f, t0, t1) => { const i0 = Math.round(t0 * SR), i1 = Math.min(d.length, Math.round(t1 * SR)), c = 2 * Math.cos(2 * Math.PI * f / SR);
      let s1 = 0, s2 = 0; for (let i = i0; i < i1; i++) { const s0 = d[i] + c * s1 - s2; s2 = s1; s1 = s0; } return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / (i1 - i0); };

    await one('Dist · Flanger at 0 is transparent (the part 31 samples later, exactly) · the Dist\'s dry and wet branches land on the same sample (one echo, not two: no comb)', async problems => {
      const x = noise(0.3, 0.5), y = await fxRun(x, { amount: 0, mix: 0, fb: 0 });
      let err = 0; for (let i = LAT; i < x.length; i++) err = Math.max(err, Math.abs(y[i] - x[i - LAT]));
      if (!(err < 1e-6)) problems.push('at 0 the output is not the input ' + LAT + ' samples later (largest error ' + err.toExponential(2) + ')');
      // an impulse small enough for the curve to be linear: with Dist 0.5 both branches must come out at the same instant
      const z = await fxRun(gen(0.3, (t, i) => (i === 4410 ? 0.001 : 0)), { amount: 0.5, mix: 0 });
      let at = 0; for (let i = 0; i < z.length; i++) if (Math.abs(z[i]) > Math.abs(z[at])) at = i;
      let second = 0; for (let i = 0; i < z.length; i++) if (Math.abs(i - at) > 40) second = Math.max(second, Math.abs(z[i]));
      if (at - 4410 !== LAT) problems.push('the impulse comes out ' + (at - 4410) + ' samples later (expected ' + LAT + ')');
      if (!(second < 0.01 * Math.abs(z[at]))) problems.push('a second echo at ' + (second / Math.abs(z[at]) * 100).toFixed(1) + ' % of the first: the branches are not aligned');
      console.log('fx: at 0 largest error', err.toExponential(2), '· impulse after', at - 4410, '· second echo', (second / Math.abs(z[at])).toExponential(2));
      return peakOf(z);
    });
    await one('Dist «Soft» follows the old Dist\'s law (tanh k = 4, drive and blend from one knob)', async problems => {
      const a = 0.6, x = sine(220, 0.8, 0.5), y = await fxRun(x, { amount: a, mix: 0 });
      const law = v => (1 - a) * v + a * Math.tanh(4 * Math.max(-1, Math.min(1, (1 + 6 * a) * v))) / Math.tanh(4) / (1 + a);
      let e = 0, en = 0; for (let i = 4410; i < x.length; i++) { const ref = law(x[i - LAT]); e += (y[i] - ref) ** 2; en += ref * ref; }
      const rel = Math.sqrt(e / en);
      if (!(rel < 0.05)) problems.push('it departs from the law by ' + (rel * 100).toFixed(1) + ' % (only the oversampling\'s band limit and the DC blocker should separate them)');
      console.log('fx soft vs the law: relative error', rel.toFixed(4));
      return peakOf(y);
    });
    await one('Dist types: Hard clips flat · Fuzz chokes the tail (dead zone) · Rect gives the octave · switching type doesn\'t click', async problems => {
      const x = sine(220, 0.8, 0.6);
      const yr = await fxRun(x, { amount: 1, type: 3, mix: 0 });
      const oct = goe(yr, 440, 0.2, 0.6) / Math.max(1e-9, goe(yr, 220, 0.2, 0.6));
      if (!(oct > 10)) problems.push('Rect: 440 Hz / 220 Hz = ' + oct.toFixed(1) + ' (expected ≫ 1: the octave)');
      const yh = await fxRun(x, { amount: 1, type: 1, mix: 0 });
      const crest = peakOf(yh.subarray(8820)) / rmsW1(yh, 0.2, 0.6);
      if (!(crest < 1.15)) problems.push('Hard: crest factor ' + crest.toFixed(2) + ' (a flat clip ≈ 1, a sine 1.41)');
      const yf = await fxRun(gen(1.5, t => 0.8 * Math.exp(-7 * t) * Math.sin(2 * Math.PI * 220 * t)), { amount: 1, type: 2, mix: 0 });
      const loud = rmsW1(yf, 0.1, 0.2), tail = rmsW1(yf, 1.3, 1.5);
      if (!(tail < loud * 1e-3)) problems.push('Fuzz: the tail doesn\'t choke (' + (tail / loud).toExponential(2) + ' of the loud part)');
      const ys = await fxRun(sine(220, 0.5, 0.6), { amount: 0.7, mix: 0, type: p => { p.setValueAtTime(0, 0); p.setValueAtTime(1, 0.3); } });
      const step = (t0, t1) => { let m = 0; for (let i = Math.round(t0 * SR); i < Math.round(t1 * SR); i++) m = Math.max(m, Math.abs(ys[i] - ys[i - 1])); return m; };
      const sAt = step(0.29, 0.33), sElse = Math.max(step(0.1, 0.28), step(0.35, 0.55));
      if (!(sAt < 1.3 * sElse)) problems.push('switching type clicks (largest step ' + sAt.toFixed(3) + ' against ' + sElse.toFixed(3) + ' elsewhere)');
      console.log('fx types: rect 440/220', oct.toFixed(1), '· hard crest', crest.toFixed(2), '· fuzz tail', (tail / loud).toExponential(2), '· type switch', sAt.toFixed(3), 'vs', sElse.toFixed(3));
      return peakOf(yr);
    });
    await one('Crush: Bits at the end = 1 bit (3 levels) · at 0.8 = 4 bits (≤ 17 levels) · Rate holds at the frequency its knob shows', async problems => {
      const x = sine(1000, 0.9, 0.5), levels = d => new Set(Array.from(d.subarray(4410), v => Math.round(v * 1e6))).size;
      const n1 = levels(await fxRun(x, { bits: 1, mix: 0 })), n4 = levels(await fxRun(x, { bits: 0.8, mix: 0 }));
      if (n1 > 3) problems.push('Bits 1: ' + n1 + ' levels (expected ≤ 3)');
      if (n4 > 17) problems.push('Bits 0.8: ' + n4 + ' levels (expected ≤ 17)');
      const r = 0.45, hz = crushHzOf(r), yr = await fxRun(x, { rate: r, mix: 0 });
      let ch = 0; for (let i = 4411; i < yr.length; i++) if (yr[i] !== yr[i - 1]) ch++;
      const meas = ch / ((yr.length - 4411) / SR);
      if (!(Math.abs(meas / hz - 1) < 0.03)) problems.push('Rate ' + r + ': it holds ' + meas.toFixed(0) + ' times a second, the knob says ' + hz.toFixed(0) + ' Hz');
      console.log('fx crush: levels at 1 bit', n1, '· at 4 bits', n4, '· rate', meas.toFixed(0), 'Hz vs', hz.toFixed(0));
      return 0.9;
    });
    await one('Lows: under Lows the bass comes out whole through a hard clip, and without the low junk the clip throws down there', async problems => {
      // a bass at 55 Hz and two highs whose difference tone falls at 80 Hz. The window (0.3-0.9 s) holds
      // whole cycles of every frequency measured: no leakage from the bass into its neighbours
      const x = gen(1, t => 0.5 * Math.sin(2 * Math.PI * 55 * t) + 0.25 * Math.sin(2 * Math.PI * 1500 * t) + 0.25 * Math.sin(2 * Math.PI * 1580 * t));
      // Hard (symmetric) clips the bass along with the highs: its 3rd harmonic. The difference tone is 2nd order,
      // which only an even curve makes: Rect throws it down at 80 Hz LOUDER than the bass — the residue's high-pass keeps it out
      const yk = await fxRun(x, { amount: 1, type: 1, keep: 150, mix: 0 }), yn = await fxRun(x, { amount: 1, type: 1, mix: 0 });
      const fk = await fxRun(x, { amount: 1, type: 3, keep: 150, mix: 0 }), fn = await fxRun(x, { amount: 1, type: 3, mix: 0 });
      const g = (d, f) => goe(d, f, 0.3, 0.9), db = v => 20 * Math.log10(Math.max(1e-12, v));
      const bass = d => db(g(d, 55) / g(x, 55)), h3 = d => db(g(d, 165) / g(d, 55)), junk = d => db(g(d, 80) / g(d, 55));
      const bk = bass(yk), hk = h3(yk), hn = h3(yn), jk = junk(fk), jn = junk(fn);
      if (!(Math.abs(bk) < 1)) problems.push('with Lows the bass changes by ' + bk.toFixed(1) + ' dB');
      if (!(hk < -40)) problems.push('with Lows the bass still gets clipped (3rd harmonic at ' + hk.toFixed(1) + ' dB)');
      if (!(hn > -30)) problems.push('without Lows the hard clip should mangle the bass (3rd at ' + hn.toFixed(1) + ' dB): the test proves nothing');
      if (!(jk < -20)) problems.push('with Lows the rectifier\'s 80 Hz difference tone stays at ' + jk.toFixed(1) + ' dB from the bass');
      if (!(jn > 0)) problems.push('without Lows the rectifier should throw an 80 Hz difference tone over the bass (' + jn.toFixed(1) + ' dB): the test proves nothing');
      console.log('fx lows: bass', bk.toFixed(2), 'dB · hard 3rd with/without', hk.toFixed(1), hn.toFixed(1), 'dB · rect 80 Hz junk with/without', jk.toFixed(1), jn.toFixed(1), 'dB');
      return peakOf(yk);
    });
    await one('Flanger: Manual tunes the comb (+ feedback: peaks at 1/τ · −: at 1/2τ) · a jump of its LFO is spliced, not slid (no chirp)', async problems => {
      const x = noise(0.2, 1);
      const yp = await fxRun(x, { mix: 1, depth: 0, delay: 1 / 440, fb: 0.9 }), yn = await fxRun(x, { mix: 1, depth: 0, delay: 1 / 440, fb: -0.9 });
      const pos = goe(yp, 440, 0.2, 1) / goe(yp, 660, 0.2, 1), neg = goe(yn, 220, 0.2, 1) / goe(yn, 440, 0.2, 1);
      if (!(pos > 5)) problems.push('+fb: 440 Hz / 660 Hz = ' + pos.toFixed(1) + ' (expected ≫ 1: the comb rings at 1/τ)');
      if (!(neg > 5)) problems.push('−fb: 220 Hz / 440 Hz = ' + neg.toFixed(1) + ' (expected ≫ 1: the hollow comb rings at 1/2τ)');
      // the LFO jumps from −1 to +1 at 0.5 s (τ from 1.7 to 8.3 ms): sliding would bend the pitch for tens of ms;
      // spliced, the 440 Hz periods around the jump keep their length (at most a couple move, from the crossfade's phase)
      const yj = await fxRun(sine(440, 0.5, 1), { mix: 1, fb: 0, depth: 1, delay: 0.005, lfo: p => { p.setValueAtTime(-1, 0); p.setValueAtTime(1, 0.5); } });
      const zc = []; for (let i = Math.round(0.45 * SR); i < Math.round(0.65 * SR); i++) if (yj[i - 1] < 0 && yj[i] >= 0) zc.push(i - 1 + yj[i - 1] / (yj[i - 1] - yj[i]));
      let off = 0; for (let k = 1; k < zc.length; k++) if (Math.abs((zc[k] - zc[k - 1]) / (SR / 440) - 1) > 0.05) off++;
      if (!(off <= 3)) problems.push(off + ' periods off by more than 5 % around the jump (a slide would bend ~20)');
      console.log('fx flanger: +fb 440/660', pos.toFixed(1), '· −fb 220/440', neg.toFixed(1), '· periods off around the jump', off, 'of', zc.length - 1);
      return peakOf(yj);
    });
    // The same comb lived in the Filter's Drive (per voice) and in the Tape's saturation (master): their
    // saturated branch went through an oversampled WaveShaper and arrived 128 frames late. A saw quiet
    // enough for the curves to be linear must keep its harmonics in proportion (before: 30 dB of spread)
    await one('Filter Drive (soft and fold) and Tape saturation: the clean and saturated branches aligned (a quiet saw keeps its harmonics in proportion: no comb)', async problems => {
      const base = { waveA: 'sawtooth', levelA: 0.03, levelB: 0, cutoff: 20000, reso: -3, a: 0.005, d: 0.1, s: 1, r: 0.1, master: 1 };
      const rend = async st => { loadState(st); return (await renderOne(structuredClone(engine.S), { secs: 1.5, offAt: 1.3 })).getChannelData(0); };
      const ref = await rend(base), t1 = 0.4 + Math.round(0.8 * NOTE1) / NOTE1;   // whole periods
      const spread = d => { const r = []; for (let h = 1; h <= 30; h++) r.push(20 * Math.log10(goe(d, h * NOTE1, 0.4, t1) / goe(ref, h * NOTE1, 0.4, t1))); return Math.max(...r) - Math.min(...r); };
      const out = [];
      for (const [label, extra] of [['Drive 0.2', { filterDrive: 0.2 }], ['Drive fold 0.3', { filterDrive: 0.3, driveChar: 'fold' }], ['Tape 0.5', { tapeSat: 0.5 }]]) {
        const s = spread(await rend({ ...base, ...extra })); out.push(label + ' ' + s.toFixed(2));
        if (!(s < 0.5)) problems.push(label + ': the harmonics spread ' + s.toFixed(1) + ' dB from the clean render (a comb: the branches are not aligned)');
      }
      console.log('aligned branches: spread in dB ·', out.join(' · '));
      return 0;
    });
    await one('Matrix → Dist · Flanger (part level): Steps → Dist destroys only the steps at 1 · a per-note source (velocity) does nothing and doesn\'t even wake the insert · the flanger\'s LFO in tempo', async problems => {
      const base = { waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 8000, reso: -3, a: 0.005, d: 0.1, s: 1, r: 0.1, bpm: 120,
                     st1Pat: '0 1', st1Div: '1/8', mx1src: 'st1', mx1dst: 'dist', mx1amt: 0 };
      const rend = async st => { loadState(st); const s = structuredClone(engine.S), ctx = new OfflineAudioContext(2, Math.ceil(SR * 1.3), SR);
        const eng = new AudioEngine(); eng.S = s; await eng.init(ctx);
        eng.noteOn('n', NOTE1); ctx.suspend(1.1).then(() => { eng.noteOff('n'); ctx.resume(); });
        return { d: (await ctx.startRendering()).getChannelData(0), eng }; };
      const r0 = await rend(base), r1 = await rend({ ...base, mx1amt: 1 });
      const diff = (a, b) => { let e = 0, en = 0; for (let i = Math.round(a * SR); i < Math.round(b * SR); i++) { e += (r1.d[i] - r0.d[i]) ** 2; en += r0.d[i] ** 2; } return Math.sqrt(e / Math.max(1e-12, en)); };
      const w = [diff(0.05, 0.22), diff(0.3, 0.47), diff(0.55, 0.72), diff(0.8, 0.97)];   // 1/8 at 120 = 0.25 s: 0 · 1 · 0 · 1
      if (!(w[0] < 0.01 && w[2] < 0.01)) problems.push('the 0 steps change (' + w[0].toFixed(3) + ', ' + w[2].toFixed(3) + ')');
      if (!(w[1] > 0.1 && w[3] > 0.1)) problems.push('the 1 steps aren\'t destroyed (' + w[1].toFixed(3) + ', ' + w[3].toFixed(3) + ')');
      const rv = await rend({ ...base, mx1src: 'vel', mx1amt: 1 }), rz = await rend({ ...base, mx1src: 'off' });
      let dv = 0; for (let i = 0; i < rv.d.length; i++) dv = Math.max(dv, Math.abs(rv.d[i] - rz.d[i]));
      if (rv.eng.fx) problems.push('Velocity → Dist woke the insert (a per-note source can\'t reach it)');
      if (dv !== 0) problems.push('Velocity → Dist changed the sound (largest difference ' + dv.toExponential(2) + ')');
      const rf = await rend({ ...base, mx1src: 'off', flAmt: 0.5, flSync: '1 bar', flShape: 'triangle' }), l = rf.eng.flLFO;
      if (!(l && l.sync === 4 && Math.abs(l.hz - 0.5) < 1e-9 && l.shape === 'triangle')) problems.push('flanger LFO: sync ' + (l && l.sync) + ' beats, ' + (l && l.hz) + ' Hz, shape ' + (l && l.shape) + ' (expected 4 · 0.5 · triangle)');
      console.log('fx matrix: steps 0/1/0/1', w.map(v => v.toFixed(3)).join(' '), '· velocity diff', dv);
      return peakOf(r1.d);
    });
  }

  // ---------- Roadmap 5.0 · block 4: performance sources ----------
  // Wheel, aftertouch and expression as matrix sources (0..1 per engine). The
  // value is set through the API (setPerf) before the note and the effect is measured through the
  // real path: wheel → cutoff opens (tilt), aftertouch → pitch rises 600 ct (zero
  // crossings), expression → amplitude at −0.8 leaves 20 %. And synthetic MIDI (CC1,
  // channel pressure, CC11) reaches the live engine's sources; the on-screen wheel
  // follows CC1.
  {
    body.appendChild(el('st-cat', 'Performance sources'));
    const NAME = 'performance sources (wheel → cutoff · aftertouch → pitch 600 ct · expression → amplitude · MIDI CC1/pressure/CC11 · the wheel follows CC1)';
    let r;
    try {
      const problems = [];
      const rmsW = (buf, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
        let s = 0; for (let i = i0; i < i1; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
      const hzOf = (buf, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
        let n = 0; for (let i = i0 + 1; i < i1; i++) if ((d[i - 1] < 0) !== (d[i] < 0)) n++; return n / 2 / ((i1 - i0) / SR); };
      const perfRender = async (st, id, v, secs = 1.2) => { loadState(st); const ctx = new OfflineAudioContext(2, Math.ceil(SR * secs), SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx); eng.setPerf(id, v);
        eng.noteOn('p', NOTE1); return ctx.startRendering(); };
      const saw = { waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 400, reso: 0.7, filterSlope: '24', a: 0.005, d: 0.05, s: 1, r: 0.05, width: 0, amplitude: 0.3, master: 0.4 };
      const w0 = await perfRender({ ...saw, mx1src: 'wheel', mx1dst: 'cutoff', mx1amt: 0.6 }, 'wheel', 0);
      const w1 = await perfRender({ ...saw, mx1src: 'wheel', mx1dst: 'cutoff', mx1amt: 0.6 }, 'wheel', 1);
      const tw = tiltW(w1, 0.3, 1.1) / Math.max(1e-12, tiltW(w0, 0.3, 1.1));
      if (!(tw > 3)) problems.push('the wheel does not open the filter (tilt ×' + tw.toFixed(2) + ')');
      const sine = { waveA: 'sine', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.005, d: 0.05, s: 1, r: 0.05, width: 0, amplitude: 0.3, master: 0.4 };
      const atB = await perfRender({ ...sine, mx1src: 'at', mx1dst: 'pitch', mx1amt: 0.5 }, 'at', 1);
      const fAt = hzOf(atB, 0.3, 1.1), fExp = NOTE1 * Math.pow(2, 0.5);
      if (!(Math.abs(fAt - fExp) < 2.5)) problems.push('aftertouch does not raise the pitch 600 ct (' + fAt.toFixed(1) + ' Hz, expected ' + fExp.toFixed(1) + ')');
      const e0 = await perfRender({ ...sine, mx1src: 'expr', mx1dst: 'amp', mx1amt: -0.8 }, 'expr', 0);
      const e1 = await perfRender({ ...sine, mx1src: 'expr', mx1dst: 'amp', mx1amt: -0.8 }, 'expr', 1);
      const qe = rmsW(e1, 0.3, 1.1) / Math.max(1e-9, rmsW(e0, 0.3, 1.1));
      if (!(qe > 0.15 && qe < 0.25)) problems.push('expression does not attenuate (×' + qe.toFixed(3) + ', expected 0.20)');
      // the wheel's default job: with no matrix row of its own it is vibrato — ±WHEEL_VIB_CT at the top, the
      // Vibrato LFO's speed (per-cycle frequency from interpolated zero crossings); a row that takes the wheel ends it
      const devCt = buf => { const d = buf.getChannelData(0), zs = [];
        for (let i = Math.floor(0.3 * SR) + 1; i < Math.floor(1.1 * SR); i++) if (d[i - 1] < 0 && d[i] >= 0) zs.push(i - 1 + d[i - 1] / (d[i - 1] - d[i]));
        let lo = Infinity, hi = 0; for (let i = 1; i < zs.length; i++) { const f = SR / (zs[i] - zs[i - 1]); lo = Math.min(lo, f); hi = Math.max(hi, f); }
        return 1200 * Math.log2(hi / lo) / 2; };
      const v0 = devCt(await perfRender(sine, 'wheel', 0)), v1 = devCt(await perfRender(sine, 'wheel', 1));
      const vHalf = devCt(await perfRender(sine, 'wheel', 0.5)), vRow = devCt(await perfRender({ ...sine, mx1src: 'wheel', mx1dst: 'pan', mx1amt: 0.5 }, 'wheel', 1));
      if (!(v0 < 0.5)) problems.push('wheel at rest: the pitch moves ±' + v0.toFixed(1) + ' ct');
      if (!(Math.abs(v1 - WHEEL_VIB_CT) < 4)) problems.push('wheel at the top: vibrato ±' + v1.toFixed(1) + ' ct (expected ±' + WHEEL_VIB_CT + ')');
      if (!(Math.abs(vHalf - WHEEL_VIB_CT / 2) < 3)) problems.push('wheel at half: vibrato ±' + vHalf.toFixed(1) + ' ct (expected ±' + WHEEL_VIB_CT / 2 + ')');
      if (!(vRow < 0.5)) problems.push('a matrix row took the wheel and the vibrato stays (±' + vRow.toFixed(1) + ' ct)');
      console.log('wheel vibrato: rest ±' + v0.toFixed(2) + ' ct · half ±' + vHalf.toFixed(1) + ' · top ±' + v1.toFixed(1) + ' · with a row ±' + vRow.toFixed(2));
      // synthetic MIDI on the live engine (no device): CC1 at full, pressure 64, CC11 at 0
      handleMidi([0xb0, 1, 127]); handleMidi([0xd0, 64]); handleMidi([0xb0, 11, 0]);
      const pv = { ...engine.perfVal }, wheelEl = document.getElementById('kbWheel');
      if (!(pv.wheel === 1 && Math.abs(pv.at - 64 / 127) < 1e-9 && pv.expr === 0)) problems.push('MIDI → sources: ' + JSON.stringify(pv));
      if (wheelEl && +wheelEl.value !== 1) problems.push('the on-screen wheel does not follow CC1 (' + wheelEl.value + ')');
      handleMidi([0xb0, 1, 0]); handleMidi([0xd0, 0]);   // rest
      loadState({});
      console.log('performance: wheel tilt x', tw.toFixed(2), '· aftertouch', fAt.toFixed(1), 'Hz (expected', fExp.toFixed(1) + ')', '· expression x', qe.toFixed(3), '· MIDI', JSON.stringify(pv));
      r = { name: NAME, peak: analyze(w1).peak, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  // Macros (Roadmap 7.0 · 2.5): preset knobs as matrix sources. (1) a
  // single knob to several targets: Macro 1 → pitch +0.5 (600 ct) and → amplitude −0.5 in
  // two slots; with the macro at 1 the note rises 600 ct and drops to half, at 0 it sounds
  // as without the matrix; (2) Macro 2 → cutoff opens the filter; (3) the knob reaches the live
  // engine and is saved in the preset (snapshot), and the matrix offers them as sources;
  // (4) with no slot using it, the knob is dimmed with its reason (deps).
  {
    const NAME = 'macros (one knob, several targets · cutoff · to the engine and the preset · matrix sources · dimmed if nobody uses them)';
    let r;
    try {
      const problems = [];
      const rmsW = (buf, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
        let s = 0; for (let i = i0; i < i1; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
      const hzOf = (buf, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
        let n = 0; for (let i = i0 + 1; i < i1; i++) if ((d[i - 1] < 0) !== (d[i] < 0)) n++; return n / 2 / ((i1 - i0) / SR); };
      const render = async st => { loadState(st); const ctx = new OfflineAudioContext(2, Math.ceil(SR * 1.2), SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx); eng.noteOn('m', NOTE1); return ctx.startRendering(); };
      const keep = snapshot();
      const sine = { waveA: 'sine', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.005, d: 0.05, s: 1, r: 0.05, width: 0, amplitude: 0.3, master: 0.4,
        mx1src: 'mac1', mx1dst: 'pitch', mx1amt: 0.5, mx2src: 'mac1', mx2dst: 'amp', mx2amt: -0.5 };
      const s0 = await render({ ...sine, macro1: 0 }), s1 = await render({ ...sine, macro1: 1 });
      const f0 = hzOf(s0, 0.3, 1.1), f1 = hzOf(s1, 0.3, 1.1), fExp = NOTE1 * Math.pow(2, 0.5), q = rmsW(s1, 0.3, 1.1) / Math.max(1e-9, rmsW(s0, 0.3, 1.1));
      if (!(Math.abs(f0 - NOTE1) < 2.5)) problems.push('at 0 the macro already moves the pitch (' + f0.toFixed(1) + ' Hz)');
      if (!(Math.abs(f1 - fExp) < 2.5)) problems.push('Macro 1 does not raise the pitch 600 ct (' + f1.toFixed(1) + ' Hz, expected ' + fExp.toFixed(1) + ')');
      if (!(q > 0.45 && q < 0.55)) problems.push('Macro 1 does not halve the amplitude (×' + q.toFixed(3) + ')');
      const saw = { waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 400, reso: 0.7, filterSlope: '24', a: 0.005, d: 0.05, s: 1, r: 0.05, width: 0, amplitude: 0.3, master: 0.4,
        mx1src: 'mac2', mx1dst: 'cutoff', mx1amt: 0.6 };
      const c0 = await render({ ...saw, macro2: 0 }), c1 = await render({ ...saw, macro2: 1 });
      const tw = tiltW(c1, 0.3, 1.1) / Math.max(1e-12, tiltW(c0, 0.3, 1.1));
      if (!(tw > 3)) problems.push('Macro 2 does not open the filter (tilt ×' + tw.toFixed(2) + ')');
      // to the live engine, to the preset and to the source list
      loadState({ mx1src: 'mac2', mx1dst: 'cutoff', mx1amt: 0.5, macro2: 0.7 });
      if (engine.S.macro2 !== 0.7 || snapshot().macro2 !== 0.7) problems.push('macro2 does not reach the engine or the preset (' + engine.S.macro2 + ' / ' + snapshot().macro2 + ')');
      const opts = [...document.querySelectorAll('#mxRows select')].flatMap(s => [...s.options].map(o => o.textContent));
      if (!opts.includes('Macro 1') || !opts.includes('Macro 2')) problems.push('the matrix does not offer Macro 1 / Macro 2');
      // deps: unused Macro 1 → dimmed with a reason; Macro 2 in use → live
      const k1 = document.querySelector('[data-knob="macro1"]')?.closest('.ctl'), k2 = document.querySelector('[data-knob="macro2"]')?.closest('.ctl');
      await new Promise(res => setTimeout(res, 50));
      const off = e => !!e && (!!e.closest('.dep-off') || !!e.querySelector('.dep-off'));
      if (!k1 || !k2) problems.push('the macro knobs are missing');
      else if (!off(k1) || off(k2)) problems.push('dimmed: unused Macro 1 ' + off(k1) + ' · Macro 2 in use ' + off(k2));
      loadState(keep);
      console.log('macros: pitch at 0 / at 1 ' + f0.toFixed(1) + ' / ' + f1.toFixed(1) + ' Hz (expected ' + fExp.toFixed(1) + ') · amplitude ×' + q.toFixed(3) + ' · Macro 2 → cutoff tilt ×' + tw.toFixed(2));
      r = { name: NAME, peak: analyze(c1).peak, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // Amount modulation (2026-10-31): a slot whose destination is «Amount n» adds its source to
    // slot n's amount, in the knob's units. (1) vel → Pitch at 0 and wheel → Amount 1 at 0.5:
    // wheel 0 = the note, wheel 1 = +600 ct (vel 1 × 0.5 × 1200); (2) the modulator defined BEFORE
    // its target (slot 1 → Amount 3) is wired all the same; (3) a slot pointing at itself does
    // nothing; (4) env → Amount: the pitch offset follows the envelope (wide at the attack, a
    // fifth of it in the sustain); (5) changing the target's destination live rewires without
    // errors; (6) the matrix offers the six destinations.
    body.appendChild(el('st-cat', 'Amount modulation'));
    const NAME = 'amount modulation (wheel → Amount: +600 ct · modulator before its target · self = nothing · env → Amount follows the envelope · live rewire)';
    const problems = [];
    let r;
    try {
      const hzOf = (b, t0, t1) => { const d = b.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.floor(t1 * SR);
        let n = 0; for (let i = i0 + 1; i < i1; i++) if ((d[i - 1] < 0) !== (d[i] < 0)) n++; return n / 2 / ((i1 - i0) / SR); };
      const render = async (st, wheel = 0) => { loadState(st); const ctx = new OfflineAudioContext(2, Math.ceil(SR * 1.2), SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx); eng.setPerf('wheel', wheel); eng.noteOn('m', NOTE1); return ctx.startRendering(); };
      const keep = snapshot(), f600 = NOTE1 * Math.pow(2, 0.5);
      const sine = { waveA: 'sine', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.005, d: 0.05, s: 1, r: 0.05, width: 0, amplitude: 0.3, master: 0.4 };
      const A = { ...sine, mx1src: 'vel', mx1dst: 'pitch', mx1amt: 0, mx2src: 'wheel', mx2dst: 'amt1', mx2amt: 0.5 };
      const a0 = hzOf(await render(A, 0), 0.3, 1.1), a1 = hzOf(await render(A, 1), 0.3, 1.1);
      if (!(Math.abs(a0 - NOTE1) < 2.5)) problems.push('wheel at 0 already moves the pitch (' + a0.toFixed(1) + ' Hz)');
      if (!(Math.abs(a1 - f600) < 2.5)) problems.push('wheel → Amount 1 does not raise the pitch 600 ct (' + a1.toFixed(1) + ' Hz, expected ' + f600.toFixed(1) + ')');
      const B = { ...sine, mx1src: 'wheel', mx1dst: 'amt3', mx1amt: 0.5, mx3src: 'vel', mx3dst: 'pitch', mx3amt: 0 };
      const b1 = hzOf(await render(B, 1), 0.3, 1.1);
      if (!(Math.abs(b1 - f600) < 2.5)) problems.push('a modulator defined before its target is not wired (' + b1.toFixed(1) + ' Hz)');
      const C = { ...sine, mx1src: 'wheel', mx1dst: 'amt1', mx1amt: 0.5 };
      const c1 = hzOf(await render(C, 1), 0.3, 1.1);
      if (!(Math.abs(c1 - NOTE1) < 2.5)) problems.push('a slot modulating itself does something (' + c1.toFixed(1) + ' Hz)');
      const D = { ...sine, a: 0.005, d: 0.3, s: 0.2, mx1src: 'vel', mx1dst: 'pitch', mx1amt: 0, mx2src: 'env', mx2dst: 'amt1', mx2amt: 0.5 };
      const dB_ = await render(D, 0), dEarly = hzOf(dB_, 0.02, 0.08), dLate = hzOf(dB_, 0.8, 1.1), fLate = NOTE1 * Math.pow(2, 0.1);
      if (!(Math.abs(dEarly - f600) < 6)) problems.push('env → Amount at the attack: ' + dEarly.toFixed(1) + ' Hz (expected ' + f600.toFixed(1) + ')');
      if (!(Math.abs(dLate - fLate) < 2.5)) problems.push('env → Amount in the sustain: ' + dLate.toFixed(1) + ' Hz (expected ' + fLate.toFixed(1) + ')');
      // live: the target changes destination (its gain node is rebuilt) and the modulator follows
      loadState(A); part().noteOn('amt', NOTE1, 1);
      CONTROLS.mx1dst.set('cutoff'); CONTROLS.mx1dst.set('pitch'); CONTROLS.mx2amt.set(0.3);
      part().noteOff('amt');
      const opts = [...document.querySelectorAll('#mxRows select')].flatMap(s => [...s.options].map(o => o.textContent));
      for (let i = 1; i <= MX_SLOTS; i++) if (!opts.includes('Amount ' + i)) { problems.push('the matrix does not offer «Amount ' + i + '»'); break; }
      console.log('amount modulation: wheel 0/1 ' + a0.toFixed(1) + ' / ' + a1.toFixed(1) + ' Hz · before target ' + b1.toFixed(1) + ' · self ' + c1.toFixed(1) + ' · env early/late ' + dEarly.toFixed(1) + ' / ' + dLate.toFixed(1));
      loadState(keep);
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // Touch response (Roadmap 7.0 · 2.6). (1) Velocity curve, the player's (not the
    // preset's): soft v^0.5 · linear · hard v^2, through the real path — a MIDI note with
    // velocity 64 is born with (64/127)^γ, and the mouse applies it to the press height
    // keeping the floor (0.2); the buttons mark the chosen one and it is remembered. (2) Bend
    // range, the preset's: with the bend at full, ±12 rises an exact octave and ±2 a whole tone;
    // changing the range with the wheel moved rescales the bend live.
    const NAME = 'touch response (soft/linear/hard curve on MIDI and mouse · bend range from the preset · rescales live)';
    let r;
    try {
      const problems = [], keep = snapshot(), tk = getTouch(), near = (a, b, e = 1e-6) => Math.abs(a - b) < e;
      loadState({});
      const v64 = 64 / 127;
      for (const [t, g] of [['soft', 0.5], ['linear', 1], ['hard', 2]]) {
        setTouch(t);
        handleMidi([0x90, 60, 64]);
        const v = part().voices.get('m60');
        handleMidi([0x80, 60, 0]);
        if (!v || !near(v.vel, Math.pow(v64, g), 1e-6)) problems.push(t + ': MIDI 64 is born with vel ' + (v ? v.vel.toFixed(3) : '—') + ' (expected ' + Math.pow(v64, g).toFixed(3) + ')');
        const m = velFromY(0.425), mExp = 0.2 + 0.8 * Math.pow(0.5, g);
        if (!near(m, mExp)) problems.push(t + ': mouse at mid-key ' + m.toFixed(3) + ' (expected ' + mExp.toFixed(3) + ')');
        if (!near(velFromY(0), 0.2) || !near(velFromY(1), 1)) problems.push(t + ': the mouse loses the floor or the ceiling');
        const act = [...document.querySelectorAll('#kbTouch button.active')].map(b => b.dataset.touch);
        if (act.join() !== t) problems.push(t + ': buttons marked ' + (act.join() || 'none'));
        let saved = null; try { saved = localStorage.getItem('subsdj.touch.v2'); } catch (_) {}
        if (saved !== t) problems.push(t + ': not remembered (' + saved + ')');
      }
      part().allNotesOff();
      setTouch(tk);
      // bend range: offline, sine, bend at full
      const hzOf = (buf, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
        let n = 0; for (let i = i0 + 1; i < i1; i++) if ((d[i - 1] < 0) !== (d[i] < 0)) n++; return n / 2 / ((i1 - i0) / SR); };
      const sine = { waveA: 'sine', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.005, d: 0.05, s: 1, r: 0.05, width: 0, amplitude: 0.3, master: 0.4 };
      const bendRender = async range => { loadState({ ...sine, bendRange: range }); const ctx = new OfflineAudioContext(2, Math.ceil(SR * 1.2), SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx); eng.setBend(1); eng.noteOn('b', NOTE1); return ctx.startRendering(); };
      const f12 = hzOf(await bendRender('12'), 0.3, 1.1), f2 = hzOf(await bendRender('2'), 0.3, 1.1);
      if (!(Math.abs(f12 - 2 * NOTE1) < 2.5)) problems.push('±12 with the bend at full: ' + f12.toFixed(1) + ' Hz (expected ' + (2 * NOTE1).toFixed(1) + ')');
      if (!(Math.abs(f2 - NOTE1 * Math.pow(2, 2 / 12)) < 2.5)) problems.push('±2 with the bend at full: ' + f2.toFixed(1) + ' Hz (expected ' + (NOTE1 * Math.pow(2, 2 / 12)).toFixed(1) + ')');
      // live: MIDI arrives normalized and the range scales it; changing the range rescales
      loadState({ bendRange: '2' });
      handleMidi([0xe0, 0x00, 0x60]);                       // +0,5 (8192 + 4096)
      const b2 = engine._bend;
      CONTROLS.bendRange.set('12');
      const b12 = engine._bend;
      handleMidi([0xe0, 0x00, 0x40]);                       // center
      if (!near(b2, 100, 1e-6) || !near(b12, 600, 1e-6) || engine._bend !== 0) problems.push('live bend: ' + b2 + ' → ' + b12 + ' ct (expected 100 → 600) · on centering ' + engine._bend);
      loadState(keep);
      console.log('touch: MIDI 64 soft/linear/hard ' + [0.5, 1, 2].map(g => Math.pow(v64, g).toFixed(3)).join('/') + ' · bend at full ±12 ' + f12.toFixed(1) + ' Hz · ±2 ' + f2.toFixed(1) + ' Hz · live ' + b2 + ' → ' + b12 + ' ct');
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }
  // ---------- Roadmap 5.0 · block 7: tape on the master ----------
  // Saturation: a C3 sine gains a 3rd harmonic (392 Hz) at full and has none at 0,
  // without jumping in level; and at 0.3 (the «a little» zone of the knob, which goes in
  // squared) it is still color, not clipping: 3rd harmonic < 2 %. Wow: a 440 Hz
  // sine wanders more than 5 Hz (instantaneous frequency from interpolated zero
  // crossings, smoothed over 20 periods) and without wow it stays still. And both
  // are Room keys.
  {
    body.appendChild(el('st-cat', 'Tape on the master'));
    const NAME = 'tape on the master (saturation: harmonics without a level jump, gentle at 0.3 · wow: the pitch wanders · Room keys)';
    let r;
    try {
      const problems = [];
      const rmsW = (buf, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
        let s = 0; for (let i = i0; i < i1; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
      const goertzel = (buf, f, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR)), N = i1 - i0;
        const c = 2 * Math.cos(2 * Math.PI * f / SR); let s1 = 0, s2 = 0;
        for (let i = i0; i < i1; i++) { const s0 = d[i] + c * s1 - s2; s2 = s1; s1 = s0; }
        return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / N; };
      const instFreq = (buf, t0, t1, avg = 20) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR)), cross = [];
        for (let i = i0 + 1; i < i1; i++) if (d[i - 1] < 0 && d[i] >= 0) cross.push(i - 1 + (-d[i - 1]) / (d[i] - d[i - 1]));
        const f = []; for (let k = avg; k < cross.length; k++) f.push(SR * avg / (cross[k] - cross[k - avg])); return f; };
      const spread = f => f.length ? Math.max(...f) - Math.min(...f) : NaN;
      const one = async (st, freq, secs) => { loadState(st); const ctx = new OfflineAudioContext(2, Math.ceil(SR * secs), SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx); if (freq) eng.noteOn('c', freq); return ctx.startRendering(); };
      const sine = { waveA: 'sine', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.005, d: 0.05, s: 1, r: 0.05, width: 0 };
      const h3 = buf => goertzel(buf, 3 * NOTE1, 0.3, 1.1) / Math.max(1e-9, goertzel(buf, NOTE1, 0.3, 1.1));
      const s0 = await one({ ...sine, tapeSat: 0 }, NOTE1, 1.2), s1 = await one({ ...sine, tapeSat: 1 }, NOTE1, 1.2), sM = await one({ ...sine, tapeSat: 0.3 }, NOTE1, 1.2);
      const h0 = h3(s0), h1 = h3(s1), hM = h3(sM);
      const lvl = rmsW(s1, 0.3, 1.1) / Math.max(1e-9, rmsW(s0, 0.3, 1.1));
      if (!(h0 < 0.003)) problems.push('at saturation 0 there is a 3rd harmonic (' + h0.toFixed(4) + '): it is not transparent');
      if (!(h1 > 0.03)) problems.push('at saturation 1 the 3rd harmonic does not appear (' + h1.toFixed(4) + ')');
      if (!(hM < 0.02)) problems.push('at saturation 0.3 it already clips (3rd harmonic ' + hM.toFixed(4) + ', it must be color: < 2 %)');
      if (!(lvl > 0.6 && lvl < 1.5)) problems.push('the saturation changes the level (×' + lvl.toFixed(2) + ')');
      const w0 = await one({ ...sine, tapeWow: 0 }, 440, 3), w1 = await one({ ...sine, tapeWow: 1 }, 440, 3);
      const sp0 = spread(instFreq(w0, 0.5, 3)), sp1 = spread(instFreq(w1, 0.5, 3));
      if (!(sp0 < 0.05)) problems.push('without wow the pitch wanders (' + sp0.toFixed(3) + ' Hz)');
      if (!(sp1 > 8)) problems.push('with wow the pitch does not wander enough (' + sp1.toFixed(2) + ' Hz, expected > 8 ≈ ±15 ct)');
      // the KNOB path: the Room is born with wow 0 and it is raised to 1 live (set → smooth); from 0.6 s on it must wander the same
      loadState({ ...sine, tapeWow: 0 });
      const ctxK = new OfflineAudioContext(2, Math.ceil(SR * 3), SR), engK = new AudioEngine(); engK.S = structuredClone(engine.S); await engK.init(ctxK);
      engK.noteOn('k', 440); ctxK.suspend(0.2).then(() => { engK.set('tapeWow', 1); ctxK.resume(); });
      const wK = await ctxK.startRendering(), spK = spread(instFreq(wK, 0.8, 3));
      if (!(spK > 8)) problems.push('raising the wow LIVE (set) the pitch does not wander (' + spK.toFixed(2) + ' Hz)');
      if (!(['tapeSat', 'tapeWow'].every(k => ROOM_KEYS.has(k)))) problems.push('the tape keys are not Room keys');
      loadState({});
      console.log('tape: 3rd harmonic at 0 / 0.3 / 1', h0.toFixed(4), hM.toFixed(4), h1.toFixed(4), '· level x', lvl.toFixed(2), '· wow Hz without/with/live', sp0.toFixed(3), sp1.toFixed(2), spK.toFixed(2));
      r = { name: NAME, peak: analyze(s1).peak, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  // ---------- Roadmap 5.0 · block 5: modal resonator ----------
  // Tables (string and bar ratios, Q, normalized gains); then noise +
  // sine at C3 through the bank (wet 1) and, with the note still held (the VCA comes after the
  // bank: releasing it would measure the release), the NOISE IS CUT: what keeps sounding is
  // the modes, and that free tail is measured. Measuring the noise itself is no good: a Goertzel
  // over noise is a Rayleigh draw (2 degrees of freedom, lengthening the window does not
  // average it out) and the ratio of two draws failed ~7 % of the runs (measured with
  // 30 repetitions, Oct 2026). The tail is deterministic in its RATE, τ = Q/(π·f): the
  // noise decides how strongly each mode starts, not how it dies away.
  // Material 0 → after the cut it sings at 2·f0 and not at 2.756·f0; 1 → the other way round. Decay 1 (Q 600)
  // → measured τ = theoretical in both; Decay 0 (Q 10) → dead at 0.15 s. The bowl
  // with noise SOUNDS (boost ∝ √Q); and in mono the bank follows the glide (after C3 → G3
  // the tail sings at 2·G3 and not at 2·C3).
  {
    body.appendChild(el('st-cat', 'Resonator'));
    const NAME = 'modal resonator (tables · string↔bar material, also through the matrix · Decay = tail τ · the bowl with noise sounds · follows the glide)';
    let r;
    try {
      const problems = [];
      const CUT = 1, RING = [CUT + 0.15, CUT + 0.55];   // s: noise cut and tail window (0.4 s: 2.5 Hz bins, the leakage of 3·f0 does not reach 2.756·f0)
      const rmsW = (buf, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.min(d.length, Math.floor(t1 * SR));
        let s = 0; for (let i = i0; i < i1; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
      // Goertzel with a Hann window: the leakage of the sine at f0 into 2·f0 drops to ~−75 dB
      const hannG = (buf, f, t0, t1) => { const d = buf.getChannelData(0), i0 = Math.floor(t0 * SR), N = Math.min(d.length, Math.floor(t1 * SR)) - i0;
        const c = 2 * Math.cos(2 * Math.PI * f / SR); let s1 = 0, s2 = 0;
        for (let i = 0; i < N; i++) { const s0 = d[i0 + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1))) + c * s1 - s2; s2 = s1; s1 = s0; }
        return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / N; };
      const ring = (buf, fa, fb, [t0, t1] = RING) => 20 * Math.log10(hannG(buf, fa, t0, t1) / (hannG(buf, fb, t0, t1) + 1e-12));   // dB: fa sings and fb does not
      const tauAt = (buf, f) => {                        // regression of ln|A| over 0.1 s windows after the cut: slope = −1/τ
        const xs = [], ys = [];
        for (let t = CUT + 0.15; t + 0.1 <= CUT + 1.45; t += 0.05) { xs.push(t + 0.05); ys.push(Math.log(hannG(buf, f, t, t + 0.1) + 1e-12)); }
        const n = xs.length, mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n;
        let sxy = 0, sxx = 0; for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
        return -sxx / sxy; };
      const rh = resRatios(0), rb = resRatios(1), gg = resGains(rb, 0.5), e2 = gg.reduce((a, x) => a + x * x, 0);
      if (!(rh.every((x, i) => Math.abs(x - (i + 1)) < 1e-9) && Math.abs(rb[1] - 2.756) < 1e-9 && Math.abs(rb[5] - 18.638) < 1e-9)) problems.push('ratios: ' + rh.map(x => x.toFixed(2)).join(',') + ' / ' + rb.map(x => x.toFixed(2)).join(','));
      if (!(Math.abs(resQ(0) - 10) < 1e-9 && Math.abs(resQ(1) - 600) < 1e-6)) problems.push('resQ: ' + resQ(0) + ' ' + resQ(1));
      if (!(Math.abs(e2 - 2) < 1e-9)) problems.push('gains not normalized (Σg² = ' + e2.toFixed(3) + ')');
      const ex = { waveA: 'sine', levelA: 1, levelB: 0, noise: 1, cutoff: 20000, reso: 0.7, a: 0.005, d: 0.05, s: 1, r: 0.05, width: 0, resAmt: 1, resDecay: 1, resBright: 0.6 };
      const rendCut = async (st, { cut = CUT, legato = 0 } = {}) => {   // noise + sine; at `cut` the noise is cut with the note held
        loadState(st);
        const ctx = new OfflineAudioContext(2, Math.ceil(SR * (CUT + 1.6)), SR), eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(ctx);
        eng.noteOn('t1', NOTE1);
        if (legato) ctx.suspend(0.5).then(() => { eng.noteOn('t2', legato); ctx.resume(); });
        ctx.suspend(cut).then(() => { eng.set('noise', 0); ctx.resume(); });
        return ctx.startRendering();
      };
      const bH = await rendCut({ ...ex, resMat: 0 }), bB = await rendCut({ ...ex, resMat: 1 });
      const rH = ring(bH, 2 * NOTE1, 2.756 * NOTE1), rB = ring(bB, 2.756 * NOTE1, 2 * NOTE1);
      if (!(rH > 30)) problems.push('string: the tail does not sing at 2·f0 (2f0 over 2.76f0 = ' + rH.toFixed(1) + ' dB, expected > 30)');
      if (!(rB > 30)) problems.push('bar: the tail does not sing at 2.76·f0 (2.76f0 over 2f0 = ' + rB.toFixed(1) + ' dB, expected > 30)');
      // Material through the matrix (Roadmap 7.0 · 2.4): knob at 0 and +1 through the matrix = bar tuning
      // (the mode weights follow the knob's: the matrix only retunes them)
      const bM = await rendCut({ ...ex, resMat: 0, mx1src: 'vel', mx1dst: 'resMat', mx1amt: 1 }), rM = ring(bM, 2.756 * NOTE1, 2 * NOTE1);
      if (!(rM > 30)) problems.push('Material through the matrix: the tail does not sing at 2.76·f0 (over 2f0 = ' + rM.toFixed(1) + ' dB, expected > 30)');
      const tH = tauAt(bH, 2 * NOTE1), tB = tauAt(bB, 2.756 * NOTE1);
      const eH = resQ(1) / (Math.PI * 2 * NOTE1), eB = resQ(1) / (Math.PI * 2.756 * NOTE1);
      if (!(Math.abs(tH / eH - 1) < 0.05 && Math.abs(tB / eB - 1) < 0.05))
        problems.push('Decay 1 (Q 600): tail τ ' + tH.toFixed(3) + ' / ' + tB.toFixed(3) + ' s, expected Q/(π·f) = ' + eH.toFixed(3) + ' / ' + eB.toFixed(3));
      const bQ0 = await rendCut({ ...ex, resMat: 0, resDecay: 0 });
      const drop0 = 20 * Math.log10(hannG(bQ0, 2 * NOTE1, CUT + 0.15, CUT + 0.25) / (hannG(bQ0, 2 * NOTE1, CUT - 0.15, CUT - 0.05) + 1e-12));
      if (!(drop0 < -30)) problems.push('Decay 0 (Q 10): the mode keeps sounding after the noise is cut (' + drop0.toFixed(1) + ' dB at 0.15 s, expected < −30)');
      // level WITHOUT the master headroom (HR, 1.1.0): with it included the median fell at −28 dB and the noise
      // at Q 600 (a 0.4 Hz band: almost a draw) pushed some runs below −30 (measured: −30.0…−27.1 over 20)
      const lvl = rmsW(bH, 0.5, CUT) / HR;
      if (!(lvl > 0.03 && lvl < 0.7)) problems.push('level of the bowl with noise out of range (' + dB(lvl) + ' without the headroom, expected −30…−3 dB)');
      if (analyze(bH).bad || analyze(bH).peak > 1) problems.push('NaN/Inf or clipping at Q 600');
      const bG = await rendCut({ ...ex, resMat: 0, mode: 'mono', glide: 0.2 }, { cut: 1.2, legato: NOTE2 });
      const rG = ring(bG, 2 * NOTE2, 2 * NOTE1, [1.35, 1.75]);   // 2·G3 is a mode after the glide; 2·C3 no longer is (and it is not a mode of G3)
      if (!(rG > 30)) problems.push('the bank does not follow the glide (the tail at 2·G3 over 2·C3 = ' + rG.toFixed(1) + ' dB, expected > 30)');
      loadState({});
      console.log('resonator: tail 2f0/2.76f0 string', rH.toFixed(1), 'dB · 2.76f0/2f0 bar', rB.toFixed(1), 'dB · through the matrix', rM.toFixed(1), 'dB · τ Q600', tH.toFixed(3), tB.toFixed(3),
        's (Q/πf', eH.toFixed(3), eB.toFixed(3) + ') · Q10 at 0.15 s', drop0.toFixed(1), 'dB · bowl level', dB(lvl), '· glide', rG.toFixed(1), 'dB');
      r = { name: NAME, peak: analyze(bB).peak, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // Mono trigger (monoTrig) and SCHEDULED note-offs of the arp/Seq. The real
    // scheduler is simulated on the audio clock: the render is suspended every
    // 25 ms and calls _tick() (the live setInterval), with its 120 ms
    // look-ahead. A pluck (sustain 0) makes each retrigger audible: the
    // attacks are counted. Before, at 1/16 the note-offs (on a timer) arrived
    // AFTER the next on: the engine took it as legato and only the
    // first step sounded — the overlap depending on the tempo and not on the gate was the bug.
    // Also: the keyboard in «Retrig» retriggers with no gap (handover at the
    // same instant), and a gate shorter than the look-ahead SOUNDS (before, the
    // note-off landed before the start: the players' mute hit).
    body.appendChild(el('st-cat', 'Mono trigger'));
    let r;
    try {
      const problems = [], log = [], keep = snapshot();
      // RMS over 8 ms windows every 2 ms: the window has to span a whole period
      // of C3 (7.6 ms); with 2 ms the RMS of the saw swings ×5 within the note
      const HOP = 0.002, env = buf => {
        const d = buf.getChannelData(0), W = Math.round(SR * 0.008), H = Math.round(SR * HOP), out = [];
        for (let i = 0; i + W <= d.length; i += H) { let s = 0; for (let k = i; k < i + W; k++) s += d[k] * d[k]; out.push(Math.sqrt(s / W)); }
        return out;
      };
      const attacks = buf => {                   // upward crossings of −20 dB below the peak (hysteresis at −26 dB)
        const e = env(buf), top = Math.max(...e), t = [];
        let up = false;
        e.forEach((v, i) => { if (!up && v > top * 0.1) { up = true; t.push(i * HOP); } else if (up && v < top * 0.05) up = false; });
        return t;
      };
      const pluck = { mode: 'mono', waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.001, d: 0.04, s: 0, r: 0.03, width: 0, bpm: 120 };
      loadState(pluck);
      const P = structuredClone(engine.S);
      // arp or Seq with one key; 1/16 at 120 BPM = 125 ms steps → 8 steps from 0.03 s to 0.905 s
      const sched = async (over, kind) => {
        const S = { ...structuredClone(P), ...over };
        const c = new OfflineAudioContext(2, Math.ceil(SR * 1.4), SR);
        const eng = new AudioEngine(); eng.S = S; await eng.init(c);
        const q = kind === 'seq' ? eng.seq : eng.arp;
        q.held = [{ id: 'k', freq: NOTE1, vel: 1 }]; q._begin(0.03); q.timer = 'sim';   // like a key at 0.03 s (joins the common clock)
        for (let i = 1; i * 0.025 < 0.9; i++) c.suspend(i * 0.025).then(() => { q._tick(); c.resume(); });
        c.suspend(0.95).then(() => { q.held = []; q._maybeStop(); c.resume(); });
        return c.startRendering();
      };
      const cases = [
        ['arp · legato · gate 0.5', { arpMode: 'up', arpDiv: '1/16', arpGate: 0.5, monoTrig: 'legato' }, 'arp', 8],
        ['arp · legato · gate 1 (tie)', { arpMode: 'up', arpDiv: '1/16', arpGate: 1, monoTrig: 'legato' }, 'arp', 1],
        ['arp · retrig · gate 1', { arpMode: 'up', arpDiv: '1/16', arpGate: 1, monoTrig: 'retrig' }, 'arp', 8],
        ['Seq · legato · gate 0.6', { seqOn: 'on', seqPat: '0 3 7 12', seqDiv: '1/16', seqGate: 0.6, monoTrig: 'legato' }, 'seq', 8],
        ['Seq · legato · gate 1 (tie)', { seqOn: 'on', seqPat: '0 3 7 12', seqDiv: '1/16', seqGate: 1, monoTrig: 'legato' }, 'seq', 1],
      ];
      let gaps = [];
      for (const [label, over, kind, want] of cases) {
        const b = await sched(over, kind), at = attacks(b);
        log.push(label + ' ' + at.length);
        if (at.length !== want) problems.push(label + ': ' + at.length + ' attacks (expected ' + want + ')');
        if (want === 8 && at.length === 8 && !gaps.length) gaps = at.slice(1).map((t, i) => t - at[i]);
      }
      if (gaps.some(g => Math.abs(g - 0.125) > 0.003)) problems.push('steps off the grid: ' + gaps.map(g => (g * 1000).toFixed(1)).join(' ') + ' ms');
      // keyboard: k2 arrives with k1 held
      const keys = async (over, look = 0) => {
        const S = { ...structuredClone(P), ...over };
        const c = new OfflineAudioContext(2, Math.ceil(SR * 1.0), SR);
        const eng = new AudioEngine(); eng.S = S; await eng.init(c);
        if (look) eng.mod.lookahead = look;     // the live one: a misaligned handover would leave a ~40 ms gap
        eng.noteOn('k1', NOTE1);
        c.suspend(0.3).then(() => { eng.noteOn('k2', NOTE1 * 1.5); c.resume(); });
        c.suspend(0.6).then(() => { eng.noteOff('k1'); eng.noteOff('k2'); c.resume(); });
        return c.startRendering();
      };
      const kL = attacks(await keys({ monoTrig: 'legato' })).length, kR = attacks(await keys({ monoTrig: 'retrig' })).length;
      if (kL !== 1) problems.push('keyboard legato: ' + kL + ' attacks (expected 1)');
      if (kR !== 2) problems.push('keyboard retrig: ' + kR + ' attacks (expected 2)');
      const eS = env(await keys({ monoTrig: 'retrig', s: 1 }, 0.045)), w = t => eS[Math.round(t / HOP)];
      let hole = Infinity; for (let t = 0.28; t < 0.4; t += HOP) hole = Math.min(hole, w(t));
      const holeR = hole / Math.max(1e-9, w(0.25));
      if (!(holeR > 0.6)) problems.push('retrig with sustain: gap in the handover (' + holeR.toFixed(2) + ' of the level)');
      // gate (30 ms) shorter than the look-ahead (45 ms): it has to sound
      const c = new OfflineAudioContext(2, Math.ceil(SR * 0.5), SR);
      const eng = new AudioEngine(); eng.S = { ...structuredClone(P), mode: 'poly', s: 1 }; await eng.init(c);
      eng.mod.lookahead = 0.045;
      eng._directOn('x', NOTE1, 1, 0.1); eng._directOff('x', 0.13);
      const short = analyze(await c.startRendering());
      if (!(short.peak > 0.03)) problems.push('30 ms gate with 45 ms look-ahead: mute (' + dB(short.peak) + ')');
      // scheduled note-off with the envelope already in the sustain: the sustain
      // holds until the off (cancelAndHold does not anchor if no ramp crosses t;
      // without the explicit anchor the gain fell in a straight line from the end of the decay)
      const c2 = new OfflineAudioContext(2, Math.ceil(SR * 1.0), SR);
      const e2 = new AudioEngine(); e2.S = { ...structuredClone(P), mode: 'poly', s: 1 }; await e2.init(c2);
      e2._directOn('y', NOTE1, 1, 0.05); e2._directOff('y', 0.7);
      const eY = env(await c2.startRendering()), sus = eY[Math.round(0.6 / HOP)] / Math.max(1e-9, eY[Math.round(0.15 / HOP)]);
      if (!(sus > 0.9 && sus < 1.1)) problems.push('scheduled note-off: the sustain does not hold until the off (×' + sus.toFixed(2) + ' at 0.6 s)');
      console.log('trigger: attacks', log.join(' · '), '· keyboard legato/retrig', kL, kR, '· handover', holeR.toFixed(2), '· short gate', dB(short.peak), '· sustain until the off ×' + sus.toFixed(2));
      loadState(keep);
      r = { name: 'Mono trigger (legato / retrig) · arp and Seq retrigger by the gate · gate < look-ahead sounds', peak: short.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'Mono trigger (legato / retrig) · arp and Seq retrigger by the gate · gate < look-ahead sounds', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Sequencer articulations (Roadmap 7.0 · 5.1), offline (the Seq is advanced by
    // hand every 25 ms, as in «Mono trigger»): 4 eighth-note steps at 120 BPM (250 ms),
    // gate 0.5, sustain 1. (1) '0 0 0 0' = 4 attacks; '0~ 0 0~ 0' = 2 (the tie
    // continues the note); '0x3 . . .' = 3 (repeats). (2) Accent: in '0! 0 0 0' the
    // accented step sounds louder than the others, and only its note carries the
    // «Accent» source. (3) Slide: '0/ 12 . .' is ONE attack and the pitch slides from the note to its
    // octave (Glide 0 → 60 ms); the same in Mono. (4) The parser: combined suffixes and the
    // canonical token gives back the same.
    body.appendChild(el('st-cat', 'Sequencer articulations'));
    const NAME = 'Seq articulations (tie = one attack · repeats · louder accent and «Accent» source · slide glides, in Poly and Mono)';
    let r;
    try {
      const problems = [], log = [];
      const base = { mode: 'poly', waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.002, d: 0.05, s: 1, r: 0.02,
        width: 0, bpm: 120, glide: 0, seqOn: 'on', seqDiv: '1/8', seqGate: 0.5 };
      const accs = [];
      const run = async over => {
        loadState({ ...base, ...over });
        const S = structuredClone(engine.S), c = new OfflineAudioContext(2, Math.ceil(SR * 1.2), SR);
        const eng = new AudioEngine(); eng.S = S; await eng.init(c);
        const on = eng._directOn.bind(eng); eng._directOn = (id, f, v, w, acc = 0) => { accs.push([w, v, acc]); return on(id, f, v, w, acc); };
        const q = eng.seq; q.held = [{ id: 'k', freq: NOTE1, vel: 1 }]; q._begin(0.03); q.timer = 'sim';
        for (let i = 1; i * 0.025 < 0.86; i++) c.suspend(i * 0.025).then(() => { q._tick(); c.resume(); });   // schedules the steps from 0.03 to 0.78 s (look-ahead 0.12)
        c.suspend(1.03).then(() => { q.held = []; q._maybeStop(); c.resume(); });
        return c.startRendering();
      };
      const HOP = Math.round(0.004 * SR);
      const env = b => { const d = b.getChannelData(0), e = []; for (let i = 0; i + HOP <= d.length; i += HOP) { let s = 0; for (let k = i; k < i + HOP; k++) s += d[k] * d[k]; e.push(Math.sqrt(s / HOP)); } return e; };
      const attacks = b => { const e = env(b), top = Math.max(...e), t = []; let up = false;
        e.forEach((v, i) => { if (!up && v > top * 0.1) { up = true; t.push({ t: i * HOP / SR, i }); } else if (up && v < top * 0.04) up = false; }); return { t, e }; };
      const hz = (b, t0, t1) => { const d = b.getChannelData(0), i0 = Math.floor(t0 * SR), i1 = Math.floor(t1 * SR); let n = 0;
        for (let i = i0 + 1; i < i1; i++) if ((d[i - 1] < 0) !== (d[i] < 0)) n++; return n / 2 / (t1 - t0); };
      // (1) tie and repeats
      for (const [pat, want] of [['0 0 0 0', 4], ['0~ 0 0~ 0', 2], ['0x3 . . .', 3]]) {
        const n = attacks(await run({ seqPat: pat })).t.length;
        log.push(pat + ' → ' + n);
        if (n !== want) problems.push('«' + pat + '»: ' + n + ' attacks (expected ' + want + ')');
      }
      // (2) accent: level of each attack (maximum of its first step) and the source on the note
      accs.length = 0;
      const a = attacks(await run({ seqPat: '0! 0 0 0' }));
      const peakAt = k => { const i0 = a.t[k].i; return Math.max(...a.e.slice(i0, i0 + Math.round(0.1 * SR / HOP))); };
      if (a.t.length !== 4) problems.push('«0! 0 0 0»: ' + a.t.length + ' attacks');
      else {
        const dB1 = 20 * Math.log10(peakAt(0) / peakAt(1));
        log.push('accent +' + dB1.toFixed(1) + ' dB');
        if (!(dB1 > 2)) problems.push('the accent does not sound louder (+' + dB1.toFixed(1) + ' dB)');
      }
      const marked = accs.filter(x => x[2] === 1).length;
      if (!(accs.length >= 4 && marked >= 1 && accs.filter(x => x[2] === 1).every(x => x[1] === 1) && accs.filter(x => x[2] === 0).every(x => x[1] < 1)))
        problems.push('«Accent» source / per-note velocity: ' + JSON.stringify(accs.slice(0, 4).map(x => [+x[1].toFixed(2), x[2]])));
      // (3) slide: one attack and the pitch slides to the octave (Poly and Mono)
      for (const mode of ['poly', 'mono']) {
        const b = await run({ seqPat: '0/ 12 . .', mode }), at = attacks(b).t.length;
        const f1 = hz(b, 0.08, 0.26), f2 = hz(b, 0.35, 0.40);   // the slide ends at 0.34 s; with gate 0.5 the note is released at 0.405
        log.push(mode + ' slide ' + f1.toFixed(0) + ' → ' + f2.toFixed(0) + ' Hz, ' + at + ' attack(s)');
        if (at !== 1) problems.push(mode + ' slide: ' + at + ' attacks (expected 1)');
        if (!(Math.abs(f1 - NOTE1) < 3 && Math.abs(f2 - 2 * NOTE1) < 5)) problems.push(mode + ' slide: ' + f1.toFixed(1) + ' → ' + f2.toFixed(1) + ' Hz (expected ' + NOTE1.toFixed(1) + ' → ' + (2 * NOTE1).toFixed(1) + ')');
      }
      // (3b) the root bug, with the keyboard: Mono legato with Glide 0.1 s — the pitch does not
      // move before the second key (the ramp used to start at the note's onset)
      {
        loadState({ ...base, seqOn: 'off', mode: 'mono', monoTrig: 'legato', glide: 0.1 });
        const c = new OfflineAudioContext(2, Math.ceil(SR * 0.8), SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(c);
        eng.noteOn('k1', NOTE1);
        c.suspend(0.3).then(() => { eng.noteOn('k2', 2 * NOTE1); c.resume(); });
        const b = await c.startRendering(), g1 = hz(b, 0.05, 0.28), g2 = hz(b, 0.5, 0.7);
        log.push('legato ' + g1.toFixed(0) + ' → ' + g2.toFixed(0) + ' Hz');
        if (!(Math.abs(g1 - NOTE1) < 3 && Math.abs(g2 - 2 * NOTE1) < 5)) problems.push('legato with Glide: ' + g1.toFixed(1) + ' → ' + g2.toFixed(1) + ' Hz (the glide starts before the key)');
      }
      // (4) parser and canonical token
      const p = parsePattern('7!/x2 3~ 0x3 . 5/!');
      const ok4 = p[0].accent && p[0].slide && p[0].rep === 2 && p[1].tie && p[2].rep === 3 && p[3] === null && p[4].slide && p[4].accent
        && p.map(stepToken).join(' ') === '7!/x2 3~ 0x3 . 5!/';
      if (!ok4) problems.push('parser: ' + p.map(stepToken).join(' '));
      loadState({});
      console.log('articulations: ' + log.join(' · '));
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // «Amp release» in the matrix (2026-11-29): the release time read at each note-off.
    // (1) By hand (immediate note-off): Velocity 1 with amount ±1/3 = R×2 and R/2 — the tail
    // (from the note-off to −40 dB of the note's top) measured against the bare R, linear curve.
    // (2) Scheduled by the Seq (the case it is for): '0! 0 0 0' with Accent → release at +1: the
    // accented step keeps ringing 70 ms after its note-off (R×8 = 160 ms) and the others are already
    // silent (R = 20 ms) — in Poly and in Mono. (3) An LFO counts too, valued where it will be at the
    // note-off (Voice.liveSrc): a 1 Hz square at +1/3 → R×2 released in its first half, R/2 in its second.
    // (4) The UI no longer flags an LFO; it still flags a slot modulating Amp release's amount.
    body.appendChild(el('st-cat', 'Amp release'));
    const NAME = 'matrix «Amp release» (velocity scales the tail ×2 and ÷2 · the Seq\'s accent rings longer, Poly and Mono · an LFO by its phase at the note-off)';
    let r;
    try {
      const problems = [], log = [];
      const HOP = Math.round(0.002 * SR);
      const env = b => { const d = b.getChannelData(0), e = []; for (let i = 0; i + HOP <= d.length; i += HOP) { let s = 0; for (let k = i; k < i + HOP; k++) s += d[k] * d[k]; e.push(Math.sqrt(s / HOP)); } return e; };
      const base = { mode: 'poly', waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.002, d: 0.05, s: 1, envCurve: 0, width: 0, glide: 0 };
      // (1) the tail by hand
      const tail = async (over, offAt = 0.2) => {
        loadState({ ...base, r: 0.1, ...over });
        const e = env(await renderOne(structuredClone(engine.S), { secs: offAt + 0.6, offAt })), top = Math.max(...e);
        let last = 0; e.forEach((v, i) => { if (v > top * 0.01) last = i; });
        return (last + 1) * HOP / SR - offAt;
      };
      const t0 = await tail({}), tUp = await tail({ mx1src: 'vel', mx1dst: 'rel', mx1amt: 1 / 3 }), tDn = await tail({ mx1src: 'vel', mx1dst: 'rel', mx1amt: -1 / 3 });
      log.push('tail ' + [t0, tUp, tDn].map(x => (x * 1000).toFixed(0)).join(' / ') + ' ms');
      if (!(Math.abs(tUp / t0 - 2) < 0.2 && Math.abs(tDn / t0 - 0.5) < 0.1))
        problems.push('by hand: tails ' + [t0, tUp, tDn].map(x => (x * 1000).toFixed(0) + ' ms').join(' / ') + ' (expected R, ×2, ÷2)');
      // (2) scheduled by the Seq: steps of 0.25 s (1/8 at 120), gate 0.5 → each note-off 125 ms after its attack
      for (const mode of ['poly', 'mono']) {
        loadState({ ...base, mode, r: 0.02, bpm: 120, seqOn: 'on', seqDiv: '1/8', seqGate: 0.5, seqPat: '0! 0 0 0', mx1src: 'acc', mx1dst: 'rel', mx1amt: 1 });
        const S = structuredClone(engine.S), c = new OfflineAudioContext(2, Math.ceil(SR * 1.2), SR);
        const eng = new AudioEngine(); eng.S = S; await eng.init(c);
        const q = eng.seq; q.held = [{ id: 'k', freq: NOTE1, vel: 1 }]; q._begin(0.03); q.timer = 'sim';
        for (let i = 1; i * 0.025 < 0.86; i++) c.suspend(i * 0.025).then(() => { q._tick(); c.resume(); });
        c.suspend(1.03).then(() => { q.held = []; q._maybeStop(); c.resume(); });
        const e = env(await c.startRendering()), top = Math.max(...e);
        const ats = []; let up = false;
        e.forEach((v, i) => { if (!up && v > top * 0.1) { up = true; ats.push(i); } else if (up && v < top * 0.004) up = false; });
        const lvl = k => e[ats[k] + Math.round(0.195 * SR / HOP)] / top;   // 70 ms after its note-off
        if (ats.length < 2) { problems.push(mode + ': ' + ats.length + ' attacks'); continue; }
        log.push(mode + ' accented ' + dB(lvl(0)) + ' · plain ' + dB(lvl(1)));
        if (!(lvl(0) > 0.3 && lvl(1) < 0.01)) problems.push(mode + ': 70 ms after the note-off the accented step is at ' + dB(lvl(0)) + ' and the plain one at ' + dB(lvl(1)) + ' (expected ringing / silent)');
      }
      // (3) an LFO, valued at the note-off: the global cutoff LFO (raw, its Level at 0) as a 1 Hz square from t = 0
      const lfo = { cutLfoShape: 'square', cutLfoSpd: 1, mx1src: 'lfoCut', mx1dst: 'rel', mx1amt: 1 / 3 };
      const tHi = await tail(lfo, 0.2), tLo = await tail(lfo, 0.7);
      log.push('LFO tail ' + [tHi, tLo].map(x => (x * 1000).toFixed(0)).join(' / ') + ' ms');
      if (!(Math.abs(tHi / t0 - 2) < 0.2 && Math.abs(tLo / t0 - 0.5) < 0.1))
        problems.push('LFO: tails ' + [tHi, tLo].map(x => (x * 1000).toFixed(0) + ' ms').join(' / ') + ' released at +1 / −1 (expected ×2 and ÷2 of ' + (t0 * 1000).toFixed(0) + ' ms)');
      // (4) the UI says when it does nothing
      const why = S => RULES.find(x => x[0] === 'mx1dst')[1](S);
      if (why({ ...engine.S, mx1src: 'lfoCut', mx1dst: 'rel', mx1amt: 0.5 })) problems.push('deps: an LFO aimed at Amp release is flagged');
      const why2 = S => RULES.find(x => x[0] === 'mx2dst')[1](S);
      if (!why2({ ...engine.S, mx1src: 'lfoCut', mx1dst: 'rel', mx1amt: 0.5, mx2src: 'wheel', mx2dst: 'amt1', mx2amt: 0.5 }))
        problems.push('deps: a slot modulating the amount of an Amp release slot is not flagged');
      if (why({ ...engine.S, mx1src: 'st1n', mx1dst: 'rel', mx1amt: 0.5 })) problems.push('deps: Steps · note aimed at Amp release is flagged');
      loadState({});
      console.log('amp release: ' + log.join(' · '));
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // Swing and breathing pulse (Roadmap 7.0 · 5.4). (1) The clock: with swing 2/3 on
    // sixteenths the steps land at 0, 1/3, 1/2, 5/6 of a beat (the second of each pair,
    // late), last 1/3 and 1/6, stepAt finds them and nextGrid does not skip the delayed
    // odd one; quarters and triplets do not swing; at 0.5, straight. (2) The sequencer,
    // through the real path (offline, advanced by hand): 4 sixteenths at 120 BPM with swing
    // 2/3 attack at 0 / 167 / 250 / 417 ms (± 5). (3) The breathing pulse: k = 2,
    // Breathe 4, Cycle 4 → hits 2, 4, 6, 4 in bars 0-3; and Breathe 0, always k.
    body.appendChild(el('st-cat', 'Swing and breathing pulse'));
    const NAME = 'swing and breathing pulse (the clock swings eighths and sixteenths, not quarters or triplets · the Seq at 0/167/250/417 ms · hits 2-4-6-4)';
    let r;
    try {
      const problems = [], near = (a, b, e = 1e-9) => Math.abs(a - b) < e;
      // (1) the clock
      const ck = new Clock({ currentTime: 0 }); ck.bpm = 60; ck.origin = 0; ck.swing = 2 / 3;   // 1 beat = 1 s
      const ts = [0, 1, 2, 3].map(k => ck.swungTime(k * 0.25, 0.25)), ls = [0, 1].map(k => ck.swingLen(k * 0.25, 0.25));
      if (!(near(ts[0], 0) && near(ts[1], 1 / 3) && near(ts[2], 0.5) && near(ts[3], 5 / 6))) problems.push('sixteenths at ' + ts.map(t => t.toFixed(3)).join(' '));
      if (!(near(ls[0], 1 / 3) && near(ls[1], 1 / 6))) problems.push('durations ' + ls.map(t => t.toFixed(3)).join(' '));
      if (ck.stepAt(0.32, 0.25) !== 0 || ck.stepAt(0.34, 0.25) !== 1 || ck.stepAt(0.84, 0.25) !== 3) problems.push('stepAt with swing');
      if (!near(ck.nextGrid(0.26, 0.25), 1 / 3)) problems.push('nextGrid skips the delayed odd step (' + ck.nextGrid(0.26, 0.25).toFixed(3) + ')');
      if (!near(ck.swungTime(1, 1), 1) || !near(ck.swungTime(1 / 3, 1 / 3), 1 / 3)) problems.push('quarters or triplets swung');
      ck.swing = 0.5;
      if (!near(ck.swungTime(0.25, 0.25), 0.25)) problems.push('at 50 % it is not straight');
      // (2) the swung sequencer
      loadState({ mode: 'poly', waveA: 'sawtooth', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.002, d: 0.05, s: 1, r: 0.01,
        bpm: 120, swing: 2 / 3, seqOn: 'on', seqDiv: '1/16', seqGate: 0.4, seqPat: '0 0 0 0' });
      const S = structuredClone(engine.S), c = new OfflineAudioContext(2, Math.ceil(SR * 0.8), SR);
      const eng = new AudioEngine(); eng.S = S; await eng.init(c);
      const q = eng.seq; q.held = [{ id: 'k', freq: NOTE1, vel: 1 }]; q._begin(0.03); q.timer = 'sim';
      for (let i = 1; i * 0.025 < 0.36; i++) c.suspend(i * 0.025).then(() => { q._tick(); c.resume(); });   // schedules the steps from 0.03 to 0.45 s
      c.suspend(0.6).then(() => { q.held = []; q._maybeStop(); c.resume(); });
      const b = await c.startRendering(), d = b.getChannelData(0), HOP = Math.round(0.001 * SR);
      const e = []; for (let i = 0; i + HOP <= d.length; i += HOP) { let s = 0; for (let k = i; k < i + HOP; k++) s += d[k] * d[k]; e.push(Math.sqrt(s / HOP)); }
      const top = Math.max(...e), at = []; let up = false;
      e.forEach((v, i) => { if (!up && v > top * 0.2) { up = true; at.push(i * HOP / SR); } else if (up && v < top * 0.05) up = false; });
      const rel = at.map(t => (t - at[0]) * 1000), expected = [0, 166.7, 250, 416.7];
      if (at.length !== 4 || rel.some((t, i) => Math.abs(t - expected[i]) > 5)) problems.push('Seq with swing: attacks at ' + rel.map(t => t.toFixed(0)).join(' / ') + ' ms (expected 0 / 167 / 250 / 417)');
      // (3) the breathing pulse
      const pl = Object.create(Player.prototype);
      pl.cfg = { ...PLAYER_DEF, k: 2, n: 16, breathe: 4, breatheCycle: 4 };
      const ks = [0, 1, 2, 3].map(bar => pl.kAt(bar));
      if (ks.join() !== '2,4,6,4') problems.push('breathing pulse: hits ' + ks.join(' '));
      pl.cfg.breathe = 0;
      if ([0, 1, 2, 3].some(bar => pl.kAt(bar) !== 2)) problems.push('with Breathe 0 the pulse changes');
      loadState({});
      console.log('swing: Seq at ' + rel.map(t => t.toFixed(0)).join(' / ') + ' ms · breathing pulse ' + ks.join('-'));
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // Notes by degree (Roadmap 7.0 · 5.2). (1) The mapping: major 0 2 4 5 7 9 11
    // 12 (and −1 goes down to the leading tone); minor pentatonic: degree 5 is the octave;
    // «harmony» in C major from an F: 0 2 4 6 7 (F lydian, inside the key);
    // semitones, as always. (2) Through the real path: Seq in dorian with '0 2 4 .' —
    // the third step sounds 7 semitones above the key (dorian: 0 2 3 5 7) and the second
    // 3. (3) The parts of a scene see the conductor's harmony.
    body.appendChild(el('st-cat', 'Notes by degree'));
    const NAME = 'notes by degree (major · pentatonic · scene harmony · semitones unchanged · the Seq in dorian · the parts see the harmony)';
    let r;
    try {
      const problems = [];
      const e = { S: { seqNotes: 'major' } }, q = new Seq(e), sem = ds => ds.map(d => q.semis(d, 261.63)).join(' ');
      if (sem([0, 1, 2, 3, 4, 5, 6, 7, -1]) !== '0 2 4 5 7 9 11 12 -1') problems.push('major: ' + sem([0, 1, 2, 3, 4, 5, 6, 7, -1]));
      e.S.seqNotes = 'minor penta';
      if (sem([0, 1, 4, 5]) !== '0 3 10 12') problems.push('minor pentatonic: ' + sem([0, 1, 4, 5]));
      e.S.seqNotes = 'harmony'; e.harmony = () => ({ root: 0, notes: SCALES.major });
      const fromF = [0, 1, 2, 3, 4].map(d => q.semis(d, 349.23)).join(' ');
      if (fromF !== '0 2 4 6 7') problems.push('harmony from F: ' + fromF);
      e.S.seqNotes = 'semitones';
      if (sem([0, 3, 7, -5]) !== '0 3 7 -5') problems.push('semitones: ' + sem([0, 3, 7, -5]));
      // (2) the Seq in dorian, measured
      loadState({ mode: 'poly', waveA: 'sine', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.002, d: 0.05, s: 1, r: 0.01,
        bpm: 120, seqOn: 'on', seqDiv: '1/8', seqGate: 0.9, seqPat: '0 2 4 .', seqNotes: 'dorian' });
      const S = structuredClone(engine.S), c = new OfflineAudioContext(2, Math.ceil(SR * 1.0), SR);
      const eng = new AudioEngine(); eng.S = S; await eng.init(c);
      const sq = eng.seq; sq.held = [{ id: 'k', freq: NOTE1, vel: 1 }]; sq._begin(0.03); sq.timer = 'sim';
      for (let i = 1; i * 0.025 < 0.66; i++) c.suspend(i * 0.025).then(() => { sq._tick(); c.resume(); });   // steps from 0.03 to 0.53 s
      c.suspend(0.8).then(() => { sq.held = []; sq._maybeStop(); c.resume(); });
      const b = await c.startRendering(), d = b.getChannelData(0);
      const hz = (t0, t1) => { let n = 0; for (let i = Math.floor(t0 * SR) + 1; i < Math.floor(t1 * SR); i++) if ((d[i - 1] < 0) !== (d[i] < 0)) n++; return n / 2 / (t1 - t0); };
      const ct = f => 1200 * Math.log2(f / NOTE1);
      const p2 = ct(hz(0.30, 0.48)), p3 = ct(hz(0.55, 0.73));   // steps 2 (0.28-0.50 s) and 3 (0.53-0.75 s)
      if (!(Math.abs(p2 - 300) < 30 && Math.abs(p3 - 700) < 30))   /* zero crossings over 0.18 s: ±12 ct resolution; one degree too many or too few is ≥ 100 away */ problems.push('Seq in dorian: steps 2 and 3 at ' + p2.toFixed(0) + ' and ' + p3.toFixed(0) + ' cents (expected 300 and 700)');
      // (3) the parts of a scene see the conductor's harmony
      const cs = new OfflineAudioContext(2, SR, SR);
      const sc = await createScene(cs, [{}, {}]);
      if (!(sc.parts.every(p => typeof p.engine.harmony === 'function' && p.engine.harmony() === sc.conductor.harmony))) problems.push('the parts do not see the scene harmony');
      loadState({});
      console.log('degrees: dorian steps 2/3 at ' + p2.toFixed(0) + ' / ' + p3.toFixed(0) + ' ct · harmony from F ' + fromF);
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // Velocity in FM4 (fm4V, the DX7's «key velocity sensitivity»): with
    // sensitivity on the MODULATOR, hitting softly gives less index → fewer
    // harmonics (spectral tilt, which does not depend on level). Without sensitivity,
    // soft and hard have the same timbre (the VCA already scales the volume). With
    // sensitivity on the CARRIER, the level changes and not the timbre.
    body.appendChild(el('st-cat', 'Velocity in FM4'));
    let r;
    try {
      const problems = [], keep = snapshot();
      loadState({ waveA: 'fm4', levelA: 1, levelB: 0, cutoff: 20000, reso: 0.7, a: 0.002, d: 0.3, s: 0.8, r: 0.1, width: 0, fm4Alg: '0',
                  fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 2, fm4L2: 0.6, fm4D2: 4, fm4L3: 0, fm4L4: 0 });
      const P = structuredClone(engine.S);
      const one = async (over, vel) => renderOne({ ...structuredClone(P), ...over }, { secs: 0.6, offAt: 0.5, vel });
      const rms = (b, t0, t1) => { const d = b.getChannelData(0); let s = 0, n = 0; for (let i = Math.floor(t0 * SR); i < Math.floor(t1 * SR); i++) { s += d[i] * d[i]; n++; } return Math.sqrt(s / n); };
      const pair = async over => { const hi = await one(over, 1), lo = await one(over, 0.3);
        return { tilt: tiltW(hi, 0.1, 0.4) / Math.max(1e-12, tiltW(lo, 0.1, 0.4)), lvl: rms(hi, 0.1, 0.4) / Math.max(1e-12, rms(lo, 0.1, 0.4)), peak: analyze(hi).peak }; };
      const mod = await pair({ fm4V2: 1 }), ctl = await pair({}), car = await pair({ fm4V1: 1 });
      if (!(mod.tilt > 2)) problems.push('modulator with vel: hard/soft barely changes the brightness (×' + mod.tilt.toFixed(2) + ')');
      if (!(ctl.tilt > 0.8 && ctl.tilt < 1.25)) problems.push('control without vel: the brightness changes with velocity (×' + ctl.tilt.toFixed(2) + ')');
      if (!(car.tilt > 0.8 && car.tilt < 1.25)) problems.push('carrier with vel: the brightness changes (×' + car.tilt.toFixed(2) + '), only the level should');
      if (!(car.lvl > ctl.lvl * 2)) problems.push('carrier with vel: the level does not scale (×' + car.lvl.toFixed(2) + ' vs ×' + ctl.lvl.toFixed(2) + ' without vel)');
      if (mod.peak > 1) problems.push('clipping');
      console.log('fm4 vel: brightness hard/soft modulator', mod.tilt.toFixed(2), 'control', ctl.tilt.toFixed(2), 'carrier', car.tilt.toFixed(2), '· carrier level', car.lvl.toFixed(2), 'control', ctl.lvl.toFixed(2));
      loadState(keep);
      r = { name: 'Velocity in FM4: on the modulator it changes the timbre, on the carrier the level', peak: mod.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'Velocity in FM4: on the modulator it changes the timbre, on the carrier the level', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Minimoog-style mixer (1.2.0): each source adds in with ITS level.
    // (1) Superposition: with everything linear (filter open and flat, no drive, low
    // level so that the limiter does not act) the mix at 0.3 · 0.5 · 0.2 IS
    // 0.3·A + 0.5·B + 0.2·A×B rendered separately: raising one does not lower another.
    // (2) Sums: A and B at full, +6.02 dB over A alone if they are the same wave in phase
    // (amplitudes add) and ≈ +3 dB detuned (powers add: no correlation).
    // (3) An old preset (Mix + Ring) sounds the same as its translation.
    // And a MEASUREMENT (no threshold): how hard the limiter works with a factory pad
    // chord if both oscillators are raised to full — the price of adding.
    body.appendChild(el('st-cat', 'Mixer'));
    let r;
    try {
      const problems = [], keep = snapshot();
      const lin = { waveA: 'sawtooth', waveB: 'square', detuneB: 7, cutoff: 20000, reso: -3, a: 0.005, d: 0.05, s: 1, r: 0.05, width: 0, amplitude: 0.25, master: 0.4 };
      const one = async (st, secs = 0.8) => { loadState(st); return (await renderOne(structuredClone(engine.S), { secs, offAt: secs - 0.1 })).getChannelData(0); };
      const rmsW = (d, t0, t1) => { let s = 0, n = 0; for (let i = Math.floor(t0 * SR); i < Math.floor(t1 * SR); i++) { s += d[i] * d[i]; n++; } return Math.sqrt(s / n); };
      const a = await one({ ...lin, levelA: 1, levelB: 0, ring: 0 }), b = await one({ ...lin, levelA: 0, levelB: 1, ring: 0 });
      const c = await one({ ...lin, levelA: 0, levelB: 0, ring: 1 }), m = await one({ ...lin, levelA: 0.3, levelB: 0.5, ring: 0.2 });
      let e = 0, s = 0;
      for (let i = Math.floor(0.05 * SR); i < Math.floor(0.65 * SR); i++) { const x = 0.3 * a[i] + 0.5 * b[i] + 0.2 * c[i]; e += (m[i] - x) ** 2; s += m[i] * m[i]; }
      const sup = 10 * Math.log10(e / s + 1e-30);
      if (!(sup < -80)) problems.push('the mix is not the sum of its sources (error ' + sup.toFixed(0) + ' dB)');
      const saw = { ...lin, waveB: 'sawtooth' };
      const a1 = rmsW(await one({ ...saw, detuneB: 0, levelA: 1, levelB: 0 }), 0.1, 0.6);
      const gIn = 20 * Math.log10(rmsW(await one({ ...saw, detuneB: 0, levelA: 1, levelB: 1 }), 0.1, 0.6) / a1);
      // 50 ct: the fundamental beats at ~3.9 Hz → 5 beats in the window (with 7 ct, one every 2 s: the average would not come out)
      const a1d = rmsW(await one({ ...saw, detuneB: 50, levelA: 1, levelB: 0 }, 1.6), 0.1, 1.5);
      const gDet = 20 * Math.log10(rmsW(await one({ ...saw, detuneB: 50, levelA: 1, levelB: 1 }, 1.6), 0.1, 1.5) / a1d);
      if (!(Math.abs(gIn - 6.02) < 0.1)) problems.push('A+B in phase: +' + gIn.toFixed(2) + ' dB (expected +6.02)');
      if (!(gDet > 2.5 && gDet < 3.5)) problems.push('A+B detuned: +' + gDet.toFixed(2) + ' dB (expected ≈ +3)');
      const oldPreset = { waveA: 'sine', waveB: 'sine', detuneB: 12, octavesB: 2, mix: 0.5, ring: 0.3, cutoff: 20000, amplitude: 0.25, master: 0.4 };
      const { mix, ...newPreset } = oldPreset;
      // not bit for bit: two renders of the SAME state already differ by ~1e-8 (measured: −126 dB below the peak, same as old/new)
      const v0 = await one(oldPreset), v1 = await one({ ...newPreset, levelA: 0.35, levelB: 0.35 });
      const pk = v1.reduce((mx, x) => Math.max(mx, Math.abs(x)), 0), dv = v0.reduce((mx, x, i) => Math.max(mx, Math.abs(x - v1[i])), 0);
      const gap = 20 * Math.log10(dv / pk + 1e-30);
      if (!(gap < -100)) problems.push('an old preset (Mix 0.5 · Ring 0.3) does not sound the same as its translation (Δ ' + gap.toFixed(0) + ' dB)');
      // the measurement: Warm Pad (levels 0.5/0.5 = the old centered Mix) with a four-note chord
      const CH4 = [130.81, 196.0, 261.63, 329.63], TOP = Math.pow(10, -1.3 / 20), W = Math.round(0.01 * SR);
      const hot = async st => {
        loadState(st);
        const cx = new OfflineAudioContext(2, Math.ceil(SR * 2.4), SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(cx);
        CH4.forEach((f, i) => eng.noteOn('n' + i, f, 1));
        cx.suspend(1.8).then(() => { CH4.forEach((f, i) => eng.noteOff('n' + i)); cx.resume(); });
        const bf = await cx.startRendering(), l = bf.getChannelData(0), rr = bf.getChannelData(1);
        let n = 0, h = 0;
        for (let i = 0; i + W <= Math.floor(1.8 * SR); i += W, n++) { let p = 0; for (let k = i; k < i + W; k++) p = Math.max(p, Math.abs(l[k]), Math.abs(rr[k])); if (p > TOP) h++; }
        return (100 * h / n).toFixed(0) + ' %';
      };
      const pad = FX.warmPad;
      console.log('mixer: superposition', sup.toFixed(0), 'dB · old/translated', gap.toFixed(0), 'dB · A+B in phase +' + gIn.toFixed(2), 'dB · detuned +' + gDet.toFixed(2),
        'dB · Warm Pad, 4-note chord: limiter ' + await hot(pad) + ' (levels 0.5/0.5) → ' + await hot({ ...pad, levelA: 1, levelB: 1 }) + ' (1/1)');
      loadState(keep);
      r = { name: 'mixer: each source adds in with its level (in phase +6 dB, detuned +3 dB); old presets sound the same', peak: 0, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'mixer: each source adds in with its level (in phase +6 dB, detuned +3 dB); old presets sound the same', peak: 0, ok: false,
            problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // Master headroom (1.1.0): an open four-note chord with the factory pads
    // does not make the limiter WORK. What you hear is not a peak brushing the
    // ceiling for an instant (with random phases and drifts the peak of a chord varies
    // ±1 dB from one run to the next), but it clipping all the time: the pads used to
    // come in 4-8 dB above with THREE notes and 100 % of the 10 ms blocks
    // of the sustain were clipped, with the gain going up and down with the beating
    // (the «dirty, up-and-down» chord). Clipped block = its peak goes over −1.3 dBFS
    // (the limiter pins it at −1). And the Master, now BEFORE the limiter, at full
    // with 16 notes does not go over the ceiling.
    body.appendChild(el('st-cat', 'Master headroom'));
    let r;
    try {
      const problems = [], keep = snapshot(), CH4 = [130.81, 196.0, 261.63, 329.63];
      const peaks = [];
      for (const [n, pad] of [['Supersaw Pad', FX.supersawPad], ['Warm Pad', FX.warmPad], ['Solina Strings', FX.solinaStrings], ['Plate Pad', FX.platePad], ['Human Choir', FX.humanChoir]]) {
        loadState(pad);
        const c = new OfflineAudioContext(2, Math.ceil(SR * 2.4), SR);
        const eng = new AudioEngine(); eng.S = structuredClone(engine.S); await eng.init(c);
        CH4.forEach((f, i) => eng.noteOn('n' + i, f, 1));
        c.suspend(1.8).then(() => { CH4.forEach((f, i) => eng.noteOff('n' + i)); c.resume(); });
        const b = await c.startRendering(), a = analyze(b), l = b.getChannelData(0), rr = b.getChannelData(1), W = Math.round(0.01 * SR), TOP = Math.pow(10, -1.3 / 20);
        let hot = 0, n10 = 0;
        for (let i = 0; i + W <= Math.floor(1.8 * SR); i += W, n10++) { let p = 0; for (let k = i; k < i + W; k++) p = Math.max(p, Math.abs(l[k]), Math.abs(rr[k])); if (p > TOP) hot++; }
        const pct = 100 * hot / n10;
        peaks.push(n + ' ' + dB(a.peak) + ' (' + pct.toFixed(1) + ' %)');
        if (!(pct < 3)) problems.push(n + ': the limiter works on ' + pct.toFixed(0) + ' % of the chord (peak ' + dB(a.peak) + ')');
        if (a.peak <= SILENCE) problems.push(n + ': silent');
      }
      loadState({ master: 1 });
      const st = await renderStress(structuredClone(engine.S));   // (it already returns the analysis)
      if (st.peak <= SILENCE) problems.push('16 notes with Master at full: silence');
      if (st.peak > Math.pow(10, -0.9 / 20)) problems.push('16 notes with Master at full go over the ceiling (' + dB(st.peak) + ')');
      console.log('headroom: peaks with 4 notes', peaks.join(' · '), '· 16 notes Master 1', dB(st.peak));
      loadState(keep);
      r = { name: 'headroom: with a pad chord the limiter does not work; the Master at full does not go over the ceiling', peak: st.peak, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'headroom: with a pad chord the limiter does not work; the Master at full does not go over the ceiling', peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  // (The «factory loudness» check of 1.1.0 — five presets at −14 LUFS in their use — is now the
  // whole bank, preset by preset, in the «factory» batch: measurePreset.)

  {
    // Master limiter with test signals (worklets/limiter-processor.js):
    // (1) below the ceiling it is TRANSPARENT: the output is the input delayed by the
    // lookahead and with the makeup, sample by sample; (2) a burst at +12 dB — and another
    // only on the right channel — leaves NO sample above the ceiling, with no
    // NaN, and after the silence the gain comes back (the final sine comes out like the one at the
    // start); (3) TRUE inter-sample peak (dBTP, ×4 oversampling with windowed
    // sinc): the ceiling is a sample ceiling (−1 dBFS) and leaves 1 dB for what the
    // converter reconstructs between samples; measured in the worst musical case (16
    // bright notes with the Master at +12 dB, the limiter squeezing hard).
    body.appendChild(el('st-cat', 'Limiter'));
    let r;
    try {
      const problems = [], CEIL = Math.pow(10, LIM_CEIL_DB / 20), MK = Math.pow(10, LIM_MAKEUP_DB / 20), L = Math.round(LIM_LOOKAHEAD * SR);
      const N = Math.ceil(SR * 1.6), ctx = new OfflineAudioContext(2, N, SR);
      await loadWorklets(ctx);
      const room = new Room(ctx, makeDefaultState(), { master: 1 });
      const buf = ctx.createBuffer(2, N, SR), xl = buf.getChannelData(0), xr = buf.getChannelData(1);
      const lo = Math.pow(10, -12 / 20), seg = (t0, t1, f) => { for (let i = Math.floor(t0 * SR); i < Math.floor(t1 * SR); i++) f(i, i / SR); };
      seg(0.0, 0.3, (i, t) => { xl[i] = xr[i] = lo * Math.sin(2 * Math.PI * 440 * t); });                        // (1) sine at −12 dBFS
      seg(0.4, 0.6, (i, t) => { const v = 4 * ((t * 220) % 1 * 2 - 1); xl[i] = v; xr[i] = -v; });                // (2) saw at +12 dB
      seg(0.7, 0.8, (i, t) => { xr[i] = 4 * Math.sin(2 * Math.PI * 3000 * t); });                                // (2) R only
      seg(1.3, 1.6, (i, t) => { xl[i] = xr[i] = lo * Math.sin(2 * Math.PI * 440 * t); });                        // (2) sine after the silence
      const src = ctx.createBufferSource(); src.buffer = buf; src.connect(room.comp); src.start(0);
      const out = await ctx.startRendering(), yl = out.getChannelData(0), yr = out.getChannelData(1);
      let dT = 0; for (let i = L + 100; i < Math.floor(0.3 * SR); i++) dT = Math.max(dT, Math.abs(yl[i] - xl[i - L] * MK), Math.abs(yr[i] - xr[i - L] * MK));
      if (!(dT < 1e-5)) problems.push('below the ceiling it is not transparent (max |Δ| ' + dT.toExponential(2) + ')');
      let pk = 0, bad = 0; for (let i = 0; i < N; i++) { if (!Number.isFinite(yl[i]) || !Number.isFinite(yr[i])) bad++; else pk = Math.max(pk, Math.abs(yl[i]), Math.abs(yr[i])); }
      if (bad) problems.push(bad + ' NaN/Inf samples');
      if (pk > CEIL * 1.0001) problems.push('a sample goes over the ceiling (' + dB(pk) + ')');
      let dR = 0; for (let i = Math.floor(1.45 * SR); i < Math.floor(1.55 * SR); i++) dR = Math.max(dR, Math.abs(yl[i] - xl[i - L] * MK));
      if (!(dR < 1e-3)) problems.push('after the silence the gain does not come back (|Δ| ' + dR.toExponential(2) + ')');
      // true peak: ×4 interpolation with windowed sinc (Hann, 16 samples on each side)
      const truePeak = (a, b) => { let p = 0; const H = 16, ph = [0.25, 0.5, 0.75].map(f => { const w = []; for (let k = -H + 1; k <= H; k++) { const x = k - f; w.push(Math.sin(Math.PI * x) / (Math.PI * x) * (0.5 + 0.5 * Math.cos(Math.PI * x / H))); } return w; });
        for (const d of [a, b]) for (let i = H; i < d.length - H; i++) { p = Math.max(p, Math.abs(d[i])); for (const w of ph) { let s = 0; for (let k = 0; k < w.length; k++) s += w[k] * d[i - H + 1 + k]; p = Math.max(p, Math.abs(s)); } }
        return p; };
      const keep = snapshot();
      loadState({ waveA: 'supersaw', waveB: 'square', levelA: 0.5, levelB: 0.5, cutoff: 20000, reso: 0.7, master: 4 });
      const c2 = new OfflineAudioContext(2, Math.ceil(SR * 1.0), SR);
      const e2 = new AudioEngine(); e2.S = structuredClone(engine.S); await e2.init(c2);
      for (let i = 0; i < 16; i++) e2.noteOn('s' + i, 220 * Math.pow(2, i / 12));
      const m2 = await c2.startRendering(), tp = truePeak(m2.getChannelData(0), m2.getChannelData(1)), sp = analyze(m2).peak;
      if (!(tp < 1)) problems.push('true peak above 0 dBTP (' + dB(tp) + '; sample peak ' + dB(sp) + ')');
      loadState(keep);
      console.log('limiter: transparent |Δ| ' + dT.toExponential(1) + ' · sample peak with +12 dB ' + dB(pk) + ' · recovery |Δ| ' + dR.toExponential(1) + ' · worst musical case: sample ' + dB(sp) + ', true ' + dB(tp));
      r = { name: 'limiter: transparent under the ceiling, no sample goes over it, it recovers; true peak < 0 dBTP', peak: pk, ok: !problems.length, problems };
    } catch (e2) {
      r = { name: 'limiter: transparent under the ceiling, no sample goes over it, it recovers; true peak < 0 dBTP', peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] };
    }
    push(r);
  }

  {
    // No DC (polish, 2026-10-25): each part comes out AC-coupled (AudioEngine,
    // AC_HZ). A narrow pulse has a mean ≠ 0 — in the factory audit, 19 presets
    // above 5 % of their level and «Square Lead» at 57 % —; at the output, below
    // 2 %. One note from each, the mean against the RMS between 0.55 and 1 s.
    body.appendChild(el('st-cat', 'No DC'));
    const NAME = 'no DC (narrow pulses come out centered: < 2 % of the level)';
    let r;
    try {
      const problems = [], measures = [];
      const find = n => { for (const ps of Object.values(FACTORY)) if (ps[n]) return ps[n]; };
      for (const n of ['Square Lead', 'Rave Hoover', 'PWM Ensemble']) {
        const S = applyPreset(makeDefaultState(), find(n));
        const ctx = new OfflineAudioContext(2, Math.ceil(SR * 1.2), SR);
        const eng = new AudioEngine(); eng.S = S; await eng.init(ctx);
        eng.noteOn('d', 130.81, 1);
        const d = (await ctx.startRendering()).getChannelData(0);
        let sum = 0, sq = 0, k = 0; for (let i = Math.floor(0.55 * SR); i < Math.floor(1.0 * SR); i++) { sum += d[i]; sq += d[i] * d[i]; k++; }
        const dc = Math.abs(sum / k) / Math.max(1e-9, Math.sqrt(sq / k));
        measures.push(n + ' ' + (dc * 100).toFixed(2) + ' %');
        if (!(dc < 0.02)) problems.push(n + ': DC at ' + (dc * 100).toFixed(1) + ' % of the level');
      }
      console.log('no dc: ' + measures.join(' · '));
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // No clicks when moving knobs (polish, 2026-10-25). The audit changed at once, with a
    // note sounding, the 135 numeric parameters of a state with almost everything on: only
    // the delay Time gave a scrape (the head traveled 3.7 s of tape in 20 ms; now the
    // echo time changes like on a tape, DLY_SLEW). Here, ten representative ones: the jump
    // at the sample of the change cannot be sharper than the note before NOR than the one
    // after (×3, and above −40 dB below the peak).
    body.appendChild(el('st-cat', 'No clicks when moving knobs'));
    const NAME = 'no clicks when moving knobs suddenly (delay Time, cutoff, reso, drive, distortion, feedback, morph, master…)';
    let r;
    try {
      const problems = [], measures = [];
      const RICH = { waveA: 'sawtooth', waveB: 'square', levelA: 0.5, levelB: 0.4, noise: 0.05, cutoff: 1500, reso: 4, filterEnvAmt: 800,
        filterDrive: 0.3, a: 0.01, d: 0.3, s: 0.8, r: 0.3, dlyAmt: 0.3, dlyFb: 0.5, reverbMix: 0.25, chAmt: 0.4, flAmt: 0.3, dist: 0.2,
        width: 0.4, cutLfoLvl: 300, freqLfoLvl: 5, master: 1 };
      const cases = [['dlyTime', 4], ['dlyTime', 0.02], ['cutoff', 20000], ['reso', 24], ['filterDrive', 1], ['dist', 1], ['dlyFb', 1.1], ['wtPos', 1], ['master', 4], ['levelB', 1]];
      for (const [k, to] of cases) {
        const S = applyPreset(makeDefaultState(), RICH), ctx = new OfflineAudioContext(2, Math.ceil(SR * 0.9), SR);
        const eng = new AudioEngine(); eng.S = S; await eng.init(ctx);
        eng.noteOn('n', 130.81, 1);
        ctx.suspend(0.5).then(() => { eng.set(k, to); ctx.resume(); });
        const d = (await ctx.startRendering()).getChannelData(0), N = d.length;
        const d2 = i => Math.abs(d[i] - 2 * d[i - 1] + d[i - 2]);
        const mx = (t0, t1) => { let m = 0; for (let i = Math.floor(t0 * SR); i < Math.min(N, Math.floor(t1 * SR)); i++) m = Math.max(m, d2(i)); return m; };
        let pk = 0; for (const x of d) pk = Math.max(pk, Math.abs(x));
        const jump = mx(0.495, 0.53), ratio = jump / Math.max(1e-9, mx(0.3, 0.495), mx(0.6, 0.85));
        measures.push(k + '→' + to + ' ×' + ratio.toFixed(1));
        if (ratio > 3 && jump / Math.max(1e-9, pk) > 0.01) problems.push(k + ' → ' + to + ': jump ×' + ratio.toFixed(1));
      }
      console.log('sudden knobs: ' + measures.join(' · '));
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  {
    // Output meter (Roadmap 7.0 · 1.3). Engine: with 'meter-on', the limiter sends
    // the interval maxima every 50 ms; a burst at +12 dB on L shows > 6 dB of
    // reduction and its input peak, no output peak goes over the ceiling and in the
    // silence afterwards the peaks are 0. UI (ui/meter.js, fed with that data
    // as is): the burst fills the reduction bar and lights the LED, which stays
    // lit; after 3 s of silence, peaks «−∞» and empty bars (they fall at 24 dB/s);
    // the click turns the LED off.
    const NAME = 'output meter (peaks and limiter reduction · LED that stays lit · −∞ in silence)';
    let r;
    try {
      const problems = [], CEIL = Math.pow(10, LIM_CEIL_DB / 20), N = Math.ceil(SR * 1.2), ctx = new OfflineAudioContext(2, N, SR);
      await loadWorklets(ctx);
      const room = new Room(ctx, makeDefaultState(), { master: 1 });
      const msgs = []; room.comp.port.onmessage = e => msgs.push(e.data);
      room.comp.port.postMessage('meter-on');
      await new Promise(res => setTimeout(res, 50));
      const buf = ctx.createBuffer(2, N, SR), xl = buf.getChannelData(0), xr = buf.getChannelData(1);
      for (let i = Math.floor(0.1 * SR); i < Math.floor(0.4 * SR); i++) { const s = Math.sin(2 * Math.PI * 440 * i / SR); xl[i] = 4 * s; xr[i] = 0.25 * s; }   // L at +12 dB, R at −12
      const src = ctx.createBufferSource(); src.buffer = buf; src.connect(room.comp); src.start(0);
      await ctx.startRendering();
      await new Promise(res => setTimeout(res, 100));
      const grDb = m => -20 * Math.log10(m.g);
      const maxGr = Math.max(0, ...msgs.map(grDb)), maxIn = Math.max(0, ...msgs.map(m => m.i)), maxOut = Math.max(0, ...msgs.map(m => Math.max(m.l, m.r)));
      const last = msgs[msgs.length - 1];
      if (!(msgs.length >= 18 && msgs.length <= 26)) problems.push(msgs.length + ' messages in 1.2 s (expected ~24)');
      if (!(maxGr > 6)) problems.push('the burst shows ' + maxGr.toFixed(1) + ' dB of reduction (expected > 6)');
      if (!(20 * Math.log10(maxIn) > 12)) problems.push('input peak ' + (20 * Math.log10(maxIn)).toFixed(1) + ' dB (expected > +12)');
      if (!(maxOut <= CEIL * 1.0001)) problems.push('an output peak goes over the ceiling (' + (20 * Math.log10(maxOut)).toFixed(2) + ' dBFS)');
      if (!last || last.l !== 0 || last.r !== 0) problems.push('in silence the peaks are not 0 (' + (last ? last.l + '/' + last.r : 'no data') + ')');
      // the UI, with that data and then 3 s of silence (all in a row: without the live engine's data getting in)
      const led = document.getElementById('mtLed'), grBar = document.querySelector('#meter .mt-gr i');
      const scale = e => +(/scaleY\(([\d.]+)\)/.exec(e.style.transform) || [0, NaN])[1];
      led.classList.remove('on');
      const t0 = performance.now() / 1000 + 10;
      let grFull = 0;
      msgs.forEach((m, k) => { feedMeter(m, t0 + k * 0.05); grFull = Math.max(grFull, scale(grBar)); });
      if (!(grFull > 0.5)) problems.push('the reduction bar reaches ' + grFull.toFixed(2) + ' (expected > 0.5: more than 6 of 12 dB)');
      if (!meterLedOn()) problems.push('the burst does not light the LED');
      for (let k = 0; k < 60; k++) feedMeter({ l: 0, r: 0, i: 0, g: 1 }, t0 + (msgs.length + k) * 0.05);
      const covers = [...document.querySelectorAll('#meter .mt-ch i')].map(scale);
      if (document.getElementById('mtPk').textContent !== '−∞') problems.push('in silence the peak says «' + document.getElementById('mtPk').textContent + '»');
      if (!covers.every(c => c === 1) || scale(grBar) !== 0) problems.push('in silence the bars do not empty (' + covers.join('/') + ' · ' + scale(grBar) + ')');
      if (!meterLedOn()) problems.push('the LED does not stay lit');
      led.click();
      if (meterLedOn()) problems.push('the click does not turn the LED off');
      console.log('meter: ' + msgs.length + ' messages · max reduction ' + maxGr.toFixed(1) + ' dB · input ' + (20 * Math.log10(maxIn)).toFixed(1) + ' dB · output ' + (20 * Math.log10(maxOut)).toFixed(2) + ' dBFS');
      r = { name: NAME, peak: 0, ok: !problems.length, problems };
    } catch (e2) { r = { name: NAME, peak: 0, ok: false, problems: ['exception: ' + ((e2 && e2.message) || e2)] }; }
    push(r);
  }

  // Neutral Reset (Oct 2026): {} leaves oscillator A on its own and no module
  // touches the signal (every `act` param at 0, filter open and flat, gate); a
  // NON-empty preset goes over PRESET_BASE (the old defaults) and sounds as always
  {
    body.appendChild(el('st-cat', 'Neutral Reset'));
    const problems = [];
    loadState({});
    const z = snapshot();
    for (const k in PARAMS) if (PARAMS[k].act && k !== 'levelA' && z[k] !== 0) problems.push('Reset: ' + k + ' = ' + z[k]);   // level A at 1: A on its own
    if (!(z.levelA === 1 && z.levelB === 0 && z.detuneB === 0 && z.cutoff === PARAMS.cutoff.max && z.reso === -3 && z.s === 1))
      problems.push('Reset not neutral: levels ' + z.levelA + '/' + z.levelB + ' · detuneB ' + z.detuneB + ' · cutoff ' + z.cutoff + ' · reso ' + z.reso + ' · s ' + z.s);
    let n = 0;
    for (const cat in FACTORY) for (const name in FACTORY[cat]) {
      const p = FACTORY[cat][name]; if (!Object.keys(p).length) continue;
      loadState(p); const q = snapshot(); n++;
      const k = Object.keys(PRESET_BASE).find(k => !(k in p) && q[k] !== PRESET_BASE[k]);
      if (k) problems.push(name + ': ' + k + ' = ' + q[k] + ' (base ' + PRESET_BASE[k] + ')');
    }
    if (toControls(applyPreset(makeDefaultState(), { master: 0.5 })).cutoff !== PRESET_BASE.cutoff) problems.push('applyPreset (Parts) does not go over the preset base');
    loadState({});
    push({ name: 'Neutral Reset · ' + n + ' factory presets over the usual base', peak: 0, ok: !problems.length, problems: problems.slice(0, 4) });
  }

  // Version: X.Y.Z with a date, and «About» shows it
  {
    body.appendChild(el('st-cat', 'Release'));
    const problems = [];
    if (!/^\d+\.\d+\.\d+$/.test(VERSION)) problems.push('VERSION is not X.Y.Z: ' + VERSION);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(RELEASE)) problems.push('RELEASE is not a date: ' + RELEASE);
    const badge = document.getElementById('spVer');   // the header carries the name alone: the version is in «About»
    if (!badge || badge.textContent !== 'v' + VERSION) problems.push('«About» does not show v' + VERSION);
    push({ name: 'version ' + VERSION + ' of ' + RELEASE + ' (visible in «About»)', peak: 0, ok: !problems.length, problems });
  }
  {
    // Welcome window: one frame of the effect paints something (not a flat color),
    // the name has fully come in by 3 s and the date it shows is RELEASE's.
    const problems = [];
    const cv = document.createElement('canvas'), fx = new SplashFx(cv);
    fx.frame(3.0);
    const d = fx.px, seen = new Set(); for (let i = 0; i < d.length; i += 7) seen.add(d[i]);
    if (!(seen.size > 40)) problems.push('the frame has ' + seen.size + ' colors (flat?)');
    const full = fx.tmask.reduce((a, v) => a + v, 0);
    if (!(full > 300 && fx.stats.title === full)) problems.push('the name: ' + fx.stats.title + ' of ' + full + ' pixels');
    const want = new Date(RELEASE + 'T12:00:00').getFullYear() + '';
    if (!splashDate(RELEASE).includes(want)) problems.push('date: «' + splashDate(RELEASE) + '»');
    // It listens: silence leaves the frame untouched, music changes it; a low tone lands in the
    // lows and a high one in the highs; a burst of lows after quiet is a hit, a held tone is not
    {
      const still = fx.px.slice(), same = () => fx.px.every((v, i) => v === still[i]);
      const ears = new AudioReact(), SR = 48000, N = 8192;
      const tone = (hz, amp) => Float32Array.from({ length: N }, (_, i) => amp * Math.sin(2 * Math.PI * hz * i / SR));
      for (let i = 0; i < 30; i++) fx.react(ears.update(bandLevels(tone(60, 0), SR), 1 / 60), 1 / 60);
      fx.frame(3.0);
      if (!same()) problems.push('silence changes the frame');
      const lo = bandLevels(tone(60, 0.5), SR).slice(), hi = bandLevels(tone(6000, 0.5), SR).slice();
      if (!(lo[0] > 4 * lo[1] && lo[0] > 4 * lo[2])) problems.push('60 Hz is not in the lows: ' + lo.map(v => v.toFixed(3)));
      if (!(hi[2] > 4 * hi[1] && hi[2] > 4 * hi[0])) problems.push('6 kHz is not in the highs: ' + hi.map(v => v.toFixed(3)));
      let hits = 0;
      for (let i = 0; i < 60; i++) { ears.update(lo, 1 / 60); fx.react(ears, 1 / 60); if (ears.hit) hits++; }
      if (hits !== 1) problems.push('a held low tone gives ' + hits + ' hits (1: its start)');
      if (!(ears.bass > 0.9 && ears.high < 0.1)) problems.push('levels: bass ' + ears.bass.toFixed(2) + ' high ' + ears.high.toFixed(2));
      fx.frame(3.0);
      if (same()) problems.push('music does not change the frame');
      fx.quiet(); fx.frame(3.0);
      if (!same()) problems.push('quiet() does not bring the frame back');
    }
    // «About»: the header title reopens it (here, with ?selftest, it started closed),
    // with BACK; while it is open, a key does not play; Escape closes it
    const sp = document.getElementById('splash');
    if (!sp || !sp.hidden) problems.push('with ?selftest the window should start closed');
    else {
      document.getElementById('aboutBtn').click();
      const lab = document.querySelector('#spEnter span').textContent;
      if (sp.hidden || lab !== 'BACK') problems.push('«About»: ' + (sp.hidden ? 'it does not open' : 'the button says ' + lab));
      const before = engine.voices.size;
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', bubbles: true }));
      const during = engine.voices.size;
      document.body.dispatchEvent(new KeyboardEvent('keyup', { key: 'z', code: 'KeyZ', bubbles: true }));
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      await new Promise(res => setTimeout(res, 600));
      if (during !== before) problems.push('with the window open the keyboard plays');
      if (!sp.hidden) problems.push('Escape does not close the «About»');
    }
    push({ name: 'welcome window (the frame paints · the whole name · version and date · it listens · «About»)', peak: 0, ok: !problems.length, problems });
  }
  {
    // The session (2026-11-07): what is kept on closing the page is decided by COMPARISON with what can be
    // rebuilt (the ●'s test), never by «something was touched». Reset, undo, a knob put back and a preset
    // loaded as it is leave nothing; an edit, a preset deleted from under the rack or a locked phrase do.
    // Putting a session back is exact and keeps its ● lit. In Parts the scene compares with the one loaded,
    // and a player's drift is not an edit. The welcome asks: CONTINUE (Enter, Escape) or start from Init.
    const NAME = 'session (kept only if closing would lose it: ● lit, its preset deleted, a locked phrase, a scene edited · Reset, undo, a knob put back leave nothing · put back exactly with its ● · the welcome asks)';
    const problems = [], C = CONTROLS, keep = snapshot(), id0 = currentPresetId();
    const wait = ms => new Promise(r => setTimeout(r, ms)), settle = p => Promise.race([p, wait(1500).then(() => 'timeout')]);
    const reset = () => document.getElementById('resetBtn').click();
    try {
      reset();                                                    // Init: what a fresh start gives
      const base = snapshot(), dirty = () => { const s = captureSession(); return soloDirty(s.solo, s.lock, base); };
      if (dirty()) problems.push('on Init there is something to keep');
      const c0 = C.cutoff.get();
      C.cutoff.set(c0 * 0.5);
      if (!dirty()) problems.push('an edit is not kept');
      C.cutoff.set(c0);
      if (dirty()) problems.push('a knob put back is still kept');
      C.reso.set(5); C.seqPat.set('0 5 7 12');
      reset();
      if (dirty()) problems.push('after Reset there is something to keep');
      record('selftest', () => C.reso.set(7));
      if (!dirty()) problems.push('an undoable edit is not kept');
      undo();
      if (dirty()) problems.push('undone back to the start, still kept');
      const warm = library.presets().find(it => it.name === 'Warm Pad');
      if (!warm) throw new Error('no Warm Pad');
      loadPresetId(warm.id);
      if (dirty()) problems.push('a preset loaded as it is is kept');
      C.cutoff.set(C.cutoff.get() * 0.7); C.wsPat.set('0 1 2 3'); C.st1Pat.set('1 -1');
      if (!dirty()) problems.push('an edited preset is not kept');
      const ws = snapshot();                                      // deleted from under the rack: the same sound, in no library
      if (!soloDirty({ state: ws, ref: ws, preset: null }, false, base)) problems.push('a sound whose preset was deleted is not kept');
      if (soloDirty({ state: base, ref: base, preset: null }, false, base)) problems.push('Init untouched with no Init in the library is kept');
      // the round trip: what is captured comes back exactly, with its preset, its ● lit and its lock
      setAsLock(true);
      const s = captureSession(), said = describeSession(s).replace(/ /g, ' ');   // no-break spaces inside each piece
      if (said !== '«Warm Pad» · 3 changes · Arp / Seq locked') problems.push('the welcome would say «' + said + '»');
      setAsLock(false); reset();
      await restoreSession(s);
      const back = diffKeys(s.solo.state, snapshot());
      if (back.length) problems.push('put back: ' + back.length + ' keys differ (' + back.slice(0, 4).join(', ') + ')');
      if (!isModified()) problems.push('put back with its ● off');
      if (currentPresetId() !== warm.id) problems.push('put back without its preset');
      if (!asLocked()) problems.push('put back without its lock');
      // a locked phrase rides over the presets: it is in none of them
      setAsLock(false); reset();
      C.seqPat.set('0 5 7 12'); setAsLock(true); loadPresetId(warm.id);
      if (!dirty()) problems.push('a locked phrase is not kept');
      setAsLock(false);
      // Parts: the scene compares with the one loaded; a player's drift is the player playing, not an edit
      const sc = await createScene(new OfflineAudioContext(2, 4410, SR));
      const ref = { core: sceneCore(sc), ok: true };
      if (sceneDirty(sceneCore(sc), ref)) problems.push('a scene as loaded is kept');
      sc.parts[1].pan = 0.5;
      if (!sceneDirty(sceneCore(sc), ref)) problems.push('an edited scene (a pan) is not kept');
      sc.parts[1].pan = 0;
      const pl = sc.conductor.players[0], e0 = sc.parts[0].engine;
      pl.driftKey = 'cutoff'; pl.driftBase = e0.S.cutoff; e0.set('cutoff', e0.S.cutoff * 1.5);
      if (sceneDirty(sceneCore(sc), ref)) problems.push('a player\'s drift counts as an edit');
      if (!sceneDirty(sceneCore(sc), { ...ref, ok: false })) problems.push('a scene started over unsaved work is not kept');
      for (const p of sc.parts) p.engine.dispose();
      sc.room.dispose();
      // the welcome asks: CONTINUE by default (Escape too), «start from Init» with a click; the «About» never asks
      const sp = document.getElementById('splash'), q = id => document.getElementById(id);
      openSplash(false);
      let ans = askOnWelcome({ what: 'test', when: 'now' });
      const lab = document.querySelector('#spEnter span').textContent;
      if (q('spSession').hidden || q('spFresh').hidden || lab !== 'CONTINUE') problems.push('the welcome does not ask (button: ' + lab + ')');
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      if ((ans = await settle(ans)) !== 'continue') problems.push('Escape: ' + ans);
      await wait(520);
      openSplash(false); ans = askOnWelcome({ what: 'test', when: 'now' });
      q('spFresh').click();
      if ((ans = await settle(ans)) !== 'fresh') problems.push('«start from Init»: ' + ans);
      await wait(520);
      if (!sp.hidden || !q('spSession').hidden) problems.push('the window or its question stays up');
      openSplash(true);
      if (!q('spSession').hidden || (await settle(askOnWelcome({}))) !== null) problems.push('the «About» asks');
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await wait(520);
      if (q('sceneLast')) problems.push('↺ Last is still there');
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally {
      setAsLock(false);
      if (id0) loadPresetId(id0);
      loadState(keep); refreshDeps();
    }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }
  {
    // Discarding a scene (2026-11-17): turning Parts off — and «New» in the Arrangement module — throw the scene
    // away with no undo, so they ASK first, but only when the scene was edited since it was started, loaded or
    // saved (the part chosen and the names are not edits). Cancel has the focus (Enter alone discards nothing)
    // and Escape is Cancel too; «★ Save and…» puts the scene in the Library first; after a ★ Save nothing is
    // asked. Parts off brings the rack back with ITS preset marked, not the last part's.
    const NAME = 'discarding a scene (Parts off and New ask only with unsaved changes · Cancel focused, Escape keeps · ★ Save first · no question after a save · Parts off marks the rack\'s preset again)';
    const problems = [], $ = id => document.getElementById(id), wait = ms => new Promise(r => setTimeout(r, ms));
    const isOn = () => document.body.classList.contains('parts'), up = () => !$('confirm').hidden;
    const until = async fn => { for (let k = 0; k < 60 && !fn(); k++) await wait(100); return !!fn(); };
    const key = k => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const cb = id => document.querySelector('#confirm .cf-btns [data-id="' + id + '"]');
    const keep = snapshot(), id0 = currentPresetId(), SCN = 'Selftest discard';
    try {
      if (isOn()) throw new Error('Parts are on before the check');
      if (!part().ready) throw new Error('the audio is not ready: Parts cannot be switched on');
      setDiscardAsk(true);
      const warm = library.presets().find(it => it.name === 'Warm Pad');
      if (!warm) throw new Error('no Warm Pad');
      loadPresetId(warm.id);
      $('partsBtn').click();
      if (!await until(isOn)) throw new Error('the Parts do not turn on');
      // (1) untouched: no question, and the rack's preset comes back
      if (sceneEdited()) problems.push('a scene just started counts as edited');
      document.querySelector('#partSel button[data-p="1"]').click();        // another part, on Init: not an edit
      if (sceneEdited()) problems.push('choosing another part counts as an edit');
      $('partsBtn').click(); await wait(60);
      if (up()) { problems.push('an untouched scene asks before Parts off'); cb('go').click(); }
      if (!await until(() => !isOn())) throw new Error('untouched scene: Parts do not turn off');
      if (currentPresetId() !== warm.id) problems.push('Parts off: the rack\'s preset is not marked again (' + (currentPreset()?.name || 'none') + ')');
      // (2) edited: it asks; Enter (Cancel focused) and Escape keep the scene
      $('partsBtn').click();
      if (!await until(isOn)) throw new Error('the Parts do not turn on again');
      const sc = getScene(); sc.parts[1].pan = 0.5;
      if (!sceneEdited()) problems.push('a pan moved is not an edit');
      $('partsBtn').click(); await wait(60);
      if (!up()) throw new Error('an edited scene does not ask before Parts off');
      if (document.activeElement !== cb('back')) problems.push('Cancel does not have the focus');
      if (!/unsaved/.test($('cfText').textContent) || !/before Parts/.test($('cfText').textContent)) problems.push('the question does not explain itself: ' + $('cfText').textContent.slice(0, 60));
      key('Enter'); await wait(60);
      if (up() || !isOn() || getScene() !== sc) problems.push('Enter on the question does not keep the scene');
      $('partsBtn').click(); await wait(60); key('Escape'); await wait(60);
      if (up() || !isOn() || getScene() !== sc) problems.push('Escape does not keep the scene');
      // (3) New + «★ Save and start new»: saved as it was, then a scene as Parts starts it
      $('sceneName').value = SCN;
      $('sceneNew').click(); await wait(60);
      if (!up()) throw new Error('New does not ask with an edited scene');
      cb('save').click();
      if (!await until(() => isOn() && getScene() && getScene() !== sc)) throw new Error('New does not start a new scene');
      const it = library.items().find(x => x.type === 'scene' && x.name === SCN);
      if (!it) problems.push('«★ Save and start new» saved nothing');
      else if (it.data.parts[1].pan !== 0.5) problems.push('the scene was saved without its edit (pan ' + it.data.parts[1].pan + ')');
      if (getScene().parts[1].pan !== 0) problems.push('the new scene keeps the old pan');
      if (sceneEdited()) problems.push('a new scene counts as edited');
      $('sceneNew').click(); await wait(60);
      if (up()) { problems.push('New asks on an untouched scene'); key('Escape'); }
      await until(() => isOn() && !$('partsBtn').disabled);
      // (4) after a ★ Save there is nothing to ask; edited again, «Turn off» discards
      getScene().parts[2].pan = -0.3;
      if (!sceneEdited()) problems.push('an edit on the new scene is not seen');
      saveSceneToLibrary(SCN);
      if (sceneEdited()) problems.push('a scene just saved still counts as edited');
      getScene().parts[2].pan = 0.2;
      $('partsBtn').click(); await wait(60);
      if (!up()) problems.push('edited after a save: no question');
      else cb('go').click();
      if (!await until(() => !isOn())) problems.push('«Turn off» does not turn Parts off');
    } catch (e2) { problems.push('exception: ' + ((e2 && e2.message) || e2)); }
    finally {
      setDiscardAsk(false);
      if (up()) key('Escape');
      if (isOn()) { $('partsBtn').click(); await until(() => !isOn()); }
      for (const x of library.items().filter(x => x.type === 'scene' && x.name === SCN)) library.remove(x.id);
      $('sceneName').value = '';
      if (id0) loadPresetId(id0);
      loadState(keep); refreshDeps();
    }
    push({ name: NAME, peak: 0, ok: !problems.length, problems });
  }

  // Social card (Open Graph): title, description, URL and image present; the
  // image with an ABSOLUTE URL under og:url (social networks do not resolve relative paths), its
  // file exists in the repo and measures what og:image:width/height declare
  {
    const problems = [];
    const og = p => document.querySelector(`meta[property="og:${p}"]`)?.content || '';
    for (const p of ['title', 'description', 'url', 'image']) if (!og(p)) problems.push('missing og:' + p);
    const url = og('url'), img = og('image');
    let w = 0, h = 0;
    if (!(url.startsWith('https://') && img.startsWith(url))) problems.push('og:image is not absolute under og:url (' + img + ')');
    else {
      const im = new Image(); im.src = img.slice(url.length);   // the SAME file, served from here
      try { await im.decode(); w = im.naturalWidth; h = im.naturalHeight; } catch (e) { problems.push('not found: ' + img.slice(url.length)); }
    }
    if (w && !(w === +og('image:width') && h === +og('image:height')))
      problems.push('the image measures ' + w + '×' + h + ' and og:image:width/height say ' + og('image:width') + '×' + og('image:height'));
    push({ name: 'social card (Open Graph, image ' + (w ? w + '×' + h : '—') + ')', peak: 0, ok: !problems.length, problems });
  }

  // Icon and install: the tab's icon is a file that loads; the manifest is linked, parses and carries what
  // Chrome asks of an installable app (name, start_url, a display of its own, a 192 and a 512 px PNG) plus a
  // maskable icon; every icon exists and measures what «sizes» says (tools/icons.mjs renders them from
  // icons/icon.svg); and every path is RELATIVE — Pages serves under /subsdj/, an absolute one would miss
  {
    const problems = [], load = async src => { const im = new Image(); im.src = src; await im.decode(); return im; };
    const rel = u => !!u && !/^([a-z]+:|\/)/i.test(u);
    const ico = document.querySelector('link[rel="icon"]')?.getAttribute('href'), man = document.querySelector('link[rel="manifest"]')?.getAttribute('href');
    if (!rel(ico)) problems.push('the tab icon is not a relative file (' + ico + ')');
    else try { await load(ico); } catch (e) { problems.push('not found: ' + ico); }
    let n = 0;
    if (!rel(man)) problems.push('no relative <link rel="manifest"> (' + man + ')');
    else try {
      const m = await (await fetch(man + '?t=' + Date.now())).json(), base = man.replace(/[^/]*$/, '');
      if (!m.name || !m.short_name) problems.push('manifest without name / short_name');
      if (!rel(m.start_url) || !rel(m.scope)) problems.push('start_url / scope are not relative (' + m.start_url + ', ' + m.scope + ')');
      if (!['standalone', 'fullscreen', 'minimal-ui'].includes(m.display)) problems.push('display «' + m.display + '» does not open a window of its own');
      const icons = m.icons || [], has = (px, purpose) => icons.some(i => i.sizes === px + 'x' + px && i.type === 'image/png' && (i.purpose || 'any') === purpose);
      if (!has(192, 'any') || !has(512, 'any')) problems.push('missing the 192 or the 512 px PNG (purpose any)');
      if (!icons.some(i => i.purpose === 'maskable')) problems.push('no maskable icon');
      for (const i of icons) {
        if (!rel(i.src)) { problems.push('icon path not relative: ' + i.src); continue; }
        try { const im = await load(base + i.src); n++;
          if (im.naturalWidth + 'x' + im.naturalHeight !== i.sizes) problems.push(i.src + ' measures ' + im.naturalWidth + '×' + im.naturalHeight + ' and the manifest says ' + i.sizes);
        } catch (e) { problems.push('not found: ' + i.src); }
      }
    } catch (e) { problems.push('manifest: ' + e.message); }
    // The button of our own (ui/install.js), with the browser's event played by hand: hidden until the browser
    // offers the install; then both show (welcome window, File menu); a click opens the browser's dialog ONCE
    // and spends the offer (hidden again, a second click asks nothing); «appinstalled» hides them too
    {
      const btns = [...document.querySelectorAll('[data-install]')], shown = () => btns.filter(b => !b.hidden).length;
      const offer = () => { const e = new Event('beforeinstallprompt', { cancelable: true }); e.asked = 0;
        e.prompt = () => { e.asked++; }; e.userChoice = Promise.resolve({ outcome: 'dismissed' }); dispatchEvent(e); return e; };
      if (btns.length !== 2) problems.push(btns.length + ' install buttons (expected 2: welcome window and File menu)');
      // the browser may have offered for real already (headless Chrome does, on 127.0.0.1: the manifest passes ITS test);
      // then the buttons must be showing — and the check starts from «nothing offered» either way
      const real = canInstall();
      console.log('install: the browser ' + (real ? 'offered the install by itself' : 'has not offered the install'));
      if (real && shown() !== btns.length) problems.push('the browser offered the install and ' + shown() + ' of ' + btns.length + ' buttons show');
      dispatchEvent(new Event('appinstalled'));
      if (shown() || canInstall()) problems.push('the install buttons show with nothing offered');
      const e1 = offer();
      if (!e1.defaultPrevented) problems.push('the browser\'s own banner is not held back');
      if (shown() !== btns.length || !canInstall()) problems.push('offered, ' + shown() + ' of ' + btns.length + ' buttons show');
      btns[0]?.click(); await new Promise(r => setTimeout(r, 0)); btns[0]?.click();
      if (e1.asked !== 1) problems.push('a click asked the browser ' + e1.asked + ' times (expected 1)');
      if (shown() || canInstall()) problems.push('the offer is not spent after asking');
      offer(); dispatchEvent(new Event('appinstalled'));
      if (shown() || canInstall()) problems.push('installed, the buttons still show');
      if (await install() !== null) problems.push('install() with nothing offered does not answer null');
    }
    push({ name: 'icon and install (tab icon · manifest: name, window of its own, ' + n + ' icons at their size, one maskable · relative paths · the Install buttons show only while the browser offers it and ask once)', peak: 0, ok: !problems.length, problems });
  }

  }   // ---------- end of the «checks» batch ----------

  if (inBatch('factory')) {   // ---------- «factory» batch: the bank measured in its use, the stress test and the pair probe ----------
  // the {} state is equivalent to the Reset button
  body.appendChild(el('st-cat', 'Base'));
  push(await testPreset('Reset ({})', {}));
  // The bank (docs/BANK.md): each preset rendered in its USE — one note, a major triad or one
  // hit, sequencer and arpeggiator off — and judged on NaN, silence, the limiter working (% of
  // 10 ms blocks over −1.3 dBFS), loudness against −14 LUFS (hits: the peak against −4 dBFS), DC
  // and the dry tail after the release. The ping carries the Master that would land it on the
  // target: that is how the bank is tuned (node tools/run-selftest.mjs "selftest=1&batch=factory").
  // Then the spectral fingerprints of all of them: the closest pairs are logged — no two alike.
  // And the ALARM (7.2): subsdj-fingerprints.json keeps, per preset, the hash of its data and the
  // fingerprint it rendered when the reference was taken. Same data and a fingerprint further than
  // FP_TOL dB from the reference = the ENGINE changed the sound of a preset nobody touched (a refactor,
  // a shared clock, a new default): the preset fails. A deliberate change (data hash differs, or a
  // new preset) has no reference until it is renewed: BANK_OUT=x.json … + node tools/bank-fp.mjs x.json.
  // FP_TOL 0.1 dB: the render-to-render distance measured on 2026-11-01 over the whole bank was
  // 0.004 dB at most (seeded offline renders; the stored print is rounded to 0.01 dB; Chrome sums a
  // node's inputs in a non-fixed order, ~1e-8) — 25× below the alarm, while any change of a law,
  // a default or a module moves whole bands by dBs.
  let ref = {};
  try { ref = (await (await fetch('subsdj-fingerprints.json', { cache: 'no-store' })).json()).presets || {}; } catch (e) { /* no reference yet: every preset is reported as unreferenced */ }
  const prints = [], noRef = []; let fpChecked = 0, fpMax = 0;
  for (const c of BANK) {
    body.appendChild(el('st-cat', c.cat));
    for (const p of c.presets) {
      const { row, info } = await measurePreset(c.cat, p);
      const fpData = fnv(canon(p.data)), r = ref[p.name]; let fpd = null;
      if (info && info.print) {
        if (r && r.fp === fpData && Array.isArray(r.print) && r.print.length === info.print.length) {
          fpd = fpDistance(info.print, r.print); fpChecked++; fpMax = Math.max(fpMax, fpd);
          if (fpd > FP_TOL) { row.problems.push('the sound changed with the same data: ' + fpd.toFixed(2) + ' dB from the stored fingerprint (' + FP_TOL + ' allowed)'); row.ok = false; }
        } else noRef.push(p.name);
      }
      push(row);
      summary.textContent = ok + '/' + results.length;
      if (info && info.print) prints.push([p.name, info.print]);
      ping('bank=' + encodeURIComponent(p.name) + '&ok=' + (row.ok ? 1 : 0) +
           (info ? '&use=' + info.use + '&lufs=' + info.lufs + '&peak=' + info.peak + '&clip=' + info.clip + '&dc=' + (info.dc ?? '') + '&tail=' + (info.tail ?? '') + '&master=' + info.master + '&sugg=' + info.sugg : '') +
           (info && info.print ? '&fp=' + fpData + '&print=' + info.print.map(v => v.toFixed(2)).join(',') + (fpd !== null ? '&fpd=' + fpd.toFixed(3) : '') : '') +
           (row.ok ? '' : '&why=' + encodeURIComponent(row.problems.join(' | '))));
    }
  }
  console.log('fingerprint: ' + fpChecked + ' against the reference · max distance ' + fpMax.toFixed(3) + ' dB · ' + noRef.length + ' without one');
  push({ name: 'fingerprint reference: every preset has one for its current data (alarm at ' + FP_TOL + ' dB, subsdj-fingerprints.json)', peak: 0, ok: !noRef.length,
         problems: noRef.length ? ['no reference for the current data of ' + noRef.length + ': ' + noRef.slice(0, 8).join(', ') + (noRef.length > 8 ? '…' : '') + ' → BANK_OUT=x.json node tools/run-selftest.mjs "selftest=1&batch=factory" + node tools/bank-fp.mjs x.json'] : [] });
  {
    const pairs = [];
    for (let i = 0; i < prints.length; i++) for (let j = i + 1; j < prints.length; j++) pairs.push([fpDistance(prints[i][1], prints[j][1]), prints[i][0], prints[j][0]]);
    pairs.sort((a, b) => a[0] - b[0]);
    for (const [d, A, B] of pairs.slice(0, 12)) ping('sim=' + encodeURIComponent(A + ' || ' + B) + '&dist=' + d.toFixed(2));
    // SIM_ALLOW: pairs the fingerprint cannot tell apart but the ear can — it sees the spectrum of a held note, not the gesture.
    // Pan Pipe / Clay Flute: the same blown pipe at C5, both close to a sine; one is a 150 ms puff per note, the other a held,
    // legato note with vibrato behind a 24 dB filter (Sergio chose it by ear, 2026-11-26; the darker filter moved the print 0.1 dB)
    const SIM_ALLOW = new Set(['Pan Pipe ≈ Clay Flute']);
    const close = pairs.filter(p => p[0] < SIM_MIN_DB && !SIM_ALLOW.has(p[1] + ' ≈ ' + p[2])).map(p => p[1] + ' ≈ ' + p[2] + ' (' + p[0].toFixed(1) + ' dB)');
    console.log('similarity: closest ' + pairs.slice(0, 5).map(([d, A, B]) => A + ' ≈ ' + B + ' ' + d.toFixed(1)).join(' · ') + ' · median ' + (pairs[Math.floor(pairs.length / 2)] || [0])[0].toFixed(1));
    push({ name: 'bank similarity: no two presets closer than ' + SIM_MIN_DB + ' dB (spectral fingerprint)', peak: 0, ok: !close.length, problems: close.slice(0, 6) });
  }

  // stress: 16 simultaneous noteOns (triggers voice stealing with MAX_POLY=10) and
  // releases them all at once (triggers tail trimming with MAX_TAILS=12)
  {
    body.appendChild(el('st-cat', 'Stress'));
    let r;
    try {
      loadState({});
      const a = await renderStress(structuredClone(engine.S));
      const problems = [];
      if (a.bad) problems.push(a.bad + ' NaN/Inf samples');
      else if (a.peak <= SILENCE) problems.push('silence (peak ' + dB(a.peak) + ')');
      else if (a.peak > 1.0) problems.push('clipping (peak ' + dB(a.peak) + ')');
      r = { name: '16 notes + voice stealing', peak: a.peak, problems, ok: problems.length === 0 };
    } catch (e) {
      r = { name: '16 notes + voice stealing', peak: 0, problems: ['exception: ' + ((e && e.message) || e)], ok: false };
    }
    push(r);
    ping('i=' + results.length + '&ok=' + (r.ok ? 1 : 0) + '&peak=' + r.peak.toFixed(3) + '&name=stress' +
         (r.ok ? '' : '&why=' + encodeURIComponent(r.problems.join(' | '))));
  }

  // A/B pair probe of the demo bank (?selftest=1&demos=PREFIX):
  // renders the bank presets whose name starts with the prefix and
  // pings the relative diff of each consecutive pair — the QUANTITATIVE
  // evidence that the new parameter changes the sound (bank rule: every
  // improvement comes in with its pair). It runs headless just like the
  // rest: the pings end up in the http.server log.
  const demosPrefix = new URLSearchParams(location.search).get('demos');
  if (demosPrefix) {
    try {
      const bank = await (await fetch('subsdj-demos.json', { cache: 'no-store' })).json();
      const names = Object.keys(bank.presets).filter(n => n.startsWith(demosPrefix));
      // «velocity»: {prefix: v} — pairs that only differ when played softly (velocity sensitivity)
      const velOf = n => { for (const [p, v] of Object.entries(bank.velocity || {})) if (n.startsWith(p)) return v; return 1; };
      const bufs = {};
      for (const n of names) {
        loadState(bank.presets[n]);
        bufs[n] = await renderBuf(structuredClone(engine.S), velOf(n));
      }
      for (let i = 0; i + 1 < names.length; i += 2) {
        const A = names[i], B = names[i + 1];
        const cA = bufs[A].getChannelData(0), cB = bufs[B].getChannelData(0);
        let d = 0, en = 0;
        const len = Math.min(cA.length, cB.length);
        for (let k = 0; k < len; k += 16) { const e = cA[k] - cB[k]; d += e * e; en += cA[k] * cA[k]; }
        const diff = Math.sqrt(d / Math.max(1e-12, en));
        const pA = analyze(bufs[A]), pB = analyze(bufs[B]);
        console.log('demo pair', A, '||', B, 'diff', diff.toFixed(3));
        ping('demo=' + encodeURIComponent(A + ' || ' + B) + '&diff=' + diff.toFixed(3) +
             '&peakA=' + pA.peak.toFixed(3) + '&peakB=' + pB.peak.toFixed(3) +
             ((pA.bad || pB.bad) ? '&bad=1' : ''));
      }
    } catch (e) { ping('demo_error=' + encodeURIComponent((e && e.message) || e)); }
  }

  }   // ---------- end of the «factory» batch ----------

  loadState({});                             // leaves the synth at its default values
  const fails = results.length - ok;
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  summary.textContent = ok + '/' + results.length + ' ok · ' + secs + ' s';
  document.title = (fails || dups.length ? '✗' : '✓') + ' SELFTEST ' + ok + '/' + results.length + ' · SUBSDJ';
  console.table(results.map(r => ({ preset: r.name, ok: r.ok, peak: dB(r.peak), problems: r.problems.join(' · ') || '—' })));
  ping('done=1&ok=' + ok + '&total=' + results.length + '&dups=' + dups.length + '&secs=' + secs);
  return { ok, total: results.length, fails, dups, results };
}
