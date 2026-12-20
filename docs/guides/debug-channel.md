# Debug channel

A running {{name}} game answers questions about itself: named debug state that tests compare across hosts, and a text request channel that inspects and edits the live scene, pauses and steps the simulation, takes layer screenshots and records input. The same requests work in a cart under romdev, natively from the command line, and from an editor driving a game in another process.

Headers: [cartwheel/debug.h](header:debug.h) (debug fields, commands, the debugger's pause, render layers) and [cartwheel/remote.h](header:remote.h) (launching and driving a game as a child process or a romdev cart). Samples: `remote_target` (a game made to be driven), `project_edit` (a custom command). Scripts: [tests/channel.mjs](repo:tests/channel.mjs) (the same requests native and cart must answer alike) and [tests/remote.mjs](repo:tests/remote.mjs) (play-in-editor on both transports), both run by [tests/all.mjs](repo:tests/all.mjs).

Turn it on with `.debug = true` in the app description. Every sample and game does.

## Named debug state

A debug field is a named pointer to values the game already keeps: `cw_debug_i32`, `cw_debug_f32`, `cw_debug_u32`, `cw_debug_f32_array`, `cw_debug_bytes`, or [cw_debug_field](api:cw_debug_field) for any type and length. Register in `init`; the name and pointer are kept, not copied, so both must outlive the app. Reading costs the game nothing: hosts read the memory when they ask.

`hello` publishes three fields:

@include samples/hello/main.c#main

and its `init` registers `x`, `angle` and `ticks`. In a cart the registry goes out through the wasmcart debug ABI and romdev reads it with `wasm({op:'debugState'})`; natively `CW_DEBUG_DUMP=file.json` writes every field when a `CW_FRAMES` run ends (`tools/run-cart.mjs --state` does both). The engine adds its own (`cw.frame`, `cw.tick`, `cw.pad0.*`, `tree.nodes`, `input.hash`, ...).

Prefer a named value over a screenshot for any assertion about game state: the gates compare named fields exactly across hosts and pixels only with a tolerance. Publish what a test needs to know by name (`player.x`, `coins`, `phys.hash`), including hashes that fold many values into one.

### Read one array element

After `cw_debug_field("sim.hp", hp, CW_DBG_I32, 2)`, request
`fields sim.hp[1]` to read the second player's health as a number. The
reply keeps the selector as its key, for example `{"sim.hp[1]":890}`.
A request can mix whole arrays and individual elements. Indices start
at zero. The channel rejects out-of-range indices, leading zeros, byte
strings and scalars. A literal registered name takes precedence.

The [gameplay search example](guide:testing#explore-gameplay-objectives)
uses the same selectors in CPU traces and replay assertions. The debug
registry still exposes the original array to hosts.

## Requests and replies

A request is `name arg arg...` (quote an argument containing spaces with `""`); a reply is JSON. A refusal is exactly `{"error":"..."}` and names what to do instead. `help` lists a game's commands with their usage, so a caller never has to guess.

Built in for every app:

| Command | What it does |
|---|---|
| `help [command]` | the command list with usage |
| `status`, `stats` | frame, tick, pause state; memory per tag and job counts |
| `fields [name...]` | Whole fields or numeric array elements such as `sim.hp[1]` |
| `pause [1 or 0]`, `resume`, `step [ticks]` | the debugger's pause (below) |
| `screenshot <layers> [scale]`, `screenshot_get <id>` | capture the next frame with only those layers (`world`, `ui`, `debug`, `all`, joined with `+`), fetch it as base64 PNG |
| `record <start, stop, status, fetch or replay>` | the input stream ([Input](guide:input)) |
| `vfs <ls, cat, write, rm, mv, export or import> ...` | the writable project layer ([App and platform](guide:app-platform)) |
| `quit`, `debug_crash` | end the game; crash it on purpose (crash-isolation tests) |

Scene apps add `tree`, `node`, `changes <revision>`, `get`, `screen`, `set`, `props`, `methods`, `call`, `emit`, `spawn`, `free`, `save`, `types`, `group`, `tree_pause`, `change_scene` and `reload_scene`. Modules add theirs: `res` and `reload` (resources), `phys` and `impulse` (physics), `anim*` and `animtree*` (animation), `pipeline`, `lighting`, `environment` (rendering), `a11y`, `l10n`. Nodes are addressed as `#uid` (stable across edits) or by path.

`mesh_ids` lists rendering object IDs with their owning scene paths
and UIDs. A model can own several meshes. Use this list with the
[object ID view](playtesting.md#identify-the-object-at-a-pixel) from the
same run to associate visible surfaces with scene nodes.

With `visibility: 1`, the default reply also records the live three.c
visibility flags at the end of the frame. A mesh with `hiddenBy` has its
own flag off when that ID equals its `id`. A different ID identifies the
nearest hidden ancestor. `hiddenName` gives that object's name when set
and at most 80 bytes long. IDs are local to this run. An enabled mesh
can still fall outside the camera or fail to contribute opaque pixels.
The separate `mesh_ids materials` response describes material bindings.

### Watch a navigation path

Use `nav_watch SLOT REGION BODY X Y [Z]` for a fixed point or
`nav_watch SLOT REGION BODY TARGET` to follow a node.

| Region | Body and target | Fixed point and distance units |
|---|---|---|
| `NavigationRegion2D` | `Node2D` | X Y in tile map pixels |
| `NavigationRegion3D` | `Node3D` | X Y Z in world units |

The command resolves paths from the current scene tree root at frame end,
so a watch can start before the scene loads. Quote paths containing spaces.

```text
nav_watch 0 Room/Map/Nav Room/Hero 440 40
nav_watch 1 Room/Map/Nav Room/Hero Room/Scout0
fields cw.nav_distance[0] cw.nav_distance[1]
nav_watch 1 off
```

Slots 0 through 3 each run one path query per frame when active and
both endpoints are walkable. Read `cw.nav_distance` for the array of distances.
A disabled watch, missing node, blocked endpoint, unreachable destination
or partial route returns −1. The limit is 256 waypoints on a grid and
127 corners on a mesh. Mesh queries use the default navigation filter
and include enabled off-mesh links. Both endpoints must project onto
the mesh within the query height tolerance.
A blocked goal never snaps to a nearby walkable cell. A malformed command
leaves the old watch in place. See [the search example](playtesting.md#find-a-path-using-scene-nodes)
to record a route or [the cart test](repo:tests/navigation-watch.mjs)
to compare the watch with the game's own path queries.

### Where nodes are on the picture: `screen`

`screen <node> [<node>...] [view=<i>]` answers where each node is on the picture, for a tool that follows things in a recording (romdev's `frame({op:'video'})` sidecar, a tutorial's arrows and highlights). Nodes are named as `get` names them (`#uid`, a path) or by a bare name, the first node of that name in tree order. Each box is `{x, y, w, h, cx, cy, visible}` in the window's drawable pixels (the picture a host captures), with the same box in canvas pixels under `canvas`:

- a Node3D: the world box of every visible mesh under it (each instance of an instanced mesh), its corners projected through the view's camera as it last drew (interpolation included), the rectangle around them; a node with no mesh is its point (`point: true`, w = h = 0). Corners behind the camera are left out (`clipped: true`); all of them behind gives `visible: false`. `depth` is the nearest corner's distance;
- a Control: its global rectangle (UI units times the UI scale);
- any other Node2D: its point through the canvas camera.

`visible` is false for a node hidden in the tree or a box off its view. The channel answers at the start of a frame, so the reply describes the picture the previous frame drew (`drawn_frame`).

`screen watch <node>[@<view>] ...` (at most 16) boxes the nodes at the END of every frame, after it drew, into the debug field `screen.box` (8 floats a node: x, y, w, h, cx, cy, visible, view, in drawable pixels), with `screen.n` and `screen.frame`: a host that reads fields after stepping a frame gets that frame's boxes, with no request a frame. `screen watch off` stops. In romdev:

```text
frame({op:'video', frames:1800, seed:1, commands:['screen watch Runner Card'], path:'/abs/run.mp4',
       targets:[{name:'runner', field:'screen.box', index:0}, {name:'card', field:'screen.box', index:8}]})
```

**Split screen.** A view is a camera and its rectangle (`cw_canvas_views3d`, in player order). A one-shot reply boxes every node in view 0, or in `view=<i>`; with more than one view and no `view=`, each Node3D also lists `views`, its box in each. A watched node is boxed in its `@<view>` (default 0). The `screen-track` gate holds the boxes against the pixels of a moving piece and a sliding card on GL and WebGPU, one view and split.

### Natively

`CW_DEBUG_CMDS="a;b;c"` runs requests after the last frame of a `CW_FRAMES` run and prints one reply per line. On `remote_target` after 30 frames:

```sh
SDL_VIDEODRIVER=offscreen CW_FRAMES=30 CW_DEBUG_CMDS='get #4 speed ticks;call #4 boost 10;set Level/Mover speed 50;methods #4;bogus' build/native/samples/remote_target
```

```text
{"uid":4,"tick":30,"values":{"speed":{"value":"33.7","type":"float"},"ticks":{"value":"30","type":"int"}}}
{"called":"boost","result":"43.7","result_type":"float","tick":30}
{"value":"50","type":"float","uid":4,"revision":2}
{"methods":[{"name":"boost","type":"Mover","args":"float","doc":"add to speed; returns the new speed"},{"name":"teleport","type":"Mover","args":"vec2","doc":"jump to a position"}]}
{"error":"unknown command 'bogus' (help lists this game's commands)"}
```

`set` replies with the tree's change revision; `changes <revision>` returns what changed since, which is how an editor keeps its view in sync. This route answers everything in one frame and cannot wait, so a command that needs frames to pass (`step`, `screenshot`) replies `{"deferred":true}` here.

### In a cart, through romdev

The channel is a mailbox of debug fields (`dbg.cmd`, `dbg.cmd_seq` in, `dbg.reply`, `dbg.reply_seq` out). romdev's `wasm({op:'command', text})` writes a request and steps frames until the reply lands. The app answers at the start of a frame, so **each request costs one frame** of the running game; pause first when that matters. The same game as a cart, loaded with `loadMedia` and stepped to frame 30:

```text
status            => {"framesRun":1,"reply":{"frame":30,"tick":30,"time":0.5,"paused":false,...,"tree_tick":30,"nodes":6,"scene":"main.cwscene"}}
get #4 speed ticks=> {"framesRun":1,"reply":{"uid":4,"tick":31,"values":{"speed":{"value":"33.7","type":"float"},"ticks":{"value":"31","type":"int"}}}}
pause             => {"framesRun":1,"reply":{"frame":32,"tick":32,"time":0.533333,"paused":true,...}}
step 5            => {"framesRun":6,"reply":{"frame":38,"tick":37,"time":0.616667,"paused":true,...}}
get #4 ticks      => {"framesRun":1,"reply":{"value":"37","type":"int"}}
```

The tick moves by one per request until `pause`; after that only `step` advances it, by exactly the count asked.

## The debugger's pause

`pause` freezes the whole simulation: no fixed tick, no update, no input frame runs, but frames still render, window events are read and the channel still answers, so a tool can inspect and edit a frozen game. `step n` runs exactly n ticks, one per frame, each exactly as an unpaused 1/60 s frame runs it, so pausing at tick T and stepping n lands in the same state as running to T + n ([tests/remote.mjs](repo:tests/remote.mjs) checks that against a plain run). Natively `CW_START_PAUSED=1` pauses after frame 1, the frame a cart's host runs on load, so both start at tick 1. This is separate from the game's own pause ([cw_tree_set_paused](api:cw_tree_set_paused)), which a pause menu uses and which `ALWAYS` nodes ignore. From code: [cw_debug_pause](api:cw_debug_pause), [cw_debug_step](api:cw_debug_step).

## Render layers

Screenshots can take any combination of three layers: `world` (3D, effects, post and the 2D canvas), `ui` (Control nodes and the app's render callback) and `debug` (overlay passes with order 500 and up; 1000 is the convention). `remote_target` draws something in each, so a layer capture shows exactly one of them; its debug outline is an overlay pass:

@include samples/remote_target/main.c#debug_pass_add

## Adding commands

[cw_debug_command](api:cw_debug_command) adds a command (or replaces one, built-ins included). The handler gets `argc`/`argv` and builds a JSON reply with `cw_reply_printf`, `cw_reply_str` or `cw_reply_error`. `project_edit` adds `project save`, which writes a subtree into the project layer:

@include samples/project_edit/main.c#command

@include samples/project_edit/main.c#register

```text
{"saved":true,"bytes":1040}
{"files":["out.cwscene"],"root":null}
{"error":"usage: project save <node path> <file.cwscene>"}
```

(`project save /root/Level out.cwscene`, then `vfs ls`, then a malformed request.) A command whose answer needs frames to pass calls [cw_reply_defer](api:cw_reply_defer) with a wait function that runs each frame until it writes the reply. Node methods registered with `cw_node_type_add_method` need no command at all: `call <node> <method> [args]` type-checks the arguments against the method's signature.

## Driving a game from another process: remote.h

[cartwheel/remote.h](header:remote.h) is the controlling side, used by play-in-editor, tests and tools. [cw_remote_launch](api:cw_remote_launch) starts a game on one of two transports with the same API and the same requests:

- `CW_REMOTE_NATIVE`: the game executable as a child process. It inherits one end of a socketpair as `CW_REMOTE=fd:N`, which turns the channel on even without `.debug`. Frames on the socket carry an id, so any number of requests may be in flight. Exits and crashes are detected and reported with the signal; the child's output comes back as log lines; on Linux the child dies with its parent. (`CW_REMOTE=tcp:HOST:PORT` serves the same protocol on TCP.)
- `CW_REMOTE_ROMDEV`: the game's `.wasc` loaded into romdev over HTTP, each request a `wasm({op:'command'})`; a worker keeps frames flowing at 60 a second while the game is not paused. A wasm trap is reported as a crash.

The game never runs in the controller's address space, so a crashing game cannot take an editor down: the editor sees a state change (`CW_REMOTE_CRASHED`, with a status line such as the signal name) and can [cw_remote_relaunch](api:cw_remote_relaunch). Requests are asynchronous ([cw_remote_send](api:cw_remote_send) plus [cw_remote_pump](api:cw_remote_pump) once per frame, callbacks run inside the pump) or blocking for tools ([cw_remote_call](api:cw_remote_call)). Helpers wrap the common sequences: [cw_remote_step](api:cw_remote_step) steps a paused game and waits, splitting large counts for romdev's per-command frame cap, and [cw_remote_screenshot](api:cw_remote_screenshot) captures layers to a PNG. [tests/remote/remote_test.c](repo:tests/remote/remote_test.c) drives `remote_target` through all of it on both transports: launch paused, edit while paused, step, call methods, follow the change log, layer screenshots, record, reload, change scenes, crash on purpose and relaunch.

Native only: in a cart there are no processes or sockets, and `cw_remote_launch` fails and says so.

## Input history and decisions

Enable `why on` before reproducing a bug. Query `why recent 16` for a chronological event window or `why recent 8 ui` for one kind. The ring holds 256 events and reports the number overwritten. Each query returns at most 64. `why off` stops collection and keeps existing events. `why clear` discards them. Frame and tick indices are zero-based, while the script's first frame is 1. A binding comes from the device snapshot. An action reports the tick snapshot after game overrides. A UI handler and a gameplay decision can both see input in a frame.

While tracing, `device` records physical key and button presses, wheel
directions, new touch slots and pad axis directions crossing half travel.
A reversal across the opposite threshold counts as another crossing.
Device events identify eligible seats, or -1 when no seat is assigned.
Touch slots identify fingers. Virtual touch bindings identify controls.
An action's own threshold may differ from half travel. Tracing records
key names, so keep private typing out of shared test recordings.

Use `actions 0` to list the first seat's device and pad masks, named actions, effective strengths, deadzones and bindings. Seats are numbered 0 through 7. The command returns an empty list when the game has no action map. The [playtesting guide](guide:playtesting) shows how to turn those bindings into replay input.

Inspect device, binding, action, focus, ui, transition, animation, contact, physics and decision events. Games can call `cw_debug_note("decision", seat, "jump", "air jump")` on the main thread at the point where a choice is made. Only explicit notes identify game-specific reasons. `ui_hit X Y [control-path]` queries UI coordinates, the top hit, pointer capture, modal state and focus. Giving the intended path adds visibility, disabled state and global bounds. `perf slow 120` returns the most expensive average measured frame phase and its main-thread CPU time when available. The nested `slowest` object identifies the longest single frame in that window, its largest measured phase, and `frames_ago` (zero for the most recently completed frame). A long wall time and a short main-thread time can indicate waiting. Use `perf 120` for mean, p50, p95, p99 and maximum per phase. The ring holds 2,048 frames. Each percentile uses the sorted sample at zero-based index `floor(count * percentile / 100)`. On windows of 100 frames or fewer p99 equals the maximum.

### Record frame intervals

`perf 300` summarizes up to 300 completed intervals. For a nonempty
window it includes `first`, `last` and `rendered_frames`. If any frames
rendered, `target_peak` gives the largest single pipeline attachment set
in `bytes` and the first `frame` reaching it. Earlier warmup frames and
the open frame cannot contribute to this peak.

`perf samples N` returns the last N completed wall-clock intervals from
oldest to newest in `ms`, with inclusive frame numbers `first` and `last`.
Request 1 to 2,048 intervals. If fewer are available after startup or
`perf reset`, the command returns an error. Each interval runs from the
start of one frame to the next and includes waiting.

For example, with the native Alpine Lake sample built, skip 60 frames
and measure frames 61 through 360. Starting frame 361 closes frame 360.

```sh
mkdir -p out
node tools/run-cart.mjs --app alpine_lake --host native --gpu webgpu --frames 361 --end-cmds 'perf samples 300' --end-out out/intervals.json --state out/lake.json
```

### Inspect one completed frame

Use `perf frame 42` to inspect frame 42 while it is still in the timing
ring. Omit the number for the latest completed frame with a work record.
The open frame has no final duration. Paused intervals without a frame
number cannot be looked up by number.

```sh
node tools/run-cart.mjs --app water_open_sea --host native --gpu gl --frames 121 --end-cmds 'perf frame 85' --end-out out/frame.json --state out/sea.json
```

The reply pairs `work` from that frame with its `frame_ms` and six
`phases`. Input, simulation, update, rendering, presentation and audio
each report elapsed `ms`. When the host has a thread clock, each phase
also reports `main_thread_ms`. A long presentation phase with little
CPU time suggests waiting. Inspect GPU timestamps and display pacing
before deciding what to optimize.

To get the aggregate and a single interval in one reply, use
`perf 60 detail worst` for the earliest maximum or `perf 60 detail 0`
for the oldest interval in those 60. The selected sample is under
`detail`. Offsets start at zero and must be less than the requested
count. Both forms require the full window of 1 to 2,048 intervals.
An interval without a frame number has null `work`.

### Inspect render work

`perf render` returns the most recent render sample, including the last
frame before exit. `perf render 42` requests absolute frame 42. Samples
carry the frame and fixed tick separately. `perf slow` includes that same
snapshot in `slowest.work` when available. Wall times close at the next
frame start, so their newest sample can trail the render by one frame.
Simulation reports `rendered:false`. A missing or expired frame returns
an error. Warm-up or paused frames without a sample have null work.

`perf peaks` retains the earliest occurrence of each maximum across all
rendered frames since `perf reset`, even after the timing ring wraps.
Reset also clears the history. Counts add across views and trees.

- `draw_calls` and `triangles` cover counted 3D pipeline submissions and
  direct `cw_render3d_draw` calls. They exclude canvas and raw GPU work.
- `visible`, `frustum_culled`, `occlusion_culled` and `lod_peak_px` come
  from VisibilityManager and stay zero without it. The largest positive
  projected error includes the mesh handle as a decimal string, chunk
  (−1 for an unchunked mesh) and selected level. The historical handle
  can refer to a node that has since been freed.
- `reflection_captures`, `grid_updates` and `grid_deferred` count reflection
  captures, bounce lighting updates and work postponed by the shared cap.
- `clustered_lights` and `lights_dropped` count local lights kept and
  discarded at the scene limit. `cluster_references` and `cluster_dropped`
  count light references kept and discarded across the cells.
  `cluster_peak` is the largest retained count in any cell across views.
- `shadow_faces` counts local light atlas faces redrawn.
  `shadow_cascades` counts cascaded sun maps redrawn.
- `target_bytes` and `target_excess_bytes` report the largest single
  pipeline attachment total and largest remaining budget overage after
  trimming. `target_trim_bytes` sums budget evictions in bytes this frame.
  [`pipeline memory`](rendering-3d.md#render-target-budgets) breaks down
  the current tree's usage.

For a fixed-frame native run with `CW_STATE_TRACE` and `CW_TRACE_FIELDS`,
set `CW_TRACE_RENDER=1` to include a `work` object beside each record's
`state`. This preserves spikes beyond the ring. Gameplay comparison
still uses the selected state and tick. `cw capture` enables this on
color runs and saves a separate rendering digest for `cw budget`.
[Automatic capture](guide:playtesting#save-the-frames-that-exceed-a-budget)
uses that digest to check the repeat run when a breach needs an earlier screenshot.

After the input system initializes, `history start 600` retains the last 600 ticks, up to 4096. `history freeze` encodes them as a separate CWIR clip while collection continues. Use `history fetch OFFSET` starting at zero, concatenate decoded base64 chunks, advance by bytes and stop when more is false. `history clear` releases both buffers. Action schema or pointer-channel changes reset the window. A suffix needs its matching starting state for meaningful playback. Use `record start` for a full session.

Scene apps expose one `checkpoint save` slot. Pause before `checkpoint restore`. Use `checkpoint status` and `checkpoint clear` to inspect and release it. The slot covers reflected tree state and registered state hooks within the same compatible tree. Unregistered globals, input history, host clock, files and graphics state remain outside this snapshot. Replay from startup for a full-game comparison.
