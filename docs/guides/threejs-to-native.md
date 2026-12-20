# Port a Three.js game to native

Start with one playable interaction. Pick a scene, a camera and one input you can reproduce. Keep the browser build available for comparison. The native engine uses C and three.c. You can bring over glTF assets, numeric level data and the rules of your game. JavaScript modules, browser APIs and custom shader code need a port.

## Get a native build running

Follow the [desktop SDK setup](guide:sdk#create-a-game-with-a-desktop-sdk) for Windows, macOS or Linux. With Node.js 24 and the extracted SDK in `cw-sdk`, run these commands in Git Bash or Terminal.

```sh
SDK="$PWD/cw-sdk"
node "$SDK/tools/cw.mjs" new harbor --template empty_3d
cd harbor
node "$SDK/tools/cw.mjs" test
```

Look for `game.ticks = 120` and `game.presses = 1` under `last.state`. The test compiles the native game and replays the input in `cw.json`. Launch the executable listed under `game_exe` in `project.cwproj` to see the spinning cube. On Linux x64 the default path is `.cwbuild/sdk-linux-x64/project/harbor`.

## Bring over one model

Already loading a self-contained GLB with GLTFLoader? Copy that file to `models/prop.glb` inside `harbor`. For a mesh built in JavaScript, use [GLTFExporter](https://threejs.org/docs/pages/GLTFExporter.html) from your installed Three.js version. This browser example downloads one visible object named `Prop`. Call it from a button after the model and its textures finish loading.

```js
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

async function saveProp(scene) {
  const prop = scene.getObjectByName('Prop');
  if (!prop) throw new Error('Name the object Prop before exporting');
  const bytes = await new GLTFExporter().parseAsync(prop, { binary: true });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([bytes], { type: 'model/gltf-binary' }));
  link.download = 'prop.glb';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}
```

Start with a static, opaque mesh with a standard material. Export a parent group if the object relies on its parent's transform. For a rig, include the skeleton and pass its clips in the exporter's `animations` option. Keep the original assets for comparison.

1. Create `models` in the project and put `prop.glb` there. Add a line containing `models/prop.glb` to `roots.txt`.
2. In `main.cwscene`, add this property directly under the existing `Cube` node header. Keep the name so the starter's code still finds `Main/Cube`.

```ini
mesh = res(0xf1b0e2545a1ef2e8)
```

That ID is the default [resource UID](guide:resources) for exactly `models/prop.glb`. If you change the path, use [cw_res_path_uid](api:cw_res_path_uid) to obtain its ID. A UID in a `.cwimport` sidecar takes precedence.

3. Run `node "$SDK/tools/cw.mjs" test` again, then open the native executable. Check scale, pivot and shadows. The replay checks input and simulation. It can pass even when the camera misses the model. Check the log for missing assets and shader states. A textured or skinned model may need [additional material programs](guide:rendering-3d). The [glTF sample](repo:samples/gltf_scene/main.c) shows loading and instancing in C.

## Translate one interaction

Suppose a browser game reverses a rotating prop on each press. Its animation callback might contain the following line, with elapsed time in seconds.

```js
prop.rotation.y += (presses % 2 ? -1 : 1) * dt;
```

In the generated `src/main.c`, replace `G.rotation += (float)dt;` inside `fixed_update` with the line below. Keep the existing node update and action handling.

```c
G.rotation += (G.presses % 2 ? -1.0f : 1.0f) * (float)dt;
```

Rebuild with the same test command. In the window, Space, Return or the south gamepad button should reverse the turn once per press. The starter already binds these to `ui_accept`. For your game, expose a score, checkpoint or hit counter and assert its value in the [replay plan](guide:playtesting#create-and-verify-a-project).

## Map the rest of the game

| Three.js or browser code | Native destination | Check first |
| --- | --- | --- |
| Scene, Group, Mesh | [Node3D and MeshInstance3D](guide:scenes) | Parent transforms, model scale and pivot |
| PerspectiveCamera | Camera3D in `main.cwscene` | Match vertical FOV in degrees, aspect ratio and clipping planes. Node rotations use radians. |
| requestAnimationFrame | `fixed_update` for gameplay and `render` for presentation | Use seconds and keep one simulation clock. |
| Keyboard and pointer events | [Named actions](guide:input) in `project.cwproj` | Separate presses from held inputs. |
| AnimationMixer | [Animation and skeletons](guide:animation) | Clip names, skinning and loop timing |
| ShaderMaterial and postprocessing | [Materials and rendering](guide:rendering-3d) | Match lighting, exposure and color space before adding effects. |
| DOM overlays | The starter's 2D HUD or [UI controls](guide:ui) | Resize, focus and controller navigation |

Port one level first. For physics, record a launch, landing and collision in the browser game. Compare positions and contact times with a tolerance after porting. Different solvers can diverge. Use exact replays to catch regressions within the native build. Once the game works, [package it](guide:export).

## Give an agent a bounded first task

> Inspect my Three.js entry point, asset loaders and input bindings. Keep the browser build intact. Create a sibling project from the empty_3d template. Port one model, its camera and one interaction. Run the native replay, show the same camera angle in both builds, and list any missing materials, controls or effects. Preserve the existing art and game rules.
