# River Canyon

Drift through a sandstone gorge, steer around boulders and dive under the
driftwood. The current carries you without input. Release steering to move
toward the middle of the next bend. Reaching the end loops the run.

| Action | Keyboard | Gamepad |
| --- | --- | --- |
| Steer | A and D or left and right | D-pad left and right |
| Swim with or against the flow | W and S or up and down | D-pad up and down |
| Dive, then release to surface | Space | South |
| Break a snag at the surface | Hold E | Hold West |
| Return to the start and reload snag progress | R | North |
| Restore all three snags | Hold B for two seconds | Hold East for two seconds |

Build the `river_canyon` target in the native or dual cart build tree.
Open `build/cart-wgpu/carts/river_canyon.wasc` in a wasmcart player.

The sample uses one Water3D, a 96 × 224 bed, a discharge of 83 m³/s and
four wind bands. Surface speed varies with the channel width. Submerged
rocks, splashes and log wakes disturb the ripple grid. Logs sample surface
height and drift with local flow. The waterfall samples upstream turbulence at each parcel's departure
time. The sheet, spray, mist and ripple impulses share one `cw_waterfall`
description. The impact redistributes water within the ripple grid and
leaves the channel discharge unchanged. For a close or wide inspection,
use `CANYON_FALLS=1` or `CANYON_FALLS=2`. Set `CANYON_DRY=1` to turn off
the pool impact while the sheet keeps falling. The river has a fixed collision boundary. The sample does not
simulate collisions with the drifting logs.

Each bank uses a continuous relief field for both mesh positions and a
2048 × 384 texture. At startup the sample estimates directional shadows
from nearby ridges, sky visibility under ledges and a warm diffuse bounce.
The job pool builds the two height fields in independent strips of columns.
The lighting pass starts after the neighboring heights it samples are ready.
Each texel keeps the same arithmetic with any worker count. To time the
loading screen and first acceleration response on Chromium, see the
[browser startup benchmark](../../docs/guides/testing.md#measure-browser-startup-and-first-gameplay-response).

The colour and lighting are baked together for the camera and planar
reflections. Moving the sun will not relight these cliffs. The smaller
meshes use baked vertex colours. Screen-space ambient occlusion adds
contact shadows. HeightFog adds aerial perspective, and ACES Filmic maps
the highlights in the spray.

The `warm-water` gate runs the Chromium cart with its loading screen.
The initial empty slice builds post-processing programs. The water mesh
and its shaders follow as the scene appears. On GL the gate checks when
the `waterFrame` block first compiles. Both renderers must reproduce the
eager-loading control's image and gameplay fields at tick 24.

The `river-canyon-light` gate compares frame 100 across graphics backends.
Its control hides the west cliff while leaving the camera and river alone.
The colour image must change for the gate to pass.

The `river-canyon-dive` gate holds Space from frame 170 through 249.
At frame 225 the camera must report the underwater pass. A second run
without Space must stay on the surface. The terrain fingerprint covers
generated vertex positions, independently of the water field hash.

## Interacting with the banks

The three pieces of wood held by reeds come apart when you swim close
and hold the prompted button. Dive to leave them intact. Each broken
piece drifts with the local current and pushes through the rushes. Reeds
sway in gusts, lean downstream and spring back after contact. Cleared
snags persist in the host save region. Floating fragments last until
they leave the river or you reload. Deterministic test runs start clean.

Run `node tests/canyon-playtest.mjs` after building the native sample.
The test observes the prompts, tries taps, retries with holds and replays
the successful inputs. It checks progress after a full lap, reload and
a two-second restore. Its replay is in `out/canyon-plan/replay.json`.
The `river-canyon-break` graphics gate compares the surface interaction
with the same steering and button presses underwater.
