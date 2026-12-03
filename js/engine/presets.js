/* =====================================================================
   SUBSDJ · the FACTORY BANK (1.5.0, docs/BANK.md): one consolidated bank,
   by use, with each preset's metadata next to its sound.
     name   unique, ≤ 32 chars, in the language of the classic banks
     tags   from TAGS (engine/bankCheck.js checks them): character, motion, use, style
     use    what the selftest renders to measure it: 'note' (one note at `root`),
            'chord' (root + major third + fifth) or 'hit' (one short note, by its peak)
     root   MIDI note of the measurement; by category when missing (ROOT_OF)
     play   one line: register, note or chord, what the wheel and the macros do
     data   the v2 preset: ENGINE SPACE (cutoff in Hz, times in s…), canonical
            PARAMS keys, only what deviates from PRESET_BASE (params.js)
   Conventions (docs/BANK.md): the WHEEL opens the filter in (almost) every
   preset (the vowel in voices); MACRO 1 is the character knob (drive, FM index,
   resonance, pulse width, material…); MACRO 2 a second layer or blend (sub,
   noise, ring, morph) where it adds something. Velocity matters everywhere.
   `FACTORY` ({category: {name: data}}) and `META` (name → entry) are derived
   from BANK: the library seeds from them and the scenes look presets up by name.
   cutLFO RULE: the dedicated cutoff LFO ADDS Hz (Voice.js), so cutoff − cutLfoLvl
   must stay ≥ ~150 Hz; the matrix's cutoff route is exponential and safe.
   BANK_REV: bump it whenever the bank changes — a library from an earlier
   revision follows the code (library.syncBank), keeping what the user touched.
   The bank up to 1.4.0 is archived in subsdj-bank-1.4.json.
   ===================================================================== */
import { PARAMS, PRESET_BASE, posToVal } from './params.js';

// Bump it with EVERY change to the bank's data: a library keeps copies, and only a new revision
// (or ⟲ Restore factory) replaces the untouched ones. 3: the sync recognises every historical
// version of the old factory; 4: it clears the demo copies out of «★ Mine»; 5: the ear session
// (Marimba, Gong, Accordion) and the leads' wheel vibrato; 6: the second ear session (DX Bass,
// Breath Flute, Rhodes, Glockenspiel, Tubular Bells, Crystal Bell); 7: Vibraphone; 8: the kit by
// ear (kicks, snares, hats); 9: the bowed string (Cello, String Section, Bowed Glass; Bowed Metal remade);
// 10: the blown pipe (Breath Flute remade, Pan Pipe, Bottle, Overblown Drone); 11: DX E-Piano's tine
// written as the 12 it always sounded at (it asked for 14 when the ratio stopped at 12; the FM4 now reaches 24);
// 12: Init gets a gentle Amp Env (155 ms · 354 ms · 0.65 · 1.57 s) instead of the gate; 13: the part's
// Dist · Flanger rebuilt (its Dist without the comb) and three presets that show it (Crushed Arp, Comb Arp, Jet Pad); 14: the Dist, the Filter's Drive and the
// Tape without their comb — fuller and louder: nine Masters brought back to the bank's level; 15: the FM4 of 1.8.0 reaches the bank
// (DX E-Piano, FM Brass: key scaling, detune, operator attack and release; Rhodes kept as it was by ear) and six presets
// (Fuzz Bass, Fuzz Lead, Chip Lead, Lo-Fi Keys, Steel Drum, Chord Sequence); 16: the free reeds and the clay (Accordion
// remade as two reeds, Bandoneon, Ocarina, Clay Flute), by ear; 17: eight more by ear (Wurlitzer, Muted Trumpet, Tape Strings,
// Sitar, Kalimba, Handpan, Shakuhachi, Duduk), the Clay Flute darker, the Cello without the hair grain,
// the Nylon Guitar fuller (doubled string, body thump) and its real sisters Spanish Guitar and Steelpan; 18: Glass Drops
// (S&H per note → Amp release), by ear; 19: four techno kicks by ear, played at G1 (Techno Kick, Hard Kick, Sub Kick,
// Hard Techno Kick): a deep two-stage pitch drop instead of a click; 20: the 909 Kick, Snare and Ride remade by ear (the kick's
// body at 55 Hz, the snare's tones at fixed Hz, the ride as two FM pairs) and two more snares (Snappy Snare, Fat Snare); 21: the Metal wave (the 808's six squares) and its
// 808 Cymbal, in the place of the 909 Crash; 22: a table per oscillator (Twin Tables: the vowels on A, the bell on B, each with its own Morph).
export const BANK_REV = 22;

// Tag vocabulary. Search matches them; the selftest rejects any other.
export const TAGS = [
  'analog', 'digital', 'warm', 'bright', 'dark', 'soft', 'hard', 'metallic', 'glassy', 'airy', 'dirty', 'deep', 'wide',   // character
  'evolving', 'rhythmic', 'random', 'slow', 'short', 'long',                                                             // motion
  'chords', 'mono', 'arp', 'seq', 'drone', 'kit', 'expressive',                                                          // use
  'classic', 'cinematic', 'ambient', 'techno', 'trance', 'house', 'dub', 'berlin', 'synthwave', 'orchestral', 'world',   // style
  'fm', 'wavetable', 'string', 'vocal', 'noise', 'resonator', 'sync', 'fold',                                             // source
];
// Measurement register when the entry has no `root`: basses at C2, leads at C4, the rest at C3
export const ROOT_OF = { 'Bass': 36, 'Leads': 60 };
const WHEEL = (amt = 0.4) => ({ mx6src: 'wheel', mx6dst: 'cutoff', mx6amt: amt });   // slot 6 is the wheel's in the whole bank
const MAC1 = (dst, amt) => ({ mx5src: 'mac1', mx5dst: dst, mx5amt: amt });            // slot 5: Macro 1
const MAC2 = (dst, amt) => ({ mx4src: 'mac2', mx4dst: dst, mx4amt: amt });            // slot 4: Macro 2

export const BANK = [
  { cat: 'Basics', presets: [
    // Init = Reset with a gentle Amp Env (Sergio, 2026-11-02: the gate's 2 ms / 1 / 20 ms is the
    // designer's neutral, not a sound to start playing from). A non-empty preset goes on top of
    // PRESET_BASE, so the base's other keys are written back to their neutral defaults here: B off,
    // filter open and flat — still the blank page — at the bank's level. It IS the start: the synth loads it
    // at startup, Reset goes back to it and Parts gives it to the parts it adds (ui/presetBank.js initItem).
    { name: 'Init', tags: [], use: 'note', play: 'Oscillator A alone, filter open, a gentle envelope — the blank page: the synth starts here and Reset comes back here.',
      data: { ...Object.fromEntries(Object.keys(PRESET_BASE).map(k => [k, PARAMS[k].def])), a: 0.155, d: 0.354, s: 0.65, r: 1.57, master: 1.33 } },   // master: levelled like the bank (−14 LUFS)
  ] },

  /* ---------- Bass: one note at a time, C1-C3 ---------- */
  { cat: 'Bass', presets: [
    { name: 'Sub Bass', tags: ['analog', 'deep', 'soft', 'classic'], use: 'note',
      play: 'C1–C2, one note; sits under anything. Wheel: opens the filter · M2: more triangle on top.',
      data: { waveA: 'sine', waveB: 'triangle', levelA: 0.65, levelB: 0.35, cutoff: 448, reso: 1, a: 0.005, d: 0.2, s: 0.6, r: 0.15,
        ...WHEEL(0.5), ...MAC2('lvlB', 0.5), master: 2.59 } },
    /* the Minimoog bass: mono, legato glide, 24 dB ladder with drive and an RC decay */
    { name: 'Moog Bass', tags: ['analog', 'warm', 'mono', 'classic'], use: 'note',
      play: 'C1–C3, mono: overlapping notes glide. Wheel: opens the filter · M1: drive · M2: the sub square.',
      data: { mode: 'mono', monoTrig: 'legato', glide: 0.05, waveA: 'sawtooth', waveB: 'square', detuneB: 4, octB: -1, levelA: 0.6, levelB: 0.45,
        cutoff: 520, reso: 4, filterSlope: '24', filterDrive: 0.35, filterEnvAmt: 1800, envCurve: 0.8, a: 0.004, d: 0.35, s: 0.4, r: 0.18,
        ...WHEEL(0.4), ...MAC1('drive', 0.8), ...MAC2('lvlB', 0.5), master: 2.38 } },
    /* note→pulse width: wide (fat) at the bottom, narrow (nasal) at the top — the timbre
       changes across the keyboard, not only the brightness */
    { name: 'Funk Bass', tags: ['analog', 'short', 'bright', 'classic'], use: 'note',
      play: 'C1–C3, short notes; the pulse narrows as you go up. Wheel: opens the filter · M1: resonance.',
      data: { waveA: 'sawtooth', waveB: 'square', pulseWidth: 0.35, levelA: 0.6, levelB: 0.4, cutoff: 448, reso: 6, filterEnvAmt: 2600, envCurve: 0.85, keytrack: 0.3,
        a: 0.003, d: 0.22, s: 0.05, r: 0.13, mx1src: 'note', mx1dst: 'pw', mx1amt: -0.35,
        ...WHEEL(0.4), ...MAC1('reso', 0.5), master: 3.33 } },
    { name: 'Fat Saw Bass', tags: ['analog', 'warm', 'wide', 'synthwave'], use: 'note',
      play: 'C1–C2, two detuned saws with a little grit. Wheel: opens the filter · M1: drive.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -8, detuneB: 12, levelA: 0.5, levelB: 0.5, cutoff: 514, reso: 5, filterEnvAmt: 1500,
        filterDrive: 0.2, dist: 0.15, a: 0.005, d: 0.25, s: 0.35, r: 0.18, ...WHEEL(0.4), ...MAC1('drive', 0.8), master: 2.33 } },
    { name: 'Reese', tags: ['analog', 'dark', 'wide', 'dub'], use: 'note',
      play: 'C1–C2, long notes: the two saws beat against each other. Wheel: opens the filter · M1: resonance.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -22, detuneB: 22, levelA: 0.5, levelB: 0.5, cutoff: 364, reso: 3, dist: 0.1,
        a: 0.005, d: 0.3, s: 0.85, r: 0.2, width: 0.3, ...WHEEL(0.5), ...MAC1('reso', 0.5), master: 1.65 } },
    /* the DX7 «Bass 1»: three modulators in parallel into one carrier — the body (ratio 1, 150 ms),
       the click (ratio 2, 80 ms) and the growl (0.5×, 400 ms) — so the FM lives in the first tenth of
       a second and the note is a round sine after it; velocity opens the body and the click. The old
       2-op version had a fixed index and feedback: it buzzed (ear session 2026-10-31) */
    { name: 'DX Bass', tags: ['fm', 'digital', 'bright', 'classic'], use: 'note',
      play: 'C1–C3; hit hard and the attack barks, play soft and it is a round sine. Wheel: opens the filter.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '2',
        fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 1, fm4L2: 0.5, fm4D2: 0.15, fm4R3: 2, fm4L3: 0.25, fm4D3: 0.08, fm4R4: 0.5, fm4L4: 0.2, fm4D4: 0.4,
        fm4V2: 0.6, fm4V3: 0.8, cutoff: 2500, reso: 1, keytrack: 0.5, envCurve: 0.8, a: 0.002, d: 0.5, s: 0.4, r: 0.1,
        ...WHEEL(0.3), master: 2.04 } },
    /* FM growl (ratio ½, high index) + a saw LFO on the tempo grid through the matrix + flanger */
    { name: 'Neuro Bass', tags: ['fm', 'dirty', 'rhythmic', 'hard', 'dub'], use: 'note',
      play: 'C1–C2, hold it: the filter falls on every eighth. Wheel: opens the filter · M1: FM index.',
      data: { waveA: 'sine', waveB: 'sine', levelA: 0.7, levelB: 0.3, fmRatio: 0.5, fmIndex: 5, fmFb: 0.3, cutoff: 900, reso: 8, filterDrive: 0.5, dist: 0.3,
        cutLfoShape: 'sawtooth', cutLfoSync: '1/8', mx1src: 'lfoCut', mx1dst: 'cutoff', mx1amt: 0.35, flAmt: 0.25, flSpd: 0.4,
        a: 0.004, d: 0.3, s: 0.85, r: 0.15, ...WHEEL(0.4), ...MAC1('fm', 0.5), master: 0.72 } },
    { name: 'Plucked Bass', tags: ['string', 'warm', 'short', 'classic'], use: 'note',
      play: 'C1–C3, every note is a pluck; velocity is the strength. Wheel: opens the filter · M1: drive.',
      data: { waveA: 'string', octA: -1, levelA: 0.8, levelB: 0, strBright: 0.25, strDecay: 2.5, strPos: 0.2, cutoff: 3000, reso: 0.7, filterDrive: 0.15,
        a: 0, d: 0.05, s: 1, r: 0.15, ...WHEEL(0.5), ...MAC1('drive', 0.8), master: 2.03 } },
    /* the wobble on the clock (triangle LFO at 1/8) through the matrix — it never crosses 0 Hz —
       restarted by every note (retrig): the wobble always begins where the note does */
    { name: 'Dub Wobble', tags: ['analog', 'rhythmic', 'dirty', 'dub'], use: 'note',
      play: 'C1–C2, hold a note: it wobbles in eighths at the tempo, from the top. Wheel: opens the filter · M1: resonance · M2: sub.',
      data: { waveA: 'sawtooth', waveB: 'square', octB: -1, levelA: 0.6, levelB: 0.4, cutoff: 700, reso: 12, filterSlope: '24',
        cutLfoShape: 'triangle', cutLfoSync: '1/8', lfoPhase: 'retrig', mx1src: 'lfoCut', mx1dst: 'cutoff', mx1amt: 0.45, dist: 0.3,
        a: 0.005, d: 0.3, s: 0.8, r: 0.2, ...WHEEL(0.3), ...MAC1('reso', 0.4), ...MAC2('lvlB', 0.5), master: 1.63 } },
    /* hard sync: the filter envelope sweeps the slave's pitch and the sweep is timbre, not pitch */
    { name: 'Sync Bass', tags: ['analog', 'sync', 'hard', 'bright'], use: 'note',
      play: 'C1–C3, short notes: the sync sweep is the attack. Wheel: opens the filter · M1: slave pitch (the timbre).',
      data: { waveA: 'sawtooth', waveB: 'square', syncA: 'on', levelA: 0.85, levelB: 0.25, cutoff: 2500, reso: 2, filterDrive: 0.2,
        fenvMode: 'own', fa: 0.003, fd: 0.35, fs: 0.15, fr: 0.2, mx1src: 'env', mx1dst: 'pitchA', mx1amt: 0.7,
        a: 0.003, d: 0.3, s: 0.5, r: 0.15, ...WHEEL(0.3), ...MAC1('pitchA', 0.5), master: 2.01 } },
    /* a bass through a fuzz, whole: the sine under the saw goes through it too. Fuzz rather than Hard for its
       asymmetry (the 2nd harmonic 4 dB up, measured: fuller). Lows at 110 Hz — the sub kept clean under the fuzz —
       was rendered beside it and Sergio chose the bass fuzzed whole (ear session 2026-11-07) */
    { name: 'Fuzz Bass', tags: ['analog', 'dirty', 'hard', 'deep', 'mono', 'classic'], use: 'note',
      play: 'C1–C2, mono: a bass through a fuzz. Wheel: opens the filter · M1: more fuzz.',
      data: { mode: 'mono', monoTrig: 'legato', glide: 0.02, waveA: 'sawtooth', waveB: 'sine', levelA: 0.6, levelB: 0.4,
        cutoff: 1400, reso: 1.5, filterSlope: '24', filterEnvAmt: 1500, keytrack: 0.3, envCurve: 0.5,
        dist: 0.6, distType: 'fuzz', a: 0.003, d: 0.35, s: 0.6, r: 0.18, width: 0,
        ...WHEEL(0.4), ...MAC1('dist', 0.4), master: 1.07 } },
  ] },

  /* ---------- Leads: C3-C6, one note at a time ---------- */
  { cat: 'Leads', presets: [
    /* mono, legato glide, 24 dB; the vibrato LFO goes to the pitch through the matrix with a hair
       of depth, and the WHEEL adds to that slot's amount: a real mod wheel (Amount modulation) */
    { name: 'Moog Lead', tags: ['analog', 'warm', 'mono', 'classic', 'expressive'], use: 'note',
      play: 'C3–C6, mono: overlapping notes glide. Wheel: vibrato depth and brightness · M1: drive.',
      data: { mode: 'mono', monoTrig: 'legato', glide: 0.07, waveA: 'sawtooth', waveB: 'sawtooth', detuneB: 8, levelA: 0.7, levelB: 0.3,
        cutoff: 1260, reso: 4, filterSlope: '24', filterDrive: 0.2, filterEnvAmt: 1500, freqLfoSpd: 5.5,
        mx1src: 'lfoFreq', mx1dst: 'pitch', mx1amt: 0.004, mx2src: 'wheel', mx2dst: 'amt1', mx2amt: 0.03,
        a: 0.005, d: 0.2, s: 0.7, r: 0.2, dlyAmt: 0.25, width: 0.3, ...WHEEL(0.5), ...MAC1('drive', 0.7), master: 1.77 } },
    { name: 'PWM Lead', tags: ['analog', 'bright', 'wide', 'classic'], use: 'note',
      play: 'C3–C6; two pulses with the width moving slowly. Wheel: opens the filter · M1: narrows the pulse.',
      data: { waveA: 'square', waveB: 'square', pulseWidth: 0.5, pwmLfoLvl: 0.3, pwmLfoSpd: 1.5, detuneB: 5, levelA: 0.5, levelB: 0.5,
        cutoff: 2890, reso: 2, a: 0.02, d: 0.2, s: 0.8, r: 0.3, width: 0.3, reverbMix: 0.15, ...WHEEL(0.4), ...MAC1('pw', -0.6), master: 0.94 } },
    { name: 'Supersaw Lead', tags: ['analog', 'wide', 'bright', 'trance'], use: 'note',
      play: 'C3–C6, with the dotted-eighth echo. Wheel: opens the filter · M1: resonance.',
      data: { waveA: 'supersaw', waveB: 'supersaw', spread: 0.7, detuneB: 5, levelA: 0.5, levelB: 0.5, cutoff: 5020, reso: 1.5, filterEnvAmt: 1500,
        a: 0.02, d: 0.35, s: 0.85, r: 0.45, dlyAmt: 0.28, dlySync: '1/8.', width: 0.7, reverbMix: 0.28, ...WHEEL(0.4), ...MAC1('reso', 0.3), master: 1.56 } },
    /* the Cars' lead: A synced to B, its own 1.2 s envelope sweeping the slave's pitch (timbre) */
    { name: 'Sync Lead', tags: ['analog', 'sync', 'hard', 'classic'], use: 'note',
      play: 'C3–C5: each note starts bright and settles (the sync sweep). Wheel: opens the filter · M1: slave pitch.',
      data: { waveA: 'sawtooth', waveB: 'square', syncA: 'on', levelA: 0.8, levelB: 0, cutoff: 7000, reso: 1,
        fenvMode: 'own', fa: 0.005, fd: 1.2, fs: 0.1, fr: 0.3, mx1src: 'env', mx1dst: 'pitchA', mx1amt: 1,
        a: 0.005, d: 0.9, s: 0.25, r: 0.3, reverbMix: 0.2, dlyAmt: 0.2, ...WHEEL(0.3), ...MAC1('pitchA', 0.6), master: 1.57 } },
    /* West Coast: a triangle through the wavefolder; velocity folds harder, the macro folds more */
    { name: 'Fold Lead', tags: ['fold', 'bright', 'hard', 'mono', 'expressive'], use: 'note',
      play: 'C3–C5, mono: play hard and the wave folds over. M1: fold amount · wheel: vibrato depth and brightness.',
      data: { mode: 'mono', glide: 0.03, waveA: 'triangle', waveB: 'sine', octB: -1, levelA: 0.7, levelB: 0.3, filterDrive: 0.7, driveChar: 'fold', driveAsym: 0.3,
        cutoff: 9000, reso: 0, freqLfoSpd: 5, a: 0.02, d: 0.5, s: 0.9, r: 0.4, reverbMix: 0.2, dlyAmt: 0.2,
        mx1src: 'vel', mx1dst: 'drive', mx1amt: 0.4, mx2src: 'lfoFreq', mx2dst: 'pitch', mx2amt: 0, mx3src: 'wheel', mx3dst: 'amt2', mx3amt: 0.03,
        ...WHEEL(0.3), ...MAC1('drive', 0.8), master: 1.38 } },
    /* the Alpha Juno «hoover»: detuned saw + pulse an octave up, PWM, a pitch drop and chorus */
    { name: 'Hoover', tags: ['analog', 'dirty', 'wide', 'techno', 'classic'], use: 'note',
      play: 'C2–C4, chords too: every note dives in. Wheel: opens the filter · M1: pulse width.',
      data: { waveA: 'sawtooth', waveB: 'square', pulseWidth: 0.42, detuneA: -18, detuneB: 18, octavesB: 2, levelA: 0.5, levelB: 0.5,
        pwmLfoLvl: 0.25, pwmLfoSpd: 5, freqLfoLvl: 20, freqLfoSpd: 5.5, pitchEnvAmt: -700, pitchEnvDec: 0.18, cutoff: 2300, reso: 3,
        chAmt: 0.5, chSpd: 0.8, dist: 0.22, a: 0.01, d: 0.3, s: 0.75, r: 0.35, width: 0.5, reverbMix: 0.15, ...WHEEL(0.4), ...MAC1('pw', 0.5), master: 0.96 } },
    /* a REAL pipe (the String's exciter, breath, 2026-11-01): the loop as a bore blown by a jet — the
       chiff is the puff of the landing, the air is in the breath, the tube is the loop itself; aftertouch
       pushes the breath and the pipe OVERBLOWS to the octave. Before it was a sine and a triangle with
       noise and the Vocal «u» as the tube (ear session 2026-10-31). */
    { name: 'Breath Flute', tags: ['soft', 'airy', 'mono', 'classic', 'expressive', 'string'], use: 'note',
      play: 'C4–C6, mono: legato notes slide. Aftertouch: more breath, up to the octave · wheel: vibrato · M1: the jet on the edge (fuller).',
      data: { mode: 'mono', monoTrig: 'legato', glide: 0.03, waveA: 'string', levelA: 0.8, levelB: 0, excMode: 'breath', excPress: 0.5, excSpeed: 0.55, excNoise: 0.35,
        strBright: 0.5, strDecay: 0.25, cutoff: 9000, reso: 0.7, freqLfoSpd: 5.3,
        mx1src: 'lfoFreq', mx1dst: 'pitch', mx1amt: 0.004, mx2src: 'wheel', mx2dst: 'amt1', mx2amt: 0.03, mx3src: 'at', mx3dst: 'excPress', mx3amt: 0.4,
        a: 0.06, d: 0.1, s: 1, r: 0.2, envCurve: 0.3, reverbType: 'hall', reverbMix: 0.25, reverbSize: 2.5, reverbDamp: 0.4, width: 0.2,
        ...WHEEL(0.3), ...MAC1('excSpeed', 0.4), master: 0.35 } },
    /* the same pipe an octave up, short (it empties in 150 ms), blown with a lot of air and the jet
       centred on the edge (hollow): the breathy puff of a pan pipe; every note is a new puff. Bright
       0.45 and a breath past the middle so that it still speaks at a soft velocity (at 0.3 it did not) */
    { name: 'Pan Pipe', tags: ['airy', 'soft', 'short', 'world', 'string'], use: 'note',
      play: 'C4–C6, short notes: each one a new puff. Aftertouch: harder (up to the octave) · M1: the jet on the edge · wheel: opens the filter.',
      data: { waveA: 'string', levelA: 0.8, levelB: 0, octA: 1, excMode: 'breath', excPress: 0.55, excSpeed: 0.25, excNoise: 0.7,
        strBright: 0.45, strDecay: 0.15, cutoff: 8000, reso: 0.7, mx1src: 'at', mx1dst: 'excPress', mx1amt: 0.5,
        a: 0.03, d: 0.1, s: 1, r: 0.15, envCurve: 0.3, reverbMix: 0.3, reverbSize: 2, width: 0.3, ...WHEEL(0.3), ...MAC1('excSpeed', 0.6), master: 0.3 } },
    /* a vessel flute is a Helmholtz resonator: almost a SINE. The rest is the player — each note scoops
       up from 30 ct below, a puff of noise at the tonguing (Mod env → noise level) that settles into
       a breath, and a vibrato that arrives 350 ms late */
    { name: 'Ocarina', tags: ['soft', 'airy', 'mono', 'world', 'expressive'], use: 'note', root: 72,
      play: 'C5–C7, mono: legato notes slide. Wheel: more vibrato · M1: more breath.',
      data: { mode: 'mono', monoTrig: 'legato', glide: 0.02, waveA: 'sine', detuneA: 0, levelA: 0.8, levelB: 0,
        cutoff: 8000, reso: -3, noise: 0.025, noiseColor: 0.5,
        envmMode: 'normal', envmA: 0.002, envmD: 0.07, envmS: 0.25, envmR: 0.1, mx1src: 'envm', mx1dst: 'lvlNoise', mx1amt: 0.12,
        pitchEnvAmt: -30, pitchEnvDec: 0.05, freqLfoLvl: 7, freqLfoSpd: 5, lfoFade: 0.35,
        mx2src: 'lfoFreq', mx2dst: 'pitch', mx2amt: 0, mx6src: 'wheel', mx6dst: 'amt2', mx6amt: 0.03,
        a: 0.035, d: 0.1, s: 1, r: 0.09, envCurve: 0.3, width: 0.15, reverbMix: 0.22, reverbSize: 1.8, ...MAC1('lvlNoise', 0.15), master: 1.1 } },
    /* the blown pipe (Breath Flute's) made of clay: a 24 dB filter sits three harmonics above the note and follows it
       1:1, so only the bottom of the pipe's spectrum is left — rounder than the flute, with more grain and
       air than the Ocarina's sine */
    { name: 'Clay Flute', tags: ['soft', 'airy', 'mono', 'world', 'string'], use: 'note', root: 72,
      play: 'C5–C7, mono: legato notes slide. Aftertouch: more breath · wheel: opens the filter · M1: the jet on the edge.',
      data: { mode: 'mono', monoTrig: 'legato', glide: 0.02, waveA: 'string', detuneA: 0, levelA: 0.8, levelB: 0,
        excMode: 'breath', excPress: 0.45, excSpeed: 0.5, excNoise: 0.25, strBright: 0.5, strDecay: 0.2,
        cutoff: 750, reso: 0, keytrack: 1, filterSlope: '24', freqLfoLvl: 6, freqLfoSpd: 5, lfoFade: 0.35, mx1src: 'at', mx1dst: 'excPress', mx1amt: 0.3,
        a: 0.04, d: 0.1, s: 1, r: 0.12, envCurve: 0.3, width: 0.15, reverbMix: 0.22, reverbSize: 1.8, ...WHEEL(0.3), ...MAC1('excSpeed', 0.3), master: 0.4 } },
    /* the blown pipe pushed hard with a short jet (hollow) and nearly all the air it can take, a burst of noise at every
       tonguing (Mod env → noise level), each note bending up from 70 ct below, a slow wide vibrato that arrives late, drift */
    { name: 'Shakuhachi', tags: ['airy', 'mono', 'expressive', 'world', 'string'], use: 'note', root: 62,
      play: 'C4–C6, mono, slow lines. Aftertouch: more breath · wheel: opens the filter · M1: the jet on the edge.',
      data: { mode: 'mono', monoTrig: 'legato', levelB: 0, detuneA: 0, glide: 0.04, waveA: 'string', levelA: 0.8, excMode: 'breath', excPress: 0.6,
        excSpeed: 0.3, excNoise: 0.85, strBright: 0.5, strDecay: 0.25, cutoff: 7000, reso: 0, noise: 0, noiseColor: 0.4, envmMode: 'normal',
        envmA: 0.002, envmD: 0.12, envmS: 0.1, envmR: 0.1, mx1src: 'envm', mx1dst: 'lvlNoise', mx1amt: 0.4, pitchEnvAmt: -70, pitchEnvDec: 0.1,
        freqLfoLvl: 12, freqLfoSpd: 4.5, lfoFade: 0.6, drift: 4, a: 0.02, d: 0.1, s: 1, r: 0.25, envCurve: 0.3, width: 0.15, reverbMix: 0.3,
        reverbSize: 3, mx2src: 'at', mx2dst: 'excPress', mx2amt: 0.3, ...WHEEL(0.3), ...MAC1('excSpeed', 0.3), master: 0.27 } },
    /* a big double reed on a cylindrical bore: a (nearly) square wave — odd harmonics — closed down to 850 Hz at 24 dB with a small
       resonant bump (the nasal body), a breath of dark noise, a slow attack, a 60 ms glide and a slow vibrato that arrives late */
    { name: 'Duduk', tags: ['soft', 'dark', 'mono', 'expressive', 'world'], use: 'note', root: 62,
      play: 'A3–A4, mono, slow legato lines: notes slide. Wheel: opens the filter · M1: more breath.',
      data: { mode: 'mono', monoTrig: 'legato', levelB: 0, detuneA: 0, glide: 0.06, waveA: 'square', pulseWidth: 0.46, levelA: 0.8, cutoff: 850,
        reso: 3, keytrack: 0.6, filterSlope: '24', filterDrive: 0.1, noise: 0.03, noiseColor: 0.2, pitchEnvAmt: -40, pitchEnvDec: 0.08, freqLfoLvl: 9,
        freqLfoSpd: 4.8, lfoFade: 0.5, a: 0.09, d: 0.1, s: 1, r: 0.15, envCurve: 0.3, width: 0.15, reverbMix: 0.3, reverbSize: 3, ...WHEEL(0.3),
        ...MAC1('lvlNoise', 0.15), master: 0.8 } },
    /* glottal source through the formant bank: the wheel sweeps the vowel, Macro 1 the vocal effort */
    { name: 'Vox Lead', tags: ['vocal', 'wavetable', 'expressive', 'mono'], use: 'note',
      play: 'C3–C5, mono. Wheel: the vowel (u→i) and the vibrato · M1: effort (brighter glottis).',
      data: { mode: 'mono', glide: 0.04, waveA: 'wavetable', wtSet: 'glottal', wtPos: 0.25, levelA: 1, levelB: 0,
        vocAmt: 0.9, vocVowel: 0.45, vocQ: 0.55, vocLife: 0.4, vocBright: 0.7, freqLfoSpd: 5.2,
        mx1src: 'lfoFreq', mx1dst: 'pitch', mx1amt: 0.005, mx2src: 'wheel', mx2dst: 'amt1', mx2amt: 0.03,
        cutoff: 5000, reso: 0.8, a: 0.05, d: 0.3, s: 0.85, r: 0.3, reverbMix: 0.25,
        mx6src: 'wheel', mx6dst: 'vow', mx6amt: 0.5, ...MAC1('wt', 0.6), master: 2.55 } },
    /* the filter jumps to a random value on every eighth (S&H on the clock) and the pan follows it */
    { name: 'S&H Lead', tags: ['analog', 'random', 'rhythmic', 'techno'], use: 'note',
      play: 'C3–C5, hold a note: a new color and place on every eighth, locked to the echo. Wheel: opens the filter · M1: resonance.',
      data: { waveA: 'sawtooth', waveB: 'square', levelA: 0.7, levelB: 0.3, cutoff: 900, reso: 8, cutLfoShape: 'sh', cutLfoSync: '1/8', cutLfoLvl: 700, filterEnvAmt: 800,
        mx1src: 'lfoCut', mx1dst: 'pan', mx1amt: 0.5, a: 0.005, d: 0.2, s: 0.7, r: 0.15, dlyAmt: 0.25, dlySync: '1/8', ...WHEEL(0.3), ...MAC1('reso', 0.4), master: 1.31 } },
    /* the fuzz guitar lead (the Minimoog charts' «fuzz guitar», the Fuzz Face solo): a saw with a triangle sub
       into the Dist on Hard — clipped flat; Sergio chose it by ear over Fuzz and Soft (2026-11-07) — with the
       filter fairly closed and tracking the key, the wheel as in the leads (vibrato depth + brightness), and the
       amount on aftertouch and on Macro 1: press harder, more fuzz. (First tried as an Octavia with the Rect type: at the insert's level
       the rectifier saturates into pulses and the octave stays 8 dB under the note, measured; see DESIGN) */
    { name: 'Fuzz Lead', tags: ['analog', 'dirty', 'hard', 'mono', 'classic', 'expressive'], use: 'note',
      play: 'C3–C6, mono, single notes: the fuzz solo. Wheel: vibrato depth and brightness · aftertouch and M1: more fuzz.',
      data: { mode: 'mono', monoTrig: 'legato', glide: 0.04, waveA: 'sawtooth', waveB: 'triangle', octB: -1, levelA: 0.75, levelB: 0.25,
        cutoff: 1500, reso: 2, filterSlope: '24', filterEnvAmt: 900, keytrack: 0.4, freqLfoSpd: 5.5,
        mx1src: 'lfoFreq', mx1dst: 'pitch', mx1amt: 0.004, mx2src: 'wheel', mx2dst: 'amt1', mx2amt: 0.03, mx3src: 'at', mx3dst: 'dist', mx3amt: 0.4,
        dist: 0.5, distType: 'hard', a: 0.005, d: 0.15, s: 0.8, r: 0.25, dlyAmt: 0.2, dlySync: '1/8.', width: 0.2, reverbMix: 0.15,
        ...WHEEL(0.4), ...MAC1('dist', 0.4), master: 1 } },
    /* the 8-bit console: a 12 % pulse (the NES duty cycles: 12.5, 25, 50) with hardly a filter, through the Crush —
       8 bits and a 10 kHz converter, so the top end folds back inharmonic —, the tracker's delayed vibrato and the
       echo the chips faked with a second channel; Macro 1 walks the duty cycle from 12 to 50 % */
    { name: 'Chip Lead', tags: ['digital', 'bright', 'dirty', 'mono'], use: 'note',
      play: 'C3–C6, mono, fast lines: the 8-bit console. Wheel: vibrato depth and brightness · M1: duty cycle (12 → 50 %).',
      data: { mode: 'mono', monoTrig: 'retrig', waveA: 'square', pulseWidth: 0.125, levelA: 1, levelB: 0, cutoff: 8000, reso: 0,
        freqLfoLvl: 12, freqLfoSpd: 6.5, freqLfoShape: 'triangle', lfoFade: 0.18, mx1src: 'lfoFreq', mx1dst: 'pitch', mx1amt: 0.004, mx2src: 'wheel', mx2dst: 'amt1', mx2amt: 0.03,
        crushBits: 0.533, crushRate: 0.26, a: 0.001, d: 0.08, s: 0.85, r: 0.04, dlyAmt: 0.2, dlySync: '1/8', dlyFb: 0.35, width: 0,
        ...WHEEL(0.3), ...MAC1('pw', 0.85), master: 1 } },
  ] },

  /* ---------- Brass & Strings: the polysynth sounds you play, chords and lines ---------- */
  { cat: 'Brass & Strings', presets: [
    { name: 'Juno Brass', tags: ['analog', 'warm', 'chords', 'classic'], use: 'chord',
      play: 'C2–C5 chords; the filter swells in on each note. Wheel: opens the filter · M1: drive.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -5, detuneB: 6, levelA: 0.5, levelB: 0.5, cutoff: 900, reso: 2, filterDrive: 0.15,
        filterEnvAmt: 2200, fenvMode: 'own', fa: 0.04, fd: 0.5, fs: 0.5, fr: 0.3, a: 0.03, d: 0.3, s: 0.8, r: 0.3,
        chAmt: 0.45, chSpd: 0.6, width: 0.4, reverbMix: 0.15, ...WHEEL(0.4), ...MAC1('drive', 0.6), master: 1.05 } },
    /* the «Jump» brass: saw + square in ×3 unison, 24 dB, a touch of drift */
    { name: 'OB Brass', tags: ['analog', 'wide', 'bright', 'chords', 'classic'], use: 'chord',
      play: 'C2–C5 big chords. Wheel: opens the filter · M1: drive.',
      data: { waveA: 'sawtooth', waveB: 'square', detuneB: 7, levelA: 0.5, levelB: 0.5, uniVoices: '3', uniDetune: 12, drift: 3,
        cutoff: 1200, reso: 1.5, filterSlope: '24', filterDrive: 0.1, filterEnvAmt: 2500, a: 0.02, d: 0.4, s: 0.7, r: 0.35,
        width: 0.6, reverbMix: 0.2, dlyAmt: 0.1, ...WHEEL(0.4), ...MAC1('drive', 0.6), master: 0.87 } },
    /* FM4 stack 4→3→2→1: the high modulators decay fast (bite), op 2 stays (body); feedback on op 4. FM4 1.8: the
       modulators swell in over the first 150 ms (the DX7 brass «wah») and op 2 lets go with the key: the tail darkens */
    { name: 'FM Brass', tags: ['fm', 'digital', 'bright', 'chords', 'classic'], use: 'chord',
      play: 'C2–C5 chords or lines; the DX brass. Wheel: opens the filter · M1: drive.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '0', fmFb: 0.3,
        fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 1, fm4L2: 0.55, fm4D2: 4, fm4R3: 1, fm4L3: 0.35, fm4D3: 0.4, fm4R4: 1, fm4L4: 0.3, fm4D4: 0.18,
        fm4A2: 0.15, fm4A3: 0.1, fm4Rel2: 0.2, cutoff: 9000, filterDrive: 0.1, a: 0.05, d: 0.3, s: 0.8, r: 0.3, width: 0.3, reverbMix: 0.18, ...WHEEL(0.3), ...MAC1('drive', 0.6), master: 0.69 } },
    /* the house stab: own 220 ms filter envelope, unison, a small room */
    { name: 'Brass Stab', tags: ['analog', 'short', 'hard', 'chords', 'house'], use: 'chord',
      play: 'C2–C4 short chords, off-beat. Wheel: opens the filter · M1: resonance.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -9, detuneB: 11, octB: -1, levelA: 0.5, levelB: 0.5, uniVoices: '2', uniDetune: 10,
        cutoff: 800, reso: 3, filterEnvAmt: 3500, fenvMode: 'own', fa: 0.001, fd: 0.22, fs: 0.1, fr: 0.2, a: 0.002, d: 0.35, s: 0.3, r: 0.25, dist: 0.1,
        width: 0.6, reverbMix: 0.2, reverbSize: 1.2, ...WHEEL(0.4), ...MAC1('reso', 0.4), master: 1.41 } },
    /* the Harmon mute: what is left of the trumpet is a narrow band around 1.8 kHz — a saw through the BAND-PASS with 8 dB of
       resonance, barely following the keyboard (the mute does not change size), a little drive, a late vibrato */
    { name: 'Muted Trumpet', tags: ['analog', 'bright', 'mono', 'expressive', 'classic'], use: 'note', root: 65,
      play: 'C4–C6, mono: legato notes slide. Wheel: more vibrato · M1: moves the mute (the wah of the hand over the stem).',
      data: { mode: 'mono', monoTrig: 'legato', levelB: 0, detuneA: 0, glide: 0.03, waveA: 'sawtooth', levelA: 0.8, filterType: 'bp', cutoff: 1800,
        reso: 8, keytrack: 0.3, filterDrive: 0.15, pitchEnvAmt: -20, pitchEnvDec: 0.04, freqLfoLvl: 8, freqLfoSpd: 5.5, lfoFade: 0.4, a: 0.03, d: 0.1,
        s: 1, r: 0.1, envCurve: 0.3, width: 0.15, reverbMix: 0.2, mx2src: 'lfoFreq', mx2dst: 'pitch', mx2amt: 0, mx6src: 'wheel', mx6dst: 'amt2',
        mx6amt: 0.03, ...MAC1('cutoff', 0.3), master: 1.76 } },
    /* the 90s «orchestra hit»: saw + square in ×3 unison with a pinch of noise, its own filter
       envelope closing in 250 ms, distortion, a short pitch drop and a small room */
    { name: 'Orchestra Hit', tags: ['hard', 'short', 'chords', 'orchestral', 'classic'], use: 'chord',
      play: 'C2–C4, one chord per hit. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'square', octavesB: 2, uniVoices: '3', uniDetune: 18, levelA: 0.5, levelB: 0.5, noise: 0.12,
        pitchEnvAmt: 200, pitchEnvDec: 0.08, cutoff: 1500, reso: 2, filterEnvAmt: 4500, fenvMode: 'own', fa: 0.001, fd: 0.25, fs: 0.0, fr: 0.2,
        envCurve: 1, a: 0, d: 0.6, s: 0.0, r: 0.3, dist: 0.3, reverbMix: 0.25, reverbSize: 1.2, width: 0.6, amplitude: 1, ...WHEEL(0.3), master: 1.3 } },
    { name: 'Solina Strings', tags: ['analog', 'warm', 'wide', 'chords', 'classic'], use: 'chord',
      play: 'C2–C5 chords; the ensemble does the rest. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -4, detuneB: 5, octavesB: 2, levelA: 0.65, levelB: 0.35,
        cutoff: 3600, reso: 0.7, morph: 0.12, chMode: 'ensemble', chAmt: 0.85, chSpd: 0.65, drift: 4,
        freqLfoLvl: 7, freqLfoSpd: 5.2, lfoFade: 0.7, a: 0.22, d: 0.3, s: 0.9, r: 0.9, width: 0.35, reverbMix: 0.22, reverbSize: 2.2, ...WHEEL(0.3), master: 0.94 } },
    /* the tape keyboard's strings: two saws ×3 in unison that drift, a fast attack (the tape just starts), a little of the
       lows taken away, narrow, and the whole thing through the Tape — wow and saturation are the instrument */
    { name: 'Tape Strings', tags: ['analog', 'warm', 'dirty', 'chords', 'classic'], use: 'chord',
      play: 'C3–C5 chords and lines: three violins on a strip of tape. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -5, detuneB: 6, levelA: 0.5, levelB: 0.5, uniVoices: '3', uniDetune: 9, drift: 5,
        cutoff: 2800, reso: 0, morph: 0.15, freqLfoLvl: 6, freqLfoSpd: 5.5, lfoFade: 0.3, a: 0.06, d: 0.2, s: 1, r: 0.25, tapeWow: 0.35, tapeSat: 0.35,
        width: 0.1, reverbMix: 0.15, ...WHEEL(0.3), master: 0.6 } },
    { name: 'PWM Ensemble', tags: ['analog', 'warm', 'wide', 'chords', 'classic'], use: 'chord',
      play: 'C2–C5 chords; the Juno strings. Wheel: opens the filter · M1: narrows the pulse.',
      data: { waveA: 'square', waveB: 'square', pulseWidth: 0.45, pwmLfoLvl: 0.28, pwmLfoSpd: 0.7, lfoFade: 0.9, detuneB: 6, levelA: 0.5, levelB: 0.5,
        uniVoices: '3', uniDetune: 14, cutoff: 2800, reso: 1, chMode: 'ensemble', chAmt: 0.75, chSpd: 0.55, drift: 3,
        mx1src: 'lfoPwm', mx1dst: 'pan', mx1amt: 0.3,   // the PWM LFO also sways the chord across the stereo field
        a: 0.35, d: 0.4, s: 0.85, r: 1.1, width: 0.4, reverbMix: 0.25, ...WHEEL(0.3), ...MAC1('pw', 0.4), master: 0.52 } },
    { name: 'Pizzicato', tags: ['analog', 'short', 'chords', 'orchestral'], use: 'chord',
      play: 'C2–C5 short notes and chords. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -4, detuneB: 5, levelA: 0.5, levelB: 0.5, cutoff: 2500, reso: 1,
        filterEnvAmt: 2500, fenvMode: 'own', fa: 0.001, fd: 0.08, fs: 0, fr: 0.1, a: 0.001, d: 0.18, s: 0, r: 0.12, envCurve: 0.8,
        chMode: 'ensemble', chAmt: 0.5, chSpd: 0.5, width: 0.4, reverbMix: 0.3, reverbSize: 2, ...WHEEL(0.3), master: 1.15 } },
    /* the BOWED string (the String's exciter, 2026-11-01): the loop bowed at 10 % with a mid pressure, a body
       of string modes from the resonator, the vibrato dialled in by the wheel (LFO → Pitch, its amount fed by
       the wheel) and the bow pressure under the aftertouch. One voice: legato notes glide like a finger.
       No hair grain (Noise 0, it was 0.15): the slow noise on the bow speed dirtied the whole note — Sergio's ear, 2026-11-26. */
    { name: 'Cello', tags: ['string', 'warm', 'mono', 'expressive', 'orchestral'], use: 'note',
      play: 'C2–C5, mono: overlapping notes glide. Velocity = bow speed · aftertouch digs the bow in · wheel: vibrato · M1: a faster bow.',
      data: { mode: 'mono', monoTrig: 'legato', glide: 0.06, waveA: 'string', levelA: 0.8, levelB: 0, excMode: 'bow', excPress: 0.5, excSpeed: 0.55, excNoise: 0,
        strBright: 0.45, strDecay: 4, strPos: 0.1, strStiff: 0.05, resAmt: 0.3, resMat: 0, resDecay: 0.35, resBright: 0.5,
        cutoff: 5000, reso: 1, keytrack: 0.3, freqLfoSpd: 5.2,
        mx1src: 'lfoFreq', mx1dst: 'pitch', mx1amt: 0.004, mx2src: 'wheel', mx2dst: 'amt1', mx2amt: 0.025, mx3src: 'at', mx3dst: 'excPress', mx3amt: 0.4,
        a: 0.12, d: 0.3, s: 1, r: 0.35, envCurve: 0.3, reverbType: 'hall', reverbMix: 0.22, reverbSize: 2.2, reverbDamp: 0.4, width: 0.2,
        ...WHEEL(0.3), ...MAC1('excSpeed', 0.4), master: 2.34 } },
    /* a section: three bowed strings per note (unison ±12 ct), the bows landing over a third of a second,
       a string body, ensemble chorus and a hall */
    { name: 'String Section', tags: ['string', 'warm', 'wide', 'chords', 'orchestral'], use: 'chord',
      play: 'C2–C5 chords, slow: the bows land over a third of a second. Aftertouch digs in · wheel: brighter · M1: a faster bow.',
      data: { waveA: 'string', levelA: 0.8, levelB: 0, excMode: 'bow', excPress: 0.45, excSpeed: 0.5, excNoise: 0.2, uniVoices: '3', uniDetune: 12,
        strBright: 0.5, strDecay: 4, strPos: 0.12, strStiff: 0.05, resAmt: 0.25, resMat: 0, resDecay: 0.3, resBright: 0.5,
        cutoff: 4000, reso: 0.7, keytrack: 0.3, mx1src: 'at', mx1dst: 'excPress', mx1amt: 0.35,
        a: 0.35, d: 0.5, s: 1, r: 0.6, envCurve: 0.3, chMode: 'ensemble', chAmt: 0.3, chSpd: 0.4,
        reverbType: 'hall', reverbMix: 0.3, reverbSize: 3, reverbDamp: 0.4, width: 0.6, ...WHEEL(0.4), ...MAC1('excSpeed', 0.3), master: 0.66 } },
  ] },
  { cat: 'Keys', presets: [
    /* two FM pairs: the body (2→1, ratio 1) whose «bark» decays over a second, and a tine ping (4→3,
       ratio 7) of 100 ms — both opened by velocity — through a stereo tremolo at 4.5 Hz: the suitcase
       Rhodes. The old 2-op one had a fixed tine and a bark that never settled (ear session 2026-10-31). Key scaling
       (the bark fading up the keyboard, Key time) was rendered beside it on 2026-11-07 and Sergio kept it as it is */
    { name: 'Rhodes', tags: ['fm', 'warm', 'soft', 'chords', 'classic'], use: 'chord',
      play: 'C2–C6 chords; velocity brings out the bark and the tine; the tremolo sways it. Wheel: opens the filter.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '1',
        fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 1, fm4L2: 0.35, fm4D2: 1.0, fm4R3: 1, fm4L3: 0.4, fm4D3: 4, fm4R4: 7, fm4L4: 0.1, fm4D4: 0.1,
        fm4V2: 0.7, fm4V4: 0.8, cutoff: 3500, keytrack: 0.5, envCurve: 0.6, a: 0.002, d: 2.5, s: 0.15, r: 0.5, panLfoLvl: 0.45, panLfoSpd: 4.5,
        width: 0.3, reverbMix: 0.18, ...WHEEL(0.3), master: 0.96 } },
    /* the reed piano: one FM pair at ratio 1 (a sine bent towards a saw — the reed's hollow buzz) whose index falls in half a
       second to a quarter and rises with velocity, a 3× «tock» of 80 ms, an asymmetric drive in front of the filter (the
       little amp) and the amplitude tremolo at 5.8 Hz. Shorter and barkier than the Rhodes (ear session 2026-11-26) */
    { name: 'Wurlitzer', tags: ['fm', 'warm', 'dirty', 'chords', 'classic'], use: 'chord',
      play: 'C2–C6 chords; play hard and the reed barks; the tremolo is built in. Wheel: opens the filter · M1: more bite (drive).',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '1', fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 1, fm4L2: 0.55, fm4D2: 0.5, fm4S2: 0.25, fm4R3: 1,
        fm4L3: 0.3, fm4D3: 4, fm4R4: 3, fm4L4: 0.2, fm4D4: 0.08, fm4V2: 0.8, fm4V4: 0.8, cutoff: 3000, reso: 0, keytrack: 0.5, filterDrive: 0.25,
        driveAsym: 0.4, ampLfoLvl: 0.2, ampLfoSpd: 5.8, envCurve: 0.6, a: 0.002, d: 1.6, s: 0.1, r: 0.25, width: 0.2, reverbMix: 0.12, ...WHEEL(0.3),
        ...MAC1('drive', 0.5), master: 0.8 } },
    /* two FM pairs: 2→1 is the body (modulator 14 = the «tine», the DX7's ratio; it was 12 while the range
       stopped there, and Sergio chose 14 by ear on 2026-11-07), 4→3 the hit; both modulators
       follow velocity: soft is round, hard brings the tine and the growl. FM4 1.8 (2026-11-07): the second pair +5 ct
       (the DX chorus), the tine fading up the keyboard and every envelope shorter there, longer below (key scaling) */
    { name: 'DX E-Piano', tags: ['fm', 'digital', 'bright', 'chords', 'classic'], use: 'chord',
      play: 'C2–C6; play soft for the round piano, hard for the DX bark. Wheel: opens the filter.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '1',
        fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 14, fm4L2: 0.12, fm4D2: 0.1, fm4R3: 1, fm4L3: 0.7, fm4D3: 4, fm4R4: 1, fm4L4: 0.35, fm4D4: 0.6,
        fm4V2: 0.8, fm4V4: 0.7, fm4Det3: 5, fm4Det4: 5, fm4Kt: 0.6, fm4K2: -0.5, cutoff: 9000, a: 0.002, d: 1.0, s: 0.2, r: 0.4, chAmt: 0.25, chSpd: 0.5, width: 0.35, reverbMix: 0.22, ...WHEEL(0.3), master: 0.75 } },
    { name: 'Clavinet', tags: ['analog', 'bright', 'short', 'classic'], use: 'chord',
      play: 'C2–C5, short notes; the filter follows the keyboard. Wheel: opens the filter · M1: resonance.',
      data: { waveA: 'square', pulseWidth: 0.22, waveB: 'sawtooth', levelA: 0.7, levelB: 0.3, cutoff: 1200, reso: 4, keytrack: 0.8,
        fenvMode: 'own', filterEnvAmt: 3200, fa: 0.001, fd: 0.09, fs: 0.15, fr: 0.08, dist: 0.1, a: 0.001, d: 0.4, s: 0.35, r: 0.08,
        width: 0.25, dlyAmt: 0.12, ...WHEEL(0.4), ...MAC1('reso', 0.4), master: 0.94 } },
    /* a plucked string near the bridge (the plectrum), a little stiff: the quill of a harpsichord */
    { name: 'Harpsichord', tags: ['string', 'bright', 'short', 'chords', 'classic'], use: 'chord',
      play: 'C2–C6; no dynamics, like the real one (velocity is the pluck). Wheel: opens the filter.',
      data: { waveA: 'string', levelA: 0.8, levelB: 0, strBright: 0.75, strDecay: 2.5, strPos: 0.07, strStiff: 0.35, uniVoices: '2', uniDetune: 3,
        cutoff: 12000, reso: 0.7, a: 0, d: 0.05, s: 1, r: 0.3, reverbMix: 0.22, reverbSize: 1.8, width: 0.35, ...WHEEL(0.3), master: 1.4 } },
    /* the organ table: the morph pulls the drawbars out (flute → full); fast chorus = the Leslie */
    { name: 'Drawbar Organ', tags: ['wavetable', 'warm', 'chords', 'classic'], use: 'chord',
      play: 'C2–C5 chords. M1: pulls the drawbars out · wheel: opens the filter.',
      data: { waveA: 'wavetable', waveB: 'wavetable', wtSet: 'organ', wtPos: 0.5, octavesB: 2, detuneB: 4, levelA: 0.65, levelB: 0.35,
        cutoff: 7100, a: 0.01, d: 0.05, s: 1, r: 0.15, chAmt: 0.5, chSpd: 5.5, ampLfoLvl: 0.12, ampLfoSpd: 6.5, dist: 0.08,
        width: 0.3, reverbMix: 0.15, ...WHEEL(0.3), ...MAC1('wt', 0.5), master: 0.88 } },
    { name: 'Church Organ', tags: ['soft', 'deep', 'chords', 'classic'], use: 'chord',
      play: 'C1–C5, sustained chords in a big room. Wheel: opens the filter.',
      data: { waveA: 'sine', waveB: 'sine', octavesA: 2, octavesB: 3, detuneB: 4, levelA: 0.5, levelB: 0.5, cutoff: 7100,
        a: 0.05, d: 0.1, s: 1.0, r: 0.4, width: 0.4, reverbMix: 0.45, reverbSize: 3.5, ...WHEEL(0.3), master: 0.96 } },
    /* an aluminium bar, additive like the marimba (1 · 4 · 10) but long — the fundamental rings 4 s
       (pedal up), the 4× 1.5 s, the 10× only in the strike — with hard mallets (the 4× and 10×
       strong, a 50 ct tick) and the MOTOR: the amplitude tremolo at 4.5 Hz. The old 2-op FM with
       ratio 4 had the marimba's flaw (ear session 2026-10-31, Sergio chose the hard mallets) */
    { name: 'Vibraphone', tags: ['fm', 'metallic', 'bright', 'classic'], use: 'chord',
      play: 'C3–C6, chords and lines; the tremolo is the motor, velocity the mallet. Wheel: opens the filter.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '7',
        fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 4, fm4L2: 0.6, fm4D2: 1.5, fm4R3: 10, fm4L3: 0.25, fm4D3: 0.25, fm4R4: 1, fm4L4: 0, fm4D4: 4,
        fm4V2: 0.5, fm4V3: 0.7, pitchEnvAmt: 50, pitchEnvDec: 0.01, ampLfoLvl: 0.4, ampLfoSpd: 4.5, cutoff: 10000, envCurve: 1,
        a: 0, d: 4, s: 0, r: 1.5, width: 0.4, reverbMix: 0.28, ...WHEEL(0.3), master: 0.92 } },
    /* a wooden bar is ADDITIVE, not FM: its partials sit at 1×, 4× and 10× (the tuned bar), and FM
       with ratio 4 can only give 1 ± 4k = 3, 5, 7, 9… — the old preset had the 7× and 9× as loud as
       the fundamental and sounded like nasal metal (measured; ear session 2026-10-31). FM4 in
       additive mode: three carriers with their own decays (the 4× dies in 160 ms, the 10× in 50),
       slightly flat 4× like a real bar, a 120 ct thump from the mallet; velocity brings the «tock». (Key time
       tried on 2026-11-07 and measured inaudible: the Amp Env ends the note before the operators' decays count) */
    { name: 'Marimba', tags: ['fm', 'warm', 'short', 'classic'], use: 'chord',
      play: 'C3–C6, fast lines and rolls; velocity brings the bar\'s «tock». Wheel: opens the filter.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '7',
        fm4R1: 1, fm4L1: 1, fm4D1: 1.4, fm4R2: 3.92, fm4L2: 0.35, fm4D2: 0.16, fm4R3: 9.8, fm4L3: 0.12, fm4D3: 0.05, fm4R4: 1, fm4L4: 0, fm4D4: 4,
        fm4V2: 0.5, fm4V3: 0.7, pitchEnvAmt: 120, pitchEnvDec: 0.015, cutoff: 6000, envCurve: 1, a: 0, d: 1.0, s: 0, r: 0.3,
        width: 0.3, reverbMix: 0.2, ...WHEEL(0.3), master: 1.74 } },
    { name: 'Music Box', tags: ['glassy', 'soft', 'short', 'classic'], use: 'chord',
      play: 'C4–C7, single notes and little chords. Wheel: opens the filter · M1: more ring (metal).',
      data: { waveA: 'sine', waveB: 'sine', ring: 0.5, detuneB: 24, octavesB: 2, levelA: 0.25, levelB: 0.25, cutoff: 7100,
        a: 0.002, d: 0.8, s: 0.0, r: 0.6, dlyAmt: 0.3, dlyTime: 0.35, width: 0.4, reverbMix: 0.35, ...WHEEL(0.3), ...MAC1('lvlRing', 0.4), master: 1.68 } },
    /* the musette: TWO free reeds per note, the second one 14 ct sharp (they beat at ~3.5 Hz at A4,
       twice as fast an octave up, like the real tuning). A reed chops the air: a NARROW PULSE, not a
       saw. Each note speaks 8 ct flat, a breath of air, the filter follows the keyboard; no tremolo, no
       chorus, no vibrato (ear session 2026-11-26: chosen over three reeds, the full register and the
       single reed; the 2026-10-31 one was saw + pulse ×3 with a 5.5 Hz bellows tremolo) */
    { name: 'Accordion', tags: ['analog', 'warm', 'chords', 'world'], use: 'chord',
      play: 'C2–C6 chords and melodies; the two reeds beat. Wheel: opens the filter · M1: a wider reed.',
      data: { waveA: 'square', waveB: 'square', pulseWidth: 0.2, detuneA: 0, detuneB: 14, levelA: 0.5, levelB: 0.5,
        noise: 0.015, noiseColor: 0.5, cutoff: 4200, reso: 1, keytrack: 0.4, pitchEnvAmt: -8, pitchEnvDec: 0.05,
        a: 0.045, d: 0.1, s: 1, r: 0.09, envCurve: 0.3, width: 0.25, reverbMix: 0.1, ...WHEEL(0.3), ...MAC1('pw', 0.3), master: 0.6 } },
    /* the bandoneon's octave register: two reeds an OCTAVE apart (16' + 8'), almost in tune (3 ct: no
       musette beating), a narrower pulse, a darker filter with a little drive in front of it and a
       faster attack — dry and serious where the Accordion is sweet */
    { name: 'Bandoneon', tags: ['analog', 'dark', 'deep', 'chords', 'world'], use: 'chord',
      play: 'C3–C6 melodies and short chords: tango. Wheel: opens the filter · M1: pushes the reeds (drive).',
      data: { waveA: 'square', waveB: 'square', pulseWidth: 0.16, octA: -1, detuneA: 0, detuneB: 3, levelA: 0.55, levelB: 0.45,
        noise: 0.015, noiseColor: 0.5, cutoff: 3000, reso: 2, keytrack: 0.4, filterDrive: 0.15, pitchEnvAmt: -8, pitchEnvDec: 0.05,
        a: 0.035, d: 0.1, s: 1, r: 0.08, envCurve: 0.3, width: 0.2, reverbMix: 0.15, ...WHEEL(0.3), ...MAC1('drive', 0.5), master: 0.6 } },
    /* a 1-shot wave sequence: starts on the bright frame and settles on the soft one —
       «attack sample + synth body», the D-50 trick */
    { name: 'Digital Keys', tags: ['wavetable', 'digital', 'bright', 'chords', 'classic'], use: 'chord',
      play: 'C2–C6 chords; each note starts bright and settles. Wheel: opens the filter · M1: the body frame.',
      data: { waveA: 'wavetable', levelA: 1, levelB: 0, wtSet: 'analog', wtPos: 1, wsOn: 'on', wsMode: '1shot', wsPat: '7 5 1', wsDiv: '1/16', wsXf: 1,
        cutoff: 3500, reso: 1.5, a: 0.003, d: 0.5, s: 0.55, r: 0.3, dlyAmt: 0.2, dlyTime: 0.3, width: 0.3, reverbMix: 0.2, ...WHEEL(0.3), ...MAC1('wt', 0.5), master: 1.17 } },
    /* the e-piano of the lo-fi beat: a Rhodes (two FM pairs, velocity on the modulators, the bark fading up the
       keyboard) sampled at 10 bits and 17 kHz — the grain grows as each chord fades — on a worn tape (wow, a little
       saturation), dark, in a small plate */
    { name: 'Lo-Fi Keys', tags: ['fm', 'warm', 'dark', 'dirty', 'soft', 'chords'], use: 'chord',
      play: 'C2–C5 chords, soft: a sampled e-piano on a worn tape. Wheel: opens the filter · M1: fewer bits.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '1',
        fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 1, fm4L2: 0.3, fm4D2: 0.8, fm4R3: 1, fm4L3: 0.35, fm4D3: 4, fm4R4: 7, fm4L4: 0.08, fm4D4: 0.08,
        fm4V2: 0.6, fm4V4: 0.7, fm4K2: -0.4, fm4Kt: 0.3, fm4Det3: 4, cutoff: 2400, reso: 0.5, keytrack: 0.3, envCurve: 0.6, a: 0.003, d: 2, s: 0.1, r: 0.45,
        crushBits: 0.4, crushRate: 0.17, tapeSat: 0.25, tapeWow: 0.35, chAmt: 0.15, chSpd: 0.4, width: 0.25,
        reverbType: 'plate', reverbMix: 0.25, reverbSize: 1.4, reverbDamp: 0.5, ...WHEEL(0.3), ...MAC1('bits', 0.4), master: 1 } },
  ] },

  /* ---------- Plucks & Bells ---------- */
  { cat: 'Plucks & Bells', presets: [
    /* each note is born with its own color and place (the same roll per voice) and the pulse width of
       the Steps lane 4 at that moment; the Mod env (RC curve) does the pluck of the filter */
    { name: 'Synth Pluck', tags: ['analog', 'short', 'random', 'trance'], use: 'chord',
      play: 'C3–C6, arpeggios and chords; every note a little different. Wheel: opens the filter · M1: resonance.',
      data: { waveA: 'square', waveB: 'sawtooth', pulseWidth: 0.35, levelA: 0.6, levelB: 0.4, cutoff: 600, reso: 6, filterEnvAmt: 1500, envCurve: 0.7,
        envmMode: 'normal', envmA: 0.002, envmD: 0.25, envmS: 0, envmR: 0.2, envmCurve: 0.7,
        mx1src: 'rnd', mx1dst: 'cutoff', mx1amt: 0.3, mx2src: 'rnd', mx2dst: 'pan', mx2amt: 0.7, mx3src: 'envm', mx3dst: 'cutoff', mx3amt: 0.45, mx4src: 'st4n', mx4dst: 'pw', mx4amt: 0.3,
        a: 0.002, d: 0.2, s: 0, r: 0.15, dlyAmt: 0.3, dlySync: '1/8.', width: 0.3, reverbMix: 0.2, ...WHEEL(0.4), ...MAC1('reso', 0.4), master: 1.15 } },
    /* String wave (Karplus-Strong): the envelope is a gate, the string dies on its own; the release is the hand muting it */
    /* plucked over the soundhole (25 %), each string doubled 2 ct apart (the two polarisations beating) and the BODY's thump: oscillator B
       as two FIXED sines (FM4 additive, 105 Hz the air and 200 Hz the top plate) that die in 150 ms on every pluck (2026-11-26; it was the bare string) */
    { name: 'Nylon Guitar', tags: ['string', 'warm', 'soft', 'chords', 'classic'], use: 'chord',
      play: 'C2–C5, arpeggios and chords; velocity is the pluck; releasing mutes the string. Plucked over the soundhole: round and full.',
      data: { waveA: 'string', levelA: 0.8, levelB: 0.18, strBright: 0.36, strDecay: 3.5, strPos: 0.25, cutoff: 12000, reso: 0.7, a: 0, d: 0.05, s: 1,
        r: 0.5, reverbMix: 0.25, width: 0.3, uniVoices: '2', uniDetune: 2, reverbSize: 2.2, waveB: 'fm4', detuneB: 0, fm4Alg: '7', fm4R1: 1, fm4L1: 1,
        fm4D1: 0.15, fm4Fix1: 'on', fm4Hz1: 105, fm4R2: 1, fm4L2: 0.6, fm4D2: 0.1, fm4Fix2: 'on', fm4Hz2: 200, fm4L3: 0, fm4L4: 0, fm4V1: 0.5,
        fm4V2: 0.5, master: 1.22 } },
    /* the same string played with the NAIL, closer to the bridge (13 %), brighter, a hair of stiffness and a longer ring: drier and more
       real than the Nylon Guitar, which is the full, round one (ear session 2026-11-26: Sergio kept both) */
    { name: 'Spanish Guitar', tags: ['string', 'bright', 'chords', 'world', 'classic'], use: 'chord',
      play: 'C2–C5, melodies over arpeggios, rasgueos; velocity is the nail; releasing mutes the string. Wheel: opens the filter.',
      data: { waveA: 'string', levelA: 0.8, levelB: 0, strBright: 0.45, strDecay: 3, strPos: 0.13, cutoff: 12000, reso: 0.7, a: 0, d: 0.05, s: 1,
        r: 0.35, reverbMix: 0.2, width: 0.3, strStiff: 0.02, ...WHEEL(0.3), master: 1.53 } },
    { name: 'Twelve-String', tags: ['string', 'bright', 'wide', 'chords', 'classic'], use: 'chord',
      play: 'C2–C5, strummed chords: every string doubled an octave up.',
      data: { waveA: 'string', levelA: 0.8, levelB: 0, strBright: 0.7, strDecay: 4, strPos: 0.1, uniVoices: '2', uniDetune: 6, octavesA: 2,
        cutoff: 12000, reso: 0.7, a: 0, d: 0.05, s: 1, r: 0.5, reverbMix: 0.2, width: 0.5, master: 1.89 } },
    { name: 'Harp', tags: ['string', 'soft', 'long', 'chords', 'orchestral'], use: 'chord',
      play: 'C2–C6, glissandi and arpeggios; the strings ring on after the key.',
      data: { waveA: 'string', levelA: 0.8, levelB: 0, strBright: 0.55, strDecay: 5, strPos: 0.3,
        cutoff: 12000, reso: 0.7, a: 0, d: 0.05, s: 1, r: 2.5, reverbMix: 0.35, width: 0.4, master: 1.41 } },
    { name: 'Koto', tags: ['string', 'bright', 'short', 'world'], use: 'note', root: 60,
      play: 'C3–C6, single notes plucked near the bridge, with a short echo.',
      data: { waveA: 'string', levelA: 0.8, levelB: 0, strBright: 0.6, strDecay: 2, strPos: 0.06,
        cutoff: 12000, reso: 0.7, a: 0, d: 0.05, s: 1, r: 0.6, dlyAmt: 0.2, dlyTime: 0.3, reverbMix: 0.2, width: 0.3, master: 2.54 } },
    /* the jawari: a string plucked right at the bridge, bright and long, through an ASYMMETRIC drive — the buzz is loud while the
       string swings wide and clears as it dies, like the flat bridge — and the string resonator for the sympathetic strings */
    { name: 'Sitar', tags: ['string', 'bright', 'metallic', 'dirty', 'world', 'resonator'], use: 'note', root: 62,
      play: 'C3–C5, single notes and slow lines over a drone. Wheel: opens the filter · M1: more buzz (drive).',
      data: { waveA: 'string', levelA: 0.8, levelB: 0, strBright: 0.85, strDecay: 4, strPos: 0.04, strStiff: 0.05, filterDrive: 0.5, driveAsym: 0.5,
        driveChar: 'soft', cutoff: 7000, reso: 0, resAmt: 0.25, resMat: 0, resDecay: 0.8, resBright: 0.7, pitchEnvAmt: 20, pitchEnvDec: 0.1, a: 0,
        d: 0.05, s: 1, r: 1.5, width: 0.3, reverbMix: 0.2, ...WHEEL(0.3), ...MAC1('drive', 0.4), master: 2.26 } },
    /* a clamped tine, additive: the fundamental (1.3 s), an inharmonic overtone at 5.9× that dies in 70 ms (the «tink»), a
       touch of the octave and a 20 ms click at 11.5×; velocity on the overtone and the click, a 40 ct thump */
    { name: 'Kalimba', tags: ['fm', 'soft', 'short', 'world'], use: 'note', root: 62,
      play: 'C4–C6, single notes and thirds: the thumb piano. Velocity is the thumb. Wheel: opens the filter.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '7', fm4R1: 1, fm4L1: 1, fm4D1: 1.3, fm4R2: 5.9, fm4L2: 0.3, fm4D2: 0.07, fm4R3: 2,
        fm4L3: 0.08, fm4D3: 0.4, fm4R4: 11.5, fm4L4: 0.1, fm4D4: 0.02, fm4V2: 0.6, fm4V4: 0.8, pitchEnvAmt: 40, pitchEnvDec: 0.01, cutoff: 7000,
        reso: 0, envCurve: 1, a: 0, d: 1.5, s: 0, r: 0.5, width: 0.3, reverbMix: 0.2, ...WHEEL(0.3), master: 3.28 } },
    /* a steel bar, additive like the marimba: partials 1 · 2.76 · 5.40 · 8.93 (the free bar's modes)
       with decays from 2.5 s down to 0.3, velocity on the upper two, and the bar resonator for the
       shimmer of the tail. The old 2-op FM with ratio 7 could not place those partials (ear session 2026-10-31) */
    { name: 'Glockenspiel', tags: ['fm', 'glassy', 'bright', 'short', 'orchestral', 'resonator'], use: 'note', root: 72,
      play: 'C5–C7, single notes; velocity is the mallet. M1: material (towards a string) · wheel: opens the filter.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '7',
        fm4R1: 1, fm4L1: 1, fm4D1: 2.5, fm4R2: 2.76, fm4L2: 0.5, fm4D2: 1.2, fm4R3: 5.4, fm4L3: 0.3, fm4D3: 0.6, fm4R4: 8.93, fm4L4: 0.15, fm4D4: 0.3,
        fm4V3: 0.6, fm4V4: 0.8, resAmt: 0.3, resMat: 1, resDecay: 0.7, resBright: 0.6, cutoff: 12000, envCurve: 1, a: 0, d: 2.5, s: 0, r: 1,
        width: 0.4, reverbMix: 0.3, ...WHEEL(0.3), ...MAC1('resMat', -0.5), master: 2.6 } },
    /* pairs: the √2 clang (2→1) lives only in the strike (600 ms) and the hum (carrier 3 at 0.5×) stays
       for seconds with a tube partial at 2.76 on it; the bar resonator makes the tail shimmer. The old
       2-op one kept its index at 5 forever: a clang that never became a bell (ear session 2026-10-31) */
    { name: 'Tubular Bells', tags: ['fm', 'metallic', 'long', 'orchestral', 'classic', 'resonator'], use: 'note', root: 60,
      play: 'C3–C5, one note at a time, let it ring. M1: material (towards a string) · wheel: opens the filter.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '1',
        fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 1.41, fm4L2: 0.6, fm4D2: 0.6, fm4R3: 0.5, fm4L3: 0.5, fm4D3: 4, fm4R4: 2.76, fm4L4: 0.12, fm4D4: 1.5,
        fm4V2: 0.6, resAmt: 0.4, resMat: 1, resDecay: 0.85, resBright: 0.5, cutoff: 9000, envCurve: 0.8, a: 0.002, d: 5, s: 0, r: 2,
        width: 0.45, reverbMix: 0.4, reverbSize: 3.2, ...WHEEL(0.3), ...MAC1('resMat', -0.5), master: 2.06 } },
    /* pairs: a sparkle ping (2→1, ratio 3.5, 600 ms, with velocity) over a long fundamental, and a pure
       fourth partial (carrier 3 at 4×) with a tiny 11× tick on it; the old three parallel modulators
       were a dense, harsh cluster (ear session 2026-10-31) */
    { name: 'Crystal Bell', tags: ['fm', 'glassy', 'digital', 'long'], use: 'note', root: 72,
      play: 'C4–C7, single notes and slow arpeggios; velocity is the sparkle. Wheel: opens the filter.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '1',
        fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 3.5, fm4L2: 0.35, fm4D2: 0.6, fm4R3: 4.0, fm4L3: 0.35, fm4D3: 2.5, fm4R4: 11, fm4L4: 0.08, fm4D4: 0.08,
        fm4V2: 0.6, fm4V4: 0.9, cutoff: 14000, envCurve: 0.9, a: 0.001, d: 3.2, s: 0, r: 1.6, dlyAmt: 0.2, dlySync: '1/4.', width: 0.5, reverbMix: 0.35, reverbSize: 2.8, ...WHEEL(0.3), master: 1.14 } },
    /* a plate, not a string: FM4 in additive mode with four INHARMONIC partials (a sub at 0.5×, then
       1 · 1.52 · 2.37, each dying over 3-4 s) and the bloom of a real gong — the filter is closed at
       the strike and opens over a second (own filter env), so the brightness ARRIVES after the hit;
       feedback on op 4 for the air, a 6 s plate. Ear session 2026-10-31: the old 2-op FM «gong» rang
       like a struck wire; the first additive plate was «a small gong»; the sub partial and the
       longer decays made it big */
    { name: 'Gong', tags: ['fm', 'metallic', 'long', 'dark', 'world'], use: 'note', root: 48,
      play: 'C1–C3, one note; the strike blooms over a second and dies for ten. Wheel: opens the filter.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '7', fmFb: 0.3,
        fm4R1: 0.5, fm4L1: 0.7, fm4D1: 4, fm4R2: 1, fm4L2: 1, fm4D2: 4, fm4R3: 1.52, fm4L3: 0.6, fm4D3: 4, fm4R4: 2.37, fm4L4: 0.45, fm4D4: 3,
        cutoff: 400, reso: 1, fenvMode: 'own', filterEnvAmt: 4500, fa: 1.0, fd: 3.5, fs: 0.3, fr: 3,
        envCurve: 0.8, a: 0.02, d: 8, s: 0, r: 4, width: 0.6, reverbType: 'plate', reverbMix: 0.45, reverbSize: 6, reverbDamp: 0.3, ...WHEEL(0.3), master: 1.53 } },
    /* the Trinidad pan (DX7 ROM1A «STEEL DRUM», Juno-106 «Steel Drums»): a note whose octave is tuned into the same
       dent — carrier 1 at 1× and carrier 3 at 2×, each pair's modulator alive only in the strike — and the pan's own
       metal: op 4 FIXED at 1870 Hz, so the clank of the strike is the pan's, not the note's; a 40 ct dip at the
       strike (chosen by ear over the blip up, 2026-11-07), shorter up the keyboard (Key time) */
    { name: 'Steel Drum', tags: ['fm', 'metallic', 'bright', 'short', 'world', 'classic'], use: 'note', root: 60,
      play: 'C3–C6, single notes and fast rolls: the pan. Velocity is the mallet. Wheel: opens the filter.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '1',
        fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 1, fm4L2: 0.5, fm4D2: 0.22, fm4R3: 2, fm4L3: 0.5, fm4D3: 1.5, fm4R4: 1, fm4L4: 0.3, fm4D4: 0.06,
        fm4Fix4: 'on', fm4Hz4: 1870, fm4V2: 0.6, fm4V4: 0.8, fm4Kt: 0.3, pitchEnvAmt: -40, pitchEnvDec: 0.03,
        cutoff: 9000, envCurve: 0.9, a: 0, d: 1.8, s: 0, r: 0.6, width: 0.35, reverbType: 'plate', reverbMix: 0.3, reverbSize: 2, ...WHEEL(0.3), master: 1.53 } },
    /* a hammered note, additive: partials 1 · 2 · 3 · 4 in tune, and the octave BLOOMS — it arrives 30 ms after the strike, the twelfth 20 ms
       (the shell hands the energy up) — decays 0.9 → 0.3 s, velocity on the upper three. Thinner and more real than the Steel Drum, which is
       the fat FM one (ear session 2026-11-26: Sergio kept both) */
    { name: 'Steelpan', tags: ['fm', 'metallic', 'short', 'world'], use: 'note', root: 60,
      play: 'C4–C6, melodies, thirds and rolls. Velocity is the stick. Wheel: opens the filter.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '7', fm4R1: 1, fm4L1: 1, fm4D1: 0.9, fm4R2: 2, fm4L2: 0.7, fm4A2: 0.03, fm4D2: 0.7, fm4R3: 3,
        fm4L3: 0.25, fm4A3: 0.02, fm4D3: 0.4, fm4R4: 4.02, fm4L4: 0.2, fm4D4: 0.3, fm4V2: 0.5, fm4V3: 0.7, fm4V4: 0.8, fm4Kt: 0.3, pitchEnvAmt: -15,
        pitchEnvDec: 0.04, cutoff: 9000, reso: 0, envCurve: 1, a: 0, d: 1.6, s: 0, r: 0.6, width: 0.35, reverbType: 'plate', reverbMix: 0.3,
        reverbSize: 2, ...WHEEL(0.3), master: 2.86 } },
    /* a tuned note field: partials 1 · 2 · 3 (the octave and the twelfth, hammered in tune), the upper two 4 and 5 ct off so that
       they beat, decays 2.5 → 1.2 s, a soft hand (3 ms attack, a 120 ms strike partial), a sine an octave below for the
       vessel's air and the resonator for the shell. The Steel Drum is the bright FM one; this one is round */
    { name: 'Handpan', tags: ['fm', 'metallic', 'soft', 'long', 'world', 'resonator'], use: 'note', root: 62,
      play: 'C3–C5, slow patterns with both hands; let the notes ring into each other. Wheel: opens the filter.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0.12, fm4Alg: '7', fm4R1: 1, fm4L1: 1, fm4D1: 2.5, fm4R2: 2, fm4L2: 0.6, fm4D2: 1.8, fm4R3: 3,
        fm4L3: 0.35, fm4D3: 1.2, fm4R4: 5.1, fm4L4: 0.1, fm4D4: 0.12, fm4V2: 0.4, fm4V3: 0.6, fm4V4: 0.9, pitchEnvAmt: 25, pitchEnvDec: 0.015,
        cutoff: 5000, reso: 0, keytrack: 0.3, envCurve: 1, a: 0.003, d: 3, s: 0, r: 1.2, width: 0.4, reverbType: 'plate', reverbMix: 0.3,
        reverbSize: 2.5, fm4Det2: 4, fm4Det3: -5, waveB: 'sine', octB: -1, detuneB: 0, resAmt: 0.2, resMat: 0.2, resDecay: 0.7, ...WHEEL(0.3),
        master: 2.51 } },
  ] },

  /* ---------- Pads: slow, for chords ---------- */
  { cat: 'Pads', presets: [
    /* S&H→pitch: each note is born ±14 ct off, like an analog poly whose oscillators never quite agree */
    { name: 'Warm Pad', tags: ['analog', 'warm', 'slow', 'chords', 'classic'], use: 'chord',
      play: 'C2–C5 chords, held. Wheel: opens the filter · M2: more of the upper saw.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -10, detuneB: 14, octavesB: 2, levelA: 0.5, levelB: 0.5,
        cutoff: 1180, reso: 2, cutLfoLvl: 800, cutLfoSpd: 0.2, mx1src: 'rnd', mx1dst: 'pitch', mx1amt: 0.012, a: 0.8, d: 0.5, s: 0.8, r: 2.0,
        dlyAmt: 0.3, dlyTime: 0.5, width: 0.6, reverbMix: 0.32, reverbSize: 2.6, ...WHEEL(0.4), ...MAC2('lvlB', 0.4), master: 1.01 } },
    { name: 'Glass Pad', tags: ['glassy', 'soft', 'slow', 'chords'], use: 'chord',
      play: 'C3–C6 open chords. Wheel: opens the filter · M1: more ring (glassier).',
      data: { waveA: 'sine', waveB: 'sine', ring: 0.3, detuneB: 12, octavesB: 2, levelA: 0.35, levelB: 0.35, cutoff: 5020,
        a: 0.5, d: 0.6, s: 0.7, r: 1.5, width: 0.5, reverbMix: 0.4, reverbSize: 3.2, ...WHEEL(0.3), ...MAC1('lvlRing', 0.5), master: 1.3 } },
    { name: 'Cathedral Pad', tags: ['warm', 'deep', 'slow', 'chords', 'cinematic'], use: 'chord',
      play: 'C2–C4 low chords in a long room. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'triangle', detuneA: -6, detuneB: 8, octavesB: 2, levelA: 0.55, levelB: 0.45,
        cutoff: 1600, reso: 1, filterSlope: '24', chMode: 'ensemble', chAmt: 0.5, chSpd: 0.5, drift: 3, a: 0.7, d: 0.6, s: 0.85, r: 2.2, width: 0.6,
        reverbMix: 0.42, reverbSize: 3.6, reverbDamp: 0.6, reverbPre: 0.04, ...WHEEL(0.3), master: 0.91 } },
    /* the formant table with env→morph: each note sweeps through the vowels as it swells */
    { name: 'Vowel Choir', tags: ['wavetable', 'vocal', 'slow', 'chords'], use: 'chord',
      play: 'C3–C5 chords; the vowels open with each note. Wheel: opens the filter · M1: the vowel frame.',
      data: { waveA: 'wavetable', waveB: 'wavetable', detuneA: -5, detuneB: 7, levelA: 0.5, levelB: 0.5, wtSet: 'formant', wtPos: 0.2,
        mx1src: 'env', mx1dst: 'wt', mx1amt: 0.5, cutoff: 4000, a: 0.8, d: 0.6, s: 0.8, r: 2.0, chMode: 'ensemble', chAmt: 0.5, chSpd: 0.5,
        width: 0.6, reverbMix: 0.35, reverbSize: 3, ...WHEEL(0.3), ...MAC1('wt', 0.5), master: 1.5 } },
    /* a table per oscillator: A sweeps the vowels with the envelope while B, an octave up on the bell table, drifts on its own LFO */
    { name: 'Twin Tables', tags: ['wavetable', 'digital', 'evolving', 'slow', 'chords'], use: 'chord',
      play: 'C3–C5 chords, held: the vowels open while the bell on top drifts by itself. Wheel: opens the filter · M1: the bell\'s frame.',
      data: { waveA: 'wavetable', waveB: 'wavetable', octB: 1, detuneA: -4, detuneB: 5, levelA: 0.6, levelB: 0.3, wtSet: 'formant', wtPos: 0.15,
        wtSetB: 'metallic', wtPosB: 0.4, mx1src: 'env', mx1dst: 'wt', mx1amt: 0.5, mx2src: 'lfoCut', mx2dst: 'wtB', mx2amt: 0.35,
        cutLfoSpd: 0.13, lfoPhase: 'voice', cutoff: 5000, a: 0.7, d: 0.6, s: 0.8, r: 2.0, chMode: 'ensemble', chAmt: 0.4, chSpd: 0.5,
        width: 0.6, reverbMix: 0.33, reverbSize: 3, ...WHEEL(0.3), ...MAC1('wtB', 0.5), master: 1.41 } },
    /* ONE slow drift LFO per voice moving the filter, the pan and ±14 ct at once: the chord breathes voice by voice */
    { name: 'Breathing Pad', tags: ['analog', 'evolving', 'slow', 'chords', 'ambient'], use: 'chord',
      play: 'C2–C5, hold a chord and wait: each note wanders on its own. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'triangle', detuneA: -6, detuneB: 8, levelA: 0.5, levelB: 0.5, cutoff: 1200, reso: 2,
        cutLfoShape: 'drift', cutLfoSpd: 0.08, lfoPhase: 'voice', mx1src: 'lfoCut', mx1dst: 'cutoff', mx1amt: 0.35, mx2src: 'lfoCut', mx2dst: 'pan', mx2amt: 0.6,
        mx3src: 'lfoCut', mx3dst: 'pitch', mx3amt: 0.012, resLfoLvl: 4, resLfoSpd: 0.1, a: 0.8, d: 0.5, s: 0.85, r: 2.0,
        width: 0.5, chMode: 'ensemble', chAmt: 0.4, chSpd: 0.4, reverbMix: 0.35, reverbSize: 3, ...WHEEL(0.3), master: 0.88 } },
    { name: 'Supersaw Pad', tags: ['analog', 'wide', 'bright', 'chords', 'trance'], use: 'chord',
      play: 'C2–C5 wide chords. Wheel: opens the filter.',
      data: { waveA: 'supersaw', waveB: 'supersaw', spread: 0.7, detuneB: 6, levelA: 0.5, levelB: 0.5, cutoff: 1260, reso: 1.5,
        a: 0.6, d: 0.5, s: 0.85, r: 1.8, width: 0.7, reverbMix: 0.35, reverbSize: 3, ...WHEEL(0.4), master: 0.8 } },
    /* notch filter (LP + HP in parallel, an exact zero at the cutoff) swept by the LFO: a single-notch phaser */
    { name: 'Phaser Pad', tags: ['analog', 'evolving', 'slow', 'chords', 'synthwave'], use: 'chord',
      play: 'C2–C5 chords; the notch sweeps through them. Wheel: moves the notch · M1: narrower notch.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -7, detuneB: 9, levelA: 0.5, levelB: 0.5, cutoff: 1100, reso: 4, filterType: 'notch',
        cutLfoLvl: 700, cutLfoSpd: 0.25, a: 0.5, d: 0.5, s: 0.8, r: 1.2, width: 0.45, reverbMix: 0.25, ...WHEEL(0.3), ...MAC1('reso', 0.5), master: 0.93 } },
    /* looping wave sequence: a HELD chord is a timbral groove at the BPM; each voice offsets its phrase */
    { name: 'Wave Sequence Pad', tags: ['wavetable', 'digital', 'rhythmic', 'chords', 'classic'], use: 'chord',
      play: 'C3–C5, hold a chord: the timbre steps through the table in sixteenths. Wheel: opens the filter.',
      data: { waveA: 'wavetable', waveB: 'wavetable', detuneA: -5, detuneB: 7, levelA: 0.5, levelB: 0.5, wtSet: 'metallic', wtPos: 0,
        wsOn: 'on', wsPat: '0 . 7 . 3 5 7 2', wsDiv: '1/16', wsXf: 0.3, cutoff: 5000, reso: 1, a: 0.15, d: 0.4, s: 0.85, r: 1.5,
        dlySync: '1/8', dlyAmt: 0.25, width: 0.5, reverbMix: 0.3, reverbSize: 2.6, ...WHEEL(0.3), master: 1.05 } },
    /* its own slow filter envelope (1.8 s up, 1 s down to 85 %): the Jupiter sweep on every chord */
    { name: 'Dawn Pad', tags: ['analog', 'bright', 'evolving', 'chords', 'cinematic'], use: 'chord',
      play: 'C2–C5 chords: each one opens over two seconds. Wheel: opens the filter.',
      data: { waveA: 'supersaw', spread: 0.5, waveB: 'sawtooth', detuneB: -7, octavesB: 2, levelA: 0.65, levelB: 0.35, cutoff: 500, reso: 1.5,
        fenvMode: 'own', filterEnvAmt: 3500, fa: 1.8, fd: 1, fs: 0.85, fr: 2, a: 1.2, d: 0.5, s: 0.85, r: 2.5, chAmt: 0.5, chSpd: 0.4,
        width: 0.7, reverbMix: 0.4, reverbSize: 3.5, ...WHEEL(0.3), master: 0.76 } },
    /* vector synthesis: a per-voice triangle LFO lowers A (saw) while it raises B (sine an octave up) */
    { name: 'Vector Pad', tags: ['analog', 'evolving', 'slow', 'chords'], use: 'chord',
      play: 'C2–C5, hold a chord: it crossfades between the saw and the sine, voice by voice. Wheel: opens the filter · M1: more sine.',
      data: { waveA: 'sawtooth', waveB: 'sine', octB: 1, detuneB: 7, levelA: 0.5, levelB: 0.5, cutoff: 4000, reso: 1, a: 0.3, d: 1, s: 0.8, r: 1.2,
        cutLfoShape: 'triangle', cutLfoSpd: 0.25, lfoPhase: 'voice', mx1src: 'lfoCut', mx1dst: 'lvlA', mx1amt: -0.5, mx2src: 'lfoCut', mx2dst: 'lvlB', mx2amt: 0.5,
        reverbMix: 0.3, width: 0.5, ...WHEEL(0.3), ...MAC1('lvlB', 0.5), master: 0.65 } },
    /* the old jet, now in tempo: the flanger's LFO (triangle, two bars) lands on the bar line; high feedback */
    { name: 'Jet Pad', tags: ['analog', 'evolving', 'slow', 'chords', 'classic'], use: 'chord',
      play: 'Hold chords (C2–C5): the jet climbs and falls once every two bars. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -6, detuneB: 6, levelA: 0.5, levelB: 0.5, cutoff: 2400, reso: 1.5, a: 0.4, d: 0.6, s: 0.85, r: 1.4,
        flAmt: 0.7, flSync: '2 bars', flShape: 'triangle', flFb: 0.75, flDelay: 0.004, bpm: 100, width: 0.5, reverbMix: 0.3, reverbSize: 2.5, ...WHEEL(0.3), master: 0.47 } },
  ] },

  /* ---------- Cinescape: sounds at the scale of the landscape (times ×10, octave per oscillator) ---------- */
  { cat: 'Cinescape', presets: [
    /* 12 s attack, 25 s release, its own filter env even slower (8 s) and a cutoff drift at 0.02 Hz:
       hold a chord and wait, it comes in from nothing */
    { name: 'Glacier Pad', tags: ['slow', 'long', 'evolving', 'chords', 'cinematic'], use: 'chord',
      play: 'C2–C4, hold a chord for 15 seconds: it arrives from nothing and takes half a minute to leave. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -7, detuneB: 9, octB: -1, levelA: 0.55, levelB: 0.45, uniVoices: '3', uniDetune: 10, drift: 4,
        cutoff: 700, reso: 1.2, filterSlope: '24', fenvMode: 'own', filterEnvAmt: 900, fa: 8, fd: 6, fs: 0.5, fr: 20,
        cutLfoShape: 'drift', cutLfoLvl: 250, cutLfoSpd: 0.02, a: 12, d: 4, s: 1, r: 25, envCurve: 0.4, width: 0.6, chMode: 'ensemble', chAmt: 0.35, chSpd: 0.25,
        reverbType: 'plate', reverbMix: 0.5, reverbSize: 14, reverbDamp: 0.4, reverbPre: 0.06, ...WHEEL(0.3), master: 0.79 } },
    /* A two octaves down (C3 → 32 Hz), B a sine one down; mono with a 3 s glide: the new note SLIDES */
    { name: 'Basement Drone', tags: ['deep', 'dark', 'drone', 'mono', 'cinematic'], use: 'note', root: 36,
      play: 'C2–C4, one note; the next one slides down to it over three seconds. Wheel: opens the filter · M1: drive.',
      data: { waveA: 'sawtooth', octA: -2, waveB: 'sine', octB: -1, levelA: 0.6, levelB: 0.4, drift: 6,
        cutoff: 420, reso: 3, filterSlope: '24', filterDrive: 0.15, cutLfoShape: 'drift', cutLfoLvl: 200, cutLfoSpd: 0.03,
        mode: 'mono', glide: 3, a: 4, d: 2, s: 1, r: 12, envCurve: 0.3, width: 0, dist: 0.2,
        reverbType: 'plate', reverbMix: 0.35, reverbSize: 9, reverbDamp: 0.6, ...WHEEL(0.4), ...MAC1('drive', 0.7), master: 1.44 } },
    /* per-voice Drift to the cutoff and the pan at 0.04 Hz, a per-voice vibrato with a 4 s fade:
       four notes, four winds, each one opens, closes and strolls across the stereo field at its own pace */
    { name: 'Four Winds', tags: ['evolving', 'slow', 'wide', 'chords', 'ambient'], use: 'chord',
      play: 'C2–C4 chords, hold them a minute. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -6, detuneB: 8, octB: -1, levelA: 0.55, levelB: 0.45, uniVoices: '2', uniDetune: 8,
        cutoff: 750, reso: 1.5, filterSlope: '24', mx1src: 'drift', mx1dst: 'cutoff', mx1amt: 0.4, mx2src: 'drift', mx2dst: 'pan', mx2amt: 0.8, mxDriftSpd: 0.04,
        lfoPhase: 'voice', freqLfoLvl: 5, freqLfoSpd: 0.15, lfoFade: 4, a: 6, d: 3, s: 1, r: 15, envCurve: 0.4, width: 0.3, chMode: 'ensemble', chAmt: 0.3, chSpd: 0.3,
        reverbType: 'plate', reverbMix: 0.45, reverbSize: 12, reverbDamp: 0.4, reverbPre: 0.05, ...WHEEL(0.3), master: 0.76 } },
    /* shimmer: the tail re-enters the plate an octave up on every pass and turns into a rising choir;
       play a low note, release it and hear it rise on its own (❄ Freeze holds it there) */
    { name: 'Shimmer Choir', tags: ['long', 'evolving', 'airy', 'ambient', 'cinematic'], use: 'chord',
      play: 'C2–C4, play a chord and let go: the tail climbs on its own. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'triangle', detuneA: -5, detuneB: 7, octB: -1, levelA: 0.6, levelB: 0.4, cutoff: 1200, reso: 1, filterSlope: '24', drift: 3,
        a: 1.5, d: 2, s: 0.9, r: 6, envCurve: 0.3, width: 0.5, chMode: 'ensemble', chAmt: 0.3, chSpd: 0.3,
        reverbType: 'plate', reverbMix: 0.55, reverbSize: 8, reverbDamp: 0.3, reverbPre: 0.03, shimAmt: 0.7, shimInt: '+12', ...WHEEL(0.3), master: 0.92 } },
    /* performance sources: the wheel opens the filter two octaves, pressure adds resonance and the
       expression pedal turns it down — at rest it is a dark, still pad */
    { name: 'Expressive Pad', tags: ['expressive', 'dark', 'slow', 'chords', 'cinematic'], use: 'chord',
      play: 'C2–C4 chords and PLAY them: wheel opens two octaves, aftertouch adds resonance, the pedal (CC11) fades it out.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -6, detuneB: 8, octB: -1, levelA: 0.55, levelB: 0.45, cutoff: 450, reso: 1.5, filterSlope: '24', lfoPhase: 'voice',
        mx1src: 'wheel', mx1dst: 'cutoff', mx1amt: 0.5, mx2src: 'at', mx2dst: 'reso', mx2amt: 0.6, mx3src: 'expr', mx3dst: 'amp', mx3amt: -0.8,
        mx4src: 'drift', mx4dst: 'pan', mx4amt: 0.5, mxDriftSpd: 0.05,
        a: 2, d: 2, s: 1, r: 8, envCurve: 0.3, width: 0.4, chMode: 'ensemble', chAmt: 0.3, chSpd: 0.3,
        reverbType: 'plate', reverbMix: 0.4, reverbSize: 8, reverbDamp: 0.3, master: 0.88 } },
    /* tape on the master: soft saturation that glues and wow that makes the pitch of everything wander */
    { name: 'Nostalgia Tape', tags: ['warm', 'dirty', 'slow', 'chords', 'ambient'], use: 'chord',
      play: 'C2–C4 chords; the whole mix goes through a worn tape. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'triangle', detuneA: -5, detuneB: 7, octB: -1, levelA: 0.6, levelB: 0.4, cutoff: 900, reso: 1, filterSlope: '24', lfoPhase: 'voice', drift: 3,
        mx1src: 'drift', mx1dst: 'pan', mx1amt: 0.5, mxDriftSpd: 0.05, a: 1.2, d: 2, s: 0.9, r: 6, envCurve: 0.3, width: 0.5, chMode: 'ensemble', chAmt: 0.25, chSpd: 0.3,
        reverbType: 'plate', reverbMix: 0.4, reverbSize: 6, reverbDamp: 0.4, reverbPre: 0.03, tapeSat: 0.5, tapeWow: 0.5, ...WHEEL(0.3), master: 1.02 } },
    /* a modal resonator excited by noise: six bowl modes tuned to the note, high Q — it takes a while to sing */
    { name: 'Singing Bowl', tags: ['resonator', 'metallic', 'slow', 'drone', 'world'], use: 'chord',
      play: 'C3–C5, hold a note or two and wait for them to sing. M1: material (towards a string) · wheel: opens the filter.',
      data: { waveA: 'sine', levelA: 1, levelB: 0, noise: 1, noiseColor: 0.2, resAmt: 1, resMat: 1, resDecay: 0.85, resBright: 0.45, cutoff: 9000, reso: 0.7, lfoPhase: 'voice',
        mx1src: 'drift', mx1dst: 'pan', mx1amt: 0.6, mxDriftSpd: 0.05, a: 1.5, d: 2, s: 1, r: 12, envCurve: 0.3, width: 0.3,
        reverbType: 'plate', reverbMix: 0.5, reverbSize: 10, reverbDamp: 0.3, reverbPre: 0.04, ...WHEEL(0.3), ...MAC1('resMat', -0.5), master: 0.49 } },
    /* really bowed now (the String's exciter, 2026-11-01; it was a saw through the same resonator): the string
       an octave down under a HEAVY bow (the fundamental takes over) and a little stiffness, two strings per
       note, through a resonator halfway between string and bar (inharmonic like a prepared piano) and the
       drive: humming metal. Aftertouch LIGHTENS the bow and the upper partials come out. */
    { name: 'Bowed Metal', tags: ['string', 'resonator', 'metallic', 'dark', 'chords', 'cinematic'], use: 'chord',
      play: 'C2–C4 slow chords; the bows land in a second. Aftertouch: a lighter bow (the partials come out) · M1: material (towards a bar) · wheel: opens the filter.',
      data: { waveA: 'string', levelA: 0.8, levelB: 0, octA: -1, excMode: 'bow', excPress: 0.85, excSpeed: 0.5, excNoise: 0.3, uniVoices: '2', uniDetune: 9,
        strBright: 0.4, strDecay: 5, strPos: 0.08, strStiff: 0.35, resAmt: 0.75, resMat: 0.55, resDecay: 0.6, resBright: 0.6,
        filterDrive: 0.25, cutoff: 2500, reso: 1, filterSlope: '24', mx1src: 'at', mx1dst: 'excPress', mx1amt: -0.5,
        a: 0.8, d: 1.5, s: 0.9, r: 6, envCurve: 0.3, width: 0.5, chMode: 'ensemble', chAmt: 0.2, chSpd: 0.3,
        reverbType: 'plate', reverbMix: 0.4, reverbSize: 7, reverbDamp: 0.4, ...WHEEL(0.3), ...MAC1('resMat', 0.5), master: 2.29 } },
    /* FM pad with a half-note echo, slow autopan and shimmer at the FIFTH: the tail turns into a dense
       choir; the LFOs run ONCE per note (an 11 s swell of the filter, one pass of the pan) and stay */
    { name: 'Interstellar', tags: ['fm', 'glassy', 'long', 'evolving', 'cinematic'], use: 'chord',
      play: 'C3–C5 sparse notes, let the echoes and the fifths pile up. Wheel: opens the filter · M1: more index.',
      data: { waveA: 'sine', waveB: 'sine', levelA: 0.55, levelB: 0.45, fmRatio: 3.5, fmIndex: 2.5, detuneB: 5, cutoff: 3500, cutLfoLvl: 1200, cutLfoSpd: 0.09, lfoPhase: 'once',
        a: 0.8, d: 0.8, s: 0.8, r: 3, dlyAmt: 0.45, dlySync: '1/2', bpm: 84, panLfoLvl: 0.6, panLfoSpd: 0.07, width: 0.5,
        reverbType: 'plate', reverbMix: 0.45, reverbSize: 8, shimAmt: 0.5, shimInt: '+7', ...WHEEL(0.3), ...MAC1('fm', 0.4), master: 0.62 } },
    /* the bowed string with a GLASS body: a light bow near the bridge (the upper partials sing) on an almost
       plain string — bowing a STIFF string detunes it and chokes it (measured: +20 / −29 cents at Stiffness 0.9) —
       and the glass is the BAR resonator: its inharmonic modes (1 · 2.76 · 5.4 …) ring with the string's
       harmonics; the bow lands in half a second and a plate makes it a room of glass */
    { name: 'Bowed Glass', tags: ['string', 'resonator', 'glassy', 'slow', 'chords', 'cinematic'], use: 'chord',
      play: 'C3–C6 slow chords; hold and let the partials bloom. Aftertouch presses the bow (darker) · wheel: opens the filter · M1: material towards a string.',
      data: { waveA: 'string', levelA: 0.8, levelB: 0, octA: 1, excMode: 'bow', excPress: 0.3, excSpeed: 0.45, excNoise: 0.15,
        strBright: 0.7, strDecay: 6, strPos: 0.06, strStiff: 0.15, resAmt: 0.5, resMat: 1, resDecay: 0.75, resBright: 0.7,
        cutoff: 9000, reso: 0.7, mx1src: 'at', mx1dst: 'excPress', mx1amt: 0.5, lfoPhase: 'voice', mx2src: 'drift', mx2dst: 'pan', mx2amt: 0.5, mxDriftSpd: 0.05,
        a: 0.5, d: 1, s: 1, r: 4, envCurve: 0.3, width: 0.5, reverbType: 'plate', reverbMix: 0.45, reverbSize: 6, reverbDamp: 0.3, reverbPre: 0.03,
        ...WHEEL(0.3), ...MAC1('resMat', -0.5), master: 1.68 } },
    /* the pipe OVERBLOWN and left ringing: a long bore (Decay 3 s, dark), the breath beyond the jump so it
       sits on the octave, an octave down, the air in it; aftertouch EASES the breath and the drone falls
       back to the fundamental; the drift sways the pan and a plate makes it a hall of tubes */
    { name: 'Overblown Drone', tags: ['airy', 'drone', 'slow', 'dark', 'chords', 'cinematic', 'string'], use: 'chord',
      play: 'C2–C4, hold: the pipes fill in two seconds. Aftertouch: eases the breath, down to the fundamental · wheel: opens the filter · M1: more air (the jet).',
      data: { waveA: 'string', levelA: 0.8, levelB: 0, octA: -1, excMode: 'breath', excPress: 0.8, excSpeed: 0.4, excNoise: 0.35,
        strBright: 0.3, strDecay: 3, cutoff: 3000, reso: 0.7, mx1src: 'at', mx1dst: 'excPress', mx1amt: -0.45, lfoPhase: 'voice', mx2src: 'drift', mx2dst: 'pan', mx2amt: 0.5, mxDriftSpd: 0.05,
        a: 1.5, d: 1, s: 1, r: 4, envCurve: 0.3, width: 0.5, reverbType: 'plate', reverbMix: 0.45, reverbSize: 8, reverbDamp: 0.4, reverbPre: 0.03,
        ...WHEEL(0.3), ...MAC1('excSpeed', 0.5), master: 0.24 } },
  ] },

  /* ---------- Motion: the sequencer, the arpeggiator, Steps and the looping envelope do the playing ---------- */
  { cat: 'Motion', presets: [
    /* the 303 line: accents («!») hit the filter through the matrix, slides («/») glide into the next step */
    { name: 'Acid Line', tags: ['analog', 'seq', 'mono', 'rhythmic', 'techno', 'classic'], use: 'note', root: 36,
      play: 'Hold one key (C1–C2): the phrase plays with accents and slides. Wheel: opens the filter · M1: resonance · M2: drive.',
      data: { mode: 'mono', monoTrig: 'legato', glide: 0, waveA: 'sawtooth', levelA: 0.9, levelB: 0, cutoff: 450, reso: 9, filterEnvAmt: 1800,
        a: 0.002, d: 0.2, s: 0.25, r: 0.08, filterDrive: 0.3, seqOn: 'on', seqDiv: '1/16', seqGate: 0.5, bpm: 128,
        seqPat: '0! 0 12/ 0 3 0! 10/ 7 0 0! 3/ 7 12 10! 7/ 0', swing: 0.56, dlyAmt: 0.25, dlySync: '1/8.',
        mx1src: 'acc', mx1dst: 'cutoff', mx1amt: 0.45, ...WHEEL(0.4), ...MAC1('reso', 0.5), ...MAC2('drive', 0.6), master: 2.16 } },
    /* Berlin school: a sixteenth-note phrase with the dotted-eighth echo; Steps lane 1 moves the filter step by step */
    { name: 'Berlin Sequence', tags: ['analog', 'seq', 'mono', 'rhythmic', 'berlin', 'classic'], use: 'note',
      play: 'Hold one key (C2–C3): the sequence runs, the filter steps with it. Wheel: opens the filter · M1: resonance.',
      data: { mode: 'mono', waveA: 'sawtooth', waveB: 'square', octB: -1, levelA: 0.7, levelB: 0.3, cutoff: 700, reso: 5, filterEnvAmt: 2200,
        a: 0.002, d: 0.18, s: 0.2, r: 0.1, seqOn: 'on', seqDiv: '1/16', seqGate: 0.45, seqPat: '0 12 7~ 7 0 12x2 10 12 3 15~ 15 10 0 12 7x2 12', bpm: 120,
        mx1src: 'st1', mx1dst: 'cutoff', mx1amt: 0.35, dlyAmt: 0.35, dlySync: '1/8.', dlyDamp: 0.3, dlyFb: 0.55, reverbMix: 0.15,
        ...WHEEL(0.4), ...MAC1('reso', 0.4), master: 1.44 } },
    /* the Steps lane 1 (16 steps, read when each note starts) accents the arpeggio's filter */
    { name: 'Uplift Arp', tags: ['analog', 'arp', 'bright', 'rhythmic', 'trance'], use: 'chord',
      play: 'Hold a chord (C3–C5): up-down arpeggio over two octaves, accented in sixteens. Wheel: opens the filter.',
      data: { arpMode: 'updown', arpDiv: '1/16', arpOct: '2', arpGate: 0.45, bpm: 138, waveA: 'supersaw', spread: 0.6, waveB: 'supersaw', detuneB: 4, levelA: 0.6, levelB: 0.4,
        cutoff: 1600, reso: 2.5, filterEnvAmt: 2800, mx1src: 'st1n', mx1dst: 'cutoff', mx1amt: 0.4,
        a: 0.002, d: 0.16, s: 0, r: 0.14, dlyAmt: 0.32, dlySync: '1/8.', width: 0.6, reverbMix: 0.22, ...WHEEL(0.4), master: 1.41 } },
    /* bells falling over three octaves; the Steps lane 2 (12 steps) places each bell in the stereo field */
    { name: 'Crystal Arp', tags: ['glassy', 'arp', 'soft', 'ambient'], use: 'chord', root: 60,
      play: 'Hold a chord (C4–C6): bells falling over three octaves with the dotted-quarter echo. Wheel: opens the filter.',
      data: { arpMode: 'down', arpDiv: '1/8', arpOct: '3', arpGate: 0.4, bpm: 96, waveA: 'sine', waveB: 'sine', ring: 0.45, detuneB: 18, octavesB: 2, levelA: 0.275, levelB: 0.275,
        mx1src: 'st2n', mx1dst: 'pan', mx1amt: 0.7,
        cutoff: 6500, a: 0.002, d: 0.5, s: 0, r: 0.5, dlyAmt: 0.35, dlySync: '1/4.', width: 0.5, reverbMix: 0.4, reverbSize: 3.2, ...WHEEL(0.3), master: 1.13 } },
    /* the Steps lane 3 (5 steps) against the eighths: the accent lands somewhere else every bar */
    { name: 'Motorik Bass', tags: ['analog', 'arp', 'rhythmic', 'mono', 'berlin'], use: 'note', root: 36,
      play: 'Hold a key or two (C1–C2): eighth-note bass that never stops, accented in fives. Wheel: opens the filter.',
      data: { arpMode: 'up', arpDiv: '1/8', arpOct: '2', arpGate: 0.6, bpm: 124, waveA: 'sawtooth', waveB: 'square', pulseWidth: 0.4, levelA: 0.55, levelB: 0.45,
        cutoff: 520, reso: 5, filterEnvAmt: 1800, keytrack: 0.4, mx1src: 'st3n', mx1dst: 'cutoff', mx1amt: 0.3,
        a: 0.002, d: 0.2, s: 0.2, r: 0.1, dist: 0.12, ...WHEEL(0.4), master: 1.78 } },
    /* Steps lane 4 → Amplitude: the gate pattern is written, not an LFO (0 = sounds, −1 = silence) */
    { name: 'Trance Gate', tags: ['analog', 'rhythmic', 'wide', 'chords', 'trance'], use: 'chord',
      play: 'Hold a chord (C2–C4): the gate chops it in sixteenths. Wheel: opens the filter.',
      data: { waveA: 'supersaw', spread: 0.6, waveB: 'supersaw', levelA: 0.6, levelB: 0.4, cutoff: 2200, reso: 1.5, a: 0.01, d: 0.2, s: 0.9, r: 0.3,
        bpm: 138, st4Pat: '0 -1 0 -1 0 0 -1 0 0 -1 0 -1 0 -1 0 0', st4Div: '1/16', st4Smooth: 0.08, mx1src: 'st4', mx1dst: 'amp', mx1amt: 1,
        dlyAmt: 0.3, dlySync: '1/8', width: 0.6, reverbMix: 0.25, ...WHEEL(0.4), master: 1.08 } },
    /* the looping Mod env ducks the amplitude on every cycle: the sidechain pump without a compressor */
    { name: 'Pumping Pad', tags: ['analog', 'rhythmic', 'warm', 'chords', 'house'], use: 'chord',
      play: 'Hold a chord (C2–C4): it pumps about twice a second. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -8, detuneB: 8, octB: -1, levelA: 0.5, levelB: 0.5, cutoff: 1100, a: 0.05, d: 0.3, s: 0.9, r: 0.4,
        chAmt: 0.35, width: 0.5, reverbMix: 0.25, envmMode: 'loop', envmA: 0.015, envmD: 0.47, envmCurve: 0.7, mx1src: 'envm', mx1dst: 'amp', mx1amt: -0.85,
        bpm: 120, ...WHEEL(0.3), master: 1.08 } },
    /* four Steps lanes of different lengths (16 · 12 · 5 · 8) to the filter, the pan, B's level and the
       pulse width: dumb and regular each, together they do not line up for 240 sixteenths */
    { name: 'Polymeter Steps', tags: ['analog', 'rhythmic', 'evolving', 'chords', 'techno'], use: 'chord',
      play: 'Hold a chord (C2–C4) and listen for a minute: the four cycles never quite repeat. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'square', detuneB: 8, levelA: 0.5, levelB: 0.4, cutoff: 1400, reso: 5, a: 0.2, d: 0.6, s: 0.85, r: 1, bpm: 118,
        mx1src: 'st1', mx1dst: 'cutoff', mx1amt: 0.4, mx2src: 'st2', mx2dst: 'pan', mx2amt: 0.7, mx3src: 'st3', mx3dst: 'lvlB', mx3amt: 0.35, mx4src: 'st4', mx4dst: 'pw', mx4amt: 0.3,
        st3Drift: '2 bars', reverbMix: 0.25, dlyAmt: 0.15, dlySync: '1/8.', ...WHEEL(0.3), master: 0.53 } },
    /* a Steps lane as a pitch sequencer: values in twelfths × 1200 ct = exact semitones (0 3 7 12 7 3 10 7);
       a second lane of 7 steps gates the notes against the 8 of the melody */
    { name: 'Steps Melody', tags: ['analog', 'rhythmic', 'seq', 'bright', 'berlin'], use: 'note',
      play: 'Hold one key (C2–C4): the Steps play a minor-pentatonic figure in eighths, gated in sevens. Wheel: opens the filter.',
      data: { waveA: 'square', pulseWidth: 0.3, waveB: 'triangle', octB: 1, levelA: 0.7, levelB: 0.3, cutoff: 2400, reso: 4, a: 0.01, d: 0.2, s: 0.9, r: 0.5, bpm: 120,
        st1Pat: '0 0.25 0.58333 1 0.58333 0.25 0.83333 0.58333', st1Div: '1/8', st2Pat: '0 0 1 0 0 1 0', st2Div: '1/16',
        mx1src: 'st1', mx1dst: 'pitch', mx1amt: 1, mx2src: 'st2', mx2dst: 'amp', mx2amt: -0.9,
        dlyAmt: 0.35, dlySync: '1/8.', dlyDamp: 0.4, reverbMix: 0.2, ...WHEEL(0.3), master: 1.07 } },
    /* per-voice S&H LFOs: each note of the chord jumps on its own — the vowel in eighths, the filter in triplets */
    { name: 'Talking Chord', tags: ['vocal', 'random', 'rhythmic', 'chords', 'techno'], use: 'chord',
      play: 'Hold three or four notes (C3–C5): a choir of machines talking in steps. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -5, detuneB: 6, levelA: 0.5, levelB: 0.5, cutoff: 3000, reso: 1.5, vocAmt: 0.85, vocVowel: 0.5, vocQ: 0.4, vocBright: 0.6,
        lfoPhase: 'voice', cutLfoShape: 'sh', cutLfoSpd: 4, resLfoShape: 'sh', resLfoSpd: 6,
        mx1src: 'lfoCut', mx1dst: 'vow', mx1amt: 0.9, mx2src: 'lfoCut', mx2dst: 'pan', mx2amt: 0.6, mx3src: 'lfoRes', mx3dst: 'cutoff', mx3amt: 0.25,
        a: 0.03, d: 0.5, s: 0.9, r: 1.5, width: 0.3, bpm: 120, dlyAmt: 0.25, dlySync: '1/8.', reverbType: 'plate', reverbMix: 0.35, reverbSize: 4, ...WHEEL(0.3), master: 1.08 } },
    /* tape echo on the edge: 85 % feedback, loop saturation, damping and wow — every repeat darker and dirtier */
    { name: 'Tape Dub', tags: ['analog', 'rhythmic', 'dirty', 'chords', 'dub'], use: 'chord',
      play: 'Short chords on the off-beat (C3–C4) and let the echo carry them. Wheel: opens the filter · M1: resonance.',
      data: { waveA: 'square', waveB: 'sawtooth', pulseWidth: 0.4, detuneB: 5, levelA: 0.6, levelB: 0.4, cutoff: 1800, reso: 4, filterEnvAmt: 2200,
        a: 0.003, d: 0.18, s: 0, r: 0.25, dlyAmt: 0.6, dlySync: '1/4.', bpm: 90, dlyFb: 0.85, dlyDamp: 0.55, dlyWow: 0.35, dlySat: 0.6,
        width: 0.3, reverbMix: 0.15, reverbSize: 2.2, ...WHEEL(0.4), ...MAC1('reso', 0.4), master: 1.45 } },
    /* the part's Dist · Flanger by steps: Steps 1 (0 0 0 1) opens a hard Dist on one note in four, with the
       knob at 0; Steps 2 sinks the crush rate down the bar; Lows keeps the low notes whole. Macro 1 → fewer bits */
    { name: 'Crushed Arp', tags: ['digital', 'dirty', 'rhythmic', 'arp', 'techno'], use: 'chord',
      play: 'Hold a chord (C3–C4): one note in four comes out crushed and the rate sinks down the bar. Wheel: opens the filter · M1: fewer bits.',
      data: { arpMode: 'up', arpDiv: '1/16', arpOct: '2', arpGate: 0.5, bpm: 128, waveA: 'sawtooth', waveB: 'square', pulseWidth: 0.4, detuneB: 6, levelA: 0.6, levelB: 0.4,
        cutoff: 2600, reso: 3, filterEnvAmt: 1800, a: 0.002, d: 0.18, s: 0.3, r: 0.12,
        distType: 'hard', distKeep: 120, st1Pat: '0 0 0 1', mx1src: 'st1', mx1dst: 'dist', mx1amt: 0.85,
        st2Pat: '0 0 0.1 0.2 0.3 0.4 0.5 0.6 0.65 0.7 0.75 0.8 0.85 0.9 0.95 1', mx2src: 'st2', mx2dst: 'rate', mx2amt: 0.7,
        dlyAmt: 0.25, dlySync: '1/8.', width: 0.4, reverbMix: 0.15, ...WHEEL(0.4), ...MAC1('bits', 0.75), master: 1 } },
    /* the flanger as a TUNED comb (Depth 0, feedback 80 %, Manual 4.5 ms ≈ 222 Hz) that Steps 1 moves note by
       note: every note of the arp rings through a different metal. Macro 1 → the Amount of slot 1: wider leaps */
    { name: 'Comb Arp', tags: ['metallic', 'rhythmic', 'arp', 'digital', 'evolving'], use: 'chord',
      play: 'Hold a chord (C3–C5): every note of the arp rings through a different comb. Wheel: opens the filter · M1: wider leaps.',
      data: { arpMode: 'updown', arpDiv: '1/16', arpOct: '2', arpGate: 0.4, bpm: 120, waveA: 'sawtooth', waveB: 'sawtooth', detuneB: 7, levelA: 0.6, levelB: 0.4,
        cutoff: 3500, reso: 1, filterEnvAmt: 2000, a: 0.002, d: 0.2, s: 0.2, r: 0.2,
        flAmt: 0.8, flDepth: 0, flDelay: 0.0045, flFb: 0.8, st1Pat: '0 0.4 -0.3 0.7 0.15 -0.6 0.5 -0.15', mx1src: 'st1', mx1dst: 'flanger', mx1amt: 0.2,
        dlyAmt: 0.2, dlySync: '1/8.', width: 0.5, reverbMix: 0.25, ...WHEEL(0.4), ...MAC1('amt1', 0.5), master: 0.9 } },
    /* the sequencer with Chord on: every key held is a root and the phrase plays them all in parallel — the tresillo
       stab riff of house with its octave jumps written in the phrase; a short resonant pluck, the dotted-eighth echo
       filling the rests */
    { name: 'Chord Sequence', tags: ['analog', 'seq', 'rhythmic', 'chords', 'house', 'bright'], use: 'chord',
      play: 'Hold a chord (C3–C4): the sequencer plays it in rhythm, jumping octaves. Wheel: opens the filter · M1: resonance.',
      data: { waveA: 'sawtooth', waveB: 'square', pulseWidth: 0.4, detuneB: 7, levelA: 0.6, levelB: 0.4, cutoff: 900, reso: 4, filterEnvAmt: 2600, keytrack: 0.3, envCurve: 0.6,
        a: 0.002, d: 0.22, s: 0.1, r: 0.15, seqOn: 'on', seqChord: 'on', seqDiv: '1/16', seqGate: 0.45, bpm: 124,
        seqPat: '0 . . 0 . . 12 . 0 . . 12 . . 0 .', swing: 0.56, dlyAmt: 0.25, dlySync: '1/8.', dlyFb: 0.45, width: 0.4, reverbMix: 0.18,
        ...WHEEL(0.4), ...MAC1('reso', 0.4), master: 2.24 } },
    /* S&H per note → Amp release: the phrase is fixed, its tails are not — every drop draws its own release
       (R/8 … R×8 around 150 ms), so some fall dry and some hang into the reverb. Triangle + a sine an octave up,
       exponential decay. Picked by ear (B, 2026-11-29). */
    { name: 'Glass Drops', tags: ['glassy', 'seq', 'random', 'rhythmic', 'bright'], use: 'note',
      play: 'Hold one key (C3–C4): the phrase drips, each drop with its own tail. Wheel: opens the filter.',
      data: { waveA: 'triangle', waveB: 'sine', octB: 1, levelA: 0.7, levelB: 0.35, cutoff: 3200, reso: 2, filterEnvAmt: 1500, envCurve: 1,
        a: 0.002, d: 0.35, s: 0.2, r: 0.15, seqOn: 'on', seqDiv: '1/16', seqGate: 0.25, bpm: 116, seqPat: '12 . 7 . 15 12 . 10 7 . 3 . 12 . 19 .',
        mx1src: 'rnd', mx1dst: 'rel', mx1amt: 1, dlyAmt: 0.15, dlySync: '1/8.', dlyFb: 0.3, width: 0.6, reverbMix: 0.35, ...WHEEL(0.3), master: 2.51 } },
  ] },

  /* ---------- Percussion: a deliberately synthetic 808/909 kit, played in the octave of C3.
     Kick = sine with a pitch drop; snare = short tonal body + noise; cymbals = chaotic FM + high-passed
     noise. Almost all with Curve 1: a drumhead is a damped resonator and decays exponentially. ---------- */
  { cat: 'Percussion', presets: [
    /* the «hit» is a BRIGHTNESS envelope: FM4 op 2 (ratio 1, 30 ms decay) modulates op 1 for the first 30 ms of
       harmonics; alg 6 makes op 3 an independent carrier an octave BELOW (ratio ½) that sustains under the body = the
       808's sub; a soft pitch blip (400 Hz in 50 ms) and a long exponential decay. Picked by ear (K5, 2026-11-01). */
    { name: '808 Kick', tags: ['kit', 'deep', 'short', 'classic'], use: 'hit',
      play: 'C3 (any key transposes it). Velocity is the hit.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '6',
        fm4R1: 1, fm4L1: 1, fm4D1: 4, fm4R2: 1, fm4L2: 0.9, fm4D2: 0.03, fm4R3: 0.5, fm4L3: 0.45, fm4D3: 4, fm4R4: 1, fm4L4: 0, fm4D4: 4,
        pitchEnvAmt: 400, pitchEnvDec: 0.05, cutoff: 1800, envCurve: 1, a: 0, d: 0.8, s: 0.0, r: 0.4, dist: 0.2, master: 2.16 } },
    /* 909 (remade by ear, 2026-12-02: the body sat at the key's own 130 Hz, a high tom). The body is now at 55 Hz — Oct −1
       and −300 ct, so the kit still plays at C3 — with the P.Env's two octaves of drop (379 → 115 → 69 → 55 Hz, cycle by
       cycle); the click is the mod env, 12 ms in trigger mode: it opens the noise and kicks the pitch up for an instant. */
    { name: '909 Kick', tags: ['kit', 'hard', 'short', 'techno', 'classic'], use: 'hit',
      play: 'C3. Harder and tighter than the 808: the click is its attack.',
      data: { waveA: 'sine', waveB: 'triangle', octA: -1, octB: -1, freqCents: -300, levelA: 0.85, levelB: 0.15, noise: 0, pitchEnvAmt: 2400, pitchEnvDec: 0.04,
        envmMode: 'trigger', envmA: 0.001, envmD: 0.012, envmS: 0, envmR: 0.012, envmCurve: 1, mx1src: 'envm', mx1dst: 'lvlNoise', mx1amt: 0.5, mx2src: 'envm', mx2dst: 'pitch', mx2amt: 0.6,
        cutoff: 6000, filterDrive: 0.3, dist: 0.3, envCurve: 1, a: 0, d: 0.35, s: 0.0, r: 0.2, amplitude: 1, master: 2.0 } },
    /* The four techno kicks (by ear, 2026-12-02), played LOW (G1 = 49 Hz), not at the kit's C3. The punch is the DEPTH
       of the pitch drop, not a click layer: at 49 Hz a cycle lasts 20 ms, so the drop has to last 50–80 ms to be heard,
       and the P.Env's 2400 ct stop at ~200 Hz — the mod env → Pitch adds a second, slower stage on top (1200 ct per slot).
       Open filter (the transient is broadband), drive for the harmonics a small speaker needs, no reverb.
       Techno Kick: the Synth Tom's body with a real drop (measured 167 → 107 → 74 → 49 Hz, cycle by cycle). */
    { name: 'Techno Kick', tags: ['kit', 'deep', 'short', 'techno'], use: 'hit', root: 31,
      play: 'G1–C2 (the kit\'s other pieces sit at C3). Velocity is the hit.',
      data: { waveA: 'sine', waveB: 'triangle', levelA: 0.75, levelB: 0.25, pitchEnvAmt: 2400, pitchEnvDec: 0.06,
        envmA: 0.001, envmD: 0.15, envmS: 0, envmR: 0.15, envmCurve: 1, mx1src: 'envm', mx1dst: 'pitch', mx1amt: 0.5,
        cutoff: 5000, filterDrive: 0.25, dist: 0.25, envCurve: 1, a: 0, d: 0.45, s: 0.0, r: 0.25, amplitude: 1, master: 2.46 } },
    /* dry and short: two matrix slots stack the drop to four octaves (476 → 253 → 142 → 77 → 49 Hz) and the Dist squares it */
    { name: 'Hard Kick', tags: ['kit', 'hard', 'short', 'techno'], use: 'hit', root: 31,
      play: 'G1–C2. Tight: it leaves room for a bass line.',
      data: { waveA: 'sine', waveB: 'triangle', levelA: 0.8, levelB: 0.2, pitchEnvAmt: 2400, pitchEnvDec: 0.05,
        envmA: 0.001, envmD: 0.06, envmS: 0, envmR: 0.06, envmCurve: 1, mx1src: 'envm', mx1dst: 'pitch', mx1amt: 1, mx2src: 'envm', mx2dst: 'pitch', mx2amt: 1,
        cutoff: 7000, filterDrive: 0.4, dist: 0.5, envCurve: 1, a: 0, d: 0.28, s: 0.0, r: 0.15, amplitude: 1, master: 2.4 } },
    /* the calm one: a pure sine, a gentle drop (115 → 83 → 65 → 49 Hz) and a long tail that is the bass of the bar */
    { name: 'Sub Kick', tags: ['kit', 'deep', 'soft', 'house'], use: 'hit', root: 31,
      play: 'G1–C2. Long and round: the key is the note of the sub.',
      data: { waveA: 'sine', levelA: 1, levelB: 0, pitchEnvAmt: 1800, pitchEnvDec: 0.08,
        envmA: 0.001, envmD: 0.15, envmS: 0, envmR: 0.15, envmCurve: 1, mx1src: 'envm', mx1dst: 'pitch', mx1amt: 0.4,
        cutoff: 3000, filterDrive: 0.15, dist: 0.1, envCurve: 1, a: 0, d: 0.7, s: 0.0, r: 0.4, amplitude: 1, master: 2.07 } },
    /* hard techno: asymmetric drive (even harmonics) + Dist + tape flatten the body into a square that stays loud for 200 ms */
    { name: 'Hard Techno Kick', tags: ['kit', 'hard', 'dirty', 'techno'], use: 'hit', root: 31,
      play: 'G1–C2. Saturated: the body stays flat and loud.',
      data: { waveA: 'sine', levelA: 1, levelB: 0, pitchEnvAmt: 2400, pitchEnvDec: 0.06,
        envmA: 0.001, envmD: 0.1, envmS: 0, envmR: 0.1, envmCurve: 1, mx1src: 'envm', mx1dst: 'pitch', mx1amt: 1,
        cutoff: 4000, filterDrive: 0.7, driveAsym: 0.3, dist: 0.8, tapeSat: 0.4, envCurve: 1, a: 0, d: 0.5, s: 0.0, r: 0.25, amplitude: 1, master: 2.51 } },
    /* two sines at 180 and 330 Hz (additive FM4 carriers) that die in ~80 ms + nearly white noise that lasts a
       little longer; the snap is the short body. Picked by ear (S2, 2026-11-01). */
    { name: '808 Snare', tags: ['kit', 'short', 'classic'], use: 'hit',
      play: 'C3.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '7',
        fm4R1: 1.38, fm4L1: 1, fm4D1: 0.08, fm4R2: 1, fm4L2: 0, fm4D2: 4, fm4R3: 2.52, fm4L3: 0.6, fm4D3: 0.05, fm4R4: 1, fm4L4: 0, fm4D4: 4,
        noise: 1, noiseColor: 0.9, pitchEnvAmt: 400, pitchEnvDec: 0.03, cutoff: 12000, reso: 1, envCurve: 1, a: 0, d: 0.22, s: 0.0, r: 0.12, dist: 0.2,
        reverbMix: 0.1, reverbSize: 0.8, master: 1.45 } },
    /* the 909 way (remade by ear, 2026-12-02): its two drum tones are FIXED operators at 185 and 330 Hz — they followed the key
       and sat at 130 / 237 Hz — that die in 90 and 60 ms, + noise for as long as the Amp Env; the filter stays open: the
       band-pass at 5 kHz took the body away. */
    { name: '909 Snare', tags: ['kit', 'hard', 'short', 'techno', 'classic'], use: 'hit',
      play: 'C3 (the body does not follow the key). Velocity is the hit.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '7',
        fm4Fix1: 'on', fm4Hz1: 185, fm4L1: 1, fm4D1: 0.09, fm4L2: 0, fm4Fix3: 'on', fm4Hz3: 330, fm4L3: 0.6, fm4D3: 0.06, fm4L4: 0,
        noise: 0.8, noiseColor: 0.5, cutoff: 10000, filterDrive: 0.2, dist: 0.2, envCurve: 1, a: 0, d: 0.2, s: 0.0, r: 0.12, amplitude: 1, master: 1.4 } },
    /* shorter and higher (200 / 360 Hz), and the «snappy»: the mod env adds a 50 ms burst of airy noise on top of the tail */
    { name: 'Snappy Snare', tags: ['kit', 'bright', 'short', 'techno'], use: 'hit',
      play: 'C3. The crack is in the first 50 ms.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '7',
        fm4Fix1: 'on', fm4Hz1: 200, fm4L1: 1, fm4D1: 0.07, fm4L2: 0, fm4Fix3: 'on', fm4Hz3: 360, fm4L3: 0.6, fm4D3: 0.05, fm4L4: 0,
        noise: 0.45, noiseColor: 0.7, envmMode: 'trigger', envmA: 0.001, envmD: 0.05, envmS: 0, envmR: 0.05, envmCurve: 1, mx1src: 'envm', mx1dst: 'lvlNoise', mx1amt: 0.55,
        cutoff: 12000, filterDrive: 0.2, dist: 0.25, envCurve: 1, a: 0, d: 0.16, s: 0.0, r: 0.1, amplitude: 1, master: 1.5 } },
    /* tuned low (160 / 285 Hz) with longer tones, darker noise and more drive: the snare that fills the bar */
    { name: 'Fat Snare', tags: ['kit', 'deep', 'dirty', 'short'], use: 'hit',
      play: 'C3. Body first, noise second.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '7',
        fm4Fix1: 'on', fm4Hz1: 160, fm4L1: 1, fm4D1: 0.12, fm4L2: 0, fm4Fix3: 'on', fm4Hz3: 285, fm4L3: 0.7, fm4D3: 0.08, fm4L4: 0,
        noise: 0.9, noiseColor: 0.3, cutoff: 8000, filterDrive: 0.35, dist: 0.35, envCurve: 1, a: 0, d: 0.25, s: 0.0, r: 0.15, amplitude: 1, master: 1.7 } },
    /* not one noise hit: three bursts 11 ms apart (Flam) and then the tail, all through a band-pass at 1.3 kHz */
    { name: '808 Clap', tags: ['kit', 'short', 'classic'], use: 'hit',
      play: 'C3.',
      data: { waveA: 'sine', levelA: 1, levelB: 0, noise: 1, noiseColor: 0.1, filterType: 'bp', cutoff: 1300, reso: 2.5, hits: 3, hitGap: 0.011,
        a: 0, d: 0.28, s: 0.0, r: 0.12, envCurve: 0.6, dist: 0.35, reverbMix: 0.15, reverbSize: 0.9, width: 0.3, amplitude: 1, master: 3.31 } },
    /* a «ping»: a resonant band-pass that the filter envelope sweeps in 30 ms over a triangle with an abrupt pitch drop */
    { name: '909 Rimshot', tags: ['kit', 'short', 'bright', 'classic'], use: 'hit',
      play: 'C3.',
      data: { waveA: 'triangle', levelA: 1, levelB: 0, noise: 0.8, noiseColor: 0.5, pitchEnvAmt: 1200, pitchEnvDec: 0.012,
        filterType: 'bp', cutoff: 1700, reso: 5, filterEnvAmt: 2500, fenvMode: 'own', fa: 0.001, fd: 0.03, fs: 0.0, fr: 0.05,
        envCurve: 1, a: 0, d: 0.1, s: 0.0, r: 0.06, filterDrive: 0.2, dist: 0.6, amplitude: 1, master: 2.92 } },
    /* two sines at 587 and 845 Hz (ratio 1.44) through the drive: harmonics and intermodulation; a wide BP keeps the «clank» */
    { name: '808 Cowbell', tags: ['kit', 'metallic', 'short', 'classic'], use: 'hit',
      play: 'C3 (more cowbell: C3).',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '7',
        fm4R1: 4.49, fm4L1: 1, fm4D1: 0.45, fm4R2: 1, fm4L2: 0, fm4D2: 4, fm4R3: 6.46, fm4L3: 1, fm4D3: 0.3, fm4R4: 1, fm4L4: 0, fm4D4: 4,
        filterDrive: 0.5, dist: 0.45, filterType: 'bp', cutoff: 1200, reso: 1.2, envCurve: 1, a: 0, d: 0.5, s: 0.0, r: 0.2, width: 0.2, amplitude: 1, master: 3.07 } },
    /* white noise + a little FM with full feedback (the modulator goes chaotic = metallic noise), high-passed at
       8.5 kHz and very short: crisp. Picked by ear (H4, 2026-11-01). */
    { name: 'Closed Hat', tags: ['kit', 'metallic', 'short', 'classic'], use: 'hit',
      play: 'C3.',
      data: { waveA: 'sine', levelA: 0.4, levelB: 0, fmRatio: 5.7, fmIndex: 3, fmFb: 1, noise: 1, noiseColor: 1, cutoff: 8500, morph: 1, reso: 1,
        a: 0, d: 0.06, s: 0.0, r: 0.04, width: 0.2, master: 1.19 } },
    /* more metal than the closed one, plus white air; the resonance at the high-pass corner is the sizzle. Picked by ear (O3, 2026-11-01). */
    { name: 'Open Hat', tags: ['kit', 'metallic', 'airy', 'classic'], use: 'hit',
      play: 'C3.',
      data: { waveA: 'sine', levelA: 0.8, levelB: 0, fmRatio: 5.7, fmIndex: 4, fmFb: 1, noise: 0.6, noiseColor: 1, cutoff: 9000, morph: 1, reso: 2,
        a: 0, d: 0.6, s: 0.0, r: 0.4, width: 0.3, master: 1.16 } },
    /* The 808's cymbal (by ear against the real one, 2026-12-02; it replaces the 909 Crash, whose four FM partials rang like a
       bell). The Metal wave is the 808's bank of six squares; +800 ct puts its lowest at the 808's 205 Hz with the kit's C3.
       Measured on the real one: the long tail lives at 3–4 kHz, so the high-pass sits at 3.3 kHz / 24 dB — at 6 kHz only
       the hiss was left, and a band-pass let 1–3 kHz through: a triangle. The Drive before the filter makes the squares
       intermodulate (the 808's transistors do); a hit lets go of the key at once, so the tail is the 6 s release. The
       real one's highs die sooner than its body (two filters, three envelopes); here the colour stays as it fades. */
    { name: '808 Cymbal', tags: ['kit', 'metallic', 'long', 'classic'], use: 'hit',
      play: 'C3. It rings for seconds: leave it room.',
      data: { waveA: 'metal', levelA: 1, levelB: 0, freqCents: 800, filterDrive: 0.5, cutoff: 3300, morph: 1, filterSlope: '24',
        noise: 0, noiseColor: 1, envmMode: 'trigger', envmA: 0.001, envmD: 0.35, envmS: 0, envmR: 0.35, envmCurve: 1, mx1src: 'envm', mx1dst: 'lvlNoise', mx1amt: 0.5,
        envCurve: 1, a: 0, d: 9, s: 0.0, r: 6, width: 0.3, amplitude: 1, master: 2.12 } },
    /* remade by ear (2026-12-02; on the real 909 the cymbals are samples, so this is its character, not its circuit): four
       additive partials rang like a bell. Two FM pairs at fixed, inharmonic Hz (3600 → 5200 and 5650 → 7900) grow a forest
       of sidebands = metal; the modulators die in 300–400 ms (the stick's brightness) and the carriers ring on. Thin and
       short enough to play in eighths. */
    { name: '909 Ride', tags: ['kit', 'metallic', 'classic'], use: 'hit',
      play: 'C3 (it does not follow the key). Eighths or off-beats.',
      data: { waveA: 'fm4', levelA: 1, levelB: 0, fm4Alg: '1', fm4Fb: 0.3,
        fm4Fix1: 'on', fm4Hz1: 5200, fm4L1: 1, fm4D1: 1.6, fm4Fix2: 'on', fm4Hz2: 3600, fm4L2: 0.5, fm4D2: 0.4,
        fm4Fix3: 'on', fm4Hz3: 7900, fm4L3: 0.7, fm4D3: 1.3, fm4Fix4: 'on', fm4Hz4: 5650, fm4L4: 0.6, fm4D4: 0.3,
        noise: 0.12, noiseColor: 0.9, cutoff: 5000, morph: 1, filterSlope: '24', envCurve: 1, a: 0, d: 1.8, s: 0.0, r: 1.2,
        reverbMix: 0.12, reverbSize: 1.5, width: 0.4, amplitude: 1, master: 1.0 } },
    { name: 'Synth Tom', tags: ['kit', 'deep', 'short', 'classic'], use: 'hit',
      play: 'C2–C4: the pitch drop follows the key.',
      data: { waveA: 'sine', waveB: 'triangle', levelA: 0.75, levelB: 0.25, pitchEnvAmt: 900, pitchEnvDec: 0.12, cutoff: 1260, envCurve: 1,
        a: 0, d: 0.45, s: 0.0, r: 0.25, reverbMix: 0.15, amplitude: 1, master: 2.69 } },
  ] },

  /* ---------- Voice: the formant bank, from choir to machine ---------- */
  { cat: 'Voice', presets: [
    /* natural Q + Life (formant micro-drift) + drift + vibrato with fade + breath = a choir */
    { name: 'Human Choir', tags: ['vocal', 'warm', 'soft', 'chords', 'classic'], use: 'chord',
      play: 'C3–C5 chords. Wheel: the vowel (u→i).',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -6, detuneB: 8, levelA: 0.5, levelB: 0.5, vocAmt: 0.75, vocVowel: 0.5, vocQ: 0.65, vocLife: 0.6,
        noise: 0.08, noiseColor: 0.5, drift: 3, cutoff: 4500, reso: 0.8, chMode: 'ensemble', chAmt: 0.55, chSpd: 0.5, freqLfoLvl: 8, freqLfoSpd: 5.2, lfoFade: 0.8,
        a: 0.5, d: 0.5, s: 0.85, r: 1.6, width: 0.5, reverbMix: 0.3, reverbSize: 2.6, mx6src: 'wheel', mx6dst: 'vow', mx6amt: 0.4, master: 1.37 } },
    /* narrow Q, no vibrato, no drift, no Life: frozen formants = a talking machine; the raw cutoff LFO babbles the vowels */
    { name: 'Talking Robot', tags: ['vocal', 'digital', 'hard', 'mono'], use: 'note', root: 60,
      play: 'C3–C5 single notes; it babbles on its own. Wheel: the vowel · M1: drive.',
      data: { waveA: 'square', waveB: 'sawtooth', pulseWidth: 0.45, levelA: 0.65, levelB: 0.35, vocAmt: 1, vocVowel: 0.5, vocQ: 0.05, vocLife: 0,
        cutLfoShape: 'square', cutLfoSpd: 1.3, mx1src: 'lfoCut', mx1dst: 'vow', mx1amt: 0.7, dist: 0.15, filterDrive: 0.1, cutoff: 5000, reso: 1, a: 0.01, d: 0.15, s: 0.8, r: 0.15,
        mx6src: 'wheel', mx6dst: 'vow', mx6amt: 0.4, ...MAC1('drive', 0.6), master: 1.48 } },
    /* S&H per note → vowel: each voice of the chord sings a different vowel */
    { name: 'Madrigal', tags: ['vocal', 'random', 'soft', 'chords', 'classic'], use: 'chord',
      play: 'C3–C5 chords: every note gets its own vowel. Wheel: shifts them all.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -5, detuneB: 7, levelA: 0.5, levelB: 0.5, vocAmt: 0.85, vocVowel: 0.5, vocQ: 0.5, vocLife: 0.35,
        mx1src: 'rnd', mx1dst: 'vow', mx1amt: 1, drift: 2, cutoff: 4500, reso: 0.8, chMode: 'ensemble', chAmt: 0.4, chSpd: 0.5,
        a: 0.4, d: 0.5, s: 0.85, r: 1.4, width: 0.6, reverbMix: 0.3, reverbSize: 2.8, mx6src: 'wheel', mx6dst: 'vow', mx6amt: 0.3, master: 1.1 } },
    /* the CORRECT source: a glottal pulse instead of a saw; env→morph = the vocal effort rides the envelope */
    { name: 'Solo Voice', tags: ['vocal', 'wavetable', 'bright', 'mono', 'expressive'], use: 'note', root: 60,
      play: 'C3–C5, one voice; attacks pressed, relaxing while it holds. Wheel: the vowel · M1: effort.',
      data: { waveA: 'wavetable', wtSet: 'glottal', wtPos: 0.2, levelA: 1, levelB: 0, vocAmt: 0.85, vocVowel: 0.55, vocQ: 0.6, vocLife: 0.5, vocBright: 0.75,
        mx1src: 'env', mx1dst: 'wt', mx1amt: 0.6, freqLfoLvl: 9, freqLfoSpd: 5.2, lfoFade: 0.6, drift: 2, cutoff: 5000, reso: 0.8,
        a: 0.15, d: 0.4, s: 0.8, r: 0.9, width: 0.4, reverbMix: 0.25, mx6src: 'wheel', mx6dst: 'vow', mx6amt: 0.4, ...MAC1('wt', 0.5), master: 2.87 } },
    /* consonant bite (~0.12: higher it turns into percussion) rounded off by colored noise and a pinch of drive: each note «ka» */
    { name: 'Syllables', tags: ['vocal', 'short', 'rhythmic', 'noise'], use: 'note', root: 60,
      play: 'C3–C5, fast repeated notes: ka-ka-ka. Wheel: the vowel · M1: more bite.',
      data: { waveA: 'sawtooth', waveB: 'square', pulseWidth: 0.4, levelA: 0.7, levelB: 0.3, vocAmt: 1, vocVowel: 0.5, vocQ: 0.45, vocAtk: 0.12, vocBright: 0.6,
        noise: 0.12, noiseColor: 0.35, dist: 0.18, cutoff: 4500, reso: 1, filterEnvAmt: 1200, a: 0.003, d: 0.25, s: 0.25, r: 0.2,
        dlyAmt: 0.2, dlyTime: 0.28, width: 0.3, mx6src: 'wheel', mx6dst: 'vow', mx6amt: 0.4, ...MAC1('lvlNoise', 0.5), master: 2.58 } },
  ] },

  /* ---------- FX & Textures ---------- */
  { cat: 'FX & Textures', presets: [
    /* blowing across a bottle: the pipe darkened by the FILTER (a dark loop does not speak: at Bright 0.25 the
       pipe sat 16 dB under the threshold, measured), a modest breath, the jet centred (hollow, odd harmonics)
       and a lot of air */
    { name: 'Bottle', tags: ['airy', 'dark', 'soft', 'world', 'string'], use: 'note',
      play: 'C3–C5: blow across the bottle — little tone, much air. Aftertouch: harder · M1: a little more breath · wheel: opens the filter.',
      data: { waveA: 'string', levelA: 0.8, levelB: 0, excMode: 'breath', excPress: 0.42, excSpeed: 0.1, excNoise: 0.8,
        strBright: 0.5, strDecay: 0.3, cutoff: 1500, reso: 1, mx1src: 'at', mx1dst: 'excPress', mx1amt: 0.4,
        a: 0.1, d: 0.2, s: 1, r: 0.3, envCurve: 0.3, reverbMix: 0.25, reverbSize: 1.5, width: 0.2, ...WHEEL(0.3), ...MAC1('excPress', 0.25), master: 0.46 } },
    /* the Mod env in TRIGGER mode: six seconds up (pitch an octave, filter, noise) and down again, whatever the key does */
    { name: 'Riser', tags: ['noise', 'evolving', 'long', 'cinematic'], use: 'note', root: 48,
      play: 'Hold one key (C2–C3): it climbs for six seconds and falls. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', waveB: 'sawtooth', detuneA: -10, detuneB: 12, levelA: 0.5, levelB: 0.5, noise: 0.5, noiseColor: 0.3, cutoff: 300, reso: 6, filterSlope: '24',
        envmMode: 'trigger', envmA: 6, envmD: 0.5, envmS: 1, envmR: 1, envmCurve: 0.3,
        mx1src: 'envm', mx1dst: 'cutoff', mx1amt: 0.9, mx2src: 'envm', mx2dst: 'pitch', mx2amt: 1, mx3src: 'envm', mx3dst: 'lvlNoise', mx3amt: 0.5,
        a: 0.5, d: 0.5, s: 1, r: 1.5, width: 0.6, reverbMix: 0.4, reverbSize: 4, ...WHEEL(0.3), master: 1.06 } },
    { name: 'Spaceship', tags: ['metallic', 'evolving', 'drone', 'cinematic'], use: 'note', root: 48,
      play: 'C2–C4, hold a note: the ring modulator and the flanger do the rest. Wheel: opens the filter.',
      data: { ring: 0.7, waveA: 'sine', waveB: 'sine', detuneB: 35, octavesB: 2, levelA: 0.15, levelB: 0.15, cutoff: 1400, cutLfoLvl: 1200, cutLfoSpd: 0.2,
        a: 0.5, d: 0.5, s: 0.9, r: 2.0, flAmt: 0.4, flSpd: 0.3, width: 0.5, reverbMix: 0.4, ...WHEEL(0.3), master: 2.36 } },
    /* a sine ping with a pitch blip and the half-note echo at 80 bpm: the submarine; a chord
       held is pinged at random, one note every half note */
    { name: 'Sonar', tags: ['soft', 'short', 'rhythmic', 'arp', 'cinematic'], use: 'note', root: 72,
      play: 'C4–C6, one note every few seconds, or hold a chord: random pings every half note; the echo answers.',
      data: { waveA: 'sine', waveB: 'sine', octavesB: 2, levelA: 0.75, levelB: 0.25, cutoff: 2000, pitchEnvAmt: 250, pitchEnvDec: 0.06,
        arpMode: 'random', arpDiv: '1/2', arpOct: '2', arpGate: 0.3,
        a: 0.002, d: 0.4, s: 0, r: 0.4, dlyAmt: 0.55, dlySync: '1/2', bpm: 80, width: 0.4, reverbMix: 0.45, reverbSize: 4, master: 1.78 } },
    /* S&H through the matrix to the pitch (±720 ct, 5 jumps/s): a held note becomes a random melody */
    { name: 'Computer', tags: ['digital', 'random', 'rhythmic', 'cinematic'], use: 'note', root: 60,
      play: 'Hold one key (C3–C5): the computer of a 70s film. Wheel: opens the filter.',
      data: { waveA: 'square', waveB: 'sine', levelA: 0.6, levelB: 0.4, cutoff: 3000, reso: 2, freqLfoShape: 'sh', freqLfoSpd: 5,
        mx1src: 'lfoFreq', mx1dst: 'pitch', mx1amt: 0.6, a: 0.003, d: 0.1, s: 0.8, r: 0.2, dlyAmt: 0.35, dlySync: '1/8.', bpm: 120, reverbMix: 0.2, ...WHEEL(0.3), master: 0.95 } },
    { name: 'Old Radio', tags: ['dirty', 'dark', 'mono', 'classic'], use: 'note', root: 60,
      play: 'C3–C5 melodies, in mono through a tiny speaker. Wheel: opens the filter.',
      data: { waveA: 'square', pulseWidth: 0.35, waveB: 'sine', levelA: 0.75, levelB: 0.25, noise: 0.25, cutoff: 1800, morph: 0.5, reso: 5, dist: 0.4,
        ampLfoLvl: 0.15, ampLfoSpd: 0.9, width: 0, a: 0.01, d: 0.2, s: 0.8, r: 0.15, ...WHEEL(0.3), master: 1.2 } },
    /* noise through a resonant filter that the LFO sweeps slowly, the pitch of the sine wandering under it */
    { name: 'Polar Wind', tags: ['noise', 'airy', 'evolving', 'drone', 'cinematic'], use: 'note', root: 48,
      play: 'Hold one key (C2–C4) and let it blow. Wheel: opens the filter.',
      data: { noise: 0.7, waveA: 'sine', octavesA: 2, levelA: 0.95, levelB: 0.05, cutoff: 1200, reso: 12, cutLfoLvl: 900, cutLfoSpd: 0.13, morph: 0.35,
        freqLfoLvl: 15, freqLfoSpd: 0.2, freqLfoShape: 'triangle', a: 1.2, d: 0.5, s: 0.9, r: 2, panLfoLvl: 0.5, panLfoSpd: 0.2, width: 0.6,
        reverbMix: 0.3, reverbSize: 3.2, ...WHEEL(0.3), master: 1.73 } },
    /* the tremolo LFO is the wave: it swells the level and, through the matrix, opens the filter with it */
    { name: 'Ocean', tags: ['noise', 'slow', 'evolving', 'drone', 'ambient'], use: 'note', root: 48,
      play: 'Hold one key: waves every fifteen seconds. Wheel: opens the filter.',
      data: { noise: 0.8, waveA: 'sine', levelA: 1, levelB: 0, cutoff: 850, reso: 2, cutLfoLvl: 700, cutLfoSpd: 0.08, cutLfoShape: 'triangle',
        ampLfoLvl: 0.3, ampLfoSpd: 0.07, ampLfoShape: 'triangle', mx1src: 'lfoAmp', mx1dst: 'cutoff', mx1amt: 0.3,
        a: 1.5, d: 0.5, s: 0.95, r: 2.5, panLfoLvl: 0.4, panLfoSpd: 0.06, width: 0.7,
        reverbMix: 0.35, reverbSize: 3, ...WHEEL(0.3), master: 0.7 } },
    { name: 'Laser Zap', tags: ['bright', 'short', 'hard', 'digital'], use: 'note', root: 60,
      play: 'C3–C6, short notes: pew. Wheel: opens the filter.',
      data: { waveA: 'sawtooth', levelA: 1, levelB: 0, pitchEnvAmt: -2400, pitchEnvDec: 0.25, cutoff: 5020, reso: 8, a: 0, d: 0.4, s: 0.0, r: 0.2,
        dlyAmt: 0.25, dlyTime: 0.25, width: 0.3, ...WHEEL(0.3), master: 1.21 } },
  ] },
];

// Derived views: FACTORY {category: {name: data}} (library seed, scenes) and META name → entry (+ cat)
export const FACTORY = {}, META = {};
for (const c of BANK) {
  FACTORY[c.cat] = {};
  for (const p of c.presets) { FACTORY[c.cat][p.name] = p.data; META[p.name] = { ...p, cat: c.cat }; }
}
export const rootOf = m => m.root || ROOT_OF[m.cat] || 48;

// Names are unique across the whole bank -> flat lookup.
export function factoryPreset(name) {
  for (const cat in FACTORY) if (name in FACTORY[cat]) return FACTORY[cat][name];
  return null;
}

// ---------- user presets (localStorage) ----------
const LS_V1 = 'subsdj.presets.v1';       // v1: cutoff as slider position 0..1
const LS_V2 = 'subsdj.presets.v2';       // v2: engine space
export const LS_USER_KEYS = [LS_V2, LS_V1];   // what a library wipe has to forget too (they seed «★ Mine» of a new library)

// v1 -> v2: only cutoff changes space (position 0..1 -> Hz). The other
// keys already matched engine space. Idempotent (a cutoff in Hz
// is never <= 1, and a position is never > 1).
export function migrateV1(p) {
  const q = { ...p };
  if (typeof q.cutoff === 'number' && q.cutoff <= 1) q.cutoff = Math.round(posToVal(PARAMS.cutoff, q.cutoff));
  return q;
}

export function loadUser() {
  try {
    const v2 = localStorage.getItem(LS_V2);
    if (v2 !== null) return JSON.parse(v2) || {};
    const v1 = JSON.parse(localStorage.getItem(LS_V1));
    if (v1 && typeof v1 === 'object') {
      const out = {};
      for (const name in v1) out[name] = migrateV1(v1[name]);
      localStorage.setItem(LS_V2, JSON.stringify(out));   // v1 is kept as a backup copy
      return out;
    }
  } catch (e) {}
  return {};
}
export function saveUser(o) { try { localStorage.setItem(LS_V2, JSON.stringify(o)); } catch (e) {} }
