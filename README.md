# SUB**SDJ**

A synthesizer for the browser, built on the Web Audio API. No install, no dependencies.

**▶ <https://sfalbacete.github.io/subsdj/>**

![SubSDJ](img/subsdj.png)

## Play

- **Computer keyboard**: `Z S X D C…` and `Q 2 W 3 E…`, like a tracker. `Page Up` / `Page Down` change octave.
- **MIDI keyboard**: connects by itself once the browser asks for permission.
- **Mouse**: on the on-screen keyboard, the higher you click on a key, the harder it plays.
- `Escape` stops every note.

Hover the **?** of a module to see what it does.

## Screens

- **Design**: the sound.
- **Sequencing**: the parts, their mix and their players.
- **Pattern**: the loop each part repeats.
- **Presets**: the library (132 presets and 8 scenes).

Your presets are saved in your browser. **File ▾ → Export library** takes them elsewhere.

## Run it locally

```
node tools/serve.mjs
```

Then open <http://127.0.0.1:8000/>. Made and tested in Chrome.

## Thanks

To [@tacowars](https://github.com/tacowars), for the testing and the ideas.

## License

[AGPL-3.0-only](LICENSE).
