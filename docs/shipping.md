# Ship your game

From a game repository to published builds for every platform. The quickest
start is [cartwheel-starter](https://github.com/monteslu/cartwheel-starter),
a template repository with all of this set up; this page says what it does,
so the same steps work in any repository.

## Pick the SDKs

A game builds against prebuilt engine SDKs (docs/sdk.md), one per target,
attached to each engine release:

| You want | SDK | Built on |
|---|---|---|
| to build and run on your Linux PC | `linux-x64` (or `linux-arm64`) | that machine |
| to build and run on your Mac | `macos-arm64` or `macos-x64` | a Mac of the corresponding architecture |
| Windows builds | `windows-x64` | Linux (cross-compiled with llvm-mingw) |
| Android builds | `android-arm64` | Linux (the Android NDK and SDK) |
| `.wasc` carts (browser, wasmcart players, RetroArch) | `cart-wgpu` (one cart containing GL and WebGPU) | Linux x64 |

A build always needs the SDK of the machine it runs on too: it carries
`cwpack`, the asset packer, and `cwexport`, the packager.

## Pin an engine version

Pin one engine release and the sha256 of each SDK you use, so a build fetches
exactly the files it was tested with. Published SDKs never change (docs/sdk.md,
"Versions"): a pinned version builds the same forever, and moving to a new
engine is a deliberate change of the pin. cartwheel-examples' and the
starter's `scripts/deps.lock` look like this:

```
cartwheel-sdk:linux-x64 https://github.com/monteslu/cartwheel-engine/releases/download/v0.303.0/cartwheel-sdk-0.303.0-linux-x64.tar.gz v0.303.0 <sha256>
```

Replace `<sha256>` with the digest from the matching `.sha256` file on the release page. Pin the same version for the host SDK and every target. For example, a Linux x64 developer building a cart needs both `linux-x64` and `cart-wgpu`.

Each SDK's
`scripts/fetch-deps.sh --only <names>` then fetches the toolchain that SDK
was built with (wasi-sdk for carts, llvm-mingw and a sysroot for Linux and
Windows builds), pinned the same way.

## Build locally

```cmake
cmake_minimum_required(VERSION 3.20)
project(mygame C CXX)
find_package(cartwheel REQUIRED CONFIG)
cw_add_app(mygame SOURCES main.c PACK ${CMAKE_CURRENT_SOURCE_DIR}/assets/roots.txt)
```

```sh
cmake -S . -B build/native -G Ninja -DCMAKE_BUILD_TYPE=Release -Dcartwheel_DIR=<sdk>/linux-x64/lib/cmake/cartwheel
ninja -C build/native
```

Only the game compiles. Carts link in seconds as dev carts
(`-DCW_CART_DEV=ON`: no ThinLTO, no wasm-opt, the same simulation); release
carts leave it off. docs/sdk.md has the cross builds' and carts' configure
lines.

## Check the cart before release

The SDK packs carts with wasmcart 0.47.3. If the title, description,
author or art is missing, the packer prints a checklist and still writes
the cart. To check the finished archive in CI, run

```sh
npx --yes --package=wasmcart@0.47.3 wasmcart check game.wasc --strict
```

## Give the cart its art

A `.wasc` can carry pictures of the game for launchers to show before they
run it: an icon, a cover, a background, a logo, the title screen and
screenshots, with a description and the author (wasmcart's `docs/art.md`
says what each picture is, its shape and its size). Put them in a directory
of the game, with an `art.json` naming each file and labelling each
screenshot:

```json
{
  "icon": "icon.png",
  "cover": "cover.jpg",
  "background": "background.jpg",
  "logo": "logo.png",
  "title": "title.png",
  "screenshots": [
    { "path": "harbour.png", "label": "Trading in a busy harbour" },
    { "path": "battle.png", "label": "Three ships trading broadsides at dusk" }
  ]
}
```

Then name the directory, the game's title and the credits in the game's
`project.cwproj`:

```
art = art
title = "Sunlit Isles"
description = "Sail, trade and fight across a sunlit archipelago."
author = "Your Name"
```

`cw_add_app` reads them for the app the project names (`app`); an app of
its own passes them instead: `cw_add_app(mygame SOURCES ... ART art
TITLE "..." DESCRIPTION "..." AUTHOR "...")`. The title is the game's name
as people read it (the manifest's `title`); the app's name stays the cart's id. The cart build packs the pictures under
`art/` in the `.wasc`, outside the assets (the game never loads them), and
writes the manifest's `art`, `title`, `description` and `author`. A file that
is not a PNG or JPEG stops the build; a picture of the wrong shape or too
small, or a logo without transparency, is a warning in the build log.
`node tools/check-art.mjs <cart.wasc | carts dir>` holds a built cart to all
of it and fails on any problem: a missing title or picture (icon, cover,
background, logo, title screen and at least one labelled screenshot), a file
that is not a whole PNG or JPEG, a wrong shape or a size under the minimum, a
logo with no real transparency. It cannot read text in a picture, so it
prints `cover: name not machine-checked` for each cart: look at the covers
(the name on each) and the backgrounds (no text) yourself. Native builds and
exports do not use them.

Make every picture from the game itself: screenshots of real play at the
cart's resolution, a title screen as the game shows it, and a cover and a
logo with the game's name in the game's own font.

### Compare launcher art before tagging

Run this on the actual release candidates. Keep a copy of the last published
cart in `previous/` and the new build in `out/`.

```sh
./cw capabilities art
./cw art out/derby.wasc
./cw art out/derby.wasc --against previous/derby.wasc --require-new screenshots
```

The first art command validates the pictures and returns a JSON inventory.
With `--against`, both carts must pass validation and have the same manifest
name. Each entry in `files` includes its role, path, SHA-256 and a
`reusedFrom` path or null. A match can come from any previous slot, even
after renaming a picture or changing its caption. Omit `--require-new` for
a report that allows reuse.

For an art refresh, select the roles that should change with a comma-separated
list such as `--require-new screenshots,cover,background,icon,title`. You can
also select `logo`. Reuse in a selected role fails with `INVALID_ART_REFRESH`.
For screenshots the command also rejects duplicates and a smaller set.
Inspect `violations` for `REUSED`, `DUPLICATE` or `FEWER_SCREENSHOTS`.
Malformed art returns `INVALID_ART` and a list of errors.

This compares encoded bytes. Recompression alone can change the hash.
Review the images against current gameplay at full resolution and wide zoom,
check moving scenery for repetition, and check the README gallery and captions
separately. Rebuild the cart after replacing any pictures and repeat the check.

## Declare the on-screen pad

On a phone the wasmcart host draws the on-screen pad, from the manifest's
`controls` (the parts of the pad the game reads); a cart draws none of its own
and every touch reaches the game. The build writes the field from the
project's input map (the packed `project.cwproj` and the one beside
`CMakeLists.txt`, and an `input.cfg` bindings file beside the `PACK` list): every `pad:` and `axis:` binding, plus the d-pad, `a`,
`b` and `start` the shell's menus use. `controls = a, b, start` in
`project.cwproj` replaces the list and `controls = none` declares no pad (the
game plays by touch alone); `cw_add_app(... CONTROLS ...)` does the same for an
app without a project. The input guide (Touch controls) has the full mapping.

## Declare how many play at once

A launcher or a site reads the manifest's `players` to know how many pads a
game takes: play.wasmcart.org offers a game to several people only when it
is above 1. It is the most pads the game reads at the same time, from 1 to
4: a split-screen race for four is 4, a two-seat versus game is 2, and a
game that passes one pad between players (a hot seat) is 1. `players = 4` in
`project.cwproj` sets it for the app the project names;
`cw_add_app(... PLAYERS 4)` does the same for an app without a project.
Without either, or with 1, the manifest has no `players` and a host reads
that as one player. A value that is not a whole number from 1 to 4 stops the
configure.

## Tag a release

Releases come from CI on a `v*` tag: build each platform with its SDK,
package each with `cwexport`, run what the runner can run, attach the files
to the GitHub release.

```sh
git tag v1.0.0 && git push origin v1.0.0
```

For a release check, run [two independent exports](guides/playtesting.md#package-and-check-a-build)
with the same version and toolchain. Use `cw verify SECOND --against FIRST`
to compare every packaged file, including the staged executables. Linux
exports and carts use stable source paths in compiled diagnostics. ZIP
timestamps use UTC. Signing, toolchain changes and differences in the source
tree can still affect the output.

`cwexport --project <dir> --preset <name> --build <tree> --version <v>`
packages a tree a build already made; the presets live in the game's
`project.cwproj` (docs/export.md).

### The version

Every cart's manifest carries a version, and the build works it out by
itself on every build, from the game's git checkout:

| The checkout | The cart's `version` |
|---|---|
| at a `v1.4.2` tag, no changes to tracked files | `1.4.2` |
| at that tag with a tracked file changed | `1.4.2-dev.g1a2b3c4` |
| any commit after the last tag | `1.4.2-dev.g1a2b3c4` (the commit) |
| no tag yet | `0.0.0-dev.g1a2b3c4` |
| not a git checkout | `version` in `project.cwproj` (`1.2` means `1.2.0`), else `0.1.0` |

So a tag build is the release by construction, and a cart built anywhere else
says it is a dev build. Tags are `v` plus semver (`v1.4.2`, `v2.0.0-rc.1`); a
tag of another shape is ignored. When the version moves (a new tag, a commit)
the next build packs the cart again with it, without relinking.

To set it yourself: `cw_add_app(mygame ... VERSION 1.4.2)` for one app, or
`-DCW_APP_VERSION=1.4.2` for every app of a build. Either must be semver
(`MAJOR.MINOR.PATCH`, optionally `-prerelease` and `+build`), or the
configure stops. `cwexport` follows the same rule (`--version` and a preset's
`version` count as setting it), so a release's packages and its `.wasc`
carry the same version.

A CI checkout must have the tag: a tag push checks it out, and a shallow clone
of a branch has no tags, so its carts say `0.0.0-dev.g<commit>` unless the
checkout fetches them (`fetch-depth: 0`).

## What each platform gets

| Platform | Package | Renders with |
|---|---|---|
| Linux x64, arm64 | `.tar.gz` (the game, its `.cwpak`, `libwebgpu_dawn.so`, `run.sh`, a `.desktop` file) and an `.AppImage` | WebGPU (Dawn on Vulkan), else the system's OpenGL ES 3.0; needs glibc 2.34 |
| Windows x64 | `.zip`: the `.exe`, its `.cwpak`, Dawn's and ANGLE's DLLs, and Microsoft's Visual C++ runtime DLLs when the build adds them | WebGPU (Dawn on Direct3D 12), else ANGLE (Direct3D 11) |
| macOS arm64 | `.zip` holding the `.app` (Dawn and ANGLE in Contents/Frameworks) | WebGPU (Dawn on Metal), else ANGLE (Metal) |
| Android arm64 | `.apk` | WebGPU (Dawn on Vulkan), else the system's OpenGL ES 3.0 |
| wasmcart | `.wasc` | what the host offers: WebGPU, else WebGL 2 / GLES |

An exported game picks WebGPU itself and falls back to GL when WebGPU does
not start on the player's machine; `CW_GPU=gl` or `CW_GPU=webgpu` in the
environment picks one.

## Signing

- **macOS**: exports are signed ad hoc, which runs on the Mac that built it
  and, after the player allows it once (right-click, Open), on others.
  Distributing without that prompt needs a Developer ID certificate
  (`CODESIGN_IDENTITY` when exporting) and Apple's notarization with your
  Apple account (`xcrun notarytool submit ... --wait`, then
  `xcrun stapler staple`).
- **Android**: without a keystore an APK is signed with Android's debug key:
  it installs for testing and sideloading, not on a store. For a store build
  set `keystore` and `keystore_alias` in the preset and the passwords in
  `CW_ANDROID_STORE_PASSWORD` and `CW_ANDROID_KEY_PASSWORD` (docs/export.md).
- **Windows**: exports are not code-signed; SmartScreen may warn the first
  time a player runs one. Sign the `.exe` with your certificate
  (`signtool`, or `osslsigncode` on Linux) before zipping if you have one.
