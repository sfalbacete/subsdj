/* =====================================================================
   SUBSDJ · Parts — several COMPLETE engines (AudioEngine) on the same
   AudioContext, mixed by the scene's MIXER — the model of the multitimbral
   synths (Roland Studio Sets, Korg Combis, Yamaha Performances): what is the
   SOUND travels with the preset — voices, Arp/Seq/WaveSeq, Dist · Flanger,
   chorus, tape, Recycler (its own Room, as an insert) —, and the SPACE is the
   scene's: one Delay and one Reverb (engine/Room.js) for every part, which
   the preset's own Delay Amount and Reverb Mix send to. The mixer gives each
   part a channel (level, pan, mute, solo, two sends that SCALE the preset's:
   effective send = preset's × channel's, as Korg does). A part can keep its
   OWN space instead (part.space = 'own': its delay and reverb as the preset
   has them alone, shimmer and freeze included — at the CPU of a second
   Room). The channel and the scene's Room never touch a preset; so is the
   clock (BPM, swing).
   `part()` is the engine the rack EDITS and the keyboard plays: the UI only
   talks to it (registry, keyboard, midi, seq…). With the scene off,
   part() is the usual engine (`engine`) and NOTHING changes.
   Scene = { ctx, room, parts:[{i, engine, name, presetVal, presetName,
   pan, mute, solo, level, dly, rev, zone}], S (the scene's Room state), sel,
   keyMode, conductor }.
   A scene has the parts it has — 1 to MAX_PARTS: addPart / removePart /
   resizeScene, live. A part IS its place in `parts` (and its player, the same
   place in conductor.players): removing one renumbers the ones after it.
   KEY ZONES: with keyMode 'zones' a key goes to every part whose zone
   (a range of MIDI notes) holds it — a split, or a layer where two zones
   overlap; with 'part', to the part the rack edits. The conductor
   (engine/Conductor.js) handles harmony and players.
   No persistence yet (Roadmap 4.0 · C3 «scenes»).
   ===================================================================== */
import { AudioEngine, engine as single, loadWorklets, budgetOf } from './AudioEngine.js';
import { Room, CLOCK_KEYS, BUS_KEYS } from './Room.js';
import { makeDefaultState, applyPreset, toControls, withPresetBase } from './state.js';
import { Conductor } from './Conductor.js';
import { PARAMS } from './params.js';
import { factoryPreset } from './presets.js';
import { SCENE_FORMAT, migrateScene, unreadableReason } from './legacy.js';

export { SCENE_FORMAT };   // 'subsdj-scene-v2' (the v1 ones, in Spanish, are translated by legacy.migrateScene)

// How many parts a scene may have, and how many it is born with. The ceiling is the audio thread: Web Audio
// renders a whole context on ONE thread, and every engine of it draws on one CPU budget (AudioEngine ·
// VOICE_BUDGET) — its voices, the engine with no notes (one voice) and its Room (Room.cost: a long hall weighs
// five). 16 parts with their own Rooms saturated the thread (render capacity 99.98 %, 2026-11-28): SUBSDJ is an
// instrument to design and improvise with, not a multitrack; 8 parts. (More would take another voice engine —
// one worklet per part, as Windsor does — or a context per group of parts: see docs/PLAN.md.)
export const MAX_PARTS = 8, DEF_PARTS = 4;
const REMOVE_FADE_MS = 120;   // a removed part is muted (τ 20 ms) and torn down after this: no click
let scene = null, current = single;
// The channel's sends by space: in the scene's they scale the preset's own (1 = as the preset has it); in its own
// space they send the WHOLE part (its own reverb included) to the scene's Room, so they start at 0
const SEND_DEF = { scene: { dly: 1, rev: 1 }, own: { dly: 0, rev: 0 } };
const otherSpace = m => (m === 'own' ? 'scene' : 'own');
const SCENE_ROOM = new Set([...CLOCK_KEYS, ...BUS_KEYS]);   // what the scene's Room holds: the clock and its Delay + Reverb
const TAKEN_KEYS = ['tapeSat', 'tapeWow', 'recDens', 'recSize', 'recMem', 'recRev', 'recColor', 'recPitch', 'recSync', 'recHold'];   // (old scenes) once the scene's, now each preset's

export const part = () => current;                 // the engine the rack edits / the keyboard plays
export const sceneOn = () => scene !== null;
export const getScene = () => scene;

// ---------- key zones ----------
// Who the keyboard plays. 'part': the part the rack edits (the usual). 'zones': every part whose ZONE holds
// the note — each part has a range of MIDI notes (lo..hi, both included) or none (zone.on false: only its
// player plays it). Two zones side by side are a split, two that overlap a layer; a note no zone holds is
// silent. Each part still has its own Arp / Seq / Latch on the common clock, so a hand on each zone can hold
// a latched arpeggio and play over it. The mode and the zones belong to the scene and are saved with it.
export const KEY_MODES = ['part', 'zones'];
export const NOTE_MAX = 127;
// A scene is born split at middle C: part 1 below it, part 2 from it up (on the computer keyboard, the bottom
// row and the top row); parts 3 and 4 with no keys — the room left for the players.
export const SPLIT_DEF = 60;
export const zoneDef = i => (i === 0 ? { on: true, lo: 0, hi: SPLIT_DEF - 1 } : i === 1 ? { on: true, lo: SPLIT_DEF, hi: NOTE_MAX } : { on: false, lo: 0, hi: NOTE_MAX });
const noteClamp = (v, d) => (Number.isFinite(+v) ? Math.max(0, Math.min(NOTE_MAX, Math.round(+v))) : d);
// A zone from anything (a scene file, the UI): whole notes inside 0..127, lo ≤ hi
export function cleanZone(z, def) {
  z = z || {};
  let lo = noteClamp(z.lo, def.lo), hi = noteClamp(z.hi, def.hi);
  if (lo > hi) [lo, hi] = [hi, lo];
  return { on: z.on === undefined ? def.on : !!z.on, lo, hi };
}
export const zoneHolds = (p, midi) => p.zone.on && midi >= p.zone.lo && midi <= p.zone.hi;
export const keyMode = (sc = scene) => (sc ? sc.keyMode : 'part');
export function setKeyMode(m, sc = scene) { if (sc) sc.keyMode = m === 'zones' ? 'zones' : 'part'; }
export function setPartZone(i, z, sc = scene) { const p = sc && sc.parts[i]; if (!p) return null; p.zone = cleanZone({ ...p.zone, ...z }, p.zone); return p.zone; }
// The parts (of the live scene) a key may reach right now, whatever the note: the ones a take has to listen to
export const keyParts = () => (scene && scene.keyMode === 'zones' ? scene.parts.filter(p => p.zone.on) : scene ? [scene.parts[scene.sel]] : []);
export const partOfEngine = e => (scene ? scene.parts.find(p => p.engine === e) || null : null);

// Global gestures (bend, panic): to all parts in a scene, otherwise to the single engine.
export const eachPart = fn => { if (scene) scene.parts.forEach(p => fn(p.engine)); else fn(single); };
export const setPerf = (id, v) => eachPart(e => e.setPerf(id, v));   // wheel / aftertouch / expression (0..1): to all parts, like the bend

// Keyboard / MIDI notes: the current part, or — with key zones — the parts whose zone holds the note
// (except the muted ones). The note-off goes to the SAME engines that received the
// note-on (NoteRouter): if in between the part the rack edits changes, or
// a zone does, the note is released where it is sounding. It used to go to the current part and the
// note got stuck in the other one: a voice taken forever (with several,
// voice stealing ate the player's notes) and, in mono, the player's following
// notes slid in legato over it instead of retriggering.
export class NoteRouter {
  constructor() { this.sounding = new Map(); }   // id → engines that received the noteOn
  on(id, engines, freq, vel = 1) {
    if (this.sounding.has(id)) this.off(id);     // same id twice: release the previous one wherever it is
    this.sounding.set(id, engines);
    for (const e of engines) e.noteOn(id, freq, vel);
  }
  off(id, fallback = []) {
    const targets = this.sounding.get(id) || fallback;
    this.sounding.delete(id);
    for (const e of targets) if (e.ready) e.noteOff(id);   // a torn-down engine (scene off) has nothing to release
  }
  // An engine that is going away (its part removed): the keys it holds are no longer its business
  drop(engine) { for (const [id, es] of this.sounding) if (es.includes(engine)) this.sounding.set(id, es.filter(e => e !== engine)); }
  clear() { this.sounding.clear(); }
}
const router = new NoteRouter();
const midiOf = freq => Math.round(69 + 12 * Math.log2(freq / 440));
export const keyTargets = (midi, sc = scene) => sc && sc.keyMode === 'zones' ? sc.parts.filter(p => !p.mute && zoneHolds(p, midi)).map(p => p.engine) : [sc ? sc.parts[sc.sel].engine : current];
// The tap: whoever records what is PLAYED (the players' pattern take, ui/playerControls.js) hears every live
// key here — (true, id, freq, vel, engines) / (false, id) — before it sounds; `engines` are the parts the key
// goes to (its zone's), so a take can write it down for each of them. It only listens: the note goes its usual way.
let noteTap = null;
export function setNoteTap(fn) { noteTap = fn; }
// `key`: the KEY that was pressed, when it is not the note that sounds (the keyboard's Chord: a key plays several
// notes, and all of them go where the key goes — a chord does not split across two zones)
export function playOn(id, freq, vel = 1, key = midiOf(freq)) { const to = keyTargets(key); if (noteTap) noteTap(true, id, freq, vel, to); router.on(id, to, freq, vel); }
export function playOff(id) { if (noteTap) noteTap(false, id); router.off(id, [current]); }
export function forgetSounding() { router.clear(); }   // after a general allNotesOff (panic): nothing is sounding any more

// Builds a scene on `ctx` (pure: used by enableScene and the selftest).
// states[i] = preset (PARAMS keys) that part i is born with.
// roomS = initial values of the scene's Room (clock + its Delay and Reverb); by default those of PARAMS.
// Only the clock overrides what each preset brings (a single BPM).
// n = how many parts it is born with (DEF_PARTS; 1..MAX_PARTS).
export async function createScene(ctx, states = [], { roomS = null, fb = 0.45, dlyToRev = 0.5, master = 0.7, dest = null, n = DEF_PARTS } = {}) {
  const S = makeDefaultState();
  if (roomS) for (const k of SCENE_ROOM) if (k in roomS) S[k] = roomS[k];
  S.tapeSat = S.tapeWow = 0;                                 // tape and Recycler belong to each preset: the scene's Room has none
  await loadWorklets(ctx);                                   // the Room may need the plate worklet
  // the scene's Delay and Reverb only work while some part sends to them (syncRoomOn): with every send at 0 a
  // plugged-in convolver still costs its whole IR
  const room = new Room(ctx, S, { fb, dlyToRev, master, dest: dest || ctx.destination, revOn: false, dlyOn: false });
  // …and it is part of the context's CPU budget, like the parts' engines: a fixed cost with no voices
  const budgetTerm = { engineCost: () => room.cost(), voices: new Map(), tails: new Set() };
  budgetOf(ctx).add(budgetTerm);
  const scene = { ctx, room, budgetTerm, parts: [], S, sel: 0, keyMode: 'part', roomCfg: { fb, dlyToRev, master }, adding: 0, gone: false };
  n = Math.max(1, Math.min(MAX_PARTS, Math.round(n) || DEF_PARTS));
  room.syncOn = () => syncRoomOn(scene);                   // the parts tell it when what they send changes (AudioEngine._busSync)
  for (let i = 0; i < n; i++) seat(scene, await bornEngine(scene, states[i]));
  syncRoomOn(scene);
  scene.conductor = new Conductor(scene, { seed: 1 });   // harmony + players + arrangement (C2/C3)
  return scene;
}
// A part's engine, born with `state` (PARAMS keys) on the scene's context, into the scene's mixer
async function bornEngine(sc, state, space = 'scene') {
  const e = new AudioEngine();
  e.S = applyPreset(makeDefaultState(), state || {});
  for (const k of CLOCK_KEYS) e.S[k] = sc.S[k];   // one clock; everything else in the preset is the part's own
  await e.init(sc.ctx, { bus: sc.room, space });
  e.harmony = () => sc.conductor.harmony;   // the Seq by «harmony» degrees (5.2)
  return e;
}
// …and its place at the end of the scene
function seat(sc, e) {
  const i = sc.parts.length;
  // the mixer's channel — level (1 = 0 dB over the preset's own Master), pan, mute, solo and the sends to the scene's
  // Delay and Reverb — belongs to the SCENE: it never touches the part's preset
  // dly / rev: the channel's sends in the part's space; alt: the ones it keeps for the other space (see setPartSpace)
  const p = { i, engine: e, name: 'Part ' + (i + 1), presetVal: '', presetName: '', label: '', pan: 0, mute: false, solo: false, level: 1,
              space: e.space, ...SEND_DEF[e.space], alt: { ...SEND_DEF[otherSpace(e.space)] }, zone: zoneDef(i) };
  sc.parts.push(p);
  return p;
}

// ---------- a scene has the parts it has ----------
// One more part, at the end, born with `state` (the UI passes Init) and with its player (off). Live: the
// scene goes on playing while the engine is born. → the part, or null (the scene is full, or it was
// turned off meanwhile). The cap counts the ones still being born: two quick «+» cannot go past it.
export async function addPart(state = {}, sc = scene) {
  if (!sc || sc.gone || sc.parts.length + sc.adding >= MAX_PARTS) return null;
  sc.adding++;
  let e; try { e = await bornEngine(sc, state); } finally { sc.adding--; }
  if (sc.gone) { e.dispose(); return null; }
  const p = seat(sc, e);
  sc.conductor.addPlayer(p);
  syncRoomOn(sc);
  return p;
}
// Takes part i out, with its player (whose take, held notes and pending keys end there). The parts after it
// move down one place — and so do their players, the part the rack edits and what the keys play. Never the
// last one left. Live, the part is muted and torn down a moment later (its tails would click otherwise).
// → false if there is nothing to remove. Whoever keeps things BY INDEX (the UI) must renumber them too.
export function removePart(i, sc = scene) {
  const p = sc && sc.parts[i];
  if (!p || sc.parts.length <= 1) return false;
  const e = p.engine;
  sc.conductor.removePlayer(i);
  if (sc === scene) router.drop(e);
  e.allNotesOff();
  if (e.offline) e.dispose(); else { e.setMute(true); setTimeout(() => e.dispose(), REMOVE_FADE_MS); }
  sc.parts.splice(i, 1);
  sc.parts.forEach((q, k) => { q.i = k; q.name = 'Part ' + (k + 1); });
  if (i < sc.sel) sc.sel--; else if (sc.sel >= sc.parts.length) sc.sel = sc.parts.length - 1;
  if (sc === scene) current = sc.parts[sc.sel].engine;
  applyMutes(sc);                                            // the one removed may have been the only solo
  syncRoomOn(sc);
  return true;
}
// The scene with exactly n parts (1..MAX_PARTS): the last ones go, or new ones are born with `born`
export async function resizeScene(n, born = {}, sc = scene) {
  if (!sc) return 0;
  n = Math.max(1, Math.min(MAX_PARTS, Math.round(n) || sc.parts.length));
  while (sc.parts.length > n) removePart(sc.parts.length - 1, sc);
  while (sc.parts.length < n) if (!(await addPart(born, sc))) break;
  return sc.parts.length;
}
// How many parts a scene FILE asks for (null: not a scene we read — applySceneJSON will say why). Whoever
// loads a file sizes the scene first (resizeScene is async: engines are born) and applies it afterwards.
export function scenePartCount(j) {
  j = migrateScene(j);
  if (!j || j.format !== SCENE_FORMAT || !Array.isArray(j.parts) || !j.parts.length) return null;
  return Math.min(MAX_PARTS, j.parts.length);
}

// Applies a state (PARAMS keys) to a LIVE engine without going through the UI —
// the equivalent of loadState for the parts the rack is not editing. The
// clock is skipped (it belongs to the scene).
export function applyStateToEngine(e, state) {
  for (const k in state) {
    const p = PARAMS[k]; if (!p || CLOCK_KEYS.has(k)) continue;
    const t = p.t || k;
    if (t.includes('.')) { const [o, kk] = t.split('.'); e.setOsc(o, kk, state[k]); }
    else e.set(k, state[k]);
  }
}

// What a part is CALLED. A part holds its whole sound (its state), so it doesn't need the preset it came
// from; `presetName` / `presetVal` only remember that preset, to mark it in the selector if you still have
// it. `label` is the part's own name, given by hand and saved with the scene: it wins over the preset's,
// and loading another preset into the part clears it (the part is called after what it holds again).
export const partLabel = p => p.label || p.presetName || 'Init';
// A part's colour is its PLACE's: part 3 is always the same hue, in every scene. Sixteen hues 22.5° apart, taken
// in steps of seven so that neighbours are far from each other. The theme sets saturation and lightness (--part-s/-l).
export const partHue = i => (190 + i * 157.5) % 360;

// ---------- the SCENE as JSON: Room + conductor (seed, harmony, arrangement, players) + parts ----------
export function sceneToJSON(sc) {
  const room = {}; for (const k of SCENE_ROOM) room[k] = sc.S[k];
  return {
    format: SCENE_FORMAT, name: sc.name || undefined, date: new Date().toISOString(),   // the name travels with the scene (an exported one used to come back as «Imported scene»)
    mix: MIX_REV,   // the mixer's channels are the scene's; each part has a space, the scene's or its own (see migrateMix)
    room: { ...room, ...sc.roomCfg },
    conductor: sc.conductor.toJSON(),
    parts: sc.parts.map(p => ({ name: p.presetName, label: p.label || undefined, presetVal: p.presetVal, pan: p.pan, mute: p.mute, solo: p.solo || undefined, level: p.level, space: p.space, dly: p.dly, rev: p.rev, alt: { ...p.alt }, zone: { ...p.zone }, state: toControls(p.engine.S) })),
    keys: sc.sel + 1,   // the part the keyboard plays (1-N): a scene can reserve one for the player
    keyMode: sc.keyMode,   // 'part' (that one) | 'zones' (each part's `zone`: { on, lo, hi } in MIDI notes)
  };
}
// Scenes from before the mixer had channels (no `mix` mark): there was ONE Room for all the parts — each part's
// Delay · Amount and Reverb · Mix were its SENDS to it, its Master the fader, and the tape and the Recycler worked on
// the whole mix. So that they sound as they did: the sends move to the channel (and the part's own delay and reverb
// stay silent), the old Room becomes the scene's, and its tape and Recycler settings go into every part.
// mix 2 (2026-11-27/28, never released): every part had its own delay and reverb and the channel sent its whole
// output to the scene's Room — today's 'own' space, so those scenes load with every part in it, as they sounded.
// mix 3: each part has a space; by default the scene's (the preset's Delay / Reverb are its sends to the scene's).
// Scenes from before (2.2.0 and older) had ONE Room that every part's Delay Amount / Reverb Mix sent to: the
// scene's space, with the channel at 1 — they keep their preset's amounts — and the old Room's tape and Recycler
// settings go into every part (each preset's now).
const MIX_REV = 3;
function partState(pj) {
  if (pj.state) return pj.state;
  return pj.preset ? { ...(factoryPreset(pj.preset) || {}), ...(pj.settings || {}) } : null;
}
function migrateMix(j) {
  if (!j || j.mix === MIX_REV || !Array.isArray(j.parts)) return j;
  if (j.mix === 2) return { ...j, mix: MIX_REV, parts: j.parts.map(pj => ({ ...pj, space: 'own', alt: { ...SEND_DEF.scene } })) };
  const room = j.room || {}, taken = {};
  for (const k of TAKEN_KEYS) if (k in room) taken[k] = room[k];
  return { ...j, mix: MIX_REV, parts: j.parts.map(pj => {
    const st = partState(pj); if (!st) return pj;
    const { preset, settings, ...rest } = pj;
    return { ...rest, name: pj.name || preset, presetVal: pj.presetVal || (preset ? 'f:' + preset : undefined),
             level: 1, space: 'scene', ...SEND_DEF.scene, alt: { ...SEND_DEF.own }, state: { ...withPresetBase(st), ...taken } };
  }) };
}
// A part may come with a full `state` (exported scene) or with a
// factory `preset` + `settings` (hand-written scenes, like the demo).
// It applies the file to the parts the scene HAS (it is synchronous): to load a file with another number
// of parts, size the scene first — await resizeScene(scenePartCount(j)).
export function applySceneJSON(sc, j) {
  j = migrateScene(j);   // those up to 1.3.0, in Spanish
  if (j && j.format === SCENE_FORMAT) j = migrateMix(j);
  if (!j || j.format !== SCENE_FORMAT) throw new Error(unreadableReason(j) || 'not a SUBSDJ scene (' + SCENE_FORMAT + ')');
  if (typeof j.name === 'string' && j.name) sc.name = j.name;
  const s = j.room || {};
  for (const k of SCENE_ROOM) if (k in s) sc.room.set(k, s[k]);
  if (typeof s.fb === 'number') { sc.roomCfg.fb = s.fb; sc.room.setFeedback(s.fb); }
  if (typeof s.dlyToRev === 'number') { sc.roomCfg.dlyToRev = s.dlyToRev; sc.room.setDlyToRev(s.dlyToRev); }
  if (typeof s.master === 'number') { sc.roomCfg.master = s.master; sc.room.setMaster(s.master); }
  (j.parts || []).forEach((pj, i) => {
    const p = sc.parts[i]; if (!p) return;
    const st = partState(pj);
    const space = pj.space === 'own' ? 'own' : 'scene';
    p.space = space; p.engine.setSpace(space);   // first: the state's Delay / Reverb go where its space says
    p.alt = { ...SEND_DEF[otherSpace(space)], ...(pj.alt || {}) };
    if (st) { p.engine.allNotesOff(); applyStateToEngine(p.engine, { ...toControls(makeDefaultState()), ...withPresetBase(st) }); }   // clean base + state (over the preset base)
    p.presetName = pj.name || pj.preset || p.presetName;
    p.label = typeof pj.label === 'string' ? pj.label : '';
    p.presetVal = pj.presetVal || (pj.preset ? 'f:' + pj.preset : p.presetVal);
    if (typeof pj.pan === 'number') { p.pan = pj.pan; p.engine.setPan(pj.pan); }
    p.mute = !!pj.mute; p.solo = !!pj.solo;
    p.level = typeof pj.level === 'number' ? pj.level : 1; p.engine.setLevel(p.level);
    p.dly = typeof pj.dly === 'number' ? pj.dly : SEND_DEF[space].dly; p.engine.setSend('dly', p.dly);
    p.rev = typeof pj.rev === 'number' ? pj.rev : SEND_DEF[space].rev; p.engine.setSend('rev', p.rev);
    p.zone = cleanZone(pj.zone, zoneDef(i));   // scenes from before the zones: the split a scene is born with
  });
  sc.parts.forEach((p, i) => { if (!(j.parts || [])[i]) p.zone = zoneDef(i); });
  syncRoomOn(sc);
  applyMutes(sc);
  sc.keyMode = j.keyMode === 'zones' ? 'zones' : 'part';
  if (j.conductor) sc.conductor.fromJSON(j.conductor);
  // «keys»: the part reserved for the player (its player is usually off); the rack edits it and the keyboard plays it
  if (j.keys >= 1 && sc.parts[j.keys - 1]) { sc.sel = j.keys - 1; if (sc === scene) current = sc.parts[sc.sel].engine; }
}

// Turns on Parts mode on the single engine's context. Part 1
// inherits the sound that was there, whole — its own delay, reverb, Recycler and tape included; the single engine is
// muted and stays alive to come back to.
// born: the preset the other parts are born with (the UI passes Init, the blank page; {} = the neutral)
// n: how many parts the scene starts with (more or fewer afterwards: addPart / removePart)
// The scene's Room as it is born from the rack: its settings, and a NEUTRAL master (1 = 0 dB). Part 1
// keeps the preset's Master as its fader, so it sounds exactly as it did with Parts off. The scene master
// used to start at the preset's Master as well: the part came out at Master² — with the makeups presets
// carry since 1.1.0 (up to ×4), up to +12 dB the moment Parts went on, and a ×0.47 one 7 dB quieter
// (measured by Sergio's ear and then by the selftest, 2026-11-07). Scene files bring their own master.
// (since the mixer has channels: the scene's Room takes only the CLOCK from the rack — its Delay and Reverb are
// born at their defaults with every send at 0, so turning Parts on changes nothing you hear.)
export const sceneFromRack = S => ({ roomS: { bpm: S.bpm, swing: S.swing }, master: 1 });
// Tears a scene down: the conductor stops, every part's engine (with its own Room) and the scene's Room go.
// Whoever builds scenes offline (the selftest) must call it too: a scene is five Rooms, and they pile up.
export function disposeScene(sc) {
  if (!sc || sc.gone) return;
  sc.conductor.stop(); sc.gone = true;   // a part still being born (addPart) finds out and does not join
  for (const p of sc.parts) p.engine.dispose();
  sc.room.dispose();
  budgetOf(sc.ctx).delete(sc.budgetTerm);
}
export async function enableScene(born = {}, n = DEF_PARTS) {
  if (scene) return scene;
  if (!single.ready) throw new Error('the audio is not ready yet');
  const S = single.S;
  scene = await createScene(single.ctx, Array.from({ length: n }, (_, i) => (i ? born : toControls(S))), { ...sceneFromRack(S), n });
  single.allNotesOff(); router.clear();
  single.room.setMaster(0);
  single.room.setRevOn(false);                               // silent under the scene: its reverb would still cost its IR
  current = scene.parts[0].engine;
  return scene;
}
export function disableScene() {
  if (!scene) return;
  disposeScene(scene);
  scene = null; current = single; router.clear();
  single.room.setMaster(single.S.master);
  single.room.setRevOn(single.S.reverbMix > 0);
}
export function selectPart(i) { if (!scene || !scene.parts[i]) return; scene.sel = i; current = scene.parts[i].engine; }
// Mute and solo: with any part soloed, only the soloed ones sound (a soloed part that is also muted stays silent)
export const partSilent = (p, sc = scene) => p.mute || (sc.parts.some(q => q.solo) && !p.solo);
function applyMutes(sc = scene) { if (sc) for (const p of sc.parts) p.engine.setMute(partSilent(p, sc)); }
export function setPartMute(i, on) { const p = scene && scene.parts[i]; if (!p) return; p.mute = !!on; applyMutes(); }
export function setPartSolo(i, on) { const p = scene && scene.parts[i]; if (!p) return; p.solo = !!on; applyMutes(); }
export function setPartLevel(i, v) { const p = scene && scene.parts[i]; if (!p) return; p.level = v; p.engine.setLevel(v); }
export function setPartSend(i, which, v, sc = scene) { const p = sc && sc.parts[i]; if (!p || (which !== 'dly' && which !== 'rev')) return; p[which] = v; p.engine.setSend(which, v); syncRoomOn(sc); }
// The scene's Reverb works while some part sends to it, or to the Delay whose echoes it reverberates; the Delay,
// from the first send on (and then it stays: its echoes ring out). Off, what is in the reverb rings out too.
export function syncRoomOn(sc = scene) {
  if (!sc || sc.gone) return;
  const dly = sc.parts.some(p => p.engine.sceneSend('dly') > 0);
  if (dly) sc.room.ensureDly();
  sc.room.setRevOn(sc.parts.some(p => p.engine.sceneSend('rev') > 0) || (dly && sc.roomCfg.dlyToRev > 0));
}
// A part's space, live: 'scene' (the preset's Delay / Reverb send to the scene's) or 'own' (its own delay and
// reverb). The channel's sends mean something else in each, so each space keeps its own pair (p.alt holds the other).
export function setPartSpace(i, mode, sc = scene) {
  const p = sc && sc.parts[i];
  if (!p || (mode !== 'scene' && mode !== 'own') || mode === p.space) return;
  const keep = { dly: p.dly, rev: p.rev };
  p.dly = p.alt.dly; p.rev = p.alt.rev; p.alt = keep; p.space = mode;
  p.engine.setSpace(mode);
  p.engine.setSend('dly', p.dly); p.engine.setSend('rev', p.rev);
  syncRoomOn(sc);
}
export function setPartPan(i, v)   { const p = scene && scene.parts[i]; if (!p) return; p.pan = v; p.engine.setPan(v); }
