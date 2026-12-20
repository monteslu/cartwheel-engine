# Water

{{name}} draws water as three.js r187's water add-ons do (planar reflection and refraction, scrolling ripples, flow maps) on a surface displaced by Gerstner waves and an optional spectral ocean, and floats rigid bodies on it with the same waves, computed the same way on every host.

Header: [cartwheel/water.h](header:water.h). Node types: [Water3D](node:Water3D) and [Buoyancy3D](node:Buoyancy3D). Samples: `water_boat`, a boat and two crates bobbing beside a pier, `water_open_sea`, an open sea with a sheltered bay, and `water_see_through`, slabs under the surface at five depths. Gates: `unit-water`, `water-boat`, `water-surface` and `water-see-through`.

For a flowing river, see [River Canyon](repo:samples/river_canyon/README.md).
The swimmer moves with the local current. Press Space to dive below a snag
or hold E at the surface to break it. Run `node tests/canyon-playtest.mjs`
after building `river_canyon` to check the route and saved progress on the
CPU. See [Testing](guide:testing) for the matching cart checks.

## Explore Alpine Lake

Build the [alpine_lake sample](repo:samples/alpine_lake/main.c) and press
Space or the south face button to move between the shore and the overlook.
Press again during the ascent to reverse direction.

```sh
ninja -C build/native alpine_lake
node tools/run-cart.mjs --app alpine_lake --host native --gpu webgpu --frames 30 --shot out/shore.png --state out/shore.json
node tools/run-cart.mjs --app alpine_lake --host native --gpu webgpu --frames 30 --env '{"ALPINE_WIDE":"1"}' --shot out/overlook.png --state out/overlook.json
```

Both cameras see the same 176 metre lake at the same tick. The terrain
generator samples the basin at 512 by 512 cell centres to supply the water
depth. The map represents the ground under the rocks. It excludes individual
stones, so a CPU query returns the depth to the bed even under a boulder.
The [scene](repo:samples/alpine_lake/assets/main.cwscene) sets the wave
directions, sky and fog. Change `roughness` to adjust how broad the sun
reflection is, or `clarity` to expose more of the submerged shelf.

The 1,700 spruces grow in groups with a lower canopy toward the pass.
Each branch uses one of sixteen needle sprays. The generator leaves gaps
between twigs and fills the transparent texels with the needle colour
to keep distant edges from turning black as the texture shrinks. Normals
turn across each spray so highlights follow the bend of the branch.
Closer spruces have individual drooping shoots.

Try changing the third component of each `wave` entry to see how swell
height affects the image. This scene keeps the largest wave amplitude
at 8 mm. The moving normal map breaks up the reflection without long
bands across the far shore.

Low shrubs follow
patches of exposed ground just above the waterline. Their generator
saves and restores the random state so edits to the shoots leave the
granite and sedges in place.

To record the six-second flight, start at the shoreline. Press Space on
tick 105 and release it on tick 110. Capture every other frame at 60 Hz
and play the resulting 180 frames at 30 fps. Allow 700 MB for the PNGs.

```sh
mkdir -p out/ascent
echo '[{"frame":105,"keys":["space"]},{"frame":110,"keys":[]}]' > out/ascent/input.json
CW_CAPTURE_AT=$(seq -s, 6 2 362) node tools/run-cart.mjs --app alpine_lake --host native --gpu webgpu --frames 364 --input out/ascent/input.json --shot out/ascent/lake.png --state out/ascent/lake.json
```

Frames 6 through 362 have names like `lake.png.6.png`. The last frame
is `lake.png`. Inspect the branches against the sky at both ends of the
flight and watch the reflections as the camera moves.

Check `lake.depth` for successful grid installation, `lake.trees` for the
number of spruces and `lake.lift` for the camera transition from 0 to 1.
The `alpine-lake` gate compares hosts at the shoreline and uses the raised
camera as a visual control.

## A body of water

A [Water3D](node:Water3D) is a rectangle of `size` metres in its node's XZ plane, at rest at the node's height, facing up. By default up to four authored waves move it, each a `vec4` of direction (degrees, 0 = +X, 90 = +Z), wavelength (metres), amplitude (metres) and steepness (0 for round swells, 1 for sharp crests). Long waves travel faster, as on the sea: a wave's speed is `sqrt(g / k)` for its wave number `k`, times `wave_speed`.

@include samples/water_boat/assets/main.cwscene#Water

For an open ocean, set `horizon_distance` to the outer half-extent in metres.
The central 80% of grid coordinates covers `size`; the outer fifth stretches
smoothly toward that horizon on each side. This remains one connected surface,
with the same material and reflection treatment. Zero keeps the ordinary
rectangular grid. Increase subdivisions if close waves become too coarse.
Distant ripple normals and broad wave glints fade before they alias at flight
viewing distances.

Small ripples come from a normal map (by default a seamless noise normal map, see [Procedural noise](guide:noise)), sampled twice and scrolled along the flow so it never visibly repeats or resets (Water2's two-phase flow). `flow_direction` and `flow_speed` set the flow; a `flow_map` image (red and green = the direction, 0.5 = still) makes a river bend or an eddy. A `normal_map` that does not load (a wrong path) draws as a flat normal map, logged once, so a missing image costs the ripples, never the whole surface; [cw_water_stats](api:cw_water_stats) `flat_normal` counts the surfaces drawn that way (gate `water-normal-missing`).

The surface is drawn with the scene's lights: the sun's glints and the shadows of what stands over it are the renderer's own. What the water shows is mixed by a Fresnel term (`reflectivity` is the reflectance looking straight down, 0.02 for water):

- the reflection: the scene rendered again from a camera mirrored about the rest level, with everything below the water clipped away (an oblique near plane, as r187's Reflector does);
- the refraction: the scene rendered from the view's own camera with everything above the water clipped away (r187's Refractor), tinted by `color`;

both bent by the surface's normal (`distortion`). The water itself is hidden while they render. Both draw what the view's camera draws: its `cull_layers` (a backdrop of moon, glow and distant lights on a layer of its own is mirrored too), opaque, transparent and additive meshes alike, sorted as the main picture sorts them.

With no planar reflection drawn (`reflection` off, or Low) the environment's specular stands in: a ProceduralSky's, or the scene's own environment map. A scene with neither mirrors its background colour (the WorldEnvironment's `background`, else the clear colour) as an even reflection, so the water is never black where the sky is not (effects Very Low draws the cheaper surface, which reads no reflection target: there only an environment stands in).

A Backdrop (cartwheel/backdrop.h) is a world of its own composited behind the main scene. With its `environment` on, the planar reflection shows it where the mirrored view finds nothing of the main scene (the backdrops' environment at its sharpest level, drawn as the reflection's background: the backdrops are as far away as a sky), and with no planar reflection the environment's specular is the backdrops' anyway: a sea in front of a stage backdrop mirrors the stage's lights (`samples/backdrop`'s BD_MODE=water; the `backdrop-env-checks` gate). The capture is a cube from the backdrop camera's position, so it is soft at its 128 texels a face; a backdrop that must be mirrored sharply, or one with environment off, goes on a layer of the main scene the camera draws instead (as `samples/water_night` does).

### The sun with no sky

A ProceduralSky is the water's sun when the tree has one. Without one, the scene's own light is: the Water3D's `sun` (the path of a DirectionalLight3D), else the tree's first DirectionalLight3D. Its colour times energy and its direction drive the glint, the light through the crests (`scatter`), the body's light, the caustics and the light under the surface, and how much shows through it (`see_light`: a scene light counts by its share of a ProceduralSky's full sun, energy 4, so a moon lets far less through than a noon sun). A hidden light lights nothing. `cw_water_get_stats` reports `sun_light` 1 when the last surface was lit this way. `samples/water_night` is a sea under a moon: a black background, no ambient light, a low DirectionalLight3D and an additive backdrop on its own layer; the gate `water-night` checks its moon path, its reflected backdrop, its reflection of the background with reflection off, and a split screen in one pass.

Over a baked floor map the refraction's bend fades out toward the shore, from full at 3 m of water to none at 0.5 m, so it never reaches land that was clipped away and shows the dark behind it. Water with no floor map bends as it always did. The reflection is not affected.

## Spectral oceans

For an open sea, start with the following settings on a Water3D node.
Leave `wave_count` positive to add authored swells to the ocean.

```c
cw_node_set(water, "wave_count", cw_val_int(0));
cw_node_set(water, "ocean_height", cw_val_float(1.6f));
cw_node_set(water, "ocean_wavelength", cw_val_float(24));
cw_node_set(water, "ocean_heading", cw_val_float(23));
cw_node_set(water, "ocean_seed", cw_val_int(37));
```

`ocean_height` sets approximate significant height in metres (four times
the RMS displacement in open water). Zero, the default, disables the layer.
Heading runs from local +X toward +Z in degrees. The dominant wavelength
is in metres. Three rotated 64 × 64 FFT grids combine swell, wind waves and
chop. Each grid is periodic, with its own scale and orientation. Keep the
seed fixed for replay. The spectrum follows the wave clock and `wave_speed`.

Use `cw_water_sample_at` for the combined surface. The spectrum contributes
height, slope and vertical velocity at the Gerstner rest point. Only Gerstner
waves move the point sideways. The wave mask attenuates the spectrum.
`cw_water_get_waves` returns only the four Gerstner slots.

The CPU caches one time per node (about 0.5 MiB after first use, held until
node destruction). Group probes by time to reuse the transforms. Rendering
uploads a 65 × 195 half-float texture shared with the underwater pass.
Gameplay retains all bands. VIEW fades distant detail between five and eight
band wavelengths. RECT attenuates bands below 6.5 grid cells per wavelength,
dropping them at 2.5 cells. Increase subdivisions if nearby crests look flat.

Regenerate existing shader tables with the game's `node tools/programs.mjs
--table …` command when upgrading. In `water_open_sea`, set
`WATER_OPEN_SEA_OCEAN=1` for the chase view, 2 for a wide shot, 3 for
the fixed waterline or 4 to follow the swell 65 cm above the surface. This close view uses 4× MSAA and 1024 subdivisions to smooth crest silhouettes.
Run `node tests/gate.mjs water-ocean-surface --gpu both`
to compare projected gameplay probes with GL and WebGPU surface pixels.

## Shore, depth and foam

Water that is the same colour everywhere looks like a sheet of glass. Give it a floor to measure against and it shades by depth: pale turquoise where it is shallow, deep colour further out, foam where it meets the shore and white caps on the crests.

@include samples/water_shore/assets/main.cwscene#Water

The depth comes from a floor map the water bakes once, from the tree's static physics shapes: for each cell of a grid over the rectangle (`floor_map_size` cells along the longer side, 128 by default, 0 turns the whole feature off) it asks the physics world what is there. A static shape holding the point at the rest level is land (depth 0, also where a pier post stands in the water); otherwise the highest static shape under the rest level is the floor, and no shape within `floor_range` metres means deep. Nothing is read back from the GPU, so the map, [cw_water_floor_depth_at](api:cw_water_floor_depth_at) (a wading character, a fishing spot) and the picture all agree on every host. Call [cw_water_rebake_floor](api:cw_water_rebake_floor) after moving static shapes. The physics bake ignores meshes without collision shapes.

## Supply a lakebed from terrain heights

Use [cw_water_set_floor_depth](api:cw_water_set_floor_depth) when a terrain
generator knows the lakebed height. Sample the centre of each cell across
the local water rectangle, starting at the negative X and Z corner. For a
120 by 60 metre plane with `floor_map_size = 256`, supply 256 by 128 cells.
For other aspect ratios round the shorter side up, with a minimum of two.

```c
float *depth = malloc(256 * 128 * sizeof(float));
for (int j = 0; j < 128; j++) for (int i = 0; i < 256; i++) {
  float x = (i + 0.5f) * 120 / 256 - 60;
  float z = (j + 0.5f) * 60 / 128 - 30;
  depth[j*256+i] = fmaxf(0, water_level - terrain_height(x, z));
}
bool installed = cw_water_set_floor_depth(water, depth, 256, 128);
free(depth);
```

Here the water and terrain share an XZ origin and orientation. The call
copies the grid. Zero is dry ground. A river, invalid dimensions or any
depth outside 0 to 65504 metres rejects the entire update. The renderer,
shallow ripples and CPU depth queries use the installed map. Collision
geometry stays unchanged. Call `cw_water_rebake_floor` to restore static
shape sampling. Try `sandbar` and `sandbar restore` in
[water_shore](repo:samples/water_shore/main.c) to compare the two sources.

- `shallow_color` is the water over a shallow floor; it turns into `deep_color` as the depth grows, over `clarity` metres (a Beer-Lambert style falloff, so the first metres change fastest). With the refraction drawn, `murk` only acts as the water deepens, so the floor shows through the shallows.
- `shore_foam` is the width in metres of the foam band where the water meets the floor. It ebbs and flows and is broken up by the same noise as the ripples.
- `crest_foam` is how much of the crest foams: the surface bunches up on a crest, and where it bunches enough the water whitens. The foam is lit by the scene's lights, so it darkens at dusk with everything else.

What the map cannot see: moving bodies. A boat gets its foam and rings from the ripple layer below.

## Splashes, wakes and rain

Water that only waves never reacts. A [Water3D](node:Water3D) also keeps a grid of small ripples: a height field that splashes, wakes and rain write into, that spreads out as rings, fades, and is drawn as a bent surface normal plus foam. It lives on the CPU and reaches the picture as a half-float texture, so GL and WebGPU draw the same thing and nothing needs compute shaders.

@include samples/water_ripples/assets/main.cwscene#Water

- `ripple_cells` is the grid's resolution along its longer side (128 by default; 0 turns the layer off). `ripple_size` and `ripple_center` choose the rectangle it covers (empty: the whole water): a 50 m grid of 200 cells has 25 cm cells, the size of a footstep's ring, so cover the play area, not an ocean. Outside the grid the water is plain. The effects detail setting scales the cell count (Low half, Medium three quarters).
- `ripple_speed`, `ripple_damping`, `ripple_strength` and `foam_fade` set how fast rings travel, how fast they die, how strongly they bend the light, and how long foam stays.
- [cw_water_splash](api:cw_water_splash) makes a round dent (a depth in metres, a radius, an amount of foam) that spreads into rings. [cw_water_wake](api:cw_water_wake) is for a body moving through the water: call it once a tick and it leaves a trough and a foam trail.
- A [Buoyancy3D](node:Buoyancy3D) does both by itself: a splash where its body enters the water (bigger the faster it falls) and a wake while it moves; its `splash` and `wake` properties scale them or switch them off.
- `rain` is raindrops per second over the grid; `rain_size` and `rain_strength` shape each ring.
- `splash_fx` names a node whose [GPUParticles3D](node:GPUParticles3D) children (one-shot, not emitting) are a pool of spray emitters: a splash deeper than `splash_fx_min` moves the next one to the surface and restarts it. Give the pool node an identity transform. The sample's pool is two spray and mist pairs.

The grid is a look, not a gameplay height: bodies float on the Gerstner and optional spectral waves, so floating never depends on the grid's resolution or the quality setting. The grid itself is simulated with the engine's own arithmetic and integer hashes in a fixed order, on the fixed clock, so its bits are the same on every host: [cw_water_ripple_hash](api:cw_water_ripple_hash) is pinned by the `water-ripples` gate, and [cw_water_ripple_at](api:cw_water_ripple_at) reads the height for gameplay that wants to know (a fishing float that bobs when something lands near it). A field that has gone flat stops being stepped and uploaded.

### Shallow ripples and breakers

Set `shallow_ripples = true` and enable the ripple grid. For a river, each cell samples the live depth left open by obstacles. Otherwise the last baked floor supplies the depth. Without either source the ripple grid keeps its uniform wave speed. The bake runs during rendering, so use a river field for a depth source in a simulation without frames.

The solver exchanges height between adjacent cells. Each face uses the shallower of its two depths. The speed approaches the square root of gravity times depth, limited by `ripple_speed` and the fixed step's stability bound. Dry cells block waves. A crest or trough higher than 39% of local depth loses energy. Set `breaker_foam` between 0 and 1 to turn excess crest height into foam. This is a linear surface model with a breaking limit. It cannot flood dry land or form an overturning wave.

Send `breakers` to [water_shore](repo:samples/water_shore/main.c) to move the camera to the beach and launch a pulse. Try `breakers flat` in a fresh run for the same splash with uniform wave speed.

### Waterfall spray and mist

Describe a horizontal sheet leaving a lip above a pool. The launch velocity
uses world XZ in metres per second. The drop is the difference between
`lip.y` and the resting pool elevation. Discharge is in cubic metres per
second, across the full width of the sheet.

```c
cw_waterfall falls = {
  .lip = {7.6f, 11.4f, -22}, .vx = -5, .pool_y = 0,
  .width = 3.4f, .discharge = 4.2f,
  .wind_x = -0.8f, .wind_z = 1.4f, .seed = 185
};
cw_waterfall_impact hit;
if (cw_waterfall_evaluate(&falls, &hit)) {
    // Use hit.flight and hit.center to build the falling sheet.
    cw_waterfall_step(water, &falls, spray, mist);
}
```

[cw_waterfall_evaluate](api:cw_waterfall_evaluate) works without a scene.
It computes flight time under gravity, impact velocity and sheet thickness
from flow divided by width and impact speed. Wind affects the mist.
The particle launch speeds approximate the rebound from the pool.

Call [cw_waterfall_step](api:cw_waterfall_step) once per fixed tick.
Supply two upright [GPUParticles3D](node:GPUParticles3D) nodes under an
identity transform, or pass `(cw_node){0}` for either one. Use continuous
spherical emission and world-space particles (`local_coords = false`).
The helper sets position, emission, radius, direction, speed range and
gravity. Keep control of particle count, lifetime, spread, size and colour
in the scene. Try stretched droplets and soft alpha-blended mist.

The impact moves height between neighbouring ripple cells and adds foam
along the width of the sheet. Set `discharge = 0` to stop new particles and
impulses while existing droplets expire. The river discharge and bed stay
independent. Particles still work without a ripple grid.

[River Canyon](repo:samples/river_canyon/main.c) builds its own moving
sheet using the flight time and samples upstream turbulence at each
parcel's departure time. Use `CANYON_FALLS=1` for a close inspection or
`CANYON_FALLS=2` for the full drop. The `waterfall-layers` test isolates
spray, mist and pool disturbance at the same tick.

### Propeller wash

A hull wake follows the boat's motion. A propeller also moves water while the boat is stationary. Describe a horizontal jet in world coordinates with the water velocity directed away from the motor. This example sends water toward positive Z.

```c
cw_propeller_jet jet = {
  .x = 0, .z = 2, .depth = 0.24f, .radius = 0.42f,
  .vx = 0, .vz = 9, .swirl = 0.7f, .seed = 23
};
cw_water_propeller(water, &jet, 0.9f);
t3_vec3 current = cw_water_jet_velocity(&jet, 0.2f, 3, 0.24f);
```

Call [cw_water_propeller](api:cw_water_propeller) once per fixed tick. It transfers height between neighbouring ripple cells and adds foam where the jet reaches the surface. [cw_water_jet_velocity](api:cw_water_jet_velocity) returns a separate gameplay velocity in m/s. Its expanding profile fades between 16 and 24 radii downstream. Apply it explicitly to a swimmer or body. Changing ripple resolution leaves this query unchanged. The `propeller` command in [water_ripples](repo:samples/water_ripples/main.c) toggles the surface effect on the circling boat.

## The look

Out of the box the water is tuned to read as water, not as a blue sheet:

- What is seen through the surface loses its light on the way down to it and back up along the view, per colour: red goes first, then green, so sand under a metre of water turns turquoise and under ten metres is gone into blue (`clarity`, 5 m by default, is how far the light carries; `murk` is how much of the water's own colour scatters in over the same path). With the refraction drawn (High and Ultra) that path is measured per pixel from the refraction's depth, so the boat's hull, a pier post and the floor each fade by their own distance.
- The body is lit by the sun: it dims and reddens toward dusk instead of staying one colour.
- The sun sends a turquoise glow through the crests that face it (`scatter`; a ProceduralSky's sun, else the scene light, see [The sun with no sky](#the-sun-with-no-sky)), and a narrow glitter runs along the fine chop where it reflects (`glint`).
- Three octaves of ripple normals break up the highlights; the swell's own tilt moves the reflection less than the ripples do, so a steep wave face does not reach past the mirrored horizon.
- A ripple tilted away from the eye mirrors below the horizon, and the environment's specular reads a ProceduralSky's `ground_color` there. It shows as hard-edged streaks on a low camera's view and as part of a wake's colour, sandy with the default ground. Where they show, give the sky a ground colour close to the water's (say `ground_color = color(0.16, 0.26, 0.34, 1)`). It also sets the light that sky sends up from below, on everything in the scene.
- Foam is lace, not cotton: its bubbles follow the caustic pattern's web of lines (below), thin foam keeping only the brightest knots and thick foam filling the cells; far away, where the lace would shimmer, it evens out.

Set `scatter` and `glint` to 0 for a plainer look.

## Caustics and the view from under the water

Sunlight that passes through a rippled surface is bent into a moving web of bright lines on whatever lies under it. The water draws that web (`caustics`, the strength, 1 by default; `caustic_size`, the metres one tile of the pattern covers) on the floor it shows through its refraction, shifted along the sun's path through the water and fading with depth, so the lines are sharp in the shallows and gone a few metres down. The pattern is traced once when the game starts: a rippled surface bends a grid of light rays and they are gathered where they land, so it has the cusps and bright knots of real caustics, and it is the same image on every host. It needs a sun (a ProceduralSky, else a DirectionalLight3D) for the light's direction and the refraction's depth (High and Ultra) to know where the floor is.

A camera under the surface sees through the water (`underwater`, on by default): light fades with distance, red first, into the water's own colour, which darkens the deeper the camera is; whatever faces up (the floor, a rock's top, not a hull's underside) carries the caustics, and the same pattern met along each view ray draws soft shafts of light slanting down from the sun; and the surface seen from below shows the world above only inside a circle of light (the window that refraction leaves; past it the surface mirrors the water). Where the surface crosses the lens a thin dark line marks the waterline, and each pixel decides for itself whether it is above or below, so a camera bobbing at the surface splits the picture along the real wave. One full-screen pass does it, and only while the camera is under or near the water of its view, so it costs nothing on a dry frame.

The `water-under` gate puts the beach sample's camera under the surface and checks that the frame was drawn from under the water ([cw_water_get_stats](api:cw_water_get_stats), `underwater`), on every host and backend. The `water-under-new` gate spawns a second Water3D while the camera is already under the water (refraction off, as a level that builds its pools around the player does): it must draw from its first frame, with no draw skipped, on GL and WebGPU.

## Crests

`crest_light` (0 to 1, off by default) lets light through the thin top of a wave: it mixes lighter water over whatever the refraction shows and breaks the very top into foam, however gently the wave bunches, so a low camera reads a swell as a crest and not as a dark band. `crest_foam` is separate: it answers how sharply the surface bunches, which a long swell never does much.

## Seeing what is just under the surface

Water that is not clear shows what lies in it cloudy: a hull's stern, a rider's legs, a post or a swimmer, seen through the surface, are blurred by the water's scattering, tinted toward the water's colour and fade with the water over them, until a metre or so down they are gone.

@include samples/water_see_through/assets/main.cwscene#Water

- `see_through` is the scattering length in metres (0.4 by default, slightly cloudy water). The light that shows an object crossed the water twice, down to it and back up along the view ray as the surface bends it (Snell), and what shows is `exp(-(z + z / cos t) / (2 see_through))` for an object z metres down seen at the refracted angle t: straight down that is `exp(-z / see_through)`, so 0.4 m of water leaves a third, 1 m under a tenth, 1.5 m nothing, and a low view fades a little faster. The same path takes the colours by the water's `clarity` as the floor's are taken, red first. Clear water wants more, murky water less; 0 turns it off. The blur grows with the depth (about a tenth of it, none at the line), and each tap of it counts by its own depth, so an object's edge goes soft as it sinks. The water's tint grows with what was scattered. What does not show is the water's own colour.
- At the line itself an object is seen through almost no water, so it hardly changes there: the picture under the surface joins the object above it without a step in colour (a real waterline is crisp, a few millimetres), and fades below it over a length the water sets. Measured in `water_contact` (tests/water-contact.mjs, a shin 0.12 m across riding a 2.16 m swell, 36 degrees down): the shin 1 cm under the line keeps 0.75 to 1.1 of its luminance 1 cm above, at the crest, the trough and between; its contrast (read across the shin's middle half) falls from 90 % to 10 % over 5 to 25 cm with `clarity` 2 and `see_through` 0.07 (a murky harbour), 25 to 60 cm with 5 and 0.24 (coastal), 60 to 150 cm with 9 and 0.5 (clear tropical water), the ranges photographs of legs and hulls in such water show. Pick `see_through` from those. (Before v0.91 the gate read the shin's three middle columns, where a cylinder's light turns: the same fade read 44 cm or 76 cm by which refraction drew it, and coastal's 0.2 passed on that read; on the middle half 0.2 fades over 24 cm in a trough, 0.22 over 25.3 cm.)
- Foam stands back over an object where it meets the surface: none over its first 10 cm, then back with the depth, half by 14 cm and nearly all by 27 cm, with no edge, and the object's mask fades over at least a texel of the refraction at its outline. Deeper, foam floats over what lies under it as over open water: a stern or a deck a few tens of centimetres down lies under a wake's foam, not under a dark, hard-edged slab cut out of it (before v0.89 foam stood back to 35 cm and over anything visible, measured as P9 in tests/water-contact-surface.mjs). At the line a leg or a hull is seen through clear water, never painted over by the crest's foam and lace, the soft foam or a wake's foam, With every foam layer on and a slow wake at the shin, foam covers at most 10 % of the band from the line to 10 cm under it (measured: see the gate); the white water a hull throws at speed is the game's spray, drawn over the water.
- The refraction is bent by the waves' normal in proportion to the water over what it shows (a point's apparent shift grows with its depth), nothing at the line and the whole `distortion` 1 m down, so a leg's picture under the surface does not jump sideways at it (under 0.5 cm, measured). A bent read that lands on another surface than the straight one (an object's edge: the water along the ray differs by more than 0.3 m and a quarter of the shorter) or on something above the surface uses the straight one instead, so nothing above the water and no halo leaks into what is seen through it.
- `see_night` is the share of that visibility that stays with no light (0.05). The scene's light reaching the water scales it: the sky's sun (full a few degrees up, nothing under the horizon, smooth between, so dusk neither pops nor snaps) plus the sky's own night light (its horizon colour, which holds the moon's level) as a small residual. `cw_water_get_stats` reports it as `see_light`. A lit surface at night (a lamp, a glowing hull) still shows a little. The dimming comes in over the first 10 cm under the line: at the line an object is seen lit as it is above the surface, night or day, since its picture already holds the light on it. 1 ignores the light.
- It draws on High and Ultra, where the refraction does. Open water pays for three reads of the refraction's depth; the blur and the picture are a branch that only the pixels of an object take. Measured on the 890M at High with `water_boat` and `water_shore`: 0.23 to 0.34 ms a frame, on GL and WebGPU alike. Lower presets draw no refraction, so what is under the surface is not seen there at all (as before).
- Under the view's size the refraction is read texel by texel, and an object's edge under the line steps with its texels (at half the view a slanted shin's submerged outline stepped 2 px every 2 rows). At Ultra the refraction is now the whole view (`refraction_scale` 0.5 at High, twice that at Ultra; before v0.89 it was `resolution_scale`'s 1.5 x, 0.75): measured in `water_contact` with the shin leaning 20 degrees (tests/water-contact-edge.mjs), the outline's row-by-row jitter under the line then matches the dry outline's above it. A larger target at High costs most of a scene render's share of pixels (0.75 of the view: 0.66 ms more on the reference GPU in `fx_boom_water`) and still steps at 0.75, so High keeps half the view; raise `refraction_scale` where the frame has room.
- It is for objects, not the floor. A point is an object when it is much shallower than the ground two metres to each side of it and up the screen (the middle one of three taps, so a slope, which is shallower on one side, and a neighbouring object do not make the ground look shallow); a floor, a quay, a hull wider than the ring keep the old look. An object is never read as a shoal: its own depth makes no shore colour and no shore foam, those read the ground's.
- The picture it takes from the refraction is capped (a lit float's very bright colour read as lime patches through a wake), and caustics stay on the floor.

### A sharp outline under the line at High: refraction_sharp

At High the planar refraction is half the view. Since v0.91 the meshes that cross the surface are not drawn into it: each frame the water finds the meshes (and skinned meshes) whose bounding sphere reaches from the swell's lowest point to the refraction's clip, with a bounding radius up to `refraction_sharp` metres (8 by default: a craft, a rider, a buoy, a post, a ramp; not a terrain or a quay wall), leaves them out of the half-view render and draws them, with their children, into a colour and depth target of their own at the view's size, from the same camera and lit as that render lit the scene (three.c's `t3_renderer_render_objects_lit`). The surface reads the nearer of the two at each point, and reads the second target only inside the rectangle those meshes cover on the screen (open water pays one compare). So a hull's stern and a rider's legs keep their outline under the line, while the floor and everything else under the water are still shaded at half the view. The WebGPU depth copy covers that rectangle only.

Measured on the reference GPU at High against v0.90.0 (the whole of the crossing meshes in the half-view target), paired rounds:

| Scene | GL | WebGPU |
|---|---|---|
| `fx_boom_water` (a boat, crates, a rock and four posts in the water) | +0.61 ms (9.91 to 10.51) | +0.63 ms (9.70 to 10.34) |
| a night harbour race (a craft and its rider) | +0.58 ms (12.75 to 13.32) | +0.49 ms (13.22 to 13.71) |

In `fx_boom_water` the meshes' render at the view's size is about 0.2 ms of it (the water pass's timer) and the rest the surface program's reads of the second target; SCREEN costs 4.3 to 4.4 ms more in the same race. With `refraction_sharp` 0 the picture is v0.90.0's exactly (the race camera's frames compared byte for byte on GL).

`refraction_sharp` 0 turns it off (the half-view target's stepped outline, as before v0.91). It is off in split screen drawn in one pass, and at Ultra, where the refraction is the whole view anyway. An instanced mesh stays in the planar target. [cw_water_stats](api:cw_water_stats) `refraction_sharp` counts the meshes the last surface drew so.

### A sharp outline under the line: refraction_mode SCREEN

`refraction_mode` chooses where the refraction comes from. PLANAR (the default) is the render described above, at `refraction_scale`. SCREEN leaves the surface out of the scene pass, copies the colour and depth that pass drew (what lies under the water, at the view's own size) and then draws the surface over the scene, reading the copy as it reads the planar target; the scene's transparent queue is drawn after the surface, so a window or a spray sheet in front of the water blends over it. Nothing is clipped: what the copy holds above the surface is read as nothing seen, as the planar refraction's leak check reads it.

At High the planar target is half the view, and without `refraction_sharp` (above) an object's outline under the line steps with its texels (2 px every 2 rows along a slanted shin; a hull's stern stripes). With SCREEN it follows the object for every object, not only the meshes that cross the surface: in `water_contact` the submerged outline's row-by-row jitter is the dry outline's (tests/water-contact-edge.mjs, at four swell phases, GL and WebGPU). The price is that everything under the water is shaded at the view's size, as PLANAR at `refraction_scale` 1 shades it, plus the copy. Measured on the reference GPU at High against the half-view planar refraction, paired rounds:

| Scene | GL | WebGPU |
|---|---|---|
| `fx_boom_water` | +1.18 ms (9.71 to 10.89) | +0.69 ms (9.26 to 9.95) |
| a night harbour race with a lit quay and a seabed under most of the picture | +4.30 ms (13.19 to 17.49) | +4.44 ms (13.50 to 17.94) |

So PLANAR stays the default. Choose SCREEN where what lies under the water is cheap to draw (open sea over a plain floor, a pool) and the outline matters, or at Ultra, where the planar refraction is the whole view anyway and costs about the same. SCREEN takes PLANAR for a camera under the water, for a Water3D with nodes left out by [cw_water_refraction_hide](api:cw_water_refraction_hide) (the copy holds what the scene drew), in split screen drawn in one pass, and for a multisampled scene on a compatibility-mode WebGPU device (its depth cannot be read). [cw_water_stats](api:cw_water_stats) `refraction_screen` says which the last surface used.

Put the craft and the rider in the refraction, not in [cw_water_refraction_hide](api:cw_water_refraction_hide), for this: what the refraction does not draw cannot show through the surface. Before v0.47.0 the surface was opaque to anything hidden from the refraction, which is why a hull that dips below the surface vanished at it.

## Hulls in the refraction

The refraction is clipped at the highest the surface reaches (the rest level plus the live swell's summed amplitude and 5 cm), not at the rest level, so on a crest the part of a hull or a rider under the real surface is in it and shows through the surface in front of it; before v0.87 it was clipped at the rest level, and an object riding a crest was cut off at the surface in a pixel. What the higher clip lets in above the real surface is never shown as under the water: the surface's program reads a point above it as nothing seen. Craft and riders belong in the refraction: [cw_water_refraction_hide](api:cw_water_refraction_hide) (16 nodes; hide one group node and hang the rest under it) is for what must not show through the water at all; the reflection still has it.

## Things that float

Give a [RigidBody3D](node:RigidBody3D) a [Buoyancy3D](node:Buoyancy3D) child and it floats:

@include samples/water_boat/assets/main.cwscene#Boat

Each fixed tick, before the physics step, every probe point (by default the corners of the body's first box shape) is compared with the water over it. A probe under the surface gets its share of the displaced water's weight, pushing up at that corner, so a boat rolls and pitches with the waves, and a drag against its motion relative to the water's own orbital motion, so it is carried along by the swell and settles instead of bouncing forever. `volume`, `fluid_density`, `probe_depth` and the drag settings tune it: a body floats when its density is below the fluid's.

### Directional hull drag

For a boat with its bow along local Z, give the broad side more resistance
than the bow. Add this property to the boat's `Buoyancy3D` child in the scene.

```ini
drag_area = vec3(2.4, 1.2, 0.18)
```

Each value is the drag coefficient times the projected area in square metres
for the whole submerged body along one local axis. Zero disables that axis.
The default is zero on all three axes. This term adds to `linear_drag`,
which still applies per probe.

At each wet probe the engine resolves velocity relative to the water into
body axes, including the motion from hull rotation. For each axis it starts
with a force of `-0.5 × fluid_density × drag_area × speed × abs(speed)`,
divides it among the probes and weights each share by immersion. It integrates
quadratic deceleration over the tick before applying the force at the probe.
This lets a crosscurrent push a boat sideways and turn it when the bow and
stern sit in different currents. For a floating crate, use equal components
if the sides have the same area.

## The same water everywhere

The waves run on the tree's fixed clock (ticks times the fixed time step, plus `time_offset`). Each wave's phase is reduced into one turn in double precision before it is used, so an hour into a game the waves are as exact as in its first second, and the sums use the engine's deterministic `cw_sin` and `cw_cos`. [cw_water_height_at](api:cw_water_height_at) and [cw_water_sample_at](api:cw_water_sample_at) (height, normal, the water's velocity) therefore give the same bits natively and in a cart, and so does every floating body: the `water-boat` gate pins a hash of the bodies' transforms on every host.

The GPU moves the surface's vertices with the same sums from the same reduced phases, so the drawn water is where the CPU says it is, up to float rounding and the flat triangles between vertices. The `water-surface` gate checks it: the sample draws each water pixel's height as colour, and the CPU's height at 48 points must match the frame to 1.5 cm on every host and backend (it is within 6 mm on the 890M).

Gerstner waves move the water sideways as well as up and down, so "the height at (x, z)" is the height of the surface point that has moved over (x, z). [cw_waves_height](api:cw_waves_height) finds it with four fixed-point steps (well under a millimetre off for any steepness below 1); [cw_waves_displace](api:cw_waves_displace) is the forward direction, for effects that follow a point of the surface.

## A sea much larger than its detail

A rectangle's grid costs the same everywhere: to have 30 cm quads under a chase camera on a 2 km course it would need millions of triangles. Set `grid = VIEW` and the surface is drawn as rings around the camera instead, out to `horizon_distance`: each ring has `subdivisions` quads and lies one quad's width from the last (never closer than `grid_min_cell`), so quads stay about square and grow with distance at the rate the view shrinks them. 256 subdivisions out to 5 km with 30 cm near cells is about 130,000 triangles. The rectangle (`size`) still sets where the floor map, flow map and wave mask lie.

@include samples/water_open_sea/assets/main.cwscene#Water

The rings can only draw a wave where they are several times denser than it, so each wave fades out between five and eight of its wavelengths from the camera. That is the drawn surface only: `cw_water_height_at` always has the whole wave, so a query on something far from the camera can differ from the picture by that wave's height, and within five wavelengths it does not. Give the smallest wave that gameplay rides a wavelength of a fifth of the distance the camera keeps from it, or more.

## Sheltered water

Waves on a rectangle are the same everywhere, which is wrong for a harbour or a lagoon. [cw_water_set_wave_mask](api:cw_water_set_wave_mask) gives the water a map (0 to 1) of how free the waves are, and `wave_shelter` says how much it holds down each wave:

@include samples/water_open_sea/main.c#mask

A swell with `wave_shelter` 1 is gone where the map is 0, and a local chop with 0 is not touched. The drawn surface and [cw_water_height_at](api:cw_water_height_at), [cw_water_sample_at](api:cw_water_sample_at) and [Buoyancy3D](node:Buoyancy3D) all read the same bilinear map. Keep the map smooth: the surface's normal ignores its slope. The `water-open-sea-surface` gate checks the picture against the CPU over the transition, and that it does not match the height with the mask ignored.

## Collars where things stand in the water

Where a leg, a hull or a post stands through the surface, real water piles up against it in a thin bright ring of bubbles, wider round a moving hull, raised ahead of it and drawn down behind. [cw_water_collar](api:cw_water_collar) writes that ring: call it once a tick for each thing that stands through the surface, with its half width at the line and its velocity.

@include samples/water_contact/main.c#collar

It writes into a layer of its own, the collar layer (`collar_cells`, 256 by default, over a square `collar_size` metres wide, 10: 4 cm cells; the ripple grid's cells are far wider than a leg), which follows the point [cw_water_ripple_follow](api:cw_water_ripple_follow) names, as the grid does, or the point [cw_water_collar_follow](api:cw_water_collar_follow) names once a game calls it (a grid kept ahead of a fast craft leaves the craft at the layer's edge: keep the collar layer on the craft itself). The layer holds bubbles only: a ring held at a height each tick would pour water in, so a moving body's bow wave and trough stay its wake's ([cw_water_wake](api:cw_water_wake)). Round a still object the ring is faint, a meniscus a few per cent brighter than the water; round a moving one it is thick, thickest ahead. The piled-up bubbly water is lit through as a crest's top is (`collar_glow`). The ring is drawn on the water beside the object only: over what shows through the surface in front of it the foam stands back, as all foam does, so the line itself stays the water's transparency (measured in tests/water-contact-surface.mjs: the water beside the shin brightens 5 % or more, the shin's band under the line changes by under 3 %).

## Reflections that meet what stands in the water

The planar reflection is mirrored about the drawn surface where the view looks (where its axis meets the water, within 60 m), not the rest level, and each pixel reads it moved by its own height over that, so on a swell an object's reflection meets it at the line, on a crest or in a trough (measured at a grazing view in `water_contact` on a 2.16 m swell: under 1 cm at the crest, in the trough and falling; on a rising flank about 1.4 cm, as before, since the move by height does not tilt the mirrored world with the flank). Before v0.89 the reflection was mirrored about the rest level and an object riding a crest of height h had its reflection 2h under it. Calm water is mirrored about the rest level as before. What lies between a trough far from where the view looks and the mirror height is clipped out of the reflection.

On a steep swell two things keep the reflection steady. The mirror height, per camera, follows the water where the view looks, but a change faster than the water itself moves (4 m/s: the view's axis meeting a crest one frame and the trough behind it the next) is taken in over 0.2 s instead of at once (it snaps on a camera's first frame and on a cut); where the view looks it is still the drawn surface's height, and each pixel's own move keeps what stands at the line meeting its reflection. And a read moves toward the reflection's horizon at the full rate for a quarter of the pixel's distance under it, then eases, and never comes closer than half that distance: what the target holds near its horizon is far (the sky, distant land), and far things do not move with the water's height, while over the horizon the target holds only what is under the mirror plane, clipped away and left the clear colour. Water drawn over the horizon (a crest above the camera) reads the row under it. Before v0.93 a storm sea showed dark patches on the far water: a trough metres under the mirror height read over the horizon (dark) or onto it (a distant island's thin reflection smeared over the trough), and they came and went from one frame to the next, a strobe; and on a calm day the reflections of far boards and buildings flickered as streaks. `samples/water_storm` is a chase camera 2.6 m over a 5.1 m swell under an overcast sky dome, and with `WATER_STORM_SCENE=calm` a glassy swell with bright boards standing on the water; the gate `water-storm-flash` holds both reflections to the flash rules on GL and WebGPU (its control, the reflection as before, `CW_TEST_WATER_REFL_HORIZON=0`, must fail them: 6 flashes in a second over a sixth of the picture in the storm, 4 in the calm).

## A ripple grid that follows

A ripple grid sharp enough for a wake (25 to 50 cm cells) covers 100 to 150 metres at a cost a frame can pay. [cw_water_ripple_follow](api:cw_water_ripple_follow) keeps it around a point: the grid and what is on it move by whole cells, so ripples stay where they are in the world and new cells come in flat. Call it once a tick with simulation values; the field stays the same bits on every host (the `water-open-sea` gate).

@include samples/water_open_sea/main.c#follow

## Foam and swell seen from close by

The foam's pattern is sized for a view from several metres up. From a chase camera set `foam_scale` (how much finer it is), `foam_lace` (1.4 by default, how much of that pattern cuts holes in it), `foam_soft` (1: thick foam is solid and churned and thin foam breaks into soft patches, with no cut-out edge) and `foam_spread` (metres per second that a wake's foam spreads sideways as it fades, so the trail opens behind a boat). `swell_reflect` lets the swell's own tilt move the reflection (0 by default): a hill of water then stops mirroring the sky like a flat sheet and its faces read at a distance. Keep it low where land stands in the reflection.

## Keeping submerged objects visible

When a player needs to see a hull or a foot crossing the surface, set
`keep_refraction = true` on that Water3D node. Leave `refraction` enabled.
For depth fading, provide a floor map and set `see_through` in metres.
The switch applies to that surface alone. It leaves the preset, wave
heights, buoyancy, reflections and particle budgets alone.

Below High, PLANAR limits the underwater target to 25% of each view
dimension on Very Low, 37.5% on Low and 50% on Medium. A larger active
reflection sets a lower bound. Small crossing objects can still use
`refraction_sharp`. SCREEN copies the full scene at the current render
resolution, subject to its usual PLANAR fallbacks. Very Low uses the
full water shader for this surface. Check frame cost and shader coverage
on both backends before enabling this on a wide sea.

## Quality and costs

By default, water follows the effects detail setting of the graphics settings ([cartwheel/quality.h](header:quality.h)):

| Effects detail | Grid | Reflection | Refraction | Ripple grid | Caustics |
|---|---|---|---|---|---|
| Low | a quarter of `subdivisions` | none: the sky's environment light stands in | none: `deep_color` stands in | half of `ripple_cells` | none |
| Medium | half | at half of `resolution_scale` | none | three quarters | under the water only |
| High | as set | at `resolution_scale` | at `refraction_scale` (0.5), with its depth (depth through the refraction, caustics seen from above) | as set | yes |
| Ultra | as set | at 1.5 x `resolution_scale` (at most full size) | at 2 x `refraction_scale` (at most full size: the whole view by default) | as set | yes |

The refraction never draws smaller than the reflection's share. The collar layer (`collar_cells`) is off at Low and under.

The view from under the water (its fog and waterline) is the same on every preset: it is one cheap full-screen pass, and it keeps what a player can see the same.

Each planar view is one more render of the scene at that size, so its cost is the scene's cost times the share of pixels. The pass timers put that render in the "water" pass on both backends (on WebGPU it was untimed before 0.39.0, so the pass read a few hundredths of a millisecond). On GL the water pass can also carry the frame's three.c shadow maps: the refraction is then the frame's first render, which draws them, and without it the depth prepass does. In Ember Throne's marsh the GL water pass read 0.40 ms, about half of it the refraction and half the shadow maps that otherwise land in the prepass; the refraction alone cost about the same on both backends (0.2 ms).

Measured on the 890M with `water_boat` (a 120 m water of 400 subdivisions, the 1080p output at each preset's resolution), GPU ms per frame:

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| GL: the planar views (the `water` pass) | 0.00 | 0.06 | 0.24 | 0.52 |
| GL: the scene pass, water included | 0.87 | 1.01 | 1.32 | 1.32 |
| GL: the whole frame | 1.04 | 1.16 | 1.80 | 2.09 |
| WebGPU: the whole frame | 0.72 | 1.11 | 1.97 | 1.64 |

On WebGPU three.c submits the planar views itself, outside the pipeline's timed passes, so only the frame's total is comparable (and it leaves those submits out). The grid is most of the scene pass's share: 320,000 triangles at High and Ultra, 80,000 at Medium, 20,000 at Low. A Vega 8 has about a third of the 890M's bandwidth and two thirds of its shader throughput: expect 2 to 3 times these numbers, about 3 ms at Low and 5 ms at High for the whole sample frame; lower `subdivisions` (each halving quarters the grid) or `resolution_scale` first.

On the CPU, a height query costs 4 fixed-point steps of the wave sum (about 0.25 microseconds with four waves on one core of the 890M machine); a Buoyancy3D with eight probes costs eight of them a tick.

## Channels and moving beds

Set the size of a level Water3D first. For a 12 × 32 metre reach with a
two-metre bed, this gives one metre per second in unobstructed sections.

```c
float depth[32 * 12];
for (int i = 0; i < 32 * 12; i++) depth[i] = 2;
depth[15 * 12 + 6] = 0;  /* rock */
cw_river_desc reach = {
  .nx = 12, .nz = 32, .depth = depth, .discharge = 24,
  .wind = 8, .heading = 90, .fetch = 600, .erosion = 1
};
bool attached = cw_water_set_river(water, &reach);
```

The engine copies the grid. Rows progress along local +Z with X varying
fastest. Each dimension accepts 2 through 512 cells. Every row needs wet
cells. Zero depth stays dry, positive depths have a 2 cm minimum and the
maximum input is 10 km. Reattach after changing size. A rejected setup
preserves the previous field. Pass NULL to restore the authored surface.

The solver partitions a prescribed discharge across each section using
depth to the 5/3 power. It allows reverse flow behind obstacles and limits
lateral turns. It assumes a connected reach and a fixed water level.
A winding channel that doubles back, changing flood boundaries, vertical
circulation and hydraulic jumps are outside this approximation. Use
`cw_water_set_discharge` to vary the flow without resetting the bed.

The fixed clock advances the bed at 8 Hz, even when hidden. Erosion scales
the time used for entrainment, settling and transport. Zero freezes the
sediment. A step moves material at most one cell in each direction, so
large multipliers trade accuracy for faster visible change. Silt, sand
and gravel start at 6, 15 and 9 cm respectively in each wet cell. Check
each grain's bed, suspended and exported volumes together against its
initial inventory with `cw_water_river_stats`. The hash fingerprints the
field for replay comparisons. It excludes the clock and export totals.

Positive wind and fetch select four directional Gerstner bands from a
fetch-limited spectrum. On a rectangular grid, rendering fades wind
bands between 6.5 and 2.5 grid cells per wavelength to prevent repeating
diagonals. Flowing normal maps provide fine detail. Lowering mesh quality
leaves probe heights and swimmer motion unchanged. Zero wind preserves
authored waves. The depth
mask multiplies the authored mask and applies to all bands. The live
floor drives shore shading. Bulk suspended load tints deep water. The
bed changes neither collision geometry nor the separate baked floor
queried by `cw_water_floor_depth_at`. Use `cw_water_river_at` for live
depth, signed deposition, suspended thickness and world current. Keep
the surface centred on the world origin and aligned to the axes for the
Water2 flow texture, which uses world XZ.

Buoyancy3D uses the combined orbital and current velocity from
`cw_water_sample_at` for drag. For automatic wakes and horizontal entry
splashes it subtracts the river current at the body origin. A boat
drifting with the stream leaves no running wake. A moored hull in a
fast current does. The ripple stamps follow the actual path over the bed.

For a kinematic hull add only the current times
the fixed timestep before collision resolution. For a swimmer use
`cw_water_swim_velocity` with the desired horizontal stroke relative to
the water. A zero stroke lets the current carry the swimmer. The game
controls immersion, vertical motion and collisions.

### Moving river obstacles

Submit a complete snapshot to [cw_water_river_obstacles](api:cw_water_river_obstacles) after all moving bodies have read the same flow field. The function updates currents and their render map without replacing the live bed. Send the `driftwood` command in [River Canyon](repo:samples/river_canyon/main.c) to see twelve logs displace water at 10 updates per second.

```c
cw_river_obstacle hulls[] = {
  { .x = 2, .z = -5, .half_x = 0.7f, .half_z = 2, .yaw = 0.2f, .blockage = 0.3f }
};
bool accepted = cw_water_river_obstacles(water, hulls, 1);
```

Positions and ellipse half axes are **local** metres. Yaw is radians about +Y. Blockage is the fraction of the column displaced under the ellipse. The solver tests a 4 × 4 grid of points in each cell. At each point it takes the largest blockage among the hulls covering that point, then averages the 16 results.

For example, a log that fully blocks the left eight points and a hull that displaces half the water at the right eight points block 75% of the cell together. If the hull moves directly over the log, the combined blockage drops to 50%. Reordering or duplicating the obstacles leaves the current unchanged. Changing the wave mask also preserves the active obstacles.

A fully blocked cell carries no current or sediment. Its inventory stays in place until the cell reopens. A partly blocked cell still reports depth to the bed, with `blockage` reported separately.

A snapshot closing an entire cross-section is rejected and the previous field remains active. Pass `NULL, 0` to clear all obstacles. The solver redirects a prescribed discharge and can create a reverse current downstream. A closed dam, buoyancy force on the obstacle and impact splashes require separate handling.
