# Exporting a game

`tools/cwexport.mjs` turns a project into shippable builds, driven by the
export presets in its `project.cwproj`. The editor's Export panel runs exactly
this command, so a shell export and a one-click export give the same files.

```sh
scripts/fetch-deps.sh --export            # once: the exporters' toolchains (deps/export/, pinned with sha256)
node tools/cwexport.mjs --platforms       # what each platform produces
node tools/cwexport.mjs --project <dir> [--preset a,b] [--validate] [--out <dir>] [--verbose]
```

Output: log lines, `@progress <preset> <0..100> <stage>`, and one
`@result {json}` per preset (`{"preset","ok":true,"platform","files":[...]}` or
`{"preset","ok":false,"error"}`). Exit status 0 only when every preset
succeeded. `--validate` checks presets and toolchains without building. The
same function is a library: `exportPresets()` in `tools/cwexport/index.mjs`.

## Presets

`project.cwproj` is flat `key = value` lines:

```
name = "My Game"
app = "mygame"                       ; the cw_add_app target
version = "1.0.0"                    ; only outside a git checkout (see below)
export.linux.platform = "linux-x64"
export.web.platform = "web"
export.android.platform = "android-arm64"
export.android.app_id = "com.example.mygame"
```

The version an export carries (its packages' names, its `.wasc`'s manifest) is
`--version`, else the preset's `version`, else the project's git checkout's (a
`v<semver>` tag at a clean HEAD: the tag; otherwise `<last tag>-dev.g<commit>`),
else the project's `version`, else `0.1.0`: the rule `cw_add_app` gives every
cart (docs/shipping.md, "The version"). It must be semver; `1` and `1.2`
mean `1.0.0` and `1.2.0`.

Per preset: `platform` (required), `output` (default `exports/<preset>`,
relative to the project), and any of `version`, `title`, `app_id` (Android
package / Apple bundle id, default `org.cartwheel.<app>`), `icon` (a PNG;
default a generated one), `coi_shim = true` (web: ship a service worker that cross-origin isolates the page on static hosts that cannot send the COOP / COEP headers, such as GitHub Pages), `appimage = false` (Linux), `keystore` +
`keystore_alias` (Android release signing; passwords in
`CW_ANDROID_STORE_PASSWORD` / `CW_ANDROID_KEY_PASSWORD`), `orientation`
(Android). A key set at the top level applies to every preset.

A project directory with a `CMakeLists.txt` (its `cw_add_app` calls) is built
with the engine (`-DCW_PROJECT_DIR=<dir> -DCW_ENGINE_ONLY=ON`) in
`<project>/.cwbuild/<platform>`. One without names an app this tree defines
(`games/platformer3d/assets` carries presets).

## Platforms

| platform | produces | how it is built | status on the build machine |
|---|---|---|---|
| `linux-x64` | `.tar.gz` (game, its `.cwpak`, `libwebgpu_dawn.so`, `run.sh`, `.desktop`, icon) and an AppImage | clang + lld (llvm-mingw) against Debian bullseye's sysroot; SDL2 static; WebGPU through native-dawn (Vulkan; needs glibc 2.34 and GCC 11's libstdc++), GL the system's libGLESv2 as the fallback | built + run |
| `linux-arm64` | the same for aarch64 | same, arm64 sysroot | built; run in CI on an arm64 runner (cartwheel-examples) |
| `windows-x64` | `.zip`: `.exe` (GUI subsystem), `.cwpak`, Dawn (`webgpu_dawn.dll`, `dxcompiler.dll`, `dxil.dll`: D3D12) and ANGLE (`libEGL.dll`, `libGLESv2.dll`, `d3dcompiler_47.dll`: D3D11), licenses; the Visual C++ runtime Dawn needs when `CW_VCRUNTIME_DIR` names it | llvm-mingw (UCRT), C++ runtime and winpthreads static | built; run in CI on a Windows runner (cartwheel-examples) |
| `android-arm64` | APK (debug-signed without a keystore) + the Gradle project | the game as `libmain.so` (NDK, SDL2 static), `libwebgpu_dawn.so` beside it (Vulkan), the system's GLES 3.0 as the fallback, SDL2's Java activity, Gradle 8.14 / AGP 8.11, minSdk 24 | built + run on the x86_64 AVD (NDK translation, SwiftShader GLES) |
| `web` | static site (`index.html`, `player.js`, `wasmcart/`, `game.wasm` + `game.wasc`, `_headers`, `serve.mjs`) + `.zip` | the dual cart (WebGPU where the browser has it, else WebGL 2) on wasmcart's web host; its wasm on its own (`game.wasm`, compiled while it downloads and kept compiled by the browser), the rest in `game.wasc` | built + run in Chromium |
| `wasc` | the `.wasc` cart | `cmake/cart.cmake` (wasi-sdk), the dual cart (`CW_WGPU`: the host picks WebGPU or GL) | built + run on romdev and wasmcart-native |
| `macos` | arm64 `.app` in a `.zip`: the executable, Dawn's and ANGLE's dylibs in Contents/Frameworks, the `.cwpak` in Resources; signed ad hoc, not notarized | on a Mac: Xcode's clang + Ninja with `cmake/export/macos-arm64.cmake`; WebGPU through Dawn (Metal), GL through ANGLE (Metal) | built + run in CI on a macOS runner (cartwheel-examples) |
| `ios` | Info.plist, pack, icon + `build-on-mac.sh` (generates and builds the Xcode project) | on a Mac: `cmake -G Xcode` with `cmake/export/ios.cmake` | not built (needs Apple's SDK and signing) |

Both cart exports ship the dual cart (`build/cart-wgpu`): it imports GL and
WebGPU and runs on WebGPU where the host has it, on GL elsewhere. Every app
has one; a native-only test binary has no cart, and its cart export is
refused with that reason.

The web export needs a cross-origin isolated page (threads use
`SharedArrayBuffer`): every file must be served with
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp`. `_headers` does it on Netlify and
Cloudflare Pages, `serve.mjs` locally, and the site's `README.txt` lists nginx,
Apache and Caddy lines. Without them the page says what is missing instead of
starting; `file://` never works.

On WebGPU the web player keeps at most three frames the GPU has not finished:
before a frame it waits for the frame three back (`onSubmittedWorkDone`). With
the display's pacing the browser stays near that by itself; without it (a
browser run with vsync or the frame-rate limit off, a fast display over a slower
GPU) a GPU-bound page ran 20 to 30 frames ahead of the GPU, so the picture lagged
the input by as much and what the game reads back from the GPU (occlusion
culling's depth, auto exposure) came that late. `?inflight=N` on the page's
URL sets another limit (0: none).

Debuggable Android builds accept an intent extra `cw_env` (`KEY=VALUE;...`)
that becomes the game's environment, e.g. `CW_REMOTE=tcp:127.0.0.1:7400` with
`adb reverse` for the debug channel. Release builds ignore it.

## Tests

`node tests/export.mjs [platform ...]` exports platformer3d
for every platform, runs each export this machine can run, probes the running
game through the debug channel, and runs must-fail controls (an export without
its asset pack, a project with a broken asset path, a site without COOP/COEP, a
truncated cart). Results land in `out/export-test/status.json`.
