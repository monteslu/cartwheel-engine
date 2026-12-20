# cartwheel for coding agents

Read this first. It is an index: each section points at the header or guide that holds the detail. The headers in
`include/cartwheel/` are the API reference (every comment there is current); the guides are in `docs/guides/`. In
a prebuilt SDK both sit at the same paths under `deps/cartwheel-sdk/<platform>/`.

cartwheel is a 2D and 3D game engine in C. One game source builds as a native program (Linux, Windows, macOS,
Android) and as a wasmcart cart (`.wasc`) that draws with WebGPU where the host has it and GL elsewhere. The 3D
renderer is three.c, the three.js r187 API in C: materials, lights, cameras and glTF behave as in three.js r187.

## Start here

Do not start from a blank file. Start from the template, or from the example game closest to what you were asked
for, and replace its gameplay and art.

- **Desktop SDKs** from v0.259.0 include four editable projects. Run
  `node "$SDK/tools/cw.mjs" new launch-pad --template platformer_3d`, then
  `node "$SDK/tools/cw.mjs" test launch-pad/cw.json`. Check `last.state` for a jump and pickup.
  See [the SDK guide](docs/sdk.md#create-a-game-with-a-desktop-sdk) for prerequisites and cart packaging.
- **The template:** <https://github.com/monteslu/cartwheel-starter>. A small four-player game with the title,
  join, pause and settings screens, saves, button prompts, an autopilot build, tests on GL and WebGPU and release
  CI already wired. It builds against the prebuilt SDK, so only the game compiles. Its `AGENTS.md` describes its
  scripts (`./build.sh`, `./run.sh`, `./test.sh`, `./shot.sh`, `./programs.sh`, `./release.sh`).
- **The closest working game:** the table below. Copy systems (a camera rig, an AI, a race course pipeline), never
  art or names.

### Game archetypes

Every game here is complete, runs on GL and WebGPU, and has its own gates. Paths are in each repository's
`games/` directory; each repository's README describes every game and most games have their own README.

| Game type | Game | Repository | Worth copying |
|---|---|---|---|
| kart racer on looping tracks | racer | [cartwheel-examples](https://github.com/monteslu/cartwheel-examples/tree/main/games/racer) | track mesh and collision from one sweep, drift and mini-turbo, items, computer drivers, split screen, a contact shadow under each kart |
| downhill bike racer | bikemesa | [cartwheel-examples](https://github.com/monteslu/cartwheel-examples/tree/main/games/bikemesa) | a 2D physics bike in a 3D world, crash ragdoll, four lanes of split screen, an idle seat that does not hold the start |
| vertical shooter | chromite | [cartwheel-examples](https://github.com/monteslu/cartwheel-examples/tree/main/games/chromite) | wave scripts, a score chain, every blast a light (clustered lighting), a reflection probe for chrome, mouse, keys, pad and touch |
| car combat (demolition derby) | derby | [cartwheel-examples](https://github.com/monteslu/cartwheel-examples/tree/main/games/derby) | Box3D vehicles, damage that changes handling, hit stop with pad rumble instead of shake, per-player HUD in split screen |
| arena team sport | pugball | [cartwheel-examples](https://github.com/monteslu/cartwheel-examples/tree/main/games/pugball) | team AI, ball physics, unlocks, 1v1 to 3v3 with CPU fill |
| bomber arena | bomberdude | [cartwheel-examples](https://github.com/monteslu/cartwheel-examples/tree/main/games/bomberdude) | an integer-only simulation (identical on every host), CPU rivals, a floating touch stick |
| climbing time trial | spout | [cartwheel-examples](https://github.com/monteslu/cartwheel-examples/tree/main/games/spout) | weather that changes the rules, par times and medals, HUD kept off the play area |
| split-screen arena shooter | arenafps | [more-cartwheel-examples](https://github.com/monteslu/more-cartwheel-examples/tree/main/games/arenafps) | navmesh bots with human-like aim error, CSG arenas, first-person weapons, aim assist, mesh decals for bullet holes |
| beat 'em up | brawler | [more-cartwheel-examples](https://github.com/monteslu/more-cartwheel-examples/tree/main/games/brawler) | one shared screen for four, ragdoll knockdowns and get-ups, bosses with tells and phases, decals |
| 3D co-op platformer | coopplatformer | [more-cartwheel-examples](https://github.com/monteslu/more-cartwheel-examples/tree/main/games/coopplatformer) | a shared camera that frames every player, a bubble that carries a lagging player, abilities that open the way |
| dungeon crawler | crawler | [more-cartwheel-examples](https://github.com/monteslu/more-cartwheel-examples/tree/main/games/crawler) | generated mazes, spawners with 100+ monsters, keys and doors, an arrow that shows a lost player the way |
| versus fighter | fighter | [more-cartwheel-examples](https://github.com/monteslu/more-cartwheel-examples/tree/main/games/fighter) | frame data, input buffer, motion inputs, hitboxes, training mode, resident fighters on the select screen |
| twin-stick horde shooter | hordeshooter | [more-cartwheel-examples](https://github.com/monteslu/more-cartwheel-examples/tree/main/games/hordeshooter) | hundreds of enemies, timed power-ups, a yard redesigned for weak GPUs (baked floor, blob shadows) |
| wave racer | jetski | [more-cartwheel-examples](https://github.com/monteslu/more-cartwheel-examples/tree/main/games/jetski) | a craft that rides the drawn water (`cw_water_sample_at`), procedural rider pose, ramps, buoy courses, generated terrain |
| party board game | partypack | [more-cartwheel-examples](https://github.com/monteslu/more-cartwheel-examples/tree/main/games/partypack) | a board with eleven mini-games behind one interface, CPUs and people read through the same input |
| sailing and naval | pirates | [more-cartwheel-examples](https://github.com/monteslu/more-cartwheel-examples/tree/main/games/pirates) | shared-screen ships on the water, baked lightmaps, Auto quality down to Very Low for handhelds |
| flight combat | skyfighter | [more-cartwheel-examples](https://github.com/monteslu/more-cartwheel-examples/tree/main/games/skyfighter) | a flight model, guided missiles and flares, terrain missions, a jet that breaks into Box3D pieces |
| downhill sliding racer | tuxracer | [more-cartwheel-examples](https://github.com/monteslu/more-cartwheel-examples/tree/main/games/tuxracer) | courses on PBR terrain, sliding on Box3D, cascaded shadows, instanced forests |
| tower defense | towers | [even-more-cartwheel-examples](https://github.com/monteslu/even-more-cartwheel-examples/tree/main/games/towers) | thousands of creeps, build pads laid out as the face buttons, maps checked in CI (path, pads, grounding, a bot clear) |
| pinball | pinball | [even-more-cartwheel-examples](https://github.com/monteslu/even-more-cartwheel-examples/tree/main/games/pinball) | a swept, substepped ball solver that never tunnels, flippers, modes, nudge and tilt |
| skateboarding | skate | [even-more-cartwheel-examples](https://github.com/monteslu/even-more-cartwheel-examples/tree/main/games/skate) | tricks that link into combos, grinds and manuals, lightmapped parks, split screen |
| 2D exploration platformer | lanternfall | [even-more-cartwheel-examples](https://github.com/monteslu/even-more-cartwheel-examples/tree/main/games/lanternfall) | the 2D renderer: lit sprites, soft shadows, bounced light; abilities that open a large map |
| physics destruction | destructo | [even-more-cartwheel-examples](https://github.com/monteslu/even-more-cartwheel-examples/tree/main/games/destructo) | thousands of Box3D blocks that break, chain reactions, instant replay |
| third-person action adventure | emberthrone | [even-more-cartwheel-examples](https://github.com/monteslu/even-more-cartwheel-examples/tree/main/games/emberthrone) | lock-on sword fights with stamina, one connected terrain world, a drop-in second player |
| match-three | jewels | [even-more-cartwheel-examples](https://github.com/monteslu/even-more-cartwheel-examples/tree/main/games/jewels) | a calm untimed board, controller and touch, gems ray traced per pixel |

## How a game is laid out

| Path | What |
|---|---|
| `src/main.c` | `cw_main` returns a `cw_app_desc`: `init`, `fixed_update` (60 ticks a second, the simulation), `render` (HUD) |
| `*.cwscene` | the world as scene files: nodes and their properties ([scenes](docs/guides/scenes.md)) |
| `project.cwproj` | name, input map (`input.<action> = key:space, pad:south`), render size, export presets ([app-platform](docs/guides/app-platform.md)) |
| `roots.txt` / `assets/` | what gets packed into the game; scenes reach the rest ([resources](docs/guides/resources.md)) |
| `programs/<app>.txt` | the three.c program table: every material, light and shadow state the game draws ([Program tables](docs/guides/rendering-3d.md#program-tables)) |
| `tests/gates.json` | the gates: runs of the cart on romdev, GL and WebGPU, that must agree ([testing](docs/guides/testing.md)) |
| `art/` | the cart's pictures for launchers, named by `art = art` in `project.cwproj` ([Cart art](#cart-art-what-launchers-show)) |
| `<app>_auto` | the same game with an autopilot: the gates, screenshots and soaks run it |

The game shell (`cartwheel/shell.h`, [game-shell](docs/guides/game-shell.md)) gives every game its title, player
join, pause, settings (graphics, audio, controls), saves and split screen. Write gameplay and art, not menus.

## The APIs most games use

Each line names the header; the examples compile against it.

**App and scene** (`scene_file.h`, `scene.h`):

```c
static void init(void *u) { cw_project_load_input(); /* cw_shell_init(...) */ }
static void fixed_update(void *u, double dt) { if (!cw_shell_update()) return; /* gameplay */ }
cw_app_desc cw_main(int argc, char **argv) {
  static cw_app_desc app = { .width = 1920, .height = 1080, .debug = true, .init = init, .fixed_update = fixed_update };
  return cw_scene_app("main.cwscene", &app);
}
cw_node level = cw_node_get(cw_tree_root(cw_scene_app_tree()), "Level");
cw_node box = cw_node_new("MeshInstance3D", "Crate");
cw_node_set(box, "primitive", cw_val_enum("BOX"));
cw_node_add_child(level, box);
cw_node3d_set_position(box, (t3_vec3){ 0, 0.5f, 0 });
```

**Camera** (`scene.h`, node `Camera3D`; split screen `shell.h`): a `Camera3D` node with `fov`, `near`, `far`;
`cw_node3d_look_at(cam, target, (t3_vec3){ 0, 1, 0 })`. One view per player: `cw_shell_split(NULL, cameras)`.
Follow cameras ease (a critically damped spring); they never shake.

**Board games, picking and cursors** (`pick3d.h`, `cursor.h`, `coplanar.h`; [Picking and projection](docs/guides/rendering-3d.md#picking-and-projection), [Cursors between targets](docs/guides/input.md#cursors-between-targets)): `cw_pick3d_canvas(tree, canvas_px, &(cw_pick3d_filter){ .group = "pieces" }, &hit, 1, NULL)` is the piece under the mouse or a finger, in whichever split-screen view it is; `cw_camera3d_world_to_screen` places a label over a 3D point (never write your own `project()`). A Camera3D with `projection = ORTHOGONAL` and `size` views a board square on. `cw_cursors_step(cur, player, stick)` hops each player's cursor between any set of spots (squares, cards, cities) by their own picture's directions; `cw_cursors_point` moves it where the pointer is. Flat pieces laid on a board: `cw_coplanar_separate_ex(root, 0.002f, &left, CW_COPLANAR_UNSHARE)` once the board is built, so nothing z-fights. Card faces: draw each into a 2D render target (`cw_target_create`, `cw_r2d_begin` with `.target`) and put `cw_target_texture3d(face)` on the card's material map; it follows every 2D pass into the target (no SubViewport per face). A ghost preview of a move: MeshInstance3D `opacity = 0.35` (one `+trans` program state per material state; never clone materials by hand). Clicks and taps: `cw_input_pointer_channel(true)` in init and `cw_input_pointer()` in `fixed_update` (never the raw mouse), so a match won with clicks records, replays and hashes. Credits and How to play: `cw_shell_desc.title_items` with `draw_page`. A test or autopilot start: in `cw_shell_desc.menu_update`, never in a scene app's `fixed_update`, which the paused tree does not call at the title (the shell's pause rule).

**Lights and shadows** (nodes `DirectionalLight3D`, `OmniLight3D`, `SpotLight3D`; `lighting.h`;
[Lights and shadows](docs/guides/rendering-3d.md#lights-and-shadows)): `shadow = true` casts.
A sun covering a level uses cascades: `shadow_cascades = 4`, `shadow_distance = 200`. A single-map sun's
`shadow_far` is the shadow camera's depth from the light, not a view distance.

**Materials and meshes** (node `MeshInstance3D`: `primitive` or `mesh`, `color`, `roughness`, `metalness`,
`emissive`, `cast_shadow`, `receive_shadow`; three.c `t3_mesh_standard_material_new` from code). Characters:
`skin_shading.h`, [Characters](docs/guides/rendering-3d.md#characters-skin-gltf-materials-faces).

**A surface of your own** (a dissolve, triplanar rock, wind on vertices, a force field, lava, toon ramps): never
write a material from scratch and never give up the engine's lighting for it. Write a surface (`surface.h`,
[Writing your own surface](docs/guides/rendering-3d.md#writing-your-own-surface)): `shaders/<name>.mjs` exports
`name`, `params` and `surface()` returning only what it changes (`color`, `normal`, `roughness`, `metalness`,
`emissive`, `opacity`, `mask`, `position`, `output`); C registers the same parameter list
(`cw_surface_register`), puts it on materials (`cw_surface_apply`) and sets values (`cw_surface_set_float`,
`cw_surface_set_global` for time and wind); `# extend: ../shaders/<name>.mjs` in `programs/<app>.txt`, then
`./programs.sh`. Clustered lamps, cascades, probes, fog and decals keep working on it. `samples/custom_surface`
has three.

**glTF** (`resource.h`, [resources](docs/guides/resources.md)):

```c
cw_res r = cw_res_load("res://models/hero.glb", 0);
t3_object *hero = cw_gltf_instantiate(r);      /* shares geometry and materials; own skeleton */
t3_object_add(cw_node3d_object(level), hero);
t3_release(hero);                               /* the parent holds it */
```

**Bones** (`skeleton.h`, [Skeleton3D and BoneAttachment3D](docs/guides/animation.md#skeleton3d-and-boneattachment3d)): a `Skeleton3D` node under the model's node gives bone names, rest and pose (`cw_skeleton3d_find_bone`, `cw_skeleton3d_set_bone_pose`, `cw_skeleton3d_bone_global_transform`); a `BoneAttachment3D` under it with `bone_name = "Hand"` carries a sword or a hat with no lag. Hair, braids, beards, tails and coat tails that swing: a `SpringBone3D` under the model with a `SpringBoneChain3D` per chain and `SpringBoneCollision3D` spheres and capsules on the body ([Hair, tails and coats](docs/guides/animation.md#hair-tails-and-coats-springbone3d)); feet, reaches and look-ats are the other skeleton modifiers (`ik.h`).

**Thousands of copies** (`multimesh.h`, [MultiMeshInstance3D](docs/guides/rendering-3d.md#many-copies-of-one-mesh-multimeshinstance3d)): a `MultiMeshInstance3D` with a MeshInstance3D child as the stamp; `cw_multimesh_set_instance_count`, then write `cw_multimesh_transforms` and `cw_multimesh_touch`; `chunk_size` metres per culled cell (0 for a swarm rewritten every tick).

**Render to a texture** (`subviewport.h`, [SubViewport](docs/guides/rendering-3d.md#rendering-to-a-texture-subviewport)): a `SubViewport` node with `camera = "../Level/SecurityCam"` (a view of this world) or `scene = "portrait.cwscene"` (a world of its own); show it with `texture = "viewport://Name"` on any 2D node or UI control, or `viewport_texture` on a MeshInstance3D. `update_mode = WHEN_VISIBLE` for a monitor, `ONCE` for a still.

**A world behind the scene** (`backdrop.h`, [Backdrops](docs/guides/rendering-3d.md#backdrops-worlds-behind-the-scene)): a `Backdrop` node with `scene = "stage.cwscene"` draws that world (its own camera, lights, sky, volumetric fog) behind the scene in place of its background; `opacity` cross-fades two (`cw_backdrop_set_opacity`), `order` stacks them; 0 costs nothing; the post chain runs over the composite. `environment = true` makes its world the scene's reflections (glossy roads, water); PostProcess `ssr_backdrop` adds sharp screen-space reflections of it. Every Backdrop is prewarmed at the end of the warm-up (an `environment` one captured and filtered then too), so its first fade-in builds nothing; one added later takes `cw_backdrop_prewarm`. A post pass the game turns on later (SSR, `ssr_backdrop`, SSGI with a style) takes `cw_post_prewarm(pipeline, &settings_it_will_use)` in `init`.

**Physics** (`physics_nodes.h`, [physics](docs/guides/physics.md)): `StaticBody3D`, `RigidBody3D`,
`CharacterBody3D` and `Area3D` nodes with collision shapes in the scene. A player:
`cw_node_set(p, "velocity", cw_val_vec3(vx, vy, vz)); cw_character3d_move_and_slide(p, (float)dt);` then read
`on_floor`. Pickups: `cw_connect(area, "body_entered", area, NULL, on_enter, NULL, 0)`. Vehicles `vehicle3d.h`,
ragdolls `ragdoll.h`, navigation `nav.h` (3D navmeshes) and `nav2d.h` (2D grids, flow fields, agents on tile maps).

**Animation** (`anim.h`, nodes `AnimationPlayer` and `AnimationTree`, [animation](docs/guides/animation.md)):
a character's animation logic is text in its scene, never a tool's output. Clips come from the glTF
(`cw_anim_from_t3_clip`, added to the player) or from `[animation]` sections; the blend graph is an `[animtree]`
section, one statement per line:

```text
[node name="Anim" parent="Model" type="AnimationPlayer"]
[node name="Tree" parent="." type="AnimationTree"]
player = "../Model/Anim"

[animtree tree="Tree"]
clip name="idle" anim="idle"
clip name="run" anim="run"
blend1d name="move" param="speed" sync=true
point of="move" node="idle" x=0
point of="move" node="run" x=6
clip name="jump" anim="jump"
machine name="body"
state of="body" name="ground" node="move"
state of="body" name="jump" node="jump"
transition of="body" from="ground" to="jump" xfade=0.06 if="!floor"
transition of="body" from="jump" to="ground" xfade=0.1 if="floor"
clip name="swing" anim="attack"
oneshot name="top" base="body" shot="swing" param="attack" fadein=0.08 fadeout=0.15 bones="Spine+"
root node="top"
```

```c
cw_node tree = cw_node_get(hero, "Tree");
cw_animtree_set_param(tree, "speed", speed);          /* every tick, in fixed_update */
cw_animtree_set_param(tree, "floor", on_floor ? 1 : 0);
if (attack_pressed) cw_animtree_set_param(tree, "attack", 1);   /* one set = one swing over the running legs */
const char *state = cw_animtree_sm_current(tree, cw_animtree_find(tree, "body"));
```

`layer` (base, over, param, bones) holds a pose on masked bones (`bones="Spine+"` = Spine and everything below it)
while the rest keeps playing; a statement the format does not know is a load error with the line. Look at a running
tree with the debug requests `animtree <path>` and `animtree_text <path>`. Hit windows and footsteps are event keys
on the clip (`cw_anim_add_event`, `cw_animtree_on_event`), not tick tables.

**One set of clips for every character** (`retarget.h`, [retargeting](docs/guides/animation.md#retargeting)): a model
without clips gets another model's, baked onto its own skeleton when the project is packed. Put a sidecar beside
the model, `models/guard.glb.cwimport`:

```text
retarget.source = models/hero.glb
retarget.clips = walk=Walk run=Run attack=Slash
retarget.plant = walk run
retarget.map.left_hand = Wrist_L
```

Bone names are matched by themselves for Mixamo, VRM, Unreal, Rigify and Biped rigs and plain names with a side
(`UpperLegL`); `retarget.map.<slot>` and `retarget.source_map.<slot>` name what they miss (the pack stops and says
which slot). `retarget.plant` takes the slide out of planted feet; walk the character at
`-cw_anim_ground_velocity(clip, &pose, left_foot, right_foot, true).z` times its scale and its feet stay where they
land. The same at load from C is `cw_retarget_clip`.

**Input and prompts** (`input.h`, `prompt.h`, [input](docs/guides/input.md)):

```c
cw_action jump = cw_action_find("jump");               /* project.cwproj: input.jump = key:space, pad:south */
if (cw_action_just_pressed(player, jump)) { /* ... */ }
float x = cw_input_axis(player, left, right);
cw_prompt_text(font, "{jump}: hop the gap", player, pos, size, color, CW_ALIGN_LEFT);  /* draws the player's button */
cw_input_rumble(player, 0.8f, 0.4f, 120);             /* hits and blasts: the pad, never the camera */
```

**Computer players** (`input.h`, `shell.h`, [CPU seats](docs/guides/input.md#actions-set-by-the-game-cpu-seats)): `cpu_seats = true` in
`cw_shell_desc` offers each seat on the join screen as a person or a CPU at Easy, Normal or Hard (`cw_shell_seat_cpu(seat, &level)`);
a CPU presses its seat's actions in `fixed_update` with `cw_input_set_actions(seat, values, n)`, so the rules read every seat
through `cw_action_*` and recordings, replays and the input hash carry its moves. Never feed a CPU by writing game state directly.
More people than pads (up to eight, turn-based): `hot_seats = true` and `cw_shell_set_turn(seat)` each turn hands the free pads to
that seat (`cw_input_assign_pads`).

**Hex boards** (`hex.h`, [hex grids](docs/guides/hex-grids.md)): `cw_axial` hexes, neighbours, distance, rings, lines,
rotation, `cw_hex_to_world` / `cw_hex_from_world` for a pointy or flat layout, and `cw_hex_map` for a board's contents.

**Game-tree search** (`search.h`, [game search](docs/guides/game-search.md)): a CPU for a turn-based game over callbacks
(legal moves, apply, whose turn, terminal, per-player evaluate, chance outcomes). Minimax (alpha-beta, iterative deepening,
a transposition table, max-n or paranoid for 3-4 players) or MCTS for chance and more players. `cw_search_start(s, &state)`
when the CPU's turn begins, `cw_search_step(s, 2.0f, 4000)` each tick until it returns true, then `cw_search_result`;
press the move through `cw_input_set_actions`. Same seed and node budget, same move, however it is split over ticks.
`cw_search_level_options(level, kind, &o)` maps the shell's CPU levels to seeded mistakes and budgets.

**Audio** (`audio.h`, [audio](docs/guides/audio.md)): `cw_sound s = cw_sound_load("res://sfx/hit.wav", NULL);`
`cw_audio_play(s, &(cw_play_desc){ .bus = cw_shell_sfx_bus() });` music on `cw_shell_music_bus()`; 3D sound and
reverb zones in the guide. In a scene: `AudioStreamPlayer`, `AudioStreamPlayer2D`, `AudioStreamPlayer3D` nodes
(`stream`, `autoplay`, `loop`, `bus`, signal `finished`; `audio_nodes.h`).
Tempo with the pitch kept (music faster or slower in the same key): `cw_voice_set_tempo(v, 1.25f)`, stems together with
`cw_voices_set_tempo(stems, 5, t)`; `cw_voice_frames_played` stays the song position at any tempo.

**Story, voice and cinematics** (`story.h`, `speech.h`, `director.h`, [story-voice-director](docs/guides/story-voice-director.md)):
write scenes, choices, flags, stats and bark pools as a text script, `node tools/story-compile.mjs main.story -o assets/main.cwstory --lines out/lines.json`;
voice them ahead of time, `node tools/speech-bake.mjs out/lines.json -o assets/main.cwspeech --kokoro <node_modules> --asr` (Kokoro from node, no Python).
`cw_story_play(st, "intro")`, `cw_story_tick` in `fixed_update`, `cw_story_draw` in `render` (subtitles, choices, pad-only skip);
`cw_story_bark(st, "boss.phase2")` over gameplay; faces speak with `cw_face_new(model, NULL)` + `cw_speech_drive_faces`. Cinematic shots:
`cw_director_cut(d, &(cw_shot){ .type = CW_SHOT_PUSH, .subj = { boss }, .nsubj = 1 })` with the game's subjects (eyes, chest, feet, facing) set
every frame; a close-up re-solves when someone walks into it; the camera never shakes.

**Gameplay nodes** (`gameplay.h`, `curve.h`, [gameplay nodes](docs/guides/gameplay-nodes.md)): do not hand-roll these.
`Timer` (`wait_time`, `one_shot`, `autostart`, signal `timeout`; counts fixed ticks). `Path3D` / `Path2D` with a
`PathFollow3D` / `PathFollow2D` child (`progress`, `speed`, `loop`; `cw_curve_*` in C: sample by distance, nearest
point). `SpringArm3D` for a follow camera that does not go through walls. `VisibleOnScreenNotifier3D` / `2D`
(`screen_entered`, `screen_exited`). What is inside an area: `cw_area3d_overlapping_bodies(area, out, cap)`.

**Saves** (`save.h`, `shell.h`, [saves](docs/guides/saves.md)): the shell keeps the game's struct beside the settings
(`game_save_size`); grow that struct only at its end and old saves keep loading. A changed layout needs
`game_save_version` + `game_save_migrate`. Several records: `game_save_slots` and `cw_save_read` / `cw_save_write`.

**Text and HUD** (`render2d.h`, `ui.h`, [ui](docs/guides/ui.md)): in `render`, `cw_r2d_begin(NULL)`, then
`cw_r2d_text(cw_ui_font_sans(), "3 laps", pos, &(cw_text_style){ .size = h * 0.03f })`, `cw_r2d_end()`, then
`cw_shell_draw()`. Lay each player's HUD inside `cw_shell_player_rect(i)`.

**Quality presets** (`quality.h`, [Graphics settings and presets](docs/guides/rendering-3d.md#graphics-settings-and-presets)):
five presets (Very Low to Ultra) plus Auto, the default: a game that names no quality starts on Auto, which the engine
measures every frame by itself. `cw_quality_auto(true, 16.6f)` sets its frame budget; a preset the game sets
(`cw_quality_set(q, false)`) turns it off, so set none unless the game needs one;
`cw_quality_on_change(fn, user)` re-applies a game's own levers; `cw_quality_count(n, "density")` and
`cw_quality_density()` thin scenery; `cw_gfx_effective(CW_GFX_EFFECTS)` says what is drawn now.

**Effects** (`explosions.h`, `particles.h`, `decals.h`, [explosions](docs/guides/explosions.md)):
`cw_explosion_fire(node)`; drive rumble with `cw_explosion_shake(tree, at)`.

**Looks** (`look.h`, [Looks](docs/guides/rendering-3d.md#looks-restyling-the-picture)): restyle the 3D picture as
glowing ASCII, half blocks, one-bit dithering or a shader of your own, two at a time blended by weight:
`cw_look a = cw_look_new(&d)` (from `cw_look_default(CW_LOOK_ASCII)`), then
`cw_pipeline_set_looks(cw_pipeline_of(tree), a, b, t, &(cw_look_mix){ .blend = CW_LOOK_WIPE })`; HUD panels stay
readable with `cw_pipeline_set_look_boxes`. A look with `stage = CW_LOOK_STAGE_DISPLAY` is drawn last on the finished
frame (a dither there is exactly two colours on screen); the dither's tone options (`hue_value`, `grey_gain`,
`sharpen`, `outline`, `gamma`) and `output_pixels` make a crisp one-bit picture (`samples/looks_onebit`). Shell menus
show the selection by shape for such a game: `cw_shell_desc.selection = CW_SHELL_SELECT_INVERSE`. Make looks in `init`: the warm-up prewarms them, so a style change into one costs no frame (a look made later: `cw_look_prewarm`).

**Debug channel** (`debug.h`, [debug-channel](docs/guides/debug-channel.md)): publish what a test reads, and
answer requests:

```c
cw_debug_i32("game.score", &score);                  /* a debug field: gates compare it across hosts */
cw_debug_command("level", "level <n>: start level n", cmd_level);
static void cmd_level(int argc, const char **argv, cw_reply *r) { want_level = argc > 1 ? atoi(argv[1]) : 1;
  cw_reply_printf(r, "{\"level\":%d}", want_level); }   /* set state; the work happens over the next ticks */
```

A test switch (a gate's `env`, a control) is read with `cw_test_env("NAME")` where it acts, from frame 2: a cart host
delivers it with its first request, so a variable read in `init` or the first frame runs unset there and the run fails.

## Build, run, check

In the starter (and every games repository built the same way):

| Step | Command |
|---|---|
| build native + cart | `./build.sh` (dev carts by default: no ThinLTO, no wasm-opt, a code change relinks in about a second) |
| play | `./run.sh` |
| the gates | `./test.sh` |
| a screenshot | `./shot.sh` then look at `out/shot.png` |
| program table | `./programs.sh` after a new material, light setup or preset-dependent content |

In an engine checkout: `scripts/fetch-deps.sh`, then `DEV=1 scripts/build.sh <app>` for the edit loop (a release
build is `scripts/build.sh`); `node tests/gate.mjs <gate> --hosts romdev --gpu both`. The SDK carries the same `tools/`
and `tests/gate.mjs`.

**Every check that runs the cart goes through romdev** (the MCP server on 127.0.0.1:7331; send
`x-romdev-session` on every call). Send ranges, never loops: one call steps many frames on an input schedule; never
one request per frame or per press.

```text
loadMedia({platform:'wasmcart', path:'build/cart-wgpu/carts/mygame.wasc', wgpu:true})   // wgpu:false runs it on GL
input({op:'timeline', timeline:[{frame:60, buttons:['start'], until:64},
                                {frame:120, buttons:['right','south'], until:400}], untilFrame:900})
frame({op:'screenshot', path:'out/f900.png'})          // then LOOK at it
wasm({op:'debugState'})                                 // the game's debug fields
wasm({op:'command', text:'quality verylow'})            // a debug request (costs one frame)
frame({op:'step', frames:600})                          // a range with no input
host({op:'shutdown'})                                   // when done
```

`tools/run-cart.mjs --host romdev --app <app> --frames N --input script.json --start-cmds "@300 quality low"`
does the same from a script (`--gpu gl --dual-gl` for the GL leg), and the gates use it.

Checks a game should run (all shipped in the SDK under `tools/`):

- `node tools/check-prompts.mjs src *.cwscene`: no text names a button.
- `node tools/check-art.mjs build/cart-wgpu/carts/<game>.wasc`: the cart's title and launcher art are all there, the
  right shapes and sizes (then look at the cover for the game's name: no tool reads it).
- `node tools/check-text.mjs tests/<game>-text.json`: every screen's text is at or above the size floor (on romdev).
- No strobe: a flash meter of the game's own. `tools/flash-check.mjs` reads every frame and romdev cannot hand frames
  over in ranges yet, so until it can a game measures each effect that can flash (a damage tint, a muzzle light, a
  blast's light) where it draws it: the value it draws each frame, a flash for every pair of opposing changes of 0.1 or
  more, and the most flashes in any one second, published as debug fields (`fl.<effect>_flashes`, `fl.<effect>_peak`)
  and read over a ranged romdev run. A gate holds them to at most 3 flashes a second; its control (the effect switched
  on and off every few ticks) must fail.
- `CW_PROJECT_ROOT=. node <sdk>/tests/gate.mjs --hosts romdev --gpu both`: the game's `tests/gates.json` on the cart,
  GL and WebGPU.
- `node tools/programs.mjs <app>`, then `node tools/programs.mjs --carts <app>`: the program table covers every
  preset, a preset switched in play, and the cart's own states.

## Cart art: what launchers show

A `.wasc` carries its own pictures (the manifest's `art`), and launchers (play.wasmcart.org, ES-DE, RetroArch, a
player's library) show them before the game runs. A cart without them is a blank tile: a game is not done until its
cart has them. This is separate from the art inside the game.

- **Wire it.** In `project.cwproj`: `art = art` (a directory relative to the project), `title = "Sunlit Isles"`,
  `description = "..."`, `author = "..."`. `cw_add_app` reads those keys for the app the project names (`app`); any
  other app passes them itself: `cw_add_app(mygame SOURCES ... ART art TITLE "..." DESCRIPTION "..." AUTHOR "...")`.
  `ART` takes one directory (relative to the calling CMakeLists.txt, or absolute; a path that is not a directory stops
  the configure). The cart build hands it to `wasmcart-pack --art`: the pictures go under `art/` in the `.wasc`,
  outside the assets (the game never loads them), and the manifest gets `art`, `title`, `description` and `author`.
  Native builds and exports do not use them.
- **Make these files** in that directory, from the game itself:

  | file | shape | size |
  |---|---|---|
  | `icon.png` | square, no text, the subject in the centre | 512 x 512 (256 at least) |
  | `cover.png` / `.jpg` | portrait 2:3, the game's name on it, in the game's font | 600 x 900 or more |
  | `background.jpg` | 16:9 key art, no text | 1920 x 1080 or more |
  | `logo.png` | the name, a PNG with real transparency, wider than tall | 1280 wide or 720 tall, or more |
  | `title.png` | the title screen as the game shows it | 1920 x 1080 (a cart takes the host's size) |
  | `screenshot-1.png` ... | real play, 3 to 6 of them, each labelled | 1920 x 1080 |

  Without an `art.json` the packer finds files by those names. To label the screenshots (the checker requires it), add
  `art/art.json` and name every file in it: `{"icon":"icon.png", ..., "screenshots":[{"path":"screenshot-1.png",
  "label":"Trading in a busy harbour"}]}` (the full example is in [shipping](docs/shipping.md#give-the-cart-its-art)).
  Title and screenshots are frames of the running cart taken through romdev (`frame({op:'screenshot', ...})`), never
  mock-ups. Never commit a placeholder picture: whatever is in the directory ships.
- **What the build says.** A file that is not a PNG or JPEG stops the build; a wrong shape, a small picture or a logo
  without transparency is a warning in the build log. Read it.
- **Check the built cart.** `node tools/check-art.mjs build/cart-wgpu/carts/<game>.wasc` (or a directory of carts)
  exits 1 unless the manifest has a `title` and all of icon, cover, background, logo, title and at least one screenshot,
  each a whole PNG or JPEG of the right shape and size (aspects held to 1%), every screenshot labelled, the logo really
  transparent. `npx wasmcart check <game>.wasc` is wasmcart's own list of what a cart lacks (art, title, description,
  author; `--strict` exits 1). Neither reads text in a picture: look at the cover (the name on it) and the background
  (no text) yourself.

Shapes and what each picture is for: wasmcart's [art guide](https://github.com/wasmcart/wasmcart/blob/main/docs/art.md).

## Rules that keep a game from failing

- **Nothing floats.** Every prop, plant, pickup and character stands on what is under it: place by a ray down at
  build time, and draw moving bodies from the pose physics just produced (a wheel cast before the step is drawn a
  tick behind the chassis). Keep sun shadows on every preset (Minimal keeps them) and add a contact shadow
  (a MULTIPLY `Decal3D`) under anything that moves. Particles belong to their emitter, not to a light.
- **No strobe, no screen shake.** Flashes swell and fade over 6 to 10 ticks; nothing jumps to full brightness in
  one frame or flickers. Hold it with the game's flash meter (above; the rules are in
  [Flash check](docs/guides/testing.md#flash-check)).
  No camera ever shakes: hits and blasts rumble the pad (`cw_input_rumble`).
- **A newcomer must finish level 1.** Gate it with a bot that plays only from what the screen shows, with human
  error (reaction delay, aim error that grows with distance, missed presses), and with a second pad that joins and
  then idles: an idle seat must not hold a start screen, a shared camera or a tether. If the way is not obvious,
  show it (lit doors, a light on the goal, an arrow after a while).
- **Readable text, prompts that never name a button.** Body text at least 2.4% of the canvas height (26 px at
  1080 lines), nothing under 1.7%; prompts at least 16 canvas pixels. Write `{jump}: hop the gap`, never "A: jump"
  or "press green" ([Showing controls](docs/guides/input.md#showing-controls)).
- **Quality scales down to a handheld without lowering resolution.** Very Low must run on a handheld-class GPU:
  bake light, cut lights and casters, thin scenery, drop effects; never shrink the render resolution
  (Resolution is the player's own setting). Turn on Auto ([Fully baked lighting for weak GPUs](docs/guides/rendering-3d.md#fully-baked-lighting-for-weak-gpus)).
- **Believable athletic people.** Adults about 7.25 to 7.7 heads tall, real skull, neck, shoulders, waist and legs;
  no balloon heads, no long thin necks, no shapeless round bodies (a heavyweight is muscular).
- **Matte cloth.** Cotton, denim, wool and canvas have high roughness and almost no specular; only leather, vinyl,
  rubber, metal and wet things shine; skin is in between.
- **Determinism.** The simulation runs in `fixed_update` from the input snapshot and `cw_rng`; one `cw_rng_*`
  call per statement; never the wall clock. The gates hold GL, WebGPU and every host to the same state.

## The ten mistakes made most often, and their fixes

1. **Draws vanish after a preset change** (red banner "N draw state(s) have no program"). Content built on High
   and drawn on Very Low asks for states no single-preset run asks for. `tools/programs.mjs` surveys each preset and
   the preset switched in play both ways; run it with `--carts` too so the cart's own states are in (it also loads each
   cart as a player's host does, with no seed, for the loading screen's warm-up). Check the shipped cart the same ways
   in your own tests (every preset, and a load with no seed through the menus), not only deterministic runs: those never
   show a player's first frames. The log names each node and material that is not drawn.
2. **Props, wheels and fire floating.** See the grounding rule; check from the game camera and from the side.
3. **The sun's shadow stops short.** `shadow_far` is depth from the light: a sun parked 80 m back with
   `shadow_far = 70` casts nothing. Use cascades with `shadow_distance`, or a `shadow_far` past the far edge of the
   play.
4. **Coplanar faces fighting** (flicker where a sign, decal plate or trim lies flush on a wall). Lay faces a few
   millimetres apart, more with distance (depth resolution falls with the square of the distance over `near`),
   and keep `near` as large as the camera allows.
5. **A one-frame flash.** A damage overlay or muzzle light at full strength for a tick is a strobe; swell and fade.
6. **An idle second seat blocking play** (a select screen waiting for every pad, a shared camera pinned to a player
   who never moves). Test with a pad that joins and does nothing.
7. **A newcomer bot with perfect aim.** A gate that plays with instant reactions and exact aim passes a level a
   person cannot. Give it reaction time, aim error and mistakes, and play only what the screen shows.
8. **A debug command that does all its work inside one request.** A request is answered at the start of one frame;
   a long scan or a whole level load there stalls the cart host. Set state in the command and do the work over the
   next ticks, reporting progress in debug fields.
9. **Reading state the engine changes under you.** Read the engine's state each frame, not once:
   `cw_volumetric_fog_get_state` says the fog is off once a preset turns it off, `cw_gfx_effective` says what each
   setting is now.
10. **Reloading assets on a menu change or a respawn** (a stutter each time). Load once, keep instances resident
    (`cw_gltf_instantiate` shares geometry), swap what is shown; place and pose a spawned body before its first
    visible frame.

## Multiplayer load tests

Run `./cw capabilities netbench` for the arena, authority and world plan schema.
Preview `./cw netbench tests/playtests/netbench.json --dry-run` and omit
`--dry-run` to measure the pickup race. See the
[networking guide](docs/guides/networking.md#run-multiplayer-checks-from-a-plan)
for baseline comparisons and offline budget checks.

## More

Run `./cw docs 'search:waterfall spray'` for relevant sections and follow a result's
`next.argv` with the same CLI to read code from the sample. Use `./cw docs node:Water3D`
to list inherited properties and `./cw docs node:Water3D.position` for the property definition.

[overview](docs/guides/overview.md), [getting-started](docs/guides/getting-started.md),
[architecture](docs/guides/architecture.md), [testing](docs/guides/testing.md),
[profiling](docs/guides/profiling.md), [shipping](docs/shipping.md), [sdk](docs/sdk.md),
[CHANGELOG](CHANGELOG.md).
