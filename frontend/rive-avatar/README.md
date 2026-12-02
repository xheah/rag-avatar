# Nathan’s Rive avatar

Nathan is a front-facing vector portrait with three controls. The shape of the mouth follows the speech, and both eyes blink together at varied intervals. The website shows the same neutral SVG while the runtime loads or if the canvas is unavailable.

| View model control | Range |
| --- | --- |
| `mouthOpen` | `0` closes the mouth and `1` gives its widest opening. |
| `mouthWidth` | `0` rounds the mouth and `1` spreads it. |
| `eyeOpen` | `0` closes both eyes and `1` opens them. |

`src/components/nathanMotion.js` maps the app’s phoneme timings to mouth shapes. Playback uses PCM amplitude when phoneme timings are unavailable. Reduced motion disables blinking while preserving lip sync.

The independent blink and two-axis mouth were informed by [My Avatar](https://rive.app/community/files/554-1038-my-avatar/), [Eye Rig Example](https://rive.app/community/files/3551-7425-eye-rig-example/), and [Lip-sync in Rive](https://community.rive.app/c/resources/lip-sync-in-rive). Nathan’s artwork is drawn in `nathan.svg`.

## Rebuild and inspect

From the repository root:

```sh
python frontend/rive-avatar/prepare_rig.py
rive frontend/rive-avatar --verify
rive frontend/rive-avatar --screenshot=/tmp/nathan.png --data=mouthOpen=.67 --data=mouthWidth=.3 --data=eyeOpen=0 --advance=1
```

`prepare_rig.py` imports the SVG and binds its controls in `scene.rml`. The bundled `frontend/public/nathan.riv` comes from the CLI’s local preview. To publish an official export, sign in with `rive login` and run `rive frontend/rive-avatar --publish=local --output-dir=../public`.
