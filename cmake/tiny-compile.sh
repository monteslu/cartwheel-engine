#!/usr/bin/env bash
# CMake's C launcher receives the normal compiler followed by the complete
# compile command. TinyCC writes its own dependency target from -o.
set -eu
shift
args=()
while (( $# )); do
  case "$1" in
    -fdiagnostics-parseable-fixits) shift ;;
    -MT|-MQ) shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
exec tcc "${args[@]}"
