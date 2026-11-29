/* =====================================================================
   SUBSDJ · Parts UI: «Parts» button and 1-N selector in the header +
   «Part Mixer» module. Switching the scene on creates 4 engines on the same
   context, each with its whole preset (engine/parts.js); the rack then
   edits the chosen part (syncControls dumps its state without cutting its
   notes). A scene has the parts it has, 1 to MAX_PARTS: «+ Part» in the
   module's title adds one (Init, and the rack goes to it), the × of a strip
   removes that part — the ones after it move down a place. Up to DENSE_FROM
   parts the strips are the wide ones (four knobs in a row); with more they
   go compact (name over K · M, knobs two by two): the module never grows.
   The Part Mixer gives each part a CHANNEL — Level (0 dB = the preset as it
   is), Pan, the sends to the scene's Delay and Reverb, M (mute), S (solo),
   O (own space) — that belongs to the scene and never touches the part's
   preset. In the scene's space (the usual one) the sends SCALE the preset's
   own Delay Amount / Reverb Mix (1 = as the preset has it); with O lit the
   part keeps its own delay and reverb and the sends take its whole output; and the
   Room column: the scene's master and who the KEYS play: the part the
   rack edits, or each part its key zone (K on a strip = the part has one;
   the zones are drawn over the keyboard, ui/zones.js).
   «Room Delay» and «Room Reverb» (Sequencing) are the scene's own effects,
   the ones the sends go to: the same parameters as a preset's Delay and
   Reverb, another set of values. Design's modules are always the preset's.
   ===================================================================== */
import { part, sceneOn, getScene, enableScene, disableScene, selectPart, setPartMute, setPartSolo, setPartPan, setPartLevel, setPartSend, keyMode, setKeyMode, setPartZone, partLabel, partHue, addPart, removePart, MAX_PARTS, syncRoomOn, setPartSpace } from '../engine/parts.js';
import { refreshDeps } from './deps.js';
import { makeDefaultState, applyPreset, toControls } from '../engine/state.js';
import { CLOCK_KEYS } from '../engine/Room.js';
import { closeEdit, partRemoved } from './history.js';
import { CONTROLS, syncControls } from './registry.js';
import { attachKnob } from './knobs.js';
import { PARAMS } from '../engine/params.js';
import { panic, releaseHeldKeys } from './keyboard.js';
import { MAX_NAME } from '../engine/library.js';
import { currentPreset, markPreset, markPresetByName, initItem, initData } from './presetBank.js';
import { sceneEdited, soloPreset } from './session.js';
import { saveSceneToLibrary } from './playerControls.js';
import { askConfirm } from './confirm.js';
import { Player } from '../engine/Player.js';

// The strip's label: «N · name (Player mode)» — no brackets while the player is off
const MODE_NAME = { pulse: 'Pulse', chord: 'Chord', melody: 'Melody', root: 'Root', pattern: 'Pattern' };
const stripName = (sc, i, p) => { const m = MODE_NAME[sc.conductor.players[i]?.cfg.mode]; return (i + 1) + ' · ' + partLabel(p) + (m ? ' (' + m + ')' : ''); };

const DENSE_FROM = 16;   // more parts than this: dense strips, and handles with the number alone
const $ = id => document.getElementById(id);
let strips = [], silent = false;

const knobHtml = lab => `<div class="ctl"><div class="knob"><div class="ind"></div></div><div class="lab">${lab}</div><div class="val"></div></div>`;
const dbFmt = v => (v <= 0.0005 ? '−∞' : ((v = 20 * Math.log10(v)), (v >= 0.05 ? '+' : '') + (Math.abs(v) < 0.05 ? '0.0' : v.toFixed(1))) + ' dB');
const LEVEL = { min: 0, max: 2, fmt: dbFmt };   // the channel's fader: 1 = 0 dB over the preset's own Master, up to +6 dB
const panFmt = v => v < -0.02 ? 'L' + Math.round(-v * 100) : v > 0.02 ? 'R' + Math.round(v * 100) : 'C';

function buildStrips() {
  const host = $('mixStrips'), sc = getScene();
  host.innerHTML = ''; strips = []; silent = true;   // knobs fire onChange when created: don't rewrite the engine
  host.classList.toggle('dense', sc.parts.length > DENSE_FROM); $('partSel').classList.toggle('many', sc.parts.length > DENSE_FROM);
  $('partSel').innerHTML = sc.parts.map((_, i) => '<button data-p="' + i + '" style="--ph:' + partHue(i) + '"><b>' + (i + 1) + '</b><span class="hn"></span>' + (sc.parts.length > 1 ? '<i class="pdel" title="Remove this part (asks first if it has anything of yours)">×</i>' : '') + '</button>').join('');   // the handles: number · name · ×
  paintAdd();
  sc.parts.forEach((p, i) => {
    const div = document.createElement('div');
    div.className = 'strip'; div.dataset.i = i; div.style.setProperty('--ph', partHue(i));
    div.innerHTML =
      `<button class="pname"></button><div class="scol">` +
      `<div class="row tight">${knobHtml('Reverb')}${knobHtml('Delay')}${knobHtml('Pan')}${knobHtml('Level')}</div>` +
      `<div class="sbtn"><button class="mute zkey" title="Key zone: with Keys · Zones, the keys in its zone play this part">K</button>` +
      `<button class="mute" data-m title="Mute the part">M</button>` +
      `<button class="mute solo" data-s title="Solo: only the soloed parts sound">S</button>` +
      `<button class="mute spc" data-o>O</button></div></div>`;   // a desk's strip: sends on top, Level at the bottom, K · M · S at the foot
    host.appendChild(div);
    const [kRev, kDly, kPan, kLevel] = div.querySelectorAll('.knob');
    const st = {
      div,
      // the CHANNEL is the scene's: none of these writes the part's preset
      level: attachKnob(kLevel, { ...LEVEL, def: p.level }, v => { if (!silent) setPartLevel(i, v); }),
      dly:   attachKnob(kDly, { min: 0, max: 1, def: p.dly, act: true }, v => { if (!silent) setPartSend(i, 'dly', v); }),
      rev:   attachKnob(kRev, { min: 0, max: 1, def: p.rev, act: true }, v => { if (!silent) setPartSend(i, 'rev', v); }),
      pan:   attachKnob(kPan, { min: -1, max: 1, def: p.pan, fmt: panFmt }, v => { if (!silent) setPartPan(i, v); }),
    };
    strips.push(st);
    div.querySelector('button.pname').addEventListener('click', () => choose(i));
    div.querySelector('button.pname').addEventListener('dblclick', () => renamePart(i));
    div.querySelector('.pdel')?.addEventListener('click', e => { e.stopPropagation(); e.currentTarget.blur(); removeAt(i); });
    div.querySelector('.zkey').addEventListener('click', e => { e.currentTarget.blur(); releaseHeldKeys(); setPartZone(i, { on: !p.zone.on }); zonesChanged(); });
    div.querySelector('[data-m]').addEventListener('click', e => { e.currentTarget.blur(); setPartMute(i, !p.mute); paintMutes(); });
    div.querySelector('[data-s]').addEventListener('click', e => { e.currentTarget.blur(); setPartSolo(i, !p.solo); paintMutes(); });
    div.querySelector('[data-o]').addEventListener('click', e => { e.currentTarget.blur(); setPartSpace(i, p.space === 'own' ? 'scene' : 'own'); buildStrips(); refreshDeps(); });
    paintSpace(div, p);
  });
  // Room column: the scene's master and who the keys play (its Delay and Reverb have their own modules: buildRoom)
  const room = document.createElement('div');
  room.className = 'strip room';
  room.innerHTML = `<div class="pname static">Room</div><div class="scol">` +
    `<div class="row tight">${knobHtml('Master')}</div>` +
    `<div class="keysel" title="Who the keys play — Part: the part in the rack · Zones: every part whose zone holds the note"><span class="lab">Keys</span>` +
    `<div class="seg" id="keyModeSel"><button type="button" data-km="part">Part</button><button type="button" data-km="zones">Zones</button></div></div></div>`;
  host.appendChild(room);
  attachKnob(room.querySelector('.knob'), { ...PARAMS.master, def: sc.roomCfg.master }, v => { sc.roomCfg.master = v; sc.room.setMaster(v); });
  room.querySelectorAll('#keyModeSel button').forEach(b => b.addEventListener('click', () => {
    b.blur(); if (keyMode() === b.dataset.km) return;
    releaseHeldKeys();                                // a held key would be released in the parts it went to anyway (NoteRouter): let go of it cleanly
    setKeyMode(b.dataset.km); zonesChanged();
    say(b.dataset.km === 'zones' ? 'Keys · Zones: each part plays the keys inside its zone (the bars over the keyboard)' : 'Keys · Part: the keys play the part the rack edits');
  }));
  silent = false;
  buildRoom(sc);
  refreshNames(); paintZones(); paintMutes();
}

// Mute and solo: a part silenced by someone else's solo is dimmed like a muted one
// The part's space, on its strip: O lit = its own delay and reverb; and what the two sends mean in each
const SPACE_TIP = {
  scene: { o: "Own space (off): the part sends to the scene's Delay and Reverb · on: its own (more CPU)",
           Reverb: "Reverb send: the preset's Reverb Mix into the scene's Reverb (1 = as is)",
           Delay: "Delay send: the preset's Delay Amount into the scene's Delay (1 = as is)" },
  own: { o: "Own space (on): the preset's own delay and reverb · off: the scene's (less CPU)",
         Reverb: "Reverb send: the whole part, its own reverb included, into the scene's Reverb",
         Delay: "Delay send: the whole part, its own effects included, into the scene's Delay" },
};
function paintSpace(div, p) {
  const t = SPACE_TIP[p.space], o = div.querySelector('[data-o]');
  o.classList.toggle('on', p.space === 'own'); o.title = t.o;
  div.querySelectorAll('.ctl').forEach(c => { const lab = c.querySelector('.lab').textContent; if (t[lab]) c.title = t[lab]; });
}
function paintMutes() {
  const sc = getScene(); if (!sc) return;
  const anySolo = sc.parts.some(p => p.solo);
  sc.parts.forEach((p, i) => { const d = strips[i] && strips[i].div; if (!d) return;
    d.querySelector('[data-m]').classList.toggle('on', p.mute); d.querySelector('[data-s]').classList.toggle('on', p.solo);
    d.classList.toggle('muted', p.mute || (anySolo && !p.solo)); });
}

// THE SCENE'S ROOM (Sequencing): the Delay and the Reverb every part's channel sends to. The same parameters as a
// preset's own (engine/params.js gives travel and format), but the scene's values — they live in the scene's Room
// and are saved with the scene. Built with the strips: a scene loaded brings its own.
const ROOM_SEL = {
  dlySync: [['free', 'Free'], ['1/8', '1/8'], ['1/8.', '1/8.'], ['1/4', '1/4'], ['1/4.', '1/4.'], ['1/2', '1/2']],
  reverbType: [['hall', 'Hall'], ['plate', 'Plate']],
  shimInt: [['+12', '+12'], ['+7', '+7'], ['+5', '+5'], ['-12', '−12']],
};
function buildRoom(sc) {
  const S = sc.S, room = sc.room;
  const knob = (lab, key) => `<div class="ctl" data-rk="${key}"><div class="knob"><div class="ind"></div></div><div class="lab">${lab}</div><div class="val"></div></div>`;
  const sel = (lab, key) => `<label class="rsel"><span class="fieldlab">${lab}</span><select data-rs="${key}">${ROOM_SEL[key].map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>`;
  const fill = (id, html) => { const b = $(id); if (b) b.innerHTML = html; return b; };
  const dly = fill('roomDelayBody', `<div class="row tight">${knob('Time', 'dlyTime')}${knob('Fdbk', 'fb')}${knob('→ Reverb', 'dlyToRev')}</div>` +
    `<div class="row tight">${knob('Damp', 'dlyDamp')}${knob('Wow', 'dlyWow')}${knob('Sat', 'dlySat')}</div>` + `<div class="hrow">${sel('Sync', 'dlySync')}</div>`);
  const rev = fill('roomReverbBody', `<div class="row tight">${knob('Size', 'reverbSize')}${knob('Damp', 'reverbDamp')}${knob('Predelay', 'reverbPre')}</div>` +
    `<div class="row tight">${knob('Shimmer', 'shimAmt')}<div class="rcol">${sel('Type', 'reverbType')}${sel('Interval', 'shimInt')}<button type="button" class="btn" id="roomFreeze" title="Freeze (Plate only): the tail stays for as long as you like, with the input closed">❄ Freeze</button></div></div>`);
  if (!dly || !rev) return;
  const cfgOf = { fb: { min: 0, max: PARAMS.dlyFb.max, fmt: PARAMS.dlyFb.fmt, act: true }, dlyToRev: { min: 0, max: 1, act: true } };
  for (const c of [...dly.querySelectorAll('[data-rk]'), ...rev.querySelectorAll('[data-rk]')]) {
    const key = c.dataset.rk, el = c.querySelector('.knob');
    if (key === 'fb') attachKnob(el, { ...cfgOf.fb, def: sc.roomCfg.fb }, v => { sc.roomCfg.fb = v; room.setFeedback(v); });   // above 1 the echo runs away
    else if (key === 'dlyToRev') attachKnob(el, { ...cfgOf.dlyToRev, def: sc.roomCfg.dlyToRev }, v => { sc.roomCfg.dlyToRev = v; room.setDlyToRev(v); syncRoomOn(sc); });
    else attachKnob(el, { ...PARAMS[key], def: S[key] }, v => { if (S[key] !== v) room.set(key, v); });
  }
  const fz = $('roomFreeze'), paintFz = () => { fz.classList.toggle('on', !!room.frozen); fz.disabled = S.reverbType !== 'plate'; };
  for (const s of [...dly.querySelectorAll('[data-rs]'), ...rev.querySelectorAll('[data-rs]')]) {
    const key = s.dataset.rs; s.value = S[key];
    s.addEventListener('change', () => { room.set(key, s.value); s.blur(); paintFz(); });
  }
  fz.addEventListener('click', () => { fz.blur(); room.setFreeze(!room.frozen); paintFz(); });
  document.addEventListener('freeze-changed', () => { if (getScene() === sc) paintFz(); });
  paintFz();
}

// Key zones: the K of each strip and the Room's selector follow the scene (a scene loaded, a session restored, the
// zone bars over the keyboard). Whoever changes a zone or the mode announces it with 'zones-changed'.
const zonesChanged = () => document.dispatchEvent(new CustomEvent('zones-changed'));
function paintZones() {
  const sc = getScene(); if (!sc || !strips.length) return;
  const zones = sc.keyMode === 'zones';
  sc.parts.forEach((p, i) => { const k = strips[i] && strips[i].div.querySelector('.zkey'); if (k) { k.classList.toggle('on', p.zone.on); k.classList.toggle('idle', !zones); } });
  document.querySelectorAll('#keyModeSel button').forEach(b => b.classList.toggle('active', b.dataset.km === sc.keyMode));
}

// Rename a part: double click on its name → a field in its place. Enter or leaving it keeps the name, Escape
// doesn't; empty (or the preset's own name) goes back to the preset's name. The link to the preset is not
// touched: the selector still marks it and Save still writes over it.
function renamePart(i) {
  const sc = getScene(), p = sc && sc.parts[i], btn = p && strips[i].div.querySelector('button.pname');
  if (!btn || btn.hidden) return;
  const inp = document.createElement('input');
  inp.className = 'pname pname-edit'; inp.maxLength = MAX_NAME; inp.value = partLabel(p); inp.spellcheck = false;
  let done = false;
  const end = keep => {
    if (done) return; done = true;
    if (keep) { const v = inp.value.trim(); p.label = v && v !== p.presetName ? v : ''; }
    inp.remove(); btn.hidden = false; refreshNames();
    document.dispatchEvent(new CustomEvent('part-renamed', { detail: { i } }));
  };
  inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') end(true); else if (e.key === 'Escape') end(false); });   // typing a name is not playing, and Escape here is not panic
  inp.addEventListener('keyup', e => e.stopPropagation());
  inp.addEventListener('blur', () => end(true));
  btn.hidden = true; btn.before(inp); inp.focus(); inp.select();
}

function refreshNames() {
  const sc = getScene(); if (!sc) return;
  sc.parts.forEach((p, i) => {
    const st = strips[i]; if (!st) return;   // strips being rebuilt
    const b = st.div.querySelector('button.pname'), name = (i + 1) + ' · ' + partLabel(p), h = document.querySelector('#partSel button[data-p="' + i + '"]');
    if (h) { h.querySelector('.hn').textContent = partLabel(p); h.title = name + ' — click: the rack edits this part'; }
    const full = stripName(sc, i, p);
    b.textContent = full;   // (a compact strip cuts it short: the whole name is in the tooltip)
    b.title = full + ' — click: edit in the rack · double click: rename';
    st.div.classList.toggle('cur', i === sc.sel);
  });
  document.querySelectorAll('#partSel button').forEach(b => b.classList.toggle('active', +b.dataset.p === sc.sel));
  document.body.style.setProperty('--ph', partHue(sc.sel));   // whatever speaks of «the part the rack edits» wears its colour (CSS: --pc)
}

// The rack shows the part the scene has chosen (without cutting its notes), and the selector its preset
function showPart() {
  const sc = getScene(), p = sc.parts[sc.sel];
  syncControls(part().S);
  if (p.presetVal) markPreset(p.presetVal);
  if (!currentPreset() && p.presetName) markPresetByName(p.presetName);   // scenes from before the Library ('f:Name'): by name
  refreshNames();
}
function choose(i) {
  const sc = getScene(); if (!sc || i === sc.sel) return;
  document.dispatchEvent(new CustomEvent('part-changing', { detail: { from: sc.sel, to: i } }));   // BEFORE the rack moves: a Seq Rec take ends on the part that recorded it
  selectPart(i);
  showPart();
  say('Part ' + (i + 1) + ' · ' + partLabel(sc.parts[i]));
  document.dispatchEvent(new CustomEvent('part-changed', { detail: { i } }));   // the Player module follows the part
}

// ---------- a scene has the parts it has: + Part · × ----------
// «+ Part» lives in the module's title (a strip-sized «+» would take the room of a knob from four wide strips).
// It stays in place with Parts off or the scene full, dimmed, and its tooltip says why.
function paintAdd() {
  const b = $('partAdd'); if (!b) return;
  const sc = getScene(), full = !!sc && sc.parts.length >= MAX_PARTS;
  b.setAttribute('aria-disabled', !sc || full ? 'true' : 'false');
  b.title = !sc ? 'Add a part to the scene — «Parts» is off (the layers icon in the header)'
    : full ? 'The scene is full: ' + MAX_PARTS + ' parts'
    : 'Add a part (' + sc.parts.length + ' of up to ' + MAX_PARTS + '), starting on Init';
}
const resized = () => { buildStrips(); document.dispatchEvent(new CustomEvent('parts-resized')); };   // zones, deps… bring themselves up to date
let adding = false;
async function addOne() {
  const sc = getScene(); if (!sc || adding || sc.parts.length >= MAX_PARTS) return;
  adding = true;
  let p; try { p = await addPart(initData()); } finally { adding = false; }
  if (!p || getScene() !== sc) return;        // full, or Parts went off while the engine was being born
  const init = initItem(); if (init) { p.presetVal = init.id; p.presetName = init.name; }
  resized();
  choose(p.i);                                // a part is added to work on it
  say('Part ' + (p.i + 1) + ' added (' + sc.parts.length + ' of up to ' + MAX_PARTS + ')');
}
// Is the part as it was born — Init, centered, unnamed, its player off and with no loop? Then there is
// nothing to ask before removing it.
function pristine(sc, i) {
  const p = sc.parts[i], pl = sc.conductor.players[i];
  if (p.label || p.pan || p.solo || p.level !== 1 || p.dly || p.rev || (pl && (pl.cfg.mode !== 'off' || pl.cfg.pat))) return false;
  const ref = toControls(applyPreset(makeDefaultState(), initData())), cur = toControls(p.engine.S);
  for (const k in ref) {
    if (CLOCK_KEYS.has(k)) continue;
    const a = ref[k], b = cur[k];
    if (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) > 1e-6 * Math.max(1, Math.abs(a)) : JSON.stringify(a) !== JSON.stringify(b)) return false;
  }
  return true;
}
async function removeAt(i) {
  let sc = getScene(); const p = sc && sc.parts[i];
  if (!p || sc.parts.length <= 1) return;
  if (asking && !pristine(sc, i)) {
    const a = await askConfirm({
      title: 'Remove part ' + (i + 1) + '?',
      text: '«' + partLabel(p) + '» goes with its sound, its mix, its key zone and its player (and the player\'s pattern). There is no undo.' +
        (i < sc.parts.length - 1 ? '\nThe parts after it move down a place.' : ''),
      buttons: [{ id: 'go', label: 'Remove' }, { id: 'back', label: 'Cancel' }],
    });
    sc = getScene();
    if (a !== 'go' || !sc || sc.parts[i] !== p || sc.parts.length <= 1) return;
  }
  document.dispatchEvent(new CustomEvent('parts-resizing'));   // BEFORE: a take in progress (Seq Rec, Rec loop) ends while its part is still there
  releaseHeldKeys(); closeEdit();                              // a held key, an open undo step, Compare: of the part as it was
  removePart(i); partRemoved(i);                               // …and its undo history and its ● go with it; the next ones move down
  resized(); showPart();
  document.dispatchEvent(new CustomEvent('part-changed', { detail: { i: sc.sel } }));   // the numbers changed even if the rack's part did not
  zonesChanged();
  say('Part removed: ' + sc.parts.length + ' left · editing part ' + (sc.sel + 1) + ' · ' + partLabel(sc.parts[sc.sel]));
}

// With Parts off, their modules stay IN PLACE, dimmed (fixed
// panel: nothing appears or disappears pushing the others around); the empty Part Mixer
// explains how to switch them on (CSS).
function setUI(on) {
  $('partsBtn').classList.toggle('on', on);
  $('partSel').hidden = !on;
  for (const id of ['mixer', 'harmony', 'player', 'arrange', 'pattern', 'roomDelay', 'roomReverb']) $(id)?.classList.toggle('parts-off', !on);
  if (!on) { $('mixStrips').innerHTML = ''; $('mixStrips').classList.remove('dense'); strips = []; for (const id of ['roomDelayBody', 'roomReverbBody']) { const b = $(id); if (b) b.innerHTML = ''; } }
  paintAdd();
  document.body.classList.toggle('parts', on); if (!on) document.body.style.removeProperty('--ph');
  document.dispatchEvent(new CustomEvent('scene-changed', { detail: { on } }));
}

// Turning Parts off — and «New» — THROW THE SCENE AWAY with no undo: every part's sound, the mix, the Room, the
// harmony, the players with their patterns, the arrangement. They ask first, but only when there is something
// to lose: a scene edited since it was started, loaded or saved (session.js · sceneEdited). A question that
// always comes up gets answered without reading. The selftest's other checks switch Parts on and off all the
// time: there the question is off unless a check turns it on (setDiscardAsk).
let asking = !new URLSearchParams(location.search).has('selftest');
export function setDiscardAsk(on) { asking = !!on; }
const say = t => { const msg = $('presetMsg'); if (msg) msg.textContent = t; };
// → null (stay), or { saved } (go on; saved = the name it was saved under first, if it was)
const mustAsk = () => asking && sceneEdited();
async function mayDiscard(off) {
  const a = await askConfirm({
    title: off ? 'Turn Parts off?' : 'Start a new scene?',
    text: 'This scene has unsaved changes, and ' + (off ? 'turning Parts off' : 'a new scene') + ' discards it: every part\'s sound, the mix, the room, ' +
      'the harmony, the players with their patterns and the arrangement. There is no undo.\n' +
      (off ? 'The rack goes back to the sound you had before Parts.' : 'Part 1 starts with the sound you had before Parts, the others on Init.'),
    buttons: [
      { id: 'save', label: off ? '★ Save and turn off' : '★ Save and start new', title: 'Saves the scene to the Library\'s «Scenes» first' },
      { id: 'go', label: off ? 'Turn off' : 'Start new' },
      { id: 'back', label: 'Cancel' },
    ],
  });
  if (!a || !sceneOn()) return null;
  if (a !== 'save') return {};
  const r = saveSceneToLibrary($('sceneName').value);
  return r ? { saved: r.name } : null;
}
const savedMsg = d => (d.saved ? 'Scene saved as «' + d.saved + '» · ' : '');

function partsOff() {
  disableScene(); setUI(false); syncControls(part().S);
  markPreset(soloPreset());   // the rack is the single engine's again: its preset, not the last part's
}
async function partsOn(btn) {
  btn.disabled = true;
  try { await enableScene(initData()); } finally { btn.disabled = false; }   // the other parts are born with Init (the blank page)
  buildStrips(); setUI(true); syncControls(part().S);
  const cur = currentPreset(), sc = getScene(), p0 = sc.parts[0], init = initItem();   // part 1 inherits the sound (and its preset name)
  if (cur) { p0.presetVal = cur.id; p0.presetName = cur.name; }
  if (init) for (const p of sc.parts.slice(1)) { p.presetVal = init.id; p.presetName = init.name; }
  refreshNames();
}
async function toggle(btn) {
  if (sceneOn()) {
    const d = mustAsk() ? await mayDiscard(true) : {}; if (!d) return;   // nothing to ask: off AT ONCE (no await: whoever clicked can count on it)
    partsOff();
    say(savedMsg(d) + 'Parts off: single engine');
    return;
  }
  if (!part().ready) return;
  await partsOn(btn);
  say('Parts: part 1 takes over the current sound');
}
// «New» (Arrangement module): the scene starts over, exactly as Parts off and on again does
async function newScene() {
  if (!sceneOn()) return;
  const d = mustAsk() ? await mayDiscard(false) : {}; if (!d) return;
  partsOff();
  await partsOn($('partsBtn'));
  say(savedMsg(d) + 'New scene: part 1 has the sound you had before Parts');
}

export function initPartsControls() {
  const btn = $('partsBtn'); if (!btn) return;
  btn.addEventListener('click', () => toggle(btn));
  Player.onMode = () => { if (sceneOn()) refreshNames(); };   // the strips' labels carry the player's mode
  $('sceneNew')?.addEventListener('click', e => { e.currentTarget.blur(); newScene(); });
  // Panic: the conductor stops and cancels what is pending, and all parts release everything
  const pb = $('panicBtn');
  if (pb) pb.addEventListener('click', () => { const sc = getScene(); if (sc) sc.conductor.panic(); panic(); document.dispatchEvent(new CustomEvent('scene-changed', { detail: { on: sceneOn() } })); });
  $('partSel').addEventListener('click', e => { const b = e.target.closest('button[data-p]'); if (!b) return; b.blur(); if (e.target.closest('.pdel')) { removeAt(+b.dataset.p); return; } part().resume(); choose(+b.dataset.p); });   // its buttons are the scene's parts (buildStrips)
  $('partAdd')?.addEventListener('click', e => { e.currentTarget.blur(); addOne(); });
  document.addEventListener('zones-changed', paintZones);
  // scene loaded from JSON (playerControls): strips, rack and scene modules brought up to date
  document.addEventListener('scene-loaded', () => { if (!sceneOn()) return; buildStrips(); setUI(true); syncControls(part().S); });
  document.addEventListener('preset-loaded', e => {
    const sc = getScene(); if (!sc) return;
    const p = sc.parts[sc.sel]; p.presetVal = e.detail.value; p.presetName = e.detail.name; p.label = '';   // a preset loaded into the part: it is called after it again
    refreshNames();
  });
}
