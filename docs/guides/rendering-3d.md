# 3D rendering

{{name}} draws 3D through three.c, three.js r187 in C, and wraps it in a per-tree pass graph that adds a linear HDR workflow, sky, fog, baked lighting, culling, particles and decals. This page explains how those pieces fit together, what each costs and which sample shows it.

## The layers

There are three layers, and you can work at any of them:

- **three.c** is the renderer. Its names follow three.js: `new THREE.Mesh(geo, mat)` is `t3_mesh_new(geo, mat)`, `renderer.render(scene, camera)` is `t3_renderer_render`. Ownership is reference counting. It draws with the shader programs three.js r187's node renderer generates, so its materials, glTF, skinning, morph targets, `LOD`, `InstancedMesh` and render targets render what r187 renders. It has r187's geometry builders too: `Shape` and `Path` outlines with holes, triangulated by `Earcut` (`t3_shape_geometry_new`), extruded and bevelled shapes (`t3_extrude_geometry_new`) and capsules (`t3_capsule_geometry_new`), computed as three.js computes them. The programs come from program tables: three.c's core table for the renderer's own passes, and the app's tables for its materials (see [Program tables](#program-tables)).
- **The scene tree** ([render3d.h](header:render3d.h)) owns one three.c scene and renderer per tree. Every `Node3D` drives a three.c object (a group by default; `cw_node3d_object` returns it, `cw_node3d_set_object` replaces it), so you can hang any three.c object under a node and the tree keeps its transform, interpolated between fixed ticks. The object's position, rotation, scale, `visible` and `layers` are the node's: before a frame renders, a node whose values changed since it last wrote them writes them again, and a node that did not change leaves its object alone (most of a world stands still, and a frame then touches only what moved). So change the node, not those fields of its object; code that changes them on the object for a moment (a capture hook, a pass of its own) puts them back after, or calls `cw_node3d_object_touched` so the node writes them again.
- **The render pipeline** ([pipeline.h](header:pipeline.h)) is a small frame graph per tree. The scene runner (`cw_scene_app`) renders through it every frame; other apps call `cw_pipeline_render`. Modules add their work to it as passes.

Coordinates are Y up, -Z forward. Cameras, lights and decals face their -Z (not the origin, as three.js's default light target does): aim them with rotation or `cw_node3d_look_at`.

You do not need the tree to use three.c. The `hello` sample is a bare three.c scene in a platform app:

@include samples/hello/main.c#three_scene

`cw_render3d_window_renderer` is `t3_renderer_new` on whichever GPU API the run uses, and `cw_render3d_window_target` (in `render`, before `t3_renderer_render`) points it at this frame's window, so the same app draws on GL and on WebGPU. A dual cart may not call GL once the host has selected WebGPU, and a bare `t3_renderer_new` renderer is a GL renderer. To draw such a renderer into a 2D render target instead (a 3D picture inside a 2D game, a minimap), make the target with depth, size the renderer to it and call [cw_render3d_texture_target](api:cw_render3d_texture_target) before `t3_renderer_render`; the 2D renderer then draws the target the right way up on GL and WebGPU (`samples/r2d_interop`). A 3D pipeline renders into a 2D target through [cw_target_rt](api:cw_target_rt) and `cw_pipeline_set_output`.

Most games use nodes instead: `samples/scene3d` builds a level from `.cwscene` files only, and `samples/gltf_scene` loads packed glTF models through the resource system with LOD chains.

## Program tables

three.c draws every material with the program three.js r187 generates for its state: the material kind, its features (maps, skinning, instancing, clearcoat...), fog, shadows and the light counts, written like `standard+map+rep+shadow+l1001`. The programs are captured from three.js ahead of time and compiled in as tables. The engine links three.c's core table only (output pass, backgrounds, PMREM, shadow casters), so an app carries the programs it draws and no others: a cart's wasm went from about 36 MB with three.c's full table to 7.5 MB.

A table is a manifest of states, `<name>.txt`, with the C generated from it beside it (`<name>_gl.c`, `<name>_wgpu.c`), all checked in: a build needs only a C compiler. An app gets its tables from `cw_add_app(... PROGRAMS path/to/<name>.txt)`, from `programs/<app>.txt` beside its CMakeLists.txt (what a new project uses), or from its directory's `CW_PROGRAMS` (the samples share `samples/programs/cw_samples.txt`). The engine and the editor register their own tables (`src/render/programs/cw_engine.txt`, `editor/programs/cw_editor.txt`).

A table is only as new as the shaders it was generated from. When the engine changes an extension's shader (the water, the terrain, the clustered lights...), a table made before the change keeps the old programs, and a value the new code sets that the old program lacks would be lost. Two checks catch it:

- **At build time.** `tools/programs.mjs` stamps each table's generated C with the extension sources its states use (one hash per extension directory). The configure compares the stamp with the sources the build has (the engine tree's files, or the SDK's `cmake/program-sources.txt`) and stops when they differ or when a table has no stamp (one generated by an engine before the check). It names every such table in one run and prints one command that regenerates them all, `node <engine source>/tools/programs.mjs --table <manifest> --table <manifest> ...` (Node only, no GPU, a few tables at once, about ten minutes a table); commit the regenerated C. `-DCW_PROGRAM_TABLE_CHECK=OFF` turns the check off, for an emergency build only: never the fix.
- **At run time.** A value an extension sets on a program that does not have it is reported once per program state and name: an error naming both and the regenerate command, the debug fields `cw.three.dropped` and `cw.three.dropped_values` (lines of `<state> uniform|texture <name>`), and `dropped_values` in the `pipeline` command's reply. Every gate fails on it, and so does a `tools/programs.mjs` survey. A Water3D whose program has no view rectangle draws a split screen view by view rather than in one pass (the pipeline's `views_array_why` says `water (program table out of date)`).

When an app draws a combination its tables lack:

- a native development build builds the program on first use (`CW_THREE_BUILDER`, three.js r187 in an embedded QuickJS; a few hundred milliseconds), so nothing goes missing while you iterate;
- a cart or an exported build draws it with the nearest program its tables have that covers it (three.c's `t3_renderer_set_cover`), and says so as loudly as a missing state: an error per state naming the draw, the program it took and whether the picture is the same (`render: DRAWN WITH A NEAR PROGRAM: node "/root/Level/Crate" (mesh "Crate_LOD0"), MeshStandardMaterial "Painted wood": its program state standard+fog+map+l1100 is in none of the app's program tables; it is drawn with standard+fog+map+l1300, which draws the same picture`), then an error naming the exact command to run (`node tools/programs.mjs <your app>`) and this section. Which differences a program may cover:

  | The program differs by | Drawn |
  | --- | --- |
  | more lights of each kind | the same picture (the extra lights are inert; any draw takes the smallest such program) |
  | fog the draw has none of | the same picture: the fog's values make its factor exactly 0 |
  | a lighting part dropped from a shadow caster (cluster, csm, plain, gi, hfog, rim, skinshade) | the same shadow: a caster keeps only what shapes the geometry |
  | no fog, no received shadow, no scene environment map | without it |
  | a lighting part dropped from a colour program: plain (cost 1), rim (1), skinshade (1), cluster (2), clusteries (2), clusterns (2), csm (2), gi (2), hfog (2) | without it: Very Low's plain model, the clustered lights, the sun's cascades, probe light, the height fog on a blended surface |
  | anything else: a map, bones, morphs, instancing, an alpha test, a side, blending, a surface part (terrain, water, foliage, a game's surface), a part the material lacks | never: such a program reads what the draw does not bind, or draws another surface |

  A state no program covers is skipped as before: `render: NOT DRAWN: ...` names it the same way, a red banner across the top of the picture carries the command while any draw is skipped (so an empty screen is never a mystery), and the debug field `cw.three.undrawn` counts those states. With `CW_PROGRAMS_STRICT=1` in the environment (a native run) the run exits with status 4 at the first state no table has, covered or not. `CW_TEST_NO_COVER=1` turns covering off (the skip of v0.77 and before; gate `programs-cover`'s control);
- either way the state is reported: the pipeline's warning, `cw_pipeline_missing_states`, the debug fields `cw.three.missing` and `cw.three.missing_states` (every state no table has, covered or skipped; the covered ones also in `cw.three.covered` and `cw.three.covered_states`, `<state> <program state>` a line, and in the `pipeline` command's `covered_states`; the whole list up to 16 KB; it was cut at 1 KB, which hid states from the checks that read it; every tree's states, a Backdrop's or SubViewport's world included, kept for the run, where `cw_pipeline_missing_states` is one tree's), and natively `CW_PROGRAMS_LOG_DIR` or `T3_MISSING_LOG`. Every gate fails on a reported state and prints it.

Most of what a survey misses is not a new material but a surveyed material in an environment the run drew it in with another: a graphics preset switched in play (Very Low's plain lighting model, sun-only shadows), fog in one level and not another, a reflection probe's light, more lights than the run reached. In the example games' table history, 56 % of the states a table gained differed from one it already had only in such flags (fog, received shadows, the scene's environment map, the lighting parts cluster, clusteries, csm, plain, hfog and gi), 6 % only in light counts and 3 % only in the terrain's or water's quality part; 34 % were materials no table had. So regenerating a table adds its **variant closure** (`tools/lib/program-closure.mjs`): each surveyed material (its kind, its own features, its own parts) in every environment surveyed for its class (standard and physical share theirs; each other kind, blended materials, depth casters and each pass's G-buffer programs their own), at two light vectors (the most lights seen with that environment, and the most its class reached anywhere, which is what High's content drawn after a switch to Very Low needs), and each near terrain material in every terrain quality. An environment that cannot apply to a material is left out (the scene's environment map over its own envMap, lighting parts on water, the plain model on a kind that is not physically based). The closure goes into the manifest under a `# closure` line; it is idempotent, so a regeneration without new surveyed states adds nothing, and a table with a closure is not minimized (three.c draws each light count with the smallest program that covers it, so the usual case keeps its cheaper program). `# closure: off` in a manifest leaves it out (one table several apps share, a test's table that must stay incomplete); `# closure-max: N` bounds it (default 3000 states; more fails, naming the counts). Gate `programs-closure`: a High to Very Low switch no survey ran draws everything from the closure alone, and the same surveyed states without it miss `standard+instbig+shadow+l1200+s100+xplain`.

A closure state is a guess at a state no run drew, so its capture never fails the table: a closure state whose capture fails is left out, `SKIPPED` with the capture's own error (its missing values, or the part's exception) in the regeneration's output, in a summary at its end and in a `# closure skipped` line of the manifest, and the next regeneration tries it again. A surveyed state's failure still fails the regeneration, naming the capture's error. A game's own part composes with the engine's lighting parts in the closure as in the runtime: one written for a lit scene must also capture without a direct light (the scene's hemisphere light only, no sun: `l0001` and no `csm`), where the lighting model's direct() never runs, as the engine's `skinshade` does by adding nothing there. Gate `programs-closure-skip`: a game part with `skinshade` under the sun and in a sunless scene regenerates with no state skipped; a game part that assumes the sun is skipped from the closure and reported; control: the same state surveyed fails the regeneration.

To add the states, run the app through the tool, which merges what it lacked into the app's first table and regenerates:

    node tools/programs.mjs <app> [--gates]      # the app's runs (and its gates' runs), GL and WebGPU
    node tools/programs.mjs --projects <dir>     # a project outside the tree's build
    node tools/programs.mjs <app> --scenes LEVEL=a,b,c   # an app that picks its scene from the environment: one run per scene, the union of their states
    node tools/programs.mjs <app> --scenes 'SEATS=-1,0,1;-2,-2'   # values with commas: split at semicolons instead
    node tools/programs.mjs <app> --scene SEATS=-1,0,1,2          # one run with the whole value (repeat it for more)
    ninja -C build/native <name>_programs        # regenerate one table from its manifest

`--scenes` and `--scene` apply to `--carts` surveys too (each cart run gets the variable through its env request).

then commit the manifest and the generated C.

**Cutout shadows after an engine upgrade.** If a survey recorded a
material with an alpha test and its solid depth shader, regenerating
the table also prepares the matching masked depth shader. For example,
`standard+map+instbig+atest+ds+l0001+xcsm_foliage_gi` and
`depth+instbig+xcsm_foliage_gi` imply
`depth+instbig+map+atest+xcsm_foliage_gi`. The mask uses the material's
color and alpha textures, including their UV channels. A texture with
ordinary blending alone does not imply a cutout.

Run `node tools/programs.mjs --table games/forest/programs/forest.txt`
with your own manifest path. Inspect the added `depth` states, rebuild
the cart and verify `cw.three.missing_states` stays at zero on the first
level and after switching graphics quality. Survey the game again if
the original table lacks a caster with matching deformation and extension.
The `# closure: off` directive also disables this inference.

**A game repository's CI when its engine pin moves.** An engine release can change the states a game asks for (a new part on lit materials, a new feature in a state's name) without changing a table's stamp, so the configure's check alone cannot see it. A game's CI on a pin move: (1) regenerates every table with the new engine, `node <engine or sdk>/tools/programs.mjs --table <manifest> --table <manifest> ...` (Node only; it adds the variant closure the release brings) and fails when `git diff --exit-code -- '*/programs/'` shows a change, which names the stale table; (2) builds the release carts and surveys them, `CW_PROJECT_ROOT=<repo> node <engine or sdk>/tools/programs.mjs --carts <app> --dry --build build/native` for each app (each preset and each rung of Auto's ladder from the start and each switch both ways, on a GL and a WebGPU host, software rendering is enough), and fails when `out/programs-survey.json` lists any state; (3) runs its gates, which fail on any state in `cw.three.missing_states`, covered or not. A table several apps share, or one a test keeps incomplete, says `# closure: off`.

Every native and cart survey runs each graphics preset from the start and then switches the preset half way through a run, from High to each other preset and from each back to High (`--no-switch` leaves those runs out): a game builds content for the preset it starts on (more lights, a denser scatter, a different build of a level on High), and that content drawn with another preset's renderer state (Very Low's plain lighting model and sun-only shadows under High's omni lights, say) asks for states that no run started on one preset asks for. Those were the draws that vanished after a player changed the preset, or Auto stepped down, in play. `tests/programs-switch.mjs` holds it: a scene that adds shadow-casting omni lights on High draws everything after a switch to Very Low with a table surveyed as the tool ships, natively and as the dual cart through romdev on GL and WebGPU, and the same scene with a table surveyed `--no-switch` (the control) misses `standard+instbig+shadow+l1200+s100+xplain` and its error names the node. The survey also walks Auto's ladder (cartwheel/quality.h), not just the presets: each rung between two presets (High with shadows Medium, Medium with ambient occlusion off, Low with effects Very Low) from the start, High to each and back, and every step of the ladder both ways, since a rung asks for states no preset does (Low's omni shadows with Very Low's plain lighting model, `standard+instbig+shadow+l1200+xplain`) and Auto reaches it in play; a table surveyed on the presets alone drew those meshes with near programs (no shadows or fog) on such a rung. `--presets` takes the rungs too (`rung1`, `rung3`, `rung5`), `--no-rungs` leaves them out, and a run is put on a rung with the debug request `quality rung <0-6>` (natively `CW_QUALITY=rung<0-6>` too; Auto holds there in a test run). `tests/programs-rungs.mjs` holds it, with a table surveyed `--no-rungs` as the control. A cart is asked for states a native run is not (the host's quality and capabilities differ, so a native survey can miss them and the shipped cart shows the red banner): survey the dual cart that ships with `node tools/programs.mjs --carts <app> [--gates]`, which runs `build/cart-wgpu/carts/<app>.wasc` on a GL host (romdev's dual cart told to render with GL, `run-cart.mjs --dual-gl`) and on a WebGPU host, reads the states the cart reports and merges them into the app's table (`tests/programs-carts.mjs` checks it, with a fully covered cart as the control). Each cart (and each gate's run with `--gates`) is also run once as a player's host runs it, loaded with no seed (`run-cart.mjs --warmup-spread`, which on romdev now loads the cart unseeded): its warm-up spreads over frames under the loading screen and the clock is real, which a deterministic load (the whole warm-up inside frame 1) never shows. The warm-up's shader phase draws the scene a slice at a time, several slices a frame; each slice is a pipeline render of its own and now gets its own pre-render, so the cascaded sun (and anything else the tree registers before a render) is there for every slice. Before, only a frame's first slice had it: the later ones drew the sun as a plain shadowed light, states play never asks for (`standard+...+shadow+l1501+s100+xgi`), which no survey found and which kept a player's red banner up for good; and the probe grid baked during the first slice, from a scene still mostly hidden. The probe grid and reflection probes now wait for the warm-up's full render. Gate `warm-states` (sample `warm_states`: a cascaded sun, a probe grid, many meshes over few materials) loads the cart that way through romdev on GL and WebGPU and finds no missing state; its control, `CW_TEST_WARM_NO_PRERENDER=1`, drops the later slices' pre-render and must find one. A project's carts are surveyed from its own tree: run `--carts` from inside the project's checkout (the nearest directory with `build/cart-wgpu/carts` is the project; its app list is `build/native/apps`, or `build/cart-wgpu/apps` when it builds only carts), or set `CW_PROJECT_ROOT` to it; no `--build` is needed. The survey fails, naming the app and the host, when a run surveyed nothing (the cart did not load, never rendered a frame, or draws without the engine's pipeline, so it has no state list to read) and when there is no cart to survey; a run that surveyed nothing never reads as "no missing states". Generating captures on three.c's mock GPU (byte-identical to a real one), so it needs Node but no GPU. The tool minimizes a manifest: a program captured for more lights of each kind (and the same shadow casters) also draws scenes with fewer, so `standard+fog+l1701` replaces `standard+fog+l1001`.

Because the mock GPU accepts any shader, every regeneration then compiles the table's WebGPU programs with the WGSL compiler a WebGPU host uses (Tint, inside Dawn), on Mesa's software Vulkan (no GPU needed), and fails naming the state and the compiler's message when one is rejected: a table never ships a program that draws nothing on WebGPU (`tests/programs-wgsl.mjs`, with controls that must fail). Run it by hand on a capture directory with `node tools/lib/wgsl-check.mjs build/native/programs-cache/<table>-<hash>`. It builds each pipeline with the vertex buffers three.c binds (one per geometry attribute, the instance matrix in one buffer, the instance colour in its own; three.c's `vertexBufferLayout`), so the most a program can need, an `InstancedMesh` with vertex colours, tangents and instance colours, is 7 of the 8 every WebGPU device has; a program that needs more vertex buffers or attributes than a device allows is reported as over the device limits, naming its attributes, before it ships (sample `instanced_attributes` draws every optional attribute at once on GL and WebGPU).

Shading code of your own reads what r187's TSL gives it: `cameraPosition` (the camera's world position) in any program, and `attribute( name, type )` on a name outside three.c's own (position, normal, uv, color, tangent, skinning) reads the geometry's attribute of that name, which the game sets with three.c's `t3_geometry_set_named_attribute` on the mesh's geometry (`cw_node3d_object`); made with `t3_instanced_buffer_attribute_new` on an `InstancedMesh`'s geometry, it is read per instance. Give `attribute()` its type (float, vec2, vec3 or vec4): the program table's capture needs it. A draw whose geometry lacks an attribute its program reads is skipped and reported, on GL and on WebGPU. Both work on every material kind, Lambert included: a baked world's Lambert material (vertex colours, a light map) carries data of its own in attributes of their own names, never smuggled through `uv`, `uv1` or a black light map. `samples/surface_inputs` is the smallest example: a Lambert ground with vertex colours and a light map whose `heatmix` surface reads `attribute('heat', 'float')` and `cameraPosition` (`tests/surface-inputs.mjs` checks it on GL and WebGPU).

Two things to know when writing shading code of your own (a surface, [Writing your own surface](#writing-your-own-surface), or an extension under `src/*/extensions`):

- The Dawn the engine ships stops with an internal compiler error ("swizzle view instruction still has usages after lowering") on a swizzle of a swizzle of a variable, which TSL writes for `texture(t, uv).rg` followed by `.x`. Swizzle once (`texture(t, uv).x`, or `dot(k, vec2(a, b))` for a weighted sum).
- WGSL leaves the result of arithmetic on infinity and NaN to each implementation. Never pick between two whole results with `mix(a, b, w)` where `w` is 0 or 1 and the unused side can overflow: infinity times 0 is NaN, and a NaN in one channel comes out as black in that channel (the water once lost its green this way on WebGPU only, where a raw depth texel overflowed in a debug view mixed in by 0). Use `select(cond, b, a)`, and clamp texels that hold a large "nothing here" value (a depth copy holds 3e38 where nothing was drawn) before any use.

Vertex colours (`vertex_colors` on a material) take an rgb or an rgba attribute; a glTF exporter's default `COLOR_0` is rgba and draws, with its alpha ignored (three.c 0.186.19: the generated programs read the colour only). A colour attribute of any other width is refused and the draw is reported as skipped. `samples/vertex_colors` draws both and its gate (`vertex-colors`, GL and WebGPU) has a control with a refused attribute.

Texture filtering is the same on GL and WebGPU. A texture's `anisotropy` (1 by default; 8 is a good value for floors, roads and walls seen at a low angle, where detail otherwise smears into a blur) applies on both backends when its filters are linear with a linear mip filter (`T3_LINEAR_MIPMAP_LINEAR`, the default); the GPU clamps it to what it supports (16 at most). Wrap, filter and anisotropy can be changed at any time, also on a texture from the resource system after it loaded: the next draw uses them. A resource texture's colour space is fixed when it loads (see `cw_res_texture`). `samples/texture_filtering` draws a tiled floor at a grazing angle and a wall with resource textures, at anisotropy 8; its gate (`texture-filtering`) holds GL and WebGPU to the same picture, with a control that turns anisotropy off on WebGPU alone.

## The 3D node types

| Node | What it configures |
|---|---|
| `Camera3D` | `projection` PERSPECTIVE (`fov`) or ORTHOGONAL (`size`), near, far; the first `current` camera renders |
| `MeshInstance3D` | a primitive (BOX, SPHERE, PLANE, CYLINDER) scaled to `size`, or a `mesh` resource; material colour, metalness, roughness, emissive; `shading` STANDARD or TOON; shadows; visibility and baking properties |
| `DirectionalLight3D`, `OmniLight3D`, `SpotLight3D` | colour, energy, range, decay, cone, shadows, strength in volumetric fog |
| `WorldEnvironment` | background, ambient and hemisphere light, three.c fog |
| `PostProcess` | the pipeline's mode and post settings |
| `ProceduralSky`, `HeightFog`, `FogVolume3D` | sky and day cycle, height fog, volumetric fog |
| `LightmapGI` | baked indirect light |
| `ReflectionProbe3D`, `LightProbeGrid3D`, `LightProbeRegion3D` | reflections of the surroundings, bounce light |
| `CSGBox3D`, `CSGCylinder3D`, `CSGSphere3D`, `CSGCombiner3D` | block-out shapes baked into one mesh (greyboxing) |
| `VisibilityManager`, `Room3D`, `Portal3D` | culling, LOD, impostors, portals |
| `GPUParticles3D`, `Trail3D`, `ParticleAttractor3D`, `ParticleCollider3D` | particles and trails |
| `Decal3D` | projected decals |

Primitives are unit shapes shared per tree and scaled to `size`, and primitives with the same material properties share one material, so same-shaped, same-looking meshes draw as one instanced batch.

Geometry built in code goes on a MeshInstance3D with [cw_mesh3d_set_procedural](api:cw_mesh3d_set_procedural), so the VisibilityManager culls it (BVH, occlusion, portals) like any other mesh. The node retains the `t3_mesh` as a child, and the mesh keeps its own local transform, materials and shadow flags; while it is attached, the node's primitive, `mesh` resource and look properties are ignored, and no LOD chain is inferred ([cw_mesh3d_set_procedural_lod](api:cw_mesh3d_set_procedural_lod) builds one: [Procedural LOD](#visibility-culling-lod-and-impostors)). Passing NULL goes back to the property-driven geometry. It returns false for another node type or a mesh that already has a parent.

Opaque meshes draw front to back by the centre of their world bounds rather than by their origin, which orders merged world-space geometry and instanced scenery correctly (explicit render order, transparent and skinned objects keep three.js's ordering). `CW_SORT_ORIGINS=1` sorts by origin as three.js does, to compare.

three.c lights a surface with at most 8 lights of each kind (directional, point, spot, hemisphere); lights past that, in scene order, light nothing. The engine logs a `LIGHT CAP EXCEEDED` warning naming the count, once per kind. With many lamps, keep a few real lights on the ones nearest the view and show the rest as emissive (as `samples/showcase` does). Every property, with its type, default and range, is on the node's reference page, and a running app answers `props <node>` over the debug channel.

**A static world.** The engine brings the scene's world matrices up to date once a view, which walks every object of the scene. A game with a large still world (a city of tens of thousands of meshes) can keep that world's matrices itself, as three.js code does with `scene.matrixWorldAutoUpdate = false`: [cw_render3d_set_world_static](api:cw_render3d_set_world_static) on a Node3D leaves its subtree out of the engine's update (setting it updates it once): a top node holding a whole region, or each still building, rock and tree inside a world whose other children move, as many as the game likes (the nodes between such a node and the scene are still updated, each by itself). A Node3D inside it that moves updates its own matrices; three.c objects the game moves itself (its traffic, its crowds' roots, a light it turns) it updates with `t3_object_update_matrix_world` after moving them, as three.js code calls `updateMatrixWorld()` on its dynamic roots. A 21,600-mesh city saves about 1 ms of CPU a frame.

## The pass graph

A frame runs the tree's active passes phase by phase, and inside a phase by `order`:

| Phase | Built-in and module passes |
|---|---|
| SHADOW | "sky_env" (100: sky cube), "visibility" (2000: culling, LOD, impostor bakes) |
| PREPASS | "depth_prepass" when `depth_prepass` is on (depth of the opaque queue, alpha-tested cutouts still discarding; transparent and transmissive surfaces, colour and the sky are left out; on GL it draws into a framebuffer holding only the scene's depth, so no driver runs colour work for it) |
| OPAQUE | "backdrop" (-1000: the [backdrops](#backdrops-worlds-behind-the-scene) blended in, when there are any), "scene" (0: three.c renders the tree), "impostors" (100), "occlusion_queries" (900) |
| SKY | "sky_sun" (0: the sun disk) |
| EFFECTS | "decals" (100), "particles" (200), "height_fog" (300) |
| POST | "velocity", "ssao" (100), "taa" (200), "exposure" (290), "bloom" (300), "glints" (320), "tonemap" (500), "grade" (550), "aa" (600), "lens" (700), "debug_view" (10000) |
| OVERLAY | "canvas" (-100: the tree's 2D and UI), "app" (0: your render callback), debug draw at 1000 by convention |
| PRESENT | "visibility_restore" (1000), readbacks |

Passes declare what they read and write (`CW_RES_COLOR`, `CW_RES_DEPTH`, `CW_RES_VELOCITY`), and the graph acts on it: reading depth moves the scene offscreen and makes a depth copy for SKY and EFFECTS, reading velocity schedules the velocity pass, and colour writers in POST join a ping-pong chain of pooled targets.

A HUD on a scene app is the "app" overlay: draw with render2d in `base.render` and it lands after the 3D and the post chain. Adding a pass of your own is a descriptor and a callback. `samples/remote_target` adds a debug-draw overlay that outlines its movers:

@include samples/remote_target/main.c#debug_pass_exec

@include samples/remote_target/main.c#debug_pass_add

The header's comment walks through an EFFECTS pass that samples depth, and lists the rules a pass follows: raw GL is fine, the pipeline resets three.c's cached GL state around its own three.c renders, scratch targets come from `cw_pass_rt` and are yours until the frame ends, persistent ones (history buffers) from `cw_pipeline_rt_persistent`. Register a pass once per tree, from a node's enter_tree, a tree hook or app init; `cw_pipeline_set_pass_enabled` switches any pass, built-ins included.

Every pass can be timed on the GPU where the host has timer queries (natively; carts never use them). The timers are off until asked for, because reading them back costs the CPU every frame: `CW_GPU_TIMERS=1` turns them on from the start, and the debug command `pipeline`, which lists the passes, whether they ran and their GPU ms, turns them on from its first call. `cw_pipeline_pass_stats` gives the same in code (`gpu_ms` -1 while the timers are off).

### Check antialiasing on the device

After drawing a frame, ask the debug channel for `pipeline`. Compare
`max_samples`, the device limit, with `scene_samples`, the number of
colour samples used for the last scene view. For example, a compatibility
WebGPU player can report 4 and 1 for an HDR scene. A shared post pass
leaves the last view’s count intact.

For a custom three.c render target, check `cw_gpu_adapter_info()->core`
when `cw_gpu_backend() == CW_GPU_WEBGPU`. An RGBA16F target can resolve
four samples on core devices. Compatibility devices keep the half float
colour and draw one sample per pixel. RGBA32F targets draw one sample on
both. If fine detail needs more coverage, draw at twice the width and
height and downsample with linear filtering before tone mapping. Allow
for four times the pixels in the target budget.

### Shader warmup budgets

Scene apps automatically render portions of the scene under the loading
screen, including meshes outside the camera view. This prepares materials
and WebGPU pipelines before players turn the camera. To spread work over
more loading frames, set two soft limits in the app's init callback.

```c
cw_scene_warmup_budget(6.0, 2);
```

The runner yields after a complete slice when at least 6 ms have elapsed
or it has added at least two programs in this frame. A single mesh can
require several programs. The final full-scene render also finishes as a
unit. The default is 12 ms without a program limit. Pass zero for either
argument to restore that default. The settings persist across loading
phases. Deterministic tests normally skip this work. Use
`tools/run-cart.mjs --warmup-spread` to exercise the loading screen.

The `warmup` debug command reports shader work for the current or last
loading phase, including peak wall time per frame, the number of slices
and how often each limit caused a yield. Program counts combine new
renderer material programs with pipeline pass builds. GL material
programs restored from disk still count as work. A WebGPU pass can add
both a shader and a pipeline. Compare counts on the same backend.
For replay checks use `cw.gpu.warm_frames`, `cw.gpu.warm_slices`,
`cw.gpu.warm_programs`, `cw.gpu.warm_limit_yields` and
`cw.gpu.warm_time_yields`.

### Native GL program cache

Reuse compiled materials and render passes between native launches. Choose
a private local directory that only the game or its user can write. The
driver consumes binaries from this directory. Leave the variable unset to
disable caching. For example, from a checkout with the sample built, run
the following twice.

```sh
mkdir -p -m 700 out/my-gl-cache
CW_GL_PROGRAM_CACHE="$PWD/out/my-gl-cache" CW_GPU=gl CW_FRAMES=318 build/native/samples/post_stack
```

Use the debug command `pipeline cache` to see separate totals for three.c
materials and pipeline passes. A hit loads a linked program. A miss
compiles source. A rejected entry counts as a miss. Writes count completed
file replacements and skipped writes include oversized binaries and
unwritable storage. To track changes in a replay, inspect
`cw.gpu.material_hits`, `cw.gpu.material_misses`, `cw.gpu.material_rejected`
and the corresponding `cw.gpu.pass_*` fields. A binary hit adds nothing to
`cw.gpu.pass_builds`.

The key covers the final vertex and fragment sources, vendor, renderer,
GL and GLSL versions. A shader edit invalidates only the affected programs.
The engine checks the file length, checksum, binary format and link status
before using a program. There are 256 slots of up to 512 KiB each, with
a maximum of 128 MiB of binary data. Remove the directory between runs to
start cold. File access is synchronous, so measure startup on the target
device. The cache complements loading-screen prewarming.

This covers three.c materials and `cw_pass_program` / `cw_pass_program_vs`.
Other GL programs such as raw 2D shaders use their normal compilation path.
Carts, WebGPU and drivers without a binary format skip the cache.

### Render target budgets

Set a soft ceiling for the pipeline of a scene. This is useful for
reclaiming scratch images after changing resolution or switching effects.

```c
cw_pipeline *p = cw_pipeline_of(tree);
cw_pipeline_target_budget(p, 128ull * 1024 * 1024);
cw_target_memory m = cw_pipeline_target_memory(p);
```

After all views finish, pressure retires idle pooled images and unused
multisample attachments in order of last use. Named histories, pinned
prewarm resources and images used this frame survive. A budget of zero
keeps normal cache behavior. If the necessary attachments exceed the
limit, the frame still renders. Reduce the scene resolution or the cost
of the effects in use.

Ask the debug channel for `pipeline memory` to read `total`, `peak`,
`budget`, `over_budget`, `pooled`, `persistent`, `msaa`, `warm`,
`largest_key`, `largest_bytes`, `evictions` and `reclaimed`. The peak
samples storage before trimming. The largest key identifies a persistent
target. Reclaimed bytes accumulate across frames and may count a target
again if an effect recreates it.

These are estimates from dimensions, color format, four bytes per depth
sample and sample count. They exclude standalone targets, output buffers,
mesh and texture assets, driver overhead and delayed frees. See
[replay budgets](playtesting.md#recheck-a-capture-offline) for frame limits.

### Split screen in one pass

Split screen with a shared post chain (`cw_pipeline_set_views_shared_post`) draws its views into one target in one pass: the scene is one three.c render through an array camera (each view culled and sorted by its own camera, one render pass, the frame's uploads once), and every pass that draws a view's part of the picture runs once per view inside its rectangle. The picture is the one each view drawn on its own gives (the `views-array` gate holds them within 0.3% of their pixels on GL and WebGPU, at two and four views, at Very Low and with volumetric fog). It is on by default; `cw_pipeline_set_views_array(p, false)` (or the debug request `pipeline views_array 0`) draws each view on its own, and `cw_pipeline_views_array_used` (or the `pipeline` request's `views_array` and `views_array_why`) says what the last frame did.

The built-in passes that run per view all take part: clustered lights (each view's clusters over its own rectangle; the shadow atlas tiles every view samples), terrain (each view selects and draws its own patches and scatter: they sit on layers 28 to 31 in such a frame, so keep a game's own objects off those layers), the sun disk, decals, particles and trails, height fog, a water surface with its planar reflection and refraction (each view's own targets, at its own size), volumetric fog, SSAO, reflection probes and the light probe grid (captured and updated once a frame, in the first view's run), screen-space reflections and bounce light (each view's G-buffer and half-resolution targets its own, at half its size, over its rectangle), the depth prepass (through the same array camera as the scene), distortion (one buffer over the frame, each view's shockwave rings and heat haze in its rectangle), a lightmap bake, a VisibilityManager culling to each view's frustum, distance and rooms, and the viewmodel pass (each view's weapon in its rectangle). A frame is drawn view by view, as before, when it has any of these: a pass of the game's own (a pass says it can with `cw_pass_desc.views`), a view hook (`cw_pipeline_set_view_hook`), the sun's cascades (each view's cascades would have to be kept until the one scene render, a set of shadow maps a view, for no saving in drawing them), a VisibilityManager with occlusion culling, impostors or a level of detail per mesh, a view under a water surface another view sees from above (on GL), a light drawn in only some views, or one of the built-in passes below while it runs.

| Pass | Why it is drawn view by view |
|---|---|
| `velocity`, `taa`, `motion_blur`, `dof` | each view's previous frame (its camera's last matrices, its own history and velocity targets) would have to be kept per view; TAA, motion blur and depth of field all read the velocity or each view's focus |
| `exposure` | each view adapts on its own, from its own picture over frames (a pair of 1 x 1 targets a view) |
| `water_under` | the underwater look of a view whose camera is below a water surface |
| `terrainset` | a TerrainSet3D chooses its tiles from one camera (a Terrain3D draws per view) |
| `impostors`, `occlusion_queries` | a VisibilityManager's impostors and occlusion queries, as above |

The rest of the chain (`bloom`, `glints`, `tonemap`, `grade`, `aa`, `lens`, `debug_view`) runs once over the laid-out views with a shared post chain and is not part of the views' run; the overlays (`canvas`, `app`) draw after it. `pipeline`'s `views_array_why` names the pass that sent a frame back.

**What each view draws.** A game that shows or hides things per view says so once a frame with `cw_object_set_views(object, views)` (or `cw_node3d_set_views(node, views)`): the object and everything below it is drawn only in the views whose bit is set (bit k is view k), and `CW_VIEWS_ALL` takes it out again. That is what a view hook that shows and hides does, without the hook: a player's own model close up only in its own view and a lighter one in the others, a level of detail chosen from each view's camera, an item one player has collected gone from that player's view only, a sky dome a view (each centred on its camera). The frame stays in one pass; drawn view by view (with the one pass off, or for another reason) the masks hide and show each object before its view draws. The object's own `visible` still hides it everywhere. Shadows follow what a frame drawn view by view casts. The clustered spot and omni lights' shadows (the shadow atlas) are drawn in each view's lights pass from what that view draws, so each view's own level of detail casts its shadow there, and so do the small casters the Shadows setting keeps from that view's camera; the tiles a view's casters change are drawn again for it, as each view's run draws them. The other shadow maps (the sun's, a light the engine does not cluster) are drawn once a frame from what view 0 draws, as a frame drawn view by view draws them in view 0's run: an object left out of view 0 casts none of those (so with a level of detail per view, the level view 0 draws casts the sun's shadow). With `pipeline views_submit 0` (every view recorded before any is sent) the views share one atlas, so a frame whose views cast differently is drawn view by view. Shadows that differ by view cost what they cost view by view: each view whose casters differ draws the tiles again (a four-player derby whose cars change level of detail per view pays about the per-view frame time for its four shadowed floodlights). When the levels of detail need not cast differently, give them `cast_shadow = false` and let one unmasked caster stand in for all of them, on a layer no camera draws (the shadow maps draw every layer): the views then share each tile and draw it once. A light can only be in every view. Masks apply with two views or more; one view, and a SubViewport's camera, draw everything. Set them in the update or the render callback, before the frame draws (never from a view hook, which runs inside it). A hook stays for what masks cannot say: an object posed differently in each view (a player's own replay in its view, the race as it is in the others). Set the hook only on the frames that need it (`cw_pipeline_set_view_hook(p, NULL, NULL)` otherwise): a frame without one keeps the one pass. `samples/split_views` shows each case, and the `views-masks` gate holds its picture with masks in one pass to the picture its view hook draws (GL and WebGPU, two and four views, High and Very Low; a mask given to the wrong view fails it).

**The post chain's lens per view.** A shared post chain runs the vignette, chromatic aberration and grain once over the laid-out views: one vignette darkens the screen's corners, not each view's. `vignette_per_view` (a PostProcess property, `cw_post_settings.vignette_per_view`) puts them in each view's rectangle, as a chain of each view's own draws them (the `views-masks` gate holds them within 0.3% of pixels away from the seams; the seams differ between the two whatever the lens does, since a shared chain darkens them before the tone curve). The lens then is a pass of its own (not fused into the tone mapping or anti-aliasing): about one full-screen pass more.

**Each view goes to the GPU as it is drawn.** Each view's shadow-phase passes, depth prepass and scene are drawn in turn, and each view is sent to the GPU as soon as it is recorded (submitted on WebGPU, flushed on GL), so the GPU draws one view while the CPU prepares the next (`pipeline views_submit 0` records every view first, then sends them). A host that waits for each frame to finish before it starts the next then keeps, and betters, the overlap a frame drawn view by view had (the numbers below). On GL the views after the first clear and draw inside their own rectangle (a scissor, turned off again before the passes after the views, whose resolves and copies are blits). Before, GL recorded every view before any reached the GPU, and such a host paid the CPU and the GPU time one after the other, so one pass could be slower than the views drawn on their own. Measured on GL on a Steam Machine (Navi 33), release carts, romdev, interleaved rounds, wall ms a frame: a two-player ball game 8.33 with a view hook (view by view), 7.29 in one pass recorded together, 6.57 to 7.28 flushed a view; a four-player demolition derby 20.98 with a view hook, 16.48 recorded together, 14.65 to 14.96 flushed.

Measured in a four-player race on a Radeon 890M at 1920 x 1080 (the release cart, High, interleaved rounds, ms a frame): GL CPU 12.7 to 10.0 and GPU 7.1 to 6.4; WebGPU CPU 16.6 to 15.2 and GPU 7.2 to 6.3. Two players: GL CPU 8.0 to 7.2 (GPU the same), WebGPU CPU 10.8 to 10.5 and GPU 6.1 to 5.9. On a host that waits for each frame to finish before it starts the next (romdev's cart host; the same Radeon 890M, a race on map 1 at High, five interleaved rounds, wall ms a frame): WebGPU two players 27.4 view by view, 25.6 in one pass with every view recorded before any is submitted, 21.7 with each view submitted as it is recorded (the default); four players 36.4, 34.5 and 29.7. GL two players 14.6 to 12.6, four players 17.6 to 15.5. The `views-wall` gate holds one pass to no more than 5% over the per-view wall time on GL and WebGPU.

## The workflow

Every tree renders the way three.js r187 does: colours are linear, lights are physical units (directional energy is lux-like illuminance, omni and spot energy is candela-like intensity with inverse-square falloff, windowed to 0 at `range` when it is set), the scene renders linear HDR into RGBA16F, and the "tonemap" pass applies exposure, the tone curve (AgX by default) and the sRGB transfer. With exposure 1 and AgX, sensible values are a sun of 3 to 5, room lamps of 10 to 50 a few metres away and ambient 0.05 to 0.3; real photometric values work with `exposure_ev` around -14. A light's `energy` runs from 0 to 1000000, enough for a clear-sky sun's real 100000 to 130000 lux and for stadium and search lights in candela; mind the HDR image, whose RGBA16F holds at most 65504 a channel before exposure: a white Lambert surface facing a sun reaches that at about 205000 lux. A value outside the range is clamped to the range and the engine logs a warning the first time it happens for that light (the same goes for every property that has a range).

Pick colours darker than a colour picker suggests: they are linear, and the tone curve desaturates bright ones (`color(1, 0, 0)` shows as about (220, 90, 75) under AgX). When porting an r128 scene, convert display colours to linear values and retune light intensities under the current exposure and tone curve.

Each tree renders through its own pipeline; `cw_pipeline_set_output` sends it into a target instead of the screen, the pattern any render-to-texture or split-screen view uses.

## Inspect surface orientation

Set the PostProcess property `debug_view` to `NORMALS` for view space or
`WORLD_NORMALS` for world space. Both reconstruct the geometric surface
from neighboring depths, choosing the nearer depth difference along each
axis to reduce silhouettes leaking into adjacent objects. The world view
transforms the two tangent vectors by the camera world matrix before
taking their cross product. It encodes a camera-facing normal as
`0.5 + 0.5 * N`. Black marks an empty or degenerate surface.

A horizontal floor should stay green as the camera pitches. Normal maps
do not alter these geometric normals. Transparent surfaces that do not
write depth expose the surface behind them. Use the [capture walkthrough](guide:playtesting)
to compare both spaces at the same pixel.

## Compare metal finishes

The `ribbon` sample sweeps an asymmetric cross section around a closed
curve. Two light banks and warm and cool bounce light are generated in
a floating-point environment texture. The mesh uses a standard material
with metalness 0.975. Turn the band through the same angle to compare
highlights as the roughness changes.

```sh
ninja -C build/native ribbon
node tools/run-cart.mjs --host native --app ribbon --gpu webgpu --frames 6 --shot out/polished.png --state out/polished.json
node tools/run-cart.mjs --host native --app ribbon --gpu webgpu --frames 6 --env '{"RIBBON_ROUGHNESS":"0.65"}' --shot out/matte.png --state out/matte.json
```

Use GL by passing `--gpu gl`. The default is 0.19. Use 0.39 for satin.
The sample reads the override on the second tick so a cart host has time
to deliver it. Check `ribbon.roughness`, `ribbon.tick` and
`cw.three.missing` in the saved state. One rotation takes 720 ticks.
On a 60 Hz simulation, sampling every second tick gives a 12-second
loop at 30 fps.

## Inspect material properties

The PostProcess views `ROUGHNESS` and `METALNESS` encode their values as
grayscale from zero to one. `DIFFUSE` returns the linear diffuse contribution
used for indirect illumination, including the metallic attenuation. These
views draw the half-resolution material buffer separately, so their frame
times include diagnostic work. Use a normal render for performance tests.
See [playtesting](guide:playtesting) for pixel inspection on both backends.

## The post stack

The post settings are the fields of `cw_post_settings`, mirrored as PostProcess properties: MSAA, depth prepass, exposure (a multiplier and stops, and automatic exposure that follows the picture), tone curve (r187's: AGX by default, NEUTRAL, ACES_FILMIC, CINEON, REINHARD, LINEAR), energy-conserving bloom, GTAO at half resolution, TAA (Halton jitter, reprojection by the camera's and each moving mesh's motion, neighbourhood clip), FXAA or SMAA 1x, a 3D LUT grade loaded from a `.cube` file (`cw_lut_load_cube`), vignette, grain and chromatic aberration. `debug_view` shows depth, normals, material properties, AO, velocity or the bloom chain instead of the image. Nothing is lowered automatically: quality settings are the developer's.

**Depth of field** (`dof`, PostProcess properties `dof_focus_distance`, `dof_focus_range`, `dof_blur`, `dof_near_blur`) blurs what is nearer or farther than the focus, as a long lens does: a character select screen, a portrait, a cut scene. It runs on the HDR image before bloom, at full resolution: each pixel works out its blur from its view depth and gathers 32 samples on a golden-angle disk. A sample that lies behind the pixel counts only up to the pixel's own blur, so a sharp face never picks up the blurred wall behind it, while a blurred foreground still spreads over what is behind. `dof_blur` is the largest radius in pixels of a 1080 line image (it scales with the output height); `dof_near_blur` is the share of it used in front of the focus. A game usually turns it on for a menu or a close camera and off in play (set the properties on its PostProcess node from code). Very Low and Low effects detail turn it off. Cost: 32 colour and 32 depth reads a pixel at full resolution. On the Radeon 890M at 1920 x 1080 (post_stack, its depth of field segment against its plain segment, tools/perf-frame.mjs --gpu-timers, load average 10 to 12) it added about 0.5 ms of GPU time on GL and 1.2 ms on WebGPU; a Vega 8 (about a quarter of an 890M) should expect 2 to 5 ms, so keep it to menus and close cameras. Its gate is `post-dof`.

**Ambient occlusion and what it costs.** `ssao` is GTAO at half resolution: per AO pixel `ssao_slices` directions (2) each march `ssao_steps` samples (6) per side, rotated by a 4x4 pattern, and a full-resolution composite filters the 4x4 AO pixels round every pixel by distance and depth while it darkens the frame. On WebGPU the composite reads those 16 texels with 8 gathers and the pattern's order is worked out from the pixel's bits (since v0.103.0, the same picture byte for byte; gate `ssao-gather`). Measured in Ember Throne's wood at 1920 x 1080 on a Radeon 780M (WebGPU, 938 MHz): the pass costs 1.89 ms, of which the AO pass is about 1.1 ms and the composite about 0.75 ms (most of it the full-resolution read and write itself: a composite filtering at half resolution and upsampling 2x2 measured no faster). `ssao_slices 1` saves 0.48 ms and `ssao_steps 4` 0.29 ms, but both change the look: the visibility's contrast curve (`ssao_power`) is applied per AO pixel before the filter, so one slice reads darker than two and TAA's history cannot average that back. A game that wants them should judge its own frames. Under TAA (the next pass of the chain, one view) the composite is not a pass of its own since v0.113.0: the SSAO pass draws the AO pixels only, and the TAA pass filters them round its pixel the same way and darkens its pixel by that factor, and the neighbours it bounds the history with by the same factor. That saves the composite's full-frame read and write of the colour and its read of the depth: in the same wood on the 780M at full clocks (2600 MHz), SSAO and TAA together took 2.13 to 1.59 ms on WebGPU and 2.91 to 2.44 ms on GL, the frame 10.91 to 10.52 and 13.07 to 12.34 ms. The pixel is darkened exactly as the composite darkens it; where the occlusion changes from one pixel to the next (a blade of grass's edge) the history's bound moves a little, in Ember Throne's moving camera about 1.4% of pixels by more than 8/255, with no area that differs and no more flicker. `CW_TEST_AO_TAA=0` keeps the composite (gate `ssao-taa-fusion`). Without TAA, when SSR is the next pass of the chain (one view), the composite is not a pass of its own either (since v0.116.0): the SSAO pass draws the AO pixels only, the SSR trace reads the colour as the scene pass drew it and scales the reflection it takes at a hit by the occlusion of the texel under the hit (filtered as the composite filters it there), and the SSR composite takes its pixel's colour times its filtered occlusion, plus the reflection. A pixel nothing reflects in is darkened exactly as the composite darkens it, byte for byte; a reflection carries the occlusion of the texel under its hit where before the hit's four filtered texels each carried their own (samples/gi_room's mirror floor: at most 8/255, 0.03% of the picture over 2/255; Slop New York's route: 0.2 to 2.7% of the pixels differ, at most 13/255, none but 0.004% by more than 4/255). On Slop New York's route at 1920 x 1080 on a Radeon 780M at full clocks (2600 MHz) the composite's 0.54 ms a frame went and the SSR composite took 0.69 ms where it took 0.59 (the filter is in it now); on an RX 7600 the two cost about what the two passes did (its cache made the full-frame read and write cheap): the fusion saves bandwidth, which an iGPU lacks. `CW_TEST_AO_SSR=0` keeps the composite (gate `ssao-ssr-fusion`).

**MSAA on both backends.** `msaa` multisamples the scene pass. GL takes the sample count asked for (2, 4 or 8, up to what the driver allows); WebGPU multisamples 4x, its only count, for any of them. For an HDR scene WebGPU needs a core device: the engine asks for core WebGPU wherever the GPU has it (natively, and the cart hosts do too: romdev, wasmcart-native and the test harness's browser), so an HDR scene with ambient occlusion, decals, fog or a sky is smoothed as on GL, and the passes after the opaque phase see the multisampled depth's first sample, as GL's resolving blit gives them. On a device that offers only compatibility mode (a GLES-class GPU), WebGPU multisamples an RGBA8 scene with no depth-reading pass and draws anything else single-sampled, with a warning in the log. `cw_gpu_adapter_info()->core` says which device a run got, and `CW_WGPU_FEATURE_LEVEL=compat` runs a native build that way, to check a game still looks right there. `samples/msaa_hdr` (gate `msaa-hdr`) is a fence, wires and grass against a low sun with HDR, ambient occlusion, decals and 4x MSAA, held to GL within 0.04% of pixels. On the 890M at 1920 x 1080, 4x MSAA costs WebGPU about 0.3 to 0.6 ms of GPU time at the Low and Medium presets and 0.7 to 1.5 ms at High and Ultra (GL 0.25 to 0.8 ms), with one view or four (the views split the same pixels); budget roughly three times that on a Vega 8. The Anti-aliasing setting's Off, FXAA and SMAA turn the scene's MSAA off on both backends (Very Low, Low and Medium); Full, on High and Ultra, keeps the game's MSAA, and `cw_quality_keep_msaa(true)` keeps it on every value but Off.

**Distortion inside the tone curve.** Heat haze and shockwaves (cartwheel/explosions.h) bend the finished frame in a full-frame pass of their own. `fuse_distortion` (off by default) does the same bending inside the tonemap pass, with the same guards and rounding, and saves that pass's read and write of the HDR frame (about 0.45 ms at 1080p on the 890M); bloom then glows from the unbent frame, which is the one difference.

**A game's own grade inside the tone curve.** A grade in scene-linear colour (contrast, saturation, a tint, a vignette: anything a pixel works out from its own colour and place) can be a POST pass of the game's between bloom and the tonemap pass, but that pass reads and writes the whole HDR frame, and it keeps bloom's composite in a pass of its own too. `cw_pipeline_set_scene_grade(p, glsl, wgsl)` hands the engine the grade as a function instead (`vec3 cw_scene_grade(vec3 c, vec2 uv)` and its WGSL twin, with two vec4 parameters set by `cw_pipeline_set_scene_grade_params`); the tonemap pass runs it on each pixel after bloom's composite and before the curve, its value rounded as an RGBA16F target would hold it, so the picture is the one the separate pass draws, with two full-frame passes fewer (the grade's and bloom's composite). `samples/post_scene_grade` draws both ways; gate `post-scene-grade` (GL and WebGPU) holds them within 0.05% of pixels over 2/255, with the grade left out of the tonemap pass as its control. With a scene grade the Low and Very Low presets keep FXAA and the height fog in passes of their own.

**A game's metered exposure inside bloom and the tone curve.** A game that meters its own picture (a camera's exposure worked out on the GPU from the lit frame into a 1 x 1 target, eased over frames, never read back) used to apply it in a POST pass of its own before bloom, a read and write of the whole HDR frame, often with a highlight roll-off so pools of sun many times white do not clip and glow. `cw_pipeline_set_scene_exposure_texture(p, rt, decode)` hands the engine that target: bloom's first level and its composite and the tonemap pass read its texel where they apply `cw_pipeline_set_scene_exposure`'s scale (which still multiplies in, as a white balance of the game's), so the frame is exposed where it is read and the pass goes. `CW_EXPOSURE_TEXEL_RGB` reads the texel's rgb as the scale; `CW_EXPOSURE_TEXEL_EV100` reads a camera's EV100 in red and a gain per channel in green, blue and alpha (a metered white balance) and scales by gains / (1.2 x 2^EV100). `cw_pipeline_set_scene_highlight_rolloff(p, knee, max)` rolls the exposed colour off from `knee` toward `max` by its brightest channel (the hue holds), before bloom glows from it. A metering pass that ping-pongs two targets sets the one it wrote each frame, from inside the pass (the setter costs nothing; only turning the texture or the roll-off on or off builds programs). A pipeline without them draws as before, byte for byte. `samples/exposure_texture` meters scene3d's level into (EV100, gains) and draws both ways; gate `post-exposure-texture` (GL and WebGPU) holds the fused picture within 0.05% of pixels over 2/255 and 8/255 at most of the pass's (measured: none over 2/255, 1/255 at most; bloom's first level rolls off its bilinear reads, where the pass rolled off each pixel before them), with one POST pass fewer and the roll-off visible (3.9% of the pixels change without it); the engine not reading the texture (`CW_TEST_SCENE_EXPOSURE_TEX=skip`) and the tonemap pass without the exposure (`CW_TEST_SCENE_EXPOSURE=skip`) are its controls. Measured on a 780M at fixed clocks (the reference unit), `exposure_texture_perf` at 1920 x 1080 (`tests/exposure-texture-perf.mjs`, both variants in one hold, three rounds alternating): the game's expose pass costs 0.19 ms of GPU time; folded in, the frame is 0.05 ms shorter on WebGPU (0.01 to 0.09 a round) and 0.09 ms on GL (0.04 to 0.13): what bloom's first level and the tonemap pass do more (each read scaled, the texel decoded, the roll-off where a highlight is) costs back most of the pass on a GPU this slow at so light a frame; bloom's first level rolls off only where a tap passes the knee (rolled in line at every tap it cost more than the pass saved). Bloom multiplies by a scene exposure only where one is set: its levels after the first, and every level and the composite when no exposure is set, draw with programs that leave the multiply out (a scale of 1 multiplies exactly: the same picture byte for byte, gate `bloom-plain`).

**Highlights that keep their texture (local highlight compression).** A beam of sun on a sandy floor can be thirty times white; a tone curve that keeps the rest of the frame right clips it to a flat white, and a highlight roll-off only turns that white into a flat cream, since past about one stop over white every curve is almost flat. `cw_pipeline_set_scene_highlight_compression(p, pivot, ratio, edge_stops, saturation)` brings such regions down into the curve's range while the texture inside them keeps its contrast and the colour stays the surface's. Each pixel's brightest channel, in log2 at the curve's input (after the scene exposure, its texture and the PostProcess exposure), is split into a base, its neighbourhood's, and the detail above it; over `pivot` the base keeps `ratio` of its stops (0.1: a pool 5 stops over the pivot ends half a stop over; 0: every bright region flattened to the pivot, its texture on top), with a soft knee a stop wide; the detail is kept and the channels are scaled alike, so the hue holds. A pixel under the knee (half a stop under the pivot) with no highlight beside it is left as it is, so the dim parts of the frame, the walls in shade, never change. The neighbourhood is the frame's log brightest channel at half its size, written in the alpha of bloom's first level when bloom runs on a half-float chain (no pass of its own) and otherwise by one small pass before bloom (`highlight_base`), read by joint bilateral upsampling from five reads (the pixel's and four 8 pixels away diagonally): reads more than about `edge_stops` from the pixel count little, and the base stays within a third of `edge_stops` of the pixel's own value, so a highlight's rim is compressed as its middle is (a plain blur compresses a rim less and draws a bright line round every pool). A pixel well under the brightest read round it, an edge's antialiasing that mixes a little of a highlight many times brighter into the dark beside it, has the part over its own base brought down as that highlight is, so no pale outline is left where the highlight was. `saturation` (0 to 2) is for light that clips whiter than the lit surface looks: a white sun on sand, whitened more by a curve's shoulder, reads brought down as a grey or cream decal on a warm floor. The compressed colour's ratios to its brightest channel are raised to 1 + saturation x w, where w grows with the stops the region lost (full from 2.5), so a pool of sun takes the colour of the lit surface while a sunlit wall just over the pivot loses little and keeps its colour; 0 keeps the light's own colour. `edge_stops` a little over the texture's own range (0.6 to 1.5) keeps the most texture with the thinnest rims. A grade whose shoulder is nearly flat where the compression leaves a highlight (a pivot over the brightest lit surfaces puts it there) shows the texture inside at a fraction of its contrast: `cw_pipeline_set_scene_highlight_detail(p, gain)` (1 to 8, default 1, since v0.109.0) scales the fine texture inside a compressed region (how far a pixel stands from its own 4 x 4 block, up to about 0.2 stop; more is an edge or a pebble and is left alone, so nothing is haloed), ramped in with the stops the region lost so a surface just over the pivot keeps its own. A grade whose shoulder is nearly flat where the compression leaves a highlight (a pivot over the brightest lit surfaces puts it there) shows the texture inside at a fraction of its contrast:  (1 to 8, default 1, since v0.109.0) scales the fine texture inside a compressed region (how far a pixel stands from its own 4 x 4 block, up to about 0.2 stop; more is an edge or a pebble and is left alone, so nothing is haloed), ramped in with the stops the region lost so a surface just over the pivot keeps its own. The compression runs in the tonemap pass after bloom's composite (the glow round a pool is compressed with it) and before the scene grade and the curve; with `cw_pipeline_set_scene_highlight_rolloff` set too, the roll-off runs after the compression, on what it leaves over the knee (bloom's levels still glow from the rolled-off frame). A game whose grade has a per-channel shoulder should put the pivot over its brightest lit surfaces: Erosion (its own filmic grade) uses pivot 3, ratio 0.05, edge 1, saturation 1 and a detail gain of 6, which leaves its sunlit walls as they were (in two frames of Ember Slot, 0.04 to 0.6% of the pixels outside the pools move by over 2/255, and 0.05% at most by over 10) and turns pools of sun from flat white into warm cream with the sand's grain readable. pivot <= 0 or ratio >= 1 turns it off (the default): a pipeline without it draws as before, byte for byte (`exposure_texture`, `post_scene_grade`, `post_stack` and `scene3d` compared with v0.106.0's builds on GL and WebGPU: no pixel differs). `samples/highlight_compression` lights a sandy floor with a beam about thirty times white beside a wall; gate `highlight-compression` (GL and WebGPU) holds that the pool keeps its grain where the curve alone clips it and the roll-off alone flattens it, its rim is no brighter than its inside, the dim floor and wall near it do not change, the pool's colour is the lit sand's (its saturation at least 0.8 of the sand's beside it, its hue within 10 degrees), and the scene exposure from a 1 x 1 texture draws the picture of the same exposure set elsewhere; its controls are the tonemap pass without the compression (`CW_TEST_HC=skip`), a plain blur's base (`CW_TEST_HC=noedge`), a pivot under the floor, no saturation (`HC_SAT=0`) and the neighbourhood without the exposure's log (`CW_TEST_HC=noexp`). Measured on a Radeon 780M at fixed clocks (the reference unit), Erosion at 1920 x 1080 High with pivot 3, ratio 0.05, edge 1 and saturation 2: the tonemap pass costs 0.07 to 0.075 ms more and bloom's first level 0 to 0.01 ms (WebGPU pass timers, two rounds); the whole frame in a 6-round A/B, WebGPU +0.08 ms (95% interval -0.01 to 0.16, not resolved from noise) and GL +0.08 ms (0.01 to 0.16). A pixel more than half a stop under the knee leaves before any read, and the neighbourhood is five reads, so a frame with few highlights costs little more than the base's write.

**A depth prepass for the big occluders alone.** The depth prepass lets each pixel be shaded once, but it draws every opaque mesh twice, and in a scene of many small meshes over a few big ones its geometry costs more than the shading it saves. `depth_prepass_layers` (a PostProcess property, a layer mask) draws in the prepass only the objects on those layers, in place of the camera's: put the big occluders on a layer of their own (a city's buildings, a level's walls) and the rest draws in the scene pass as without a prepass, its hidden pixels skipped by the occluders' depth. Put the scene's lights on that layer too (three.c finds the lights by the camera's layers, and the prepass must draw with the scene pass's programs; a light node's `layers`, the environment's lights by their objects). Slop New York's port on an RX 7600M XT at 1920 x 1080: the whole scene's prepass costs 1.8 to 2.1 ms of GPU time and saves 1.0 to 1.6 ms of the scene pass; its buildings alone cost 0.7 to 0.8 ms and save 0.9 ms. With `depth_prepass_layers` set the prepass is drawn inside the scene pass from the scene render's own sorted list, on WebGPU and (since v0.101.0) on GL, so it costs no second walk or sort of the scene; a prepass of the whole scene (no layers) is still a render of its own, which walks and sorts the scene again (about 0.9 ms a frame for that city's 21,600 meshes), so it is for a frame the GPU limits. On GL the inline prepass of the buildings took Slop New York's route from 8.56 to 7.77 ms a frame in Chromium (a GPU-limited frame: fewer of the long frames where the browser waits for the GPU). The screen-space reflections G-buffer is written by every opaque material of the scene pass, so a prepass does not move what it holds by changing the draw order.

**What the prepass drew writes no depth again (v0.105.0).** In the scene pass after a depth prepass, the meshes the prepass drew are drawn with no depth written: the depth is already the prepass's to the bit, so the picture and the depth are the same, and a draw that writes no depth can be depth tested before its fragment program runs even when that program discards. That matters most for alpha-tested foliage: with depth written, a leaf card's discard kept the GPU from testing its depth early, so every leaf behind the nearest one was shaded and then thrown away. Ember Throne's wood on a Radeon 780M at 1920 x 1080 High: WebGPU 29.0 to 21.5 ms a frame (p95 30.1 to 22.2; the scene pass 18.3 to 10.8 ms), GL 34.4 to 25.3 ms (p95 36.6 to 26.3). It is automatic (three.c v0.187.42; a mesh off the prepass's layers writes its own depth as before), and the debug field `render.prepass_loaded` counts the scene render's draws that left their depth to the prepass. `T3_TEST_PREPASS_DEPTH_WRITE=1` writes depth from every draw as before (gate `prepass-loaded`).

**Cut-out cards over the prepass are tested depth EQUAL (v0.117.10).** A mesh whose colour program discards (an alpha-tested leaf card, alpha to coverage) has no depth program, so the prepass draws it with that same program, and the depth it leaves is the card's exactly where the card kept a fragment. Its scene-pass draw then tests depth EQUAL instead of LessEqual: the same fragments are drawn, and the cut-out parts of the card, where only the background was behind, fail the depth test before the fragment program runs (LessEqual let them through to be shaded and discarded). The program keeps its discards, so crossing and coplanar cards draw exactly as before. Ember Throne on a Radeon 780M at a fixed 2600 MHz, WebGPU: the wood 9.79 to 9.12 ms a frame (p95 10.38 to 9.66), the spire 8.99 to 8.68 (p95 9.85 to 9.34). It is automatic (three.c v0.187.60); the debug field `render.prepass_equal` counts these draws, and `T3_TEST_PREPASS_EQUAL=0` draws them as before (gate `prepass-equal`).

**The meshes around the camera are drawn depth-only first.** The opaque queue is sorted front to back by each mesh's bounding sphere, and a mesh whose sphere holds the camera (a sky box, a sea or ground plane under a level, a room around the view) has no front or back as a whole: it often sorts near the front, so its fragment program ran on every pixel the meshes in front of it covered afterwards. The scene render now lays the depth of such meshes first, inside its own pass (the same inline prepass as `depth_prepass_layers`, with or without that setting): plain opaque meshes (no alpha test or alpha to coverage, not an InstancedMesh, whose bounds hold instances spread over a scene) of at most 2,048 triangles, so the depth-only draws cost a few microseconds each. The colour draws keep their order, so the picture is the same, equal depths included (three.c `t3_renderer_set_prepass_enclosing`). Slop New York's harbour plane was shaded under every street pixel: at a street frame the RX 7600's scene pass went 3.41 to 2.90 ms on WebGPU and 3.88 to 3.26 on GL, the browser route's WebGPU GPU time 4.76 to 4.60 ms. A frame where the mesh around the camera is in plain view pays its depth-only draw (0.02 ms there). `pipeline_test prepass_enclosing <n>` sets the most triangles (0: off) on a running cart, `CW_TEST_PREPASS_ENCLOSING=<n>` from the start.

**The GL prepass skips the lighting of alpha-tested draws (v0.117.0).** A prepass draw with no depth program of its own (an alpha-tested or alpha-to-coverage material such as a leaf card, a skinned mesh) keeps its colour program on GL, built with its colour reduced to its alpha: the same discard and the same depth to the bit, without the lighting the driver ran with colour writes off (three.c v0.187.53). WebGPU drivers drop that work by themselves. Debug field `render.prepass_alpha` counts those draws; `T3_TEST_PREPASS_ALPHA_OFF=1` draws the colour program as before.

One limit stated in the header: SMAA has no diagonal pattern search yet.

### Automatic exposure

`auto_exposure` on the PostProcess (or `cw_post_settings`) makes the picture follow what it shows, as an eye or a camera does: walk out of a cave into daylight and the picture is bright for a moment, then settles; walk back in and it is dark for a moment longer, then the cave comes up.

Each frame the "exposure" pass takes the average of the frame's log luminance (the geometric mean, which a few very bright pixels do not drag) through four small reductions, and moves a state toward the exposure that would put that average at `auto_exposure_key` (0.18, middle grey):

| property | default | |
|---|---|---|
| `auto_exposure_key` | 0.18 | the average scene-linear brightness the picture is brought to: lower for a night look, higher for a bright one |
| `auto_exposure_min_ev`, `auto_exposure_max_ev` | -3, 3 | how far the automatic part may darken and brighten, in stops, so a black screen is not lifted to grey and a white one not crushed |
| `auto_exposure_speed_up` | 3 | how fast it follows a picture that got brighter (1 / seconds) |
| `auto_exposure_speed_down` | 1 | how fast it follows a picture that got darker |
| `exposure`, `exposure_ev` | 1, 0 | still the base: `exposure_ev` is the exposure compensation, in stops, on top of the automatic part |

It always moves by a share of the way (1 - e^(-seconds x speed)), so a change of light swells in and out and never steps or flickers; `tests/auto-exposure.mjs` holds it to at most 8% of the mean brightness a frame and one direction until it has settled, and `tools/flash-check.mjs` passes over the transitions. The first frame starts adapted, and so does the frame after `cw_pipeline_exposure_reset`: call it at a cut to another place, a level load or a fade from black, where adapting from the last picture would be wrong.

The state never leaves the GPU: two 1 x 1 targets alternate, and the tonemap pass reads the latest. Nothing is read back, so there is no stall and no delay that differs by host, and the adaptation's clock is the frame clock, so a deterministic run makes the same sequence on every host and both backends. In split screen each view adapts on its own. It runs on every graphics preset, Very Low included, because a preset must not change how bright the picture is; it costs four tiny passes (the largest an eighth of the frame's size): 0.09 to 0.15 ms of GPU time at 1920 x 1080 on a Radeon 890M (WebGPU, every preset).

`samples/post_stack` ends on it: the room, its lamps turned up 30 times, and back down.

### Glints

`glints` on the PostProcess gives what is brighter than `glint_threshold` thin star rays, as a camera's star filter or a stopped-down iris does: a lamp, a spark, a gem's highlight, sun glitter on water. `glint_points` picks 4, 6 or 8 rays, `glint_length` their reach as a share of the frame's height (0.12), `glint_rotation` the star's turn and `glint_intensity` their strength. The rays keep the light's colour and are added in scene-linear light before the tone curve, so they bloom and tone map with the rest.

The work is done at a quarter of the frame's size: the bright part is cut out (a 4 x 4 box of the frame per texel, so a one-pixel light does not flicker; what is over the threshold counts up to twice it, so a whole bright wall does not wash the frame out), each ray is two passes of 7 reads, and one full-size pass adds the sum. Small bright things make the best stars; a large light makes a soft cross as wide as itself. Off on the Very Low and Low presets. With four rays it takes 0.52 to 0.60 ms of GPU time at 1920 x 1080 on a Radeon 890M (WebGPU; ten passes, nine of them at a quarter of the size).

### Motion blur

`motion_blur` on the PostProcess smears what moved while the shutter was open along its motion. It reads the velocity target, so the camera's motion and every moving mesh's own blur alike: a fast pan, a spinning wheel, a swung arm, each box of an instanced swarm.

| property | default | |
|---|---|---|
| `motion_blur_shutter` | 0.5 | the share of the frame time the shutter is open: 0.5 is a film camera's 180 degrees, 1 the whole frame |
| `motion_blur_samples` | 10 | reads along the motion, a pixel |
| `motion_blur_max` | 32 | the longest blur, in pixels of a 1080 line image |

The pass first finds the largest motion in each 16 x 16 pixel tile and its neighbours, and copies every pixel whose tile holds none, so a still picture costs almost nothing. Elsewhere each pixel reads its samples along that motion and weighs each by depth and by how far the sample's own motion (or the pixel's) would carry it: a moving thing blurs past its outline over what stands still behind it, and nothing still is blurred by what moves behind it.

What it leaves alone: the UI and every overlay (they draw after the post chain), and a first person viewmodel (`Camera3D` `viewmodel_layers`), which has no motion in the velocity target and is the nearest thing on its pixels. It is off on the Very Low and Low presets, reads 0.6 of its samples on Medium and 1.5 times on Ultra. At 1920 x 1080 on a Radeon 890M (WebGPU) the pass took 0.6 to 0.9 ms with `samples/post_stack`'s bar sweeping the frame (Medium, High and Ultra within each other's noise on a busy machine), on top of the velocity pass's 0.15. It is also off while the player's reduced motion setting is on (`cw_ui_set_reduced_motion`, [Localization and accessibility](guide:l10n-a11y)): the pass does not run at all.

### Motion vectors

The velocity target (`CW_RES_VELOCITY`, an RG16F image of each pixel's motion since the last frame in uv units) holds two things. The camera's motion is rebuilt from depth for the whole frame, which is exact for everything that stood still. Then every mesh that moved since the last frame is drawn over it with the scene's depth for the depth test: a node that moved or turned, a skinned mesh whose bones moved, and an instanced mesh whose instance matrices were written. Each is drawn with one small program that places the vertex where it is now and where it was a frame ago (the previous world matrix, the previous bone matrices, the previous instance matrices), so a walking character's limbs, a spinning prop and every box of an instanced swarm carry their own motion.

When an instanced mesh grows or shrinks, each surviving slot keeps its
previous transform. Newly active slots inherit the mesh's world motion
with no previous local movement. This works automatically when the order
stays stable, including a pool that spawns or retires objects at the end.

If the game compacts a pool, match each current slot to its previous
rendered slot with [cw_velocity_remap_instances](api:cw_velocity_remap_instances).
For example, after removing the second of four objects, move the last
object into the hole and spawn a replacement at the end.

```c
// After writing the four current matrices, before rendering
swarm->instance_matrix->version++;
const int previous[] = { 0, 3, 2, -1 };
cw_velocity_remap_instances(tree, &swarm->mesh.base, previous, 4);
```

The function copies the mapping for one frame. Use -1 for a spawn or
teleport. On a frame with multiple simulation ticks, use indices from
the last rendered frame. Keep the count unchanged between the call and
the draw. An invalid entry leaves any earlier valid mapping intact.
The first frame has no pose history and needs no mapping. The
`velocity-resize` gate compares a growing, shrinking and reordered
swarm with a fixed-order reference on GL and WebGPU.

Opaque meshes with position morph targets also carry the motion of the
shape itself. Both absolute and relative targets work. For a skinned mesh,
the pass applies the previous bind and bone transforms to the previous
shape. A new geometry or a mesh returning after a hidden frame starts
without a velocity streak. The engine keeps the influence weights and
builds a local position texture on the CPU only when needed for a draw.
The texture takes 16 bytes per vertex, with rows padded to 1024 vertices
for larger meshes. A stationary shape can reuse it while its skeleton
moves. The `velocity-morph` gate compares the velocity image for an object
translation with the same displacement from a relative target, an absolute
target and a target combined with a moving joint.

A stationary mesh needs no velocity draw. The pass compares each mesh's matrices with the last frame's, keeps the previous pose by swapping two buffers when it changed, and uploads bone and instance data only for the meshes it draws. A scene with no moving mesh pays the comparison and no draw. In `samples/motion_vectors` at 1920 x 1080 on a Radeon 890M (WebGPU) the whole velocity pass takes 0.17 ms of GPU time with the three movers drawn (a 19-bone character, 48 instances, one mesh), the same within noise as with the camera's motion alone; drawing them costs about 0.5 ms of CPU time in a development cart. The debug fields `cw.velocity.objects` and `cw.velocity.tracked` report how many meshes were drawn and how many are followed. Terrain scatter cells (grass, stones, trees) rewrite their instance matrices every frame the camera moves, to fade instances out with distance and swap their level of detail; that only rescales each instance where it stands, so it counts as standing still (camera motion only), as the wind's sway does (it is in the shader). `CW_TEST_VELOCITY_SCALE_ONLY=0` counts those writes as motion again (a control).

On WebGPU the camera's motion is written by the copy of the linear depth that the passes after the opaque phase sample (its second attachment, the same arithmetic on the same depth at the same pixel), so the velocity pass draws only the moved meshes and the frame reads its depth once less; the velocity target holds the same bits (`tests/velocity-copy.mjs`, `CW_TEST_VEL_COPY=0` the separate full-screen pass). In Ember Throne at 1920 x 1080 on a Radeon 780M (WebGPU, 2600 MHz) the velocity pass went from 0.29 to 0.47 ms to 0.10 to 0.26 ms and the frame's GPU time down by 0.04 to 0.14 ms (six areas, one interleaved run).

On GL the previous bone and instance matrices of every mesh drawn go into one texture the engine owns, written with one upload before the first draw; each mesh reads its own texels from an offset (`ext.velInfo`). An upload is a GPU copy with a wait around it on Mesa radeonsi, so one per mesh cost as much as the draws: in Ember Throne's wood (86 meshes moved) the GL velocity pass took 0.37 ms on a Navi 33 GPU (Radeon RX 7600 class) against 0.19 on WebGPU, and 0.18 with the uploads left out. The framebuffer of each velocity target with the scene's depth is made once and kept. The moved meshes are drawn as a pass of their own (three.c's `t3_renderer_render_objects`), not as a render of the whole scene with everything else hidden: no scene walk, no lights and no shadow step for a few draws. `MV_CROWD=1` gives `samples/motion_vectors` a crowd (63 meshes in the velocity target: 33 skinned walkers, 13 instanced swarms written every frame, 17 turning meshes) and the GPU times as debug fields (`gpu.scene`, `gpu.velocity`, `gpu.frame`); `tests/velocity-objects.mjs` holds its velocity buffer bit for bit to the way before (`CW_TEST_VELOCITY_LEGACY=1`: three.c's data textures, one a mesh), with each mesh reading 4 texels past its own (`CW_TEST_VELOCITY_ATLAS_SHIFT=1`) as a control that must fail.

TAA reads it: a pixel reprojects its history along the motion of the nearest surface in its 3 x 3 neighbourhood, so the antialiased edge of a moving object follows the object. With only the camera's motion a moving character smeared and its edges broke up, because its history was read from where the background had been.

Following the motion was not enough on its own: on a fast mover TAA was still twice as far from the true picture as no TAA at all. Three things caused it. The frame is drawn with a sub-pixel jitter, and where little history survives that jitter shows: a turning bar sat up to half a pixel off where it was. A history resampled every frame softens what moves, and a turning thing's shading moves on. And the ground a mover uncovers still held the mover in its history, which the neighbourhood clip lets through next to the mover's edge. So a pixel that moves now takes the frame unjittered (a 4 x 4 Catmull-Rom of the jittered frame at the pixel's own centre, in a tonemapped space so bright edges do not grow, held inside its 2 x 2 neighbours), its history weight falls with its speed (from the PostProcess's `taa_feedback` to 0.25 by one pixel a frame), and a pixel whose history surface left (the last frame's motion there is not this pixel's) drops its history. Still pixels are as they were: the jittered frame into a full-weight history, so a still picture is exactly as sharp. Measured against a picture of the same frame rendered with 36 samples a pixel (`tests/motion-vectors.mjs`, mean error in display levels over the mover's pixels, 640 x 360, GL and WebGPU within 0.02):

| mover | TAA | no TAA | TAA before the moving-pixel terms | camera motion only |
|---|---|---|---|---|
| a bar turning 0.21 rad a frame (`samples/post_stack`) | 1.37 | 1.70 | 3.40 | 6.4 |
| a mesh turning 0.17 rad a frame | 1.58 | 2.17 | 6.13 | 8.4 |
| a skinned character walking and sliding | 3.99 | 4.02 | 6.55 | 10.4 |
| an instanced swarm on two counter-turning rings | 2.92 | 3.43 | 5.29 | 8.4 |

The test holds TAA at or under no TAA on every mover (its control, TAA without the moving-pixel terms, `CW_TEST_TAA_STILL_ONLY=1`, must fail that) and the still yard under TAA as sharp as before (error within 2 %, mean gradient at least 98 %; its control treats every pixel as moving and must fail). The velocity pass keeps the last frame's velocity target (two targets by frame parity) for the uncovered-ground test.

Use `CW_VIEW_VELOCITY_PACKED` for [fast motion checks](playtesting.md#fast-motion-and-coverage).
The velocity pass runs on demand. The packed view stores two signed UV
offsets in three bytes, with no overlay. Decode the X code as
`R + 256 * (B & 15)` and the Y code as `G + 256 * (B >> 4)`. Each
component is `(code - 2048) / 2047`. Use the raw PNG without resizing
or color correction. For a human-readable picture use `CW_VIEW_VELOCITY`.

#### Track CPU vertex animation

For cloth, bending signs or another mesh reshaped on the CPU, enable
[cw_velocity_track_dynamic_positions](api:cw_velocity_track_dynamic_positions)
on the scene tree. Set the geometry's position attribute to
`T3_DYNAMIC_DRAW` before its first draw. This example bends the top
of a vertical mesh with a fixed base and a changing horizontal offset.
Use a separate, unchanged array of rest positions for `rest`.

```c
#include "cartwheel/pipeline.h"

void bend_panel(cw_tree *tree, t3_mesh *panel, const float *rest, float offset) {
  cw_velocity_track_dynamic_positions(tree, true);
  t3_attribute *a = panel->geometry->attributes[T3_ATTR_POSITION];
  a->usage = T3_DYNAMIC_DRAW;
  float *xyz = t3_attribute_f32(a);
  for (int i = 0; i < a->count; i++) {
    float y = rest[3*i+1];
    xyz[3*i] = rest[3*i] + (y > 0 ? y * offset : 0);
  }
  a->version++;
}
```

Use Float32 positions with three components and keep vertex indices
stable. Update normals and culling bounds as needed for your deformation.
The pass compares the rendered positions when the attribute version
changes. Rewriting identical values requires no extra velocity draw.
Changing the geometry or replacing its position attribute resets the
history. The first frame after a gap also starts fresh.

Tracking is off by default. When enabled, it covers opaque meshes and
skinned meshes with dynamic positions on this tree. It also works alongside
position morphs. Each participating mesh keeps 12 CPU bytes per vertex in
addition to the previous shape texture described above. The renderer
needs a velocity consumer such as TAA or the VELOCITY debug view.
For an InstancedMesh, edit the shared position attribute once per batch.
Each copy uses its own previous instance transform with the same previous
vertex positions. A batch of 200 flags waving in unison stores one copy
of the previous cloth shape. If slots change order, call
[cw_velocity_remap_instances](api:cw_velocity_remap_instances) before drawing.
Use separate batches for flags with different deformations.

Instanced geometry with morph targets, transparent surfaces and
displacement computed only in a vertex shader are outside this path.

Run `node tests/gate.mjs velocity-morph --gpu both` after building
[the motion sample](repo:samples/motion_vectors/main.c). Its `MV_MORPH=12`
case bends the upper half of a subdivided box by editing vertex positions.
The reference case (`MV_MORPH=11`) uses an equivalent morph target.
Cases 13–16 compare moving a pair of instances with applying part or
all of the same translation through their shared vertices. Case 17 swaps
their slots during the movement and remaps the previous transforms.

The [cloth demo](repo:samples/cloth_demo/main.c) already uses dynamic
positions for its flag, cape and rope. Run the following check to compare
their motion with tracking on and off on identical simulation ticks.

```sh
scripts/build.sh cloth_demo
node tests/gate.mjs velocity-cloth --gpu both
```

The test enables the velocity debug view with `CLOTH_VELOCITY=1`.
The `CLOTH_VELOCITY=0` control uses the same view with tracking disabled.
Expect three additional velocity draws and identical physics hashes.

#### Temporal upscaling

At reduced scene resolution, set both properties on PostProcess to keep
the history at display resolution.

```ini
taa = true
taa_upscale = true
```

For example, `quality set resolution 50` on a 1920 × 1080 output draws
the scene and runs its effects at 960 × 540. TAA then reconstructs the
1920 × 1080 image before the UI draws. This replaces the final spatial
upscale for that camera. Samples close to an output pixel contribute
more than distant ones. Fast edges use linear filtering to avoid ringing.
Motion vectors and neighborhood clipping constrain the previous image.
The optional depth and reactive checks still operate at scene size.

Two full-resolution RGBA16F histories cost about 32 MiB at 1080p.
The history resets on input size changes. Temporal reconstruction runs
after color grading and other post effects, so check moving film grain
and screen-space patterns. Split screen, custom outputs, debug views and
a fixed game scene scale keep their usual rendering paths. The graphics
preset must allow TAA.

Run `node tests/temporal-upscale.mjs --hd --gpu webgpu` or select `gl`.
The test compares a static room and a spinning bar at 50% with ordinary
TAA followed by bicubic filtering. It measures both against an unjittered
4K reference downsampled in linear light and checks overlay dimensions.

#### Reject stale depth history

If a closed door vanishes in one tick, its motion and the motion of the
wall behind it can both be zero. Try `taa = true` with
`taa_depth_rejection = 0.04` on PostProcess. Each pixel checks the
previous distance at its motion-compensated position. The renderer uses
the previous camera to predict where the current surface was. A difference
above 4% of that distance drops the history and reconstructs the pixel
from this frame.

Zero (the default) skips the extra full-screen pass and R16F history
(about 4 MiB at 1080p). The check runs on individual views and needs
two consecutive frames. It assumes the surface stayed at the same world
position when predicting distance. Raise the tolerance if fast motion
toward the camera or steep slopes cause shimmer. On plain backgrounds
the usual color clipping may already be sufficient.

`node tests/gate.mjs taa-reveal --gpu both` removes a stationary post
in front of a contrasting edge and compares the exposed pixels against
the same scene drawn without the post from the start.

#### Reduce transparent trails

Glass can move without changing the depth or velocity buffer. With
`taa = true`, try `taa_reactive = 4` on PostProcess. The renderer saves
the scene just before drawing the transparent queue and measures the
largest RGB change per pixel after effects, relative to brightness.
Multiply that contrast by the gain and clamp to 0–1 to get the mask.
Both the current mask and the previous mask at the reprojected position
reduce history weight. At full strength the pixel uses only the current
frame, corrected for jitter.

Higher gains catch subtler changes and can reveal shimmer. Zero disables
the feature. Enabling it moves transparents to the resolved effects pass
after fog, so check MSAA edges and ordering against custom effects.
Later effects such as particles contribute to the mask too. The cost is
one temporary copy in the scene format, two persistent R8 masks, a copy
pass and a mask pass. Use individual views for this feature.
The glass case in `taa-reveal` checks the previous mask by removing a
panel that never wrote depth.

Blended materials, sprites, points and lines still use camera motion. A first person viewmodel is treated as still on the screen. A mesh seen for the first time, or again after being hidden, has no previous pose for one frame.

The pass runs only when something reads the velocity target (TAA, the VELOCITY debug view, a pass of your own that declares `CW_RES_VELOCITY`), so the Very Low and Low presets, which draw without TAA, never pay for it. `samples/motion_vectors` shows the three kinds of mover under TAA and then the velocity buffer itself (`debug_view = VELOCITY`: grey is still).

`samples/post_stack` steps one static room through every effect in turn, one schedule segment each (its gates are `post-bloom`, `post-ssao`, `post-taa` and so on, each against the plain AgX segment), and measures TAA convergence over one jitter cycle. Its last segments spin a bar in front of the camera: plain, under TAA, and as the velocity buffer.

### Looks: restyling the picture

A look turns the 3D picture into another kind of picture (`cartwheel/look.h`): glowing characters, terminal half blocks, one-bit dithering in two colours, or a fragment shader of your own ([look.h](header:look.h)). A pipeline draws up to two looks and blends them by a weight, so a game can move from one style to another on a beat, a menu or a level change:

```c
cw_look_desc d = cw_look_default(CW_LOOK_ASCII);
d.ascii.rows = 40;                                   /* bigger characters */
cw_look ascii = cw_look_new(&d);
cw_look_desc dd = cw_look_default(CW_LOOK_DITHER_DIFFUSE);
dd.dither.dark[2] = 0.12f;                           /* a navy and amber two-colour print */
dd.dither.light[0] = 1, dd.dither.light[1] = 0.62f, dd.dither.light[2] = 0.18f;
cw_look print = cw_look_new(&dd);

cw_pipeline *p = cw_pipeline_of(tree);
cw_pipeline_set_looks(p, (cw_look){ 0 }, ascii, t, NULL);    /* the plain scene fading into ASCII, t 0..1 */
cw_pipeline_set_looks(p, ascii, print, t, &(cw_look_mix){ .blend = CW_LOOK_WIPE, .softness = 0.1f, .angle = 0.3f });
cw_pipeline_set_looks(p, (cw_look){ 0 }, (cw_look){ 0 }, 0, NULL);   /* no look: the pass does not run */
```

| kind | what it draws |
|---|---|
| `CW_LOOK_ASCII` | each character cell is measured in six regions (and the depth edges on its near side) and drawn as the glyph of `glyphs` whose shape fits best, or, when the cell is flat, the glyph of `ramp` for its brightness. The character takes the scene's own hue pushed toward neon (`saturation`, `neon` over 1 blooms) with a soft halo (`glow`). `font` is any TrueType asset (the built-in Fira Mono by default); `rows` is the character rows over the output's height |
| `CW_LOOK_HALFBLOCK` | the upper half block character: every cell a pair of square pixels, top and bottom, each the mean of the scene over its square. `levels` quantises each channel, or `palette` (up to 64 linear colours) picks the nearest |
| `CW_LOOK_DITHER_ORDERED` | one bit a pixel against the 8 x 8 Bayer matrix or a 64 x 64 blue noise tile (`pattern`), in `dark` and `light` |
| `CW_LOOK_DITHER_DIFFUSE` | one bit a pixel with the error spread over the neighbours, done the way a GPU can and a still picture holds: a blue noise start, then `sweeps` passes of a direct binary search (a pixel turns on or off when that brings the picture, blurred as an eye sees it, closer to the scene). Serial error diffusion carries the error along each scan line, so a small change in one place reshuffles the dots across the screen; here a change moves only the dots near it |
| `CW_LOOK_CUSTOM` | your `vec3 look(vec2 px)` in GLSL and `fn look(px: vec2f) -> vec3f` in WGSL, with `cw_look_scene(px)`, `cw_look_size()`, `cw_look_scale()`, `cw_look_param(i)` (16 floats of `params`), `cw_look_time()`, `cw_look_stage()`, the view's depth (`cw_look_depth(px)` as the depth buffer holds it, `cw_look_linear_depth(px)` in view-space distance, the same on GL and WebGPU), the engine's threshold patterns (`cw_look_bayer(px)`, `cw_look_blue_noise(px)`, anchored as the dithers anchor them) and `cw_look_to_display` / `cw_look_from_display` defined for you |

**Blends.** `CW_LOOK_FADE` mixes every pixel; `CW_LOOK_DISSOLVE` turns each pixel over as a smooth noise mask passes it (`scale` is the grain in pixels of a 1080 line picture, `seed` another mask); `CW_LOOK_WIPE` sweeps a straight edge along `angle`. `softness` widens the edge. Both looks read the same scene colour, so a blend costs the two looks and one full-screen mix, never a second scene. A weight of exactly 0 or 1 draws one look alone, the same pixels as that look set by itself. A null look is the plain scene. Change a look's settings from frame to frame with `cw_look_set` (the glow pulsing to a beat, the rows growing); blend over half a second or more so a change of brightness swells rather than flashes (`tools/flash-check.mjs` passes a half-second blend into a black and white dither).

**The first frame of a look** costs what any later one does: a scene app prewarms every look made so far at the end of its warm-up ([Style changes without a hitch](#style-changes-without-a-hitch)); `cw_look_prewarm(p, look)` does it for a look made later or drawn by another pipeline.

**Stages: before the glow, or last.** `desc.stage` picks where a look is drawn. `CW_LOOK_STAGE_SCENE` (the default) draws it before bloom and the tone curve, as below. `CW_LOOK_STAGE_DISPLAY` draws it last, in the POST pass "looks_display" at order 9900 (after the tone curve, the grade, anti-aliasing, the lens and any POST pass of your own before it; the HUD still draws after), on the finished picture: what the look writes is what the screen shows. A one-bit dither there puts exactly its two colours on screen, with nothing after it (bloom's halo, the vignette, film grain, the tone curve's shoulder) to add a third. At DISPLAY a look reads the finished picture in linear light (0..1; the tone curve has done the exposure) and its colours are clipped to 0..1, so they do not glow; a dither's brightness there is the luminance of the displayed colour itself. Each look of a pair is drawn at its own stage, and a null look's plain scene is the picture at the other look's stage. A blend between looks of two stages (a dither at DISPLAY fading into half blocks at SCENE, say) runs at both stages, each blending its own look with the picture it gets by the pair's weight and mask: it starts on the first look's own picture and ends on the second's, so setting the end look alone when the fade is over changes nothing on screen. In split screen with each view's own post chain (the default) the DISPLAY stage runs in each view; with the shared chain (`cw_pipeline_set_views_shared_post`) it runs once over the laid-out views after that chain, without the views' depth (no outlines; `cw_look_depth` reads nothing drawn).

**A crisp one-bit picture.** The dither's tone options shape the brightness a dither pixel is judged by, all off by default (and a zero is a setting's default, so an older desc draws what it drew):

```c
cw_look_desc d = cw_look_default(CW_LOOK_DITHER_ORDERED);
d.stage = CW_LOOK_STAGE_DISPLAY;                        /* on the finished frame: black and white on screen */
d.dither.pattern = CW_DITHER_BLUE_NOISE;
d.dither.pixel = 1, d.dither.output_pixels = true;     /* one dither pixel per screen pixel at any resolution */
d.dither.hue_value = 1.15f;                             /* saturated colours by their brightest channel */
d.dither.grey_gain = 0.8f;                              /* the grey world a little darker, highlights kept */
d.dither.sharpen = 0.9f;                                /* an unsharp mask over a ring of radius 2 */
d.dither.outline = 1;                                   /* silhouettes and creases from the depth, drawn light */
d.dither.gamma = 1.3f, d.dither.contrast = 1.3f;        /* gamma before contrast */
cw_look onebit = cw_look_new(&d);
```

In order: a colour whose saturation ((max - min) / max) rises from `hue_from` to `hue_to` (0.22 to 0.5) is taken by its value times `hue_value` rather than its luminance, so a red or blue block reads as bright as it looks; grey is its luminance times `grey_gain`, the gain fading out from `keep_from` to `keep_to` (0.6 to 0.95) so a blast's white core stays white; `sharpen` is an unsharp mask against four dither pixels `sharpen_radius` straight out and four diagonal at half of it; `gamma`, then `contrast` and `bias`; then `outline`, where 1 / linear depth bends (its Laplacian over itself) from `outline_from` to `outline_to` (0.02 to 0.08), is taken as the brighter of the two. `output_pixels` makes `pixel` count screen pixels instead of pixels of a 1080 line picture. `samples/looks_onebit` draws this look beside the game pass it reproduces; on the same frame and thresholds the two differ in about 0.05% of the pixels (the pass rounds its tone to a half float before the threshold). The look costs about 0.3 ms on GL and 0.5 ms on WebGPU at 1920 x 1080 on a Radeon 890M. A dither pixel larger than a screen pixel works its tone out once, in small targets (its mean colour, then the unsharp mask and the outlines, then the threshold in each screen pixel), so the options cost about the same at every size: every option on at 2 pixels of a 1080 line picture is about 0.2 ms on GL and 0.25 ms on WebGPU there, the unsharp mask itself under 0.01 ms (`tests/looks-tone-perf.mjs`).

**Where it runs.** The "looks" POST pass sits at order 295: after automatic exposure has measured the scene, before bloom, so a look's bright strokes glow. A look reads the scene as it will be exposed and writes its colours divided by that exposure, so a look's colours are what an emissive surface of that colour shows at exposure 1, whatever the scene's exposure: the dither's white is the tone curve's white. The HUD draws after the post chain and is never restyled. With no look set the pass does not run: the frame is byte for byte the one drawn without looks.

**Still pictures stay still.** Every grid (character cells, half block pixels, dither pixels) is anchored to the view's own pixels from its top left, and every look is a function of the frame alone, so a still camera gives the same frame every frame: nothing crawls. The ASCII look also holds: a cell keeps last frame's glyph unless a new one fits `hold` times better, and its six measures ease toward small changes (noise, grain, TAA's jitter) instead of jumping. Under TAA a few cells on hard edges, where the anti-aliased picture itself still moves with the jitter, can change.

**HUD boxes.** `cw_pipeline_set_look_boxes` takes up to 16 rectangles of the output (fractions from the top left, like `cw_view`) where the looks are drawn darker (`dim`) or not at all (`clean`: the plain scene shows), so text over a panel reads. ASCII dims every cell a box touches.

**Split screen.** The pass runs in each view, inside its rectangle, with its own glyph history; sizes are shares of the whole output's height, so characters are the same size in every view. It reads the view's depth, so with the shared post chain it is one of the per-view passes, and it runs in the one-pass split screen (`cw_pipeline_set_views_array`), where the picture is the same as the views drawn one by one.

**Brightness.** ASCII is far darker on average than the scene it draws. `cw_pipeline_measure_looks(p, true)` reduces each drawn look's output to its mean luminance on the GPU and reads it back a frame later (`cw_pipeline_look_luminance`), so a game can match the two sides of a blend (a brighter `neon` for the ASCII side, say). It costs four tiny draws a look and one 1 x 1 read a frame; on GL the read waits for the previous frame's GPU work.

**Cost.** Looks are art direction, not quality: every preset draws them the same, and Auto quality never changes one. GPU time of the "looks" pass at 1920 x 1080 on a Radeon 890M (RELEASE cart, WebGPU and GL):

| look | GL (native) | WebGPU (cart on romdev) |
|---|---|---|
| ASCII (`rows` 54) | 0.24 to 0.41 ms | 0.48 to 0.67 ms |
| half block (`rows` 45, a 16 colour palette) | 0.12 to 0.21 ms | 0.40 to 0.52 ms |
| ordered dither (Bayer, 2 pixel squares) | 0.11 to 0.18 ms | 0.24 to 0.51 ms |
| diffused dither (2 sweeps, 2 pixel squares) | 0.61 to 0.77 ms | 0.82 to 0.94 ms |
| the sample's own shader (CUSTOM) | 0.09 to 0.18 ms | 0.17 to 0.23 ms |
| a fade from ASCII to the diffused dither (both looks and the mix) | 1.07 to 1.44 ms | 1.65 to 1.79 ms |

The ranges are the five presets, Very Low to Ultra (a look costs the same on each; the spread is the GPU's clock and a busy machine, load average 13 to 16). WebGPU pays more per pass: a pass of a few thousand texels (the ASCII cells, the dither sweeps) costs about 0.05 to 0.1 ms there whatever its size, which is why the diffused dither, at ten passes, is the dearest. A Vega 8 (about a quarter of an 890M) should expect two to four times these.

`samples/looks` tours every kind and blend; its switches pick a pair for the gates. The gates are `looks` (each look against what it promises, the ends and the middle of every blend, still frames, split screen, the flash check, each with a control that must fail), `looks-display` (the DISPLAY stage and the tone options against the reference pass, two colours on screen, each option alone, output pixels, the stage rule, split screen, the flash check) and `look-ascii`, `look-halfblock`, `look-dither`, `look-split`, `look-onebit` (the same pictures on every host, GL and WebGPU).

## Lights and shadows

Lights are three.js r187 lights: directional, omni (point), spot, ambient and hemisphere, with r187 shadow maps for every light that casts them (`shadow`, `shadow_size`, biases; a mesh needs `cast_shadow` and `receive_shadow`). How many of them a surface sees depends on the tree's lighting mode ([cartwheel/lighting.h](header:lighting.h)).

### Hundreds of lights: clustered lighting

In the default FORWARD mode every light goes to three.c, which lights a surface with at most 8 lights of each kind (the rest light nothing, and the engine warns once). A street of lamps, a wall of neon signs or a firefight of muzzle flashes needs more. Add a LightingSettings node in CLUSTERED mode:

@include samples/night_street/assets/main.cwscene#Lighting

CLUSTERED is three.js r187's `ClusteredLighting`, on GL and WebGPU alike:

- Every frame the engine bins the shadowless omni and spot lights into a froxel grid over the view: 32 x 32 pixel tiles times 24 depth slices spaced exponentially between the camera's near and far, at most 64 lights a cell (r187's numbers, all settings of the node). The binning runs on the CPU on the job pool, so GLES3, which has no compute shaders, gets the same lists as WebGPU, and the lists are the same at any thread count.
- Each lit material (Lambert, Phong, Standard, Physical) draws with the "cluster" shading part: a fragment finds its cell and loops that cell's lights with r187's own BRDF and falloff. With few lights, CLUSTERED and FORWARD draw the same image (the `cluster-parity` gate compares them on both backends).
- Directional, hemisphere and ambient lights stay on three.c's path; shadowed omni and spot lights are clustered too, with their shadows in an atlas (below).
- In split screen the scene work is done once a frame, not once a view: the first view gathers the scene's omni and spot lights (those a game added with three.c directly too) and marks the lit materials in one walk, and each view then only keeps the lights its camera's layers and visibility allow, projects, bins and uploads them. The walk of the scene that lists its lights and meshes runs again only when the scene's structure moves (an object added, removed or reparented: `t3_graph_version`), not every frame. A mesh's materials are looked at again only when its material slots change, so swapping a material by a plain write is seen. Four players on a large track cost the lights pass 1.3 ms of CPU a frame on GL (3.8 ms when each view walked the scene; the `profile-lighting` gate holds four views under 2.5 times one).

Three things go beyond r187. Spot lights are clustered too (r187 clusters only point lights), with a cone test when binning and r187's spot cone in the loop; `cluster_spot_lights` turns that off. A full cell keeps its nearest lights. And a light with `range` 0, which r187 would put in every cell, gets the range where its intensity over distance squared falls under `light_cutoff` (0.005), and fades out there as a range does: give lights a range for full control.

Costs: binning is O(cells each light reaches); the GPU pays a cell lookup per fragment plus each light of the fragment's cell, so the cost follows how many lights overlap on screen, not how many exist. A light of the cell that cannot light the fragment costs only its range test: outside its range, outside its cone, or (for a material whose lighting model scales every direct term by N.L: standard and physical without clearcoat, Lambert, Phong and the plain model of Very Low) at or below the surface, its shadow and its BRDF are skipped, since they would add exactly 0; the cascaded sun is skipped the same way where it is black or at or below the surface. Each thread bins one depth slice at a time in its own scratch (a slice's cells), so a finer grid costs the references it holds and no more memory than that. Each frame uploads 64 bytes a light, 4 bytes a cell and 2 bytes a light reference. A mesh whose material carries the cluster part is drawn on its own unless `batching` is on (below). The part composes with the terrain's surface parts, with the engine's other parts and with a game's own parts and surfaces ([Writing your own surface](#writing-your-own-surface)): such a material is lit by the clustered lamps like any other. Effects detail keeps 24 lights a cell on Low and 32 on Medium (64 on High and Ultra). The debug command `lighting` reports the light counts, the grid and the binning time; `cw_lighting_get_stats` gives the same in code.

The grid is public ([cartwheel/froxel.h](header:froxel.h)): `cw_lighting_froxels` returns the tree's, and any pass can build its own and bin its own volumes (fog volumes, decals, probes) into the same cells.

`samples/night_street` is a 240 m street at night: 58 street lamps, 96 neon signs, 48 shop-window spot lights, 12 muzzle flashes and four floodlights with shadows: 218 clustered lights, the floodlights' shadows in the atlas. Measured on an AMD Radeon 890M (integrated) at 1920 x 1080 with `night_street_perf` (GL: the frame with the GPU drained each frame; WebGPU: the passes' GPU time from timestamps), in ms per frame:

| Preset | GL frame | GL GPU | WebGPU GPU | Binning (CPU) |
|---|---|---|---|---|
| Low | 8.8 | 3.4 | 2.1 | 1.3 |
| Medium | 9.1 | 4.2 | 2.2 | 0.9 |
| High | 13.7 | 7.4 | 3.7 | 1.5 |
| Ultra | 12.9 | 7.0 | 3.5 | 1.4 |
| High, FORWARD (8 lights of a kind) | 3.3 | 1.5 | 1.0 | 0 |

The machine was shared while measuring (load average about 40), so the CPU side (the GL frame and the binning; binning alone takes about 0.4 ms on an idle machine) reads high. The lights are what costs: FORWARD draws the same street with 16 of its 218 lights (8 of a kind). A Vega 8 has roughly a third of the 890M's shader rate: expect 2.5 to 3 times the GPU column, so High is about 10 ms of GPU on WebGPU and over 20 ms on GL there; Medium and Low (24 and 32 lights a cluster, fewer pixels) are the presets for it.

### Cutout shadows

For a leaf or wire fence, give the mesh a texture with an alpha channel
and set a cutoff. The shadow then follows the opaque parts of the image.

```c
t3_material_set_map(material, leaf_texture);
material->alpha_test = 0.5f;
material->side = T3_DOUBLE_SIDE;
mesh->base.cast_shadow = true;
```

A separate grayscale mask set with `t3_material_set_texture(material, T3_ALPHA_MAP, mask)`
multiplies the color texture's alpha. Both textures follow their own UV
transforms. The cutoff produces a binary silhouette. Blending alone still
casts a solid shadow, and tinted glass transmission is outside this effect.

After editing texture pixels directly, increment the texture's `version`.
Changing a UV transform or the cutoff takes effect directly. The sun
cascades and lamp atlas reuse their maps again once those inputs settle.
A changing mask on an instanced layer can invalidate all cascades.

Regenerate project program tables for casters with shader extensions or
a second UV set. For example, an instanced plant with wind under a
cascaded sun uses `depth+instbig+map+atest+xcsm_foliage`. The sample
`foliage_field` exercises this with `FOL_SCENE=cards`, `FOL_WIND=0.35`,
`FOL_CSM=2` and `FOL_CAST=1`. Check `cw.three.missing` after loading
each preset. An absent variant can fall back to an unmasked shadow.

### Fractional shadows

A translucent curtain can soften the light on the floor behind it. Enable
`shadow_dither` on a MeshInstance3D to let the shadow fade with the
material. The default is off.

```ini
[node name="Curtain" parent="." type="MeshInstance3D"]
size = vec3(2, 3, 0.02)
cast_shadow = true
opacity = 0.4
shadow_dither = true
```

For a three.c mesh, enable `mesh->base.cast_shadow` and set
`material->shadow_dither = true`. The node uses its own material copies
for resource and procedural meshes, so setting the property on one
instance leaves the others alone. A procedural mesh still needs its own
cast flag.

The shadow pass multiplies material opacity, color texture alpha and
the red channel of a separate alpha map. It rejects values at or below
the alpha cutoff. The remaining value controls how often a sample
blocks light. A hash of world position keeps the result stable in a
stationary scene. A moving light or object can show grain or shimmer.
Use a filtered map and try `shadow_filter_samples = 16` on a cascaded
sun. Two faces can both attenuate light, so prefer a single casting
face for thin surfaces.

Coverage affects shadow maps only. The shadow stays neutral and ignores
the physical material's transmission and refraction. Changes to opacity,
UVs or coverage invalidate cached sun and lamp maps. The cache can reuse
the maps once the inputs settle.

With three.c v0.187.86, the basic depth state is `depth+trans`, or
`depth+map+trans` for a color texture. Generate the extra variants
your game draws, including any deformations and second UV sets. Run
`node tests/shadow-coverage.mjs --gpu webgpu` or use `--gpu gl`
to compare five opacities and the solid-shadow control.

For both textures together use `depth+map+amap+trans`. For example,
`depth+skin+map+amap+trans+c1map+c1amap+xcluster_csm` uses a skinned
mesh, UV1 on both maps and a clustered scene with cascaded shadows.
Regenerate the table to include the `clusterns` variant for when the last
shadowed clustered light turns off. The name order matters for lookups.

Build `gi_room` and run `node tests/shadow-mask.mjs --gpu webgpu`
or `--gpu gl`. Add `--cart` to test the same scene through romdev. With
`GI_MASK_SECOND=1`, the fixture changes a texel in the second texture
and checks that the cached shadow updates and then settles. A white
mask should reproduce the single-texture result.

### Adjust shadow softness and strength

On a DirectionalLight3D, OmniLight3D or SpotLight3D with shadows enabled, try `shadow_radius = 3` and `shadow_intensity = 0.75` for a softer edge that leaves some direct light in the shadow. Both properties default to 1.

- `shadow_radius` sets the PCF filter radius in shadow-map texels, clamped to 0–8. A larger radius spreads the samples farther apart. The width on screen depends on the map resolution and the area each map covers. By default the radius stays fixed as the caster moves away from the receiver.
- `shadow_intensity` runs from 0 (no darkening) to 1 (full shadow). Use `shadow = false` to skip the shadow map entirely.

For a stationary sun and scene, inspect `cw.csm.rendered` to see how many cascades redrew in the last update. Changing strength or the filter sample count reuses the maps. Changing radius or normal bias affects their fit and triggers a redraw.

### Contact-hardening sun shadows

A crate sitting on a path should cast a crisp shadow at its feet. The same crate hanging from a crane should have a softer outline on the path. To enable this effect on a DirectionalLight3D, start with these scene properties.

```ini
shadow = true
shadow_cascades = 3
shadow_distance = 40
shadow_radius = 6
shadow_light_slope = 0.03
```

The slope is the tangent of the light's angular radius, clamped to 0–1. With a slope of 0.03, each metre between the caster and receiver along the light ray adds about 3 cm to the target filter radius. Each cascade caps that radius at `shadow_radius` texels. A larger slope gives the appearance of a wider light. Changing the slope reuses the existing maps.

This approximation of percentage-closer soft shadows (PCSS) estimates the gap by comparing depths at four positions in the shadow map. The estimate has limited depth precision. It adds 20 depth comparisons per contributing cascade when the slope and radius are both positive. Set the slope to 0 to keep a fixed radius and skip the blocker search.

If a wide edge looks grainy, set `shadow_filter_samples = 16` on the
DirectionalLight3D. This increases the number of samples across the disk
without changing its radius or redrawing the maps. The default is 5.
The maximum is 32. Both fixed and contact-hardening cascades use the
setting. Single shadow maps and local lights keep their original filter.

For example, with contact hardening and 16 filter samples, a pixel with
a nonzero filter radius costs 36 comparisons per contributing cascade.
Two cascades can contribute in a transition band. At zero filter width
the shader keeps the five default taps. Profile at your target resolution
before increasing the count across a large outdoor scene.

Run `node tests/shadow-grain.mjs --gpu webgpu` or use `--gpu gl` to
measure variation along each edge of a raised plate’s shadow. The test
also compares the brightness across the edge and checks that a live
edit matches a fresh render.

### Screen-space contact shadows

Use short screen-space rays to bring out small gaps beneath a tyre, a character’s feet or a piece on a board. On a PostProcess node with a sibling DirectionalLight3D named Sun, try the following scene settings.

```ini
contact_light = "../Sun"
contact_length = 0.25
contact_thickness = 0.06
contact_strength = 0.45
contact_steps = 12
```

The light path enables the pass. The other four values above are the defaults. From C, assign the light’s `cw_node` handle to `cw_pipeline_settings(p)->contact_light` if you control the post settings directly. A PostProcess node writes those settings each frame.

The pass traces from a visible surface toward the light for up to `contact_length` world units. A sample counts as blocked when it lies just behind visible geometry, within `contact_thickness` world units of its front surface in view depth. Reduce thickness if shadows bridge gaps. Increase `contact_steps` (1–32) if a thin caster disappears, especially when increasing length. `contact_strength` sets the maximum fraction of scene colour removed, including indirect light. Keep it low where shadow maps already darken the surface.

The profiler lists `contact_shadows` before SSAO. It runs at full resolution per camera and clips rays at the view boundary. Offscreen geometry and objects absent from the depth buffer cannot cast these shadows. Keep shadow maps for distant or hidden casters. An empty path, a hidden or missing light, or zero length, thickness or strength skips the pass.

### Shadows for many lamps: the shadow atlas

In CLUSTERED mode a shadowed omni or spot light is clustered too (`shadow_atlas`, on by default): instead of three.c's own shadow map, it gets a tile of one depth atlas, a spot light one tile and an omni light a 3 x 2 block of cube faces. A tile is as big as the light is on screen (its bounding sphere's size in pixels), at most the light's `shadow_size`, and the tiles are packed largest first; when the atlas (`shadow_atlas_size`, 4096 a side) is full, the least important lights get smaller tiles, and then none. A tile is redrawn only when its light moved or a shadow caster inside the light's range changed, and at most `shadow_updates_per_frame` faces (24) are redrawn a frame, the biggest lights first: a street of static lamps costs its shadows once. The light loop filters each light's tile with r187's PCF and the light's `shadow_bias`, `shadow_normal_bias` and shadow intensity. Turn `shadow_atlas` off to keep shadowed lights on three.c's path, as r187 does (8 of a kind at most).

### Sun shadows that reach the horizon: cascades

A DirectionalLight3D with `shadow` and `shadow_cascades` 1 to 4 draws its shadows as three.js r187's `CSMShadowNode`, in either lighting mode:

@include samples/street_sun/assets/main.cwscene#Sun

The view from the camera's near to `shadow_distance` (r187's `maxFar`; 0 is the camera's far) is split by r187's practical split. Each cascade is an orthographic map of `shadow_size` fitted around its slice of the view, with r187's width and texel snapping, so shadows do not shimmer as the camera moves; near shadows get the finest texels and the last cascade reaches the end of the view. Fragments pick their cascade by depth and cross-fade into the next (`cascade_fade`). A cascade is redrawn only when the camera moved it or a shadow caster changed. Each cascade draws only the casters whose shadow can fall where it is read: the light-space box of its slice of the view (widened by the fade margin, the normal bias and the filter's reach), from the light down to the farthest point it is read at, not its whole square (on the RX 7600M XT the two cascades of a city street cost 0.300 ms before, 0.227 ms after; a coastal road's three, 2.72 ms and 2.48 ms). On WebGPU, when every cascade in use is redrawn, one clear of the whole atlas replaces a depth-writing draw over each cascade's quarter.

`samples/street_sun` is the night street by day: the sun alone, four cascades reaching 250 m down the street. Its `csm-parity` gate checks, on GL and on WebGPU, that the cascades put shadows where one big shadow map over the same ground puts them; `csm-cull` and `csm-clear` check that the culled casters and the single clear leave the picture as it was.

### Stabilize cascades during camera motion

Try `cascade_snap = 4` on a DirectionalLight3D with `shadow_cascades` enabled. Small movements of the camera can then reuse the shadow maps while the scene stays still. The default of 0 keeps the original fit. Values from 1 to 8 specify the grid spacing in shadow texels. The engine snaps the shadow camera along all three light-space axes and holds its orientation to the light. It reserves half a grid cell at either edge so snapping the centre still covers the slice.

For a long camera pan, try `cascade_depth_snap = 4` to set a minimum step of four world units along the light ray. Zero follows the texel spacing. The depth step only applies when `cascade_snap` is enabled and leaves enough room before the far plane. Use a smaller step when a large change to the light’s depth range causes a visible transition.

Each stabilized map keeps its own record of casters. A rigid mesh entering or leaving the map changes that record. A distant mesh moving entirely outside the map leaves it alone. Skinned, instanced, batched and morphing meshes count toward all maps. This mode checks bounds every update and draws the full shadow square when it changes, so it can cost more during rapid motion. The ordinary fit can cull to a tighter receiver box.

Wind and bending on [foliage](terrain.md) can change a caster even when its transform stays still. Active wind on an instanced grass layer can therefore redraw every cascade. With zero wind strength or frequency and no change to the mover slots, the layer can reuse its maps.

Compare the change in `cw.csm.total_rendered` during the same camera path with and without stabilization. This counts all cascades drawn across views since startup. For a single update read `cw.csm.rendered`. On the 32-frame `gi_room` drift in `tests/csm-stable.mjs`, three 2048² cascades redrew 93 times with the ordinary fit and 7 times on a four-texel grid. The final stabilized image matched a fresh draw of the same grid on both OpenGL and WebGPU.

### Estimate virtual shadow page costs

For a game with frequent cascade redraws, the offline tool estimates how many texels a tiled depth cache would have to refresh. The engine still draws whole cascades. The experiment follows the idea of [caching virtual shadow pages between frames](https://dev.epicgames.com/documentation/en-us/unreal-engine/virtual-shadow-maps-in-unreal-engine). It covers the full cascade square, including invisible receivers, and keeps only the previous frame’s pages. It does not model GPU time, draw submission overhead or shader cost.

For a native run with one view, one stabilized sun and `CW_FRAMES` set, use `CW_CSM_PAGES=1`, `CW_STATE_TRACE=shadow.jsonl` and `CW_TRACE_FIELDS="cw.csm.grid cw.csm.rendered cw.gpu.errors cw.three.missing"`. Run `node tools/shadow-pages.mjs shadow.jsonl`. For the reference paths, build `gi_room` and `street_sun`, run `node tests/csm-pages.mjs --gpu gl` and repeat with `--gpu webgpu`. Analyse the traces with `node tools/shadow-pages.mjs out/gate/pages-*.jsonl`.

The report compares 64, 128 and 256 texel pages with a two-texel border on each side. A page is reused only when it still overlaps the map and the caster set, light direction, depth range and resolution are unchanged. The strict estimate discards pages when the shadow camera moves along the light ray. The optimistic estimate assumes their depths can be transformed without clipping or precision loss. `peakBytes32` counts four bytes per padded texel, excluding metadata.

The table shows 128-texel pages over 63 active updates per path on a Radeon RX 7600. OpenGL and WebGPU produced the same counts. Both percentages compare estimated page writes with measured full-map texels refreshed on that row. Lower is better.

| Path | Cascade redraws | Strict | Optimistic |
|---|---:|---:|---:|
| Indoor drift | 7 | 120% | 103% |
| Distant moving caster | 96 | 120% | 120% |
| Indoor pan | 137 | 94% | 6% |
| Indoor pan, four-unit depth step | 118 | 10% | 7% |
| Street fly-through | 219 | 84% | 2% |
| Street fly-through, four-unit depth step | 210 | 41% | 3% |

A stable depth range made page reuse much more promising during pans. The four-cascade street needed a projected peak of 76.84 MiB for padded pages against 64 MiB for a 4096² depth atlas at four bytes per texel. For slow motion or frequently changing casters, the existing whole-map cache already avoided work with less bookkeeping. Before adopting paging, measure a depth-driven subset of visible pages, the cost of rendering borders and the effect of invalidating only pages touched by moving casters.

### Real fixtures: IES profiles

A real lamp does not throw a clean cone. Its reflector and glass give it rings, hot spots and a cut-off, and manufacturers publish that shape as an IES photometric file (`.ies`, the LM-63 text format). `ies_profile` on a `SpotLight3D` or an `OmniLight3D` gives the light that shape, as three.js r187's IESSpotLight does:

```
[node name="StreetLamp" parent="." type="SpotLight3D"]
rotation = vec3(-1.5707963, 0, 0)
energy = 420
range = 16
ies_profile = res(0xf6905d0e2b1859a7)
```

The value is the file's resource (its UID is `cw_res_path_uid("lights/street.ies")`). `cwpack` checks every `.ies` file when it packs it and stops with the reason on one it cannot read; the file is read by three.js's own IESLoader rules (three.c `t3_ies_texture_parse`): the candela values normalized to the brightest direction, a single horizontal angle for a shape that is the same all the way round, or a measured range mirrored to the full circle. `energy` and `color` still set how bright and what colour the light is; the profile only shapes it.

The profile is read around the light's own axes: the tilt off its -Z (where the light points), the twist around that axis from its +Y, so turning a lamp about its axis turns its pool of light. It replaces a spot light's cone (`angle` and `penumbra` no longer shape the light; `angle` still sizes its shadow map, so keep it wide enough for the profile). On an omni light the profile covers the whole sphere, down to the up-light a lantern throws at the ceiling. Shadows, range and decay work as for any light.

IES lights are drawn by the clustered lights (`LightingSettings` `mode = CLUSTERED`): the scene's distinct profiles sit in one small atlas (a profile is 180 texels by 1 or 361 rows of half floats), and while a clustered light has a profile the lit materials draw with the `clusteries` part instead of `cluster`, so a scene without profiles pays nothing for the feature and `tools/programs.mjs` finds the new states like any other. A light with a profile costs one more row read and one filtered read of the atlas per pixel it lights, and is binned as a sphere, not a cone. With FORWARD lighting a spot light's profile is drawn by three.c's own IESSpotLight (the same shape for a light without roll), and an omni light's is not drawn (a warning says so). At most 64 different profiles a scene. `samples/ies_lights` shows a ring downlight with a shadow, a street lamp turning about its axis, a lantern on an omni light and a plain spot light; its gate is `ies-lights`.

### Terrain under lamps and cascades

A Terrain3D's materials carry their own surface part (`terrain`, `terrainlow`, `terrainfar`; `terrainfx` and `terrainfxlow` while the near ground's options are on, `terrainfxuv` and `terrainfxlowuv` while uv_blend has rotations to blend), and the cluster and csm parts compose with it (`terrain_cluster_csm`), so lamps light the ground and the sun's cascades fall on it. The terrain also casts into the cascades with its own vertex displacement. A game's own surfaces and parts compose the same way ([Writing your own surface](#writing-your-own-surface)). `terrain_lights` (terrain_demo's `lights` run) drives the car at dusk past seven clustered lamps with the sun casting four cascades. Its `terrain-lights-parity` gate checks on GL and WebGPU that the clustered lamps light the ground exactly as three.c's own lights do, and that the cascades put the terrain's shadows where one wide shadow map puts them.

The two parts share one uniform group (`lightingFrame`), so a terrain under both still fits WebGPU's four bind groups.

### Quality and costs

| Preset | Lights a cluster keeps | Sun cascades | Shadow maps | Atlas |
|---|---|---|---|---|
| Very Low | 16 | 1, half the distance | the sun only: half the size, 512 to 1024, hard | none (omni and spot lights cast no shadow) |
| Low | 24 | 2 | 1024 at most, hard | 2048 |
| Medium | 32 | 3 | 1024 at most, soft | 2048 |
| High | 64 | as authored | as authored | as set |
| Ultra | 64 | as authored, x1.5 the distance | twice, up to 4096 (a cascade at most 2048) | as set |

Very Low, Low and Medium also cull small shadow casters (see [Graphics settings and presets](#graphics-settings-and-presets)).

### Holding a shadow map

A world that never moves (a canyon, a level's buildings under a fixed sun) needs its sun's map drawn once. A game holds it with `t3_renderer_set_shadow_hold(renderer, true)` from a pass of its own in the SHADOW phase, after the engine's (order above 150), set every frame: the frame's renders then use the map as it was last drawn and draw no caster pass. The engine's own extra renders (probe faces, a backdrop's capture, the SSR G-buffer, the water's refraction, the velocity pass) hold the maps around their renders and put back the hold they found (`t3_renderer_get_shadow_hold`), so a game's hold lasts the frame.

Frames under the loading screen do not draw the whole scene. The warm-up's shader phase shows the scene a slice at a time, a few objects a render, so the casters arrive over several renders and frames; a map drawn there holds a few casters, and a game that counted renders and held from its third kept that map for good (a world drawn with almost none of its shadows, or with light where a wall should shade). The engine now draws the maps whatever the hold while they hold part of the scene: in every warm-up slice and in the first render of the whole scene after them, at the start of the frame and again before its first scene render; the hold the frame found is put back when it ends, so a game's hold takes effect from the first frame whose maps hold every caster. Reflection probe captures and a probe grid's bake wait for that frame too. A deterministic run (every test's load: the whole warm-up inside one frame, no slices) never showed the fault, so gate `shadow-hold-warm` loads `samples/shadow_hold_warm` as a player's host does (`run-cart --warmup-spread`, no seed, several slices a frame) on GL and WebGPU: a game holding from its third render under the loading screen draws the picture of a deterministic load (none of 2 million pixels over 8/255); its control `CW_TEST_PARTIAL_HOLD=scene` (the hold kept under the slices) loses the ground's shadows (3.5% of the pixels).

`street_sun_perf` (1920 x 1080, the camera driving, so every cascade is redrawn every frame), ms per frame on the 890M:

| Preset | Cascades | GL frame | GL GPU | WebGPU GPU |
|---|---|---|---|---|
| Low | 2 of 1024 | 1.2 | 0.8 | 0.7 |
| Medium | 3 of 1024 | 1.5 | 1.1 | 0.9 |
| High | 4 of 2048 | 3.6 | 2.9 | 1.8 |
| Ultra | 4 of 2048 | 3.5 | 2.9 | 1.9 |
| High, one shadow map | 1 of 2048 | 1.5 | 1.1 | 1.6 |

Each cascade is at most 2048 (the four share one map twice that wide), so Ultra draws them as High does. A still camera redraws no cascade.

A redrawn atlas tile or cascade is a shadow caster pass over the scene. On the GPU, a shadowed light costs 20 depth reads where its cell is drawn, the sun 5 compare samples per pixel inside its cascades and 10 across a band where two cascades fade into each other. A pixel past the last cascade's far edge reads none: the sun lights it unshadowed, as it always did there. On WebGPU the atlas keeps an R32Float copy beside its depth (compatibility mode reads depth only through a comparison sampler, which the light loop cannot use), and a redrawn tile is copied into it.

A mesh whose material carries the cluster or csm part is its own draw by default, so three.c's auto-instancing (same geometry, same material) stops for it. `LightingSettings.batching` turns it back on: both parts' hooks fill only per-frame values (`cw_shading_part_batching`, cartwheel/shading.h), so one instanced draw can carry a whole batch. It is off by default because, measured, it does not pay here. In `vis_city_lights` (about 4500 meshes, 64 clustered lamps and four cascades, 1080p, `tests/vis-city-batch.mjs`), batching gives the same picture with 19 draws instead of 891. Submitting the draws costs about the same CPU either way (three.c's GL draws are cheap). The scene pass costs 0.9 ms more GPU because instances lose the front-to-back order and the clustered shading runs on hidden pixels. Native frame time went from 18.3 to 22.1 ms, and Chromium from 34.2 to 39.3 ms. Turn batching on for a frame bound by draw submission, with many small meshes and cheap overdraw.

The same city shows where a clustered frame's CPU time goes. Cascades the moving camera redraws every frame are caster passes over every mesh (`lighting.csm`, 8 to 14 ms a frame on the 890M under load). Binning the lamps takes about 1 ms (`froxel.bin`). Keeping every material's parts current takes 0.5 to 1 ms for 4500 meshes (`lighting.materials`), now a lookup per material.

Light probes, reflection probes and screen-space light are in [Reflections and bounce light](#reflections-and-bounce-light).

## Graphics settings and presets

[cartwheel/quality.h](api:cw_quality_get) has two independent choices. The **graphics preset** (Very Low, Low, Medium, High, Ultra, Auto, or Custom once a setting was changed on its own) decides how much the engine draws. **Resolution** (the 3D scene's share of the output, 50% to 100%) is the player's alone: no preset sets it, Auto never changes it, High at 75% still reads `High` with the resolution row at 75%, and the save keeps both. A player can run Very Low at 4K or Ultra at a 75% share. The resolution row is the 3D scene's share of the output. The output's own size is the **Display resolution**, below.

**Display resolution** is the size of the picture a cart hands its host, as a PC game's resolution list: Auto (the default), 720p, 1080p, 1440p or 2160p. Auto is the size the host prefers (a web player's own setting, RetroArch's Quick Menu > Core Options > Internal Resolution, 1080 lines where the host says nothing); the others are that many lines whatever the host prefers, the width from the picture's shape (the host's under `cw_app_desc.fit`, else the design size's: 16:9 gives 1280x720, 1920x1080, 2560x1440, 3840x2160). A player on a web player that asks for 720p picks 1440p in the game's own Graphics page and gets it. The cart resizes its own frame between two frames (wasmcart's runtime resolution change: the GL default framebuffer or the WebGPU surface takes the new size and `wc_info_t` says so; the host adopts it and scales the picture into its window). The logical size never changes (`cw_window_size`, the 2D canvas, every layout): only the pixels per unit do, so the HUD and text get sharper, never smaller, and the app gets a `CW_EVENT_RESIZE`. Resolution and the Upscaler apply on top (75% of 1440p). Like them it is the player's alone: no preset sets it, Auto never changes it, no scope caps it, and the save keeps it. A size is never larger than the GPU holds in one texture. The graphics page asks before it keeps a size with more pixels than the one in use: the picture changes at once, the page shows `Keep 2560x1440?` with a ten second countdown, and back, no answer or closing the page goes back to the size before; the save word holds the size before until the player accepts, so a size the device cannot draw is never what the next run starts at. Its id, `CW_GFX_DISPLAY`, is outside the listed settings (`cw_gfx_count`), and it is offered (`cw_gfx_offered(CW_GFX_DISPLAY)`) in a cart only: natively the window, or the screen when fullscreen, is the output; a deterministic run keeps its fixed size; an app with `pixel_scale` or `ui_min_lines` has its own pixel size. A GL host from before wasmcart's GPU resize keeps its first framebuffer: the engine checks the new frame before drawing into it (its far corner is there, and nothing lies past its right and top edges), and on such a host goes back to the host's size and stops offering the setting, so the picture is never a cropped corner of a larger frame nor a smaller picture in the corner of the old one. Gates `quality-unit` (the setting, its save bits, a native window) and `display-resolution` (the pick in the Graphics page in Chromium on WebGPU and GL, a deterministic run on romdev).

| Setting | Very Low | Low | Medium | High (default) | Ultra |
|---|---|---|---|---|---|
| Ambient occlusion | Off | Off | On | On | On |
| Shadows | Minimal | Low | Medium | High | Ultra |
| Anti-aliasing | FXAA | FXAA | SMAA | Full | Full |
| Effects detail | Very Low | Low | Medium | High | Ultra |

High draws exactly what the scene's PostProcess and lights ask for, the same frame as without this module. Nothing here reaches the simulation (gate `quality-sim-same`).

- **Resolution** (50%, 60%, 67%, 75%, 85%, 100%): the 3D scene and its post render at that share of the output and are scaled up with the Upscaler setting's filter (below), while the 2D window passes (HUD, menus, text) and every overlay pass (`CW_PHASE_OVERLAY`) draw over it at the output's full size: the scene is scaled up into the output as the overlay phase starts, so a custom overlay pass of the game's (raw pass code too: `cw_pass_bind_target(ctx, NULL)`, `cw_pass_fullscreen`) sees the full-size output in `ctx->output`, `ctx->width` and `ctx->height`, before the 2D canvas pass as well as after it. It applies on top of `cw_app_desc.render_scale`; an app with `pixel_scale` keeps its own size. Draw the 3D scene before the first 2D window pass of a frame: that pass is where the scene is scaled up when no pipeline drew it. A frame bound by shadow casters, vertices, water grids or particle simulation gains little from it (see the table below), so the presets cut those instead.
- **Upscaler** (Bicubic, FSR 1): how a Resolution under 100% is scaled up. Like Resolution it is the player's alone: no preset sets it, a preset keeps its name when it changes, Auto never touches it, and the save keeps it (`cw_quality_saved`). The engine never lowers Resolution or turns FSR 1 on by itself; both are the player's choice in the graphics settings (the shell's settings page and `cartwheel/quality_menu.h` list it under the engine's other rows, as `cw_gfx_count` does). **Bicubic** (the default) is a Catmull-Rom filter from five bilinear reads. **FSR 1** is AMD FidelityFX Super Resolution 1 (MIT), ported from three.js r187's FSR1Node (`src/render/pipeline_fsr1.c`): EASU, an edge-adaptive upsampling from 12 texels that shapes a Lanczos-like kernel along each edge it finds, so slanted edges and fine lines stay sharp instead of blurring across, then RCAS, a contrast-adaptive sharpening limited per pixel so it does not ring. Both run at the output's size on the finished scene (after tone mapping, grading and post AA, the display values FSR 1 is made for) and before every overlay, so the HUD stays at full resolution. Sharpening is in stops, 0 the strongest and each stop half as much, 0.2 by default: `cw_quality_fsr_sharpness(stops)` (0 to 2; not in the save, a game that offers it keeps its own value). At 100% neither filter runs, and a game's own scene share (below) always uses Bicubic, so a stylized small-scene look stays as it was made. FSR 1 wants an antialiased scene: keep Anti-aliasing on. The debug command `quality set upscaler bicubic|fsr1` switches it, `quality fsr <sharpness> [denoise 0|1]` sets RCAS, and `quality fsr_stage full|easu|input` shows EASU alone or the scene's own pixels (tests). Gate `fsr1` holds EASU and RCAS to a CPU version of the same math on GL and WebGPU (`tests/fsr1.mjs`, `samples/fsr1_check`).
- **The game's own scene share** (`cw_quality_scene_scale(s)`, s from 0.1 to 1): a look that wants a small scene on purpose (a stylized post effect that pixelates, posterizes or redraws the picture, a retro look) renders the 3D scene and its post at that share of the output, below the Resolution setting's 50% floor too, scaled up with the same filter, while the overlays stay at full size. It replaces the setting while it is set; `cw_quality_scene_scale(0)` gives the scene back to it. The player's Resolution choice stays in the menu and the save and applies again at 0. `cw_render_size` reports the scene's size either way. A stylized post look that is redrawn at full resolution by an overlay pass pays for the 3D scene at its small share: one such game at 1920 x 1080 on the Radeon 890M (WebGPU) took 4.38 ms of GPU time a frame at 100% and 1.79 ms at 50%. Gate `overlay-full-res`.
- **Ambient occlusion**: GTAO as the PostProcess asks for it, or none; its sample count follows effects detail.
- **Shadows**: **Minimal** draws the sun only (omni and spot lights cast none), one cascade, a map of 512 to 1024 (half the authored size), hard edges and half the shadow distance, and culls small casters. It keeps the sun's shadow under characters and props, so nothing floats (gate `quality-grounding`). **Low** is 1024 at most, hard, 2 cascades; **Medium** 1024 at most, soft, 3 cascades; **High** as the lights ask; **Ultra** twice that up to 4096, soft, the cascades' distance x1.5. **Caster culling**: a mesh whose bounding sphere's radius over its distance to the camera is under the setting's share (Minimal 0.02, about 40 pixels across at 1080p with a 60 degree view; Low 0.012; Medium 0.006; High and Ultra none) draws into no shadow map that frame. The scene's big shapes keep casting, and so does anything near the camera. Instanced sets are kept whole. The debug fields `shadow.culled` and `shadow.casters` count them for the last view.
- **Anti-aliasing**: Off, FXAA, SMAA or Full (as the PostProcess asks, the scene's MSAA included). FXAA and SMAA turn the scene's MSAA off and put that post filter in its place; a scene that asks for no AA at all keeps none, and one that asks for FXAA keeps FXAA on SMAA. Off and FXAA also draw without TAA and its velocity pass. A game whose look needs MSAA (thin lines no post filter holds) keeps it on every value but Off with `cw_quality_keep_msaa(true)`. WebGPU multisamples 1x or 4x only, so no value goes above what the scene asks.
- **Effects detail**:

| | Very Low | Low | Medium | High | Ultra |
|---|---|---|---|---|---|
| GPU particles drawn (all are simulated) | 0.25 | 0.4 | 0.7 | 1 | 1 |
| density (grass, crowds, scatter: `cw_quality_density()`) | 0.2 | 0.35 | 0.65 | 1 | 1 |
| LOD error budget | x3 | x2 | x1.5 | x1 | x0.75 |
| clustered lights a cluster keeps | x0.25 | x0.375 | x0.5 | x1 | x1 |
| bloom | off | 3 levels, the first from 4 reads | 5 levels | as authored | as authored |
| volumetric fog grid | off (plain height fog) | off (plain height fog) | 96 x 48 | 160 x 64 | 240 x 96 |
| distortion buffer | off | off | half | full | full |
| explosion lights | 0 | 0.25 | 0.5 | 1 | 1 |
| skin shading | plain | plain | on | on | on |
| lighting model (`cw_quality_scale("shading")`) | plain | full | full | full | full |
| SSR; depth of field; SSGI | off; off; off (SSGI: 1 x 4 with `ssgi_presets` EVERY_PRESET) | off; off; off (SSGI: 1 x 6 from FROM_LOW) | half; on; off (SSGI: 1 x 8 from FROM_MEDIUM) | as authored; on; off (SSGI: as authored from FROM_HIGH) | x1.5; on; on |
| HRTF voices | 0.25 | 0.25 | 0.5 | 1 | 1 |
| water | Low's grid halved, no reflection, refraction or caustics | as before | as before | as before | as before |
| terrain | the low layer set, the near ring at Low's reach, each layer read once, the coarser levels from 0.6 of their distance | the low layer set, the near ring at Low's reach | | | |
| height fog, FXAA | inside the tone mapping pass | inside the tone mapping pass, with bloom's composite | their own passes | | |
| HDR scene | R11G11B10 float | R11G11B10 float | RGBA16F | RGBA16F | RGBA16F |
| sky cube and environment (ProceduralSky) re-rendered at most every | 8 frames | 4 frames | 2 frames | frame it changes | frame it changes |

**The plain lighting model** (Very Low). Every MeshStandardMaterial and MeshPhysicalMaterial that the lighting system marks (the ones that take its clustered lights and cascaded sun, cartwheel/shading.h) carries the `plain` shading part: the material keeps its colour, maps, roughness, metalness, normal map, emission, ambient occlusion and light map, and is lit with Lambert diffuse and a Blinn-Phong highlight whose sharpness follows the roughness. The environment and the GI probes light it with their diffuse light only, the reflection is not sampled (the specular colour takes the diffuse light through an analytic estimate of the split sum, so metals keep their tint, duller), the light probe grid reads its first two SH bands, and clearcoat, sheen, iridescence and anisotropy are left out. A material with transmission keeps the full model, so glass stays glass. On the 890M at 1080p this took the scene pass of open_world from 1.9 to 1.1 ms on GL and 2.7 to 1.3 ms on WebGPU (with the terrain's single reads). The states are new program states (`x<parts>_plain`): the survey (`tools/programs.mjs`) runs every preset, so a regenerated table has them.

**Very Low and Low post.** The height fog runs inside the tone mapping pass (its blend over the HDR value as it is read), and so does FXAA, as FXAA 3.11's console variant: four diagonal reads and the centre, two or four along an edge, no edge search, its edge test on a display brightness estimated from the HDR value and its reads averaged in a compressed space (each over one plus its exposed brightness, undone after the average) and tone mapped once, so a bright light's edge smooths as its display value would. On Low bloom's glow is composited in the same pass (the glow is gathered from the scene before the fog), and its first level is made from four reads instead of thirteen. Two full-frame passes fewer (about 0.15 to 0.25 ms at 1080p on the 890M). The picture is the separate passes' except at the edges FXAA smooths (gate `quality-verylow-post`, Very Low and Low). `CW_TEST_NO_FUSION=1` runs the passes apart.

**The small HDR scene** (Very Low and Low). The scene renders into an R11G11B10 float target, half the bytes of RGBA16F, where the device can render and blend it (GL: a complete R11F_G11F_B10F framebuffer; WebGPU: the rg11b10ufloat-renderable feature, which the engine asks for natively and a cart gets when its host's device has it). It has no alpha channel and less precision in the darks; nothing those presets draw after the scene reads its alpha. On the 890M at 1080p it took the scene pass of the jetski game from 1.46 to 1.05 ms and the arena shooter's from 3.73 to 2.84 ms at Very Low on GL. `CW_TEST_SMALL_HDR=0` (native) keeps RGBA16F.

**Volumetric fog on Low and Very Low** draws as plain height fog (the analytic fog the HeightFog node draws without `volumetric`, inside the tone mapping pass), so a scene keeps its fog on the cheaper presets without the froxel grid's cost.

A game adds its own render-only settings with `cw_quality_lever_add` (a name, its values' labels, the value each preset picks as a `cw_quality_lever_presets` struct: `(cw_quality_lever_presets){ .very_low = 0, .low = 0, .medium = 1, .high = 1, .ultra = 1 }`). The struct is passed by value, so a call written for the four presets before Very Low existed does not build instead of reading a shifted array. Levers show after the engine's settings, change with the presets and are saved with them. Re-apply them, and re-thin instancing, from a `cw_quality_on_change` callback. A game's own table indexed by `cw_quality` needs a Very Low entry: `CW_QUALITY_VERY_LOW` is first, so `q <= CW_QUALITY_LOW` reads "Low or cheaper", and an equality test against `CW_QUALITY_LOW` misses Very Low.

A scene that does not need everything asks for less while it is on screen with a quality scope: `cw_quality_scope_push("lagoon", caps)` takes a cap per setting by name (`caps[CW_GFX_SSAO] = CW_GFX_SSAO_OFF`, `caps[CW_GFX_SHADOWS] = CW_GFX_SHADOWS_LOW`; `-1` leaves a setting alone) and `cw_quality_scope_pop()` ends it. Use the names: a value's number moves when a value is added (Minimal moved every shadow value up by one). A scope only ever lowers what the player chose, so a player on Low stays on Low and the graphics menu still shows the player's own choice; `cw_gfx_effective(setting)` reads a setting as it is drawn now. Scopes nest (four at most) and the lowest cap wins. In a test, `quality scope push ssao=off` and `quality scope pop` do the same from the debug channel.

The player picks from the graphics page ([cartwheel/quality_menu.h](header:quality_menu.h)), which the game shell opens from its Settings and a game opens from its own pause menu: a row for the preset (Very Low, Low, Medium, High, Ultra, Auto; Custom once a setting other than Resolution was changed on its own), Display resolution first where it is offered (a cart), one per setting with its value (the resolution with the pixel size it renders at), the game's own, and Back. The names and values are laid out from their measured widths and centred as a pair, so a wide font at 200% text keeps every row on the screen (gate `quality-menu-wide`). Keep the choice in the save with `cw_quality_saved` / `cw_quality_restore`: the word takes 31 bits, so keep four bytes. A word an older engine wrote (a preset byte, an Auto or a Custom word) restores the choice it held (gate `quality-unit`).

**Auto** is the default: a game that names no quality starts on Auto at its top rung (High). What a game starts at, first match wins: the player's choice (picked, or saved and restored); a test (`CW_QUALITY`, a deterministic run, a test host's `quality lock`: a fixed preset); the host's preferred preset (below: fixed, Auto off); the game's own preset (`cw_quality_set(q, false)`, or `cw_quality_auto(false, ...)` for High); else Auto. It starts at the top, not a rung lower, because where only frame time is measured (GL, every browser) Auto never climbs: a lower start would hold a fast machine below High for good, while a slow one reaches its rung within a couple of seconds. It never picks Ultra.

Auto holds the frame's cost under a budget. The engine measures at the end of every frame by itself, in play unless a loading phase runs or the debugger holds the game; a game that calls `cw_quality_auto_measure(in_play)` every frame decides what counts as play instead. It averages the cost: the GPU time of the frame's passes where the host times them cheaply (native WebGPU's timestamps), else the frame-to-frame time on the real clock (GL's timer queries would cost the CPU a driver sync every frame; a cart has no GPU timers, and a libretro core's fixed step would hide a late frame). It walks a ladder of single changes, so a step never swaps a whole preset at once: High; High with shadows Medium; Medium; Medium with ambient occlusion off; Low; Low with effects Very Low; Very Low (each rung's game levers are its preset's). After a couple of seconds over budget it steps down one rung. On a big overshoot (the average of the first second and a half at a rung over 1.6 x the budget) it jumps to the rung expected to fit, from fixed ratios of each rung's cost to High's refined by what each rung measured in the run, so a weak device is at its level within a few seconds of play instead of stuttering down every rung (gate `quality-unit`: a 60 ms host is on Very Low within 3 seconds). Where it measures GPU time it also steps back up when the cost stays well under budget, never into a rung that was over it in this run. `cw_quality_auto(true, budget_ms)` sets its budget (19 ms of frame time by default, three quarters of that of GPU time). `cw_quality_forget()` drops a saved choice and goes back to the start above, for a game whose older version saved one the player never made. Gate `quality-auto-default`. The rung it reached is saved with the choice, and the next run starts one rung above it, since a run timed by frame time has no other way back up: a couple of seconds of play at that rung, on budget, and it is the new saved rung; over budget, Auto steps back down and the save stays as it was.

**Full resolution.** Auto never lowers Resolution, and no preset changes it: a lower Resolution and its upscaler (Bicubic or FSR 1) are the player's choice alone, on the graphics page. Below Very Low, Auto stays at Very Low. `cw_quality_full_resolution` is kept so older games build; it does nothing.

**The host's preferred quality.** A host can say which preset it would like a game to start at (wasmcart's `wc_host_info_t.preferred_quality`: Very Low to Ultra, or none; a cart declares it reads it with `WC_FLAG_HOST_QUALITY`, which every {{name}} cart sets). The web player on play.wasmcart.org asks for none unless the player picked a preset in its settings. When the player has chosen nothing in the game, the settings are that preset, fixed, with Auto off (a game asking for Auto keeps it too): the host's choice overrides Auto, and the player's choice in the game overrides the host's. It is never a cap: a saved choice (`cw_quality_restore`) and the player's choice on the graphics page replace it, the choice is saved as any other, and nothing is saved for the host's start itself, so another host's preference applies on another machine. A deterministic run and a test host (`test_run`, `quality lock`) ignore it and draw High. The debug field `cw.quality_host` holds what the host asked for (0 none, 1 Very Low to 5 Ultra) and the `quality` command reports it as `host`; natively `CW_HOST_QUALITY=medium` (or `0`-`5`) plays such a host. Gate `quality-host`.

A deterministic run starts at High whatever the save holds, with Auto off, so every host draws the same frame; a choice made in it from the menus (input every host replays alike) applies. `CW_QUALITY=verylow` (native; also `low`, `medium`, `high`, `ultra`) fixes a preset to compare them; the debug command `quality [verylow|low|medium|high|ultra|auto]` switches one live and `quality set <setting> <value>` one setting, the value by name or number (`resolution 50|60|67|75|85|100`, `ssao off|on`, `shadows minimal|low|medium|high|ultra`, `aa off|fxaa|smaa|full`, `effects verylow|low|medium|high|ultra`, `upscaler bicubic|fsr1`, or a game setting's name and its value's label); `quality_menu 1` opens the graphics page. `tools/quality-range.mjs` measures each app's GPU time at every preset (see [profiling](profiling.md)).

### Dynamic resolution

Offer a separate option for players who prefer a steadier frame time.
The GPU budget below leaves 2.7 ms of a 60 Hz frame for other work.

```c
/* When enabled. Keep the scene at or above 67% if player settings allow. */
cw_quality_dynamic_resolution(14.0f, CW_GFX_RES_67);

/* Once per rendered frame during play. */
cw_quality_dynamic_poll();

/* When disabled. */
cw_quality_dynamic_resolution(0, 0);
```

Polling requests GPU timers and consumes each new pipeline total once.
Native GL reads timer queries in batches every eight frames and feeds
complete frame totals in order with an eleven-frame delay. Each total
includes all timed views of each pass. Missing queries, incomplete totals
and samples from a previous controller setting are discarded.
[Inspect the decisions and prediction errors](profiling.md#explain-dynamic-resolution-changes)
with `cw timing`.
If the host supplies its own GPU measurements, call
`cw_quality_dynamic_sample(ms)` instead. Skip loading and paused frames.
Without measurements, the scale stays put. Deterministic runs disable the
controller. A fixed game scene scale takes precedence.

Inspect `cw.quality_predicted_ms` or call `cw_quality_dynamic_prediction()`
for the next estimate. It follows the recent cost and trend, limiting
the effect of spikes. Twelve consecutive over-budget samples after
a minimum of 30 measurements at a scale can lower it one step. Raising
it takes 90 samples with headroom and a check that the higher pixel
count fits. The player's resolution and active scene caps bound recovery.
The selected upscaler, saved settings and output-size UI stay intact.
Repeated size changes reset temporal history, so check the result in motion.
On native hardware with GPU timing, `node tests/dynamic-resolution.mjs`
checks that both renderers reach a 75% floor under forced pressure.

## Sky and fog

[environment.h](header:environment.h) adds these node types (FogVolume3D under "Volumetric fog" below):

- **ProceduralSky** ray-marches single scattering (Rayleigh and Mie) into a cube map on the GPU. The sun's position comes from `time_of_day`, `latitude` and `declination`; `day_speed` runs the day cycle on the fixed tick. It drives a DirectionalLight3D (`sun`): direction, colour (reddened at sunset) and energy (zero below the horizon). The cube is the background and, PMREM-filtered, the image-based light for Standard materials. It is re-rendered only when the sun moves more than `env_update_angle`.
- **HeightFog** is exponential height fog integrated in closed form along each view ray, in the EFFECTS phase. It can take its colour from the sky's horizon and adds a glow toward the sun.

### Date-driven sun and moon

By default, `ProceduralSky` uses local solar time and a chosen declination. For a place and date, turn on `astronomical`. Set `utc_day` to the number of days since 2000-01-01 and `time_of_day` to fractional UTC hours. A negative day represents an earlier date. Positive or negative `day_speed` carries the date across midnight on the fixed tick.

For Greenwich near the full moon of April 2024, add this sky and two separate lights under the same parent.

```ini
[node name="Sky" parent="." type="ProceduralSky"]
astronomical = true
utc_day = 8879
time_of_day = 23.8
day_speed = 1
latitude = 51.48
longitude = 0
sun = "../Sun"
moon = "../Moon"
moon_energy = 0.5

[node name="Sun" parent="." type="DirectionalLight3D"]

[node name="Moon" parent="." type="DirectionalLight3D"]
energy = 0
```

Longitude increases eastward. With `north = 0`, east is +X and north is −Z. The moon light fades at the horizon and scales with the illuminated fraction. Tune `moon_energy` to the exposure of your scene. The visible disk uses its own exposure and the direction of sunlight for the terminator. Disable `moon_disk` to keep just the lighting. Clear the `moon` path to draw only the disk without driving a light.

In `sky_day`, send the debug command `observe` to run this midnight crossing. Query `environment` for `utc_day`, `sun`, `moon`, `illuminated` and the two light energies. Gameplay can call `cw_sky_ephemeris` without a renderer or a system clock. The model approximates geometric directions around 1900–2100, including lunar parallax on a spherical Earth. It omits refraction and eclipse shadows. The calculations use [USNO solar coordinates](https://aa.usno.navy.mil/faq/sun_approx), [sidereal time](https://aa.usno.navy.mil/faq/GAST) and [Schlyter’s lunar elements and corrections](https://stjarnhimlen.se/comp/ppcomp.html).

### Moving weather fronts

Add a `Weather3D` station to a fixed location. A station samples the weather at its world XZ position every fixed tick. Nearby stations with the same seed, start time and wind see the same front move past at different times. `front_size` sets the characteristic width in metres. `wind_x` and `wind_z` set travel in metres per second. Changing wind changes future motion without jumping the front.

```ini
[node name="Weather" parent="." type="Weather3D"]
seed = 731
front_size = 800
wind_x = 6
wind_z = 2
temperature = 12
humidity = 0.78
variation = 0.9
convection = 0.8
intensity = 30
fog = "../Fog"
surface = "../Ground/Finish"
```

The paths are optional. This example assumes a sibling `HeightFog` and a ground mesh with a `WeatheredSurface3D` child. Each target should have one driver. The station sets fog density using humidity and precipitation. Read `visibility` in metres for the model's 2% contrast range at the fog's base height. The camera's actual range also depends on height falloff, the opacity limit and the scene.

Set `variation` to zero and `humidity` to one for constant precipitation. `intensity` is the peak rate in mm of water per hour. Above 2 °C precipitation is liquid unless strong convection converts some to hail. Below −1 °C it falls as snow. The station blends between the two temperatures. `exposure` scales the fraction reaching the ground, which retains up to 4 mm of water. The surface saturates at 1 mm. Rain can stop while the ground stays wet. Frozen water melts as the temperature rises.

For visual effects, assign `rain`, `snow` and `hail` paths to separate, unrotated `GPUParticles3D` nodes. The station drives emission, size, direction and speed. Author the emission volume, count, gravity, lifetime and appearance in the scene. The [example station](repo:samples/weathering/assets/storm.cwscene) uses stretched rain, turbulent flakes and bouncing hail. A dedicated `Light3D` at the `light` path follows flashes. Connect the `lightning` signal to receive the integer strike ID once per sampled discharge. High `time_scale` values accelerate weather and accumulation but can skip short flashes. Particle motion still runs on the normal simulation clock.

In the [weathering sample](repo:samples/weathering/main.c), send `weather storm` for rain, hail and lightning, `weather snow` to freeze the ground, `weather rain` to thaw it and `weather clear` to let it dry. Only the storm uses real time. The other commands advance weather at 60× speed. Inspect `weather.strikes`, `weather.emitters`, `weather.wet` and `weather.frozen`. For continuous readings, inspect the station's read-only properties or call `cw_weather_read`.

For a streamed world, keep one `cw_weather_ground` per patch in the save state. Use absolute metres across origin shifts. A station moved with the player carries its local water history with it. The [weather.h](header:weather.h) functions also work in a simulation without a renderer.

```c
cw_weather w = cw_weather_default();
cw_weather_ground patch = {0};
for (int tick = 1; tick <= 3600; tick++) {
  cw_weather_sample air = cw_weather_at(&w, 1250, -875, tick / 60.0);
  cw_weather_accumulate(&patch, &air, 1, 1.0 / 60);
}
```

### Sky and fog in the showcase

The showcase's environment is all scene-file properties:

@include samples/showcase/assets/main.cwscene#Env..Fog

**Fog over transparent surfaces.** The fog pass fogs each pixel by the depth of what is behind it, and a transparent or additive surface writes no depth, so drawn first and fogged after it would take the fog of whatever lies behind it: flames standing on a plain would be crisp over the sky and washed into blobs below the horizon, with a hard line along it. So while a fog draws, the opaque scene is drawn first, the fog (height fog or volumetric) over it, and then the transparent queue (every transparent and transmissive material three.c draws, as the EFFECTS pass `transparents`) and the particles and trails, each fogged in its own shader at its own distance: an alpha-blended surface turns into the fog's light, an additive one fades toward nothing (light added through thick fog adds nothing), a multiplied one toward white. three.c materials take this through the `hfog` shading part, which the engine puts on every transparent material of a scene with fog (states `x...hfog`: run `tools/programs.mjs` after adding fog to a scene with transparent materials, as for any new state). A material with `fog = false` takes no fog at all: it still draws after the fog, as it is, so a sky ring of far mountains or a cloud deck (unlit, transparent, writing no depth) shows through the densest fog, as it did over a sky that `sky_distance = 0` leaves alone. GPU particles and trails have no such switch: they always take the fog at their own distance. In volumetric fog the particles and trails look the froxel grid up at their own distance; three.c's transparent materials take the fog's analytic medium, lit by the grid's ambient light and its sun (three.c programs cannot sample a 3D texture). A scene with fog and nothing transparent draws as before, and so does a scene with transparent surfaces and no fog (one scene render). The fog then runs as a pass of its own on Very Low and Low too, rather than inside the tone mapping pass, when anything is drawn after it: one full-frame blend more there. Transparent surfaces drawn after the fog are drawn into the resolved scene, so with MSAA their edges are smoothed by the antialiasing pass rather than by the multisampled scene. `samples/fog_transparents` and its gates (`fog-transparents`, `-vfog`, `-split`, `-backdrop`, `-checks`, `-optout`) hold it, with `CW_TEST_FOG_OVER_TRANSPARENTS=1` (the fog over everything, as before) as the control.

Samples: `samples/sky_day` (noon, afternoon, sunset, night, then the running cycle, over balls from mirror chrome to rough paint), `samples/fog_valley` (analytic fog with the sun lobe, dense ground fog, fog off). The debug command `environment` reports the sun, sky updates and fog.

### Volumetric clouds

The [fog valley](repo:samples/fog_valley/main.c) sample accepts the `clouds` command. It puts a moving layer above the colonnade and projects its shadow onto the ground. For the same layer in a scene, add a directional sun and configure the existing `HeightFog` node.

```ini
volumetric = true
volumetric_distance = 460
volumetric_detail_spread = 1.3
volumetric_temporal = 0.9
density = 0.001
cloud_base = 46
cloud_depth = 52
cloud_scale = 74
cloud_coverage = 0.42
cloud_density = 0.095
cloud_wind = vec2(14, -5)
cloud_shadow = 0.55
```

`cloud_base` is world Y. Depth and feature scale are metres. Wind moves the field along world X and Z in metres per second. The default coverage of zero turns it off. A separate `density` of zero removes ground fog while leaving clouds active. To follow a front, set the `clouds` path on a `Weather3D` station to this fog node. This drives coverage and wind. Its `fog` path independently controls haze.

Keep the layer within the camera's volumetric range. The renderer samples a 3D density field in the fog grid, integrates extinction toward directional lights and reprojects the previous grid using the camera transform and cloud displacement. A large coverage change discards history. Use `volumetric_temporal = 0` to isolate a single frame. Small features soften as the grid runs out of resolution. Medium or higher Effects quality and a perspective camera are required.

The first directional light casts a two-sample approximation of the layer's shadow. The depth pass reconstructs world positions on terrain and other opaque geometry. It attenuates the resolved color, including indirect light. The sky and subsequently drawn transparent objects are unaffected by this surface shadow. Set `cloud_shadow = 0` to keep cloud lighting without darkening surfaces.

### Volumetric fog

Analytic fog is the same colour everywhere at a given depth: it cannot show a beam of light. Set `volumetric = true` on the HeightFog and the fog near the camera is lit for real: the engine divides the view into a 3D grid of cells that follows the camera (more slices close up), works out how much fog each cell holds and how much light reaches it, and adds up what each pixel sees through the cells in front of it. Each light reaches the fog through its own shadows, so sunlight through a window becomes a shaft with the window bars in it, and a spot light draws its cone with the shadows of whatever stands in it.

- Which lights: every light with `fog_energy` above 0 (the default is 1; raise it for a stronger beam, set 0 to keep a light out of the fog), at most 8. The first shadowed directional light and up to three shadowed spot lights get shadow maps of their own, fitted to the part of the scene the grid covers; omni lights light the fog without shadows.
- Light from everywhere else is the fog's colour (or the sky's horizon with `use_sky_color`) times `volumetric_ambient`. Indoors, set a dark colour so the beams stand out.
- `volumetric_distance` (64) is how far the grid reaches. Past it the analytic fog carries on, lit to match, so there is no seam. A shorter reach puts the cells closer together: sharper beams.
- `volumetric_albedo` tints the light the fog scatters; `sun_g` is how strongly it scatters forward (toward the camera when you look at a light). `sun_scatter` applies to the analytic fog only.
- `volumetric_temporal` (0.9) blends each frame with the previous ones. Each frame samples its cells at slightly different points, so the blend smooths out the steps between cells. A fast-moving light leaves a short trail; 0 turns the blend off.
- Split screen: each view gets a grid of its own, lit, shadowed and blended with its own camera's previous frames, sized to its share of the screen's width (a quarter view at High is 80 x 45 cells against one full view's 160 x 90, and its sun shadow tile shrinks the same way, down to 256), so a cell covers as many pixels in every view and four views cost about what one full view does. `fog_shafts_split` shows the room from four cameras; its gate is `fog-split`. Measured on a Radeon 890M in a four-way split-screen shooter at 1920 x 1080 (the grid pass's GPU ms, one shared full-size grid before against now): GL High 2.94 to 1.63, Ultra 7.58 to 2.73; WebGPU High 1.28 to 0.43, Ultra 4.2 to 1.29; one view unchanged (GL 0.8 High, 2.25 Ultra). A Vega 8 has about a quarter of the 890M's shader rate: expect about 6.5 ms (GL) and 1.7 ms (WebGPU) for the four Ultra grids, 2.6 and 0.6 at High.
- Each cell holds at most 60000 of light and an extinction of 64 per unit (the grid is half floats), and a value that is not a number becomes 0. A light too strong for the grid (a flare with a huge `fog_energy`, say) is capped where it touches the fog, and one bad frame of input (a light or camera at a position that is not a number) is dropped. The blend also takes in at most 8 times what a cell holds now, so a broken cell, or a light switched off, fades in a frame or two; without these, one overflowed or broken cell would be carried by the blend into every later frame and spread until the whole view was flat bright fog.

**FogVolume3D** places fog in one region: a `BOX` or `ELLIPSOID` of `size` (moved, turned and scaled with the node), or `WORLD` for everywhere. It has its own `density`, `albedo` (its colour under white light), `emission` and `emission_energy` (it glows, lighting nothing else), `height_falloff` (thinner higher up), `edge_fade` (soft edges) and `noise`, `noise_scale` and `noise_wind` (wisps that drift). Volumes add to each other and to a volumetric HeightFog. They work without one, but then they only show where a light reaches them or they emit. At most 16 volumes count.

```text
[node name="Fog" parent="." type="HeightFog"]
volumetric = true
density = 0.1
height_falloff = 0
use_sky_color = false
color = color(0.02, 0.025, 0.035, 1)
volumetric_distance = 30

[node name="Mist" parent="." type="FogVolume3D"]
shape = ELLIPSOID
position = vec3(-3, 0.4, -8.5)
size = vec3(7, 1.6, 3)
density = 0.5
noise = 0.7
noise_wind = vec3(0.4, 0, 0.1)
```

The cost follows the **Effects detail** setting:

| Effects detail | Low | Medium | High | Ultra |
|---|---|---|---|---|
| grid (cells across x slices) | none: plain height fog | 128 x 64 | 160 x 64 | 240 x 96 |
| shadow map per light | 256, the sun only | 512 | 1024 | 1024 |

Historical measurements before v0.14.1 (Medium used 96 x 48 and reconstruction used linear filtering), on an AMD Radeon 890M (integrated) with `fog_shafts_perf` (the sample's room, two shadowed lights and the mist, a 1920 x 1080 frame), the GPU time of the fog's own passes (building the grid, then applying it to the image), in ms per frame:

| Effects detail | Low | Medium | High | Ultra |
|---|---|---|---|---|
| native, GL | 0.29 | 0.45 | 1.22 | 2.61 |
| native, WebGPU | 0.15 | 0.28 | 0.64 | 1.83 |
| Vega 8 estimate, GL | 0.7 to 0.9 | 1.1 to 1.4 | 3.0 to 3.7 | 6.5 to 8 |
| Vega 8 estimate, WebGPU | 0.4 to 0.5 | 0.7 to 0.9 | 1.6 to 1.9 | 4.6 to 5.5 |

The WebGPU rows leave out the fog's shadow maps for its lights, which draw the scene again from each shadowed light (a scene of a few dozen draws here). In Chromium on WebGPU, High costs about 0.7 ms more GPU time per frame than the same scene with the fog analytic and the mist hidden, shadow maps included. Chromium on GL has no GPU timers, so there is no column for it. The grid is mostly bound by memory and fill, so on a Vega 8 expect about 2.5 to 3 times the 890M's time, as in the estimate rows. These historical timings are not measurements of the denser Medium grid or cubic reconstruction introduced in v0.14.1.

The number of cells down the screen follows its shape (90 at High on a 16:9 screen). Fog reconstruction uses cubic filtering across the screen to soften cell edges. Volume `noise_wind` is a world-space velocity in metres per second, independent of `noise_scale`. Volumetric fog needs a perspective camera. `cw_volumetric_fog_get_state` reports what the fog did last frame: the grid, the lights, the shadowed lights and the volumes.

A wall thinner than a cell can let a little of the light behind it into the cell in front of it. Keep sunlit air behind thin walls out of the grid's reach, or make the walls thicker than a cell is deep at that distance.

Sample: `samples/fog_shafts` (a dim room: sunlight through a cross-barred window, a spot light over a pillar, a pool of mist; then the same fog analytic; then the spot light swung).

## Baked lighting

[lightmap.h](header:lightmap.h) is an offline CPU lightmapper. MeshInstance3D nodes with `gi_mode` STATIC get a generated second UV set and a lightmap of their own holding the indirect light: occluded sky and `bounces` bounces of every light with `bake`. Direct light stays real time, so lights can still change and moving objects still cast shadows. The bake also stores a grid of L2 spherical-harmonic probes for moving objects and DYNAMIC meshes, for three.js r187's LightProbeGrid.

The bake is deterministic: a BVH with median splits, per-texel random sequences seeded from (seed, mesh, texel), scalar IEEE math with the `cw_` trig functions. The same scene gives the same bytes on every host and any thread count, and `cw_lightmap_hash` is the fingerprint.

The LightmapGI node bakes on its first frame or loads `data`, a `.cwlm` file. A bake is synchronous, so ship the file: `cwbake` loads a scene without a window or GL, bakes with its LightmapGI node's settings and writes the bytes the node would have baked.

```sh
build/native/cwbake samples/lightmap_room/assets/main.cwscene out/room.cwlm
```

```text
{"hash":"a132d3c3d6f9077c","meshes":10,"triangles":120,"texels":52864,"probes":320,"invalid_probes":3,"rays":2711487}
```

`samples/lightmap_room` bakes the same room at runtime, twice, and publishes the hash as `lm.hash_hi` / `lm.hash_lo`; its gate (`lightmap-bake`) requires the same value on every host. A ball rolls through it.

Which UVs a lightmap is read through: its own second UV set (`texture.channel = 1`), so the bake's generated charts line up on any mesh, on GL and WebGPU. A mesh whose uv0 already covers [0, 1] without overlapping, a ground plane or a terrain, can set `lightmap_uv = UV0` to lay its lightmap on that uv0 instead of generating charts.

### Fully baked lighting for weak GPUs

A scene whose scenery never moves can bake all of its light, the way games on weak GPUs light their levels, and pay a few texture reads a pixel for its floor however many lights shine on it. Everything here is opt in.

- `bake_direct` on a light puts its direct light, shadowed by the static geometry, into the lightmaps. LightmapGI `shadow_softness` (the light's radius over its distance; a directional light's angular radius) and `direct_samples` soften those shadows.
- `realtime = false` keeps a light in the bake only: it lights nothing at run time and costs nothing a frame.
- LightmapGI `shading = BAKED` draws the lightmapped meshes unlit from their lightmap: each gets a Basic copy of its material (colour, map, vertex colours, AO map, transparency), whose light is its lightmap's irradiance, the same Lambert diffuse three.js's lightMap gives a Standard material. No real-time light reaches them; lights still light the rest in real time.
- An instanced mesh under a STATIC MeshInstance3D (`cw_mesh3d_set_procedural` with a `t3_instanced_mesh`) shadows and bounces light in the bake: walls, posts, containers.
- `reflection_size` traces a small cube map from `reflection_origin` through the bake (the sky, the lit floor and walls, emissive lamp heads). `cw_lightmap_use_reflection(cw_lightmap_gi_data(gi), material, 1)` gives it to a puddle or a wet patch: one texture read, where screen-space reflections draw a G-buffer and trace every frame.
- `cw_lightmap_irradiance_below` returns the baked light on the ground under a point: a crowd that walks through a floodlight's pool or a wall's shadow takes that light (as a colour on its instances), with no GPU cost.

Moving things need their shadows and their lights shown on a ground that takes no real-time light: [splats.h](header:splats.h) draws blob shadows (the colour below multiplied by 1 - strength, stretched away from a low sun) and light pools (added light under a moving lamp, a muzzle flash, a fire: `cw_splats_add_lights` puts one under every lit, unbaked OmniLight3D), one instanced draw of ground discs per set.

A late wave of a 2000-enemy top-down game at 1080p on the 890M, its yard of six floodlights baked this way (with SSR, SSAO and volumetric fog replaced by the reflection cube, blob shadows and light shaft cards): 12.2 to 3.8 ms of GPU time on GL, 11.1 to 3.8 on WebGPU.

Sample: `samples/lightmap_yard` (a dusk yard: the sun and two bake-only floodlights in the lightmaps, a row of instanced posts in the bake, a puddle on the reflection cube, a ball lit by the ground under it with a blob shadow and a light pool). Gate `lightmap-yard`.

## Reflections and bounce light

[gi.h](header:gi.h) adds two node types that make a scene light itself, both captured from the scene on the GPU, on GL and WebGPU, natively and in carts:

- **ReflectionProbe3D**: shiny things reflect their real surroundings instead of the sky. A probe renders the scene around a point into a prefiltered radiance map, three.js r187's `PMREMGenerator.fromScene` with its `size`, `position` and `renderTarget` options, and every lit surface in its box reflects that. With `box_projection` on, reflections are traced to the box's faces (r187's `getParallaxCorrectNormal`), so a polished floor shows the wall where the wall is: use it in rooms and corridors and size the box to the room, a little larger so the floor and walls sit inside it. `origin_offset` moves the capture point off the box centre (out of a pillar, up from the floor) and the projection still lines up. Overlapping probes blend: inside its box a probe's weight falls to 0 over `blend_distance` at the faces, the probes' reflections are averaged by weight, and the sky fills the rest. Each object takes the two probes whose boxes reach it. `ambient` makes the probe the surface's diffuse ambient light too, in place of the sky's.
- **LightProbeGrid3D**: bounce light, three.js r187's `LightProbeGrid`. A grid of probes over a box, each rendering the scene into six small faces (`cube_size`, 8 pixels by default) that are projected onto L2 spherical harmonics on the GPU. Every lit surface inside the box adds the grid's irradiance at its position: a red wall tints the floor and ceiling next to it, a lit floor lifts the underside of a table. The grid bakes at load (`bounces` extra sweeps, each one more bounce, since each sweep sees the light the last one stored); `update_mode = INCREMENTAL` then refreshes `probes_per_frame` probes every frame for lights that move. To prevent light leaking through a partition, [check depth per pixel](#reduce-bounce-light-through-walls) or [use a bounded grid per room](#separate-bounce-light-between-rooms).

The room in `samples/gi_room` has both:

@include samples/gi_room/assets/main.cwscene#RoomProbe..Bounce

How it fits together:

- Captures run in the SHADOW phase (the "gi" pass, after the sky's environment is made), so this frame's scene draws with them. Each probe keeps two targets, drawn into one while the scene samples the other, and nothing is allocated after the first capture. `update_mode` picks when a probe captures: ONCE (its first frame, and again when the sky is re-rendered), ON_DEMAND (`cw_reflection_probe_update` or `call <probe> update`), or EVERY_N_FRAMES (`update_every`). A capture sees what `cull_mask` lets it see (three.c object layers): give a cheap stand-in of a level a layer the camera does not draw and the probe captures the stand-in. A split-screen frame captures probes and updates the probe grid once, in its first view (frames, not views, count for EVERY_N_FRAMES and the grid budget); each view still draws its own screen-space G-buffer.
- Captures are made before play. A scene app's warm-up goes on drawing the whole scene under the loading screen after its shader phase while the tree owes captures (`cw_gi_pending`: probes with no capture yet, ONCE and ON_DEMAND requests, a probe grid's bake), at the quality preset's capture budget a frame, with the bar's last quarter for them; a backstop ends it after 900 frames, or 60 frames without progress. A level of ONCE probes is captured under the loading bar instead of in its first seconds of play. They wait for shadow maps of the whole scene (see [Holding a shadow map](#holding-a-shadow-map)). A deterministic run has no such frames: its captures are made in its first frames of play, as before. `cw_reflection_probe_set_capture_hook(probe, fn, user)` is called around each capture of a probe (`before` true just before its faces are drawn, false after): what it changes in three.c's objects (`cw_node3d_object`: visible, position, a material's values) shows in that capture alone, so a course of ONCE probes can each be captured with a moving object (a ball, a car) placed where that probe is. Node properties reach three.c before the frame's renders, so set the object itself in the hook. Gate `shadow-hold-warm` holds it: six ONCE probes all captured before play (control `CW_TEST_NO_WARM_BAKE=1`: two), a hook's red marker in the mirror ball's reflection and nowhere else (control: no hook), and the probe's reflection the deterministic load's (control `CW_TEST_PARTIAL_HOLD=probe`: captured with a slice's maps, it differs).
- What a capture costs, and how to pay less. A capture is six renders of the scene at `resolution` and the filter that makes its blurred levels (what rough surfaces read; a mirror reads level 0, the faces themselves). r187's filter (`filter = GGX`, the default) takes 256 GGX samples a texel on the sharp levels and reads 768 texels a texel on the three roughest, whose cost is the same at any resolution, so a smaller probe saves little. Two cheaper filters, opt in per probe:
  - `filter = FAST`: 32 samples on the sharp levels and an 8-texel source on the rough ones, about a seventh of the reads, nearly the same picture (three.c's `test/test_pmrem_filter.c`: metal balls of roughness 0.02 to 1 within 1.7 8-bit levels of GGX's on average, 25 at most at a bright lamp's edge). The choice for a probe refreshed every frame.
  - `filter = MIRROR`: the faces' own mip chain copied into the sharp levels (no sampling), the rough ones as FAST: the cheapest, for a probe only near-mirror surfaces read (a polished steel ball, chrome, still water). Slightly rough pixels see a sharper reflection than GGX's, without its soft glow round bright spots (up to about 12 levels on average on a ball of roughness 0.2).
  - `spread_filter = true` with `update_every` 2 or more: the six faces in the first frame of each capture and the filter split over all the frames, so the worst frame no longer carries the whole filter. The capture is the same; the faces are drawn in its first frame instead of spread.
  Measured on a 780M at fixed clocks (reference unit), `samples/gi_room` as `probe_filter_perf` at 1920x1080: one probe of 256 on a steel ball, captured every frame (`tests/probe-filter-perf.mjs`), frame p95 GPU ms:

  | probe | WebGPU | GL |
  |---|---|---|
  | GGX, every frame | 8.02 | 8.95 |
  | FAST, every frame | 4.82 | 5.60 |
  | MIRROR, every frame | 4.52 | 5.36 |
  | GGX, every 2 frames | 7.55 | 8.44 |
  | GGX, every 2 frames, `spread_filter` | 6.23 | 6.95 |
  | GGX, every 4 frames | 7.03 | 7.99 |
  | GGX, every 4 frames, `spread_filter` | 5.39 | 6.15 |
  | FAST, every 2 frames, `spread_filter` | 4.53 | 5.23 |

  The "gi" pass itself went from 5.36 ms (GGX) to 2.16 (FAST) and 1.88 (MIRROR) on WebGPU. What is left is mostly the six face renders: with the faces drawing only the sky (`cull_mask = 0`) a MIRROR capture of 256 still costs 1.40 ms there, and 0.91 at 64, so a probe refreshed every frame is still best kept small and its `cull_mask` to what it must show.
- The shading is r187 TSL in a three.c extension, the "gi" shading part ([shading.h](header:shading.h)): every Standard and Physical material in a tree with a probe or a grid carries it, and the app's program tables need its states (`standard+senv+l1101+xgi`; `tools/programs.mjs` adds them like any other). A material carries more than one engine part this way, composed by name (`xterrain_gi`). The gi part composes after the lighting parts, the clustered lights' `cluster` and the forward sun's cascades `csm` (`xcluster_gi`, `xcsm_gi`, `xcsm_plain_gi` on Very Low), and with lit mesh decals, skin shading and a game's own surfaces ([Writing your own surface](#writing-your-own-surface): `xdissolve_gi` on forward lighting, `xcluster_csm_dissolve_gi` on clustered). A part a game wrote by hand without saying it is a surface (`cw_shading_part` alone) takes the probes only together with a lighting part; while the tree has a probe or a grid the log names each material the probes leave alone, with the fix. A mesh whose material carries the gi part is a draw of its own: each mesh picks its own probes, so the part's hook reads the object.
- A capture is lit with its own camera's light data, as three.js r187 lights any render: under CLUSTERED lighting
  each cube face gets the clustered lights in its own view space, all of them in one cluster (the view's froxels
  mean nothing in a face), and the cascaded sun's direction in its view space, every point reading the widest
  cascade (the cascades follow the view's camera, so a face's depth cannot pick one). The reflections then match
  what FORWARD lighting captures, on GL and WebGPU alike. A face shades every clustered light (up to 255) where the
  view shades the few of a cluster, so a room with many lamps costs a little more per captured pixel.
- The first unbounded LightProbeGrid3D provides fallback light. Probe boxes are axis aligned. A node's scale applies and rotation is ignored.
- Everything here is render only: nothing reaches the simulation, and `samples/gi_probe_check` and `tests/gi-probe.mjs` check the pictures against known answers (a mirror ball in a box of six coloured walls must show each wall where it is).

Quality (effects detail):

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Probe capture size | half of `resolution` | half | as authored | twice (up to 512) |
| EVERY_N_FRAMES probes refresh | a quarter as often | half as often | as authored | as authored |
| Captures a frame | 1 | 1 | 2 | 4 |
| Grid refresh (INCREMENTAL or DIRTY) | the bake only | half of `probes_per_frame` | as authored | twice |
| Grid face size | at most 8 | as authored | as authored | as authored |

### Place reflection probes automatically

Give `cw_reflection_probes_place` a box in the room's local coordinates.
This hall gets three 8-unit cells along X. Each probe reaches another
half unit past its cell faces for blending. The returned Node3D owns
ordinary ReflectionProbe3D children that you can tune before attachment.

```c
#include <cartwheel/gi.h>

void add_hall_reflections(cw_node hall) {
  cw_reflection_layout layout = {
    .center = {0, 2, 0}, .size = {24, 4, 8},
    .spacing = 8, .blend_distance = 0.5f, .max_probes = 3
  };
  cw_node group = cw_reflection_probes_place(&layout);
  if (!group.id) return;
  for (int i = 0; i < cw_node_child_count(group); i++) {
    cw_node p = cw_node_child(group, i);
    cw_node_set(p, "resolution", cw_val_int(64));
    cw_node_set(p, "filter", cw_val_enum("FAST"));
  }
  cw_node_add_child(hall, group);
  cw_gi_set_reflection_budget(cw_node_tree(hall), 1);
}
```

Call this once after the hall enters the tree. Use unrotated parents.
The layout divides the longest eligible cell axis into equal intervals.
Spacing is a target. The probe count limit takes precedence. Set it low
enough to afford two capture targets per probe and the initial bake.
Start with one layout per room because the placement code cannot infer
walls. Separate long walls or floors into sections if they span more
than two boxes. Each draw can sample at most two probes.

To keep the camera out of solid objects, provide `layout.accept` and
`layout.user`. The callback receives a candidate point in parent space.
It can check a level's occupancy data or clearance from geometry. If
the center fails, the engine tries a quarter cell in each direction
along X, Y and Z. It moves only the capture origin, preserving the
influence box. If all seven candidates fail, the cell stays empty.
Use `cw_node_child_count` to check how many were placed.

### Refresh reflections near moving objects

Attach a LightProbeRegion3D to a moving object and enable `reflections`.
Give the region a size and padding that cover where the change should
be visible. Motion queues both the old and new boxes. Hiding or removing
the region queues its previous box. A change to the parent mesh's
[emission](#track-emissive-materials) also requests a fresh reflection,
even without a bounce grid. For other stationary material edits, call
the region's `invalidate` method.

For explicit updates call `cw_reflection_probes_invalidate(tree, lower, upper)`
with the world bounds of the affected area. This queues intersecting
probe boxes in any update mode and returns the number newly requested.
Repeated requests coalesce. A visible object outside a probe's box may
still appear in its capture, so include those viewing areas too.

The frame cap in `cw_gi_set_reflection_budget` applies across split views
and counts each spread job step as one slot. Zero restores the quality
preset. A request for a probe that is partway through drawing faces
or filtering discards that unfinished work. The previous complete map
stays visible until the replacement is ready. The probe keeps its
place in the queue and the replacement uses one full capture slot.
An update requested in a capture hook remains queued for a later frame.

Unchanged jobs in progress go first. The scheduler considers all visible
probes, including those past the first 64, and uses camera distance to
break ties. Inspect `reflection_budget`, `reflection_steps` and
`reflection_deferred` in `cw_gi_stats` to see how much work fit.
Check `reflection_discarded` to count unfinished jobs dropped because
of requests or resolution changes. If this happens every frame, reduce
the region being invalidated or the frequency of requests.

The `reflection-refresh` gate edits a wall while a probe is drawing
faces or filtering. With one slot per frame, both affected probes
refresh in two frames and match fresh captures of the edited room.
The `reflection-layout` gate checks that an automatic wall refresh
matches a manual capture and that lowering the cap during a spread
capture limits work on the very next frame.

### Separate bounce light between rooms

Set `bounded = true` on each room's LightProbeGrid3D. Keep its outer
probes inside the walls. By default a draw samples one grid, chosen by the world
center of its bounding sphere. If several visible boxes contain that
point, the smallest by volume wins. Equal boxes use tree entry order.
A point outside all local boxes uses the first unbounded grid if it is
visible. Omit that grid for no probe light outside the rooms.

```ini
[node name="WestBounce" parent="." type="LightProbeGrid3D"]
position = vec3(-2, 1.5, 0)
size = vec3(3.8, 2.8, 4)
probes = vec3(4, 3, 4)
bounded = true
bake_per_frame = 8
```

Split a floor, wall or instanced batch that spans rooms into separate
draws. With the default hard boundary the choice changes when the
center crosses a face. A mesh can receive light from a grid even when
some vertices lie outside it. Hiding a grid restores fallback lighting.
By default a grid interpolates nearby probes even across a wall.

Each grid owns an atlas and its own capture budget. During a bake only
the grid's own prior light can contribute another bounce. Moving or
resizing a grid restarts its bake, including the unbounded fallback.
If you move a hidden grid, the engine checks its new bounds when it
becomes visible. Until the first sweep finishes, that grid contributes
no bounce light. With eight probes and `bake_per_frame = 2`, allow four
rendered frames, or longer if a shared budget limits updates.

Keep room grids fixed when characters move. Use
`baked`, `updates` and `dirty_probes` to inspect each
grid and `cw_gi_pending` to check remaining initial or requested bakes.
Run `node tests/gi-rooms.mjs` on a graphics host to compare red and green
light on white surfaces separated by a thin wall on GL and WebGPU.

### Reduce bounce light through walls

If a red room picks up green light from next door, enable the depth
check on the grid that covers both rooms.

```ini
[node name="Bounce" type="LightProbeGrid3D"]
size = vec3(8, 3, 4)
probes = vec3(4, 2, 3)
depth_visibility = true
visibility_bias = 0.05
```

At each pixel, the engine uses the same normal offset for visibility
and lighting. It checks the eight surrounding probes against
depth captured during the bake. It redistributes the weights among
visible probes. If all eight are blocked, that grid adds no light.
Keep probes on both sides of the wall and outside solid objects.
Raise `visibility_bias` in world units if surfaces block their own light.
Lower it if light crosses a thin partition. Rebuild the grid with
`cw_light_probe_grid_rebake` after opening or closing a door.

Each probe stores four by four depth samples from each of its six views.
Narrow openings and oblique surfaces can fall between samples. Only
surfaces that write depth during capture block light. Enabling the
check restarts the bake, adds one projection draw per probe and grows
its atlas storage from 56 to 248 bytes per probe. It also replaces
hardware interpolation with per-corner texture reads. Use it selectively.
Regenerate GI program tables after upgrading. Run
`node tests/gi-visibility.mjs` to compare open and closed rooms.

### Blend bounce light at a doorway

Set `blend_distance` on a bounded LightProbeGrid3D to soften the change
between a room and the outdoors. Place a larger grid around the building
or use an unbounded grid for the outdoor light.

```ini
[node name="Porch" parent="." type="LightProbeGrid3D"]
position = vec3(0, 1.5, 0)
size = vec3(6, 3, 4)
probes = vec3(7, 4, 5)
bounded = true
blend_distance = 0.4
```

At a face the surface receives the outdoor grid. At 20 cm inside it gets
equal parts of both, and at 40 cm it gets only the porch grid. The fade
uses the nearest face in world space before applying the normal offset.
It affects all six faces. Keep the distance below half the shortest
dimension to leave a full-strength interior. Leave it at zero for closed
rooms where exterior light along a wall would look like a leak.

The second grid is the smallest visible bounded box containing the
entire porch, then the first unbounded grid, then no bounce light.
Only pixels in the transition need both sets of samples. The engine
packs the two grids side by side in one cached texture and copies
only the grids that changed. Inspect `blend_copies` on the bounded grid.
The first pair adds two copies. Moving a receiver adds none, and refreshing
one grid adds one copy for that frame. The texture costs eight bytes
per texel, with the sum of the two atlas widths and the greater height.
A hard boundary needs no extra texture. Regenerate existing GI program
tables after updating. The bake still sees only its own previous sweep.

A moving receiver keeps sampling the soft box while its bounding sphere
overlaps the face, even after its center crosses outside. A separate room
containing the center takes precedence. Each draw can use one local grid
and one enclosing grid. Split geometry that spans multiple doorways.

### Follow the camera with bounce light

For a moving outdoor view, put two grids under a stationary parent.
The smaller grid gives nearby objects more detail. The coarse fallback
covers draws outside the smaller box.

```ini
[node name="NearBounce" parent="." type="LightProbeGrid3D"]
bounded = true
follow_camera = true
size = vec3(8, 4, 8)
probes = vec3(5, 3, 5)
bake_per_frame = 12
probes_per_frame = 3
prioritize_camera = true

[node name="FarBounce" parent="." type="LightProbeGrid3D"]
follow_camera = true
size = vec3(32, 16, 32)
probes = vec3(5, 3, 5)
bake_per_frame = 6
probes_per_frame = 2
```

Each grid adds the first camera's world position, rounded to the nearest
probe spacing on each axis, to its authored world position. From the
origin, moving two units east shifts the near grid by one column. Its
other 60 probes stay in place. At High quality the 15 new probes take
five frames at three per frame if the shared budget allows. The far grid
has eight-unit spacing and stays put. Use a fixed position offset to
center the boxes below a high camera. Parenting the grids to the camera
would also move their authored position and restart the bake.

If head bob or camera shake keeps crossing the same midpoint, set
`follow_hysteresis = 0.125` on the affected grid. With two units between
probes, a grid centered at zero now moves east at 1.25 units and returns
at 0.75. Motion around 1.0 no longer spends captures on alternating
edges. Each axis uses its own spacing, so the camera can move steadily
forward while bobbing vertically.

The value is a fraction of one cell from 0 to 0.5. Zero keeps nearest-cell
snapping. Larger margins let the grid lag farther behind the camera.
Leave room around the visible area for that offset. Initial placement
and large jumps still snap directly to the nearest cell.

To measure the effect, compare `updates` over the same camera path.
In `tests/gi-scroll.mjs`, eight frames alternating between 0.49 and 0.51
cells cost 24 extra captures at three per frame. A margin of 0.125
avoids all 24. Crossing the new threshold still refreshes the entire
exposed strip. Run `node tests/gi-relocate.mjs` to check independent
axis movement with runtime camera commands on native and cart builds.

The first bake finishes at a fixed location. Subsequent steps copy the
overlap between two GPU atlases. The second atlas costs 56 bytes per probe
and is allocated on the first overlapping step. Each exposed cell starts
with the nearest edge lighting from the previous grid. This keeps a
surface lit during a multi-frame refresh. The estimate can carry the
wrong color across a lighting boundary until the capture arrives. Use
fixed room grids where a wall must separate two lighting environments.

Each exposed cell receives one capture, including in BAKED mode. With
`bounces = 0`, those captures exclude the grid's own light, just like
the first sweep of a fresh bake. Quality scales
`probes_per_frame`, with a minimum of one for camera steps before the
shared cap. Choose a budget that can keep up with travel. A jump beyond
the grid starts a full bake with the configured bounce count.

Read `reused_probes` for the clean probes kept on the last step,
`dirty_probes` for outstanding work and `updates` for actual captures.
Queued probes in the overlap keep their place in the workload. New
steps discard probes outside the new box. The grid continues shading
from the retained probes while `cw_gi_pending` counts the unfinished
step. Run `node tests/gi-scroll.mjs` to check the advancing edge on each
refresh frame and compare settled frames with fresh bakes on GL and WebGPU.

### Track emissive materials

To make a sign light nearby surfaces, attach a `LightProbeRegion3D`
directly to its `MeshInstance3D`. Place a grid in DIRTY mode around the
sign. Include the lit wall and floor in the region. Set `reflections`
to refresh overlapping reflection probes too.

```ini
[node name="Sign" parent="." type="MeshInstance3D"]
size = vec3(2, 0.5, 0.1)
emissive = color(4, 0.4, 0.1, 1)

[node name="Influence" parent="Sign" type="LightProbeRegion3D"]
size = vec3(4, 3, 2)
reflections = true
```

The region tracks emission by default. Changing `Sign.emissive` queues
the affected probes, including when the sign switches off. The check
reads each material slot in the parent mesh resource, including nested
meshes. It compares emitted RGB after intensity and detects emissive map
replacement, version changes, sampler and UV edits. Writing the same
color again consumes no extra captures.

Set `track_emission = false` for manual control or to skip the material
walk on a large asset. Motion and visibility still trigger updates.
For custom shader parameters or changing render target pixels without a
texture version change, use `call Room/Sign/Influence invalidate` in the
debug channel or `cw_node_call(region, "invalidate", NULL, 0, NULL)` in C.
Run `node tests/gi-emission.mjs --gpu webgpu` to compare the results
against a manual refresh and a frozen region. Add `--cart` for romdev.

### Share a bounce lighting budget across rooms

Use [cw_gi_set_grid_budget](api:cw_gi_set_grid_budget) to cap the number
of grid probes captured across a scene tree in one rendered frame. One
probe costs six face renders and seven atlas writes. Larger faces and
more complex scenes still cost more at the same probe count.

```c
cw_gi_set_grid_budget(tree, 2);
cw_gi_stats stats;
cw_gi_get_stats(tree, &stats);
// stats.grid_updates counts captures from the last frame.
// stats.grid_deferred counts captures the cap delayed that frame.
```

After quality scaling, active grids share the slots evenly. Spare slots
rotate among grids, including when only one slot is available. A grid
finishing early leaves its unused share for the others. The cap includes
initial bakes, continuous refreshes, local changes and explicit rebakes.
A request during a rebake queues one follow-up sweep. More requests
during that same sweep coalesce. The loading screen can take longer
when the cap is low. Set the cap after loading to limit gameplay only.

By default `grid_budget` is zero and each grid uses its own budget.
Call `cw_gi_set_grid_budget(tree, 0)` to restore that behavior. Split-screen
views share one frame budget. Reflection probes keep their separate limit.

### Mix probe capture resolutions

Use a smaller `cube_size` on a broad fallback grid and a larger one
where a nearby surface needs detail. Each active resolution shares one
set of six capture targets across the scene tree. Each grid still stores
its own lighting in its atlas. If any visible grid at a given size needs
`depth_visibility`, the engine creates that set with readable depth,
even when the shared budget defers that grid. Enabling depth later can
replace the set once. The next grid update releases sizes that no active
grid uses.

Read `cw_gi_stats.grid_face_allocations` after
[cw_gi_get_stats](api:cw_gi_get_stats). It counts new face targets
created in the last rendered frame. A stable set of grids should reach
zero after warmup, even when `grid_updates` stays positive. Changing sizes
frequently can cause repeated allocations.

The [two-room regression](repo:tests/gi-face-pool.mjs) uses 8, 16 and
8 pixel faces, with depth enabled on the last grid. Across 18 frames
on each of GL and WebGPU, the engine created 12 targets in place of 222
and captured the same 75 probes. This saves target creation at the cost
of keeping two sets resident. The number of scene renders stays the same.

### Update bounce light near a change

Set `LightProbeGrid3D.update_mode = DIRTY` to keep the initial bake and
refresh only queued regions afterward. Enable `track_lights` to watch
point and spot lights. A move queues both the old and new influence boxes.
Hiding or removing a light refreshes its former region. A spot uses its
full range in every direction, and a light without a range covers the
whole grid. With tracking off, a game can choose smaller regions itself.

For a moving door or emissive prop, attach a `LightProbeRegion3D` child
to the object. Place the child at the center of the affected area.
This example covers a door two units wide, with half a unit of extra
reach into each room.

```ini
[node name="Influence" parent="Door" type="LightProbeRegion3D"]
position = vec3(0, 1.1, 0)
size = vec3(2, 2.2, 0.15)
padding = 0.5
```

The node transforms its local box with the parent, including rotation
and scale, then adds `padding` in world units. A change queues the old
and new world boxes separately in every overlapping DIRTY grid. A
teleport skips the space between them. Hiding or removing the parent
queues its old box. Showing it queues the current one. Repeated
requests share the same probe queue and capture limits.

Size the region to include affected surfaces. The engine cannot infer
the reach of indirect light from mesh bounds. A continuously moving
region can keep the queue busy. Track
`dirty_probes` and `perf render` to check how quickly it drains.

To mark just one grid directly, supply the world-space box
where the indirect lighting changed. Include the nearby surfaces affected
by the change. If an object moved, cover its previous location too.

```c
cw_node_set(grid, "update_mode", cw_val_enum("DIRTY"));
cw_node_set(grid, "track_lights", cw_val_bool(true));
cw_node_set(grid, "probes_per_frame", cw_val_int(2));
/* When the door opens, after the grid has started capturing */
int queued = cw_light_probe_grid_invalidate(grid,
    (t3_vec3){ -1, 2.5f, -1 }, (t3_vec3){ -0.1f, 3.5f, -0.1f });
```

[cw_light_probe_grid_invalidate](api:cw_light_probe_grid_invalidate) rounds
outward to the probes around each interpolation cell and returns the number
newly queued. Overlapping requests share work. The read-only `dirty_probes`
property reports the remaining queue. The scan continues where it stopped
last frame so one frequently changing region cannot monopolize the budget.
Low quality defers local updates. An explicit `rebake` refreshes every probe
in one sweep regardless of quality.

Set `prioritize_camera = true` in DIRTY mode to refresh the probe nearest
the first view's camera first when the queue exceeds the current allowance.
This scans the grid at most once per frame. Remaining slots advance the
normal cursor. With one slot the two policies alternate, so a nearby moving
light cannot indefinitely delay a distant change. The read-only `last_probe`
reports the most recently captured index, or -1 before the first capture.
Indices advance along X, then Z, then Y.

The room in `tests/gi-dirty.mjs` has 75 probes. The example box queues eight,
which take four frames at High quality. Allow a wider region for light that
bounces beyond a lamp's range. The grid still interpolates across thin
walls. Use a full rebake after changing the grid's world transform.

## Blocking out levels with CSG

[csg.h](header:csg.h) is for laying out a level before any art exists. You build rooms, doors, pillars and ramps out of boxes, cylinders and spheres that add to or cut from each other, then bake them into one mesh.

The node types are `CSGBox3D`, `CSGCylinder3D`, `CSGSphere3D` and `CSGCombiner3D` (a group with no shape of its own). Each has an `operation`: UNION adds it, SUBTRACTION cuts it out, INTERSECTION keeps only the overlap. The topmost CSG node of a branch is the root. It starts from its own shape, then applies its CSG children in order, each with its own operation, and a child with CSG children of its own is built the same way first. A room is a box with a slightly smaller box subtracted; a door is one more subtracted box inside it:

@include samples/csg_greybox/assets/main.cwscene#Level..Window

Colours are per shape. A face that a subtracted shape cuts takes that shape's colour, so the inside of a door frame can differ from the wall. The root holds the surface settings for the whole result: `roughness`, `metalness`, `cast_shadow`, `receive_shadow`.

The booleans never run in your game. The `cwcsg` tool loads the scene, runs every root through [Manifold](https://github.com/elalish/manifold) (robust booleans that always give a closed mesh) and writes the root's `bake_file`. The game just loads that file, so every host draws exactly the same triangles:

```sh
build/native/cwcsg samples/csg_greybox/assets/main.cwscene
```

```text
{"root":"Level","file":"level.cwcsg","written":true,"shapes":10,"triangles":568,"vertices":1258,"bytes":62216,"hash":"b73b394b87e778db","input_hash":"e1cc582bc8a2a3a5","ms":3.96}
{"root":"Sketch","skipped":"no bake_file"}
```

`--assets DIR` names the asset root `bake_file` is relative to (the scene's folder by default). `--watch` bakes again every time you save the scene. `--check` writes nothing and fails when a bake file is missing or out of date, which suits a build step or CI. The same scene always gives the same bytes: positions snap to 0.1 mm, faces are flat shaded, and triangles and vertices are written in a sorted order. Round shapes use exactly `sides` (cylinders) or `segments` (spheres) facets.

While you lay out, you do not need to bake after every change. A root without a bake file draws a preview: each shape as it is, unioned shapes solid, subtracted shapes as red see-through ghosts and intersected shapes as blue ones. You see where the cuts go; the cuts themselves appear after a bake. Set `ghosts = false` on the root to hide them. If you change the shapes and forget to bake, the root keeps drawing the old file, reports `stale`, and logs a warning naming the fix.

For collision, give a StaticBody3D a CollisionShape3D with `shape = TRIMESH` and `mesh` pointing at the root. It collides with the baked mesh (the preview has no collision):

@include samples/csg_greybox/assets/main.cwscene#Collision

Costs: a baked root is one mesh and one draw call. The preview is one draw per shape. `samples/csg_greybox` (the room above, a pillar, a box rounded by intersecting it with a sphere, a ball that lands on the baked floor, and one unbaked root showing the preview) bakes in about 4 ms and costs about 0.4 ms a frame on a Radeon 890M at 1920x1080 (native: 0.38 ms on GL, 0.37 ms on WebGPU, almost all of it GPU; Chromium: 0.15 ms on GL, 0.41 ms on WebGPU). A Vega 8 should stay under 1.5 ms. CSG has nothing to scale, so the quality presets leave it alone. Its gates are `csg-greybox` (the file's and the loaded mesh's hashes are equal on every host) and `csg-tool` (two bakes are identical, and a changed operation bakes other bytes and reads as stale).

## Screen-space reflections and bounce light

Screen-space reflections and bounce light are PostProcess settings on top of the probes, three.js r187's `SSRNode` and `SSGINode` at half resolution:

- **`ssr`**: one mirror ray a pixel is marched across the screen against the depth (r187's first-generation SSR, with its binary refinement), so a polished floor shows the chair standing on it, which a probe captured from elsewhere cannot. Metalness weights it, roughness blurs it, and it is added over the image as r187's example adds it. `ssr_max_distance` is how far a reflection reaches (view units, 1 by default: set it to the room's size), `ssr_thickness` how deep a surface counts as hit, `ssr_quality` the march steps per pixel of the ray. What is off screen cannot be reflected: the probes still cover it. `ssr_max_roughness`, `ssr_rough_fade`, `ssr_fade_near` and `ssr_fade_far` are a game's mask over it, as a three.js game multiplies SSRNode's output by its own: a surface as rough as `ssr_max_roughness` or rougher, or as far as `ssr_fade_far` or farther, reflects nothing and is not traced (the march is skipped there, which is most of SSR's cost on a city of rough masonry), and the reflection fades out from `ssr_rough_fade` and from `ssr_fade_near` (smoothstep). The defaults (1, 1, 0, 0) keep every reflection. The trace reads less memory, the same picture byte for byte (WebGPU since v0.116.0, GL since v0.121.0, gate `ssr-trace-exact`): a small pass first keeps the nearest view depth of each 4 x 4 pixels of the view (a quarter of the view a side, R32F: 0.5 MB at 1080p where the depth the march reads is 8 MB), and the march reads four steps' texels of it together and goes on without reading the full-resolution depth at a step whose ray lies in front of its block's nearest depth (on an iGPU whose cache holds the grid most steps then read no memory); and with SSGI off it reads the G-buffer straight from the scene pass's two attachments at the texels its half-size copy took (roughness and metalness held to the half the copy held; on GL from its one RGBA16F attachment, the copy's own values), so the copy is not drawn. GL's grid holds each block's nearest window depth (the trace turns it into a view z with its own arithmetic, so no margin is needed) in an R32F target, which needs `EXT_color_buffer_float` (WebGL 2 and Mesa have it); where the target cannot be made the trace reads every step as before. On the same route on the 780M the trace took 0.88 ms a frame where it took 1.06 (the grid's pass 0.08) and the copy's 0.15 ms went; on an RX 7600, whose 32 MB cache holds the depth, the trace costs the same either way. `CW_TEST_SSR_NEAR=0` and `CW_TEST_GI_MRT_DIRECT=0` turn them off.
- **`ssgi`**: r187's SSILVB (a port of SSRT3): per pixel, a few slices of the depth around it are walked and every newly occluded sector of each slice takes the light of the surface occluding it, giving bounce light and ambient occlusion from what is on screen. It is composited as r187's example does, colour x AO + diffuse colour x bounce light, and denoised over 5 x 5 trace texels with depth- and normal-aware weights (r187 relies on TRAA; with the pipeline's TAA on the slices also rotate frame to frame as r187's do).

Both read a G-buffer the "gi" pass draws after the probes: the scene a second time at half resolution with a program of its own (the "gibuf" shading part) that writes the view normal, roughness and metalness instead of the lit colour and does no lighting (and, for SSGI, a third time for the diffuse colour). Only surfaces with the part (every Standard and Physical material of a tree with a probe, a grid, SSR or SSGI) are in it; anything else is not reflected and gets no bounce light. The G-buffer draws holding the shadow maps (it reads none of them): the view's own render draws them, once a frame. Where the scene pass can take more attachments (GLES 3, a core WebGPU device; a split screen drawn in one pass writes each view into its rectangle of them) the G-buffer is no draw of its own: the scene pass writes it beside the colour, as MRT outputs of the gi materials' programs (the "gimrt" part: the octahedral view normal in an RG16F attachment and roughness and metalness in an RG8 one, 6 bytes a sample, as Slop New York's original keeps its normal in half floats and its reflection terms in bytes (on WebGPU; GL keeps one RGBA16F attachment); with SSGI on, "gimrta", which writes the diffuse colour to a fourth attachment; as three.js r187's SSR and SSGI examples set `mrt()` on their scene pass), and the screen-space passes read half-resolution copies (SSR alone, on WebGPU, reads the attachments themselves). As r187's `mrt()` on the whole scene pass has every material write the attachments, every other opaque material of the scene (Basic, Lambert, Phong, Toon, and a Standard one whose extension keeps gi out) carries the "gimrtn" part while the scene pass writes them ("gimrtna" with SSGI): the view normal, roughness 0 and metalness 0 (a surface that takes no reflection; with SSGI its diffuse colour). So an unlit sign over a mirror-like facade is a surface without reflection in the G-buffer whatever the order the two are drawn in (before it, the G-buffer under such a sign held the facade when the facade was drawn first and nothing when the sign was: SSR's picture followed the draw order). Blended draws and a game's plain extension that is not a shading part stay out; `CW_TEST_GI_MRT_NONE=0` leaves the part off (gate `gi-mrt-order`). When SSR and SSGI go off (a style or a setting that turns them off) the "gi" pass runs once more and takes the attachments and the parts off, so the scene pass stops writing a G-buffer nothing reads (gate `gi-mrt-off`). The debug fields `gi.mrt_passes` and `gi.gbuf_draws` count the scene passes that wrote it and the draws of its own; `CW_TEST_GI_MRT=0` draws it on its own everywhere. A game's program table needs the `_gimrt` states of its gi materials with SSR, the `_gimrta` ones with SSGI, and the `_gimrtn` / `_gimrtna` states of its other opaque materials (`tools/programs.mjs` surveys them; a missing one draws without the part, as before).

### Preserve thin foreground details

SSGI compares each full-resolution pixel with four nearby half-resolution
samples. When the depths disagree, the renderer reduces their weight.
Below one percent total weight it fades out the added bounce and ambient
occlusion. A wire or blade too narrow for any sample keeps its original
shading. It can still receive light from probes.

Run `node tests/ssgi-thin.mjs` to compare a one-pixel foreground strip
with SSGI on and off at 1080p. The surrounding room must still change.
The test covers GL and WebGPU on native and romdev. Software CI runs the
native checks.

### Hierarchical screen-space reflections

For long rays on polished floors or metal, try these PostProcess settings.

```ini
ssr = true
ssr_quality = 1
ssr_hierarchical = true
```

The ordinary trace checks the nearest depth in each 4×4 block before
sampling the full-resolution depth. The hierarchical trace adds a 32×32
level per view. It skips twelve samples if the whole segment lies in
front of every block it crosses. Otherwise the trace falls back to the
original tests and the same hit refinement. If the second grid cannot
be allocated, tracing continues with the first grid.

The extra pass costs time. Leave it off at the default quality unless
timing your scene shows a benefit. In five alternating native runs per
setting on an RX 7600M XT, the median SSR time in `gi_room` fell from
0.802 to 0.688 ms on GL and 0.818 to 0.704 ms on WebGPU. The final images
were byte-identical within each backend. These are scene-specific pass
timings at 1920×1080, using the last 16 frames of a 96-frame run with
`CW_GPU_TIMERS=1 GI_SSR_QUALITY=1 GI_SSGI=0 GI_AA=0`, with and without
`GI_HIZ=1`. Read `gi.ms_ssr` from the state. The `ssr-hierarchy` gate
compares against a full march and checks split views, AO, G-buffer copies
and allocation fallback.

### Reduce reflection light in tight corners

On a rough floor a ball's reflection can stay bright directly under
the ball, even though the contact area receives very little light.
Enable SSAO and set `ssr_specular_occlusion` on PostProcess.

```ini
ssao = true
ssr = true
ssr_specular_occlusion = 0.6
```

The setting runs from zero (off, the default) to one. It scales with
`ssao_intensity`. The reflection trace filters a 3×3 patch of ambient
visibility around the reflecting surface, rejecting taps at different
depths. Surface roughness and viewing angle determine how much of that
occlusion applies. The result attenuates the reflected contribution,
including a planar or backdrop fallback, before temporal accumulation.
It leaves the direct lighting and the existing probe contribution alone.

This is a screen-space approximation. It cannot account for occluders
outside the depth buffer. If either SSR or SSAO is off the setting has
no effect. The `ssr-visibility` gate compares the fused and separate SSAO
paths, intermediate strength, both split views and disabled controls.

### Reflect offscreen objects on a flat surface

For a polished floor at world Y = 0, set these PostProcess properties.

```ini
ssr = true
ssr_planar_normal = vec3(0, 1, 0)
ssr_planar_distance = 0
ssr_edge_fade = 0.05
```

Choose one plane per pipeline. The distance is measured from the world
origin along the normalized normal. For a wall at Z = -4 facing positive Z,
use `vec3(0, 0, 1)` and `-4`. Set the normal to zero to turn the extra
draw off. Cameras behind the plane, orthographic cameras and additional
scoped views skip it. Use a perspective camera and a metallic surface
within 0.02 world units of the plane with a matching normal (within
about 1.8 degrees). Strong normal maps can fall outside that range.

The engine draws a half-resolution view through a reflected camera,
clipped at the plane. A screen-space miss uses that view. On a hit the
trace favors the mirror when the screen color fades or the samples
disagree, reducing seams at occluders. As with ordinary SSR, this adds
the reflection over the material's existing probe or sky lighting.
Reduce `ssr_intensity` if a bright probe makes the surface too bright.
An active mirror takes the place of `ssr_backdrop` for that view.
The mirror captures scene geometry before post-processing.

Budget one additional scene draw for each eligible view. Inspect
`cw_gi_stats.planar_views` and the GI and SSR pass timings together.
In `gi_room` at 1920×1080 on an RX 7600M XT, median total GPU pass time
rose from 2.10 to 2.28 ms on GL and 1.93 to 2.08 ms on WebGPU. These are
five runs each with 96 frames, GPU timers on, AA and SSGI off, high
quality hierarchical SSR and `GI_PLANE=0` compared with the variable
unset. Cost depends on what the camera sees. The `ssr-planar` gate checks
an offscreen emissive post, clipping, split views, temporal accumulation
and ambient occlusion.

### Keep reflections on the same finish

When polished and matte materials meet on a flat floor, depth alone cannot
tell them apart. Enable `PostProcess.ssr_roughness_filter` to stop reflections
from spreading across that seam. Leave it off for the default depth-only
filter or when adjacent surfaces should blend.

```ini
ssr = true
ssr_roughness_filter = true
```

The filter compares each sample with the roughness at the current
half-resolution trace pixel. It preserves weights through a roughness
difference of 0.04 and fades them to zero at 0.20. This affects both
upsampling and the wider blur on rough materials. It uses the current
frame's roughness even when temporal accumulation is on. It cannot
separate materials with identical roughness or resolve details smaller
than a trace pixel.

The `ssr-finish` gate places two floor panels side by side, masks the
rough panel out of the trace and checks for spill against an SSR-off
reference while preserving the polished side's reflection.

### Stabilize reflections during camera motion

Set `ssr_history` on PostProcess to reduce shimmer on polished floors during
a slow pan. Start with 0.8 and reduce it if moving objects leave trails.
The default is zero. Positive weights are capped at 0.95.

```ini
ssr = true
ssr_history = 0.8
```

For each perspective view the pass keeps two half-resolution RGBA16F
textures (about 7.9 MiB together at 1080p). It projects each visible
surface into the previous frame, rejects samples at incompatible depths,
and clamps the saved color to the current 3×3 neighborhood. The weight
fades out as motion reaches 12 half-resolution pixels. By default, this follows
camera movement.

For moving reflectors such as elevator floors, also set
`ssr_object_motion = true`. This uses the velocity buffer to find the
same point on the surface in the previous frame. As the surface moves
independently of the camera, the filter starts reducing history at half
a reflection pixel and uses only the current frame at three pixels.
The filter accounts for projection jitter when TAA is enabled.

This option requests a velocity pass if one isn't already active.
It has no effect with history disabled. It tracks the surface you see
directly. A figure walking past a stationary mirror can still leave a
trail in the mirror. Reduce `ssr_history` if that happens.

The `ssr-motion` gate slides a floor sideways at constant depth during
a pan and compares the filtered image with the current raw reflection.
It also checks that a stationary floor keeps its history.

Changing cameras, resizing a view or skipping a frame resets accumulation.
The `ssr-history` gate compares consecutive frames of `gi_room` with
`GI_CAMERA_DRIFT=0.002` and `GI_HISTORY=0` or `0.8`. It also checks
a camera cut, a one-frame interruption and split-screen isolation.

### Fade reflections at the edge of a view

When a reflected object leaves the camera's view, the screen-space
trace loses its color. To soften the transition, fade the reflection as
the **hit point** approaches the edge. This leaves the surface itself
and the lighting from reflection probes intact.

```text
[node name="Post" parent="." type="PostProcess"]
ssr = true
ssr_max_distance = 8
ssr_edge_fade = 0.06
```

`ssr_edge_fade` is a fraction of the shorter side of each view. A value
of 0.06 gives a fade about 65 pixels wide at 1920 × 1080 and 58 pixels
wide in each 960 × 1080 half of a split screen. Zero disables it by
default. The maximum is 0.5. The backdrop fallback keeps its own fade.
The color lookup stays inside the current view even with the fade off.
Shared post effects such as bloom can still cross the seam.

Use `GI_SSR_MASK=1,1,0,0,0.06` with `gi_room` to try it. For a hard
distance cutoff, set `ssr_fade_near` and `ssr_fade_far` to the same
positive distance. When the small nearest-depth grid is unavailable,
the trace checks full-resolution depth directly.

### Screen-space bounce light

**Lambert worlds with baked light.** With `ssgi` on, every opaque MeshLambertMaterial is in the G-buffer too: its view normal (normal map included), roughness 1 and metalness 0 (so SSR never reflects in it), and its diffuse colour (the colour, its map and the vertex colours; a light map and emissive are light, not colour, and stay out). Its lit program is untouched: the gi part does not go on it, so the probes and the grid do not light it. A world that brings its own light, a light map, emissive used as baked light or a surface of the game's own that writes its baked light as emissive (cartwheel/surface.h; its G-buffer program is the surface then gibuf, `x<surface>_gibuf`), then gets the composite r187's example draws: its lit colour, baked light and all, times the AO, plus the bounce light times its diffuse colour. The bounce comes from what the screen shows lit, so a glowing red wall throws red onto a grey ceiling. A Lambert material whose extension the gi part does not compose with (one that is not a surface or a lighting part) stays out, as a Standard one does. The G-buffer states are `lambert+...+xgibuf`, which the survey finds like any other (`tools/programs.mjs`, every preset).

**SSGI below Ultra.** SSGI is an Ultra effect by default. A game whose look leans on it names the lowest effects preset it keeps it on, `ssgi_presets` (PostProcess property, `cw_post_settings.ssgi_presets`): `ULTRA_ONLY` (the default), `FROM_HIGH`, `FROM_MEDIUM`, `FROM_LOW` or `EVERY_PRESET`. Below Ultra the game's values are kept but capped, at half resolution on every preset:

| `ssgi` with `ssgi_presets` | Very Low | Low | Medium | High | Ultra |
|---|---|---|---|---|---|
| ULTRA_ONLY (the default) | off | off | off | off | as authored |
| FROM_HIGH | off | off | off | as authored | as authored |
| FROM_MEDIUM | off | off | 1 slice, 8 steps at most | as authored | as authored |
| FROM_LOW | off | 1 slice, 6 steps at most | 1 slice, 8 steps at most | as authored | as authored |
| EVERY_PRESET | 1 slice, 4 steps at most | 1 slice, 6 steps at most | 1 slice, 8 steps at most | as authored | as authored |

```
[node name="Post" parent="." type="PostProcess"]
ssgi = true
ssgi_presets = FROM_MEDIUM
```

`samples/ssgi_lambert` is such a world: a room of light-mapped Lambert walls, a red wall glowing by its emissive, a green one by a surface, a block on the floor, no real-time light; on Medium SSGI grounds the block in AO and tints the ceiling by the walls (gate `ssgi-lambert`). `CW_TEST_SSGI_NO_LAMBERT=1` leaves Lambert materials out of the G-buffer and `CW_TEST_SSGI_IGNORE_PRESETS=1` reads `ssgi_presets` as Ultra only (its controls).

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| SSR | off | half the march steps | as authored | 1.5 x the steps |
| SSGI | off (unless `ssgi_presets`) | off (unless `ssgi_presets`) | off (unless `ssgi_presets`) | as authored |

The cost, GPU ms per frame on an AMD Radeon 890M (integrated) at 1280 x 720, `samples/gi_room` through `tests/gi-perf.mjs` (GL, the probes' pass averaged over frames with and without a capture). Measured on a loaded machine (load 18, the GPU's clock lower than on a quiet one: the frame without probes took 2.85 ms here and 1.8 on a quiet machine, so read the rows against that one; [Profiling](guide:profiling) says why):

| Preset | gi pass (probes, grid, G-buffer) | SSR | SSGI | Whole frame |
|---|---|---|---|---|
| Low | 0.1 | off | off | 2.9 |
| Medium | 1.1 | 1.1 | off | 4.8 |
| High | 1.4 | 1.5 | off | 5.6 |
| Ultra | 4.7 | 1.7 | 7.4 | 19.8 |
| No probes, grid, SSR or SSGI (High) | | | | 2.85 |

The gi pass on High is two probe captures every other frame, each at the probe's own `resolution` (r187's PMREM would make it at least 256 pixels a face) and each spread over the two frames, and the half-resolution G-buffer. A capture's filtered levels are drawn together in one target (three.c 0.187.6), which with the honoured size and the spreading took a mirror-ball table's worst frame (a probe of 128 refreshed every third frame) from 8.5 to 4.3 ms on GL and from 10.0 to 4.9 ms on WebGPU at 1080p, and the probe's share of the average frame from 1.24 to 0.33 ms (GL) and 1.74 to 0.38 ms (WebGPU); Ultra doubles the capture size and budget and draws the G-buffer twice (SSGI needs the diffuse colour). Most of SSGI's time is the trace's fetches of the lit colour and the normal at the scattered steps, so it reads the colour from a half-resolution copy and the normals from a two-channel one, and its loops have fixed counts the compiler unrolls. A Vega 8 has about half the 890M's shader rate: expect about twice these numbers, so Low to High fit a 60 Hz frame there and Ultra (SSGI above all) is for discrete GPUs.


## Far views: the reversed depth buffer

`cw_app_desc.reversed_depth` stores distance the other way round in a 32-bit float buffer, which spreads precision evenly out to the horizon. Far surfaces stop flickering through each other, and a camera's `far` can sit hundreds of kilometres out with `near` still close: `samples/far_view` has two walls a metre apart 100 km away, which fight on forward depth and do not here. The picture is otherwise the same (gate `reversed-depth`).

It takes effect on WebGPU. A GL run stays on forward depth, since a cart's GL has no way to change it, so a game that ships on both should not rely on a far plane only WebGPU can hold. Shadow maps stay on forward depth and no program table grows. A pass of your own with WGSL against the scene's depth checks `cw_gpu_reversed_depth()`: clear to 0, compare with greater-equal, write clip z as `(w - z) / 2`. Its WGSL has `CW_REV` and `CW_FAR` declared; passes that read the linear depth need no change.

## Characters: skin, glTF materials, faces

Three pieces make characters look like people rather than painted plastic. `samples/character_skin` shows all of them on six instances of one generated glTF.

**Skin shading** ([skin_shading.h](header:skin_shading.h)) is a cheap subsurface look. It adds two terms to a MeshStandardMaterial or MeshPhysicalMaterial for every light that reaches it (the scene's lights, clustered lights, the cascaded sun), and keeps the rest of the material: sheen, clear coat, maps.

- **Wrap**: diffuse light reaches past the line where the surface turns from the light, red furthest, so the shadow side of a face goes soft and warm instead of grey. `scatter` is the colour that travels furthest; `wrap` how far (0 to 1).
- **Translucency**: light from behind shows through thin parts (ears, nostrils, fingers) as a warm glow, strongest when looking toward a light past an edge (three.js r187 MeshSSSNodeMaterial's term). `translucency` sets its strength, `distortion` how much the surface bends it, `power` how tightly it gathers.

There is no screen-space pass, no extra target and no texture: a few instructions per light per skin pixel. A light's shadow darkens both terms like the rest of its light, so the glow through an ear needs a light the head does not shadow (a rim light behind the character).

Turn it on from code with [cw_skin_shading_apply](api:cw_skin_shading_apply) on a material (or [cw_skin_shading_apply_named](api:cw_skin_shading_apply_named) for every material of that name under a model), or from the file: a glTF material with `KHR_materials_diffuse_transmission` (its factor becomes the translucency, its colour the scatter colour) or with `"extras": {"skin_shading": true}` (or an object with `scatter`, `wrap`, `translucency`, `distortion`, `power`, `ambient`) gets it when it loads through the resource system. Very Low and Low draw skin as plain PBR (`cw_quality_scale("skin")` is 0 there) and pay nothing; Medium and up draw it.

#### Control subsurface scattering by thickness

Use the `skinsss` profile to diffuse light through a thin material. Give each material a thickness and
three scatter distances in millimetres. Larger red distances let warm backlight travel farther.
The [character sample](repo:samples/character_skin/make-character.mjs) stores the same parameters
in its glTF material under `extras.skin_shading`.

```c
cw_skin_shading_desc skin = cw_skin_shading_default();
skin.thickness_mm = 1.5f;
skin.radius_mm = (t3_color){ 1.35f, 0.6f, 0.28f };
cw_skin_shading_apply(material, &skin);
```

A positive thickness selects normalized diffuse wrap and two exponential falloffs for backlight.
A grazing ray travels farther through the material. Specular highlights still come from the original material.
Thickness is an artist-supplied approximation shared by all faces using that material. It stays fixed when
the mesh scales. Split thin and thick areas into separate materials when they need different profiles.
The model does not trace the rear surface or scatter light across a shadow map boundary.

Set `thickness_mm` to zero for the original `skinshade` model. Survey both states if you switch at runtime.
Low and Very Low quality remove either part. Compare `CHARACTER_FAST_SKIN=1` with the default in
`character_skin`, or set `SI_THICKNESS` to 0.15, 1.5 or 12 in `surface_inputs` for a white backlight test.
The timings below cover the original model.

**glTF materials** load as r187's GLTFLoader builds them: each keeps its name (`t3_material.name`), and the factors of `KHR_materials_sheen`, `clearcoat`, `specular`, `ior`, `transmission`, `volume`, `emissive_strength`, `iridescence` and `anisotropy` make a MeshPhysicalMaterial (the clear coat normal texture too; the other extension textures are not read yet). A model generator can put cloth sheen, leather clear coat or eye gloss in the file and the game finds a material by name, with no node naming tricks.

**Faces** use morph targets on the skinned head: see [Animation](guide:animation), "Faces: morph targets". **Many characters** share one load: [cw_gltf_instantiate](api:cw_gltf_instantiate) gives each its own skeleton, animation and morph weights over the same geometry, materials and textures.

Cost on a Radeon 890M (native, the sample at 960 x 540 drawn at 1920 x 1080, two directional lights, one with shadows; GPU ms per frame, six runs each, skin on and off interleaved):

| Scene | GL | WebGPU |
|---|---|---|
| one face filling the frame, skin shading | 0.54 | 0.41 |
| the same, plain PBR | 0.52 | 0.43 |
| 6 characters (67 draws) | 0.52 | 0.40 |
| 20 characters (197 draws, 243k triangles, morphed faces), skin shading | 0.75 | 0.63 |
| the same, plain PBR | 0.70 | 0.62 |
| 20 characters, Low preset | 0.41 | 0.39 |

Skin shading costs less than the run-to-run noise (under 0.05 ms) even with a face filling the screen. A slower integrated GPU (a Vega 8 is about a quarter of an 890M) should stay under 0.2 ms for it. The 20 characters cost about 0.9 ms of CPU per frame on GL (skinning matrices and draw submission).

### Rim light: telling teams apart at range

A **rim light** ([rim_light.h](header:rim_light.h)) is a coloured glow along a surface's silhouette, where it turns away from the camera. It is added to the material's emissive light, so it shows in shadow and at night and bloom picks it up, and it fades in with distance: below `near` metres it keeps `close` of its strength, past `far` all of it. A fighter 30 m away reads as a red or blue outline against a dark wall; one at arm's length is not painted over. It also makes a "spawn protected" shimmer (set the strength every tick, it is a uniform), a pickup highlight or a menu selection glow.

```c
cw_rim_light_desc d = cw_rim_light_default();   /* red, strength 2, power 3, fading in from 6 m to 20 m */
d.color = (t3_color){ 0.25f, 0.55f, 1.0f };     /* the blue team */
cw_rim_light_apply_tree(model_root, &d);         /* every material under a model */
...
cw_rim_light_remove_tree(model_root);            /* before releasing the model: the rim keeps its materials */
```

The rim is per material: glTF instances share their file's materials, so clone one per character for a per-character colour (MeshInstance3D primitives of one look share one material in a tree too). It works with every other part (clustered lights, the cascaded sun, skin shading, GI) and costs a few instructions per pixel of the material; shadow casters are untouched and every preset draws it. Measured on a Radeon 890M in a split-screen shooter at 1920 x 1080, High preset, four to eight rimmed skinned characters (scene pass GPU ms, rims on against off, two interleaved runs each): GL one view 5.26 to 5.66 against 5.15 to 5.33, four views 5.2 to 5.5 against 5.21 to 5.34; WebGPU one view 4.08 to 4.7 against 4.36 to 4.75, four views 4.68 to 4.71 against 4.23. That is under the run-to-run noise on one view and about 0.45 ms on WebGPU with four views; a Vega 8 (about a quarter of an 890M) should stay under 1 ms. `samples/rim_light` shows two lines of figures from 3 m to 40 m with red and blue rims and a pulsing one; its gate is `rim-light`.

### Waterline: where objects meet the water

The **waterline** part ([waterline.h](header:waterline.h)) shades an object where it meets the water: a rider's legs, a hull, a wading figure, a pier's legs. Each object gets one `cw_waterline`, updated once per fixed tick against the water at the object (`cw_water_sample_at` at its origin and at four points `radius` metres around it, so a hull takes the swell's tilt), and the part goes on the object's materials with what each is made of:

```c
cw_waterline *wl = cw_waterline_new(NULL);                                  /* the defaults below */
cw_waterline_apply_tree(wl, rider, &(cw_waterline_look){ .porosity = 0.5f }); /* a suit: darkens, stays matte */
cw_waterline_apply(wl, hull_paint, &(cw_waterline_look){ .porosity = 0, .shine = 0.6f });
/* fixed_update */
cw_waterline_update(wl, water, origin, 1.4f, dt);
if (spray) cw_waterline_soak(wl, 0.3f);                                    /* the whole surface, dries over dry_time */
```

What it draws, from the signed height of each pixel over the fitted surface:

- **A wet band** under a high-water mark. The mark rises with the water at once and falls back at `fall_rate` (2 cm a second) once the water drops, and it is kept relative to the object's origin, so a band stays where it is on a craft that leaves the water. A porous surface wicks it `wick x porosity` higher (12 cm for fabric of porosity 1). Wet is Lagarde's wet surface: the albedo times `mix(1, 0.2, porosity)` (fabric darkens most, paint and gelcoat hardly), and a surface with `shine` above 0 gets a lower roughness and beaded drops, each with a point of sky light. Cloth keeps `shine` 0: it darkens, it never shines. The band's top dries first, softly and a little unevenly.
- **A soak** over the whole surface (`cw_waterline_soak`: spray, a fall in the water), drying over `dry_time` (9 s).
- **A meniscus**: a line of sky light `meniscus` tall (8 mm, never under 1.5 pixels) just over the contact, where the water curves up to the object.
- **Caustics** on the part under the surface, the same tile and recipe as the water's floor (`caustics`, `caustic_size`, faded with depth by `clarity`; Medium and up), on the faces toward the sun (`cw_waterline_set_sun`). The water draws what is under it through its refraction, so they show through the surface; seen from under the water they are on the object itself. The water's absorption and murk are the water's, never the object's.

The values are per material: two objects must not share one (clone a glTF's materials per object first, `t3_material_clone`). A material without its waterline's water (a craft in the air, a wader on the beach) keeps its band and soak until they dry. It composes with the lighting parts, rim, skin shading, GI and a game's surface named before `waterline`; shadow casters are untouched. The cost is a few dozen ALU operations and two caustic reads per pixel of a material that has it. `samples/waterline` stands a fabric shin, a bare calf and a painted hull in a gentle swell; its gate `waterline` reads a strip down the shin at native scale on GL and WebGPU at four phases of the swell (the band between the state's mark and the mark plus the wick, 0.25 to 0.8 of the dry brightness just over the line, a meniscus at least 1.05 x the band over it) and the submerged shin from under the water (the caustics), with the part off and the mark held at the line as controls that must fail.

**Vertex cache order.** `cw_geometry_optimize_vertex_cache` reorders an indexed geometry's triangles for the GPU's post-transform cache (meshoptimizer's optimizeVertexCache) and reports the vertices shaded per triangle before and after. Meshes exported in modelling order can shade each vertex two or three times; already ordered ones (most of a character exporter's) gain little. Opaque meshes draw the same picture.

### Foliage: wind, smooth cut-outs, leaves lit from both sides

Grass, leaf cards, reeds and bushes need four things a plain material does not give them ([foliage.h](header:foliage.h)), as shading parts on the material, each switched by its values:

- **Wind.** Each vertex leans downwind by its height on the mesh: none at the root (y = 0), `strength` metres at `height`, growing with the square of the height so a stem bends rather than tilts. The lean sways at `frequency` with a phase taken from the vertex's world position (a smooth noise about a metre across), so neighbouring plants never sway together, and `gust`, a share of the strength, comes in irregular patches about `gust_scale` metres across. Sample their intensity with `cw_wind_gust` as they travel downwind. The clock is the engine's frame clock, so every host and every view of a split screen draws the same leaves; the shadow moves with them. `cw_wind_lean` is the same on the CPU, for gameplay.
- **Smooth cut-out edges** (`smooth_alpha`, for alpha-tested materials: a glTF material with alphaMode MASK). A plain alpha test stair-steps a card's edge and, as the texture's mip levels average its alpha, drops the thin parts under the cutoff so they flicker as the camera moves. Under MSAA the alpha becomes the pixel's sample coverage (three.js r187's alpha to coverage, on GL and WebGPU); without MSAA each pixel is kept with a probability that rises with its alpha against noise moved every frame under TAA (hashed alpha), which TAA averages into a soft edge. The engine picks the mode each frame from the scene pass's sample count.
- **Two-sided lighting** (`two_sided_lighting`). A double-sided material flips its normal on back faces, so a leaf whose normals are bent up for soft lighting goes dark on its back. With this set the back face is lit with the front face's normal (and normal map): one thin sheet, lit the same from both sides.
- **Dithered fades** (`fade_in_*`, `fade_out_*`): an InstancedMesh's instances vanish over a band of distance, each whole at its own point of the band (a hash of its root), so the picture holds no pattern of dropped pixels (a large instance changes at once where it crosses: TerrainScatter3D's DITHER changes each one's size smoothly instead); a lone mesh's pixels vanish by a screen-door dither moved every frame under TAA (which resolves it only while the picture holds still). Two LODs given the same band, one fading out and one fading in, crossfade with no pop.
- **Bending around movers** (`bend`). A character, a cart or a boar walking through grass pushes it aside. Register each mover once and move it every tick; a plant whose root is within the mover's radius is pushed away from its centre (fully inside half the radius, easing to nothing at the radius) and its top turns over by up to `bend` radians, the stem curving. Behind the mover its trail keeps the plants down and lets them stand up again over the mover's `recover` seconds, and a mover removed leaves its last place to recover too. The bend is on the vertices, so shadows bend with it and wind, the fades, `smooth_alpha` and TAA work as before; a material with `bend` 0 skips the work.
- **Shadow at the root** (`shadow_at_root`). A blade is thinner than a pixel at a distance, so under TAA each blade taking the sun's shadow at its own height and place flips between lit and shadowed with the jitter: a stippled, speckled shadow edge through the grass. With this set each instance takes one shadow sample, at its root (lifted a quarter of its height), so a tuft is wholly lit or wholly shadowed and the edge through the grass reads as the ground's. `shadow_soften` (0 to 1) moves each fragment's sample toward its own point with its height, for a softer edge across a tall plant. It works with one shadow map, cascades and the clustered lights' shadows.

```c
cw_foliage_desc d = cw_foliage_default();
d.wind = cw_wind_default();                 /* 8 cm at the top, half a sway a second, gusts */
d.smooth_alpha = true;                      /* the leaf cards' alpha test */
d.two_sided_lighting = true;
cw_foliage_apply_tree(bush_root, &d);       /* every material under a glTF model, each mesh's height from its bounds */
...
d.wind.strength = 0.2f;                     /* a storm: change it any frame, it is a uniform */
cw_foliage_apply(leaf_material, &d);

/* grass that bends around the player and takes one shadow sample a tuft */
d.bend = 1.1f;                              /* the top turns over 63 degrees at a full push */
d.shadow_at_root = true;
cw_foliage_apply(grass_material, &d);
cw_foliage_mover hero = cw_foliage_mover_default(); /* radius 0.5 m, strength 1, recover 1.5 s */
hero.radius = 0.6f;
int id = cw_foliage_mover_add(&hero);
...
cw_foliage_mover_update(id, pos.x, pos.z);  /* every tick it moves */
cw_foliage_mover_remove(id);                /* gone: where it stood stands up again */
```

Terrain scatter takes all of it as layer settings (TerrainScatter3D `wind_*`, `smooth_alpha`, `two_sided_lighting`, `fade_mode`, `bend`, `shadow_at_root`, `shadow_soften`; [Terrain, Scatter](guide:terrain#scatter)) on the layer's own copies of its materials. The values are per material: glTF instances share their file's materials, so clone one for a different wind. A material with all of it off draws as before; one with foliage draws a composed program state with `foliage` (and `folalpha` for smooth edges) in its extension, which `tools/programs.mjs` finds like any other. `samples/foliage_field` shows each one and measures it from the picture; its gates are `foliage`, `foliage-bend` and `foliage-shadow-root`.

### Toon shading

A toon (cel) shaded surface is lit in flat tones with hard edges between them instead of a smooth falloff: three.js r187's MeshToonMaterial ([toon.h](header:toon.h)). The light a surface gets is read from a ramp with one tone a texel, so three bands paint shadow, mid tone and light. In a scene it is one property of a `MeshInstance3D`:

```
[node name="Hero" parent="." type="MeshInstance3D"]
mesh = res(0x1234)
shading = TOON
toon_bands = 3
```

`shading = TOON` applies to the node's primitive or to every material of its mesh resource or glTF scene (two nodes showing the same file still share materials). `toon_bands` is the number of tones, 2 to 16; below 2 the surface has three.js's own two soft-edged tones (0.7 and 1 of the light). Both can change in play. From code, for a model instantiated with `cw_gltf_instantiate`:

```c
cw_toon_apply_tree(model_root, 3);            /* every lit material under the model, three tones */
cw_toon_restore_tree(model_root);             /* back to the file's materials */
t3_material *m = cw_toon_material(src, 4);    /* one material; yours to release */
```

A toon material keeps the surface's colour and colour map, emissive colour, map and intensity (a glow that ignores the light: fuses, eyes, signs), normal map, ambient occlusion, light map, alpha map and cutout, vertex colours, transparency and sides. It has no roughness, metalness, reflections or highlights. Every light lights it, with shadows: ambient and hemisphere light, three.c's lights, the clustered omni and spot lights and the cascaded sun. Each light is banded on its own, so two lights give two sets of bands, and a lamp's falloff with distance stays smooth inside a band. For a ramp of your own (uneven steps), set `gradient_map` on the material: a DataTexture with both filters nearest, as three.js asks; its red channel scales the light.

It is cheaper than the physically based materials (no highlight, no environment lookup; one texture read per light). The plain lighting model of the Very Low preset, rim lights and skin shading are for the physically based materials and leave a toon one as it is. `samples/toon_shading` shows banded spheres, an emissive cylinder and two toon trees from one glTF beside their physically based twins; its gate is `toon-shading`.
### Weather a surface

Add a `WeatheredSurface3D` child to a Standard or Physical mesh. Paint a linear
RGBA `mask` in mesh UVs. Red reveals the `exposed` colour along worn edges.
Green deposits rough, nonmetallic `soil` in cracks. Blue stores relative elevation
(black fills first). Alpha controls how much absorbed water darkens the finish.
Set `wear` and `dirt` separately from zero to one. An unbound mask is white,
so leave both at zero until the mask is ready.

```c
cw_node_set(finish, "rain", cw_val_float(saturation));
cw_node_set(finish, "pools", cw_val_float(0.8f));
```

Drive `rain` from zero to one as the surface gets wet and back down as it dries.
The local water level is rain times pools, reduced on slopes. Where it exceeds
the blue channel the material becomes smooth and dielectric, and the mapped
normal fades toward the geometric shading normal. This changes surface lighting
only. It does not move water between meshes or simulate drainage.

Set `grain` to a seamless sRGB detail texture and `scale` to its UV repeat count.
The default `scatter` blends three offset samples per triangle of a UV grid to
break up repeated motifs. Set it to zero for authored patterns that must stay
aligned. The original base map and mask keep their UVs. `variation` adds
broad colour changes even without a grain map. For a texture supplied in C,
set both wrap axes to `T3_REPEAT` and enable mipmaps on the grain.

The [weathering sample](repo:samples/weathering/main.c) cycles through wet and dry
conditions. Its program table includes `xcwweather`, the reserved surface part.

### Set thin film and glass absorption

The [optics sample](repo:samples/optics/assets/main.cwscene) compares three film thicknesses above a
white lightbox. A dark stripe behind the glass shows refraction independently of the tint.

For a coated primitive, set `iridescence` above zero. `iridescence_thickness` controls the interference
colour in nanometres (400 by default), while `iridescence_ior` sets the film’s refractive index.
The sample uses the same metal at 180, 320 and 460 nm. For brushed surfaces, `anisotropy_rotation`
rotates a nonzero anisotropic highlight in radians.

For glass, use a white base colour and leave `opacity` at one. The Physical shader reads a copy of the
scene behind the glass. `transmission` sets the fraction of transmitted light, `ior` bends the ray,
and roughness blurs the image. Transmissive primitives stay out of static batches.

```ini
[node name="Amber" parent="." type="MeshInstance3D"]
size = vec3(2.2, 1.65, 0.5)
color = color(1, 1, 1, 1)
roughness = 0.05
ior = 1.5
transmission = 1
thickness = 0.4
attenuation_distance = 0.2
attenuation_color = color(0.9, 0.38, 0.12, 1)
```

Thickness is measured in the mesh’s local space. At normal incidence along Z this pane has a path
length of 0.4 × 0.5 = 0.2 world units. The shader applies Beer–Lambert attenuation per channel in linear
light. Each channel retains `attenuation_color ^ (path_length / attenuation_distance)` of its light.
Doubling the thickness squares the transmittance. Zero distance disables absorption and zero thickness
gives a thin sheet. The path uses the supplied thickness and mesh scale, with no exit-surface tracing.
Screen-space refraction cannot recover offscreen objects. The renderer skips transmission copies for ArrayCamera views.

#### Paint an optical mask

Place an `OpticalSurface3D` child under a Physical mesh with iridescence or transmission enabled.
Assign a linear RGBA texture to `mask`. Red scales iridescence, green scales film thickness,
blue scales transmission and alpha scales volume thickness. Unused channels should be white.
Set `amount` to zero to return to the original material. In C use `cw_surface_apply(m, "cwoptics")`
after scene registration. Compare `OPTICS_MAP=1` and `OPTICS_MAP=0` in the sample.

### Shade anisotropic hair

Place a `HairSurface3D` child under hair cards or a groom mesh with Physical materials and UVs.
Align the V axis with the strands or rotate `angle` in radians. The surface stretches the material’s
specular reflection along the selected axis. Each direct light also produces a narrow primary
highlight and a broader secondary reflection tinted by the base colour. Both follow the light’s
colour and shadows. The material’s own alpha test still controls the outline of a card.

```ini
[node name="Highlights" parent="Hair" type="HairSurface3D"]
stretch = 0.85
glint = color(0.16, 0.16, 0.16, 1)
scatter = color(0.45, 0.35, 0.25, 1)
shift = vec2(-0.06, 0.14)
width = vec2(0.045, 0.12)
```

The two entries of `shift` tilt the strand tangents toward or away from the surface normal.
The matching `width` values control the spread of the highlights. Set either colour to black to remove that highlight.
`stretch` scales the material’s anisotropy, or supplies it if absent.
For a combed style, set `flow = 1` and assign a linear `strands` map. Red and green encode
direction in the tangent plane, blue scales reflection strength and alpha shifts both highlights
(0.5 is neutral). Leave `flow` at zero without a map. This shades an existing mesh and does not generate strands.

In C use `cw_surface_apply(m, "cwhair")` after scene registration. The `surface_inputs` sample’s
`SI_HAIR` modes isolate the base reflection (0), primary (1), dyed reflection (2), both (3) and a quarter turn (4).

### Brush fabric and velvet

Use a Physical material with UVs. A `MeshInstance3D` with nonzero `sheen` selects Physical.
The `FabricSurface3D` child changes the diffuse colour and sheen as the viewer moves with or against
the pile, and aligns the stretched highlight with the fibers.

```ini
[node name="Cushion" parent="." type="MeshInstance3D"]
color = color(0.32, 0.016, 0.03, 1)
roughness = 0.65
sheen = 1
sheen_color = color(0.95, 0.38, 0.30, 1)
sheen_roughness = 0.7

[node name="Velvet" parent="Cushion" type="FabricSurface3D"]
angle = 0.6
nap = 0.9
stretch = 0.55
```

Rotate `angle` in radians from the U axis. `nap` sets the directional pile effect.
`fuzz` tints sheen, `softness` scales sheen roughness and `stretch` scales anisotropy.
Where the underlying Physical material has no sheen or anisotropy, the node supplies those values directly.

For locally brushed areas, assign a linear `fibers` texture and set `flow = 1`. Encode a unit direction
in red and green (0 to 1 maps to -1 to 1), stretch in blue and pile strength in alpha.
With no texture, leave `flow` at zero. In C apply `cwfiber` to a Physical material after scene registration.
Compare `SI_FIBER=0`, 1 and 2 in `surface_inputs` for forward, reversed and painted directions.

### Blend material layers

Add a `LayeredSurface3D` child to a mesh with a Standard or Physical material and UVs.
For example, fade matte paint over exposed steel by animating `amount` from zero to one.

```ini
[node name="Paint" parent="Hull" type="LayeredSurface3D"]
amount = 0.75
tint = color(0.8, 0.06, 0.02, 1)
rough = 0.7
metal = 0
```

The node applies to the parent’s meshes. The base finish remains visible where the coat has no coverage.
Opacity and the shadow silhouette stay unchanged. Three optional textures control the coat.

| Property | Texture | Coordinates |
| --- | --- | --- |
| `mask` | Linear RGBA. Red multiplies coverage, green multiplies roughness, blue multiplies metalness and alpha stores height. Use white for channels you want to leave at full strength. | Original mesh UVs |
| `albedo` | sRGB color multiplied by the linear `tint` | UVs multiplied by `scale` |
| `detail` | Linear tangent normal in red and green with positive Z reconstructed | UVs multiplied by `detailScale` |

Both scales default to (1, 1). Use repeat wrapping, linear filtering and mipmaps.
Set `strength` to 1 to see the detail in the painted areas. Zero, the default, keeps the underlying normal.
The shader uses screen derivatives to orient the detail over the existing normal, including mirrored UVs.
Missing color and mask textures act as white. Missing normal detail leaves the coat unchanged.

In C, call `cw_surface_apply(m, "cwlayers")` after scene type registration, then set the same properties
with `cw_surface_set_float`, `cw_surface_set` and `cw_surface_set_texture` from `cartwheel/surface.h`.
The engine supplies the shader. Survey the new program states with `node tools/programs.mjs <app>`.
The [surface_inputs sample](repo:samples/surface_inputs/main.c) shows the blue base, masked red coat,
detail lighting and missing texture control with `SI_LAYER` set to 0, 1, 2 and 3 respectively.

#### Hide repeats in a material layer

Use `LayeredSurface3D.variation` for irregular surfaces such as worn paint,
stone or fine grain. Start with roughly one blend cell per texture repeat.
For example, on a mesh whose UVs run from zero to one, try these settings
on a coat with repeating albedo and tangent detail maps.

```ini
scale = vec2(10, 10)
detailScale = vec2(10, 10)
strength = 1
variation = 12
```

A positive value sets the number of cells per mesh UV unit. Each cell
blends three translations of the color and detail maps. Matching scales
keep matching features aligned. The offsets follow the mesh as the camera
moves. The coverage, roughness, metalness and relief in the mask keep
their original coordinates, so painted edges stay in place.

The default of zero samples each map once. Enable variation where
the extra two samples per map are worth the cost. Blending can soften
contrast. Use continuous UVs across a large surface. Identical UV islands
still share the same pattern. Leave variation off for lettering, masonry
joints and other details that must line up exactly.

The `layer-variation` gate compares `surface_inputs` modes 9 and 10 for
color, then 11 and 12 for normal detail. It measures repeats along both
axes at two distances, checks contrast and follows a camera pan.

#### Recess details with parallax occlusion

For grooves or tile joints on a mesh, store height in the mask alpha. White is flush with the mesh and black sits at the full `depth` below it.
Try `depth = 0.015` for a 15 mm recess. The camera ray follows the UV chart in metres until its first intersection,
then reads the coat, mask and detail normal there. A nearer ridge can hide a lower patch when viewed sideways.
The base layer stays in its original coordinates. Geometry, collision, silhouettes and shadow maps stay unchanged.

The default `depth = 0` skips the march. `steps` defaults to 12 and clamps to 1–32, with one extra sample at the top.
Increase the count if thin ridges disappear at shallow angles. The effect fades over the last 30% of
`fadeDistance` (30 metres by default). Set that distance to zero for close-up inspections without fading.
The mask repeats at UV boundaries, so give atlas islands enough padding for the largest shift.

In `surface_inputs`, compare `SI_LAYER=4` (flat), 5 (recess), 6 (raised lip), 7 (beyond fade distance)
and 8 (half height with a single interval). Move `SI_CAMERA_X` between 4 and -4 to see behind the lip.

### Writing your own surface

A game often needs a surface no stock material has: something that burns away, rock with no uv layout, grass that leans in the wind, a force field, lava, a toon ramp. A **surface** ([surface.h](header:surface.h)) is the way to write one and keep everything the engine does with light. You write what the surface *is* (its colour, normal, roughness, glow, holes and vertex positions) as three.js r187 TSL; the engine goes on lighting it: three.c's lights and shadows, the hundreds of clustered lamps, the sun's cascades, reflection probes and the light probe grid, screen-space reflections, fog and decals. A material with a surface whose effect is at zero draws the same pixels as the plain material (`tests/custom-surface.mjs` holds that on GL and WebGPU, on forward and clustered lighting and down to the Very Low preset).

A surface has two sides with the same name and the same parameter list.

**The module**, `shaders/<name>.mjs` in the game, exports `name`, `params` and `surface()`:

```js
// shaders/dissolve.mjs: the mesh burns away along a noise field, with a glowing edge
export const name = 'dissolve';
export const params = { amount: 'float', edge: 'color', scale: 'float' };

export function surface({ TSL, p, base, caster }) {
  const { float, vec3, floor, fract, sin, dot, mix, smoothstep, positionGeometry } = TSL;
  const hash = (q) => fract(sin(dot(q, vec3(127.1, 311.7, 74.7))).mul(43758.5453));
  const noise = (q) => {                                  // value noise of the mesh's own position
    const i = floor(q), f = fract(q), w = f.mul(f).mul(float(3).sub(f.mul(2)));
    const c = (x, y, z) => hash(i.add(vec3(x, y, z)));
    return mix(mix(mix(c(0, 0, 0), c(1, 0, 0), w.x), mix(c(0, 1, 0), c(1, 1, 0), w.x), w.y),
      mix(mix(c(0, 0, 1), c(1, 0, 1), w.x), mix(c(0, 1, 1), c(1, 1, 1), w.x), w.y), w.z);
  };
  const n = noise(positionGeometry.mul(p.scale)).mul(0.98).add(0.01).toVar();
  const mask = n.greaterThan(p.amount);                   // false cuts the pixel out
  if (caster) return { mask };                            // the shadow has the same holes
  const glow = float(1).sub(smoothstep(p.amount, p.amount.add(p.edge.a), n)).mul(smoothstep(0, 0.02, p.amount));
  return { mask, emissive: base.emissive.add(p.edge.rgb.mul(glow)) };
}
```

`surface()` gets `p` (the parameters as nodes), `base` (what the material or an earlier part gives: `color`, `normal`, `roughness`, `metalness`, `emissive`, `opacity`, and `position`, the vertex before this surface moved it), `caster` (true while the shadow caster's program is being made: only `position` and `mask` count there), `instanced`, `worldPosition` and `toLocal(v)` (below), `TSL` and `THREE`. It returns any of:

| key | what it sets | r187 |
|---|---|---|
| `color` | the albedo, vec3 or vec4 (alpha is the opacity) | `colorNode` |
| `normal` | the shading normal, view space | `normalNode` |
| `sheen`, `sheenRoughness` | Physical sheen RGB and roughness | `sheenNode`, `sheenRoughnessNode` |
| `anisotropy` | Physical tangent-space direction times strength, vec2 | `anisotropyNode` |
| `iridescence`, `iridescenceThickness` | Physical coating amount and nanometres | `iridescenceNode`, `iridescenceThicknessNode` |
| `transmission`, `thickness` | Physical transmission and local thickness. Enable transmission on the material for the framebuffer copy. | `transmissionNode`, `thicknessNode` |
| `directSpecular` | Function receiving the light data and returning an extra RGB response in view space | Multiplied by light colour and added to direct specular. Mark parameters used only here with `.direct_only = true` in C. |
| `roughness`, `metalness` | float | `roughnessNode`, `metalnessNode` |
| `emissive` | light the surface gives off, vec3 (above 1 blooms) | `emissiveNode` |
| `ao` | ambient occlusion, float | `aoNode` |
| `opacity` | float (the material must be `transparent`, or use `mask`) | `opacityNode` |
| `mask` | bool: false cuts the pixel out of the picture, the depth prepass and the shadow | `maskNode` |
| `position` | the vertex, in the mesh's own space | `positionNode` |
| `output` | vec4, the last word on the lit and fogged colour (read `TSL.output`) | `outputNode` |

Everything else is the lighting's. Return only what the surface changes: a key left out keeps the material's own value, so a surface composes with the material's maps and with rim light, skin shading and the other parts. Anything not in the table is refused when the table is generated, by name.

Parameter types: `'float'`, `'vec2'`, `'vec3'`, `'vec4'`, `'color'` (linear rgba, a vec4 in the module), `'mat4'`, an array `{ type: 'vec4', count: N }` (2 to 32; `p.spots` is then a JavaScript array of nodes: read `p.spots[i]` or `p.spots.element(i)` with a number, and write the loop in JavaScript), a texture `{ texture: true, wrap: 'repeat' | 'clamp' | 'mirror', filter: 'linear' | 'nearest', mipmaps: true, srgb: true }` (read with `TSL.texture(p.albedo, uv)`; filtering and wrapping are part of the program, so give the texture you set from C the same settings), and a volume `{ texture3d: true, wrap: ..., filter: ... }` (below). A parameter is in a program only if `surface()` read it there.

**Render target depth.** A lens pass can read the depth of the front
surface at the same UV as the colour sample. Declare the two inputs in
the surface module.

```js
export const params = {
  film: { texture: true, wrap: 'clamp', mipmaps: false },
  distance: { texture: true, depth: true }
};
// Inside surface({ TSL, p }) with your screen UVs
const z = TSL.texture(p.distance, uv).level(0).r;
```

Use `CW_SURFACE_TEXTURE` for both inputs in C. Give the scene target an
explicit `t3_depth_texture_new(width, height, T3_FLOAT_TYPE)` in its
options. After drawing the scene, bind the target's `texture` and
`depth_texture` with `cw_surface_set_texture` before drawing the lens
into a different target. Depth uses nearest sampling, clamp to edge
and a single level. The value is device depth in [0, 1]. Use
`cw_gpu_reversed_depth()` to distinguish near at 1 from near at 0.
Read the red channel as shown above. The WebGPU shader uses the
unfilterable float view of the depth aspect so the same program
works on both core and compatibility devices.
On core WebGPU, a four-sample target keeps the closest sample at an edge.

**Volumes.** A `texture3d` parameter is a 3D texture: a block of width x height x depth texels that the module reads with `TSL.texture3D(p.noise, uvw)`, `uvw` running from 0 to 1 across it. It is how a surface gets noise, a density or a colour grade that varies in all three directions with no atlas of slices and no seams: marble or wood grain cut through a mesh, a cloud's density, a 3D colour lookup. Its C side is `CW_SURFACE_TEXTURE3D`, set with `cw_surface_set_texture` or `cw_surface_set_global_texture` from a three.c volume (r187's Data3DTexture):

```js
// shaders/marble.mjs: veins that run through the mesh, read from a tiling noise volume
export const name = 'marble';
export const params = { noise: { texture3d: true, wrap: 'repeat', filter: 'linear' }, scale: 'float' };
export function surface({ TSL, p, base, caster }) {
  if (caster) return {};
  const { texture3D, vec4, mix, sin, positionGeometry } = TSL;
  const n = texture3D(p.noise, positionGeometry.mul(p.scale)).r;          // 0..1 noise at this point of the mesh
  const vein = sin(positionGeometry.x.mul(8).add(n.mul(12))).mul(0.5).add(0.5);
  return { color: vec4(mix(base.color.rgb, base.color.rgb.mul(0.25), vein.pow(6)), 1) };
}
```

```c
static const cw_surface_param marble[] = { { "noise", CW_SURFACE_TEXTURE3D }, { "scale", CW_SURFACE_FLOAT, .value = { 0.7f } } };
cw_surface_register(&(cw_surface_desc){ .name = "marble", .params = marble, .param_count = 2 });
/* 32 x 32 x 32 RGBA8 texels, slice after slice (slice 0 first, each slice row 0 first) */
t3_texture *noise = t3_data3d_texture_new(32, 32, 32, texels, T3_RGBA_FORMAT, T3_UNSIGNED_BYTE_TYPE);
noise->mag_filter = noise->min_filter = T3_LINEAR;                    /* as the module declares it */
noise->wrap_s = noise->wrap_t = noise->wrap_r = T3_REPEAT;
cw_surface_set_global_texture("marble", "noise", noise);
```

A volume has no mipmaps and no sRGB decoding (three.js makes a Data3DTexture without either); write `noise->pixels` and bump `noise->version` to change it. A 2D texture given to a volume parameter, or a volume to a 2D one, is refused and logged. Texels may be 8-bit (`T3_UNSIGNED_BYTE_TYPE`), half float or 32-bit float. A 32-bit float texture of any kind filters only where the GPU can: on WebGPU that is the `float32-filterable` feature, which the engine asks for natively whenever the adapter has it (a cart uses its host's device, whatever the host asked for), and without it the texture is read nearest, as three.js r187 binds it (an unfilterable-float binding); on GL it is the driver's `OES_texture_float_linear`. Use half floats for a smooth float volume everywhere. `samples/volume_surface` colours a box from an 8 x 8 x 8 volume; its gate `volume-surface` (`tests/volume-surface.mjs`) holds it on GL and WebGPU to the same ramp computed without a texture, in 8-bit, half and 32-bit float and after the volume is rewritten, with a control that shifts the volume's slices.

**The C side** registers the same list once, at start, and then puts the surface on materials:

```c
#include "cartwheel/surface.h"

static const cw_surface_param dissolve[] = {
  { "amount", CW_SURFACE_FLOAT },
  { "edge", CW_SURFACE_COLOR, .value = { 6.0f, 1.6f, 0.2f, 0.06f } },   /* the default */
  { "scale", CW_SURFACE_FLOAT, .value = { 7.0f } },
};
cw_surface_register(&(cw_surface_desc){ .name = "dissolve", .params = dissolve, .param_count = 3,
                                        .node_type = "DissolveSurface3D" });
...
cw_surface_apply(material, "dissolve");                        /* or cw_surface_apply_tree(model_root, "dissolve") */
cw_surface_set_float(material, "dissolve", "amount", 0.4f);    /* any time: a memory write, sent with each draw */
```

Each parameter has its registered default, one value for every material of the surface (`cw_surface_set_global`: time, wind, a shared texture) and a value per material (`cw_surface_set`, `cw_surface_set_float`, `cw_surface_set_at` for one element of an array, `cw_surface_set_texture`), which wins; `cw_surface_unset` goes back. A texture can be replaced at any time, and its pixels changed in place: write `t->pixels`, then `t->version++`, and the next draw uploads it. A wrong name or width is refused and logged once.

With `node_type` the surface is also a **node type** whose properties are the parameters (floats, vectors, colours; a texture is a resource). Put one under a `MeshInstance3D` (or any `Node3D`) and that node's meshes draw with the surface on materials of their own, driven by the node's properties, so a scene file sets them and an AnimationPlayer keys them like any other property:

```
[node name="Orb" parent="." type="MeshInstance3D"]
primitive = SPHERE
metalness = 1
roughness = 0.1

[node name="Dissolve" parent="Orb" type="DissolveSurface3D"]
amount = 0.42
edge = color(6.0, 1.6, 0.2, 0.06)
```

A surface's name may not be one of the engine's own parts (cluster, clusteries, clusterns, csm, plain, hfog, gi, gibuf, giproj, givis, foliage, folalpha, rim, skinshade, meshdecal, velbuf, terrain and its quality parts, water, waterlow: `cw_shading_part_engine_owned`). One name is one program state and one hook, so a game's part of that name and the engine's replaced each other's shading without a word (two games' tree parts were named "foliage" when the engine gained its own). `cw_surface_register`, `cw_shading_part`, `cw_shading_part_everywhere`, `cw_shading_part_traits` and `cw_shading_part_batching` refuse such a name with an error naming the part and its engine module (gate `shading-names`, whose control registers a name the engine does not own), and `tools/programs.mjs` refuses a project module of that name when it regenerates a table.

Register surfaces in `cw_main`, before `cw_scene_app` returns, when a scene file uses their node types. Freeing the node gives the meshes their plain materials back. A matrix or an array parameter has no property: set it from code. While a surface node is on a mesh, change the mesh's look through the surface's parameters: the node holds a copy of the material made when it first saw it.

**The program table** names the module, and `tools/programs.mjs` does the rest: it finds the states the game draws with the surface in them and captures their programs like any others ([Program tables](#program-tables)).

```
# programs/mygame.txt
# extend: ../shaders/dissolve.mjs
# extend: ../shaders/rock.mjs
```

A surface's name is part of every state it draws (`standard+l0001+xcluster_csm_dissolve_gi`), which is why it is short: lower-case letters and digits, at most 10.

**A second example: triplanar rock with wind sway.** Two surfaces, since one decides the fragment and the other the vertices. The rock reads a tiling texture from three sides by world position, so a mesh needs no uv layout and the stone does not stretch on any face; moss patches come from an array:

```js
// shaders/rock.mjs
export const name = 'rock';
export const params = {
  amount: 'float', repeat: 'float', sharp: 'float',
  albedo: { texture: true, wrap: 'repeat', filter: 'linear', mipmaps: true, srgb: true },
  moss: { type: 'vec4', count: 4 },              // xyz: a patch's centre in the world, w: its radius
  mossTint: 'color',
};
export function surface({ TSL, p, base, caster }) {
  if (caster) return {};                         // nothing of it changes the shadow
  const { texture, vec4, float, mix, abs, pow, max, smoothstep, length, positionWorld, normalWorld } = TSL;
  const q = positionWorld.mul(p.repeat);
  const w0 = pow(abs(normalWorld), p.sharp), w = w0.div(w0.x.add(w0.y).add(w0.z));
  const stone = texture(p.albedo, q.zy).rgb.mul(w.x).add(texture(p.albedo, q.xz).rgb.mul(w.y)).add(texture(p.albedo, q.xy).rgb.mul(w.z));
  let cover = float(0);
  for (let i = 0; i < 4; i++) {
    const m = p.moss[i], r = max(m.w, 0.0001);   // (a radius of 0 is no patch; never smoothstep between equal edges)
    cover = max(cover, float(1).sub(smoothstep(r.mul(0.6), r, length(positionWorld.sub(m.xyz)))));
  }
  const rock = mix(base.color.rgb, base.color.rgb.mul(stone).mul(2.2), p.amount);
  return { color: vec4(mix(rock, p.mossTint.rgb, cover.mul(p.amount).mul(0.85)), 1),
           roughness: mix(base.roughness, float(1), cover.mul(p.amount)) };
}
```

```js
// shaders/sway.mjs: each vertex leans with a gust that travels over the world, more the higher it sits
export const name = 'sway';
export const params = { time: 'float', wind: 'vec3' };   // wind: lean in metres, gusts a second, share of the lean along z
export function surface({ TSL, p, base, toLocal, worldPosition }) {
  const { vec3, float, sin, positionGeometry } = TSL;
  const h = positionGeometry.y.add(0.5).clamp();         // 0 at the foot, 1 at the top of a unit-high mesh
  const phase = worldPosition.x.mul(0.9).add(worldPosition.z.mul(0.6));
  const push = sin(p.time.mul(p.wind.y).mul(6.2832).add(phase)).mul(p.wind.x).mul(h.mul(h));
  return { position: base.position.add(toLocal(vec3(push, float(0), push.mul(p.wind.z)))) };
}
```

```c
cw_surface_register(&(cw_surface_desc){ .name = "sway", .params = sway, .param_count = 2, .moves_vertices = true });
...
float t = (float)tick / 60.0f;
cw_surface_set_global("sway", "time", &t, 1);            /* once a frame, for every swaying material */
```

Things to know when a surface moves vertices:

- Say so (`moves_vertices = true`). The shadow caster and the depth prepass run the same `position`, so shadows and early depth follow the motion. A mesh decal cannot be clipped from such a mesh (the CPU does not see the moved surface); a screen decal still lands on it.
- `base.position` is in the mesh's own space, where a displacement is scaled and turned with the mesh: a reed scaled to 9 cm across would lean 9 % of what you asked. Write the displacement in world metres and pass it through `toLocal()`. Meshes the renderer draws as instances are placed after `position`, so there `toLocal` returns the vector as it is; `instanced` says which program is being made. An `InstancedMesh` of your own that is itself rotated or scaled needs its own conversion.
- Use `positionGeometry` (the mesh's own, unmoved vertex) for things that must not depend on how the mesh is drawn, such as the height along a reed, and `worldPosition` for a field that spans meshes, such as the gust.
- Bounds are the unmoved mesh's. Keep displacements small against the mesh, or grow its bounding sphere, or culling will drop it at the screen's edge.

**What composes, and what it costs.** A surface is a shading part ([shading.h](header:shading.h)) with the trait `CW_PART_SURFACE`, joined by name with the engine's own parts on the same material: `xcluster_csm_dissolve_gi` is the clustered lamps, the cascades, the surface and the probes in one program. A material takes up to 8 parts and the name up to 63 characters; a material that would pass either keeps what it had and the log says which parts it could not take. One program is captured per combination the game really draws, per backend, not per combination that could exist. The sample is close to a worst case, since its gate walks every lighting mode: three surfaces on forward and clustered lighting, with and without cascades and probes, on every preset, with screen-space reflections, come to 99 states, 70 of them with a surface in their name (half of those are the small shadow caster programs). That is 2.2 MB of generated C for GL and WebGPU together against 0.85 MB for the same room with plain materials, and 264 KB more in the cart (3.11 MB against 2.85 MB): under 4 KB a state. A game that stays on one lighting mode draws a fraction of that: per surface and material kind, a lit program and a caster program for each preset family it runs on. Per frame a surface costs its own shader work and one hook call a draw. On a Radeon 890M at 1920 x 1080 the sample's frame takes 1.4 to 2.4 ms of GPU time on GL and 1.2 to 2.3 ms on WebGPU from Very Low to Ultra, and the three surfaces add between nothing and 0.14 ms to it against the same room with plain materials (medians of four interleaved rounds: +0.07, +0.03, +0.14, 0.00, -0.14 ms on GL and +0.04, +0.04, -0.03, +0.06, +0.10 ms on WebGPU, Very Low to Ultra; a round varies by about 0.2 ms; `tests/custom-surface-perf.mjs` prints the table with the load and the GPU clock). A Vega 8 is about a quarter of an 890M: expect under 0.6 ms there. What you write in `surface()` is what you pay for: the triplanar rock is three texture reads a pixel, the dissolve eight hashes.

Meshes that share geometry and a material with a surface are drawn as one instanced draw when every part on the material allows it. A surface does. The clustered lamps' and cascades' parts do when `LightingSettings.batching` is on, and the gi part (a scene with a reflection probe or a probe grid) never does, since each mesh picks its own probes: in such a scene every mesh is a draw of its own, with or without a surface. `custom_surface_field` (the same program on a scene with no probes) draws two hundred reeds with the sway surface as one instanced draw, as it draws two hundred plain ones. Their shadow casters are still drawn one by one: three.c does not batch casters yet.

Limits, said plainly: a surface is for the lit mesh materials (Standard, Physical, Lambert, Phong); a mesh decal on a surface that cuts holes is drawn over the holes too; the G-buffer of screen-space reflections and bounce light keeps a surface's vertices, cut-outs, normal and roughness; lightmap-baked meshes (`gi_mode = STATIC`) take their own copy of the material and are not a place for an animated surface. The older way of writing a part by hand (an `apply()` module and a fill hook through `cw_shading_part`, which the engine's own parts use) still works and still composes with the clustered lamps and the cascades; give it `cw_shading_part_traits(name, CW_PART_SURFACE)` for the probes, the G-buffer and decals to take it too.

`samples/custom_surface` is all of this in one room: the dissolving chrome orb, the triplanar slab with its sticker, forty swaying reeds, eight clustered lamps, a sun with three cascades, a reflection probe and a probe grid. Its gates: `custom-surface` (the same picture and state on every host, GL and WebGPU) and `custom-surface-lighting` (`tests/custom-surface.mjs`: plain materials against surfaces pixel for pixel on five lighting setups, one with an IES lamp, the effects, the G-buffer, the draw counts, each with a control that must fail).

## Visibility: culling, LOD and impostors

Without a VisibilityManager, three.c's per-object frustum test is all there is. Add one ([visibility.h](header:visibility.h)) and the "visibility" pass culls, picks LODs and bakes impostors before the scene draws; culled meshes are hidden for the frame and restored in PRESENT (and after each view of a split screen, so one player's culling never hides meshes from the next view's shadows, GI or culling), so game code never sees the flags change.

- **Frustum culling** walks a BVH over `static` meshes four boxes at a time, plus a flat SIMD pass over moving ones. Shadow casters outside the view are swept along the light so their shadows stay.
- **Occlusion culling** queries each candidate's bounding box against the depth the scene just drew and uses the answer a frame later. Boxes are inflated by the camera's motion over that latency, and new or late objects count as visible, so nothing pops in. The guard behind that is conservative: while the camera is moving and within a few steps of a drawn static box, no queries are issued at all, so a fast camera skimming past props gets frustum, distance and portal culling only (see `occlusion_guard` in visibility.h).
- **Portals**: Room3D boxes joined by Portal3D openings; from inside a room you see other rooms only through portals, each narrowing the view. A disabled portal is a shut door.
- **LOD** picks the coarsest level whose simplification error stays under `lod_error_px` on screen: cwpack LOD chains for meshes and glTF, built-in tessellations for spheres and cylinders. `visibility_range` hides a mesh beyond a distance.
  The manager uses the projection matrix and render target height for each view. Perspective cameras measure the nearest depth of the bounding sphere along the camera’s forward axis. Near the screen edges, changes in depth move a silhouette farther across the image. The manager accounts for this magnification when selecting a level. Orthographic cameras use pixels per world unit, so moving a board camera straight back keeps its detail. Change `Camera3D.size` to zoom.
- **Custom geometry hierarchies** can use the same calculation as the visibility manager and glTF. Compute `t3_lod_lens(camera, viewport_height)` once per view, then call `t3_lod_pixels(&lens, delta, radius, distance)` with the world-space vector from the eye to the sphere centre, its radius and the length of that vector. Multiply the result by the world-space simplification error. Keep level zero if the scale is infinite, which happens when the sphere reaches the eye in perspective. For three.c LOD objects, [set an error table](https://github.com/monteslu/three.c/blob/v0.187.78/docs/meshlets.md#pick-a-level-by-projected-error) in local units.
- **Inspect the selection** with [cw_visibility_get_stats](api:cw_visibility_get_stats). The read-only `VisibilityManager.lod_peak_px` and the stats field of the same name report the largest estimated simplification error among the selected camera levels. The stats identify `lod_peak_mesh`, `lod_peak_chunk` (−1 for an unchunked mesh) and `lod_peak_level`. A zero peak has no mesh. For glTF the level belongs to the primitive with the largest error. Compare the estimate with `lod_error_px` multiplied by the mesh and quality biases. Impostors and shadow levels are separate. Use [`maxLodPop`](playtesting.md#measure-lod-popping) to measure visible color and silhouette changes for each mesh at the switch. To check actual silhouette movement, run `node tests/procedural-lod.mjs --gpu both` on a graphics test host.
- **Procedural LOD**: geometry built in code gets a LOD of its own with [cw_mesh3d_set_procedural_lod](api:cw_mesh3d_set_procedural_lod). The mesh is cut into spatial chunks (about 8192 triangles each by default), each drawn as a mesh of its own in the source's material, flags, layers and transform; level 0 of a chunk is the mesh's own triangles there, in their order, with their vertices bit for bit, and each coarser level is meshoptimizer's simplification of the one before to a quarter of its triangles with every vertex on the chunk's open edges locked, so chunks at different levels meet without cracks. The manager keeps a record a chunk: each is frustum culled, occlusion queried and given the coarsest level whose error (the simplifier's, summed over the levels it went through) is within `lod_error_px` at its distance. A long wall whose near end is beside the camera draws its far end coarse, and its pieces round a bend are culled on their own (PostProcess `occlusion_cull` tests each chunk too). Without a VisibilityManager every chunk draws level 0. `normal_weight` and `color_weight` keep a level's normals and vertex colours closer (baked light in vertex colours), for less reduction.
- **Protect a silhouette** by setting `vertex_locks` on `cw_procedural_lod_desc`. Supply one byte per source position and set `vertex_lock_count` to that vertex count. Each nonzero byte pins the corresponding vertex in every chunk that uses it. A count mismatch leaves the existing geometry intact. The build finishes before returning, so the game can free the mask immediately.
  The [canyon sample](repo:samples/procedural_lod/main.c) pins two rows of faces along the top and bottom of each wall. The outer edge alone can still expose gaps when the camera looks almost parallel to the wall. Keep the mask narrow so the rest of the mesh can simplify.
- **Check the result** with `node tests/procedural-lod.mjs --gpu both`. A walk and an elevated pass compare simplified silhouettes against full geometry at budgets of 1 and 3 pixels. Repeatable changes must stay within the rounded-up budget plus one pixel for rasterization. Underreporting the error by a factor of 20 must fail. Orthographic tests check that moving the camera along its axis preserves detail and zooming out reduces it.
- **Shadow LOD**: by default (`shadow_lod` CAMERA) a shadow map draws each mesh at the level the manager picked for the camera, so a coarse far chunk casts a coarse shadow, onto near rock too. `shadow_lod` FULL draws every caster at level 0 in the shadow maps whatever the camera drew (three.c's `t3_mesh_set_shadow_geometry`: the shadow maps, three.c's own and the engine's cascades, spot and omni tiles and fog shadows, draw a geometry of the mesh's own; the camera's passes and the depth prepass draw the camera's level): the camera's `lod_error_px` can then grow without the shadows changing. A held map (drawn once) costs nothing more for it; a map drawn every frame draws the whole mesh again each frame. LIGHT picks each caster's level for the light: the coarsest whose error is within `shadow_lod_texels` texels of the shadow map where it lies (a single map's texel, a cascade's at its view depth, an omni or spot map's at its distance) and within what the map's depth compare forgives (bias over the map's depth range, plus normal_bias). Mind that a surface lit at a grazing angle is shaded by its own relief: a coarser caster covers small sunlit bumps (or lets light through between them), so LIGHT suits casters that shade other surfaces (props, trees, buildings on a ground) better than a wall that shades itself; there FULL keeps the picture. A receiver the camera draws coarser than its caster may also be shaded by its finer self where it lies inside it by more than that forgiveness, at most `lod_error_px` on screen. glTF scenes keep their camera level. Stat `shadow_lod_counts`. Held maps keep the levels they were drawn with: a frame with `cull_held_casters` culling under the hold gives no levels, and the frame that draws the map gives them first. With `lod` off every mesh draws level 0 again (a mesh the manager had left coarser is set back). `tests/shadow-lod.mjs` (samples/procedural_lod): the sun's map drawn every frame up to a tick and held after, the manager's `lod` turned off the frame after, so the frames then differ from the reference (lod off throughout) only where the held map does; with `lod_error_px` 8 and FULL every frame is the reference's byte for byte on GL and WebGPU, also with `cull_held_casters`; the control (CAMERA) must differ; LIGHT is checked for coarser levels in use and its difference reported.
- **Casters under a held shadow map**: a game that holds its sun's map ([t3_renderer_set_shadow_hold](api:t3_renderer_set_shadow_hold), from a pass of its own in the SHADOW phase before the visibility pass, order under 2000) draws no map while it is held, so `cull_held_casters` lets the manager cull shadow casters as any mesh then: no sweep along the light, occlusion queries and portals too. It holds only while the maps hold the whole scene and every shadow light is as it was the frame before (the same lights, maps of the same size: a held map of a new size is drawn again; never under a cascaded sun). A frame that may draw the maps keeps every caster, whatever `shadow_distance` says, since that map is the one the game will hold. If the hold is dropped after the cull (a pass after the visibility pass), the casters are shown again before the first depth prepass or scene pass (`held_unculled`). `tests/vis-held-casters.mjs` walks the same canyon with every frame captured: culled casters (thousands over the walk) and every frame the picture of no VisibilityManager at all, with the hold dropped for a frame and with the map resized in play; its controls (the hold dropped without showing the casters again, the resize not seen) must differ.
- **Impostors**: past `impostor_distance` a mesh draws as an octahedral impostor (64 views baked into an atlas on first use, shared by identical instances), crossfaded over `impostor_fade` metres. GL and WebGPU bake the same atlas (1024 x 1024 albedo with coverage, and normals, with mip levels down to 64 x 64) and draw the same impostors, lit at draw time by the scene's directional, ambient and hemisphere lights; a mesh that is fading out draws after the impostors on both, so the impostors behind it never show through.

Costs per frame: the BVH walk, one pass over moving meshes and one over visible ones, one query draw per queried mesh, one instanced draw per impostor atlas; the first use of an atlas renders the mesh 128 times (64 views, albedo and normals). Measured on the Radeon 890M (`samples/vis_impostor`, 1920 x 1080, 49 trees as impostors; `CW_TEST_IMPOSTOR_BAKE_MS=1` logs each bake, `CW_GPU_TIMERS=1` gives `vimp.ms_impostors`): a bake takes about 1 ms on GL and 2 to 3 ms on WebGPU, and the first bake of a run, which also builds its programs, 2.5 ms and 9 to 12 ms; a Vega 8 should expect three to four times that, once per atlas. Drawing the 49 impostors costs 0.16 ms (Low) to 0.37 ms (Ultra) of GPU time on GL and 0.11 to 0.21 ms on WebGPU. Impostors pay off for meshes that cost more than that to draw: dense foliage, many materials, many instances far away. The low-poly trees of that sample are cheaper as meshes (the scene pass saves 0.07 to 0.17 ms), so measure before turning them on for simple props.

`samples/vis_city` is about 4500 meshes (buildings, lamps with visibility ranges, LOD'd trees with impostors, houses with portal doorways) walked by a camera; its `check` mode renders a second, unculled copy of the city and counts pixels that differ, so a cull that pops fails the gate. `samples/vis_impostor` sweeps the impostor distance across a grove and measures the largest frame-to-frame change. The showcase also uses three.c's own `LOD` objects directly for its terrain chunks (`samples/showcase/world.c`).

### Occlusion from the last frames' depth: occlusion_cull

`PostProcess.occlusion_cull` culls by what the picture itself hid, with no VisibilityManager and for every object three.c culls by its sphere (MeshInstance3D nodes and a game's own three.c meshes alike). After the scene draws, two small passes reduce its depth to a 160 x 90 grid of the farthest depth over each 12 x 12 pixels (at 1080p), which is read back a frame or two later; the view's camera then leaves out an object whose bounding sphere lies wholly behind that grid where it falls on the older picture. What moved since is allowed for: the test projects with the grid's own camera, so turning changes nothing, and a sphere that was not wholly inside that view is drawn; the eye's travel widens each sphere's rectangle by how far the nearest depth in it could have swept over what is behind; past 4 m of travel, or with a grid more than 6 frames old, nothing is culled. A plain mesh whose sphere is not hidden is tested again by its world box (its geometry's box through its world matrix): a large low mesh, a district's ground or a block of low buildings, has a sphere reaching far above it into texels that hold only sky, where its box falls wholly behind the walls in front of it. Shadows, probes and every other camera draw as before.

The picture does not change: `tests/occlusion-cull.mjs` walks `vis_city` (its VisibilityManager off) through its fast street run and into a house with every frame captured, and every frame with occlusion is the frame without it, while the last frame leaves about 1,200 of 1,380 tested meshes out; its control culls too much and must differ. The grid costs about 0.035 ms on an RX 7600M XT at 1080p. It pays where tall things hide much of the scene (a city street: the far blocks behind the street walls); in open country it finds little to cull. WebGPU only: on GL the read back would stall the frame (a synchronous `glReadPixels`), so GL draws as before, the same picture at its old cost.

### WebGPU meshlet culling

Set `meshlet_culling` on PostProcess or `cw_pipeline_settings(p)` to try
three.c's ordered meshlets. The default is off. This option changes how
WebGPU groups triangles for indirect draws on eligible static, full-range
meshes. It preserves draw order. Partial ranges use the existing fixed
tiles and GL keeps its ordinary draws.

Check `render.meshlets_tested` alongside `render.triangle_cull_draws`.
A zero count can mean the view falls below the triangle threshold. Compare
identical camera walks with the setting off and on, including p95 and p99.
Smaller clusters can reject more geometry early but need more workgroups.

For a static canyon or city, enable `meshlet_occlusion` with both
`meshlet_culling` and `occlusion_cull` on PostProcess. The WebGPU pass
checks individual clusters of a partly visible mesh against a pyramid of
farthest depths from the view's previous grid. Holes and sky keep the
geometry behind them. The renderer queues an asynchronous read as soon as
it finishes the grid and skips the read if all slots are busy. Camera travel
expands each cluster's test according to nearby depth. Clear or disable
occlusion if large moving objects can uncover hidden surfaces before
the depth grid updates. GL and split-screen views skip this test.

Check `render.meshlets_hiz` for the number of clusters submitted with
depth data. This is a coverage count. To measure actual triangle savings,
compare
[`cw capture --culling`](playtesting.md#measure-triangle-rejection) results
on native WebGPU with the switch off and on. The capture uses the blocking
`pipeline_test triangle_cull_stats` diagnostic. A full draw
table can leave no space for depth levels. In that case regular meshlet
culling still runs.

For an isolated test on a graphics host, build `procedural_lod` and run
the command twice with `PL_MESHLETS` set to 0 and 1. The render threshold
override allows this sample's 512,004 triangles to exercise culling.

```sh
PL_CHUNKS=0 PL_MESHLETS=1 T3_TRIANGLE_CULL_RENDER=0 \
  node tools/perf-frame.mjs --hosts native --apps procedural_lod --gpus webgpu --window 300 --end 420
```

Run `node tests/gate.mjs meshlet-occlusion --gpu both` for a stationary
and moving camera. The sample uses `PL_CHUNKS=0 PL_MESHLETS=1`. With
`PL_HIZ=0` it tests object bounds only and with `PL_HIZ=1` it adds meshlet
depth tests. Both modes set a threshold of 2,048 triangles per draw.
Use `node tests/meshlet-occlusion.mjs --cart --gpu webgpu` to repeat the
comparison through romdev.

### The view's culling tests on a worker: cull_ahead

The scene render's walk tests each object it reaches against the view's frustum and the occlusion depth above, and the blocks of instances an InstancedMesh draws against that depth; in a city that is thousands of tests a frame on the main thread. Those tests depend only on the objects' bounding spheres, the camera and the depth, all known once the frame's simulation is done, so the engine makes them on the job pool while the main thread draws the shadow maps: the `cull_ahead` pass (SHADOW phase, right after `occlusion_apply`) has three.c take the view camera's frustum and the occlusion depth (`t3_renderer_cull_ahead`), and a worker walks the flattened scene as the render will, listing what it reaches, then tests the list in parts on the pool. The scene render then reads each answer in place of making the test. An answer is kept with the sphere values and the object's world version it was made from and read only when both are still those, so an object moved meanwhile (by a pass, a script) is tested by the render as before; a new frustum or occlusion depth, a change of the scene graph or of any bounds drops every answer. Every answer is the same arithmetic on the same values as the render's own test, so the same objects and instances are drawn and the picture is the same to the bit; nothing is a frame late, since the tests are this frame's. A render that comes before the worker is done stops it and waits at most 50 us for it to leave (its answers so far are read, the render makes the rest of the tests); a run whose thread does not get the CPU in that time is left to end on its own, read by nothing, and joined before the post chain (`cull_ahead_end`). After 4 runs in a row the render went on without, none is started for 120 frames, then one is tried again, so a machine too loaded to give the run a thread does not pay for runs it cannot use. It runs where an occlusion depth is applied (WebGPU's `occlusion_cull`): the frustum tests alone cost too little to pay for a worker (`CW_TEST_CULL_AHEAD=2` makes them ahead too). It needs a worker thread (`cw_jobs_thread_count() > 1`) and one view (split screen makes the tests in the render). `CW_TEST_CULL_AHEAD=0` turns it off (the reference); the debug fields `render.cull_ahead.*` say how many answers the last run made and the render read, whether it ran to its end and how long it took, runs stopped early, and rests. `tests/cull-ahead.mjs` holds the frames of `vis_city` byte for byte with it on and off; three.c's `test_cull_ahead` renders twelve frames of moving boxes and fleets of instances both ways, the run racing a depth render or stopped part way, with the same pictures and counts.

The froxel binning of the clustered lights (above) also runs on the pool while the shadow maps draw; its grid is now taken by the first draw that reads it rather than at the end of the lights pass, so the main thread goes on to the scene's lists instead of waiting for the binning's last slices.

### Triangles culled before they are drawn (WebGPU)

On WebGPU, three.c tests the triangles of every large plain mesh in the scene render (2,048 or more in its draw range or group) in a compute pass before the render's pass: a triangle outside the view's clip volume, facing away under its material's side, or covering no sample of the pass (the pixel centre, or the four of a multisampled scene) is left out, each test with a margin for rounding, and the colour pass and the depth prepass draw the rest from that list. Nothing to set up and no picture change: only triangles the rasteriser would have thrown away are left out, in their order. It pays where the GPU's driver does not cull triangles in its vertex stage (RADV on RDNA3 GPUs, a Steam Machine's among them): a city's buildings seen from a street, a canyon's walls. The pass is a cost of its own (the compute, its job table, the indirect draws), so a render culls only when its large meshes hold about half a million triangles in all (524,288): a city does, a canyon of a few hundred thousand does not, and draws as before. `pipeline_test triangle_cull 0` turns it off on a running cart for an A/B, and `pipeline_test triangle_cull 2048` culls every render whatever its size; `render.triangle_cull_draws` counts the draws it made. GL draws as before.

### Thousands of different props: static batches

Automatic instancing merges meshes that share a geometry. A level dressed with thousands of props that are all different (rocks, crates, rubble, fence posts, market stalls) still pays one draw call a prop in the scene pass and one more in every shadow cascade that holds it, and draw calls are what a weak GPU's driver and a WebGPU host run out of first. `batch = true` on a `MeshInstance3D` ([static_batch.h](header:static_batch.h)) puts the mesh into its tree's static batches instead:

```
[node name="Boulder17" parent="Props" type="MeshInstance3D"]
mesh = res(0x51fb660a18596cee)
batch = true
```

Every batched mesh that shares a material (and its shadow flags) lives in one three.js r187 BatchedMesh, whatever its geometry, and the props in view that follow each other in the batch's buffer are one draw. Props join in tree order, so props that are neighbours in the scene are neighbours in the buffer and a view draws a few long runs (a hidden prop in the middle of a run splits it in two; a few props that are merely out of view are drawn and clipped instead, which costs less than another draw call). Each prop is still frustum culled on its own, against the camera and against each shadow pass's light, and hiding or freeing a node takes its prop out. Primitives, mesh resources, glTF scenes (each mesh of the file, by its material) and procedural meshes all batch.

A batched mesh is no longer a draw of its own, so it gives up level of detail, occlusion culling, impostors and `visibility_range` (it draws its full mesh whenever it is in view) and a lightmap of its own; transparent materials stay out (they are sorted one by one). It may move: its matrix is written to the batch's texture when its world transform changes, a frame late, at the cost of uploading that texture, so it is for props that stay put. A batch holds a copy of each prop's vertices and 64 bytes a prop. `cw_static_batch_get_stats` reports batches, meshes, and the draws and props of the last pass.

Measured on a Radeon 890M at 1920 x 1080, High, with `samples/static_batch` (5,000 boulders and crates, each a geometry of its own, three materials, a cascaded sun; about 3,200 of them in view), the release cart, three interleaved rounds of 110 frames each way on a busy machine (load 36): the scene pass goes from about 3,200 draws to 4. On WebGPU a frame's CPU time falls from 57 ms to 14 ms and its GPU time from 3.7 ms to 2.1 ms; on GL from 37 ms to 14 ms of CPU and 2.8 ms to 2.5 ms of GPU. What is left of the CPU time is the 5,000 nodes themselves, not their draws. With the engine's shading parts on the material (`static_batch_lit`: clustered lighting with sixteen omni lights, the cascaded sun and a probe grid) the batches form the same way: 3,200 draws to 4, CPU 52 ms to 11 ms on WebGPU and 48 ms to 13 ms on GL, GPU time unchanged. A Vega 8 class GPU gains the same way: its limit here is draw calls, not triangles. The gates are `static-batch` and `static-batch-lit`.

## Render layers and a first person weapon

Every `Node3D` has `layers`: a bit mask, bit n = layer n, 1 by default, -1 for every layer (lights are on every layer: a camera's layers pick what it draws, never what is lit). Setting it applies to the node and everything under it, including nodes added later, unless they set their own. A `Camera3D` draws the layers in its `cull_layers` (1 by default).

A first person weapon needs two things a plain camera cannot give: its own field of view (at 90 degrees a gun held with the world's lens stretches into the screen's corner) and no clipping into walls. Put the weapon on layer 2 and give the camera `viewmodel_layers = 2` and a `viewmodel_fov` (50 to 60 reads well):

```c
cw_node_set(gun, "layers", cw_val_int(2));
cw_node_set(camera, "viewmodel_layers", cw_val_int(2));
cw_node_set(camera, "viewmodel_fov", cw_val_float(52));
```

After the scene, the `viewmodel` pass draws those layers with a second camera at the same pose and the viewmodel lens, over the same colour and depth. It draws in the near end of the depth range, so the weapon always lands in front of the world and sorts against itself, while the scene's depth stays right everywhere else for the passes that read it (ambient occlusion, decals, particles). The weapon is lit by the scene's lights and shadows, and costs one more scene submission of the few objects on those layers (a split screen pays it once per view). The pass runs on GL and on WebGPU. The background is not redrawn. With the next three.c (v0.186.22 does not have it yet), MSAA on WebGPU leaves the scene pass's samples unresolved and the viewmodel pass resolves the colour once at its end (each render pass would resolve its own), which saves a full-screen resolve: about 0.5 ms a frame at 1920 x 1080 on a Radeon 890M, one view or four, the picture the same to the bit (`tests/split-gpu-share.mjs`).

In a split screen, give each player's weapon a layer of its own and each player's camera that layer as its `viewmodel_layers` (player 1's gun on layer 4 and camera 1's `viewmodel_layers` 16, player 2's on layer 5 and 32, and so on): each view draws its own weapon, and the frame stays in one pass (the `viewmodel` pass runs per view inside its rectangle). A view hook that hides the other weapons works too, but draws the frame view by view.

## Many copies of one mesh: MultiMeshInstance3D

A [MultiMeshInstance3D](node:MultiMeshInstance3D) draws many instances of one mesh from a buffer the game fills: a forest, a field of rocks, a stadium of seats, a swarm. It is one node where the alternative is one [MeshInstance3D](node:MeshInstance3D) per copy, each with a node, a three.c object and a transform to update. The module is `cartwheel/multimesh.h` ([reference](header:multimesh.h)).

```text
[node name="Field" parent="." type="MultiMeshInstance3D"]
chunk_size = 24
cast_shadow = true
use_colors = true

[node name="Stamp" parent="Field" type="MeshInstance3D"]
position = vec3(0, 0.6, 0)
size = vec3(0.5, 1.2, 0.5)
```

The mesh is a node: `source` names it, or it is the first MeshInstance3D child. Every mesh under the source is drawn per instance with its own material, so a primitive, a mesh resource and a glTF scene of several meshes all work, and the source's own transform applies to every instance. The source itself is hidden. The buffer is filled from C:

@include samples/multimesh/main.c#fill

[cw_multimesh_set_transform](api:cw_multimesh_set_transform), [cw_multimesh_set_color](api:cw_multimesh_set_color) and [cw_multimesh_set_custom](api:cw_multimesh_set_custom) write one instance; [cw_multimesh_transforms](api:cw_multimesh_transforms) is the array to write in a loop, followed by [cw_multimesh_touch](api:cw_multimesh_touch). `fill = GRID` with `fill_count` and `fill_spacing` fills a grid from the scene file alone.

How it compares with what was already there. The engine already merges identical MeshInstance3D nodes into instanced draws by itself, and [TerrainScatter3D](node:TerrainScatter3D) generates ground cover from a density rule. Use automatic instancing when the copies are real nodes you move and query one by one, up to a few thousand; TerrainScatter3D when a rule places them on terrain; MultiMeshInstance3D when your code owns the list and it is long.

**Culling.** The instances are sorted into cubic cells of `chunk_size` metres. Each cell is one draw per mesh with its own bounds, culled against the camera and against every shadow light's view, so cells out of sight cost nothing but their test. `visible_instances`, `chunks` and `visible_chunks` report what the main camera saw last frame ([cw_multimesh_get_stats](api:cw_multimesh_get_stats) has the draws and the last rebuild time too). Small cells cull tightly and cost more draws; 16 to 32 m suits things seen from eye height. `chunk_size = 0` is one draw for everything, for a swarm that moves every tick and is all on screen: its buffer is rewritten in place with no sort:

@include samples/multimesh/main.c#swarm

**Lighting.** Instances are ordinary instanced meshes: lit by the scene's lights in forward and clustered mode, casting and receiving shadows from single maps, the atlas and cascades, and taking reflection probes and the probe grid like any moving mesh. They are not lightmapped. `use_colors` multiplies each instance's colour into the material's. Custom data is four floats an instance for game code; no built-in material reads it.

**Cost.** 100000 instances of a box (12 triangles each), about 56000 of them in view, under a shadowed sun at 1920 x 1080, on the 890M (Ryzen AI 9 HX 370) through romdev, High preset; milliseconds a frame the field adds over the same scene without it. The machine was shared while measuring (load average 25 to 35, other GPU work running), so read these to about 0.2 ms:

| | GL | WebGPU |
|---|---|---|
| GPU, 24 m cells (196 cells, 104 in view, casting shadows) | +0.7 | +1.0 |
| GPU, the same without casting shadows | +0.3 | (not measured cleanly) |
| GPU, one draw for all 100000 (`chunk_size = 0`: nothing culled) | +1.2 | +2.0 |
| CPU in the cart, 24 m cells | +0.2 | +0.7 |

A buffer that does not change costs no CPU beyond one sphere test per cell and the draws. Changing it rebuilds the cells at the next render: a sort and a copy of every instance, 36 to 55 ms for 20000 and about 96 ms for 100000 in a development cart on that machine (a one-off; do it at load, or keep what changes every tick in a `chunk_size = 0` node, whose rewrite in place is a copy with no sort: the 400-instance swarm costs under 0.05 ms a tick). The quality presets do not change a MultiMesh: thin a field yourself with `cw_quality_count` and `visible_instance_count` (instances are drawn in buffer order, so the first N of a shuffled buffer is an even thinning). On a Vega 8 (about a third of the 890M) expect about 3 ms of GPU for this field with shadows; fewer, larger cells trade culling for draws there.

`samples/multimesh` has a 20000-instance field panned by the camera, a grid filled by the scene file and a 400-instance swarm rewritten every tick. The gate `multimesh` holds that every instance is drawn from one build, that the pan changes what is in view and never shows all or none of the field, and that the swarm stays one draw; its control sets `visible_instance_count = 0` and fails. `unit-multimesh` covers the buffer, the cells and their bounds, what rebuilds when, the cells a camera sees and the scene-file round trip.

## Rendering to a texture: SubViewport

A [SubViewport](node:SubViewport) renders a picture into a texture, and that texture goes wherever a texture goes: on a mesh in the world, on a sprite, in a UI panel. It is how a security monitor, a rear-view mirror, a minimap, a portal's far side, a character portrait in a menu and a 3D model turning inside a UI panel are made. The module is `cartwheel/subviewport.h` ([reference](header:subviewport.h)).

A SubViewport renders one of two things.

**A camera of this world.** Set `camera` to a Camera3D of the same scene (one with `current = false`, so it is not the screen's camera). The whole pipeline draws the view: lights and shadows, sky, fog, particles, decals, the post chain and tone mapping, without the 2D canvas and the HUD.

```text
[node name="SecurityCam" parent="Level" type="Camera3D"]
position = vec3(0, 7, 0.3)
rotation = vec3(-1.5708, 0, 0)
current = false

[node name="Monitor" parent="." type="SubViewport"]
size = vec2(512, 288)
camera = "../Level/SecurityCam"

[node name="Screen" parent="Level" type="MeshInstance3D"]
size = vec3(2.4, 1.35, 0.06)
color = color(0, 0, 0, 1)
viewport_texture = "viewport://Monitor"
```

**A world of its own.** Set `scene` to a .cwscene asset. It is instanced into a tree the SubViewport owns, with its own cameras, lights, [WorldEnvironment](node:WorldEnvironment), [PostProcess](node:PostProcess) and 2D canvas. Nothing in it shows in the main picture and no light crosses, so a portrait is lit the way the portrait scene says wherever the player stands. A scene of 2D nodes makes it an off-screen 2D canvas. The world ticks with the main tree; game code reaches into it through the viewport, because node paths do not cross between the two trees:

@include samples/subviewport/main.c#own_world

Showing the texture:

| Where | How |
|---|---|
| a 2D node or a UI control, in a scene file | any `texture` property takes `"viewport://Name"` ([Sprite2D](node:Sprite2D), [TextureRect](node:TextureRect), [NinePatchRect](node:NinePatchRect), Polygon2D ...). Name is the SubViewport's `texture_name`, or its node name |
| a mesh, in a scene file | [MeshInstance3D](node:MeshInstance3D) `viewport_texture`. `viewport_slot = EMISSIVE` (the default) makes a screen that glows by itself: give the mesh a black `color`, and `emissive` tints or dims it. `COLOR` makes it the surface colour, lit and shadowed like paint |
| 2D and UI, from C | [cw_subviewport_texture](api:cw_subviewport_texture) is a `cw_texture` |
| any three.c material, from C | [cw_subviewport_t3_texture](api:cw_subviewport_t3_texture), with `t3_material_set_texture` |

`update_mode` says when it renders: `ALWAYS`, `WHEN_VISIBLE` (only in frames after something showed the texture: a 2D node or control drew it, or a mesh wearing it was inside a camera's view), `ONCE` (one render, then the picture holds; [cw_subviewport_request_update](api:cw_subviewport_request_update) asks for another) and `DISABLED`. `update_every = 2` renders every other frame. A monitor nobody is looking at should be `WHEN_VISIBLE`; a portrait that does not move should be `ONCE`.

Timing: a world of its own is rendered just before the frame that shows it. A camera of this world is rendered right after the frame's own picture and reuses that frame's shadow maps, light clusters and probe captures, the way a splitscreen view does, so its texture is one frame behind. That is invisible on a monitor or a minimap; a portal seen while the player's camera turns fast trails by that frame. The main picture is exactly what it would be without the SubViewport, apart from the surfaces showing the texture.

Things to know:

- The texture holds display colours (tone mapped, sRGB). On a mesh it is decoded and goes through the main picture's tone curve again, as a photograph of a screen does. So a camera view shown on a mesh is close to the world it shows but not identical in contrast: fine for a monitor, visible on a portal that should match the world beyond it seamlessly.
- A camera view runs every pass again at the viewport's size. Passes that keep one set of targets per tree for the view size (water reflections and refractions) re-allocate each frame when a camera view and the screen both draw them at different sizes: keep water out of a camera view's sight, or put the water scene in a world of its own.
- Volumetric fog keeps a grid for up to three camera views besides the screen's (fewer in splitscreen); a view past that is drawn without it. TAA never runs in a SubViewport.
- A mesh that wears a viewport's texture and is seen by that viewport's own camera shows the previous frame's picture: a monitor inside a monitor, which is what a real one does.
- A world of its own draws with the app's program table like everything else: run `tools/programs.mjs` after adding one, as after any new material.

`samples/subviewport` has all of it in one scene: a monitor showing a camera that looks straight down, a still photo taken once, a 2D canvas as the colour of a sign the sun lights, a portrait from a world of its own in a UI panel and as a sprite, and a `WHEN_VISIBLE` panel that starts behind the camera. The gate `subviewport` holds the pictures across hosts and GL against WebGPU and checks each mode's render count; its control stops the monitor and fails. `unit-subviewport` covers names, modes, sizes, worlds, camera views (the frame's own camera, output and history are untouched) and the scene-file round trip.

Cost. A camera view costs about what the screen's own 3D picture costs at the same pixel count, without the shadow maps (they are the frame's), and scales with its size; a world of its own costs its own content. Measured on the 890M (Ryzen AI 9 HX 370) through romdev, `samples/subviewport` at 1920 x 1080 (a light scene: three shapes, one shadowed sun, HDR and tone mapping), GPU milliseconds a frame added by one `ALWAYS` camera view, GL / WebGPU. The machine was shared while measuring (load average 40 to 50, other GPU work running), so read the figures to about 0.1 ms:

| Effects preset | whole frame without the view | + a 512 x 288 view | + a 1920 x 1080 view |
|---|---|---|---|
| Very Low (renders every third frame) | 0.91 / 0.91 | under 0.1 / under 0.1 | +0.43 / +0.35 |
| Low (every second frame) | 0.98 / 1.03 | under 0.1 / under 0.1 | +0.71 / +0.61 |
| Medium | 1.16 / 1.08 | +0.07 / under 0.1 | +1.34 / +1.22 |
| High | 1.13 / 1.05 | +0.11 / +0.12 | +1.41 / +1.33 |
| Ultra | 1.17 / 1.10 | +0.10 / +0.08 | +1.40 / +1.28 |

The CPU side of a camera view (the pipeline recorded once more) was 0.3 to 0.6 ms a frame in the cart on this scene; a 3D world of its own 0.4 to 0.6 ms; a 2D canvas world 0.3 to 0.5 ms. A view the size of the screen costs a little more than the screen's own picture here because the screen's figure includes no second post chain; in a heavy scene expect a camera view to cost the scene pass and post chain of a splitscreen view of that size. On a Vega 8 (about a third of the 890M) a 512 x 288 monitor in a scene this light is about 0.3 ms; size the texture to what the screen shows of it, and use `WHEN_VISIBLE`.

The Low and Very Low effects presets render `ALWAYS` and `WHEN_VISIBLE` viewports every second and every third frame they are due, so a monitor costs half and a third there. The debug command `subviewport` lists every viewport with its size, mode, render count, last CPU milliseconds and whether its texture was shown last frame.

## Backdrops: worlds behind the scene

A [Backdrop](node:Backdrop) draws a whole 3D world of its own behind the scene, in place of the scene's background: a concert stage behind a rhythm game's note highway, a wall of fire, a sea at sunset. Each backdrop has its own camera, lights and shadows, sky, fog (volumetric fog too), particles and water, and an opacity, so two backdrops cross-fade while the game's own scene stays on top, drawn with its own depth exactly as it is over its own background. The module is `cartwheel/backdrop.h` ([reference](header:backdrop.h)).

```text
[node name="Stage" parent="." type="Backdrop"]
scene = "stage.cwscene"
order = 0

[node name="Sea" parent="." type="Backdrop"]
scene = "sea.cwscene"
order = 1
opacity = 0
```

`scene` is instanced into a tree the node owns, as a SubViewport's world of its own is: nothing in it lights the main scene and nothing of the main scene shows in it, and it ticks with the main tree. `camera` names the world's Camera3D (a path from the root of its scene, `"Camera"` for a child of it; empty: its current camera). `order` stacks them: lower is further back. Game code reaches into the world through the node:

@include samples/backdrop/main.c#reach_world

A cross-fade is two opacities: the one in front goes from 0 to 1 over the one behind (at 1). In `samples/backdrop` the sea swells in over the stage and back:

@include samples/backdrop/main.c#crossfade

How a frame is put together:

1. Every backdrop with an opacity above 0 renders its world through its own pipeline at the main scene's size (the full resolution, never a lower one) into a linear HDR picture: its shadow maps, sky, scene, decals, particles, height fog and volumetric fog, and the post passes that read its own depth (ambient occlusion, depth of field, motion blur).
2. The main scene's "backdrop" pass (OPAQUE phase, before the scene pass) blends the pictures into the scene target in order, each over what is below by its opacity, over the main scene's own background (its clear colour, or its sky) where the opacities leave some of it.
3. The scene pass keeps that colour and draws no background. Opaque, transparent and additive surfaces, particles and decals land on the backdrop exactly as on the scene's own background.
4. The main post chain (exposure, bloom, tone curve, grade, antialiasing, lens) runs over the composite: a stage light in the backdrop blooms, and the whole picture is tone mapped once. A backdrop's PostProcess counts for its exposure (its picture is scaled by its exposure over the main scene's, so a world authored at `exposure_ev = -2` looks as it does alone) and for its depth-reading passes; bloom, tone curve, grade and lens are the main chain's. TAA does not run inside a backdrop (the main scene's runs over the composite).

Things to know:

- **Opacity 0 costs nothing.** A backdrop at 0 is not culled, drawn or blended, and nothing is allocated; with every backdrop at 0 the frame is byte for byte the frame without them. Its world keeps ticking (a CPU cost of its own nodes), so it is where it should be when it fades in.
- **Its first shown frame builds nothing.** A backdrop at opacity 0, or with its world hidden, is drawn by no render, so its world's programs and WebGPU pipelines, particle buffers, fog grid and picture would be built on the frame it first fades in: 15 to 70 ms of CPU on the 890M for a fire canyon or a stage in haze. A scene app prewarms every Backdrop of its tree at the end of its warm-up, under the loading screen (and at the end of each loading phase, `cw_loading_begin`): its world is drawn once with its hidden root shown for that render, its picture blended at opacity 0, nothing of it on screen. A backdrop added later, or a world built in code after the warm-up, is prewarmed with `cw_backdrop_prewarm(node)` (drawn at the next frame: behind a loading screen of the game's own, or a frame before it fades in); `prewarms` counts them. What a prewarm built stays while the backdrop is at 0, which still costs nothing a frame. A backdrop with `environment` on is captured whole by its prewarm too, blended and filtered as the scene's environment would be (into targets nothing reads), and the scene is drawn once lit by it: its first shown frame draws only its share of the next capture and lights the scene from the prewarm's capture until that one is done (`env_every` frames). See [Style changes without a hitch](#style-changes-without-a-hitch).
- **Volumetric fog works in a backdrop**, as in any scene: a HeightFog with `volumetric = true` and up to three shadowed spot lights draws beams through haze (`samples/backdrop`'s stage sweeps three). The grid follows the backdrop's camera and the Effects detail setting, as in the main scene.
- **The main scene's fog** covers the backdrop as it covers its own sky (HeightFog `sky_distance`; 0 keeps it off the backdrop). The main sun disk belongs to the main background and fades with it.
- **Split screen:** a backdrop is one picture behind the whole screen, from its own camera, and each view shows its part of it: one stage behind every player's lane, drawn once however many views there are. A backdrop's camera is not a player's, so a picture per view would be the same world from the same camera at a narrower aspect, as many renders for no gain. A world that must follow each player's camera belongs in the main scene.
- **SubViewport camera views** of the main scene (a monitor, a minimap) draw without the backdrop.
- At most 8 backdrops with an opacity above 0 are drawn in a frame. A backdrop renders every frame on every preset (it is the background); its world's effects follow the presets as the main scene's do.
- A backdrop's world draws with the app's program table: run `tools/programs.mjs` after adding one. Nodes added to its world from code while the game runs (`cw_node_new` under `cw_backdrop_root`, water, particles, decals, fog volumes, probes) draw as declared ones do; their states belong in the table like any others, and a state it lacks is reported with the main tree's (`samples/runtime_nodes`, gate `runtime-nodes`).
- The debug command `backdrop` lists each backdrop's opacity, order, renders, the passes its world ran last frame and its CPU milliseconds, its environment capture (face size, frames a capture takes, captures) and whether the tree's environment is the backdrops'.

### Style changes without a hitch

A rhythm game changes style on the beat: a new world fades in behind the field and the picture becomes ASCII, half blocks or a one-bit print. Each of those, shown the first time, used to build what it draws on that frame. Measured on the 890M (`samples/style_switch`, a release cart through romdev, a usual frame of 4.3 ms), the worst frame of each first showing:

| change | before, GL | before, WebGPU | now, GL | now, WebGPU |
|---|---|---|---|---|
| a fire canyon fades in (flames, embers, haze) | +40 ms CPU | +61 ms | +1.0 ms | +0.5 ms |
| the plain scene to ASCII | +9 ms | +35 ms | +0.6 ms | +0.7 ms |
| ASCII to half blocks with a palette | +3 ms | +7 ms | +0.9 ms | +1.1 ms |
| half blocks to a one-bit Bayer dither at the DISPLAY stage | +46 ms | +134 ms | +1.5 ms | +0.3 ms |
| a stage in volumetric haze fades in over the fire | +16 ms | +44 ms | +0.7 ms | +1.0 ms |
| a night sea (Water3D) that lights the scene fades in with SSR and `ssr_backdrop` turned on | +138 to +172 ms | +213 to +304 ms | +1.3 ms | +1.6 ms |

Two causes. The one-bit look's 46 ms was the looks' blue noise tile, computed on the CPU (void and cluster) the first time any dither look drew, the Bayer pattern too; it is now a table the engine ships (the same bytes, held to the void and cluster on every host by `unit_looks`). The rest was first use: a world at opacity 0 and a look not set yet are drawn by no render of the warm-up, so their programs, WebGPU pipelines (keyed on the target's format: a look at the DISPLAY stage draws into the screen's), particle buffers, fog grids, glyph atlases and targets were built on the frame they first appeared. Now a scene app prewarms every Backdrop of its tree and every look made so far at the end of its warm-up, in its last render under the loading screen (a run with no warm-up render, a test, does it in its first frame): each world drawn once, each look drawn alone and in a blend at its own stage (a blend across stages draws each look at its own). Make looks in `init` or the warm-up and they are covered; one made later, or drawn by another pipeline, takes `cw_look_prewarm(pipeline, look)` a frame or more before it is set, and a backdrop added later `cw_backdrop_prewarm(node)`. Nothing is drawn on screen by a prewarm and nothing costs anything a frame after it.

**Post passes turned on with a style.** The sea's +213 ms was mostly the main scene's, not the world's: turning SSR on puts the gi part on every lit material of the scene, so on that frame every one of them builds its program and WebGPU pipelines for the scene (with the sea's environment too, a combination of its own) and for the SSR G-buffer, and the SSR passes build theirs. Which passes a game turns on later cannot be known from the scene, so the game says it once, in `init`:

```c
cw_pipeline *p = cw_pipeline_of(cw_scene_app_tree());
cw_post_settings later = *cw_pipeline_settings(p);
later.ssr = later.ssr_backdrop = true; /* what the styles turn on */
cw_post_prewarm(p, &later);
```

At the prewarm (the end of the warm-up, and of each loading phase) each pass those settings turn on and the current ones do not runs once with them, its picture drawn into a target of its own, and the scene is drawn once more with the gi part on into small targets of the scene target's format and samples, every object shown; then the part comes off, so the frame is drawn as it is without it. Given settings, the prewarm also draws the scene once with everything in it shown (hidden objects, instanced meshes of no instances: what a style shows later) as it is, and a backdrop with `environment` on is captured whole, blended and filtered, and the scene drawn lit by it (with and without the gi part when SSR or SSGI is to come, the G-buffers too). `cw_pipeline_post_prewarms(p)` counts the post prewarm renders. What a prewarm cannot know is still built on first use: a material property a style changes (a clear coat, a blend mode) gives a program of its own.

Gate `backdrop-look-prewarm` times every frame of `samples/style_switch`'s cart through romdev on GL and WebGPU: each change's frames, the first showing and the second, at most 3 ms of CPU over the usual frame, and each first showing's first two frames (where every first-use cost lands) at most 1.5 times the usual frame, or its second showing's worst frame or the three frames before it plus 1.5 ms, of wall time (a cross-fade draws two worlds: GPU time every time, not a first-use cost; another process's load on a shared GPU lasts for frames). Its control, `CW_TEST_NO_PREWARM=1`, the warm-up without the prewarm, must cost a first showing at least 8 ms of CPU, the sea's too. The sea's first two frames cost the GPU no more than its second showing's plus 0.25 ms (its first capture and filter were the prewarm's; control `CW_TEST_NO_ENV_PREWARM=1`, the capture on its first shown frame, must cost more); its second showing may cost 2 ms of CPU more than the others (the environment filter of a finished capture, a usual cost of every frame a capture finishes). Nothing of a prewarm is seen: a world's picture is blended at opacity 0 and a look is drawn into its pass's target before the pass's real run writes it, so the gate holds a test's first frame (where the prewarm runs) to the same pixels as without it, with the control `CW_TEST_PREWARM_SHOW=1` (the worlds at 1, the looks after the real run) that must change it; loaded as a player's host loads it, the frame that ran the prewarm is the engine's loading screen alone, which clears the whole frame.

### Reflections of a backdrop

The scene's glossy surfaces can reflect a backdrop: a dark glass road shows the stage's lamps and lasers behind it, and a wet floor the sunset. Two switches do it, one for soft and rough reflections and one for sharp ones.

**`environment`** on a Backdrop makes its world the scene's image-based light, as a ProceduralSky with `environment` is: every Standard and Physical surface of the scene reflects it, the rough ones blurred by their roughness.

```text
[node name="Stage" parent="." type="Backdrop"]
scene = "stage.cwscene"
environment = true
```

- The world is captured as a cube from the backdrop camera's position, by the world's own renderer, after its picture each frame (the world's lights and shadow maps as the picture has them). `env_resolution` is the face size (128 texels by default; linear HDR), `env_every` the frames a capture is spread over (4 by default: the six faces in the first three, two a frame, and the filter in the fourth; 1 does all of it every frame). The lower effects presets spread them wider (Very Low x8, Low x4, Medium x2), as reflection probes are. The scene reflects the last whole capture.
- Every backdrop with `environment` on is blended by the share of the picture it has (its opacity times what the backdrops in front of it leave, times its exposure over the scene's), over the scene's own environment (a ProceduralSky's, or one set with `t3_scene_set_environment`) by the share of the background they leave. So a cross-fade fades the reflections with the pictures, and a backdrop at 0.5 over the scene's sky reflects half of each. The blend is prefiltered with the engine's environment filter (three.js r187's PMREMGenerator) into the scene's environment when a capture finishes; a share that moves (a cross-fade) is taken up then, so the reflections follow a fade every `env_every` frames and the filter runs at most once in that many frames. When no backdrop lights the scene, its own environment is back as it was. A backdrop with `environment` turned off keeps its capture (until it is freed or `env_resolution` changes), so turning environment on again at the end of a cross-fade draws only its share of the next capture, never six faces at once (`env_whole` counts whole captures made while shown; gate `backdrop-env-return`). The scene's own environment joins the blend only at a share of 1/256 or more: the last frames of a fade into a world that lights the scene leave it a share near 0.0002, and bringing it in on the environment-return frame and out again on the next cost a filter each (two filters in a row at every fade's end; gate `look-env-end`). A backdrop lighting the scene alone at its whole share keeps the filter of its capture in a target of its own (about 4 MB at the filter's 256 cube; its prewarm makes the first one): when its world lights the scene alone again with no capture finished since, as at the end of a cross-fade that turned its environment off, the scene takes that back and filters nothing that frame; the next capture to finish refreshes it (`env_filters` and `env_kept_uses` count them; gate `look-env-end-keep`, and `look-env-end-timing` times both frames on GL and WebGPU).
- The capture draws the world's surfaces, sky, lights and shadows. What the world's pipeline adds as post passes (volumetric fog's beams, particles and decals drawn as passes) is in its picture, not in its reflection: give a spot lamp an emissive lens (`samples/backdrop`'s stage does) and it shows in the reflection.
- A backdrop with `environment` off (the default) or at opacity 0 adds nothing: no capture, no pass, the frame exactly as without it. Turning it on gives the scene an environment, so run `tools/programs.mjs` for the new program states.
- The scene's `environment_intensity` scales the whole blend; its `environment_rotation` is drawn into its own environment's share (the rotation reads 0 while backdrops light the scene).

**`ssr_backdrop`** (PostProcess, with `ssr`) gives near mirrors sharp reflections of what the backdrop shows on screen. A screen-space reflection ray that finds nothing of the scene on screen goes on toward where its direction lands on the screen (the backdrop is drawn behind everything, as far away as a sky); if that point is on screen and nothing of the scene stands in the way, the ray takes the backdrops' pictures there (blended at half size, in linear HDR). Weighted like a hit (metalness, Fresnel, roughness blur), with no fade by distance, it fades out at the screen's edges. The order is: a ray that hits the scene takes the scene, else a ray toward the backdrop takes the picture, else only the environment's reflection in the lit image is there. As with every screen-space reflection (three.js r187's SSR adds over the lit image), it adds over the environment's reflection rather than replacing it, so a mirror lit by both `environment` and `ssr_backdrop` shows the backdrop's reflection a little brighter than one of them alone; a road that only needs the lasers sharp can leave `environment` off. Screen-space reflections only weigh metallic surfaces, so give a mirror road some metalness.

```text
[node name="Post" parent="." type="PostProcess"]
ssr = true
ssr_backdrop = true
ssr_max_distance = 6
```

Split screen: there is one environment for the tree (the backdrop's camera is not a player's), so every view reflects the same capture; the screen-space fallback takes each view's part of the pictures, per view and in one pass alike.

What it costs, measured on the 890M (Ryzen AI 9 HX 370) at 1920 x 1080, the release cart on romdev, `samples/backdrop` with `BD_MODE=mirror` (the stage world in volumetric haze with three shadowed spot lights, the lane a mirror), GPU milliseconds a frame over 720 frames, GL / WebGPU (read them to about 0.1 ms):

| | GPU ms a frame | the frame with the filter |
|---|---|---|
| both off | 3.70 / 3.22 | |
| `environment`, `env_every` 4 (the default) | 4.38 / 3.71 | about 7 / 5 |
| `environment`, `env_every` 1 | 5.68 / 4.85 | |
| `ssr_backdrop` (environment off) | 3.85 / 3.39 | |

The capture's faces cost what the world costs to draw at 128 x 128 (six draws of it, two a frame at `env_every` 4), and they are CPU too: about 0.8 ms of CPU a frame at `env_every` 4 and 2.3 at 1 for this world. The filter is three.js r187's GGX filter of a cube of at least 256 texels (the 128 capture is filtered at 256), about 1.5 ms on WebGPU and 3 on GL, once in `env_every` frames, in a frame that draws no faces; a larger `env_every` spaces it out. The screen-space fallback costs its half-size composite (0.08 to 0.09 ms) and the rays' walk to the backdrop (about 0.1 ms more in the trace).


`tests/backdrop-env.mjs` (the `backdrop-env-checks` gate) holds, on GL and WebGPU, with the lane made a mirror and nothing else of the highway drawn: the mirror shows the stage's lamps and laser (control: `environment` off), the sea at 0.5 over the stage reflects the 50/50 linear blend of each alone's reflection (control: the opacity ignored), the screen-space fallback shows the laser with `environment` off (control: the trace ignoring the pictures), both views of a split screen reflect the stage and the one-pass split screen draws the per-view frame (control: `environment` off), and with both off neither pass runs.

**Why not a SubViewport on a background quad.** A SubViewport's world of its own renders the same world, but its texture is display colours (its own post chain and tone curve, RGBA8): shown behind the scene, the backdrop would be tone mapped and bloomed twice and lose its HDR range, a 3D material reads it through a decoded copy (a full-screen pass more), and a quad blended in by opacity would be a transparent surface sorted with the scene's own. A Backdrop's picture is the world's linear HDR scene target itself, blended in once before the scene draws.

A backdrop costs what its world costs to draw at the screen's size, plus one full-screen blend into the scene target (two with the scene's own sky under a partial opacity). Measured on the 890M (Ryzen AI 9 HX 370) at 1920 x 1080, release build, native, `samples/backdrop` with the stage (volumetric haze, three shadowed spot lights, two fires) at 1 and the sea (sky, Water3D) at 0.5 over it, GPU milliseconds a frame, GL / WebGPU (the median of three or two runs on a shared machine; read them to about 0.1 ms):

| Effects preset | the scene alone | the scene with both backdrops | the stage's world | the sea's world | whole frame, cross-fade |
|---|---|---|---|---|---|
| Very Low | 0.22 / 0.30 | 0.39 / 0.33 | 0.35 / 0.39 | 0.45 / 0.55 | 1.2 / 1.3 |
| Low | 0.44 / 0.52 | 0.62 / 0.59 | 0.53 / 0.59 | 0.90 / 0.85 | 2.1 / 2.0 |
| Medium | 0.60 / 0.66 | 1.06 / 0.92 | 1.11 / 1.0 | 1.04 / 0.95 | 3.2 / 2.9 |
| High | 0.61 / 0.70 | 1.09 / 0.92 | 1.54 / 1.31 | 1.21 / 1.25 | 3.8 / 3.5 |
| Ultra | 0.62 / 0.70 | 1.02 / 0.98 | 2.94 / 2.9 | 1.36 / 1.6 | 5.3 / 5.5 |

The blend pass itself is about 0.2 ms a picture on GL and 0.07 to 0.2 ms on WebGPU at 1080p (0.43 / 0.13 for the two at High); everything else is the worlds' own drawing, so a backdrop of a few lights and an unlit sky card costs little and one with its own volumetric fog costs about what that fog costs in a scene. On a Vega 8 (about a third of the 890M's fill and shader rate) expect about three times these: the High cross-fade about 11 ms, Very Low about 3.5. While one backdrop sits at opacity 0 between cross-fades it costs nothing, so a game pays for two worlds only during the fade.

`samples/backdrop` has it all: the note highway (lane, rails, notes, a block, additive sparks) over the stage in haze (three shadowed spot lights sweeping beams, two fires, a lit wall) and the sea (ProceduralSky, Water3D), cross-fading. `tests/backdrop.mjs` (the `backdrop-checks` gate) holds, on GL and WebGPU: the highway's pixels over the stage are the ones over its own background (control: the stage drawn over the finished scene), the sea at 0.5 over the stage is the 50/50 blend of each alone in linear light (control: the opacity ignored), both at opacity 0 is byte for byte no backdrops with neither the pass nor any pass of their worlds run (control: opacity 0.001), and the stage's volumetric fog is built with its three shadowed lights. The `backdrop` and `backdrop-split` gates hold the cross-fade and the split screen across hosts and GL against WebGPU.

## Particles and decals

**Burst slots.** A game that fires the same one-shot effect from many places (sparks on every hit, a flash at every barrel) used to pool a GPUParticles3D per concurrent burst, and every pooled system with a particle alive cost a simulation pass and a draw. Set `bursts` (1 to 32) on one system instead: its `amount` splits into that many slots of amount / bursts particles, and `cw_particles_burst(node, at, dir)` fires the oldest slot once at world position `at`, its particles thrown along `dir` (zero: the system's `direction`), each firing with a new seed. Every slot plays as a one-shot of the system's settings would (lifetime, explosiveness, shape, speeds, forces, colour and size over life, blending), and the effects preset thins each slot's particles, so a slot is never left out. `samples/fx_bursts` fires eight slots of sparks round a ring from one system.

[particles.h](header:particles.h) simulates GPUParticles3D on the GPU, one step per fixed tick: on GL a fragment pass from one pair of float state textures into the other (a texel a particle), on WebGPU a compute pass. Emission is a pure function of the particle index and sim time, with random values hashed from (seed, index, cycle), so the same seed and tick count give the same particles on every host. Shapes, velocity cones, gravity, damping, curl-noise turbulence, attractors, analytic colliders and collision with the depth buffer (only what the camera sees), billboards (with a start angle and its spread: `angle`, `angle_random`; see [Upright flames](guide:explosions#upright-flames-the-start-angle)), stretched sprites or instanced meshes, flipbooks, colour and size curves, soft particles, a GPU bitonic sort for alpha blending, and per-particle trails. Particles draw unlit in the "particles" EFFECTS pass; `energy` above 1 blooms (the scene is HDR). Costs: one simulation draw per system per tick, one instanced draw per system per frame, plus the sort passes when `sort` is on. GPUParticles2D runs the same emission model on the CPU for 2D (see [2D rendering](guide:rendering-2d)).

[decals.h](header:decals.h) projects Decal3D images along the node's -Z onto whatever the scene drew into depth: steps, slopes, spheres, props. MIX paints over the lit scene (signs, paint), MULTIPLY keeps lighting correct (dirt, scorch, cracks), ADD glows. All decal images share one 2048 x 2048 atlas, and `region` picks a cell of a sheet. An image goes into the atlas (decoded, with its mips) when a decal in the tree gets it or enters the tree with it, so decals set up before play load under the loading screen, and a new image touches only its own cell of the atlas (its mips are built from that cell alone), never the rest: a decal stamped mid-play with an image the atlas already holds costs nothing to load, and one with a new image costs that image's decode in the frame it is stamped. [cw_decal_preload](api:cw_decal_preload) puts an image into the atlas ahead of time for the images a game stamps in play (the explosion kit does for its scorch sheet); `cw_decal_stats.atlas_load_ms` says what the last image cost. Gate `decal-first-image` holds the stamp's frame to the cost of any other frame on GL and WebGPU through romdev. Decals draw as instanced boxes; the GPU cost is the screen area those boxes cover. They land on anything in depth, including characters that walk through the box, so keep boxes shallow; they never land on transparent surfaces, particles or the sky.

### Decals that stick: mesh mode

Set a Decal3D's `mode` to MESH for decals that belong to an object rather than to the screen: bullet holes, stickers, a logo on a car, blood on a character, a crack in a window. When the decal spawns, the engine cuts the triangles of the meshes under its box out on the CPU and keeps them as a small mesh attached to each of those meshes, so the decal moves, turns and hides with them. On a skinned character the decal is cut from the pose of that moment and then bends with the skeleton: a sticker on an arm swings with the arm. Mesh decals also land on transparent surfaces such as glass, which the screen-space ones never reach. They land on lit surfaces under clustered lighting, cascaded sun shadows and GI as well (only surfaces whose own shader moves their vertices, terrain and water, are skipped). A MIX mesh decal on a lit surface (anything with a lighting model: Lambert, Phong, Standard, Physical) is lit like the surface under it: it takes the same lights, sun and its shadows, the same indirect light and the same fog, in forward and in clustered lighting, on rigid and skinned meshes and on glass. A sticker in a dark corner is dark, one under a lamp is bright, one in the shadow of a roof is shadowed; the decal reads the shadows the surface reads (turn on `receive_shadow` for a mesh that should take the sun's). The decal is a matte surface of its own colour with no shine. MULTIPLY decals scale the lit picture that is already there, so they follow the light without any shading of their own, and ADD decals are glows, so they stay unlit by design. A decal on an unlit (basic) material stays unlit too. Lit mesh decals draw after glass as before. The one cost is shading: a lit decal piece costs about what a mesh of the same size on that surface costs, because it runs the same lighting, so keep boxes small and prefer `max_mesh_decals` for bullet holes. `samples/fx_lit_decals` shows the three places and a lit badge on a skinned character.

Which meshes it lands on: give `target` a node path (`"../Hero"`) to stick to that node and everything under it, or leave it empty to use every mesh whose surface crosses the box. Instanced meshes (forests, particles), Terrain3D and lines are never used. Faces turned away from the projection are skipped, so a deep box through a character marks only the side it faces.

The cut happens once, when the decal enters the tree, and again when you change its box (size, its own position, rotation or scale, the target, the image or the fades) or call `cw_decal_restamp`. After that a mesh decal costs nothing on the CPU and one small draw per mesh it landed on. `max_triangles` caps one decal (1024), and `mesh_offset` lifts it off the surface (2 mm) so it does not flicker against it.

For bullet holes and footprints, spawn decals and forget them: give each a `max_mesh_decals` above 0 and the tree keeps that many, freeing the oldest when one more lands. Decals with `max_mesh_decals` 0 (the default) stay until you free them.

@include samples/fx_mesh_decals/main.c#holes

The cut is the same on every host, bit for bit, so a replay or a networked game shows every hole in the same place.

Samples: `samples/fx_particles` (a fountain colliding with depth, sparks, sorted smoke, mesh debris, an attracted ring, mesh-surface emission, a Trail3D ribbon), `samples/fx_collide` (particles coming to rest on a table they can see), `samples/fx_decals` (scorch over steps, an arrow over a ramp, cracks wrapping a sphere, sheet splats, 240 culled splats), `samples/decal_walls` (about two hundred stains from one sheet on the faces of a side-on cliff, through the full post stack; GL and WebGPU draw the same picture), `samples/fx_mesh_decals` (mesh mode: a badge and paint on a walking character, a crack on a glass pane, a glow on a spinning crate, pooled bullet holes; `fx_mesh_decals_lit` is the same scene under clustered lighting), `samples/fx_lit_decals` (stickers in the dark, under a lamp and in the sun, and badges on two characters).

## Orthographic cameras

A Camera3D with `projection = ORTHOGONAL` draws things the same size at every distance: a board seen square on, a map, an isometric view. `size` is the height of the view in metres; its width is `size` times the view's aspect, so a split-screen half shows the same height as the whole screen. `fov` is unused. Nothing else changes: lights, shadows, fog and the post chain draw as they do through a perspective camera, and no program state is added (the projection is a matrix, not a shader variant). Switch it at any time; the next frame draws with it.

```text
[node name="Camera" parent="." type="Camera3D"]
projection = ORTHOGONAL
size = 9
position = vec3(0, 7.5, 6.5)
```

## Picking and projection

`cartwheel/pick3d.h` ([reference](header:pick3d.h)) answers the two questions a board game, a strategy game or an editor asks of its 3D view: which piece is under the mouse or the finger, and where on the screen is this 3D point (for a label over a piece, a tooltip, a 2D marker). Both match the picture: the lens is the camera's own (`fov` or `size`, near and far) at the aspect of the rectangle its picture fills, perspective or orthographic.

A view is a camera and that rectangle in canvas pixels (top left origin, y down, as the 2D side and the pointer have them). [cw_canvas_views3d](api:cw_canvas_views3d) lists the canvas's views as the pipeline draws them: the split-screen views of [cw_shell_split](api:cw_shell_split) or [cw_pipeline_set_views](api:cw_pipeline_set_views) with their rectangles (the same as [cw_shell_player_rect](api:cw_shell_player_rect)), else the current camera over the whole canvas. [cw_canvas_view3d_at](api:cw_canvas_view3d_at) gives the view under a point, and [cw_subviewport_view3d](api:cw_subviewport_view3d) a SubViewport's camera with the rectangle of its own pixels.

| Call | Gives |
|---|---|
| [cw_camera3d_world_to_screen](api:cw_camera3d_world_to_screen) | a world point's place in a view, and its depth in front of the camera (0 or less: behind it) |
| [cw_camera3d_screen_to_world](api:cw_camera3d_screen_to_world) | the point under a screen place at a depth (the inverse) |
| [cw_camera3d_screen_ray](api:cw_camera3d_screen_ray) | the ray under a screen place |
| [cw_pick3d_ray](api:cw_pick3d_ray) | the nodes a world ray hits, nearest first |
| [cw_pick3d_screen](api:cw_pick3d_screen) | the same through a camera and a place in its view |
| [cw_pick3d_canvas](api:cw_pick3d_canvas) | the same through whichever view is under a canvas point (split screen picks in that player's picture) |

`samples/board_pick` lifts the piece under a click. The pointer comes from the window into canvas pixels as on the 2D side:

@include samples/board_pick/main.c#pick_point

then the pick, in the pieces' group so a piece built of a body and a head is one hit:

@include samples/board_pick/main.c#pick_hit

A hit ([cw_pick3d_hit](api:cw_pick3d_hit)) has the node (the nearest node owning the mesh, or the group member), the three.c mesh, the instance of a MultiMeshInstance3D (its buffer index) or InstancedMesh, the triangle, the distance, the world point and the triangle's own normal turned toward the viewer (to place a marker flat on whatever was hit). The filter ([cw_pick3d_filter](api:cw_pick3d_filter)) narrows it: `layers` (a cursor marker on its own render layer is never picked), `group`, `all` for every hit along the ray, `max_distance`, `hidden` to include hidden nodes, `exclude` for a subtree (the piece being dragged).

What is tested: every mesh and every instance of an instanced one, triangle by triangle as three.js r187's Raycaster does, a material's `side` deciding whether back faces count. Skinned meshes, lines, points and sprites are not: give an animated character an invisible proxy mesh on a layer of its own and pick that layer. Picks read the nodes as they stand when called, so a piece moved this tick is hit where it now is with no frame drawn in between; a MeshInstance3D added this tick has no mesh until the next frame's pre_render builds it, and a MultiMeshInstance3D's instances are the ones its last frame took.

The board_pick gates click pieces under a perspective camera, an orthographic camera and in split screen (`board-pick`, `board-pick-ortho`, `board-pick-split`); their control moves the pointer's ray 60 pixels aside, and the picks miss. `unit-pick3d` checks the projection against places worked out by hand from each lens.

## Coplanar faces

Two faces in one plane that face the same way and overlap, one of them writing depth, have no depth order: the depth test takes one or the other pixel by pixel, differently as the camera moves, so the picture swaps between their looks in speckles and stripes (z-fighting). Board games make them all the time: a printed square laid on a board, a card on a card, a token on a tile. `cartwheel/coplanar.h` ([reference](header:coplanar.h)) finds them ([cw_coplanar_scan](api:cw_coplanar_scan), by region of the scene) and lays them apart where the still world is built ([cw_coplanar_separate](api:cw_coplanar_separate)): faces move as whole patches by a step the depth buffer can tell apart, the smaller patch (the detail on what it lies on) in front, and walls meeting a moved patch stretch to it so nothing cracks. Two faces with the same look where they overlap do not count, since whichever wins the pixel is the same.

MeshInstance3D primitives share one unit shape per tree, and two copies of one geometry cannot be moved apart by moving the geometry. [cw_coplanar_separate_ex](api:cw_coplanar_separate_ex) with `CW_COPLANAR_UNSHARE` first gives each mesh drawing a shared geometry its own copy (they then draw as separate meshes, not one instanced batch):

@include samples/board_pick/main.c#coplanar

Call it once the meshes exist (the first frame's pre_render builds MeshInstance3D meshes) and again after the board changes; a piece that moves during play is placed a step above what it rests on by the game. [cw_coplanar_set_plane_tol](api:cw_coplanar_set_plane_tol) says how near two planes must be to count (a table a metre from the eye resolves far finer than the default 1 mm), [cw_coplanar_set_view](api:cw_coplanar_set_view) sets it from the depth buffer's own limit for a camera that sees far. [cw_coplanar_init](api:cw_coplanar_init) adds the debug request `coplanar` (the scan of the running scene as JSON, by region; `coplanar selftest`) and the debug fields `level.coplanar_pairs` and `level.coplanar_moved`.

The `board-coplanar` gate reads back the middle of a three-card stack and finds only the top card's colour; its control (`COPLANAR_SEPARATE=0`, the board left as built) finds the cards fighting through each other in most of those pixels.

## Card faces: 2D render targets on 3D materials

A card, a tile, a sign or a score board is easiest drawn with the 2D renderer: shapes, text, sprites. [cw_target_texture3d](api:cw_target_texture3d) makes a 2D render target ([cw_target_create](api:cw_target_create)) a three.c texture for any material's map, so a deck of faces needs no SubViewport per face:

```c
cw_texture face = cw_target_create(&(cw_target_desc){ .width = 256, .height = 384, .filter = CW_FILTER_LINEAR });
cw_r2d_begin(&(cw_r2d_pass_desc){ .target = face, .clear = true, .clear_color = CW_WHITE });
/* ... the card's art and text ... */
cw_r2d_end();
t3_material *m = t3_mesh_basic_material_new(0xffffff);
t3_material_set_texture(m, T3_MAP, cw_target_texture3d(face));
```

The 2D renderer stores display-encoded, premultiplied colour, and three.c samples an embedder's texture as it is, so the texture is a linear-light copy of the target: alpha kept and divided out of the colour, rows the way three.c reads a texture's v, so the face lies upright on a plane or a box face whichever renderer drew it. The copy is refreshed at the end of every 2D pass into the target and by [cw_target_texture3d_refresh](api:cw_target_texture3d_refresh) after three.c or a pipeline drew into it. A pass in a scene app's `render` shows in 3D from the next frame; one in `update` or `init` the same frame. It follows `cw_target_resize` from the next refresh and goes with `cw_texture_destroy`. Each costs a copy at the target's size (half float where the host renders it) and a fullscreen pass per refresh, and adds no program state of its own: a material wearing it draws as with any map (`+map`). The `board-kit-card` gate reads the faces of `board_kit` back on screen, red over blue the right way up, on GL and WebGPU; its control gives the cards a plain material.

## Ghost pieces: MeshInstance3D opacity

A preview of a move (where a piece would land, a building not yet placed) is the piece drawn see-through. [MeshInstance3D](node:MeshInstance3D) `opacity` (1 opaque) below 1 makes its material transparent at that opacity:

```text
[node name="Ghost" parent="." type="MeshInstance3D"]
primitive = BOX
size = vec3(0.9, 0.9, 0.9)
opacity = 0.35
cast_shadow = false
```

A primitive's opacity is part of its look, so ghosts that look the same share one material. A mesh resource or a procedural mesh ([cw_mesh3d_set_procedural](api:cw_mesh3d_set_procedural)) gets clones of its materials for that node, each at its own opacity times the node's, and its own materials back at 1: no hand-cloned materials. A see-through mesh leaves static batches and draws with the transparent objects, sorted. Set `cast_shadow = false` on a ghost that should cast none.

The program-state cost is one state per material state drawn see-through: three.c draws a transparent material with its own program (`+trans`), so a ghost of a `standard+l1001` piece adds `standard+trans+l1001` to the table, and every ghost of that look reuses it. Survey with a ghost on screen ([Program tables](#program-tables)) so the table has it; a state the table lacks is reported like any other. The `board-kit-ghost` gate reads a ghost box (a primitive) and a ghost cylinder (a procedural mesh) back between the table under them and their solid twins, on GL and WebGPU with no draw skipped; its control leaves them opaque.

## The showcase

`samples/showcase` puts it all in one scene: a 480 m valley with terrain LOD, about 1400 instanced trees, a village, 128 lamp posts that come on one by one at dusk, glowing fireflies and a campfire (the campfire and the 7 lit lamps nearest the view are real lights: three.c lights with at most 8 point lights), four skinned walkers, the procedural sky through a day cycle, height fog, campfire and chimney particles, decals, a VisibilityManager, and the post stack (GTAO, TAA, bloom, AgX, SMAA, vignette). Its gates capture morning, golden hour, dusk, night and the running cycle on every host.

```sh
node tools/run-cart.mjs --host native --app showcase --frames 230 --state out/showcase.json --shot out/showcase.png
```

Frame 230 is 22:00: the sun is below the horizon, and the lamps, windows, fire and smoke carry the image. `out/showcase.json` holds the named debug state (`sc.lamps`, `sc.particles`, `sc.vis`) and per-pass GPU times.

## Where to go next

- [pipeline.h](header:pipeline.h) for the pass context and every post setting, [environment.h](header:environment.h), [lightmap.h](header:lightmap.h), [visibility.h](header:visibility.h), [particles.h](header:particles.h), [decals.h](header:decals.h) for each module's model and costs.
- [2D rendering](guide:rendering-2d) for the 2D pass that the "canvas" overlay draws, and [Profiling](guide:profiling) for reading the per-pass GPU times.
