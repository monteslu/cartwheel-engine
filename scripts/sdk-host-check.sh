#!/usr/bin/env bash
# A game made on this development host from the released SDKs, as a game repository makes it
# (docs/sdk.md, "Development hosts"): this machine's native SDK and the cart SDK unpacked side by side,
# their toolchains fetched by the SDKs' own scripts/fetch-deps.sh (llvm-mingw on Windows, wasi-sdk and
# Binaryen for this host), a sample with art (samples/gltf_scene: glTF models and a texture through cwpack)
# built natively, launched headless for 30 frames, and built as a release cart whose sha256 must be the
# same on every host (CI compares them: .github/workflows/sdk.yml, job "hosts agree").
#
#   scripts/sdk-host-check.sh <native sdk .tar.gz or dir> <cart-wgpu sdk .tar.gz or dir> [out dir]
#
# CW_HOST_CHECK_RUN=0 builds the native game without running it (a machine whose GPU runs nothing but pool jobs).
# Hosts: linux-x64, linux-arm64, macos-arm64, macos-x64, windows-x64 (Git Bash). Writes <out>/<target>.wasc
# and <out>/<target>.sha256 (default out/sdk-host-check). Run from an engine checkout (the sample's art is
# three.c's test models: scripts/fetch-deps.sh --only three.c fetches them).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) T=linux-x64 ;;
  Linux-aarch64) T=linux-arm64 ;;
  Darwin-arm64) T=macos-arm64 ;;
  Darwin-x86_64) T=macos-x64 ;;
  MINGW64*-x86_64|MSYS*-x86_64) T=windows-x64 ;;
  *) echo "sdk-host-check: no SDK for $(uname -s) $(uname -m)" >&2; exit 2 ;;
esac
OUT="$(mkdir -p "${3:-$ROOT/out/sdk-host-check}" && cd "${3:-$ROOT/out/sdk-host-check}" && pwd)"
W="$ROOT/out/sdk-host-check-work/$T"
rm -rf "$W" && mkdir -p "$W/sdk" "$W/game"
unpack() { # <tar.gz or dir> <dst>
  if [ -d "$1" ]; then cp -a "$1/." "$2/"; else mkdir -p "$2" && tar -xzf "$1" -C "$2" --strip-components=1; fi
}
unpack "$1" "$W/sdk/$T"
unpack "$2" "$W/sdk/cart-wgpu"
NATIVE="$W/sdk/$T" CART="$W/sdk/cart-wgpu"
grep -q "\"target\": \"$T\"" "$NATIVE/manifest.json" || { echo "sdk-host-check: $1 is not the $T SDK" >&2; exit 1; }
EXE=""; [ "$T" = windows-x64 ] && EXE=.exe
CWPACK="$NATIVE/bin/cwpack$EXE"
[ -x "$CWPACK" ] || { echo "sdk-host-check: the $T SDK has no bin/cwpack$EXE" >&2; exit 1; }

# the toolchains, as a game repository fetches them (cartwheel-starter's scripts/lib.sh)
TOOLCHAIN=()
if [ "$T" = windows-x64 ]; then # llvm-mingw's Windows build: the clang the SDK's libraries were built with
  "$NATIVE/scripts/fetch-deps.sh" --only export/llvm-mingw
  TOOLCHAIN=(-DCMAKE_TOOLCHAIN_FILE="$NATIVE/cmake/export/windows-x64.cmake")
fi
"$CART/scripts/fetch-deps.sh" --only wasi-sdk,binaryen

# the game: samples/gltf_scene with its art copied beside it (roots.txt names it there)
"$ROOT/scripts/fetch-deps.sh" --only three.c >/dev/null
cp "$ROOT/samples/gltf_scene/main.c" "$W/game/"
cp -a "$ROOT/samples/gltf_scene/project/." "$W/game/"
mkdir -p "$W/game/art"
for f in CesiumMan BoxTextured WaterBottle; do cp "$ROOT/deps/three.c/test/assets/$f.glb" "$ROOT/deps/three.c/test/assets/$f.LICENSE.md" "$W/game/art/"; done
sed -i.bak 's#= \.\./\.\./\.\./deps/three\.c/test/assets/#= art/#' "$W/game/roots.txt" && rm -f "$W/game/roots.txt.bak"
cat > "$W/game/CMakeLists.txt" <<'EOF'
cmake_minimum_required(VERSION 3.20)
project(hostcheck C CXX)
find_package(cartwheel REQUIRED CONFIG)
cw_add_app(hostcheck SOURCES main.c PACK ${CMAKE_CURRENT_SOURCE_DIR}/roots.txt)
EOF

# native: build, then 30 frames headless (SDL's offscreen driver; WebGPU where the machine has an adapter, else GL)
cmake -S "$W/game" -B "$W/build/native" -G Ninja -DCMAKE_BUILD_TYPE=Release -Dcartwheel_DIR="$NATIVE/lib/cmake/cartwheel" \
  ${TOOLCHAIN[@]+"${TOOLCHAIN[@]}"} >/dev/null
ninja -C "$W/build/native"
node "$ROOT/tests/sdk-cli.mjs" "$NATIVE" "$W" "$T"
node "$ROOT/tests/sdk-starters.mjs" "$NATIVE" "$CART"
st="$W/build/native/state.json"
if [ "${CW_HOST_CHECK_RUN:-1}" = 0 ]; then echo "sdk-host-check $T: native game built, not run (CW_HOST_CHECK_RUN=0)"; else
(cd "$W/build/native" && CW_FRAMES=30 CW_DEBUG_DUMP="$st" "./hostcheck$EXE") > "$W/run.log" 2>&1 ||
  { cat "$W/run.log" >&2; echo "sdk-host-check $T: the native game failed to run headless" >&2; exit 1; }
node -e '
const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
const api = { 1: "GL", 2: "WebGPU" }[s["cw.gpu.api"]] || `api ${s["cw.gpu.api"]}`;
if (!s["cw.gpu.api"]) { console.error("sdk-host-check: the run reported no GPU API"); process.exit(1); }
console.log(`sdk-host-check ${process.argv[2]}: the native game ran 30 frames headless on ${api}`);' "$st" "$T"
fi

# the release cart (ThinLTO, wasm-opt), its version pinned so every host packs the same manifest
cmake -S "$W/game" -B "$W/build/cart-wgpu" -G Ninja -DCMAKE_BUILD_TYPE=Release -Dcartwheel_DIR="$CART/lib/cmake/cartwheel" \
  -DCMAKE_TOOLCHAIN_FILE="$CART/cmake/cart.cmake" -DCW_CWPACK="$CWPACK" -DCW_APP_VERSION=1.0.0 >/dev/null
ninja -C "$W/build/cart-wgpu"
cp "$W/build/cart-wgpu/carts/hostcheck.wasc" "$OUT/$T.wasc"
if command -v sha256sum >/dev/null; then sum=$(sha256sum "$OUT/$T.wasc"); else sum=$(shasum -a 256 "$OUT/$T.wasc"); fi
echo "${sum%% *}" > "$OUT/$T.sha256"
echo "sdk-host-check $T: cart $(cat "$OUT/$T.sha256")"
rm -rf "$W"
