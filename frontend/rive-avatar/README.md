# Nathan’s Rive avatar

Nathan is a front-facing vector portrait. The lips and eyelids deform along editable Bézier paths. The eye openings clip the fixed irises, and the lip opening clips the teeth and tongue. The website shows the neutral SVG while the runtime loads and when the canvas is unavailable.

| View model control | Range |
| --- | --- |
| `mouthOpen` | `0` closes the lips and `1` gives the tallest opening. |
| `mouthWidth` | `0` rounds the mouth and `1` spreads it. |
| `eyeOpen` | `0` closes both eyes and `1` opens them. |
| `breath` | `0` is the resting posture and `1` lifts the shoulders slightly. |

`src/components/nathanSpeech.js` samples the audio output clock for the next Rive frame and eases between phoneme poses on the speech timeline. It uses the buffered PCM amplitude when phoneme timings are unavailable. A short audio run-in lets the mouth form the first sound when playback starts or resumes after a gap. `src/components/nathanMotion.js` drives blinks and shoulder motion. Reduced motion disables both idle movements and preserves lip sync.

The independent blink and two-axis mouth were informed by [My Avatar](https://rive.app/community/files/554-1038-my-avatar/), [Eye Rig Example](https://rive.app/community/files/3551-7425-eye-rig-example/), and [Lip-sync in Rive](https://community.rive.app/c/resources/lip-sync-in-rive). Nathan’s artwork is drawn in `nathan.svg`.

The speech curves use different jaw openings and lip widths for each sound, with early closure on M/B/P and gradual narrowing through gliding vowels. The timing and mouth shapes take cues from [JALI’s animation examples](https://www.dgp.toronto.edu/~elf/jali.html) and [Adobe’s viseme examples](https://helpx.adobe.com/au/adobe-character-animator/desktop/behaviors/learn-more-about-behaviors/body-directly-controlled.html).

## Rebuild and inspect

From the repository root:

```sh
python frontend/rive-avatar/prepare_rig.py
rive frontend/rive-avatar --verify
rive frontend/rive-avatar --screenshot=/tmp/nathan.png --data=mouthOpen=.67 --data=mouthWidth=.3 --data=eyeOpen=0 --advance=1
```

`prepare_rig.py` imports the SVG and its matching path poses from `rig-poses` in the SVG definitions. Keep the cubic segments in the same order when editing a pair of poses. The script binds the resulting paths in `scene.rml`. To update the bundled runtime, sign in with `rive login` and run `rive frontend/rive-avatar --publish=local --output-dir=../public`.
