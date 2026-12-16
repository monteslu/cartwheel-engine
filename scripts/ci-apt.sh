#!/usr/bin/env bash
# CI: the Ubuntu packages a job needs, installed from .deb files cached between runs (actions/cache on
# $CW_APT_CACHE, keyed on this file and the runner image), so a slow mirror costs a job nothing once a run has
# cached them. The runners' mirror has stalled for minutes a package (apt-get install once took 42 minutes, and
# 78 another time, of a job's 90): every apt-get call is under a time limit and tried three times, the last try
# through archive.ubuntu.com.
#
#   scripts/ci-apt.sh build | native | sdk | sdk-host
#
# build: what the native build and the carts need. native: the gate jobs' as well (Mesa's software GL and Vulkan,
# gdb for tests/ci.mjs's watchdog and gate node-exit-safe). The package lists live here so the cache key, which
# hashes this file, changes with them.
set -euo pipefail
case "${1:-}" in
  sdk) pkgs=(cmake ninja-build) ;;
  sdk-host) pkgs=(cmake ninja-build libegl1 libegl-mesa0 libgles2 libgl1-mesa-dri mesa-vulkan-drivers libvulkan1) ;;
  build) pkgs=(cmake ninja-build libsdl2-dev libegl-dev libgles-dev) ;;
  native) pkgs=(cmake ninja-build libsdl2-dev libegl-dev libgles-dev libegl-mesa0 libgl1-mesa-dri mesa-vulkan-drivers libvulkan1 gdb) ;;
  *) echo "usage: scripts/ci-apt.sh build | native | sdk | sdk-host" >&2; exit 2 ;;
esac
cache="${CW_APT_CACHE:-$HOME/apt-debs}"
mkdir -p "$cache"
printf 'Acquire::Retries "3";\nAcquire::http::Timeout "30";\nAcquire::https::Timeout "30";\nBinary::apt::APT::Keep-Downloaded-Packages "true";\n' \
  | sudo tee /etc/apt/apt.conf.d/80-ci-apt > /dev/null
cached=$(find "$cache" -maxdepth 1 -name '*.deb' | wc -l)
if [ "$cached" -gt 0 ]; then sudo cp "$cache"/*.deb /var/cache/apt/archives/; fi
# Every dependency here ships in Ubuntu. Limit these two commands to the
# runner's signed Ubuntu sources so an unavailable third-party feed cannot
# break the build. Older images may still use the default sources.list.
apt=(sudo apt-get)
if [ -s /etc/apt/sources.list.d/ubuntu.sources ]; then
  apt+=(-o Dir::Etc::sourcelist=/etc/apt/sources.list.d/ubuntu.sources -o Dir::Etc::sourceparts=-)
fi
t0=$(date +%s)
ok=0
for i in 1 2 3; do
  if [ "$i" = 3 ] && [ "$(dpkg --print-architecture)" = amd64 ] && [ -f /etc/apt/apt-mirrors.txt ]; then
    echo "ci-apt: last try through archive.ubuntu.com"
    printf 'http://archive.ubuntu.com/ubuntu/\n' | sudo tee /etc/apt/apt-mirrors.txt > /dev/null
  fi
  sudo dpkg --configure -a || true
  if timeout 300 "${apt[@]}" update && timeout 600 "${apt[@]}" install -y --no-install-recommends "${pkgs[@]}"; then ok=1; break; fi
  echo "ci-apt: try $i failed or ran out of time"
  sleep 10
done
[ "$ok" = 1 ] || { echo "ci-apt: the packages could not be installed in three tries"; exit 1; }
# the cache folder keeps the .debs of the versions now installed and nothing else (a cache restored from an older image
# brings older versions: they go), saved by the cache step when its key missed
installed=$(dpkg-query -W -f='${Package}_${Version}\n' | sed 's/:/%3a/g')
rm -f "$cache"/*.deb
for f in /var/cache/apt/archives/*.deb; do
  [ -e "$f" ] || continue
  b=$(basename "$f"); id=${b%_*.deb}
  if grep -qxF "$id" <<< "$installed"; then cp "$f" "$cache"/; fi
done
echo "ci-apt: ${pkgs[*]} installed in $(( $(date +%s) - t0 )) s ($cached .deb(s) were cached, $(find "$cache" -maxdepth 1 -name '*.deb' | wc -l) now)"
