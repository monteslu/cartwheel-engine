# Resources and the asset pipeline

Resources are the shared data a game loads once: textures, glTF scenes and their meshes and materials, audio clips, fonts, JSON and text. The `cwpack` tool imports source assets ahead of time (KTX2 textures, meshopt-compressed meshes with LODs, re-encoded audio) and packs only what the game can reach.

Header: [cartwheel/resource.h](header:resource.h). Tool: `tools/cwpack` (source comment in [tools/cwpack/main.c](repo:tools/cwpack/main.c)). Sample: `gltf_scene` (async loads, KTX2, LODs, hot reload). Gates: `unit-resource`, `unit-hotreload`, `cwpack`, `gltf-scene`.

## Three names for one resource

- A **handle** (`cw_res`) is what code holds. It is generational: a handle to a freed resource reads as `CW_RES_STATE_NONE`, never as another resource.
- A **path**, `res://models/duck.glb` or just `models/duck.glb`, relative to the asset root. A `#` addresses a sub-resource of a loaded file: `models/duck.glb#mesh/0/1` (mesh 0, primitive 1), `#material/2`, `#texture/0`.
- A **UID**, a stable 64-bit id that survives renames. It comes from the file's `.cwimport` sidecar (`uid = 0x...`), else from the FNV-1a hash of its path ([cw_res_path_uid](api:cw_res_path_uid)). Scene files can reference resources by UID (`res(0x...)` values), so moving a file does not break the scenes that use it. `cwpack` writes a `res.index` of uid, type and path into every pack, and [cw_res_load_uid](api:cw_res_load_uid) resolves through it.

Reads go through the project layer first ([App and platform](guide:app-platform)), so a file the editor or a tool just wrote loads without a repack.

## Types

The built-in types are fixed ids, inferred from the extension when you pass 0 (`CW_RES_TYPE_AUTO`):

| Type | Extensions | Payload |
|---|---|---|
| texture | `.png .jpg .ktx2` | `t3_texture` ([cw_res_texture](api:cw_res_texture)) |
| gltf | `.glb .gltf` | [cw_gltf](api:cw_gltf), with mesh, material and texture sub-resources |
| audio clip | `.wav .ogg .opus .mp3 .flac` and tracker modules | [cw_audio_clip](api:cw_audio_clip) |
| font, json, text, binary | `.ttf .otf`, `.json`, `.txt .cwscene ...`, anything else | [cw_blob](api:cw_blob) |

Modules register more with [cw_res_register_type](api:cw_res_register_type): a `prepare` step on the main thread (ask for dependencies or extra files), a worker-safe `decode` (bytes to an intermediate; no GL, no three.c objects), and a main-thread `finish` that creates objects and uploads. Optional `reload` moves fresh data into the existing payload in place so pointers others hold stay valid.

## Ownership and lifetime

Every load returns a new reference; [cw_res_release](api:cw_res_release) gives it back. Loading a path that is already loaded (or still loading) returns the same resource with one more reference, so ten nodes using one texture share one upload. When the last reference goes the resource is not freed at once: it waits `CW_RES_FREE_DELAY_FRAMES` (2) frame boundaries, because the GPU may still be drawing with it, and a load of the same path in that window revives it. Unloading a level and loading the next one that shares assets therefore costs nothing for the shared part.

Payload pointers (`cw_res_texture`, `cw_res_gltf`, ...) are owned by the resource and valid while you hold a reference. A glTF instance ([cw_gltf_instantiate](api:cw_gltf_instantiate)) is your three.c group; it holds its own reference to the scene resource until three.c destroys it.

## Loading: sync, async and groups

[cw_res_load](api:cw_res_load) returns with the resource ready or failed; a missing file fails with the asset root named in the log. Use it at startup or behind a loading screen.

[cw_res_load_async](api:cw_res_load_async) loads in the background and finishes on the main thread at the start of a later frame, under a per-frame upload budget (32 MB and 4 ms by default, [cw_res_set_upload_budget](api:cw_res_set_upload_budget)):

- **Read.** Natively the file is read on the job pool together with its decode, so a request costs the main thread only bookkeeping. In a cart the host's asset calls belong to the main thread (a lazily loaded web cart waits there while the bytes arrive), so each frame reads a few queued files ([cw_res_set_read_budget](api:cw_res_set_read_budget): 4 files and 2 ms by default). Files of the project layer and glTF files, whose prepare step finds their dependencies, are read when requested.
- **Decode** runs on the job pool (image decode, KTX2 transcode, meshopt decode, decompression), at most [cw_res_set_max_in_flight](api:cw_res_set_max_in_flight) at once, started in finish order.
- **Finish** happens in a fixed order: by lane (lower first), then priority (higher first), then request order. Plain `cw_res_load_async` is lane 0, priority 0, so loads finish in request order; [cw_res_load_async_ex](api:cw_res_load_async_ex) sets both, so a nearby cell asked for late does not wait behind far ones. A resource whose decode ended early waits for the ones before it. The order is a pure function of the requests, which keeps the frame a resource becomes ready, and every id three.c hands out, the same on every host. Take priorities from game state (distance in fixed-tick positions), never from timing. In a deterministic run the budget counts bytes only, so readiness never depends on thread timing.

Releasing the last reference to a load in flight cancels it without waiting: work not started is dropped and a decode already running finishes on its worker, its output thrown away when it lands. With [cw_res_set_residency_budget](api:cw_res_set_residency_budget), released resources stay loaded in a cache (least recently released evicted first) while their bytes fit, so walking back to where you were is a cache hit. [cw_res_stats](api:cw_res_stats) reports what waits, runs, is cached and was evicted.


`gltf_scene` requests four files in `init`:

@include samples/gltf_scene/main.c#async_loads

with a completion callback (run on the main thread from the frame boundary, never from inside the load call):

@include samples/gltf_scene/main.c#on_loaded

At a fixed tick it calls [cw_res_wait_all](api:cw_res_wait_all), the end of a loading screen, and builds the scene, so every host draws the same frames from then on.

A [cw_res_group](api:cw_res_group) holds one reference to each load added to it, reports progress (`fraction` for a loading bar, bytes ready) and releases everything when freed. [cw_res_preload](api:cw_res_preload) fills a group from the `<scene>.preload` list `cwpack` writes beside every packed `.cwscene`: everything the scene and its sub-scenes reference, in order.

## Seeing what loaded

The `res` debug command returns every resource with its state, references, UID, sizes and timings; [cw_res_log_report](api:cw_res_log_report) logs the same. From `gltf_scene` after 20 frames (times are wall clock and vary by machine; `ktx2_target` is what this GPU transcodes to):

```sh
SDL_VIDEODRIVER=offscreen CW_FRAMES=20 CW_DEBUG_CMDS="res" build/native/samples/gltf_scene
```

```text
[info] resources: 16 ready, 6978 KB packed read, 56149 KB payload, 82 KB CPU (resource tag); read 7.7 ms, decode 392.1 ms (workers), finish 20.1 ms (main thread)
[info]   res://models/CesiumMan.glb  gltf  336 KB -> 5712 KB  read 2.6  decode 31.8  finish 3.9  ready after 475.0 ms / 1 frames
[info]   res://models/WaterBottle.glb  gltf  6612 KB -> 22029 KB  read 4.9  decode 344.9  finish 12.6  ready after 369.8 ms / 1 frames
{"live":16,"ready":16,"loading":0,"failed":0,"pending_free":0,"bytes":57496702,...,"ktx2_target":"bc7","resources":[{"path":"models/CesiumMan.glb","type":"gltf","state":"ready","refs":6,"uid":"34984dcb44c19b27",...
```

Four files became sixteen resources: each glTF registers its meshes, materials and textures as sub-resources.

## The pipeline: cwpack

A game's assets start as source files (PNG, glTF, WAV, TTF, scenes). `cwpack` imports them into runtime formats and packs them. The build runs it for an app declared with `cw_add_app(name ... PACK path/to/roots.txt)`; by hand:

```sh
build/native/tools/cwpack/cwpack --manifest samples/gltf_scene/project/roots.txt --out out/gltf_pack --pak out/gltf_scene.cwpak
```

```text
  cached  res://models/CesiumMan.glb (gltf, 438044 -> 344520 bytes)
  copy    res://models/CesiumMan.LICENSE.md (text, 858 -> 858 bytes)
  cached  res://models/BoxTextured.glb (gltf, 5956 -> 6212 bytes)
  copy    res://models/BoxTextured.LICENSE.md (text, 860 -> 860 bytes)
  cached  res://models/WaterBottle.glb (gltf, 8966700 -> 6771672 bytes)
  copy    res://models/WaterBottle.LICENSE.md (text, 774 -> 774 bytes)
  cached  res://textures/ground.png (texture, 29742 -> 23132 bytes)
cwpack: out/gltf_scene.cwpak: 8 entries, 7093017 bytes
cwpack: 8 files, 7149078 bytes (0 imported, 4 from cache)
```

### Audit a game pack

Build the native packer once. The agent command uses the same manifest and
importers as a game build. It writes a new directory and exits nonzero on
a pack error, invalid model references or an exceeded limit.

```sh
ninja -C build/native cwpack
echo '{"packBytes":8000000,"triangles":10000,"missingNotices":0}' > limits.json
./cw assets samples/gltf_scene/project/roots.txt --limits limits.json --out out/model-check
```

The JSON response summarizes the pack. Open `assets.json` in the result
directory for file hashes, sizes, duplicate paths, model notices, animation
and skin counts, per-primitive triangle counts and LOD errors. The directory
also contains `game.cwpak`, the unpacked assets, `imports.json` with cache
hits and `pack.log`. Repeat without `--out` for a fresh report using the
same import cache. The command checks packed glTF attribute counts,
triangle counts, decreasing LOD sizes and core PBR texture, image and UV
references, including texture coordinate overrides.

Inspect `repairs` for suggestions and up to five leading contributors per
exceeded budget. Amounts use the limit's units except for `packBytes`,
which ranks files by their unpacked size. Missing UV errors identify the
primitive and requested coordinate set. Review these suggestions before
changing an asset. The audit itself leaves the source untouched.

Each model's `geometry.meshPayload` separates base attributes, morph data,
base indices and LOD indices. `meshBytes` sums the component widths times
the element counts after decompression. Shared accessors count once per
model. This estimates logical data size and excludes padding, textures,
animation clips, GPU format changes and allocator overhead. Check
`textureRgbaBytes` separately and profile the running scene for actual
memory use.

Every limit is an optional nonnegative integer maximum.

| Limit | What is counted |
| --- | --- |
| `packBytes` | Final archive size |
| `extraTextureViews` | Additional UV mappings per model and texture index |
| `extraTextureRgbaBytes` | Estimated RGBA8 bytes for those additional mappings |
| `collapsedTextureTransforms` | Supported map slots with a zero U or V scale after float32 conversion |
| `unsupportedUvSets` | Supported map slots requesting UV sets beyond UV0 and UV1 |
| `unsupportedTextureSlots` | Ignored texture bindings in KHR material extensions |
| `textureEdge` | Largest width, height or depth among measured textures |
| `textureRgbaBytes` | RGBA8 equivalent bytes for all measured images and stored mip levels |
| `webgpuRgbaBytes` | One complete RGBA8 mip chain per measured 2D image |
| `webgpuBc7Bytes` | Estimated WebGPU texture bytes on a BC7-capable adapter, including RGBA8 fallbacks |
| `bc7Fallbacks` | Measured KTX2 images that require RGBA8 even when BC7 is enabled |
| `unmeasuredUploads` | Images excluded from both WebGPU estimates |
| `unknownTextures` | Image paths or embedded images without a known footprint |
| `normalChannelConflicts` | Images used for normals and for occlusion or metallic-roughness |
| `textureTransferConflicts` | Images with conflicting color and data roles or an incompatible KTX2 transfer function |
| `assetBytes` | Sum of unpacked files including the resource index |
| `duplicateBytes` | Bytes beyond the first copy of each identical file |
| `meshBytes` | Decoded payload of unique mesh accessors, including morphs and LOD indices |
| `materials` | Material definitions across all packed glTF models |
| `maskedOutPrimitives` | Packed primitives whose base alpha is below the mask cutoff |
| `zeroOpacityPrimitives` | Packed primitives with a blended material and zero base alpha |
| `triangles` | Base geometry across packed models, before scene instancing |
| `sceneTriangles` | Base triangles across every placement in each model's default scene |
| `scenePrimitives` | Triangle, strip and fan primitives across those placements |
| `unsupportedInstanceNodes` | Default scene nodes using `EXT_mesh_gpu_instancing` |
| `vertices` | Elements of distinct position accessors within each model |
| `degenerateTriangles` | Base triangles with zero geometric area |
| `collapsedUvTriangles` | Nondegenerate base triangles with zero area in a texture coordinate set used by the material |
| `degenerateLodTriangles` | Zero-area triangles across generated LODs |
| `collapsedLodUvTriangles` | Triangles with collapsed UVs across generated LODs |
| `animationBytes` | Decoded float times and values for each supported animation channel |
| `unsupportedChannels` | Animation pointer channels skipped by the glTF loader |
| `invalidRotations` | Quaternion keys whose length differs from one by more than 0.001 |
| `invalidSkinWeights` | Vertices with a negative weight or a total more than 0.001 away from one across all sets |
| `discardedSkinWeights` | Vertices with positive weight outside the first four slots |
| `duplicateSkinJoints` | Vertices with multiple positive weights for the same joint |
| `invalidNormals` | Supplied base normals whose squared length differs from one by more than 0.05, counted per primitive |
| `missingTangentFrames` | Triangle primitives using a normal or clearcoat normal map without both a normal and a tangent stream |
| `invalidTangents` | Supplied tangents with a bad length, normal alignment or sign, counted once per vertex per primitive |
| `mixedTangentTriangles` | Nondegenerate base triangles containing both signs of tangent handedness |
| `mixedLodTangentTriangles` | Nondegenerate triangles containing both signs across generated LODs |
| `unmeasuredPrimitives` | Triangle primitives or LODs without a geometry measurement, including Draco streams |
| `missingLods` | Triangle-list primitives with at least 1,000 triangles and no packed LOD |
| `missingNotices` | Models without a nonempty sibling such as `tree.LICENSE.md` or `tree.LICENSE.txt` |

Each primitive and LOD has a `quality` entry. Its `first` object points to
the first affected triangle or vertex in packed order (zero-based). The
audit reads indexed and unindexed triangles, strips and fans, including
meshoptimizer compression, sparse overrides and normalized UVs. It checks
base positions before skinning or morphing. UV checks use the coordinates
selected by each texture slot before its transform. A triangle counts once
even when several slots have collapsed UVs. Artists sometimes deliberately
sample a single texel, so review these counts before setting limits.

### Budget placed geometry

A tree with 400 triangles placed 50 times contributes 400 to
`triangles` and 20,000 to `sceneTriangles`. Its vertex data still counts
once in `meshBytes`. Use the placed counts to find meshes worth simplifying
and the payload to budget decoded mesh data. The audit sums one default scene per
packed model, even if the game loads them at different times.

```sh
echo '{"sceneTriangles":10000,"scenePrimitives":10,"unsupportedInstanceNodes":0}' > scene-limits.json
./cw assets samples/gltf_scene/project/roots.txt --limits scene-limits.json --out out/scene-check
jq '.inventory[] | select(.geometry) | {path, scene:.geometry.scene}' out/scene-check/assets.json
```

The loader uses scene zero if the file omits the default index. Files
without scenes contribute zero placements. Within a scene, follow
`meshes` in descending order of placed triangles. Each row includes
the mesh index, first node index, placement count, per-copy triangles
and primitives, and their placed totals. If a limit fails, look at
`repairs[].contributors[].largestMesh` for the biggest contributor to
that metric in each listed model. Indices refer to the packed glTF.

The loader places one base mesh at each ordinary mesh node. To catch
models relying on `EXT_mesh_gpu_instancing`, set `unsupportedInstanceNodes`
to zero. The loader does not expand the extension's transform streams.
The repair identifies the first affected node. [Expand the placements
during import](#expand-gltf-instance-transforms) or create instances in game code.

Use `--turntable` to measure a rendered model. Visibility, LOD selection,
batching and extra passes affect actual submissions. For example, the
[placement test](repo:tests/turntable-placements.mjs) loads two copies of
a mesh with 70 triangle primitives and one attached triangle. All 141
triangles fit in view. Automatic instancing reduces the model to 71
calls. The sRGB output pass adds one triangle and one call to the preview
counters. Run the test on a graphics host with both backends available.

```sh
ninja -C build/native cwpack cwpreview
node tests/turntable-placements.mjs out/placed-model
```

### Expand glTF instance transforms

When a model uses `EXT_mesh_gpu_instancing`, set
`mesh.expand_instances = true` in its `.cwimport` file or put
`set mesh.expand_instances true` in the pack manifest. This option is off
by default. The packer creates a child mesh node for each transform row,
keeping the parent transform, existing children and original node indices.
Each copy references the same mesh. The renderer can still batch eligible
copies. The additional nodes increase scene size and traversal work.

In a source checkout, generate a [small example](repo:tests/lib/instance-model.mjs)
with three instances and one existing child. Compare the packed scene,
collision mesh and streaming counts.

```sh
ninja -C build/native cwpack
mkdir -p out/stand
node --input-type=module -e "import {instanceModel} from './tests/lib/instance-model.mjs'; instanceModel('out/stand')"
printf 'set mesh.expand_instances true\ninstances.gltf\n' > out/stand/roots.txt
echo '{"unsupportedInstanceNodes":0,"sceneTriangles":48}' > out/stand/limits.json
./cw assets out/stand/roots.txt --limits out/stand/limits.json --collision instances.gltf --out out/stand-pack
./cw geometry out/stand-pack/assets/instances.gltf --scene default
```

The source mesh has 12 triangles. Both commands count 48 placed triangles.
Without expansion, the zero limit flags the unsupported node. Expansion
runs before height fitting and grounding. On a graphics host, build
`cwpreview` and run `node tests/turntable-instances.mjs out/instance-views`
to compare 12 views against ordinary nodes on GL and WebGPU.

Supply dense streams with the same positive count. Translation and scale
use float VEC3. Rotation uses float VEC4 or normalized signed byte or
short VEC4. The packer restores unit length after quantization. Omitted
components use identity defaults. Interleaved data is supported. Skinned
nodes, node morph weight overrides, animated weight channels on the
instanced node, sparse streams and custom instance attributes fail import.
Read the `PACK_FAILED` message for the zero-based node and, for a bad
transform value, the attribute and row. See `cw capabilities assets` for
the setting and supported attribute names.

### Choose a smaller verified pack

```sh
./cw assets samples/anim_retarget/project/roots.txt --optimize --out out/packed
```

The selected archive is `out/packed/game.cwpak`. Read `optimization` in
`assets.json` or the command result for the winning profile, SHA-256, bytes
saved and every trial. To repeat the choice in ordinary builds, append
`optimization.manifestLines` to the same roots file. Per-asset `.cwimport`
settings still take precedence. The command leaves source art and settings
untouched.

The baseline uses your normal import settings. The other profiles try
mesh compression, Zstandard level 19 and both together. The optimizer
rejects increases in either archive size or total unpacked asset bytes.
It prefers profiles that meet both `packBytes` and `assetBytes` limits,
then the smallest archive, keeping the earlier profile on ties. All regular
audits and limits apply to the winner. On the animation sample, level 19
alone reduced the archive from 468,152 to 371,704 bytes. With an
`assetBytes` limit of 1,000,000, the combined profile instead produced a
440,568-byte archive with 815,650 bytes of unpacked files.

For mesh trials, the optimizer compares model metadata and every decoded
buffer view against the baseline, including animations, indices and LODs.
Other files must match byte for byte. A failed comparison reports the first
changed path in `trials[].changed`. With `--provenance`, only archive
compression is tried so reviewed asset hashes stay intact.

Use `set mesh.exact_indices true` with `set mesh.compress true` to preserve
the optimizer's index sequence during encoding. The default triangle codec
can rotate corners within a triangle. Switching an already compressed model
to exact indices can therefore fail the baseline comparison. Earlier mesh
processing can still reorder the original source geometry.

Allow extra build time and temporary storage for repeated imports, decoding
and compression. Smaller archives do not guarantee lower decoded memory use
or faster frames. Check `meshBytes` and measure the model with `--turntable`.

### Inspect animation clips

To see how much keyframe data a character needs, run the pack audit
and inspect `inventory[].geometry.clips` in `assets.json`. For example,
the sample CesiumMan clip has 57 channels over two seconds. This budget
allows its 47,424 bytes of keyframes and rejects ignored tracks and
non-unit rotation keys.

```sh
echo '{"animationBytes":47424,"unsupportedChannels":0,"invalidRotations":0}' > clip-limits.json
./cw assets samples/gltf_scene/project/roots.txt --limits clip-limits.json --out out/clips
```

Each channel identifies the node, target, sampler, interpolation, key
count, time range in seconds and number of components per value. The
byte estimate counts a copy of the times and values for each channel,
including both derivatives for cubic keys. It excludes object overhead,
additional mesh instances and tracks skipped by the loader. A morph key
has one value per target. For rotations, `firstInvalidRotation` points
to the first affected key. Cubic derivatives can have any finite length.

Even without limits, malformed node tracks fail with `ANIMATION_DATA`.
Check the reported channel for duplicate targets, missing accessors,
mismatched output counts, nonfinite values or times that are negative
or fail to increase. The loader skips `KHR_animation_pointer` tracks.
The report records their pointers so you can recreate the effect in code.

### Reduce linear keyframes

Choose tolerances in local model units for translation, dimensionless
factors for scale and degrees for rotation. Omit a setting to keep its
tracks intact. These lines in `roots.txt` enable all three.

```text
set animation.translation_error 0.0001
set animation.scale_error 0.0001
set animation.rotation_error_degrees 0.1
```

The packer retains the endpoints of dense linear float tracks.
For translation and scale it
only removes intermediate keys when each component stays within tolerance
at the original key times. Between those times the error varies linearly.
Zero requests exact linear reduction.

For rotation, choose an angular tolerance from 0 through 180 degrees.
Zero only reduces constant orientations. The packer compares normalized
quaternions along the shortest arc, including a conservative error bound
between source keys. It splits a span when the replacement would reverse
a turn or could exceed the tolerance. Kept keys retain their original
values and timestamps. Tracks with invalid rotations stay intact for the
audit. The tolerance applies to ideal local spherical interpolation.
Runtime precision and animation blending can affect the final pose.

The packer leaves morphs, step and cubic interpolation, sparse tracks and
samplers shared between different target kinds alone. It also checks clips
baked by retargeting.

Run the audit again and compare `animationBytes`. On CesiumMan these
settings reduced the decoded keyframe payload from 47,424 to 17,248 bytes.
Translation and scale reduction alone reached 20,128 bytes. The largest
measured local component error was below 0.000089. Across 7,144 rotation
samples the largest local angular error was below 0.099 degrees. Review
hands and feet during playback, since parent transforms can amplify small
local changes. This budget measures decoded tracks, and the change in
compressed file size can be much smaller.

### Check and reduce skin weights

The renderer reads `JOINTS_0` and `WEIGHTS_0`. A character can look fine
at rest and lose an elbow bend if the exporter put that joint in a second
set. Check a pack before fitting a ragdoll or previewing animation.

```sh
./cw assets samples/gltf_scene/project/roots.txt --limits tests/fixtures/skin-limits.json --out out/skin-check
```

The fixture sets all three skin limits to zero. Without limits these
counts are informational. Look in `assets.json` under
`inventory[].geometry.skinBindings` for the affected nodes, the first
packed vertex for each problem, `maxInfluences` and `maxDiscardedWeight`.
Each mesh, skin and primitive combination counts once across instances.
Broken joint references, invalid skeleton hierarchies and singular inverse
bind matrices produce a `SKIN_DATA` error even without limits.

To repack dense streams, add this setting to the character's roots file
and run the check again with that file and a fresh output directory.

```text
set mesh.reduce_skin true
models/hero.glb = hero.glb
```

This opt-in step combines duplicate joints, keeps the four strongest
weights per vertex and normalizes them. Ties favor the earlier slot.
The source file stays intact. Repair negative, nonfinite or all-zero
weights in the source and expand sparse skin streams before reduction.
Dropping influences can change a pose even when the packed model passes
all three limits. Check deep bends at shoulders, elbows and knees.

### Compact joint palettes

A skin can include hundreds of helper joints even when only a few
influence the mesh. The generated three.c renderer accepts up to 256
joints per skin. `cw assets` reports `SKIN_PALETTE` for a bound skin
above that limit. Inspect `inventory[].geometry.skinPalettes` in
`assets.json` for each skin's slot count, weighted slots and unused
slots. The optional `unusedSkinJoints` budget counts unused entries once
per bound skin across all its meshes. A joint counts as weighted if any
vertex gives it positive weight in any set.

If the weighted slots fit, add this setting to the roots file and repack.

```text
set mesh.compact_skin true
models/hero.glb = hero.glb
```

The packer drops unused slots in source order, remaps joint indices and
copies the matching inverse bind matrices. It keeps scene nodes, parent
transforms and animation targets. It bakes retargeted clips before
removing palette entries. If `mesh.reduce_skin` is enabled, compaction
uses the reduced weights. Use dense joint and weight streams and dense
float inverse bind matrices, or omit the matrices for identity binds.

**Review bone references before enabling this setting.** Palette indices
can change and an unweighted node can lose its bone designation. Check
attachments, procedural animation and ragdoll code that use bone names
or indices. Meshes shared across skins need the same index remapping,
so some individually unused slots can remain. If the result still exceeds
256 joints, split the geometry into meshes with separate smaller skins.

In the [Tidecaller test](repo:tests/turntable-skin.mjs), compaction reduced
the palette from 112 to 99 joints. All 12 turntable views matched pixel
for pixel on both GL and WebGPU. The [asset tests](repo:tests/assets.mjs)
also compare the targets, key times and values of all three retargeted
clips. Check your own character in motion before shipping.

### Import a reconstructed scan

Use `cw scan` after photogrammetry or lidar reconstruction. Export a
triangulated PLY surface with consistent outward winding. Reconstruct
a surface from raw points or photographs in your scanning tool first.
This example uses a tiny [vertex color fixture](repo:tests/fixtures/scan.ply)
with millimeter coordinates and Z pointing up.

```sh
./cw scan tests/fixtures/scan.ply --scale .001 --up z --out out/statue
./cw assets out/statue/roots.txt --collision scan.glb --out out/statue-check
```

On a graphics host with `cwpreview` built, inspect the packed result.

```sh
./cw assets out/statue/roots.txt --turntable scan.glb --gpu gl --out out/statue-views
```

The first command creates a static `scan.glb`, a `roots.txt` requesting
mesh optimization, compression and two levels of detail, and a `scan.json`
report. Check the report's input and output hashes, bounds, removed
triangles, unreferenced vertices and seam splits. Use the asset audit to
inspect the actual levels of detail and decoded memory cost. For a
[reviewed inventory](#track-asset-sources-and-licenses), list the original
scan and atlas as sources for the resulting model.

Use `--scale` for meters per input unit. The default is 1. The importer
subtracts the center of the used vertices' bounding box at ground level
in double precision, then applies scale. With `--up z` it rotates
`(x,y,z)` to `(x,z,-y)`. The default is Y up. The report retains the
original origin for placing multiple scans relative to one another.
The importer drops zero-area faces, removes unused vertices and
recomputes area-weighted normals before splitting texture seams.
If converting to 32-bit positions collapses a triangle, import smaller
regions separately.

For an atlas, pass `--texture albedo.jpg` or a PNG explicitly. The importer
never opens paths from PLY comments. A TextureFile hint requires the flag.
Use per-vertex `u,v`, `s,t` or `texture_u,texture_v`, or per-face
`texcoord` lists of three UV pairs. The importer flips V from bottom-left
to top-left. A single base color atlas takes precedence over vertex colors.
Without an atlas, unsigned byte `red`, `green` and `blue` values become
linear vertex colors from sRGB. Other scalar properties, including alpha,
are ignored. The material defaults to opaque, rough and nonmetallic.

Use PLY 1.0 in ASCII or either binary byte order. Supply a vertex element
followed by a face element with a `vertex_indices` or `vertex_index` list.
The limits are 512 MiB for the mesh, 128 MiB for the atlas, four million
vertices including seam splits and eight million triangles. Use
`cw capabilities` to discover the command. Run `node tests/scan.mjs`
for the CPU checks or add `--gpu` for a GL and WebGPU orbit.

### Track asset sources and licenses

Keep a reviewed file alongside the project. The
[glTF scene example](repo:samples/gltf_scene/project/provenance.json)
tracks eleven packer inputs and nine packed paths. Water Bottle has
separate entries for the model and its metadata because the two entries
use different license identifiers.

```sh
./cw assets samples/gltf_scene/project/roots.txt \
  --provenance samples/gltf_scene/project/provenance.json
```

For a new project, start with `./cw assets game/roots.txt --out out/draft`.
Copy `out/draft/provenance.template.json` to `game/provenance.json`.
Keep it outside the pack. Complete the blank fields for every packed
file, including generated indexes, notices and aliases. For a model
containing images from other sources, add an entry to `sources` for
each contributor. A single entry can look like this.

```json
{
  "source": "art/forest/oak.blend",
  "license": "CC-BY-4.0",
  "attribution": "Oak by Example Studio",
  "notice": "models/Oak.LICENSE.md"
}
```

Use a stable source reference and a license identifier or description.
The attribution and packed notice path are optional. If supplied, the
notice must point to another nonempty UTF-8 file in the pack. Its own
record pins the notice bytes. The tool checks the inventory against
your declarations. Review the terms and credits yourself.

```sh
./cw assets game/roots.txt --provenance game/provenance.json
./cw verify --all game --provenance game/provenance.json
```

Version 1 stores SHA-256 digests in two arrays. The `inputs` paths are
relative to the directory containing the roots file and come from
`cwpack`'s `sources.txt`. They cover files the packer reads, including
external buffers and import settings. Keep the source tree stable
during the audit. The `files` paths identify the actual packed payloads
after import. The checks detect changed inputs even when the packed
bytes stay identical. A different importer build can change output
hashes. Review differences before updating the inventory.

Inspect `errors` and `repairs` for missing, changed or unused paths.
A duplicate record or empty source declaration returns
`INVALID_PROVENANCE`. A mismatch returns `ASSET_INVALID` or, for a
project suite, `VERIFY_FAILED` with the details in `audit`. The
`assets.json` report retains the reviewed file digest and source
records for matched outputs. Without the flag, `provenance.checked`
is false.

### Check tangent frames for normal maps

A tangent points along the texture surface. Its fourth component gives the
sign of the bitangent. A mirrored UV island can use the opposite sign from
its neighbor. A single triangle spanning both signs is worth checking,
particularly if the lighting changes at a LOD transition. Look at
`quality.first.mixedTangent` for the triangle, vertex indices and signs.
Missing frames are an optional budget because some pipelines compute a
basis in the shader.

For each supplied tangent, the audit checks that the squared length of XYZ
is within 0.05 of one, that W is +1 or −1, and that the absolute dot product
with the normal, when present, is at most 0.05. See
`quality.first.invalidTangent` for the first vertex and measured values.

To repair skewed or non-unit tangents, add this line before the model in
`roots.txt` and rerun `cw assets` with `{"invalidTangents":0}` as the limits file.

```text
set mesh.orthogonalize_tangents true
```

During mesh optimization the packer projects each float tangent onto the
plane perpendicular to its float normal and normalizes the result. It
preserves W, vertex seams and morph deltas. The setting defaults to off
and applies to supported triangle lists with `mesh.optimize` enabled.
Missing streams, sparse or quantized inputs, invalid signs and zero or
near-parallel directions need attention in the source model. Recheck
the mixed-sign counts separately after packing.

### Preserve UVs when simplifying

To trade some reduction for closer texture alignment, try
`set mesh.lod_uv_weight 1` in the manifest. Positive weights add the
first UV set (`TEXCOORD_0`) to the simplifier's position error metric.
The default weight is zero. Meshes without a supported UV stream use
the position metric. Weighting can retain more triangles at the same
`mesh.lod_error`, and a larger weight does not guarantee fewer collapsed
UVs. Compare the LOD counts and inspect the result at its transition
distance. This setting leaves the base geometry unchanged.

### Budget WebGPU texture memory

Run `cw assets` before rendering to check whether the packed images fit
both target profiles. Save this example as `upload.json`.

```json
{
  "webgpuRgbaBytes": 67108864,
  "webgpuBc7Bytes": 33554432,
  "bc7Fallbacks": 0,
  "unmeasuredUploads": 0
}
```

```sh
./cw assets samples/gltf_scene/project/roots.txt --limits upload.json --out out/upload
```

This example deliberately returns `ASSET_BUDGET`. The sample pack fits
the 32 MiB BC7 limit at 28,661,208 bytes. Its RGBA8 estimate reaches
96,818,508 bytes. The four 2048 × 2048 WaterBottle maps lead the repair
list at 22,369,620 bytes each. Raise `webgpuRgbaBytes` to 100663296 for
a passing example on the same pack.

Read `textures[].webgpu` in `out/upload/assets.json`. The two profiles
are alternatives. Each counts one copy per distinct packed image, including
unused images. The estimates exclude extra views, allocator padding, driver
overhead and transient staging memory. Check the rendered model for the
actual set of loaded textures.

- `rgbaBytes` counts the full chain generated from level zero. Halve each
  dimension separately, rounding down and stopping each at one pixel.
  A 17 × 3 texture uses 264 bytes across five levels. `textureRgbaBytes`
  still measures only the levels stored in the file.
- `bc7Format` and `bc7Bytes` predict the upload when the device selects BC7.
  Each stored mip uses whole 4 × 4 blocks of 16 bytes, up to the loader's
  16-level cap. PNG and JPEG stay RGBA8. For ETC1S or UASTC KTX2,
  `fallback` lists `unaligned` for dimensions indivisible by four and
  `singleLevel` for a missing mip chain. Both force RGBA8. Review
  `repairs[].contributors` for paths and reasons before resizing or
  enabling `texture.mips`.
- Keep `unmeasuredUploads` at zero to reject unknown formats, unsupported
  KTX2 layouts and other images outside these estimates. The audit reads
  headers. A successful upload still requires valid image data.

The [texture upload test](repo:tests/turntable-textures.mjs) checks the
same 256 × 256 box texture under three configurations. On a BC7-capable WebGPU device
the predicted and loaded payloads matched in each run.

| Configuration | Texture bytes | Geometry bytes |
|---|---:|---:|
| UASTC with mips, BC7 enabled | 87,408 | 840 |
| Same pack, `CW_KTX2_TARGET=rgba8` | 349,524 | 840 |
| UASTC without mips, BC7 enabled | 349,524 | 840 |

Run `node tests/turntable-textures.mjs out/gate/texture-check` on a
WebGPU host to compare the estimates with your own uploads.

### Check material opacity

If part of a model disappears, check the packed material before rebuilding
textures. Save the following limits as `opacity.json` and run
`./cw assets roots.txt --limits opacity.json`.

```json
{"maskedOutPrimitives":0,"zeroOpacityPrimitives":0}
```

For a `MASK` material, vertex and texture alpha can only lower the base
alpha. A factor of 0.4 fails even with a solid white texture at the default
cutoff of 0.5. Equality passes the base-factor check. For `BLEND`, a base
alpha of zero starts the surface fully transparent. The check skips
`OPAQUE` materials and counts each packed primitive once across placements.

Each failing model in `repairs[].contributors` includes a `first` example
with mesh, primitive and material indices. In `assets.json`, inspect
`inventory[].geometry.primitives[].alphaRisk` for every finding.
These optional limits check the imported factors only. Review intentional
runtime fades before enforcing zero. Texture pixels, shader overrides,
visibility and camera culling still need a rendered check.

### Inspect texture mappings

Packed glTF materials support `KHR_texture_transform` on base color,
metallic-roughness, normal, occlusion, emissive and clearcoat normal maps.
The extension can override the slot’s UV set. The loader uses UV0 by
default and UV1 for channel 1. A higher channel falls back to UV0.
The `#texture/N` subresource exposes the first bound view of texture N.
Inspect the material slot to get its specific offset, scale and rotation.

For a separate clearcoat layout, export both UV sets and select UV1 on
`clearcoatNormalTexture`. The physical shader uses `c1ccn` in addition
to `cc` and `ccn` for this layout on GLES and WebGPU. Recapture the
project’s shader table after switching channels. The
[packed model](repo:tests/unit/res_project/models/quad_views.gltf)
uses UV0 for base color and UV1 for both emission and clearcoat normals.

The `textures` list in `assets.json` sorts the largest RGBA8 footprints
first. The audit reads PNG, JPEG and KTX2 headers from the packed bytes,
including images embedded in GLBs. A packed file can retain its original
`.png` name after conversion to KTX2. Each external path counts once,
even when several models share it. Each embedded image counts once per
model. For an image with several uses, `uses` lists the model, material
index, texture index, slot, requested channel after overrides, offset,
scale and rotation. Supported slots include the expected transfer.
Look for `ignored: true` to find unsupported extension maps. For example,
a sheen roughness map cannot drive the material even when its factor works.

A mesh can have valid UVs and still sample a line or a single texel after
`KHR_texture_transform`. Set `collapsedTextureTransforms` to zero to catch
this. Inspect `textures[].uses[].collapsedAxes` in `assets.json` to locate
the axes, model, material and slot. For example, a scale of `[0,-1]` drops U
and mirrors V. A negative scale alone is valid. Each affected binding counts
once, even if both axes collapse. Allow intentional constant samples in your
budget. This check covers the packed transform before animation.

Occlusion, roughness and metalness can share one linear image using red,
green and blue respectively. A normal map also reads all three channels.
Set `normalChannelConflicts` to zero to catch an image assigned to both
roles, even when its transfer function is correct. Each image counts once
across materials, including clearcoat normals. Inspect
`textures[].normalChannelOverlap` and `uses` for the affected channels and
bindings. Split the images or allow intentional reuse in the budget.
This checks the bindings only. Separate regions of an atlas can be safe.

Within one model and texture index, identical mappings reuse a view.
If base color and emission sample different regions of the same 1024²
atlas without mips, the second view adds 4 MiB to `extraTextureRgbaBytes`.
This estimate counts all packed materials, even unused ones. It excludes
the first view, separate external image dependencies and unknown sizes.
Use the turntable’s loaded resource measurements to check actual usage.

For example, set a 2048-pixel edge limit and a 128 MiB RGBA8 budget.
Include `unknownTextures` so an unmeasured image fails the check.

```json
{
  "textureEdge": 2048,
  "textureRgbaBytes": 134217728,
  "unknownTextures": 0,
  "unsupportedTextureSlots": 0,
  "unsupportedUvSets": 0,
  "collapsedTextureTransforms": 0,
  "extraTextureRgbaBytes": 16777216,
  "normalChannelConflicts": 0,
  "textureTransferConflicts": 0
}
```

RGBA8 uses four bytes per texel. The estimate includes stored mip levels,
array layers, depth slices and cube faces. Actual GPU memory depends on
transcoding, runtime mip generation, resource sharing and device alignment.

Base color and emissive maps use sRGB. Normal, clearcoat normal,
metallic-roughness and occlusion maps use linear data. Sharing a packed
metallic-roughness map with occlusion is valid. If a file serves as both
color and data, separate the images. For an external data texture packed
as KTX2, put `texture.color = linear` in its `.cwimport` sidecar.

Notice checks only cover those filenames in the pack. Generated models or
projects with a shared credits file can also appear in this count. Review
the source terms separately.

To merge duplicate vertices set `mesh.deduplicate = true` in a model's
`.cwimport` sidecar or add `set mesh.deduplicate true` to the manifest.
This opt-in step runs before cache optimization and LOD generation. It
requires `mesh.optimize`, explicit normals and at most 16 vertex streams.
It compares every attribute and morph delta byte for byte, keeping seams
and different skin weights separate. Leave it disabled when vertex identity
or disconnected topology matters.

### Inspect a model from every side

Use `--turntable` with a packed resource path. This step opens a graphics
device. The ordinary audit stays on the CPU. In a source checkout run

```sh
ninja -C build/native cwpack cwpreview
./cw assets samples/gltf_scene/project/roots.txt --turntable models/WaterBottle.glb --gpu gl --out out/bottle
```

For a desktop SDK that includes `bin/cwpreview`, invoke the SDK's `cw` from
your project. Choose either `gl` (default) or `webgpu`. Rendering starts
after CPU validation and pack limits pass.

Open `turntable.png` for a contact sheet, then inspect the 12 individual
1080 × 1080 PNGs in `turntable/` at full size. Each step moves the camera
30 degrees around the loaded model with a camera-relative key light.
The thumbnail points to the 30-degree view. The model stays at its initial
pose. Draws use the sample and preview shader tables. Unsupported material
combinations that skip draws fail the run. Check `turntable/render.log`.
If the renderer reported missing shader states, the failure includes
`missingPrograms` and the path to `turntable/missing-programs.txt`.

Add `--against DIR` to verify a change against a previous turntable.
Use a baseline recorded with per-view SHA-256 hashes for the same model
path, backend and adapter. The command checks both sets of PNGs against
their reports. A missing or modified view fails with `ARTIFACT_CHANGED`.
Any difference in decoded RGBA pixels fails with `VISUAL_REGRESSION`.
Inspect `comparison.changes` in `assets.json` for each affected angle,
the two paths, changed pixel count, bounding box, largest channel
difference and its pixel coordinates. Exact comparisons work best on
the same machine with identical rendering settings.

Run `node tests/turntable-prune.mjs out/gate/prune-check` in a source
checkout on a graphics host. It checks GL and WebGPU against a model
with unused resources and a control with a deliberately changed tint.

### Compare rendering costs by angle

Use a reference turntable to catch more expensive draws even when all
pixels match. In the duplicate geometry test, both GL and WebGPU draw
12 extra triangles in one extra call at each angle. All 12 views match
the reference exactly.

Save these limits as `growth.json` and replace the sample model between
runs to test an edit.

```json
{
  "previewCallsGrowth": 0,
  "previewTrianglesGrowth": 0,
  "previewResourceBytesGrowth": 0,
  "previewTextureBytesGrowth": 0,
  "previewGeometryBytesGrowth": 0,
  "previewGpuMsGrowth": 0.1
}
```

```sh
./cw assets samples/gltf_scene/project/roots.txt --turntable models/WaterBottle.glb --gpu gl --out out/before
./cw assets samples/gltf_scene/project/roots.txt --turntable models/WaterBottle.glb --gpu gl --against out/before --limits growth.json --out out/after
```

Each `comparison.growth` entry reports the largest signed increase
(`actual`) and the previous value, current value and difference in
`rows`. Calls, triangles and median GPU milliseconds are subtracted at
matching angles before taking the largest difference. An increase at
90 degrees can fail even if the most expensive view at 180 degrees
stays unchanged. Resource bytes cover the whole loaded model once.
A negative value indicates savings.

These optional limits require `--against`. An overrun produces
`ASSET_BUDGET` with the affected angles and suggested repairs. A requested
metric without complete data fails with `incompleteComparison`. GPU timing
requires at least three distinct timed frames per angle on both runs.
Calibrate the time allowance with repeated unchanged runs on an idle
adapter. Omit the time limit on machines without timestamp queries.

The `turntable` report in `assets.json` lists the draw calls and submitted
triangles at each angle. `visible` counts pixels differing from the corner
background. `clipped` flags any such pixels in the outer three rows or
columns. Review those views for framing problems, especially with skinned
models whose rest bounds differ from the initial pose.

To check the preview in CI, save a file such as `limits.json` and add
`--limits limits.json` to the command above. These limits require
`--turntable MODEL`. Choose thresholds for your target adapter and backend.

```json
{
  "previewResourceBytes": 67108864,
  "previewTextureBytes": 50331648,
  "previewGeometryBytes": 16777216,
  "previewCalls": 8,
  "previewTriangles": 50000,
  "previewClippedViews": 0,
  "previewBlankViews": 0,
  "previewGpuMs": 0.75
}
```

The preview collects every timer result in a batch, including older
results returned alongside a newer one. Each `samples` entry is assigned
to its original angle using `renderFrame`. Missing timestamps do not
count as zero.

Compare `turntable.costs` across runs. Calls and triangles use the largest
count in any view. The loader estimates the combined CPU and GPU payload
added by the model and its dependencies in `load.resourceBytes`. Texture
formats can change that estimate across backends. Check `ktx2Target`
for the device's selected KTX2 transcode format when logged. For example,
the same texture can take roughly four times as much space in RGBA8 as
in BC7. Use `load.fileBytes` for
bytes read and `readMs`, `decodeMs` and `finishMs` for loader timings.
Measure peak VRAM separately.

Use `load.textureBytes` and `load.geometryBytes` to see which payload
grew, even if the other shrank. The preview takes differences of
`cw_res_stats.texture_bytes` and `geometry_bytes` around the load. For
your own game, call `cw_res_get_stats` before and after loading a model
to capture the same counters. Already resident shared images add no bytes.
The aggregate `bytes` counts glTF owners once. Individual subresource
sizes remain available for inspection.

Starting with v0.289, `load.accounting` is `gltf-owners-v1`. An older
baseline can still compare images and draw statistics. Recapture it for
memory comparisons. Otherwise `resourceBytesSaved` is null and a requested
memory growth limit fails with `incompleteComparison`.

After a 12-frame warmup, the preview renders nine orbits and saves the
last one. It waits five more frames for delayed timer results. Each view
lists distinct `samples` by original render frame and their median `gpuMs`.
A short draw can measure zero at the device's clock resolution.
`timedViews` counts angles with any samples and `medianGpuMs` takes the
median across those angles. The budget uses the **slowest angle's median**
and requires at least three samples at every angle.

GL requires timer queries and WebGPU requires timestamp queries. If timers
are unavailable or coverage is insufficient, `costs.previewGpuMs` is null.
Setting a timing limit then fails with `timerUnavailable` or
`insufficientSamples`. Omit that limit to check only the other costs.
On a preview budget failure, inspect `violations` and `repairs` in
`assets.json` for the model, relevant views and suggested fixes.
Profile the actual game separately for scene lighting, shadows and
post-processing.

### Generate missing UVs

If `./cw assets` reports `MISSING_UV` for `TEXCOORD_0`, try
`mesh.generate_uvs = true` in the model's `.cwimport` file. For an
existing source checkout, run `scripts/fetch-deps.sh --only xatlas` and
rebuild cwpack. The SDK includes the unwrapper in cwpack.

The importer uses xatlas to unwrap the triangle primitives missing UV0
together. It leaves authored coordinates alone. A cut can add vertices.
The importer copies vertex colors, normals, skin weights and morph data
to both sides of each cut before optimizing, simplifying and compressing.
Use `{"collapsedUvTriangles":0,"unmeasuredPrimitives":0}` as limits and
compare the vertex count and pack size before and after.

Generated coordinates give you a layout for baking or painting a new
texture. They cannot recover the placement of artwork made for lost UVs.
The generated atlas is separate from existing layouts. Use a separate
material if those layouts need different textures. For meshes missing
UV0, supply nondegenerate triangle lists with float positions and dense
attributes. Remove stale tangents and existing baked LODs before import.
UV generation, material merging, height and grounding are also available
in the editor's import settings.

### Remove unused material resources

To remove glTF material resources that no primitive needs, put
`mesh.prune_unused = true` in the model's `.cwimport` sidecar. For
example, for `models/sled.glb` use `models/sled.glb.cwimport`. Use
`set mesh.prune_unused true` in `roots.txt` to apply it to all models.

The importer starts from every mesh primitive, including meshes outside
the default scene. It follows material variants and animation pointers,
then keeps the textures, images and samplers those definitions use.
It retains fallback images alongside alternative texture formats.
The GLB writer drops unused embedded image data unless another resource
shares the buffer view. An external image still ships if another model
references it or the manifest lists it as a root. Source files stay intact.

Record a baseline with pruning off. Enable pruning, then compare on
the same graphics host in a new output directory.

```sh
./cw assets roots.txt --turntable models/sled.glb --gpu gl --out out/before
# Enable mesh.prune_unused on the model before running the second command.
./cw assets roots.txt --turntable models/sled.glb --gpu gl --against out/before --out out/after
```

Check `pruned` in the JSON result or in `imports.json` for removal counts
per model, including cache hits. The field is absent when nothing was
removed. Compare `comparison.packBytesSaved` for the entire pack and
`comparison.resourceBytesSaved` for the loaded preview. Negative values
mean the candidate grew. Repeat with `--gpu webgpu` and separate output
directories. The [turntable comparison](#inspect-a-model-from-every-side)
checks only the initial pose. Test animation and runtime material swaps
separately.

Pruning can change material and texture indices. Leave it off for assets
selected by index in game code or custom metadata. The importer ignores
`extras` and rejects unrecognized glTF extensions when pruning. It also
rejects invalid reachable references. Pruning runs before
[material merging](#merge-duplicate-materials). If either pass removes
or renumbers a material or texture named by a packed scene's `res(...)`
UID, the pack fails and identifies the original path.

### Merge duplicate materials

Put `mesh.merge_materials = true` in a model's `.cwimport` sidecar to
share identical materials within that file. Compare `totals.materials`
before and after packing. A limit such as `{"materials":24}` checks the
packed count. Fewer definitions can reduce material allocations. The
primitive count and draw count may stay the same.

The first definition wins. Object key order can differ, but names, metadata,
numeric spelling, texture indices and array order must match. Materials
targeted by `KHR_animation_pointer` stay independent. The importer updates
animation pointers, primitive material indices and `KHR_materials_variants`
mappings. It rejects material-level `MSFT_lod`.

Leave this off if your game relies on original numeric indices, modifies
identical materials independently at runtime or stores material references
in custom extensions or metadata.

### Fit a static model to scene units

To make a crate two units tall and put its base at Y = 0, add these
settings to `crate.glb.cwimport` next to the source file.

```text
mesh.height = 2
mesh.ground = true
```

Either setting works alone. Height scales the whole scene uniformly about
the origin. Grounding translates it vertically after scaling. Both are off
by default. Use `set mesh.height 2` in `roots.txt` only when every model
should have that height.

cwpack measures the referenced vertices after applying nested transforms.
It adds one parent node, preserving the original node indices and mesh
data. The packed model and its baked collision share that transform.
Check the collision report's minimum and maximum Y values to verify the fit.

Use a single scene with static geometry. The measurement uses the base
pose and ignores animation. Skins, explicit morph weights, sparse position
or index accessors and GPU instancing are unsupported. Height must be a
positive finite number and requires nonzero vertical extent.

### Bake a static collision mesh

Generate a physics mesh from the same packed positions and indices the
renderer uses. Pass the model's path inside the pack, including any alias.

```sh
./cw assets samples/gltf_scene/project/roots.txt --collision models/WaterBottle.glb --lod 2 --out out/bottle
```

Inspect `out/bottle/collision.png`. Cyan triangles face the camera and
orange triangles face away. This CPU thumbnail shows the collision surface
without textures. Check the bounds, triangle count, dropped triangles,
per-instance triangle ranges, actual LODs and SHA-256 in the `collision`
object of `assets.json`. A simpler level can bridge openings or change
contact points. Test the areas that matter in gameplay.

The default level is zero (original geometry). For each primitive the
baker uses the requested level or the coarsest available level if there
are fewer. It walks the default scene, falling back to the first scene.
It composes parent transforms, corrects winding on mirrored instances,
converts triangle strips and fans, drops triangles below Box3D's default
area threshold and welds coincident positions across texture seams.
Points and lines are ignored. Animation is not sampled. Skins, morph
targets, GPU instancing, Draco geometry and singular mesh transforms
are rejected. For skinned characters, [fit a ragdoll](guide:animation#fit-capsules-from-a-skinned-model)
with `cw assets --ragdoll MODEL --parts N`. Use a separate static proxy
for the other unsupported cases.

The generated `collision.cwm` sits beside the audit archive. To ship it,
copy the file into the project's asset tree, list its relative path in
the game's roots manifest and rebuild. Keep any required source notices
with the game. For example, if the packed path is `collision.cwm`, attach
it to an existing static body with

```c
cw_mesh3d mesh = cw_mesh3d_load("collision.cwm");
if (mesh.id) {
    cw_shape3d_def def = cw_shape3d_default_def();
    cw_shape3d shape = cw_shape3d_mesh(body, &def, mesh, (t3_vec3){1, 1, 1});
    if (!cw_shape3d_valid(shape)) cw_mesh3d_destroy(mesh);
}
```

Keep the mesh handle until all its shapes or their worlds are destroyed.
The model's node transforms are already baked. Apply any game placement
through the body. Share one mesh among multiple static bodies. For
memory-backed data use [cw_mesh3d_decode](api:cw_mesh3d_decode).

CWM1 contains four ASCII magic bytes, two little-endian uint32 counts
(vertices then triangles), XYZ float32 triples and zero-based uint32
index triples. Each count is limited to four million. Coordinate
magnitudes must be below 100,000 units and inside Box3D's world bounds.
The loader builds the acceleration structure at load time. Use the
default physics scale of one unit per meter for matching area thresholds.

### roots.txt and references

The manifest lists **roots**, and `cwpack` packs only what they reach: a glTF's external images, a scene's `[ext_scene]` sub-scenes and every `res(0x<uid>)` value in it, a localization project's catalogs and fonts. A main scene alone can be the whole manifest. Lines are `set <key> <value>` (a project-wide import setting), `<res path>` (a file beside roots.txt) or `<res path> = <source path>` (a source elsewhere, relative to roots.txt, or to the engine checkout when it starts with `@engine/`, as in `fonts/NotoSansJP.ttf = @engine/deps/fonts/noto-sans-jp.ttf`):

@include samples/gltf_scene/project/roots.txt

Per-file settings live in a sidecar, `<file>.cwimport`, with `key = value` lines (and the file's `uid`). `gltf_scene`'s ground texture becomes KTX2 with ETC1S compression:

@include samples/gltf_scene/project/textures/ground.png.cwimport

Settings the importers read: `texture.format` (`ktx2` or the source format), `texture.mode` (`etc1s` small, `uastc` high quality), `texture.quality`, `texture.effort`, `texture.mips`, `texture.color`; `mesh.optimize`, `mesh.orthogonalize_tangents`, `mesh.compress` (EXT_meshopt_compression), `mesh.lods` (target ratios, e.g. `0.5 0.2`), `mesh.lod_error`, `mesh.lod_uv_weight`; `audio.format`, `audio.bitrate`, `audio.complexity`; `font.subset`, `font.subset_chars`; `pack.compress` (pack entries: `zstd`, the default, `lz4`, `deflate` or `none`), `pack.level` (zstd 1..22, default 12; lz4 1..12, default 9).

### What the formats buy

- **KTX2** (Basis Universal) textures transcode on a worker at load time. GL selects BC7, ASTC 4×4, ETC2, BC3 or RGBA8. On core WebGPU, hardware devices with BC compression enabled use BC7 for textures with multiple mip levels and both base dimensions divisible by four. Compatibility mode, software devices, single-level images, unaligned images and devices without BC support use RGBA8. [cw_res_ktx2_target](api:cw_res_ktx2_target) reports the preferred format. Check [cw_res_texture_info](api:cw_res_texture_info) for the actual format and bytes of a loaded texture.
- **Compare GPU formats.** Run the [model preview](#inspect-a-model-from-every-side) with `--gpu webgpu`, then repeat with `CW_KTX2_TARGET=rgba8` and a fresh output directory. Compare `turntable.load.resourceBytes` and the 12 views. BC7 uses 16 bytes per 4 × 4 block, including a whole block for the smallest mips. The savings depend on how much of the model consists of eligible textures. On a BC-capable GPU, `node tests/model-bc7.mjs out/gate/bc7` checks the WaterBottle model against forced RGBA8, disabled BC support and compatibility mode.
- **Colour or data.** A texture is sampled as colour (sRGB, decoded to linear light: albedo, emissive, sprite, card and UI art) or as data (the texels are the values: normal, roughness, metalness, occlusion, height, masks), fixed when it loads: on GL it uploads into an sRGB or a linear format, on WebGPU into an sRGB or linear view of BC7 or RGBA8. As in three.js r187, a PNG or JPEG is data, and a KTX2 is what its file says: `cwpack` writes `texture.color` (`srgb`, the default, or `linear`) into its transfer function. A glTF decides for the images it shows from the material slot (base colour and emissive are colour, the rest data). For a colour image the game loads itself, call [cw_res_texture_set_srgb](api:cw_res_texture_set_srgb)`(path, true)` before the first load: it holds for the path's life, hot reloads included, and returns false when the texture is already loaded the other way. Setting `color_space` on the loaded texture before its first draw also works on both backends (since v0.93 GL uploads an uncompressed texture again in the new format at the next frame; before, GL kept the format of the load and such a texture drew washed out there), but for portable KTX2 results always set the colour space before loading. The `texture-color` gate reads all of these back on screen on GL and WebGPU.
- **meshopt** reorders vertices and indices for the GPU cache and compresses the buffers; decoding runs on the job pool. `mesh.lods` adds simplified index buffers that share the full mesh's vertices ([cw_mesh](api:cw_mesh)); [cw_gltf_instance_auto_lod](api:cw_gltf_instance_auto_lod) picks the coarsest level whose error stays under a pixel budget on screen.

### Compressed files

A file whose name ends in `.zst` (a zstd frame) or `.lz4` (an lz4 frame) loads as the file without that suffix: `cells/3_4.cell.zst` is a `.cell` resource. It is decompressed on the job pool with the decode (natively the read happens there too), so a cart can ship compressed files with no help from its host, and the stats count the packed bytes read. The zstd and lz4 command line tools, Node's `zlib.zstdCompressSync` and `cwpack` all write these. [cw_decompress](api:cw_decompress) and [cw_decompress_block](api:cw_decompress_block) decompress a buffer yourself, on any thread. zstd decodes at roughly 1 GB/s natively, lz4 several times faster; both decoders are BSD licensed (see `NOTICE`).

### Outputs

Every output is byte-identical for identical input:

- `DIR/assets/...`: the packed files plus `res.index`. This is a cart's asset directory.
- `--pak FILE`: the native `.cwpak`, one file with a sorted index (binary search lookup), each entry raw or compressed whole (zstd by default), kept compressed only when that saves a tenth. Entries decompress outside the pack's lock, so background reads decompress in parallel. The native platform mounts `<executable>.cwpak` automatically.
- `DIR/manifest.json`: the wasmcart cart-directory manifest, so a web cart can load files lazily over HTTP.
- `DIR/sources.txt`: every file read (what hot reload watches); `--depfile` for the build system.

Imports are cached in `.cwcache/` beside roots.txt, keyed by importer version, the settings it reads and every input byte, so a rerun only imports what changed. A missing reference or failed import exits 1 naming the file.

## Hot reload

In a native dev build an app made with `PACK` knows its own `cwpack` command. One line starts watching:

@include samples/gltf_scene/main.c#hotreload

Every few frames the engine checks the recorded sources; when one changed it reruns `cwpack` (incrementally), remounts the pack and reloads every loaded resource whose packed bytes changed, in place. Handles stay valid, [cw_res_version](api:cw_res_version) goes up, and glTF instances are rebuilt from the new template while keeping their transform and parent. Code that cached something derived from a resource compares versions. [cw_res_reload_from_memory](api:cw_res_reload_from_memory) does the same with bytes pushed by the editor or romdev, in a cart too. Code hot reload is separate: the `cwhot` host swaps a rebuilt game module while the tree and resources stay alive (`samples/hot_demo`).
