/* SubSDJ · «Modulation matrix» panel: MX_SLOTS rows [source ▾] → [destination ▾] × knob.
   The rows are GENERATED here from MX_SOURCES/MX_DESTS (params.js, single table):
   the HTML only provides the #mxRows container. MIND the startup order: this
   creates the amount .knob elements, so in main.js it goes BEFORE bindKnobs().
   The selects are registered in CONTROLS with `opts` (zones for MIDI learn).
   The × at the end of a row frees the slot in one click (source «—», destination and amount
   back to their defaults) as ONE undo step; it is dimmed while the slot is already free. */
import { MX_SLOTS, MX_SOURCES, MX_DESTS, PARAMS } from '../engine/params.js';
import { bindSelect as bindSel, CONTROLS } from './registry.js';
import { record } from './history.js';

const KEYS = i => ['mx' + i + 'src', 'mx' + i + 'dst', 'mx' + i + 'amt'];
const isFree = i => KEYS(i).every(k => CONTROLS[k] && CONTROLS[k].get() === PARAMS[k].def);

export function bindMatrixControls() {
  const host = document.getElementById('mxRows');
  if (!host) return;
  for (let i = 1; i <= MX_SLOTS; i++) {
    const row = document.createElement('div');
    row.className = 'mx-row';
    row.innerHTML =
      `<select id="mx${i}src" title="Modulation source"></select>` +
      `<span class="mx-arrow">→</span>` +
      `<select id="mx${i}dst" title="Destination"></select>` +
      `<div class="ctl ks" data-lab="Slot ${i} · amount"><div class="knob" data-knob="mx${i}amt" title="Amount (±)"><div class="ind"></div></div><div class="val"></div></div>` +
      `<button class="mx-clr" title="Free slot ${i}: source «—», amount 0">×</button>`;
    host.appendChild(row);
    bindSel(row.querySelector(`#mx${i}src`), `mx${i}src`, MX_SOURCES);
    bindSel(row.querySelector(`#mx${i}dst`), `mx${i}dst`, MX_DESTS);
    row.querySelector('.mx-clr').addEventListener('click', () => {
      if (isFree(i)) return;
      record('Free slot ' + i, () => KEYS(i).forEach(k => CONTROLS[k].set(PARAMS[k].def)));
    });
  }
  // the × is dimmed while its slot is free (the amount knobs register later, in bindKnobs: checked on change)
  let pending = false;
  const paint = () => { pending = false; host.querySelectorAll('.mx-clr').forEach((b, n) => b.classList.toggle('free', isFree(n + 1))); };
  document.addEventListener('param-change', () => { if (!pending) { pending = true; requestAnimationFrame(paint); } });
  requestAnimationFrame(paint);
}
