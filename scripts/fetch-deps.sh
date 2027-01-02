#!/usr/bin/env bash
# Fetch every pinned dependency into deps/ (gitignored), from scripts/deps.lock.
#
#   scripts/fetch-deps.sh          fetch what is missing
#   FORCE=1 scripts/fetch-deps.sh  refetch everything
#   scripts/fetch-deps.sh --verify  change nothing: list every dependency whose checkout is not the
#                                   pinned commit or version (exit 1 on drift), so a worktree whose
#                                   deps/ was symlinked to, or shared with, another checkout that
#                                   has moved on is caught before the build fails in a confusing way
#
# A git dependency is never changed through a symlink: a deps/NAME that links to a shared checkout is
# replaced by a private copy (sharing the objects, so it costs almost no disk) before it is moved to the pin.
#
# Git deps are fetched from the source in the lock (a git URL, or a ../NAME
# sibling checkout when the lock names one) and checked out at the pinned
# commit, so the source can move on without changing cartwheel's build.
# Archives are downloaded and, where the lock gives one, checked by sha256.
# WASI_SDK (env) points at an existing wasi-sdk instead of downloading one.
#
# export/* entries are the exporters' toolchains and runtimes (tools/cwexport):
# cross compilers, sysroots, ANGLE builds. They are large and only exporting
# needs them, so they are fetched only on request, into deps/export/<name>:
#   scripts/fetch-deps.sh --export            everything, export deps included
#   scripts/fetch-deps.sh --only export/NAME  one entry (any name in the lock)
#   scripts/fetch-deps.sh --only 'a,b,font:*' several (comma separated, shell globs)
# Every export entry must carry a sha256. NAME@<os>-<arch> lines (e.g.
# export/llvm-mingw@linux-aarch64) replace NAME on that kind of host: the
# toolchain built to run there.
set -euo pipefail
WANT_EXPORT=0 ONLY="" VERIFY=0 DRIFT=0
while [ $# -gt 0 ]; do
  case "$1" in
    --export) WANT_EXPORT=1 ;;
    --only) ONLY="$2"; shift ;;
    --verify) VERIFY=1 ;;
    *) echo "usage: fetch-deps.sh [--export] [--only NAME]" >&2; exit 2 ;;
  esac
  shift
done
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPS="$ROOT/deps"
mkdir -p "$DEPS"
# this machine as the lock's NAME@<os>-<arch> lines name it: linux-x86_64, linux-aarch64, darwin-arm64,
# darwin-x86_64, windows-x86_64 (Git Bash, whose uname -s is MINGW64_NT-<version>)
case "$(uname -s)" in
  Linux) HOST_OS=linux ;;
  Darwin) HOST_OS=darwin ;;
  MINGW*|MSYS*|CYGWIN*) HOST_OS=windows ;;
  *) HOST_OS="$(uname -s | tr '[:upper:]' '[:lower:]')" ;;
esac
case "$(uname -m)" in
  amd64|x86_64) HOST_ARCH=x86_64 ;;
  arm64|aarch64) [ "$HOST_OS" = darwin ] && HOST_ARCH=arm64 || HOST_ARCH=aarch64 ;;
  *) HOST_ARCH="$(uname -m)" ;;
esac
HOST="$HOST_OS-$HOST_ARCH"
# sha256sum where there is one (Linux), shasum on macOS
sha_check() { if command -v sha256sum >/dev/null; then sha256sum -c --quiet -; else shasum -a 256 -c --quiet -; fi; }
# unzip_to <zip> <dst>: its contents into dst, the one top directory stripped when it has one. unzip where there
# is one; else bsdtar (macOS's tar, and Windows' own tar.exe: Git for Windows ships no unzip)
unzip_to() {
  local zip=$1 dst=$2 tmp="$DEPS/.dl/unzip-$(basename "$2")"
  rm -rf "$tmp" && mkdir -p "$tmp"
  if command -v unzip >/dev/null; then unzip -q "$zip" -d "$tmp"
  elif [ "$HOST_OS" = windows ]; then "$(cygpath -u "${SYSTEMROOT:-C:\\Windows}")/System32/tar.exe" -xf "$(cygpath -w "$zip")" -C "$(cygpath -w "$tmp")"
  else tar -xf "$zip" -C "$tmp"
  fi
  if [ "$(ls -A "$tmp" | wc -l)" = 1 ] && [ -d "$tmp/$(ls -A "$tmp")" ]; then cp -a "$tmp/$(ls -A "$tmp")/." "$dst/"; else cp -a "$tmp/." "$dst/"; fi
  rm -rf "$tmp"
}
# --only: is this lock name one of the requested (comma separated globs)?
wanted() {
  local pat IFS=,
  for pat in $ONLY; do
    # shellcheck disable=SC2053
    [[ "$1" == $pat ]] && return 0
  done
  return 1
}
# names a NAME@<this host> line replaces
OVERRIDDEN=" $(awk -v h="@$HOST" '$1 ~ h"$" { sub(h"$", "", $1); print $1 }' "$ROOT/scripts/deps.lock" | tr '\n' ' ')"

# patches/<name>/*.patch are applied on top of the pinned commit (git deps);
# the tree is reset first, so re-running is idempotent.
# unpatch: put back every tracked file a patch (this run's or an older one,
# since dropped from patches/) changed, and remove the untracked files patches
# created: the current patches' and, from the record apply_patches keeps in the
# checkout's git directory (cw-patch-created), those of patches applied before and
# since dropped from patches/, so the checkout can move to another pin and the
# patches apply again. Other untracked files (a builder's third_party/) stay.
# the files a patch creates (a "--- /dev/null" hunk; git apply --summary names only those with a mode line)
created_by() { awk '/^--- \/dev\/null/ { n = 1; next } n && /^\+\+\+ / { sub(/^\+\+\+ (b\/)?/, ""); sub(/\t.*$/, ""); print } { n = 0 }' "$1"; }
created_record() { echo "$(git -C "$1" rev-parse --absolute-git-dir)/cw-patch-created"; }
unpatch() { # name dst
  local p f rec
  git -C "$2" checkout -q -- . 2>/dev/null || true
  rec="$(created_record "$2")"
  {
    for p in "$ROOT"/patches/"$1"/*.patch; do
      [ -f "$p" ] || continue
      created_by "$p"
    done
    if [ -f "$rec" ]; then cat "$rec"; fi
  } | sort -u | while read -r f; do
    if [ -n "$f" ] && ! git -C "$2" ls-files --error-unmatch -- "$f" >/dev/null 2>&1; then rm -f "$2/$f"; fi
  done
  rm -f "$rec"
}
apply_patches() { # name dst
  local p f rec
  unpatch "$1" "$2"
  rec="$(created_record "$2")"
  for p in "$ROOT"/patches/"$1"/*.patch; do
    [ -f "$p" ] || continue
    if git -C "$2" apply --check "$p" 2>/dev/null; then git -C "$2" apply "$p"
    elif git -C "$2" apply -R --check "$p" 2>/dev/null; then echo "$1: already applied: $(basename "$p")"
    else git -C "$2" apply "$p" || { echo "$1: patch failed: $p" >&2; exit 1; }
    fi
    # record the files it created (untracked at this pin), so a later run removes them after the patch is dropped
    created_by "$p" | while read -r f; do
      if [ -n "$f" ] && ! git -C "$2" ls-files --error-unmatch -- "$f" >/dev/null 2>&1; then echo "$f" >> "$rec"; fi
    done
  done
  return 0
}
# moving a checkout to another pin: an untracked file (not ignored) that the new pin tracks stops the checkout.
# In a dependency checkout (never edited in place) it is a leftover of a patch applied before this script kept its
# record (a dropped patch that added a file upstream later took): removed, and named.
clear_blockers() { # name dst rev
  local f
  git -C "$2" ls-files --others --exclude-standard -z | while IFS= read -r -d '' f; do
    if git -C "$2" cat-file -e "$3:$f" 2>/dev/null; then
      rm -f "$2/$f"
      echo "$1: removed $f (untracked here, tracked at $3: left by an earlier patch)"
    fi
  done
}

# ../NAME sources are siblings of the checkout; a git worktree (worktrees/cartwheel-<topic>) has
# none beside it, so they resolve against the main checkout there
sibling() { # ../name
  local p="$ROOT/$1" main
  if [ ! -e "$p" ]; then
    main="$(cd "$(git -C "$ROOT" rev-parse --git-common-dir)/.." && pwd)"
    [ -e "$main/$1" ] && p="$main/$1"
  fi
  echo "$p"
}

fetch_git() { # name src rev
  local name=$1 src=$2 rev=$3 dst="$DEPS/$1"
  case "$src" in ../*) src="$(sibling "$src")" ;; esac
  if [ "$VERIFY" = 1 ]; then
    local have=missing
    [ -d "$dst/.git" ] || [ -f "$dst/.git" ] && have="$(git -C "$dst" rev-parse HEAD 2>/dev/null || echo unreadable)"
    if [ "$have" != "$rev" ]; then echo "DRIFT $name: have $have, pinned $rev"; DRIFT=1
    elif [ -L "$dst" ]; then echo "SHARED $name: symlink to $(readlink -f "$dst") (at the pin now, but another checkout can move it)"; DRIFT=1
    else echo "$name: $rev"; fi
    return
  fi
  if [ -L "$dst" ]; then
    # never move a shared checkout: copy it (alternates, no object duplication) and work on the copy
    local shared; shared="$(readlink -f "$dst")"
    rm -f "$dst"
    git -c advice.detachedHead=false clone -q --shared "$shared" "$dst" # checked out: when the copy is already at the pin nothing below checks it out
    echo "$name: was a symlink to $shared, now a private copy"
  fi
  if [ -d "$dst/.git" ] && [ "${FORCE:-0}" != 1 ]; then
    if [ "$(git -C "$dst" rev-parse HEAD)" = "$rev" ]; then apply_patches "$name" "$dst"; echo "$name: $rev"; return; fi
    # moving the pin: undo what the patches changed first (checkout refuses to overwrite it)
    unpatch "$name" "$dst"
    git -C "$dst" fetch -q "$src" "$rev" 2>/dev/null || git -C "$dst" fetch -q "$src" "+refs/heads/*:refs/remotes/src/*" "+refs/tags/*:refs/tags/*"
    clear_blockers "$name" "$dst" "$rev"
  else
    # only the pinned commit when the server allows it (GitHub does), else the whole history
    rm -rf "$dst" && git init -q "$dst"
    git -C "$dst" fetch -q --depth 1 "$src" "$rev" 2>/dev/null || git -C "$dst" fetch -q "$src" "+refs/heads/*:refs/remotes/src/*" "+refs/tags/*:refs/tags/*"
  fi
  # the files as committed, on Windows too (Git for Windows converts text to CRLF by default): a dependency's
  # files reach carts (three.c's test models' LICENSE.md in the SDK host check), the same bytes on every host
  git -C "$dst" config core.autocrlf false
  git -C "$dst" -c advice.detachedHead=false checkout -q "$rev"
  apply_patches "$name" "$dst"
  echo "$name: $rev"
}

# An archive from its own site, retried; when that site does not answer, an archive pinned by sha256 comes from the
# engine's deps mirror (CW_DEPS_MIRROR, default the deps-mirror release of the engine repository: assets named
# <name>-<file>), checked against the same sha256. An outside site timing out once failed a release's SDK job
# (sound.media.mit.edu, KEMAR). CW_DEPS_NO_ORIGIN=1 skips the site (tests the mirror).
DEPS_MIRROR="${CW_DEPS_MIRROR:-https://github.com/monteslu/cartwheel-engine/releases/download/deps-mirror}"
download() { # name url sha dst
  local name=$1 url=$2 sha=$3 dst=$4
  if [ "${CW_DEPS_NO_ORIGIN:-0}" != 1 ] && curl -fsSL --retry 3 --retry-all-errors --connect-timeout 30 "$url" -o "$dst.part"; then
    mv -f "$dst.part" "$dst"; return
  fi
  rm -f "$dst.part"
  if [ "$sha" != - ]; then
    local m="$DEPS_MIRROR/$name-$(basename "$url")"
    echo "$name: $url did not answer; the deps mirror: $m" >&2
    if curl -fsSL --retry 3 --retry-all-errors --connect-timeout 30 "$m" -o "$dst.part"; then mv -f "$dst.part" "$dst"; return; fi
    rm -f "$dst.part"
  fi
  echo "$name: download failed: $url" >&2
  exit 1
}

unpack_archive() { # name url sha destination
  local name=$1 url=$2 sha=$3 dst=$4
  local tgz="$DEPS/.dl/$(basename "$url")"
  mkdir -p "$DEPS/.dl"
  [ -f "$tgz" ] || download "$name" "$url" "$sha" "$tgz"
  if [ "$sha" != - ]; then
    echo "$sha  $tgz" | sha_check || { echo "$name: sha256 mismatch" >&2; exit 1; }
  fi
  rm -rf "$dst" && mkdir -p "$dst"
  case "$url" in
    *.zip) unzip_to "$tgz" "$dst" ;; # one top directory (emdawnwebgpu_pkg/): its contents land in deps/<name>
    *) # strip the top directory when the archive has one (native-dawn's tarball is a bare prefix)
      local tops; tops="$(tar -tzf "$tgz" | sed 's|^\./||' | cut -d/ -f1 | sort -u | grep -c .)"
      if [ "$tops" = 1 ]; then tar -xzf "$tgz" -C "$dst" --strip-components=1; else tar -xzf "$tgz" -C "$dst"; fi ;;
  esac
}

fetch_archive() { # name url version sha
  local name=$1 url=$2 ver=$3 sha=$4 dst="$DEPS/$1"
  if [ "$VERIFY" = 1 ]; then
    if [ -f "$dst/.version" ] && [ "$(cat "$dst/.version")" = "$ver" ]; then echo "$name: $ver"; else echo "DRIFT $name: have $(cat "$dst/.version" 2>/dev/null || echo missing), pinned $ver"; DRIFT=1; fi
    return
  fi
  if [ -f "$dst/.version" ] && [ "$(cat "$dst/.version")" = "$ver" ] && [ "${FORCE:-0}" != 1 ]; then
    echo "$name: $ver"; return
  fi
  unpack_archive "$name" "$url" "$sha" "$dst"
  echo "$ver" > "$dst/.version"
  echo "$name: $ver"
}

# export/NAME: archive (tar.*, zip) or single file into deps/export/NAME,
# sha256 required. Per-entry extraction rules below.
fetch_export() { # name url version sha
  local name=$1 url=$2 ver=$3 sha=$4 dst="$DEPS/$1"
  if [ -f "$dst/.version" ] && [ "$(cat "$dst/.version")" = "$ver" ] && [ "${FORCE:-0}" != 1 ]; then
    echo "$name: $ver"; return
  fi
  [ "$sha" != - ] || { echo "$name: export deps must pin a sha256" >&2; exit 1; }
  local file="$DEPS/.dl/${name//\//_}-$ver-$(basename "$url")"
  mkdir -p "$DEPS/.dl"
  if [ ! -f "$file" ]; then
    curl -fsSL "$url" -o "$file.part" || { echo "$name: download failed: $url" >&2; exit 1; }
    mv -f "$file.part" "$file"
  fi
  echo "$sha  $file" | sha_check || { echo "$name: sha256 mismatch ($file)" >&2; exit 1; }
  rm -rf "$dst" && mkdir -p "$dst"
  case "$name" in
    export/sysroot-*) tar -xJf "$file" -C "$dst" ;;                      # Chromium sysroots: no top directory
    export/native-dawn-*|export/angle-gles-*) tar -xzf "$file" -C "$dst" ;; # native-dawn / native-gles archives: a bare prefix
    *) case "$url" in
         *.tar.xz|*.tar.gz|*.tgz) tar -xf "$file" -C "$dst" --strip-components=1 ;;
         *.pkg.tar.zst) tar -xf "$file" -C "$dst" --strip-components=1 --exclude=".[A-Z]*" ;; # MSYS2 package: <prefix>/{bin,lib,include,share}
         *.zip) unzip_to "$file" "$dst" ;; # llvm-mingw's Windows build: its top directory stripped
         *) cp "$file" "$dst/$(basename "$url")"; chmod +x "$dst/$(basename "$url")" ;;
       esac ;;
  esac
  echo "$ver" > "$dst/.version"
  echo "$name: $ver"
}

# wasi-sdk's sysroot and builtins from the lock's wasi-sdk-sysroot and wasi-sdk-builtins (host-independent archives of
# the same release) in place of the ones this host's wasi-sdk build carries: every host links carts against the same
# libc, libc++ and compiler-rt, so the same game gives the same .wasc everywhere. Fetched with wasi-sdk (also on
# --only wasi-sdk); a WASI_SDK of one's own is left as it is.
wasi_sysroot() {
  local sdk=$1 line name url ver sha want have rd root="$1/share/wasi-sysroot"
  local root_url="" root_sha staged
  want=""
  have="$(cat "$sdk/.sysroot" 2>/dev/null || true)"
  for name in wasi-sdk-sysroot wasi-sdk-builtins; do
    line="$(grep -E "^$name[[:space:]]" "$ROOT/scripts/deps.lock")" || { echo "scripts/deps.lock pins no $name" >&2; exit 1; }
    read -r name url ver sha <<< "$line"
    want="$want $name=$ver"
    if [ "$name" = wasi-sdk-sysroot ]; then
      # The installed tree is the cache. Check the existing SDK stamp
      # before downloading, including on upgrades from a two-copy SDK.
      if [[ -d "$root/include" && -d "$root/lib" && " $have " == *" $name=$ver "* && ( "$VERIFY" = 1 || "${FORCE:-0}" != 1 ) ]]; then
        if [ "$VERIFY" = 1 ]; then echo "$name: $ver"; fi
      elif [ "$VERIFY" = 1 ]; then
        echo "DRIFT $name: missing or different installed sysroot, pinned $ver"
        DRIFT=1
      else
        root_url=$url root_sha=$sha
      fi
    elif [ "$VERIFY" = 1 ]; then
      fetch_archive "$name" "$url" "$ver" "$sha"
    else
      fetch_archive "$name" "$url" "$ver" "$sha" >/dev/null
    fi
  done
  [ "$VERIFY" = 1 ] && return 0
  [ -z "$root_url" ] && [ "$have" = "$want" ] && return 0
  rd="$(ls -d "$sdk/lib/clang/"*/lib | head -1)"
  [ -d "$rd" ] || { echo "wasi-sdk: no lib/clang/<version>/lib in $sdk" >&2; exit 1; }
  if [ -n "$root_url" ]; then
    # Keep the working sysroot until both archives have been verified.
    # Move the extracted tree into place on the same filesystem.
    (
      mkdir -p "$sdk/share"
      staged="$(mktemp -d "$sdk/share/.sysroot.XXXXXX")"
      trap 'rm -rf "$staged"' EXIT
      unpack_archive wasi-sdk-sysroot "$root_url" "$root_sha" "$staged"
      [ -d "$staged/include" ] && [ -d "$staged/lib" ] || { echo "wasi-sdk: incomplete sysroot" >&2; exit 1; }
      rm -f "$sdk/.sysroot"
      rm -rf "$root"
      mv "$staged" "$root"
    )
  fi
  for d in "$DEPS/wasi-sdk-builtins"/*/; do
    mkdir -p "$rd/$(basename "$d")" && cp -a "$d." "$rd/$(basename "$d")/"
  done
  echo "$want" > "$sdk/.sysroot"
  echo "wasi-sdk: sysroot and builtins:$want"
}

# A host SDK update replaces the sysroot too. Finish the new SDK, including
# both shared archives, before touching the working compiler. A previous
# WASI_SDK override may have left a link to a different checkout.
fetch_wasi() {
  local name=$1 url=$2 ver=$3 sha=$4 sdk="$DEPS/wasi-sdk" stage
  if [ "$VERIFY" = 1 ] || { [ ! -L "$sdk" ] && [ "$(cat "$sdk/.version" 2>/dev/null)" = "$ver" ] && [ "${FORCE:-0}" != 1 ]; }; then
    fetch_archive "$@"
    wasi_sysroot "$sdk"
    return
  fi
  (
    stage="$(mktemp -d "$DEPS/.sdk.XXXXXX")"
    trap 'rm -rf "$stage"' EXIT
    unpack_archive "$name" "$url" "$sha" "$stage/new"
    echo "$ver" > "$stage/new/.version"
    echo "$name: $ver"
    wasi_sysroot "$stage/new"
    if [ -e "$sdk" ] || [ -L "$sdk" ]; then mv "$sdk" "$stage/old"; fi
    if ! mv "$stage/new" "$sdk"; then
      if [ -e "$stage/old" ] || [ -L "$stage/old" ]; then
        # If even restoration fails, keep the backup for manual recovery.
        mv "$stage/old" "$sdk" || { trap - EXIT; echo "Previous SDK saved at $stage/old" >&2; }
      fi
      exit 1
    fi
  )
}

# font:<file> lines: one file into deps/fonts/<file>, sha256-checked (fonts and their licenses)
fetch_file() { # file url version sha
  local dst="$DEPS/fonts/$1"
  mkdir -p "$DEPS/fonts"
  if [ -f "$dst" ] && [ -f "$dst.version" ] && [ "$(cat "$dst.version")" = "$3" ] && [ "${FORCE:-0}" != 1 ]; then
    echo "$1: $3"; return
  fi
  curl -fsSL "$2" -o "$dst.part"
  echo "$4  $dst.part" | sha_check || { echo "$1: sha256 mismatch" >&2; rm -f "$dst.part"; exit 1; }
  mv "$dst.part" "$dst"
  echo "$3" > "$dst.version"
  echo "$1: $3"
}

while read -r name src rev sha; do
  [ -z "$name" ] || [ "${name#\#}" != "$name" ] && continue
  case "$name" in
    *@"$HOST") name="${name%@*}" ;;          # this host's build of NAME
    *@*) continue ;;                          # another host's
    *) [[ "$OVERRIDDEN" == *" $name "* ]] && continue ;;
  esac
  if [ -n "$ONLY" ] && ! wanted "$name"; then continue; fi
  case "$name" in
    export/*)
      [ "$WANT_EXPORT" = 1 ] || [ -n "$ONLY" ] || continue
      mkdir -p "$DEPS/export"
      fetch_export "$name" "$src" "$rev" "$sha" ;;
    font:*) fetch_file "${name#font:}" "$src" "$rev" "$sha" ;;
    native-dawn)
      if [ -n "${NATIVE_DAWN_PREFIX:-}" ]; then
        rm -rf "$DEPS/native-dawn"; ln -sfn "$NATIVE_DAWN_PREFIX" "$DEPS/native-dawn"; echo "native-dawn: $NATIVE_DAWN_PREFIX (NATIVE_DAWN_PREFIX)"; continue
      fi
      fetch_archive "$name" "$src" "$rev" "$sha" ;;
    wasi-sdk)
      if [ -n "${WASI_SDK:-}" ]; then
        rm -rf "$DEPS/wasi-sdk"; ln -sfn "$WASI_SDK" "$DEPS/wasi-sdk"; echo "wasi-sdk: $WASI_SDK (WASI_SDK)"; continue
      fi
      fetch_wasi "$name" "$src" "$rev" "$sha" ;;
    wasi-sdk-sysroot|wasi-sdk-builtins) ;; # with wasi-sdk (wasi_sysroot)
    *)
      # a git source pins a commit: "<rev>", or "<version tag> <full hash>" (the hash is what is checked out)
      grev="$rev"; [[ "$sha" =~ ^[0-9a-f]{40}$ ]] && grev="$sha"
      case "$src" in
        http*://*.git) fetch_git "$name" "$src" "$grev" ;;
        http*://*) fetch_archive "$name" "$src" "$rev" "$sha" ;;
        *) fetch_git "$name" "$src" "$grev" ;;
      esac ;;
  esac
done < "$ROOT/scripts/deps.lock"

if [ "$VERIFY" = 1 ]; then
  [ "$DRIFT" = 0 ] && echo "deps: every dependency is at its pin" || { echo "deps: drift found (run scripts/fetch-deps.sh to fix)" >&2; exit 1; }
  exit 0
fi

# wasmcart's Node tooling (pack, the reference hosts) needs its packages (a
# checkout: an SDK carries the few it uses, and no lockfile), and the WebGPU
# tier's hosts (webgpu-node, playwright) for the dual-cart runs. They are
# installed again when the lockfile changes (a new wasmcart pin), not only
# when node_modules is missing: a moved pin kept the old release's packages.
npm_deps() { # <dir>
  local lock="$1/package-lock.json" stamp="$1/node_modules/.cw-lock-sha256" sum
  [ -f "$lock" ] || return 0
  [ -L "$1" ] && [ -d "$1/node_modules" ] && return 0 # another checkout's (shared): never reinstall it from here
  sum="$(sha256sum "$lock" 2>/dev/null || shasum -a 256 "$lock")"
  sum="${sum%% *}"
  [ -d "$1/node_modules" ] && [ "$(cat "$stamp" 2>/dev/null)" = "$sum" ] && return 0
  (cd "$1" && npm ci --no-audit --no-fund >/dev/null)
  echo "$sum" > "$stamp"
}
npm_deps "$DEPS/wasmcart"
npm_deps "$DEPS/wasmcart-wgpu"
