/* =====================================================================
   SUBSDJ · entry point. Serve over HTTP (ES modules + AudioWorklet).
   ===================================================================== */
import { engine } from './engine/AudioEngine.js';
import { bindKnobs } from './ui/knobs.js';
import { bindSliders } from './ui/sliders.js';
import { bindOscControls } from './ui/oscControls.js';
import { bindMatrixControls } from './ui/matrixControls.js';
import { initWaveEditor } from './ui/waveEditor.js';
import { bindSeqControls } from './ui/seqControls.js';
import { bindWsControls } from './ui/wsControls.js';
import { bindStepsControls } from './ui/stepsControls.js';
import { initKeyboard } from './ui/keyboard.js';
import { initZones } from './ui/zones.js';
import { initMIDI } from './ui/midi.js';
import { initMidiMap } from './ui/midimap.js';
import { startWithInit, initPresetBank } from './ui/presetBank.js';
import { initPresetPicker } from './ui/presetPicker.js';
import { initRecorder } from './ui/recorder.js';
import { initSfzExport } from './ui/sfzExport.js';
import { initScope } from './ui/scope.js';
import { initMeter } from './ui/meter.js';
import { initADSRGraph } from './ui/adsrGraph.js';
import { initActivity } from './ui/activity.js';
import { initModRings } from './ui/modRing.js';
import { initHelp } from './ui/help.js';
import { initPartsControls } from './ui/partsControls.js';
import { initPlayerControls } from './ui/playerControls.js';
import { initPatternEditor } from './ui/patternEditor.js';
import { initScreens } from './ui/screens.js';
import { initTheme } from './ui/theme.js';
import { initFrame } from './ui/frame.js';
import { initSplash, openSplash } from './ui/splash.js';
import { initInstall } from './ui/install.js';
import { initRotaries } from './ui/rotary.js';
import { initFm4Panel } from './ui/fm4Panel.js';
import { initDisplay } from './ui/display.js';
import { initDeps } from './ui/deps.js';
import { initLibraryScreen } from './ui/libraryScreen.js';
import { initHistory } from './ui/history.js';
import { initClock } from './ui/clock.js';
import { initTempo } from './ui/tempo.js';
import { initTips } from './ui/tips.js';
import { initEnablers } from './ui/enablers.js';
import { initSession } from './ui/session.js';
import { setStatus, isStatus } from './ui/status.js';

// 1) UI first (immediate render; the controls keep state even though the audio doesn't exist yet)
initFrame();         // the instrument: fixed-size object scaled to the window (before any canvas measures)
initTheme();          // skin: ?theme= or the remembered theme, before any canvas reads tokens
initSplash();         // welcome window (demoscene; already in the HTML, covering the assembly): after initFrame, for its scale; ENTER starts the audio
initInstall();        // «Install as an app» in the welcome window and the File menu: only while the browser offers it
for (const id of ['aboutBtn', 'aboutItem']) document.getElementById(id)?.addEventListener('click', () => openSplash(true));   // «About»: the same window
bindMatrixControls(); // generates the matrix rows (creates their .knob: ALWAYS before bindKnobs)
bindKnobs();          // knobs for almost everything (log/fmt live in the knob)
initClock();          // the header's clock: BPM and swing (registered like knobs, before the presets load)
bindSliders();        // sliders ONLY in the ADSR: an envelope is drawn, not turned
bindOscControls();
bindSeqControls();   // sequencer (before initMidiMap/initPresetBank: CONTROLS already populated)
bindWsControls();    // Wave Sequence (wave sequencing)
bindStepsControls(); // Steps: four lanes for the matrix (Roadmap 7.0 · 2.3)
initRotaries();      // rotary selectors: the .seg.rot already have their active position
initFm4Panel();      // FM4 panel: algorithm stepper + picker, the graph (selects an operator), the envelopes, the detail
initKeyboard();
initZones();         // key zones: each part's range of keys, drawn over the keyboard (after initKeyboard: it builds their lane)
initTempo();         // the keyboard bar's Click (a metronome on the common clock) and Tap (the tempo from your taps; after initClock: it writes CONTROLS.bpm)
initMidiMap();       // CC→control mapping with MIDI learn (needs CONTROLS already populated)
initMIDI();          // MIDI keyboard: velocity, pitch bend, sustain + CCs via midimap
initPresetBank();
initPresetPicker();  // the header's quick picker: search, categories, ↑ ↓ to audition
initLibraryScreen(); // Presets screen: the Library (sections, ★, search, drag, scenes)
initRecorder();      // recording of the output to WAV
initSfzExport();     // current preset → SFZ multisample (zip)
initADSRGraph(document.getElementById('adsrCanvas'));
initScreens();       // Design / Sequencing / Pattern / Presets tabs (one fixed panel each; they remember the choice)
initActivity();      // activity LEDs (after the binders: reads engine.S already populated)
initModRings();      // modulation rings: around each modulated knob, the range the modulations move its value over
initWaveEditor();    // editor of the «user» table (its own state, outside CONTROLS)
initHelp();          // «?» tooltips per module (the texts no longer take up surface)
initTips();          // the header's icons and clock: their own tooltip, at once (the title moves to data-tip)
initPartsControls(); // Parts mode: selector in the header + Part Mixer (after help: it tags the h2s)
initPlayerControls(); // the scene's harmony + players (listens to scene-changed / part-changed)
initPatternEditor();  // the Pattern screen's grid: the loop of the part's Pattern player
initDisplay();       // Output display (last parameter touched), File menu and bank notices
initDeps();          // dims (still touchable) what does nothing with the current settings, with its reason
initEnablers();      // over a dimmed control: the reason at once, and what turns it on pulses
initHistory();       // undo / redo by gestures (Ctrl+Z · Ctrl+Y) and compare with the saved preset
startWithInit();     // the synth starts ON Init, the blank page (loaded and «saved»: Compare and ● work from the first touch)

// <select>s drop focus after a choice: otherwise the QWERTY piano keys
// keep browsing the dropdown by first letter and change the selection.
document.addEventListener('change', e => { if (e.target.tagName === 'SELECT') e.target.blur(); });

// 2) Audio engine (loads the worklet; the context starts suspended and resumes on the first gesture)
const audioReady = engine.init();
audioReady
  .then(() => {
    initScope(document.getElementById('scope'), document.getElementById('spectrum'));
    initMeter();         // output meter: L/R peaks, limiter reduction and voice budget in use
    if (!isStatus('powerInfo', 'on')) setStatus('powerInfo', 'wait', 'audio ready: press a key or a note to play');
  })
  .catch(err => {
    console.error('SUBSDJ: could not start the audio', err);
    setStatus('powerInfo', 'err', 'error starting the audio (see the console)');
  });

// 3) The session (ui/session.js): unsaved work from the last visit is offered back on the welcome
//    window; from the answer on, it is kept every few seconds and on closing. Off with ?selftest / ?nosplash.
initSession(audioReady);

// 4) Self-test (?selftest=1): renders the factory presets in an
//    OfflineAudioContext and validates the output. It doesn't need the real audio.
if (new URLSearchParams(location.search).has('selftest')) {
  import('./selftest.js')
    .then(m => m.runSelfTest())
    .catch(err => console.error('SUBSDJ selftest:', err));
}
